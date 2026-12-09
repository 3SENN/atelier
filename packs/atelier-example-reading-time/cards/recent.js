// The new tab card: the last pages the panel counted. Atelier draws the lines.
export async function run() {
  const items = (await atelier.storage.get('history')) ?? []
  if (items.length === 0) return 'Count a Wikipedia article in the panel to see it here.'
  return items.slice(0, 3).map((item) => item.title + ': ' + item.minutes + ' min')
}
