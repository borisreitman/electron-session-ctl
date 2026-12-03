const $ = (id) => document.querySelector(`[data-testid="${id}"]`)
let focused = false
$('note-input').addEventListener('focus', () => (focused = true))

$('save').addEventListener('click', (event) => {
  $('saved').textContent = `Saved: ${$('note-input').value}`
  console.log(`saved trusted=${event.isTrusted} focused=${focused}`)
})

$('attach').addEventListener('click', async () => {
  const name = await window.sample.pickFile()
  $('attached').textContent = name ? `File: ${name}` : 'No file'
})
