'use strict'
// Drives the sample app for real: needs `npm install` in sample-app/, and a desktop session.
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { execFile, execFileSync, spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const root = path.join(__dirname, '..')
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'esc-test-'))
process.env.ELECTRON_SESSION_CTL_DIR = path.join(scratch, 'state')
// A home folder of the tests' own, so that the add-on installed for the user is left alone.
process.env.HOME = path.join(scratch, 'home')
process.env.USERPROFILE = process.env.HOME
process.env.LOCALAPPDATA = path.join(process.env.HOME, 'AppData', 'Local')
delete process.env.ELECTRON_RUN_AS_NODE
delete process.env.ELECTRON_SESSION_CTL_SESSION
delete process.env.ELECTRON_SESSION_CTL_USER_DATA
const background = process.env.ELECTRON_SESSION_CTL_BACKGROUND === '1'
// What the line from `addon env` sets, for the tests' home folder, whatever the shell running them has.
const installed =
  process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA, 'electron-session-ctl', 'addon', 'auto.js').replace(/\\/g, '/')
    : path.join(process.env.HOME, '.electron-session-ctl', 'addon', 'auto.js')
process.env.NODE_OPTIONS = `--require="${installed}"`

const { waitForApp, quit, connect } = require('..')
const { request, findSession, liveSessions } = require('../cli/session.js')
const addon = require('../cli/addon.js')

const sample = path.join(root, 'sample-app')
const electron = require(path.join(sample, 'node_modules', 'electron'))
const running = new Set()

// Starts an app as a developer would, with nothing of this tool on the command line.
function start(binary, args, env = {}) {
  const data = fs.mkdtempSync(path.join(scratch, 'data-'))
  const child = spawn(binary, [...args, `--user-data-dir=${data}`], { stdio: 'ignore', env: { ...process.env, ...env } })
  running.add(child)
  child.on('exit', () => running.delete(child))
  return child
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const cli = (...args) =>
  new Promise((resolve) => {
    execFile(process.execPath, [path.join(root, 'cli', 'cli.js'), '-s', 'test', ...args], (err, stdout) =>
      resolve({ code: err ? err.code : 0, out: stdout })
    )
  })

let app
before(async () => {
  // In this process: with NODE_OPTIONS naming the preload, no other starts until it is there.
  addon.install()
  start(electron, [sample], { ELECTRON_SESSION_CTL_SESSION: 'test' })
  app = await waitForApp({ session: 'test' })
})
after(async () => {
  await quit('test').catch(() => {})
  for (const child of running) child.kill('SIGKILL')
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 })
})

test('an app in the background takes no focus after its first window, and its windows stay visible', async () => {
  const child = start(electron, [sample], { ELECTRON_SESSION_CTL_SESSION: 'behind', ELECTRON_SESSION_CTL_BACKGROUND: '1' })
  const behind = await waitForApp({ session: 'behind' })
  await pause(3000)
  await behind.click('testid:new-note')
  await behind.inWindow('url:note.html').wait()
  await behind.inWindow('url:note.html').type('testid:note-input', 'unseen')
  await behind.inWindow('url:note.html').focus()
  const state = await behind.main((electron) =>
    electron.BrowserWindow.getAllWindows().map((w) => ({ visible: w.isVisible(), focused: w.isFocused(), opacity: w.getOpacity() }))
  )
  const expected = { visible: true, focused: false, opacity: 1 }
  assert.deepEqual(state, [expected, expected])
  assert.deepEqual(JSON.parse((await cli('-s', 'behind', '-w', 'url:note.html', 'reveal')).out), { revealed: 2 })
  assert.deepEqual(JSON.parse((await cli('-s', 'behind', 'hide')).out), { hidden: true })
  const shot = path.join(scratch, 'behind.png')
  assert.ok((await cli('-s', 'behind', '-w', 'url:note.html', 'screenshot', shot)).code === 0 && fs.statSync(shot).size > 0)
  const exited = new Promise((resolve) => child.once('exit', resolve))
  await quit('behind')
  await exited
})

