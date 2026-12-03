'use strict'
// What the commands and the plugins can do with a running app.

const fs = require('node:fs')
const path = require('node:path')

const { CtlError, stateDir, findSession, liveSessions, request, alive } = require('./session.js')

const TIMED_OUT = 124
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(check, { timeout = 10, interval = 200, what = 'the condition' } = {}) {
  const end = Date.now() + timeout * 1000
  let last
  for (;;) {
    try {
      const value = await check()
      if (value) return value
      last = undefined
    } catch (err) {
      last = err
    }
    if (Date.now() >= end) throw new CtlError(`Timed out after ${timeout} s waiting for ${what}${last ? `: ${last.message}` : ''}`, TIMED_OUT)
    await sleep(interval)
  }
}

class App {
  constructor(session, window) {
    this.session = session
    this.window = window
  }

  call(method, params = {}) {
    return request(this.session, method, { window: this.window, ...params })
  }

  /** The same app, with another window. */
  inWindow(window) {
    return new App(this.session, window)
  }

  status() { return this.call('status') }
  focus() { return this.call('focus') }
  reveal() { return this.call('reveal') }
  hide() { return this.call('hide') }
  close() { return this.call('close') }
  windows() { return this.call('windows') }
  snapshot() { return this.call('snapshot') }
  find(target) { return this.call('find', { target }) }
  text() { return this.call('text') }
  click(target) { return this.call('click', { target }) }
  type(target, text, { append = false, submit = false } = {}) { return this.call('type', { target, text, append, submit }) }
  press(...keys) { return this.call('press', { keys }) }
  screenshot(file) { return this.call('screenshot', { file: path.resolve(file) }) }
  upload(target, ...files) { return this.call('upload', { target, files: files.map((f) => path.resolve(f)) }) }
  drop(target, ...files) { return this.call('drop', { target, files: files.map((f) => path.resolve(f)) }) }
  menu() { return this.call('menu') }
  menuClick(...labels) { return this.call('menu-click', { labels }) }
  logs(since = 0) { return this.call('logs', { since }) }
  dialogLog() { return this.call('dialog-log') }
  dialogReset() { return this.call('dialog-reset') }
  answerOpenDialog(...paths) { return this.call('dialog-answer', { kind: 'open', answer: { paths: paths.map((p) => path.resolve(p)) } }) }
  answerSaveDialog(file) { return this.call('dialog-answer', { kind: 'save', answer: { path: file && path.resolve(file) } }) }
  answerMessageBox(button) { return this.call('dialog-answer', { kind: 'message', answer: { button } }) }

  /** Run in the page's own world: a string is an expression, a function is called with the arguments. */
  page(code, ...args) {
    const source = typeof code === 'function' ? `(${code})(...${JSON.stringify(args)})` : code
    return this.call('eval', { code: source })
  }

  /** Run in the main process: a string is an expression, a function is called with (electron, ...args). */
  main(code, ...args) {
    return this.call('main', { code: String(code), args })
  }

  waitFor(check, options) { return waitFor(check, options) }

  /** Wait until every `text` is shown and every `target` matches; with `gone`, until none does. With a window and
   *  neither, wait for the window itself to be there, or gone. A closed window shows nothing. */
  wait({ text = [], target = [], gone = false, timeout = 10 } = {}) {
    const texts = [text].flat()
    const targets = [target].flat()
    const bare = !texts.length && !targets.length
    if (bare && this.window === undefined) throw new CtlError('wait needs --text, --target or -w')
    const named = [...texts.map((t) => `text "${t}"`), ...targets.map((t) => `target "${t}"`)]
    const what = (named.join(', ') || `window '${this.window}'`) + (gone ? ' to be gone' : '')
    return waitFor(async () => {
      if (this.window !== undefined) {
        const open = (await this.windows()).length > 0
        if (gone && !open) return { found: false }
        if (bare) return !gone && open && { found: true }
      }
      const shown = texts.length ? (await this.text()).join('\n').toLowerCase() : ''
      const found = texts.map((t) => shown.includes(t.toLowerCase()))
      for (const t of targets) {
        // A stale ref means its element is gone.
        found.push(await this.find(t).then((list) => list.length > 0, (err) => {
          if (err.message.startsWith('Stale ref')) return false
          throw err
        }))
      }
      return found.every((f) => f !== gone) && { found: !gone }
    }, { timeout, what })
  }
}

const connect = ({ session, window } = {}) => new App(findSession(session), window)

/** For an app that is starting: wait until its session is there and a window has loaded. */
function waitForApp({ session, window, timeout = 30 } = {}) {
  return waitFor(async () => {
    const app = connect({ session, window })
    return (await app.windows()).some((w) => w.url && !w.loading) && app
  }, { timeout, what: 'the app and a loaded window' })
}

/** Ask the app to quit; kill it if it stays. */
const quit = async (name, options) => stop(findSession(name), options)

/** Quit the apps named, or with no list, all that are running. A name that fits none stops nothing. */
async function quitSeveral(names, options) {
  const found = names ? names.map((name) => findSession(name)) : liveSessions()
  const sessions = [...new Map(found.map((s) => [s.name, s])).values()]
  // At once, so that one slow app does not hold up the rest.
  const results = await Promise.allSettled(sessions.map((s) => stop(s, options)))
  const failed = results.flatMap((r, i) => (r.status === 'rejected' ? [`${sessions[i].name}: ${r.reason.message}`] : []))
  if (failed.length) throw new CtlError(`Could not quit ${failed.join('; ')}`)
  return results.map((r) => r.value)
}

async function stop(session, { timeout = 10 } = {}) {
  // Not awaited: an app too busy to answer is killed after `timeout` all the same.
  request(session, 'quit', {}, Math.max(timeout, 1) * 1000).catch(() => {})
  let killed = false
  try {
    await waitFor(() => !alive(session.pid), { timeout })
  } catch {
    process.kill(session.pid, 'SIGKILL')
    killed = true
    await waitFor(() => !alive(session.pid), { timeout: 5, what: 'the app to die' })
    fs.rmSync(path.join(stateDir(), `${session.name}.json`), { force: true })
    if (process.platform !== 'win32') fs.rmSync(path.dirname(session.socket), { recursive: true, force: true })
  }
  return { quit: session.name, killed }
}

module.exports = { App, connect, waitForApp, quit, quitSeveral, waitFor }
