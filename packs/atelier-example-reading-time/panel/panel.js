// The panel: counts the page you last used in this window and keeps a short history.
const status = document.getElementById('status')
const list = document.getElementById('history')

async function showHistory() {
  const items = (await atelier.storage.get('history')) ?? []
  list.replaceChildren(...items.map((item) => {
    const li = document.createElement('li')
    li.textContent = item.title + ': ' + item.minutes + ' min (' + item.words + ' words)'
    return li
  }))
}

document.getElementById('count').addEventListener('click', async () => {
  const page = await atelier.page.info()
  if (!page) {
    status.textContent = 'This pack can only read Wikipedia articles. Open one in another tab first.'
    return
  }
  const words = (await atelier.page.text()).split(/\s+/).filter(Boolean).length
  const minutes = Math.max(1, Math.round(words / 230))
  status.textContent = page.title + ' takes about ' + minutes + ' min to read.'
  const items = (await atelier.storage.get('history')) ?? []
  await atelier.storage.set('history', [{ title: page.title, words, minutes }, ...items].slice(0, 10))
  await showHistory()
})

showHistory()