test('the app picked up the installed add-on', async () => {
  const status = await app.status()
  assert.equal(status.windows[0].title, 'Sample')
  const { shellLine, ...state } = addon.status()
  assert.deepEqual(state, { path: addon.addonDir(), installed: true, upToDate: true, enabled: true })
  assert.equal((await cli('addon', 'env')).out, `${shellLine}\n`)
  if (process.platform !== 'win32') assert.ok(fs.readFileSync(path.join(sample, '.envrc.example'), 'utf8').endsWith(`\n${shellLine}\n`))
  assert.equal(await app.main((_electron) => Boolean(globalThis[Symbol.for('electron-session-ctl.hook')])), true)
  assert.ok(!fs.readFileSync(path.join(sample, 'main.js'), 'utf8').includes('electron-session-ctl'))
  // The shell line, as a shell reads it, enables the add-on.
  const read =
    process.platform === 'win32'
      ? execFileSync('powershell', ['-NoProfile', '-EncodedCommand', Buffer.from(`$env:NODE_OPTIONS = ''\n${shellLine}\n[Console]::Out.Write($env:NODE_OPTIONS)`, 'utf16le').toString('base64')], { env: process.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      : execFileSync('bash', ['-c', `${shellLine}\nprintf %s "$NODE_OPTIONS"`], { env: { HOME: process.env.HOME }, encoding: 'utf8' })
  assert.equal(read.trim(), process.env.NODE_OPTIONS)
})

test('type and click send trusted input', async () => {
  await app.type('testid:name-input', 'Zoë 名')
  await app.type('testid:name-input', '!', { append: true })
  await app.click('Greet')
  await app.wait({ text: 'Hello, Zoë 名!!' })
  const { messages } = await app.logs()
  assert.ok(messages.some((m) => m.text === 'greeted trusted=true'))
})

test('Enter submits, and an empty text clears', async () => {
  await app.type('testid:name-input', 'Ada', { submit: true })
  await app.wait({ text: 'Hello, Ada!' })
  await app.type('testid:name-input', '')
  assert.equal((await app.find('testid:name-input'))[0].value, '')
})

test('refs work, and bad targets are refused', async () => {
  const { elements } = await app.snapshot()
  const load = elements.find((e) => e.testid === 'load')
  await assert.rejects(app.click('testid:locked'), /disabled/)
  await assert.rejects(app.click('css:button'), /matches \d+ elements/)
  await assert.rejects(app.click('nothing here'), /Nothing matches/)
  await app.click(load.ref)
  await app.wait({ text: 'Banana' })
})

test('a removed element makes its ref stale', async () => {
  const [item] = await app.find('text:Apple')
  await app.menuClick('Items', 'Clear')
  await app.wait({ text: 'Apple', gone: true })
  await assert.rejects(app.click(item.ref), /Stale ref/)
})

test('a covered element is not clicked', async () => {
  await app.page(() => {
    const cover = document.createElement('div')
    cover.id = 'cover'
    cover.style.cssText = 'position:fixed;inset:0'
    document.body.append(cover)
  })
  await assert.rejects(app.click('testid:greet'), /covered/)
  await app.page(() => document.getElementById('cover').remove())
})

test('select, dialogs and the main process', async () => {
  await app.type('testid:color', 'Green')
  assert.equal((await app.find('testid:color'))[0].value, 'g')
  await app.answerOpenDialog(path.join(scratch, 'report.pdf'))
  await app.click('testid:attach')
  await app.wait({ text: 'File: report.pdf' })
  assert.equal((await app.dialogLog()).at(-1).stubbed, true)
  assert.equal(await app.main((electron, n) => electron.BrowserWindow.getAllWindows().length + n, 1), 2)
})

test('screenshot writes a PNG', async () => {
  const file = path.join(scratch, 'shot.png')
  await app.screenshot(file)
  assert.equal(fs.readFileSync(file).subarray(1, 4).toString(), 'PNG')
})

test('a wrong token is refused', async () => {
  await assert.rejects(request({ ...findSession('test'), token: 'nope' }, 'status'), /Wrong token/)
})

test('the command line and the plugin', async () => {
  const greeted = await cli('plugin.sample', 'greet', 'Grace')
  assert.deepEqual(JSON.parse(greeted.out), { greeting: 'Hello, Grace!' })
  assert.deepEqual(JSON.parse((await cli('plugin.sample', 'load')).out), { items: ['Apple', 'Banana'] })
  assert.deepEqual(JSON.parse((await cli('plugin.sample', 'clear')).out), { items: [] })
  assert.match((await cli('snapshot', '--text')).out, /testid=greet/)
  assert.equal((await cli('-w', 'No such window', 'wait', '--timeout', '0.3')).code, 124)
  assert.equal((await cli('wait')).code, 0)
  const late = await cli('wait', '--text', 'never shown', '--timeout', '0.5')
  assert.equal(late.code, 124)
  assert.match(JSON.parse(late.out).error, /Timed out/)
})

test('a plugin from plugins/ here drives the note windows', async () => {
  const note = async (...args) => JSON.parse((await cli('plugin.sample-note', ...args)).out)
  const { note: id } = await note('open')
  assert.deepEqual(await note('list'), { notes: [id] })
  assert.deepEqual(await note('write', id, 'Buy', 'milk'), { note: id, saved: 'Buy milk' })
  assert.deepEqual(await note('check', id, 'Buy', 'milk'), { matches: true })
  assert.match((await note('check', id, 'buy', 'milk')).error, /The note shows/)
  const file = path.join(scratch, 'list.txt')
  fs.writeFileSync(file, 'milk')
  assert.deepEqual(await note('attach', id, file), { note: id, attached: 'list.txt' })
  assert.match((await note('write', '999', 'x')).error, /No note window '999'/)
  assert.deepEqual(await note('close', id), { closed: id })
  const { note: made } = await note('create', 'Call', 'home')
  assert.deepEqual(await note('home'), { closed: [made] })
  assert.deepEqual(await note('list'), { notes: [] })
})

test('files can be uploaded and dropped', async () => {
  const make = (name, content) => {
    const file = path.join(scratch, name)
    fs.writeFileSync(file, content)
    return file
  }
  const a = make('a.txt', 'alpha')
  const b = make('b two.txt', 'beta 名')

  assert.equal((await app.upload('testid:file', a)).via, 'input')
  await app.wait({ text: 'file: a.txt=alpha' })
  await app.upload('testid:hidden-file', a, b)
  await app.wait({ text: 'hidden-file: a.txt=alpha, b two.txt=beta 名' })
  assert.equal((await app.upload('testid:browse', b)).via, 'chooser')
  await app.wait({ text: 'hidden-file: b two.txt=beta 名' })
  assert.equal((await app.upload('testid:import', a)).via, 'chooser')
  await app.wait({ text: 'import: a.txt=alpha' })
  assert.equal((await app.upload('testid:attach', a)).via, 'dialog')
  await app.wait({ text: 'File: a.txt' })
  await app.drop('testid:dropzone', a, b)
  await app.wait({ text: 'drop: a.txt=alpha, b two.txt=beta 名' })

  const { elements } = await app.snapshot()
  const behind = elements.find((e) => e.testid === 'hidden-file')
  assert.equal(hidden.hidden, true)
  await app.upload(hidden.ref, a)
  await app.wait({ text: 'hidden-file: a.txt=alpha' })

  await assert.rejects(app.upload('testid:file', a, b), /one file only/)
  await assert.rejects(app.upload('testid:import', a, b), /one file only/)
  await assert.rejects(app.upload('testid:file', path.join(scratch, 'missing')), /No such file/)
  await assert.rejects(app.call('upload', { target: 'testid:load', files: [a], timeout: 0.5 }), /opened no file chooser/)

  const relative = await new Promise((resolve) =>
    execFile(process.execPath, [path.join(root, 'cli', 'cli.js'), '-s', 'test', 'upload', 'Document', 'a.txt'], { cwd: scratch }, (_e, out) => resolve(out))
  )
  assert.deepEqual(JSON.parse(relative).uploaded.map((f) => fs.realpathSync(f)), [fs.realpathSync(a)])
})

test('several windows are told apart', async () => {
  await app.click('testid:new-note')
  await app.inWindow('Sample note').wait()
  await app.inWindow('Sample').click('testid:new-note') // an exact title wins over part of one
  await app.waitFor(async () => (await app.windows()).filter((w) => w.title === 'Sample note' && !w.loading).length === 2)
  await assert.rejects(app.click('testid:save'), /Several windows match; pick one with -w/)
  await assert.rejects(app.inWindow('Sample note').click('testid:save'), /Several windows match/)

  const [first, second] = (await app.inWindow('url:note.html').windows()).map((w) => app.inWindow(String(w.id)))
  // Both at once, so at most one of them can really have the focus.
  await Promise.all([first.type('testid:note-input', 'one'), second.type('testid:note-input', 'two')])
  await Promise.all([first.click('testid:save'), second.click('testid:save')])
  await first.wait({ text: 'Saved: one' })
  await second.wait({ text: 'Saved: two' })
  const { messages } = await first.logs()
  assert.deepEqual(messages.map((m) => m.text), ['saved trusted=true focused=true'])

  // A ref names its window, and is refused for another.
  const [save] = await first.find('testid:save')
  const [other] = await second.find('testid:save')
  assert.notEqual(save.ref, other.ref)
  await app.click(save.ref)
  await assert.rejects(second.click(save.ref), /is from window/)

  // After a reload, an old ref does not fall on a new element.
  await first.page(() => location.reload())
  await first.waitFor(async () => (await first.text()).includes('Nothing saved'))
  await first.find('testid:save')
  await assert.rejects(app.click(save.ref), /Stale ref/)

  // An answer kept for one window is not used up by another's dialog.
  await second.answerOpenDialog(path.join(scratch, 'second.txt'))
  await first.answerOpenDialog(path.join(scratch, 'first.txt'))
  await first.click('testid:attach')
  await first.wait({ text: 'File: first.txt' })
  await second.click('testid:attach')
  await second.wait({ text: 'File: second.txt' })

  // A hidden window can still be driven.
  await app.main((electron, id) => electron.BrowserWindow.fromId(id).hide(), Number(second.window))
  await second.type('testid:note-input', 'unseen')
  await second.click('testid:save')
  await second.wait({ text: 'Saved: unseen' })

  await first.close()
  await first.wait({ gone: true })
  await assert.rejects(app.click(save.ref), /its window is closed/)
  await second.close()
  await app.inWindow('url:note.html').wait({ gone: true })
  assert.equal((await app.windows()).length, 1)
})

// Makes a built app out of the sample: Electron under another name, with the app inside it, which starts the hook.
function buildSample(testBuild) {
  const bundle = path.join(scratch, testBuild ? 'test-build' : 'release', 'Sample.app')
  fs.mkdirSync(path.dirname(bundle))
  execFileSync('cp', ['-cR', path.resolve(electron, '..', '..', '..'), bundle])
  const contents = path.join(bundle, 'Contents')
  fs.renameSync(path.join(contents, 'MacOS', 'Electron'), path.join(contents, 'MacOS', 'Sample'))
  execFileSync('plutil', ['-replace', 'CFBundleExecutable', '-string', 'Sample', path.join(contents, 'Info.plist')])
  const inside = path.join(contents, 'Resources', 'app')
  fs.mkdirSync(inside)
  for (const file of ['package.json', 'main.js', 'preload.js', 'index.html', 'page.js', 'note.html', 'note.js'])
    fs.copyFileSync(path.join(root, 'sample-app', file), path.join(inside, file))
  if (testBuild) {
    const main = path.join(inside, 'main.js')
    const line = `require(${JSON.stringify(path.join(addon.addonDir(), 'index.js'))}).start({ allowPackaged: true })\n`
    fs.writeFileSync(main, line + fs.readFileSync(main, 'utf8'))
  }
  return path.join(contents, 'MacOS', 'Sample')
}

const macOnly = { skip: process.platform !== 'darwin' && 'builds a macOS bundle' }

test('an installed app and a dev app are told apart', macOnly, async () => {
  start(electron, [sample])
  const dev = await waitForApp({ session: 'esc-sample-app-dev' })
  start(buildSample(true), [])
  const installed = await waitForApp({ session: 'esc-sample-app-installed' })
  try {
    assert.equal((await dev.status()).packaged, false)
    assert.equal((await installed.status()).packaged, true)
    assert.match((await cli('-s', 'esc-sample-app-d', 'status')).out, /"packaged": false/) // the later -s wins
    assert.throws(() => findSession('esc-'), /fits several sessions/)
    assert.throws(() => findSession(), /Several sessions, pick one with -s/)

    await dev.type('testid:name-input', 'dev', { submit: true })
    await connect({ session: 'esc-sample-app-i' }).type('testid:name-input', 'installed', { submit: true })
    await dev.wait({ text: 'Hello, dev!' })
    await installed.wait({ text: 'Hello, installed!' })

    const listed = JSON.parse((await cli('sessions')).out)
    assert.equal(listed.length, 3)
    assert.ok(listed.every((s) => s.app && s.appPath && !s.token && !s.socket))
  } finally {
    await quit('esc-sample-app-dev')
    await quit('esc-sample-app-installed')
  }
})

test('a released build does not load the add-on', macOnly, async () => {
  const child = start(buildSample(false), [])
  await pause(3000)
  assert.equal(child.exitCode, null)
  assert.deepEqual(liveSessions().map((s) => s.name), ['test'])
  child.kill()
})

// An app with nothing for the tool in it, written either way.
function bareApp(name, type, imports) {
  const dir = path.join(scratch, name)
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, type, main: 'main.js' }))
  fs.writeFileSync(path.join(dir, 'main.js'), `${imports}
app.whenReady().then(() => new BrowserWindow().loadURL('data:text/html,<title>Bare</title>Ready'))
`)
  return dir
}

