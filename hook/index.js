'use strict'
// The part that runs in the app's main process. It listens on a local socket and drives the app from inside.
// For tests only: whoever can use the socket can run any code in the app.

const crypto = require('node:crypto')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')

const { sessionFile, stateDir, readSession, alive, checkName, defaultName } = require('../cli/session.js')
const { pageCall } = require('./page.js')
const { keyEvents } = require('./keys.js')

const STARTED = Symbol.for('electron-session-ctl.hook')
const WORLD = 991 // the isolated world the page agent lives in
const KEEP = 1000 // console messages and dialog calls
const POPUP_MS = 1500 // how long a background app may take the focus after its first window

function start(options = {}) {
  if (globalThis[STARTED]) return globalThis[STARTED]
  const electron = require('electron')
  const { app, BrowserWindow, Menu, dialog, webContents } = electron
  if (app.isPackaged && !options.allowPackaged) {
    console.warn('electron-session-ctl: not started in a packaged app (pass allowPackaged for a test build)')
    return null
  }

  const taken = (candidate) => {
    const other = readSession(candidate)
    return Boolean(other && other.pid !== process.pid && alive(other.pid))
  }
  const given = options.session || process.env.ELECTRON_SESSION_CTL_SESSION
  let name = checkName(given || defaultName(app.getName(), app.isPackaged))
  if (given && taken(name)) {
    console.error(`electron-session-ctl: not started, session '${name}' is in use`)
    return null
  }
  // A second copy of the same app gets a number.
  for (let n = 2, base = name; taken(name); n++) name = `${base}-${n}`
  // Must happen before the app is ready, and before the app takes its single-instance lock.
  const data = process.env.ELECTRON_SESSION_CTL_USER_DATA
  if (data && !options.keepUserData) app.setPath('userData', data)

  const background = backgroundSwitch(app, BrowserWindow)
  if (options.background ?? process.env.ELECTRON_SESSION_CTL_BACKGROUND === '1') background.afterFirstWindow()

  const logs = []
  let seq = 0
  const remember = (list, item) => {
    list.push(item)
    if (list.length > KEEP) list.shift()
  }
  app.on('web-contents-created', (_event, contents) => {
    contents.on('console-message', (event) => {
      const window = BrowserWindow.fromWebContents(contents)?.id
      remember(logs, { seq: ++seq, window, level: event.level, text: event.message })
    })
  })

  const dialogs = stubDialogs(dialog, BrowserWindow, remember)

  // ---- windows and the page -------------------------------------------------

  const windows = () => BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id)
  const describeWindow = (w) => ({
    id: w.id,
    title: w.getTitle(),
    url: w.webContents.getURL(),
    visible: w.isVisible(),
    focused: w.isFocused(),
    loading: w.webContents.isLoading(),
    bounds: w.getBounds(),
  })

  /** The windows a selector names: an id, `url:<part of the address>`, an exact title, else part of a title. */
  function matching(wanted) {
    const list = windows()
    if (wanted.startsWith('url:')) return list.filter((w) => w.webContents.getURL().includes(wanted.slice(4)))
    if (/^\d+$/.test(wanted)) return list.filter((w) => String(w.id) === wanted)
    const exact = list.filter((w) => w.getTitle() === wanted)
    return exact.length ? exact : list.filter((w) => w.getTitle().includes(wanted))
  }

  /** One window: the one named, or the only one. Never guesses between several, whichever has the focus. */
  function pick(wanted) {
    const found = wanted === undefined ? windows() : matching(wanted)
    if (found.length === 1) return found[0]
    const shown = windows().map((w) => `${w.id} "${w.getTitle()}"`).join(', ') || 'none'
    throw new Error(`${found.length ? 'Several windows match' : 'No window matches'}; pick one with -w. Windows: ${shown}`)
  }

  /** The window a command is for. A ref says which by itself. */
  function windowFor(wanted, target) {
    const ref = /^w(\d+)d\d+e\d+$/.exec(target || '')
    if (!ref) return pick(wanted)
    const owner = windows().find((w) => String(w.id) === ref[1])
    if (!owner) throw new Error(`Stale ref ${target}: its window is closed`)
    if (wanted !== undefined && pick(wanted) !== owner) throw new Error(`Ref ${target} is from window ${owner.id}, not '${wanted}'`)
    return owner
  }

  let documents = 0
  async function page(w, fn, ...args) {
    const code = pageCall(fn, args, `w${w.id}d${++documents}`)
    const answer = await w.webContents.executeJavaScriptInIsolatedWorld(WORLD, [{ code }])
    if (!answer.ok) throw new Error(answer.error)
    return answer.value
  }

  // Input goes through the DevTools Protocol, from inside the process, so the page sees trusted events.
  const attached = new WeakMap() // webContents -> the promise of a debugger ready for input

  function inputReady(w) {
    const contents = w.webContents
    if (!attached.has(contents)) {
      const ready = (async () => {
        if (!contents.debugger.isAttached()) contents.debugger.attach('1.3')
        contents.debugger.once('detach', () => attached.delete(contents))
        // Each window behaves as focused, so that several can be driven, whichever is in front.
        await contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
      })()
      ready.catch(() => attached.delete(contents))
      attached.set(contents, ready)
    }
    return attached.get(contents)
  }

  async function cdp(w, method, params) {
    await inputReady(w)
    return w.webContents.debugger.sendCommand(method, params)
  }

  async function clickAt(w, x, y) {
    await cdp(w, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    for (const type of ['mousePressed', 'mouseReleased'])
      await cdp(w, 'Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
  }

  async function press(w, keys) {
    for (const event of keys.flatMap(keyEvents)) await cdp(w, 'Input.dispatchKeyEvent', event)
  }

  // ---- files ----------------------------------------------------------------

  function checkFiles(files) {
    if (!files?.length) throw new Error('No file given')
    for (const file of files)
      if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`No such file: ${file}`)
  }

  /** Give files to a file input; or click something else, and answer the file chooser or open dialog that follows. */
  async function upload(w, target, files, timeout = 5) {
    checkFiles(files)
    await inputReady(w)
    const mark = crypto.randomBytes(8).toString('hex')
    const input = await page(w, 'fileInput', target, files.length, mark)
    if (input) {
      const { root } = await cdp(w, 'DOM.getDocument', { depth: 0 })
      const selector = `[data-esc-upload="${mark}"]`
      const { nodeId } = await cdp(w, 'DOM.querySelector', { nodeId: root.nodeId, selector })
      await cdp(w, 'DOM.setFileInputFiles', { nodeId, files })
      await w.webContents.executeJavaScriptInIsolatedWorld(WORLD, [
        { code: `document.querySelector('${selector}')?.removeAttribute('data-esc-upload')` },
      ])
      return { uploaded: files, via: 'input', element: input }
    }

    const { x, y, element } = await page(w, 'point', target)
    const contents = w.webContents
    let listener, timer, withdraw
    await cdp(w, 'Page.enable')
    await cdp(w, 'Page.setInterceptFileChooserDialog', { enabled: true })
    try {
      const answered = new Promise((resolve, reject) => {
        listener = (_event, method, params) => {
          if (method !== 'Page.fileChooserOpened') return
          if (files.length > 1 && params.mode === 'selectSingle') return reject(new Error('The file chooser takes one file only'))
          cdp(w, 'DOM.setFileInputFiles', { backendNodeId: params.backendNodeId, files }).then(() => resolve('chooser'), reject)
        }
        contents.debugger.on('message', listener)
        // A dialog opened by the main process, for this window or none.
        withdraw = dialogs.expect(w.id, files, () => resolve('dialog'))
        timer = setTimeout(() => reject(new Error(`Clicking '${target}' opened no file chooser or open dialog within ${timeout} s`)), timeout * 1000)
      })
      answered.catch(() => {}) // awaited below; this covers a failing click
      await clickAt(w, x, y)
      return { uploaded: files, via: await answered, element }
    } finally {
      clearTimeout(timer)
      withdraw?.()
      contents.debugger.off('message', listener)
      await cdp(w, 'Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {})
    }
  }

  /** Drag files from outside onto an element. */
  async function drop(w, target, files) {
    checkFiles(files)
    await inputReady(w)
    const { x, y, element } = await page(w, 'point', target)
    const data = { items: [], files, dragOperationsMask: 1 }
    for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp(w, 'Input.dispatchDragEvent', { type, x, y, data })
    return { dropped: files, element }
  }

  // ---- menus ----------------------------------------------------------------

  const label = (item) => item.label.replace(/&(?!&)/g, '')

  function menuTree(menu) {
    return menu.items
      .filter((i) => i.type !== 'separator' && i.visible)
      .map((i) => ({
        label: label(i),
        ...(i.enabled ? {} : { enabled: false }),
        ...(i.type === 'checkbox' || i.type === 'radio' ? { checked: i.checked } : {}),
        ...(i.submenu ? { items: menuTree(i.submenu) } : {}),
      }))
  }

  function menuClick(labels, w) {
    let menu = Menu.getApplicationMenu()
    let item
    for (const wanted of labels) {
      item = menu?.items.find((i) => i.visible && label(i) === wanted)
      if (!item) throw new Error(`No menu item '${labels.join(' > ')}'`)
      menu = item.submenu
    }
    if (!item || item.submenu) throw new Error('Name a menu item, not a menu')
    if (!item.enabled) throw new Error(`Menu item '${labels.join(' > ')}' is disabled`)
    // A role, such as Copy or Quit, is carried out natively, so click() would do nothing for it.
    if (item.role) throw new Error(`'${labels.join(' > ')}' is a built-in role (${item.role}); use eval --main instead`)
    item.click(undefined, w, w?.webContents)
  }

  // ---- requests -------------------------------------------------------------

  const methods = {
    status: () => ({
      session: name,
      app: app.getName(),
      version: app.getVersion(),
      packaged: app.isPackaged,
      appPath: app.getAppPath(),
      electron: process.versions.electron,
      pid: process.pid,
      ready: app.isReady(),
      userData: app.getPath('userData'),
      windows: windows().map(describeWindow),
    }),
    windows: ({ window }) => (window === undefined ? windows() : matching(window)).map(describeWindow),
    async snapshot({ window }) {
      const w = pick(window)
      return { window: w.id, ...(await page(w, 'snapshot')) }
    },
    find: ({ window, target }) => page(windowFor(window, target), 'find', target),
    text: ({ window }) => page(pick(window), 'text'),
    upload: ({ window, target, files, timeout }) => upload(windowFor(window, target), target, files, timeout),
    drop: ({ window, target, files }) => drop(windowFor(window, target), target, files),
    focus({ window }) {
      const w = pick(window)
      if (w.isMinimized()) w.restore()
      w.show()
      w.focus()
      return describeWindow(w)
    },
    async reveal({ window }) {
      const w = window === undefined ? windows()[0] : pick(window)
      await background.leave()
      if (w?.isMinimized()) w.restore()
      w?.show()
      w?.focus()
      app.focus({ steal: true })
      return { revealed: w?.id ?? null }
    },
    hide() {
      background.enter()
      return { hidden: true }
    },
    close({ window }) {
      const w = pick(window)
      const { id } = w
      setImmediate(() => w.close()) // as its close button would: the app may refuse
      return { closing: id }
    },
    async click({ window, target }) {
      const w = windowFor(window, target)
      await inputReady(w)
      const { x, y, element } = await page(w, 'point', target)
      await clickAt(w, x, y)
      return { clicked: element }
    },
    async type({ window, target, text, append, submit }) {
      const w = windowFor(window, target)
      await inputReady(w)
      const { done, empty, element } = await page(w, 'prepare', target, text, append)
      if (!done) {
        if (text) await cdp(w, 'Input.insertText', { text })
        else if (!append && !empty) await press(w, ['Backspace'])
      }
      if (submit) await press(w, ['Enter'])
      return { typed: element.ref }
    },
    async press({ window, keys }) {
      await press(pick(window), keys)
      return { pressed: keys }
    },
    async screenshot({ window, file }) {
      const image = await pick(window).webContents.capturePage()
      if (image.isEmpty()) throw new Error('The capture is empty: is the window minimised or hidden?')
      fs.writeFileSync(file, image.toPNG())
      return { saved: file, ...image.getSize() }
    },
    // The page's own world, where the app's globals are.
    eval: ({ window, code }) => pick(window).webContents.executeJavaScript(code, true),
    // The main process. `code` is an expression; a function is called with (electron, ...args).
    async main({ code, args = [] }) {
      const value = new Function('electron', 'require', `return (${code})`)(electron, require)
      return typeof value === 'function' ? await value(electron, ...args) : await value
    },
    menu: () => menuTree(Menu.getApplicationMenu() || { items: [] }),
    'menu-click'({ window, labels }) {
      // With no window at all, as on macOS after closing the last, the menu still works.
      const w = window === undefined && !windows().length ? undefined : pick(window)
      w?.focus() // for a handler that asks which window has the focus
      menuClick(labels, w)
      return { clicked: labels, window: w?.id }
    },
    'dialog-answer': ({ window, kind, answer }) => dialogs.answer(kind, answer, window === undefined ? undefined : pick(window).id),
    'dialog-log': () => dialogs.calls,
    'dialog-reset': () => dialogs.reset(),
    logs({ window, since = 0 }) {
      // An id also names a window that has since closed.
      const id = window === undefined ? undefined : /^\d+$/.test(window) ? Number(window) : pick(window).id
      return { lastSeq: seq, messages: logs.filter((m) => m.seq > since && (id === undefined || m.window === id)) }
    },
    quit() {
      setImmediate(() => app.quit())
      return { quitting: true }
    },
  }

  // ---- the socket -----------------------------------------------------------

  const token = crypto.randomBytes(32).toString('hex')
  let directory = null
  let address
  if (process.platform === 'win32') {
    address = `\\\\.\\pipe\\electron-session-ctl-${crypto.randomBytes(8).toString('hex')}`
  } else {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'esc-')) // open to this user only
    address = path.join(directory, 's')
  }

  function authorized(given) {
    const a = Buffer.from(String(given))
    const b = Buffer.from(token)
    return a.length === b.length && crypto.timingSafeEqual(a, b)
  }

  const server = net.createServer((socket) => {
    let data = ''
    socket.setEncoding('utf8')
    socket.on('error', () => {})
    socket.on('data', async function receive(chunk) {
      data += chunk
      if (!data.includes('\n')) return
      socket.off('data', receive)
      let answer
      try {
        const { token: given, method, params } = JSON.parse(data)
        if (!authorized(given)) throw new Error('Wrong token')
        if (!Object.hasOwn(methods, method)) throw new Error(`Unknown method '${method}'`)
        answer = JSON.stringify({ ok: true, result: (await methods[method](params || {})) ?? null })
      } catch (err) {
        answer = JSON.stringify({ ok: false, error: String(err?.message || err) })
      }
      socket.end(answer)
    })
  })
  server.on('error', (err) => console.error(`electron-session-ctl: ${err.message}`))
  server.listen(address, () => {
    fs.mkdirSync(stateDir(), { recursive: true, mode: 0o700 })
    const info = {
      name,
      app: app.getName(),
      version: app.getVersion(),
      packaged: app.isPackaged,
      appPath: app.getAppPath(),
      pid: process.pid,
      socket: address,
      token,
    }
    const file = sessionFile(name)
    fs.writeFileSync(`${file}.${process.pid}`, JSON.stringify(info), { mode: 0o600 })
    fs.renameSync(`${file}.${process.pid}`, file)
  })
  server.unref()

  process.on('exit', () => {
    if (readSession(name)?.pid === process.pid) fs.rmSync(sessionFile(name), { force: true })
    if (directory) fs.rmSync(directory, { recursive: true, force: true })
  })

  globalThis[STARTED] = { session: name }
  return globalThis[STARTED]
}

