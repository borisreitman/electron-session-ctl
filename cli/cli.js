#!/usr/bin/env node
'use strict'

const { CtlError, findSession, liveSessions } = require('./session.js')
const { connect, waitForApp, quit, quitSeveral, waitFor } = require('./app.js')
const addon = require('./addon.js')
const { pluginDirs, listPlugins, runPlugin } = require('./plugins.js')

const HELP = `electron-session-ctl: drive an Electron app from the shell, for integration tests

  addon install | uninstall | status    the hook, in ~/.electron-session-ctl/addon
  addon env                             the line for your shell profile, so that apps load it
  quit [--timeout S]                    stop the app: asked to exit, killed if it stays
  quit <name>... | quit --all           stop the apps named, or every running one
  sessions                              running apps
  status | windows
  focus | close                         the window named by -w
  reveal | hide                         bring the app forward to look at it; send it to the background
  snapshot [--text]                     elements on screen, with refs
  find <target> | text
  click <target>
  type <target> <text> [--append] [--submit]
  type --focused <text> [--submit]
  upload <target> <file>...             a file input, or a button that asks for a file
  drop <target> <file>...               drag files onto an element
  press <key>...                        Enter, Tab, Escape, ArrowDown, Shift+Tab, Meta+k, ...
  wait [--timeout S]                    until the app is up, with a loaded window
  wait [--text S]... [--target T]... [--gone] [--timeout S]      exit code 124 on timeout
  -w W wait [--gone]                    until that window opens, or closes
  screenshot [path]
  eval <expression> [--main]            in the page, or in the main process (electron, require)
  menu                                  the application menu
  menu click <menu> <item>...
  dialog open <path>... | dialog open --cancel      answer the next open dialog
  dialog save <path> | dialog save --cancel
  dialog message <button label>
  dialog log | dialog reset
  logs [--since SEQ]                    the pages' console messages
  plugins                               list them
  plugin.<name> [method] [args...]

  -s, --session NAME    which app, by name or unique beginning ($ELECTRON_SESSION_CTL_SESSION).
                        An app is named <app>-dev or <app>-installed unless told
  -w, --window W        window id, title (or part of it), or url:<part of the address>.
                        Needed when several windows are open, except with a ref
  --plugin-dir DIR      where plugins are (repeatable)

Targets: a ref (w1d1e4), testid:X, id:X, text:X, css:SELECTOR, or a bare test id, id or exact name.
Use -- before text that starts with a dash.`

const VALUE = new Set(['session', 'window', 'plugin-dir', 'timeout', 'text', 'target', 'since'])
const FLAG = new Set(['all', 'append', 'submit', 'focused', 'gone', 'main', 'cancel', 'help'])
const SHORT = { '-s': '--session', '-w': '--window', '-h': '--help' }

function parse(argv) {
  const words = []
  const options = { text: [], target: [], 'plugin-dir': [] }
  const after = []
  const command = () => words[0]
  for (let i = 0; i < argv.length; i++) {
    const arg = SHORT[argv[i]] || argv[i]
    if (arg === '--') {
      after.push(...argv.slice(i + 1))
      break
    }
    if (!arg.startsWith('--')) {
      words.push(arg)
      continue
    }
    const key = arg.slice(2)
    // `text` is also an option only for `wait`, and `--text` a flag for `snapshot`.
    if (key === 'text' && command() === 'snapshot') options.lines = true
    else if (FLAG.has(key)) options[key] = true
    else if (VALUE.has(key)) {
      const value = argv[++i]
      if (value === undefined) throw new CtlError(`${arg} needs a value`)
      if (Array.isArray(options[key])) options[key].push(value)
      else options[key] = value
    } else throw new CtlError(`Unknown option ${arg}`)
  }
  return { words, options, after }
}

function seconds(value, fallback) {
  if (value === undefined) return fallback
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) throw new CtlError(`Not a duration in seconds: ${value}`)
  return n
}

function need(args, count, usage) {
  if (args.length < count) throw new CtlError(`usage: ${usage}`)
}

function exactly(args, count, usage) {
  if (args.length !== count) throw new CtlError(`usage: ${usage}`)
}

const line = (e) =>
  [e.ref, e.role || (e.type ? `${e.tag}:${e.type}` : e.tag), JSON.stringify(e.name), e.testid && `testid=${e.testid}`, e.id && `id=${e.id}`,
    e.value !== undefined && `value=${JSON.stringify(e.value)}`, e.checked !== undefined && (e.checked ? 'checked' : 'unchecked'), e.disabled && 'disabled', e.hidden && 'hidden']
    .filter(Boolean).join(' ')