for (const [type, imports] of [
  ['commonjs', "const { app, BrowserWindow } = require('electron')"],
  ['module', "import { app, BrowserWindow } from 'electron'"],
]) {
  test(`an unmodified ${type} app picks up the add-on, under its own name and user data`, async () => {
    const name = `bare-${type}`
    const data = path.join(scratch, `${name}-data`)
    start(electron, [bareApp(name, type, imports)], { ELECTRON_SESSION_CTL_USER_DATA: data })
    const bare = await waitForApp({ session: `${name}-dev` })
    try {
      await bare.wait({ text: 'Ready' })
      // `start` passes --user-data-dir, which the variable overrides.
      assert.equal(fs.realpathSync((await bare.status()).userData), fs.realpathSync(data))
    } finally {
      await quit(`${name}-dev`)
    }
  })
}

test('a shell without the line leaves apps alone', async () => {
  const child = start(electron, [sample], { NODE_OPTIONS: '' })
  await pause(3000)
  assert.equal(child.exitCode, null)
  assert.deepEqual(liveSessions().map((s) => s.name), ['test'])
  child.kill()
})

test('several apps are quit by name or all at once, and a busy one is killed', async () => {
  // A state folder of their own, so that --all leaves the other tests' app alone.
  const shared = process.env.ELECTRON_SESSION_CTL_DIR
  process.env.ELECTRON_SESSION_CTL_DIR = path.join(scratch, 'several')
  try {
    const apps = {}
    for (const name of ['one', 'two', 'three', 'busy']) {
      start(electron, [sample], { ELECTRON_SESSION_CTL_SESSION: name })
      apps[name] = await waitForApp({ session: name })
    }
    const run = (...args) =>
      new Promise((resolve) => {
        const env = { ...process.env, ELECTRON_SESSION_CTL_SESSION: 'two' }
        execFile(process.execPath, [path.join(root, 'cli', 'cli.js'), ...args], { env }, (_e, out) => resolve(JSON.parse(out)))
      })
    const names = () => liveSessions().map((s) => s.name).sort()

    assert.match((await run('quit', 'one', 'nobody')).error, /No running session 'nobody'/)
    assert.match((await run('quit', 'one', '--all')).error, /usage/)
    assert.match((await run('status', '--all')).error, /quit only/)
    assert.deepEqual(names(), ['busy', 'one', 'three', 'two'])

    assert.deepEqual(await run('quit', 'on', 'one'), [{ quit: 'one', killed: false }])
    assert.deepEqual(names(), ['busy', 'three', 'two'])
    // With no name, the selected app, as for other commands.
    assert.deepEqual(await run('quit'), { quit: 'two', killed: false })
    assert.deepEqual(names(), ['busy', 'three'])

    await apps.busy.main(() => void setTimeout(() => { for (;;); }, 100))
    await pause(500)
    const began = Date.now()
    const all = await run('quit', '--all', '--timeout', '2')
    assert.deepEqual(all.sort((a, b) => a.quit.localeCompare(b.quit)), [{ quit: 'busy', killed: true }, { quit: 'three', killed: false }])
    assert.ok(Date.now() - began < 10000)
    assert.deepEqual(names(), [])
    assert.deepEqual(await run('quit', '--all'), [])
  } finally {
    process.env.ELECTRON_SESSION_CTL_DIR = shared
  }
})

test('quit ends the app, and an uninstalled add-on leaves the shell line harmless', async () => {
  assert.deepEqual(await quit('test'), { quit: 'test', killed: false })
  assert.throws(() => findSession('test'), /No running session/)
  const { installed, enabled } = addon.uninstall()
  assert.deepEqual({ installed, enabled }, { installed: false, enabled: true })
  assert.equal(execFileSync(process.execPath, ['-e', 'process.stdout.write("ran")'], { encoding: 'utf8' }), 'ran')
  const child = start(electron, [sample])
  await pause(3000)
  assert.equal(child.exitCode, null)
  assert.deepEqual(liveSessions(), [])
  child.kill()
})
