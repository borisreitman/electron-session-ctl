'use strict'
// Where running apps announce themselves, and how to talk to one. Used by both the CLI and the hook.

const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

class CtlError extends Error {
  constructor(message, exitCode = 1) {
    super(message)
    this.exitCode = exitCode
  }
}

function stateDir(env = process.env) {
  return env.ELECTRON_SESSION_CTL_DIR || path.join(os.homedir(), '.cache', 'electron-session-ctl')
}

function checkName(name) {
  if (!NAME.test(name)) throw new CtlError(`Bad session name '${name}': use letters, digits, '.', '_' and '-'`)
  return name
}

/** The name an app's session gets unless one is given: the app's, and which kind of build it is. */
function defaultName(appName, packaged) {
  const slug = String(appName).toLowerCase().replace(/[^a-z0-9._]+/g, '-').replace(/^[._-]+|-+$/g, '')
  return `${slug || 'app'}-${packaged ? 'installed' : 'dev'}`
}

const sessionFile = (name) => path.join(stateDir(), `${checkName(name)}.json`)

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err.code === 'EPERM'
  }
}

function readSession(name) {
  try {
    return JSON.parse(fs.readFileSync(sessionFile(name), 'utf8'))
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
}

/** Sessions whose process is still there. */
function liveSessions() {
  let files
  try {
    files = fs.readdirSync(stateDir())
  } catch {
    return []
  }
  return files
    .filter((f) => f.endsWith('.json'))
    .map((f) => readSession(f.slice(0, -5)))
    .filter((s) => s && alive(s.pid))
}

const listed = (sessions) => sessions.map((s) => s.name).join(', ')

/** The session of that name, or whose name begins so; with none named, the only one. Never guesses between several. */
function findSession(wanted) {
  const live = liveSessions()
  if (wanted) {
    checkName(wanted)
    const exact = live.find((s) => s.name === wanted)
    const found = exact ? [exact] : live.filter((s) => s.name.startsWith(wanted))
    if (found.length === 1) return found[0]
    if (found.length) throw new CtlError(`'${wanted}' fits several sessions: ${listed(found)}`)
    throw new CtlError(`No running session '${wanted}'. Running: ${listed(live) || 'none'}`)
  }
  if (live.length === 1) return live[0]
  if (!live.length) throw new CtlError('No running session. Is the app running, from a shell with the add-on enabled? See `addon status`')
  throw new CtlError(`Several sessions, pick one with -s: ${listed(live)}`)
}

/** One request on one connection: a line of JSON each way. */
function request(session, method, params = {}, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(session.socket)
    let data = ''
    const fail = (message) => {
      socket.destroy()
      reject(new CtlError(message))
    }
    socket.setEncoding('utf8')
    socket.setTimeout(timeoutMs, () =>
      fail(`No answer to '${method}' within ${timeoutMs / 1000} s. Is a native dialog open, or the main process busy?`)
    )
    socket.on('connect', () => socket.write(`${JSON.stringify({ token: session.token, method, params })}\n`))
    socket.on('data', (chunk) => (data += chunk))
    socket.on('error', (err) => fail(`Cannot reach session '${session.name}': ${err.message}`))
    socket.on('end', () => {
      let answer
      try {
        answer = JSON.parse(data)
      } catch {
        return fail(`The app closed the connection during '${method}'`)
      }
      if (answer.ok) resolve(answer.result)
      else reject(new CtlError(answer.error))
    })
  })
}

module.exports = { CtlError, stateDir, checkName, defaultName, sessionFile, readSession, liveSessions, findSession, request, alive }
