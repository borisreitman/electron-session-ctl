'use strict'
// Preloaded through NODE_OPTIONS=--require, so that an unpackaged Electron app loads the hook with no code of its own.
// Every Node process started from such a shell runs this file, so it does nothing outside an Electron main process,
// and never throws.

if (process.versions.electron && process.type === 'browser') {
  const warn = (err) => console.warn(`electron-session-ctl: not started: ${err?.message || err}`)
  let tries = 0
  // This runs before Electron is set up: try again until `electron` can be used, which is before the app's own code.
  const attempt = () => {
    let app, packaged
    try {
      app = require('electron').app
      packaged = app.isPackaged
    } catch (err) {
      if (++tries < 1000) setImmediate(attempt)
      else warn(err)
      return
    }
    if (packaged) return
    try {
      // Now, before the app can take its single-instance lock; an app that sets its own folder later overrides this.
      const data = process.env.ELECTRON_SESSION_CTL_USER_DATA
      if (data) app.setPath('userData', data)
      // Later, once Electron has read the app's package.json, which names the session.
      app.once('will-finish-launching', () => {
        try {
          require('./index.js').start({ keepUserData: true })
        } catch (err) {
          warn(err)
        }
      })
    } catch (err) {
      warn(err)
    }
  }
  process.nextTick(attempt)
}
