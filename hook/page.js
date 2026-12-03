'use strict'
// Runs in the page, in an isolated world: it shares the DOM with the app, but not its JavaScript globals.
// `pageAgent` is sent there as source text, so it must not use anything outside itself.

function pageAgent(prefix) {
  if (globalThis.__esc) return
  const refs = new WeakMap() // element -> "w<window>d<document>e<n>", kept for as long as the element lives
  const byRef = new Map()
  let count = 0

  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim()
  const INTERACTIVE =
    'a[href],button,input,select,textarea,summary,[role],[tabindex],[contenteditable=""],[contenteditable="true"],[onclick],[data-testid]'
  const TEXT_INPUTS = ['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number']

  function visible(el) {
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return false
    return el.checkVisibility({ visibilityProperty: true })
  }

  function name(el) {
    const labelled = el.getAttribute('aria-labelledby')
    if (labelled) {
      const text = clean(labelled.split(/\s+/).map((id) => document.getElementById(id)?.textContent).join(' '))
      if (text) return text
    }
    if (el.getAttribute('aria-label')) return clean(el.getAttribute('aria-label'))
    if (el.labels?.length) return clean(el.labels[0].innerText)
    if (el.matches('input[type=button],input[type=submit],input[type=reset]')) return clean(el.value)
    if (el.matches('input,textarea,select')) return clean(el.placeholder || el.title)
    return clean(el.innerText || el.getAttribute('alt') || el.title).slice(0, 200)
  }

  function describe(el) {
    let ref = refs.get(el)
    if (!ref) {
      ref = `${prefix}e${++count}`
      refs.set(el, ref)
      byRef.set(ref, new WeakRef(el))
    }
    const out = { ref, tag: el.tagName.toLowerCase(), name: name(el) }
    if (el.type && el.tagName === 'INPUT') out.type = el.type
    if (el.getAttribute('role')) out.role = el.getAttribute('role')
    if (el.dataset.testid) out.testid = el.dataset.testid
    if (el.id) out.id = el.id
    if (el.matches('input,textarea,select')) out.value = el.type === 'password' ? '(password)' : el.value
    if (el.matches('input[type=checkbox],input[type=radio]')) out.checked = el.checked
    if (disabled(el)) out.disabled = true
    if (!visible(el)) out.hidden = true
    return out
  }

  const disabled = (el) => el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true'
  const fileInputs = () => [...document.querySelectorAll('input[type=file]')]
  // File inputs are often hidden behind a styled button, so they are listed all the same.
  const all = () => [...document.querySelectorAll(INTERACTIVE)].filter((el) => visible(el) || el.matches('input[type=file]'))

  function matches(target) {
    if (/^w\d+d\d+e\d+$/.test(target)) {
      const el = byRef.get(target)?.deref()
      if (!el || !el.isConnected) throw new Error(`Stale ref ${target}: take a new snapshot`)
      return [el]
    }
    const [, kind, value] = /^(testid|id|text|css):([\s\S]*)$/.exec(target) || [null, null, target]
    const everything = () => [...document.querySelectorAll('*')].filter(visible)
    if (kind === 'css') return [...document.querySelectorAll(value)].filter(visible)
    if (kind === 'testid') return everything().filter((el) => el.dataset.testid === value)
    if (kind === 'id') return everything().filter((el) => el.id === value)
    if (kind === 'text') return byName(value)
    for (const test of [(el) => el.dataset.testid === value, (el) => el.id === value]) {
      const found = everything().filter(test)
      if (found.length) return found
    }
    return byName(value)
  }

  // Controls of that name; failing those, the innermost elements showing exactly that text.
  function byName(value) {
    const wanted = clean(value)
    const controls = all().filter((el) => name(el) === wanted)
    if (controls.length) return controls
    const showing = [...document.body.querySelectorAll('*')].filter((el) => visible(el) && clean(el.innerText) === wanted)
    return showing.filter((el) => !showing.some((other) => other !== el && el.contains(other)))
  }

  function one(target) {
    const found = matches(target)
    if (!found.length) throw new Error(`Nothing matches '${target}'`)
    if (found.length > 1)
      throw new Error(`'${target}' matches ${found.length} elements: ${found.slice(0, 5).map((el) => describe(el).ref).join(', ')}`)
    return found[0]
  }

  // Where to click, after making sure that a click there would reach the element.
  function point(target) {
    const el = one(target)
    if (disabled(el)) throw new Error(`'${target}' is disabled`)
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
    const r = el.getBoundingClientRect()
    const x = r.x + r.width / 2
    const y = r.y + r.height / 2
    const hit = document.elementFromPoint(x, y)
    const reaches = hit && (el.contains(hit) || [...(el.labels || [])].some((l) => l.contains(hit)))
    if (!reaches) throw new Error(`'${target}' is covered by ${hit ? `<${hit.tagName.toLowerCase()}> "${name(hit).slice(0, 40)}"` : 'nothing clickable'}`)
    return { x, y, element: describe(el) }
  }

  // The file input a target names, hidden or not, marked so that the main process can find it. Null if it names none.
  function fileInput(target, count, mark) {
    let found
    if (/^w\d+d\d+e\d+$/.test(target)) found = matches(target).filter((el) => el.matches('input[type=file]'))
    else {
      const [, kind, value] = /^(testid|id|text|css):([\s\S]*)$/.exec(target) || [null, null, target]
      const tests = {
        css: (el) => el.matches(value),
        testid: (el) => el.dataset.testid === value,
        id: (el) => el.id === value,
        text: (el) => name(el) === clean(value),
      }
      const inputs = fileInputs()
      found = (kind ? [kind] : ['testid', 'id', 'text']).map((k) => inputs.filter(tests[k])).find((l) => l.length) || []
    }
    if (!found.length) return null
    if (found.length > 1) throw new Error(`'${target}' matches ${found.length} file inputs: ${found.map((el) => describe(el).ref).join(', ')}`)
    const el = found[0]
    if (disabled(el)) throw new Error(`'${target}' is disabled`)
    if (count > 1 && !el.multiple) throw new Error(`'${target}' takes one file only`)
    el.setAttribute('data-esc-upload', mark)
    return describe(el)
  }

  // Get a field ready to receive inserted text. A <select> is set here, as it takes no typing.
  function prepare(target, text, append) {
    const el = target === null ? document.activeElement : one(target)
    if (!el || el === document.body) throw new Error('Nothing has the focus')
    if (disabled(el)) throw new Error(`'${target}' is disabled`)
    if (el.tagName === 'SELECT') {
      const option = [...el.options].find((o) => o.value === text || clean(o.label) === clean(text))
      if (!option) throw new Error(`No option '${text}'. There are: ${[...el.options].map((o) => o.label).join(', ')}`)
      el.value = option.value
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
      return { done: true, element: describe(el) }
    }
    const field = el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && TEXT_INPUTS.includes(el.getAttribute('type') || ''))
    if (!field && !el.isContentEditable) throw new Error(`'${target}' does not take text`)
    if (el.readOnly) throw new Error(`'${target}' is read-only`)
    el.focus()
    if (el.isContentEditable) {
      const range = document.createRange()
      range.selectNodeContents(el)
      if (append) range.collapse(false)
      getSelection().removeAllRanges()
      getSelection().addRange(range)
    } else if (!append) {
      el.select()
    } else if (el.type !== 'number' && el.type !== 'email') {
      el.setSelectionRange(el.value.length, el.value.length)
    }
    const empty = el.isContentEditable ? !el.textContent : !el.value
    return { done: false, empty, element: describe(el) }
  }

  globalThis.__esc = {
    snapshot: () => ({ title: document.title, url: location.href, elements: all().map(describe) }),
    find: (target) => matches(target).map(describe),
    text: () => document.body.innerText.split('\n').map(clean).filter(Boolean),
    point,
    prepare,
    fileInput,
  }
}

/** Source that installs the agent if needed, calls one of its functions and reports errors as data.
 *  `prefix` begins the refs of a newly installed agent, so that no two documents ever give out the same ref. */
function pageCall(fn, args, prefix) {
  return `(() => {
    (${pageAgent})(${JSON.stringify(prefix)})
    try { return { ok: true, value: globalThis.__esc[${JSON.stringify(fn)}](...${JSON.stringify(args)}) } }
    catch (err) { return { ok: false, error: err.message } }
  })()`
}

module.exports = { pageCall }
