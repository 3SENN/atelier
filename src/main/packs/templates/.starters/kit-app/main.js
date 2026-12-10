// A reading list on %BRAND% UI, with no framework: ui.css draws it, ui.js gives the menus, dialogs,
// toasts, icons ([data-icon]) and the phone drawer. Books are saved with atelier.storage.
import { $, confirm, dialog, h, render, toast } from 'atelier-kit/ui.js'

const SHELVES = {
  reading: { label: 'Reading', icon: 'book-open', tone: 'amber' },
  next: { label: 'To read', icon: 'bookmark', tone: 'gray' },
  done: { label: 'Finished', icon: 'circle-check', tone: 'green' },
}

// Real-looking examples, so every state shows from the first look. Each is marked sample: the notice over
// the stats says so, and Clear samples takes them away, leaving the person's own (or the empty shelf).
const SAMPLE = [
  { id: 'b1', title: 'The Overstory', author: 'Richard Powers', shelf: 'reading', page: 212, pages: 502, sample: true },
  { id: 'b2', title: 'Braiding Sweetgrass', author: 'Robin Wall Kimmerer', shelf: 'reading', page: 88, pages: 391, sample: true },
  { id: 'b3', title: 'Piranesi', author: 'Susanna Clarke', shelf: 'next', page: 0, pages: 272, sample: true },
  { id: 'b4', title: 'The Remains of the Day', author: 'Kazuo Ishiguro', shelf: 'done', page: 258, pages: 258, sample: true },
  { id: 'b5', title: 'A Psalm for the Wild-Built', author: 'Becky Chambers', shelf: 'done', page: 160, pages: 160, sample: true },
]

// atelier.storage keeps JSON on this computer (1 MB per pack); outside %BRAND%, localStorage stands in.
const store = globalThis.atelier?.storage ?? {
  get: async (key) => JSON.parse(localStorage.getItem(key) ?? 'null'),
  set: async (key, value) => localStorage.setItem(key, JSON.stringify(value)),
}

let books = []
let shelf = 'reading'
let query = ''

const save = () => store.set('books', books).catch((err) => toast(`Couldn’t save: ${err.message}`, { tone: 'danger' }))

function draw() {
  const count = (s) => books.filter((b) => b.shelf === s).length
  render('#shelves', Object.entries(SHELVES).map(([id, s]) => h('a', { class: 'ax-nav__item', href: '#', 'aria-current': id === shelf ? 'page' : null, onclick: (e) => { e.preventDefault(); shelf = id; draw() } },
    h('span', { 'data-icon': s.icon }), h('span', null, s.label), h('span', { class: 'ax-nav__count' }, count(id) || ''))))
  $('#title').textContent = $('#crumb').textContent = SHELVES[shelf].label
  $('#subtitle').textContent = `${count('reading')} on the go, ${count('next')} waiting, ${count('done')} finished`

  const reading = books.filter((b) => b.shelf === 'reading')
  const left = reading.reduce((n, b) => n + (b.pages - b.page), 0)
  render('#stats',
    h('div', { class: 'ax-stat' }, h('div', { class: 'ax-stat__label' }, 'Reading now', h('span', { 'data-icon': 'book-open' })), h('div', { class: 'ax-stat__value' }, reading.length)),
    h('div', { class: 'ax-stat' }, h('div', { class: 'ax-stat__label' }, 'Finished', h('span', { 'data-icon': 'circle-check' })), h('div', { class: 'ax-stat__value' }, count('done')), h('div', { class: 'ax-stat__meta' }, 'this year')),
    h('div', { class: 'ax-stat' }, h('div', { class: 'ax-stat__label' }, 'Pages to go', h('span', { 'data-icon': 'layers' })), h('div', { class: 'ax-stat__value' }, left.toLocaleString(navigator.language)), h('div', { class: 'ax-stat__meta' }, 'in the books you’re reading')),
  )

  render('#sample', books.some((b) => b.sample) ? h('div', { class: 'ax-notice sample-notice', role: 'note' },
    h('span', { 'data-icon': 'flask-conical' }), h('p', null, 'These are sample books, so you can see how it works. Clearing them keeps the ones you add.'),
    h('button', { class: 'ax-btn ax-btn--sm', type: 'button', onclick: clearSamples }, 'Clear samples')) : [])

  const q = query.trim().toLowerCase()
  const shown = books.filter((b) => b.shelf === shelf && (!q || `${b.title} ${b.author}`.toLowerCase().includes(q)))
  if (shown.length === 0) {
    render('#books', h('li', { class: 'ax-empty' },
      h('span', { class: 'ax-empty__icon' }, h('span', { 'data-icon': q ? 'search' : SHELVES[shelf].icon })),
      h('p', { class: 'ax-empty__title' }, q ? `No books match “${query}”` : `Nothing in ${SHELVES[shelf].label.toLowerCase()} yet`),
      h('p', null, q ? 'Try another title or author.' : 'Add a book, or move one here from its menu.'),
      h('div', { class: 'ax-empty__actions' }, h('button', { class: 'ax-btn', type: 'button', onclick: q ? () => { query = $('#search').value = ''; draw() } : add }, q ? 'Clear search' : 'Add book'))))
  } else {
    render('#books', shown.map((b) => h('li', { class: 'ax-row' },
      h('span', { class: 'ax-tile', 'data-tone': SHELVES[b.shelf].tone }, h('span', { 'data-icon': SHELVES[b.shelf].icon })),
      h('div', { class: 'ax-row__main' }, h('span', { class: 'ax-row__title' }, b.title), h('span', { class: 'ax-row__meta' }, b.author)),
      b.shelf === 'reading' ? h('progress', { class: 'ax-progress book-progress', max: b.pages, value: b.page, 'aria-label': `${b.title}: page ${b.page} of ${b.pages}` }) : null,
      h('span', { class: 'ax-row__meta book-pages', style: 'font-variant-numeric: tabular-nums' }, b.shelf === 'reading' ? `${b.page} / ${b.pages}` : `${b.pages} pages`),
      menu(b),
    )))
  }
  globalThis.atelier?.test?.ready({ shelf, books: books.length, shown: shown.length })
}

