// A small app to try the tool on. It has no code for the tool.

const { app, BrowserWindow, Menu, dialog, ipcMain } = require('electron')
const path = require('node:path')

const trace = (kind, text) => console.log(`${new Date().toISOString()} [${kind}] ${text}`)

ipcMain.on('trace-click', (_event, { window, target, name, trusted }) => {
  trace('click', `${window}: ${target}${name ? ` ${JSON.stringify(name)}` : ''} trusted=${trusted}`)
})

ipcMain.handle('pick-file', async (event) => {
  const parent = BrowserWindow.fromWebContents(event.sender)
  const { canceled, filePaths } = await dialog.showOpenDialog(parent, { title: 'Attach a file' })
  return canceled ? null : path.basename(filePaths[0])
})

function openNote(parent) {
  const note = new BrowserWindow({
    width: 420,
    height: 300,
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  })
  note.loadFile(path.join(__dirname, 'note.html'))
}

ipcMain.handle('open-note', () => openNote())

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 640,
    height: 480,
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  })
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: 'appMenu' },
      {
        label: 'Items',
        submenu: [
          {
            label: 'Clear',
            click: () => {
              trace('menu', 'Items > Clear')
              win.webContents.send('clear')
            },
          },
        ],
      },
    ])
  )
  win.loadFile(path.join(__dirname, 'index.html'))
})

app.on('window-all-closed', () => app.quit())
