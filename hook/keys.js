'use strict'
// Key names to DevTools Protocol key events.

const NAMED = {
  Enter: { keyCode: 13, text: '\r' },
  Tab: { keyCode: 9 },
  Escape: { keyCode: 27 },
  Backspace: { keyCode: 8 },
  Delete: { keyCode: 46 },
  ArrowLeft: { keyCode: 37 },
  ArrowUp: { keyCode: 38 },
  ArrowRight: { keyCode: 39 },
  ArrowDown: { keyCode: 40 },
  Home: { keyCode: 36 },
  End: { keyCode: 35 },
  PageUp: { keyCode: 33 },
  PageDown: { keyCode: 34 },
  Space: { keyCode: 32, key: ' ', text: ' ' },
}

const MODIFIERS = { Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Cmd: 4, Shift: 8 }

/** "Shift+Tab", "Meta+k", "a" -> the keyDown and keyUp events. */
function keyEvents(spec) {
  const parts = spec.length > 1 ? spec.split('+') : [spec]
  const last = parts.pop()
  let modifiers = 0
  for (const part of parts) {
    if (!(part in MODIFIERS)) throw new Error(`Unknown modifier '${part}' in '${spec}'`)
    modifiers |= MODIFIERS[part]
  }
  let event
  if (Object.hasOwn(NAMED, last)) {
    const { keyCode, key = last, text } = NAMED[last]
    event = { key, code: last, windowsVirtualKeyCode: keyCode, text }
  } else if ([...last].length === 1) {
    const upper = last.toUpperCase()
    const code = /[A-Z]/.test(upper) ? `Key${upper}` : /\d/.test(last) ? `Digit${last}` : ''
    event = { key: last, code, windowsVirtualKeyCode: upper.charCodeAt(0), text: last }
  } else {
    throw new Error(`Unknown key '${last}'. Named keys: ${Object.keys(NAMED).join(', ')}`)
  }
  // With Alt, Control or Meta held, a key is a shortcut and inserts nothing.
  if (modifiers & 7) delete event.text
  return [
    { ...event, modifiers, type: event.text ? 'keyDown' : 'rawKeyDown' },
    { ...event, modifiers, type: 'keyUp', text: undefined },
  ]
}

module.exports = { keyEvents }