function menu(book) {
  const id = `menu-${book.id}`
  return [
    h('button', { class: 'ax-btn ax-btn--ghost ax-btn--icon ax-btn--sm', popovertarget: id, 'aria-label': `More for ${book.title}` }, h('span', { 'data-icon': 'ellipsis' })),
    h('div', { id, class: 'ax-menu', popover: '', role: 'menu' },
      h('div', { class: 'ax-menu__label' }, 'Move to'),
      Object.entries(SHELVES).filter(([s]) => s !== book.shelf).map(([s, info]) => h('button', { role: 'menuitem', onclick: () => move(book, s) }, h('span', { 'data-icon': info.icon }), info.label)),
      h('hr'),
      h('button', { role: 'menuitem', class: 'ax-menu__item--danger', onclick: () => remove(book) }, h('span', { 'data-icon': 'trash-2' }), 'Remove'),
    ),
  ]
}

function move(book, to) {
  book.shelf = to
  if (to === 'done') book.page = book.pages
  void save()
  draw()
  toast(`${book.title} moved to ${SHELVES[to].label.toLowerCase()}`, { tone: 'success' })
}

function clearSamples() {
  books = books.filter((b) => !b.sample)
  void save()
  draw()
  toast('Sample books cleared')
}

async function remove(book) {
  if (!(await confirm(`Remove ${book.title} from your list?`, { confirm: 'Remove', danger: true }))) return
  books = books.filter((b) => b !== book)
  void save()
  draw()
}

async function add() {
  const body = h('div', { class: 'ax-stack' },
    h('div', { class: 'ax-field' }, h('label', { class: 'ax-label', for: 'book-title' }, 'Title'), h('input', { class: 'ax-input', id: 'book-title', required: true, autocomplete: 'off' })),
    h('div', { class: 'ax-field' }, h('label', { class: 'ax-label', for: 'book-author' }, 'Author'), h('input', { class: 'ax-input', id: 'book-author', autocomplete: 'off' })),
    h('div', { class: 'ax-field' }, h('label', { class: 'ax-label', for: 'book-pages' }, 'Pages'), h('input', { class: 'ax-input ax-input--num', id: 'book-pages', type: 'number', min: 1, value: 300 })),
  )
  const answer = await dialog({ title: 'Add a book', body, actions: [{ label: 'Cancel', value: '', variant: 'ghost' }, { label: 'Add book', value: 'add', variant: 'primary' }] })
  const title = body.querySelector('#book-title').value.trim()
  if (answer !== 'add' || !title) return
  books.unshift({ id: crypto.randomUUID(), title, author: body.querySelector('#book-author').value.trim(), shelf: 'next', page: 0, pages: Number(body.querySelector('#book-pages').value) || 300 })
  shelf = 'next'
  void save()
  draw()
  toast(`${title} added to To read`, { tone: 'success' })
}

$('#add').addEventListener('click', add)
$('#search').addEventListener('input', (e) => { query = e.target.value; draw() })

render('#books', [0, 1, 2].map(() => h('li', { class: 'ax-row' }, h('span', { class: 'ax-skeleton ax-skeleton--circle', style: 'width:36px;height:36px' }), h('div', { class: 'ax-row__main' }, h('span', { class: 'ax-skeleton ax-skeleton--text', style: 'width:40%' }), h('span', { class: 'ax-skeleton ax-skeleton--text', style: 'width:25%' })))))
try {
  books = (await store.get('books')) ?? SAMPLE
} catch (err) {
  books = SAMPLE
  toast(`Your saved books couldn’t be opened: ${err.message}`, { tone: 'danger' })
}
draw()