// In the background, the app takes no focus. On macOS it then cannot become the active app, so it is also missing from
// the Dock and the app switcher. Elsewhere there is no such setting, and its windows are made unable to take the focus.
function backgroundSwitch(app, BrowserWindow) {
  const mac = process.platform === 'darwin'
  let on = false
  let popup = null
  const set = (value) => {
    clearTimeout(popup)
    on = value
    if (mac) app.setActivationPolicy(on ? 'prohibited' : 'regular')
    else for (const window of BrowserWindow.getAllWindows()) window.setFocusable(!on)
  }
  app.on('browser-window-created', (_event, window) => {
    if (on && !mac) window.setFocusable(false)
  })
  return {
    enter: () => set(true),
    async leave() {
      set(false)
      if (mac) await app.dock.show()
    },
    // The first window comes to the front, so that the user knows the app is there.
    afterFirstWindow() {
      app.once('browser-window-created', (_event, first) => {
        setImmediate(() => {
          if (!first.isDestroyed()) first.show()
          app.focus({ steal: true })
        })
        popup = setTimeout(() => set(true), POPUP_MS)
      })
    },
  }
}

// Native dialogs cannot be reached from the page, so a test says beforehand what the next one returns.
// An answer can be kept for one window's dialogs. With nothing queued that fits, the real dialog opens. An app that copied these functions before the hook started is not covered.
function stubDialogs(dialog, BrowserWindow, remember) {
  const KINDS = { open: 'showOpenDialog', save: 'showSaveDialog', message: 'showMessageBox' }
  const queued = { open: [], save: [], message: [] }
  const calls = []
  for (const [kind, method] of Object.entries(KINDS)) {
    for (const sync of [false, true]) {
      const key = sync ? `${method}Sync` : method
      const real = dialog[key]
      dialog[key] = function (...args) {
        const options = args.at(-1) || {}
        const window = args[0] instanceof BrowserWindow ? args[0].id : undefined
        const next = queued[kind].findIndex((a) => a.window === undefined || a.window === window || (a.orNone && !window))
        const stubbed = next >= 0
        remember(calls, { kind, window, title: options.title, message: options.message, buttons: options.buttons, stubbed })
        if (!stubbed) return real.apply(dialog, args)
        const [{ answer, used }] = queued[kind].splice(next, 1)
        used?.()
        let result
        if (kind === 'open') result = { canceled: !answer.paths.length, filePaths: answer.paths }
        else if (kind === 'save') result = { canceled: !answer.path, filePath: answer.path || '' }
        else {
          const index = answer.button === undefined ? -1 : (options.buttons || []).indexOf(answer.button)
          if (index < 0) throw new Error(`electron-session-ctl: the dialog has no button '${answer.button}'`)
          result = { response: index, checkboxChecked: false }
        }
        if (!sync) return Promise.resolve(result)
        if (kind === 'open') return result.canceled ? undefined : result.filePaths
        if (kind === 'save') return result.filePath || undefined
        return result.response
      }
    }
  }
  return {
    calls,
    /** For `upload`: answer the next open dialog ahead of any queued one. Returns how to take that back. */
    expect(window, paths, used) {
      const entry = { answer: { paths }, window, orNone: true, used }
      queued.open.unshift(entry)
      return () => {
        const i = queued.open.indexOf(entry)
        if (i >= 0) queued.open.splice(i, 1)
      }
    },
    answer(kind, answer, window) {
      if (!Object.hasOwn(queued, kind)) throw new Error(`Unknown dialog kind '${kind}'`)
      queued[kind].push({ answer, window })
      return { queued: queued[kind].length }
    },
    reset() {
      for (const list of Object.values(queued)) list.length = 0
      calls.length = 0
      return { reset: true }
    },
  }
}

module.exports = { start }
