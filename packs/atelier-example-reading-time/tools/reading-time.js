// The reading_time tool: counts the words on the open page.
// atelier.page.text() only works on sites the pack lists in permissions.sites.

const WORDS_PER_MINUTE = 230

export async function run(input, ctx) {
  const page = await atelier.page.info()
  if (!page) return 'There is no page open on a site this pack can read.'
  const text = await atelier.page.text()
  const words = text.split(/\s+/).filter(Boolean).length
  const minutes = Math.max(1, Math.round(words / WORDS_PER_MINUTE))
  atelier.log('Counted', words, 'words on', page.host)
  return { title: page.title, url: page.url, words, minutes }
}
