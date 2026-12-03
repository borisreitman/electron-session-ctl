'use strict'
// Plugin for the sample app: a logical view of it.
//
//   electron-session-ctl plugin.sample greet Ada

module.exports = class Plugin {
  constructor(app) {
    this.app = app
  }

  help() {
    return {
      namespace: 'sample',
      methods: {
        greet: 'greet <name> — fill in the name, press Greet, return the greeting.',
        load: 'load — press Load items, wait for them, return them.',
        clear: 'clear — empty the list through the Items menu.',
        attach: 'attach <file> — attach a file, answering the open dialog.',
      },
    }
  }

  _items() {
    return this.app.page(() => [...document.querySelectorAll('li')].map((li) => li.textContent))
  }

  async greet(...words) {
    const name = words.join(' ')
    if (!name) throw new Error('usage: greet <name>')
    await this.app.type('testid:name-input', name)
    await this.app.click('testid:greet')
    await this.app.wait({ text: `Hello, ${name}!` })
    return { greeting: `Hello, ${name}!` }
  }

  async load() {
    await this.app.click('testid:load')
    await this.app.wait({ text: 'Banana' })
    return { items: await this._items() }
  }

  async clear() {
    await this.app.menuClick('Items', 'Clear')
    await this.app.wait({ text: 'Banana', gone: true })
    return { items: await this._items() }
  }

  async attach(file) {
    await this.app.answerOpenDialog(file)
    await this.app.click('testid:attach')
    await this.app.wait({ text: 'File: ' })
    const [found] = await this.app.find('testid:attached')
    return { attached: found.name }
  }
}