async function run(argv) {
  const { words, options, after } = parse(argv)
  const [command, ...rest] = words
  const args = [...rest, ...after]
  const session = options.session || process.env.ELECTRON_SESSION_CTL_SESSION
  const app = () => connect({ session, window: options.window })

  if (options.all && command !== 'quit') throw new CtlError('--all goes with quit only')

  if (!command || command === 'help' || options.help) return { help: HELP }

  if (command.startsWith('plugin.') || command === 'plugins') {
    let appDir
    try {
      const found = findSession(session)
      // Sources only: a built app keeps its files in an archive.
      appDir = found.packaged ? undefined : found.appPath
    } catch {}
    const dirs = pluginDirs(options['plugin-dir'], appDir)
    if (command === 'plugins') return listPlugins(dirs)
    return runPlugin(command.slice('plugin.'.length), args, dirs, app)
  }

  switch (command) {
    case 'addon': {
      exactly(args, 1, 'addon install|uninstall|status|env')
      if (args[0] === 'env') return { raw: `${addon.SHELL_LINE}\n` }
      if (!['install', 'uninstall', 'status'].includes(args[0])) throw new CtlError('usage: addon install|uninstall|status|env')
      return addon[args[0]]()
    }
    case 'quit': {
      const timeout = seconds(options.timeout, 10)
      // Names and --all say which apps, so $ELECTRON_SESSION_CTL_SESSION does not count with them.
      if ((options.all && args.length) || (options.session && (options.all || args.length)))
        throw new CtlError('usage: quit [-s NAME] | quit <name>... | quit --all')
      if (options.all) return quitSeveral(undefined, { timeout })
      return args.length ? quitSeveral(args, { timeout }) : quit(session, { timeout })
    }
    case 'sessions':
      return liveSessions().map(({ socket, token, ...shown }) => shown)
    case 'status':
      return app().status()
    case 'windows':
      return app().windows()
    case 'snapshot': {
      const result = await app().snapshot()
      return options.lines ? { lines: result.elements.map(line) } : result
    }
    case 'find':
      exactly(args, 1, 'find <target>')
      return app().find(args[0])
    case 'text':
      return app().text()
    case 'click':
      exactly(args, 1, 'click <target>')
      return app().click(args[0])
    case 'type': {
      const usage = 'type <target> <text> | type --focused <text>'
      exactly(args, options.focused ? 1 : 2, usage)
      const [target, text] = options.focused ? [null, args[0]] : args
      return app().type(target, text, { append: options.append, submit: options.submit })
    }
    case 'press':
      need(args, 1, 'press <key>...')
      return app().press(...args)
    case 'upload':
    case 'drop':
      need(args, 2, `${command} <target> <file>...`)
      return app()[command](...args)
    case 'wait': {
      const timeout = seconds(options.timeout, 10)
      if (!options.text.length && !options.target.length && !options.window) {
        await waitForApp({ session, timeout })
        return { found: true }
      }
      const began = Date.now()
      // An app that is still starting has no session yet, so wait for that too.
      const running = await waitFor(app, { timeout, what: 'the app' })
      const left = Math.max(0, timeout - (Date.now() - began) / 1000)
      return running.wait({ text: options.text, target: options.target, gone: options.gone, timeout: left })
    }
    case 'focus':
      return app().focus()
    case 'close':
      return app().close()
    case 'reveal':
      return app().reveal()
    case 'hide':
      return app().hide()
    case 'screenshot':
      return app().screenshot(args[0] || 'screenshot.png')
    case 'eval':
      exactly(args, 1, 'eval <expression> [--main]')
      return options.main ? app().main(args[0]) : app().page(args[0])
    case 'menu': {
      if (!args.length) return app().menu()
      if (args[0] !== 'click' || args.length < 3) throw new CtlError('usage: menu | menu click <menu> <item>...')
      return app().menuClick(...args.slice(1))
    }
    case 'dialog': {
      const [kind, ...values] = args
      if (kind === 'log') return app().dialogLog()
      if (kind === 'reset') return app().dialogReset()
      if (kind === 'open' && (options.cancel ? !values.length : values.length)) return app().answerOpenDialog(...values)
      if (kind === 'save' && values.length === (options.cancel ? 0 : 1)) return app().answerSaveDialog(values[0])
      if (kind === 'message' && values.length === 1) return app().answerMessageBox(values[0])
      throw new CtlError('usage: dialog open <path>...|--cancel, save <path>|--cancel, message <button>, log, reset')
    }
    case 'logs':
      return app().logs(Number(options.since || 0))
    default:
      throw new CtlError(`Unknown command '${command}'. See: help`)
  }
}

run(process.argv.slice(2)).then(
  (result) => {
    if (result?.raw) process.stdout.write(result.raw)
    else if (result?.help && typeof result.help === 'string') console.log(result.help)
    else if (result?.lines) console.log(result.lines.join('\n'))
    else console.log(JSON.stringify(result ?? null, null, 2))
  },
  (err) => {
    console.log(JSON.stringify({ error: err.message }))
    process.exitCode = err.exitCode || 1
  }
)
