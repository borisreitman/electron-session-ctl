const $ = (id) => document.querySelector(`[data-testid="${id}"]`)

document.getElementById('greet-form').addEventListener('submit', (event) => {
  event.preventDefault()
  $('greeting').textContent = `Hello, ${$('name-input').value}!`
  console.log(`greeted trusted=${event.isTrusted}`)
})

$('load').addEventListener('click', () => {
  setTimeout(() => {
    $('items').innerHTML = '<li>Apple</li><li>Banana</li>'
  }, 700)
})

$('attach').addEventListener('click', async () => {
  const name = await window.sample.pickFile()
  $('attached').textContent = name ? `File: ${name}` : 'No file'
})

$('new-note').addEventListener('click', () => window.sample.openNote())

async function receive(how, files) {
  const described = await Promise.all([...files].map(async (f) => `${f.name}=${await f.text()}`))
  $('received').textContent = `${how}: ${described.join(', ')}`
}

for (const id of ['file', 'hidden-file'])
  $(id).addEventListener('change', (event) => receive(id, event.target.files))

$('browse').addEventListener('click', () => $('hidden-file').click())

// An input that exists only while choosing.
$('import').addEventListener('click', () => {
  const input = Object.assign(document.createElement('input'), { type: 'file' })
  input.addEventListener('change', () => receive('import', input.files))
  input.click()
})

$('dropzone').addEventListener('dragover', (event) => event.preventDefault())
$('dropzone').addEventListener('drop', (event) => {
  event.preventDefault()
  receive('drop', event.dataTransfer.files)
})

window.sample.onClear(() => $('items').replaceChildren())
