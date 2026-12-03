'use strict'
// App plugins: <name>.js files, each describing one app, run here in the CLI's own Node.

const fs = require('node:fs')
const path = require('node:path')

const { CtlError } = require('./session.js')

const NAME = /^[a-z0-9][a-z0-9-]*\.js$/
// Plugins that come with this tool, for apps whose repositories hold nothing for it.
const BUILT_IN = path.join(__dirname, '..', 'plugins')

/** In priority order: --plugin-dir, $ELECTRON_SESSION_CTL_PLUGINS, the running app's automation/ folder, plugins/ here. */
function pluginDirs(flagDirs, appDir) {
  const fromEnv = (process.env.ELECTRON_SESSION_CTL_PLUGINS || '').split(path.delimiter).filter(Boolean)
  return [...flagDirs, ...fromEnv, ...(appDir ? [path.join(appDir, 'automation')] : []), BUILT_IN].map((d) => path.resolve(d))
}

function listPlugins(dirs) {
  const found = new Map()
  for (const dir of dirs) {
    let files
    try {
      files = fs.readdirSync(dir)
    } catch {
      continue
    }
    for (const file of files.filter((f) => NAME.test(f)).sort()) {
      const namespace = file.slice(0, -3)
      if (!found.has(namespace)) found.set(namespace, path.join(dir, file))
    }
  }
  return [...found].map(([namespace, file]) => ({ namespace, file }))
}

/** Whether the class, or one it extends, defines a public method of that name. */
function isMethod(cls, name) {
  if (name === 'constructor' || name.startsWith('_')) return false
  for (let proto = cls.prototype; proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    const own = Object.getOwnPropertyDescriptor(proto, name)
    if (own) return typeof own.value === 'function'
  }
  return false
}

async function runPlugin(namespace, args, dirs, app) {
  const entry = listPlugins(dirs).find((p) => p.namespace === namespace)
  if (!entry) throw new CtlError(`No plugin '${namespace}'. Looked in: ${dirs.join(', ') || '(nowhere: use --plugin-dir)'}`)
  const Plugin = require(entry.file)
  if (typeof Plugin !== 'function') throw new CtlError(`${entry.file} must set module.exports to a class`)
  const [command = 'help', ...rest] = args
  const name = command.replace(/-(\w)/g, (_m, c) => c.toUpperCase())
  if (!isMethod(Plugin, name)) throw new CtlError(`Plugin '${namespace}' has no method '${command}'. See: plugin.${namespace} help`)
  // `help` needs no running app.
  const instance = new Plugin(name === 'help' ? null : app())
  return instance[name](...rest)
}

module.exports = { pluginDirs, listPlugins, runPlugin }
