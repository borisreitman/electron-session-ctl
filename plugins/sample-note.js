'use strict'
// Plugin for the note windows of the sample app. It shows what a plugin needs for an app with several windows.
//
//   electron-session-ctl plugin.sample-note create Buy milk    # { "note": "2", "saved": "Buy milk" }
//   electron-session-ctl plugin.sample-note check 2 Buy milk

const path = require('node:path')

const SELECTORS = {
  new_note: 'testid:new-note',
  input: 'testid:note-input',
  save: 'testid:save',
  saved: 'testid:saved',
  attach: 'testid:attach',
}

module.exports = class Plugin {
  constructor(app) {
    this.app = app
  }

  help() {
    return {
      namespace: 'sample-note',
      methods: {
        open: 'open — press New note in the main window, wait for the note window, return its id.',
        list: 'list — the ids of the open note windows.',
        home: 'home — close every note window.',
        create: 'create <text> — open a note and save the text in it.',
        write: 'write <id> <text> — replace the note, press Save, wait until it shows as saved.',
        check: 'check <id> <text> — fail unless the note shows exactly this as saved.',
        attach: 'attach <id> <file> — attach a file to the note.',
        close: 'close <id> — close the note window.',
      },
    }
  }

  _notes() {
    return this.app.inWindow('url:note.html').windows()
  }

  _text(usage, words) {
    const text = words.join(' ')
    if (!text) throw new Error(`usage: ${usage} <text>`)
    return text
  }

  async _note(id) {
    const notes = await this._notes()
    if (!notes.some((w) => String(w.id) === id)) throw new Error(`No note window '${id}'. See: list`)
    return this.app.inWindow(id)
  }

  async open() {
    const before = new Set((await this._notes()).map((w) => w.id))
    await this.app.inWindow('Sample').click(SELECTORS.new_note)
    const opened = await this.app.waitFor(
      async () => (await this._notes()).find((w) => !before.has(w.id) && !w.loading),
      { what: 'the new note window' }
    )
    return { note: String(opened.id) }
  }

  async list() {
    return { notes: (await this._notes()).map((w) => String(w.id)) }
  }

  async home() {
    const { notes } = await this.list()
    for (const id of notes) await this.close(id)
    return { closed: notes }
  }

  async create(...words) {
    const text = this._text('create', words)
    const { note } = await this.open()
    return this.write(note, text)
  }

  async write(id, ...words) {
    const text = this._text('write <id>', words)
    const note = await this._note(id)
    await note.type(SELECTORS.input, text)
    await note.click(SELECTORS.save)
    await note.wait({ text: `Saved: ${text}` })
    return { note: id, saved: text }
  }

  async check(id, ...words) {
    const expected = `Saved: ${this._text('check <id>', words)}`
    const note = await this._note(id)
    // `wait` ignores case and accepts a part, so compare what the page holds.
    const shown = await note.page(() => document.querySelector('[data-testid="saved"]').textContent)
    if (shown !== expected) throw new Error(`The note shows '${shown}', not '${expected}'`)
    return { matches: true }
  }

  async attach(id, file) {
    if (!id || !file) throw new Error('usage: attach <id> <file>')
    const note = await this._note(id)
    await note.upload(SELECTORS.attach, file)
    await note.wait({ text: `File: ${path.basename(file)}` })
    return { note: id, attached: path.basename(file) }
  }

  async close(id) {
    if (!id) throw new Error('usage: close <id>')
    const note = await this._note(id)
    await note.close()
    await note.wait({ gone: true })
    return { closed: id }
  }
}
