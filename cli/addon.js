'use strict'
// The hook as an add-on: copied to one place in the user's folders, which NODE_OPTIONS in the user's shell points at.

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const FILES = ['hook/index.js', 'hook/page.js', 'hook/keys.js', 'cli/session.js']
const PRELOAD = 'auto.js'

const WINDOWS = process.platform === 'win32'

// The one line a shell profile needs: sh, or PowerShell on Windows. The home folder is left for the shell, and the
// inner quotes allow spaces in it. In quotes, NODE_OPTIONS reads a backslash as an escape, hence the forward slashes.
// The check matters: with NODE_OPTIONS naming a file that is not there, no Node program starts.
const SHELL_LINE = WINDOWS
  ? '$esc = "$env:LOCALAPPDATA\\electron-session-ctl\\addon\\auto.js"; if (Test-Path -LiteralPath $esc) { $env:NODE_OPTIONS = "$env:NODE_OPTIONS --require=`"$($esc.Replace(\'\\\', \'/\'))`"" }'
  : 'if [ -f "$HOME/.electron-session-ctl/addon/auto.js" ]; then export NODE_OPTIONS="${NODE_OPTIONS:-} --require=\\"$HOME/.electron-session-ctl/addon/auto.js\\""; fi'

// Left behind by `uninstall`: a shell that still names the file would otherwise fail to start any Node program.
const REMOVED = "// electron-session-ctl is uninstalled. Delete this file once no shell profile names it in NODE_OPTIONS.\n"

const addonDir = () =>
  WINDOWS
    ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'electron-session-ctl', 'addon')
    : path.join(os.homedir(), '.electron-session-ctl', 'addon')

/** Every file of the add-on and what it should hold. */
function contents() {
  const { version } = require('../package.json')
  return new Map([
    ['index.js', "'use strict'\nmodule.exports = require('./hook/index.js')\n"],
    [PRELOAD, fs.readFileSync(path.join(ROOT, 'hook', PRELOAD), 'utf8')],
    ['package.json', `${JSON.stringify({ name: 'electron-session-ctl-addon', version, type: 'commonjs' }, null, 2)}\n`],
    ...FILES.map((file) => [file, fs.readFileSync(path.join(ROOT, file), 'utf8')]),
  ])
}

function status() {
  const dir = addonDir()
  const installed = fs.existsSync(path.join(dir, 'index.js'))
  const same = ([file, text]) => {
    try {
      return fs.readFileSync(path.join(dir, file), 'utf8') === text
    } catch {
      return false
    }
  }
  // Whether this shell would have apps load it.
  const slashes = (text) => (WINDOWS ? text.replace(/\\/g, '/').toLowerCase() : text)
  const enabled = slashes(process.env.NODE_OPTIONS || '').includes(slashes(path.join(dir, PRELOAD)))
  return { path: dir, installed, ...(installed ? { upToDate: [...contents()].every(same) } : {}), enabled, shellLine: SHELL_LINE }
}

/** Install, or replace what is there. Apps already running keep the hook they loaded. */
function install() {
  const dir = addonDir()
  fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 })
  const fresh = fs.mkdtempSync(`${dir}-`)
  for (const [file, text] of contents()) {
    fs.mkdirSync(path.dirname(path.join(fresh, file)), { recursive: true })
    fs.writeFileSync(path.join(fresh, file), text)
  }
  fs.rmSync(dir, { recursive: true, force: true })
  fs.renameSync(fresh, dir)
  return status()
}

function uninstall() {
  const dir = addonDir()
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, PRELOAD), REMOVED)
  }
  return status()
}

module.exports = { SHELL_LINE, addonDir, install, uninstall, status }
