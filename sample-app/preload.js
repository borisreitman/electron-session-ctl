const { contextBridge, ipcRenderer } = require('electron')

// Tracing: report each click to the main process, which prints it in the shell. Field values are left out.
window.addEventListener(
  'click',
  (event) => {
    const el = event.target.closest('button, a, label, input, select, textarea, [data-testid]') || event.target
    const name = el.getAttribute('aria-label') || (el.matches('button, a, label') ? el.textContent.trim() : '')
    ipcRenderer.send('trace-click', {
      window: document.title,
      target: el.dataset.testid ? `testid=${el.dataset.testid}` : el.tagName.toLowerCase(),
      name,
      trusted: event.isTrusted, // false for a click made by the page's own script
    })
  },
  true // on the way down, so that a handler which stops the event does not hide it
)

contextBridge.exposeInMainWorld('sample', {
  pickFile: () => ipcRenderer.invoke('pick-file'),
  openNote: () => ipcRenderer.invoke('open-note'),
  onClear: (fn) => ipcRenderer.on('clear', fn),
})
