/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Data tools: opens CSV, TSV, JSON and JSON Lines files as a table you can
// sort and filter, with what's in each column beside it, or JSON that isn't a
// table as a tree; and converts and saves them. Files come from Open with
// (atelier.files.onOpen), the Open file button, a drop or a paste.
// Everything happens in this page: nothing is sent anywhere, and the pack
// asks for no network at all.
//
// The modules: logic.js (reading, types, sorting, writing; no DOM), work.js
// (a worker for big files), grid.js (the table), tree.js, columns.js (the
// column list), convert.js (Convert and save), i18n.js (English and Dutch).
import { renderColumns, markColumn } from './columns.js'
import { createConverter } from './convert.js'
import { createGrid } from './grid.js'
import { formatBytes, formatNumber, formatValue, locale, t, translatePage } from './i18n.js'
import { MAX_BYTES, applyMask, columnWidths, directedOrder, filterMask, rememberRead } from './logic.js'
import { createTree } from './tree.js'
import { el, errorText, placeIcons, segmented } from './ui.js'
import { createWork } from './work.js'

translatePage()
placeIcons()

const $ = (id) => document.getElementById(id)
/** Atelier's bridge; missing when the page is opened outside Atelier, where the rest still works. */
const bridge = globalThis.atelier ?? null
const work = createWork(locale)
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
/** Filtering waits this long after typing stops, longer for big tables. */
const FILTER_WAIT = { small: 60, big: 180 }
const PANEL_KEY = 'data-tools:columns'

const TYPE_LABELS = { number: 'Number', date: 'Date', boolean: 'True or false', text: 'Text' }
const typeLabel = (type) => t(TYPE_LABELS[type] ?? 'Text')

const state = {
  /** Every file opened in this window: { id, name, label, type, size, read, format, delimiter, header, path }. */
  docs: [],
  doc: null,
  /** What logic.js › analyse gave for the shown file. */
  result: null,
  mode: 'table',
  sort: null,
  /** Each column's sort (a promise of logic.js › sortColumn), so turning a sort around, or back, is instant. */
  sorted: new Map(),
  /** All rows in sorted order, or null for the file's order. */
  order: null,
  filter: { query: '', column: -1, mask: null },
  /** The rows shown, in order. */
  view: new Uint32Array(0),
  /** The JSON document for the tree, once it's needed. */
  treeValue: null,
  /** A sort being worked out: { sort: { col, dir } }, or null. */
  pending: null,
}
let loadToken = 0
let nextDocId = 1

// ---- small helpers ----

/** Says something to screen readers (the same text twice is still said). */
function announce(text) {
  const live = $('live')
  live.textContent = ''
  requestAnimationFrame(() => (live.textContent = text))
}

let noticeTimer = 0
/** A short message in the bar (saved, copied), also said aloud. */
function notify(text) {
  const out = $('notice')
  out.textContent = text
  out.hidden = !text
  clearTimeout(noticeTimer)
  if (text) noticeTimer = setTimeout(() => (out.hidden = true), 6000)
}

function setStatus(status) {
  try {
    void bridge?.status?.set(status).catch(() => undefined)
  } catch {
    // An older Atelier: no status on the row.
  }
}

function testReady() {
  const r = state.result
  try {
    bridge?.test?.ready({ screen: r ? r.kind : 'empty', mode: state.mode, rows: r?.rows?.length ?? 0, shown: state.view.length, columns: r?.columns?.length ?? 0 })
  } catch {
    // Only test runs read it.
  }
}

/** Copies text through Atelier's clipboard bridge (pages can't reach the clipboard themselves). */
async function copyText(text) {
  if (!bridge?.clipboard?.write) throw new Error(t('Copying isn’t available here.'))
  if (text.length > 100_000) throw new Error(t('That’s too much to copy at once. Save it as a file instead.'))
  await bridge.clipboard.write(text)
}

async function saveFile(name, text) {
  if (!bridge?.files?.save) throw new Error(t('Saving isn’t available here.'))
  return bridge.files.save(name, text)
}

function formatLabel(result) {
  if (result.format === 'json') return result.path && result.path.length > 0 ? t('JSON, the list at {path}', { path: result.path.join('.') }) : t('JSON')
  if (result.format === 'jsonl') return t('JSON Lines')
  if (result.format === 'tsv') return t('TSV')
  const by = { ';': t('CSV, separated by semicolons'), '\t': t('CSV, separated by tabs'), '|': t('CSV, separated by pipes') }
  return by[result.delimiter] ?? t('CSV')
}

// ---- the parts of the page ----

const grid = createGrid($('grid'), {
  formatNumber,
  typeLabel,
  onActive: showCell,
  onSort: (col) => cycleSort(col),
  onCopy: (text) => copyText(text).then(() => notify(t('Copied.')), (err) => notify(errorText(err))),
})

const tree = createTree($('tree'), {
  t,
  formatNumber,
  onCopy: (text) => copyText(text).then(() => notify(t('Copied.')), (err) => notify(errorText(err))),
})

const converter = createConverter($('convert-dialog'), { t, formatNumber, work, copyText, saveFile, notify })

const modes = segmented($('modes'), (mode) => void setMode(mode))

/** Shows one of the main screens: 'start', 'loading', 'problem', 'table' or 'tree'. */
function showScreen(name) {
  $('start').hidden = name !== 'start'
  $('loading').hidden = name !== 'loading'
  $('problem').hidden = name !== 'problem'
  $('table-view').hidden = name !== 'table'
  $('tree-view').hidden = name !== 'tree'
  $('tools').hidden = !(name === 'table' || name === 'tree')
  for (const id of ['filter-wrap', 'filter-column', 'count', 'columns-toggle']) $(id).hidden = name !== 'table'
  $('cellbar').hidden = name !== 'table'
  $('convert').disabled = !(name === 'table' || name === 'tree')
}

/** How far reading has got: a fraction, undefined while it can't tell, null when done. */
function setProgress(fraction) {
  const bar = $('progress')
  if (fraction === null) {
    $('main').removeAttribute('aria-busy')
    setStatus({ progress: null })
    return
  }
  $('main').setAttribute('aria-busy', 'true')
  if (fraction === undefined) bar.removeAttribute('value')
  else bar.value = fraction
  setStatus({ progress: fraction ?? null })
}

function setTitle(doc, meta = '') {
  $('title').textContent = doc ? doc.label : t('Data tools')
  $('meta').textContent = meta
  $('meta').hidden = !meta
  document.title = doc ? `${doc.label} · ${t('Data tools')}` : t('Data tools')
}

function showProblem({ title, text = '', excerpt = null, detail = '', tone = 'danger', retry = false, formats = null }) {
  showScreen('problem')
  const box = $('problem-box')
  box.className = `ax-notice problem__box${tone ? ` ax-notice--${tone}` : ''}`
  box.setAttribute('role', tone === 'danger' ? 'alert' : 'status')
  $('problem-title').textContent = title
  $('problem-text').textContent = text
  $('problem-text').hidden = !text
  const pre = $('problem-excerpt')
  pre.hidden = !excerpt
  if (excerpt) {
    const caret = ' '.repeat(excerpt.caret) + '^'
    pre.textContent = `${excerpt.cutStart ? '…' : ''}${excerpt.text}${excerpt.cutEnd ? '…' : ''}\n${excerpt.cutStart ? ' ' : ''}${caret}`
  }
  $('problem-details').hidden = !detail
  $('problem-detail').textContent = detail
  $('problem-retry').hidden = !retry
  // A file read the wrong way round can be read another way.
  const others = $('problem-formats')
  others.replaceChildren()
  for (const [value, label] of formats ?? []) {
    const button = el('button', 'ax-btn ax-btn--sm', label)
    button.type = 'button'
    button.addEventListener('click', () => readAs(value))
    others.append(button)
  }
  $('problem-formats-wrap').hidden = !formats || formats.length === 0
}

/** The other ways to read a file than the one that failed. */
function otherFormats(format, delimiter) {
  const current = format === 'csv' ? `csv${delimiter ?? ','}` : format
  const all = [
    ['csv,', t('CSV')],
    ['csv;', t('CSV with semicolons')],
    ['tsv', t('TSV')],
    ['json', t('JSON')],
    ['jsonl', t('JSON Lines')],
  ]
  return all.filter(([value]) => value !== current)
}

// ---- opening files ----

/** Adds files to the window's list and opens the first of them. */
function addDocs(list) {
  const added = list.filter(Boolean).map((doc) => ({ id: nextDocId++, label: doc.name || t('Pasted data'), format: null, delimiter: null, header: 'auto', path: null, ...doc }))
  if (added.length === 0) return
  state.docs.push(...added)
  // Keep the last 20, so a long session doesn't hold on to every file it saw.
  if (state.docs.length > 20) state.docs.splice(0, state.docs.length - 20)
  renderDocList()
  void openDoc(added[0])
}

function renderDocList() {
  const select = $('docs')
  select.replaceChildren(...state.docs.map((doc) => Object.assign(el('option', '', doc.label), { value: String(doc.id) })))
  $('docs-wrap').hidden = state.docs.length < 2
  if (state.doc) select.value = String(state.doc.id)
}

const fromBytes = (data) => async () => (data.byteOffset === 0 && data.byteLength === data.buffer.byteLength ? data.buffer.slice(0) : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength))

/**
 * A file Atelier opened the app with: read once from its same-origin,
 * read-only address and kept, since that address stops working after a while
 * and the list of open files can open it again later.
 */
const fromOpened = (file) => ({
  name: String(file.name ?? ''),
  type: String(file.type ?? ''),
  size: Number(file.size) || 0,
  read: rememberRead(async () => {
    const res = await fetch(file.url)
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`.trim())
    return res.arrayBuffer()
  }),
})

const fromFile = (file) => ({ name: file.name, type: file.type, size: file.size, read: () => file.arrayBuffer() })

let pastes = 0
/** Pasted text, numbered after the first so the file list tells them apart. */
function fromText(text) {
  const bytes = new TextEncoder().encode(text)
  pastes++
  return { name: '', label: pastes === 1 ? t('Pasted data') : `${t('Pasted data')} ${pastes}`, type: '', size: bytes.byteLength, read: fromBytes(bytes) }
}

async function pickFiles() {
  if (!bridge?.files?.open) return $('file-input').click()
  try {
    const files = await bridge.files.open({ accept: ['.csv', '.tsv', '.tab', '.json', '.jsonl', '.ndjson', '.txt'], multiple: true })
    if (Array.isArray(files)) addDocs(files.map((f) => ({ name: f.name, type: '', size: f.size, read: fromBytes(f.data) })))
  } catch (err) {
    notify(errorText(err))
  }
}

/** Reads a file and shows it. A newer open wins over one still running. */
async function openDoc(doc) {
  const token = ++loadToken
  work.cancel()
  state.doc = doc
  state.result = null
  state.treeValue = null
  renderDocList()
  setTitle(doc, '')
  $('loading-text').textContent = t('Reading {name}…', { name: doc.label })
  $('progress').removeAttribute('value')
  showScreen('loading')
  if (doc.size > MAX_BYTES) {
    setProgress(null)
    showProblem({ title: t('{name} is too large to open.', { name: doc.label }), text: t('It’s {size}. Data tools opens files up to 50 MB.', { size: formatBytes(doc.size) }) })
    return
  }
  setProgress(undefined)
  announce(t('Opening {name}…', { name: doc.label }))
  try {
    const bytes = await doc.read()
    if (token !== loadToken) return
    if (bytes.byteLength > MAX_BYTES) {
      setProgress(null)
      showProblem({ title: t('{name} is too large to open.', { name: doc.label }), text: t('It’s {size}. Data tools opens files up to 50 MB.', { size: formatBytes(bytes.byteLength) }) })
      return
    }
    doc.size = bytes.byteLength
    const options = { name: doc.name, type: doc.type, header: doc.header, path: doc.path, unnamed: t('Column {n}') }
    if (doc.format) options.format = doc.format
    if (doc.delimiter) options.delimiter = doc.delimiter
    const result = await work.analyse(bytes, options, (p) => token === loadToken && setProgress(p))
    if (token !== loadToken) return
    setProgress(null)
    show(result)
  } catch (err) {
    if (token !== loadToken || (err && err.cancelled)) return
    setProgress(null)
    showProblem({ title: t('Data tools couldn’t read {name}.', { name: doc.label }), detail: errorText(err), retry: true })
  }
}

const REASONS = {
  quote: 'A quoted value starts here, but its closing quote is missing.',
  end: 'The data stops before it’s complete.',
  char: 'Something unexpected is here.',
  key: 'Names in JSON need double quotes.',
  'single-quote': 'JSON needs double quotes here, not single ones.',
  colon: 'A colon (:) is missing after the name.',
  comma: 'A comma is missing between two values.',
  'trailing-comma': 'There’s a comma just before a closing bracket.',
  string: 'This text has no closing quote.',
  escape: 'This backslash code isn’t one JSON knows.',
  control: 'Text in JSON can’t hold a raw line break or tab; it writes them as \\n and \\t.',
  number: 'This number isn’t written the way JSON needs.',
  after: 'There’s more after the end of the data.',
  invalid: 'This isn’t valid JSON.',
}

/** Shows what reading a file gave. */
function show(result) {
  const doc = state.doc
  state.result = result
  state.sort = null
  state.pending = null
  state.sorted.clear()
  state.order = null
  state.filter = { query: '', column: -1, mask: null }
  $('filter').value = ''
  syncReadAs(doc, result)
  if (result.kind === 'empty') {
    setTitle(doc, formatLabel({ ...result, delimiter: doc.delimiter }))
    showProblem({ title: t('{name} is empty.', { name: doc.label }), text: t('There’s no data in it to show.'), tone: '' })
  } else if (result.kind === 'error') {
    const e = result.error
    setTitle(doc, formatLabel(result))
    showProblem({
      title: t('Data tools couldn’t read {name} as {format}.', { name: doc.label, format: formatLabel(result) }),
      text: `${t(REASONS[e.reason] ?? REASONS.invalid)} ${t('Line {line}, column {column}.', { line: formatNumber(e.line), column: formatNumber(e.column) })}`,
      excerpt: e.excerpt,
      detail: e.detail ?? '',
      formats: otherFormats(result.format, result.delimiter),
    })
    announce(t('Data tools couldn’t read {name}.', { name: doc.label }))
  } else if (result.kind === 'tree') {
    state.mode = 'tree'
    state.treeValue = result.value
    setTitle(doc, [formatLabel(result), formatBytes(doc.size)].join(' · '))
    showTables(result.tables)
    $('modes').hidden = true
    $('header-wrap').hidden = true
    showScreen('tree')
    tree.show(result.value, doc.label)
    announce(t('Opened {name}.', { name: doc.label }))
  } else {
    showTable(result)
  }
  setStatus({ text: doc.label.slice(0, 40), progress: null })
  testReady()
}

function showTable(result) {
  const doc = state.doc
  state.mode = 'table'
  const rows = result.rows.length
  const meta = [formatLabel(result), t(rows === 1 ? '{n} row' : '{n} rows', { n: formatNumber(rows) }), t(result.columns.length === 1 ? '{n} column' : '{n} columns', { n: formatNumber(result.columns.length) }), formatBytes(doc.size)]
  if (result.encoding === 'windows-1252') meta.push(t('Western (Windows-1252)'))
  setTitle(doc, meta.join(' · '))
  $('grid').setAttribute('aria-label', doc.label)
  grid.setData({ columns: result.columns, rows: result.rows, widths: columnWidths(result.columns, result.rows) })
  const column = $('filter-column')
  column.replaceChildren(Object.assign(el('option', '', t('All columns')), { value: '-1' }), ...result.columns.map((c, i) => Object.assign(el('option', '', c.name), { value: String(i) })))
  renderColumns($('column-list'), result.columns, { t, formatNumber, formatValue, typeLabel, onPick: (c) => grid.focusColumn(c) })
  $('columns-hint').textContent = t('Worked out from all {n} rows.', { n: formatNumber(rows) })
  const fromJson = result.format === 'json' || result.format === 'jsonl'
  $('modes').hidden = !fromJson
  modes.set('table')
  $('header-wrap').hidden = !(result.format === 'csv' || result.format === 'tsv')
  $('header').checked = result.header === true
  $('ragged').hidden = !result.ragged
  $('ragged').textContent = result.ragged ? t(result.ragged === 1 ? '1 row has a different number of cells than the others; missing cells are shown empty.' : '{n} rows have a different number of cells than the others; missing cells are shown empty.', { n: formatNumber(result.ragged) }) : ''
  showScreen('table')
  refreshView()
  announce(t('Opened {name}: {rows}, {columns}.', { name: doc.label, rows: t(rows === 1 ? '{n} row' : '{n} rows', { n: formatNumber(rows) }), columns: t(result.columns.length === 1 ? '{n} column' : '{n} columns', { n: formatNumber(result.columns.length) }) }))
}

/** The lists of records inside a JSON tree, each offered as a table. */
function showTables(tables) {
  const box = $('tree-tables')
  box.replaceChildren()
  for (const found of tables.slice(0, 3)) {
    const button = el('button', 'ax-btn ax-btn--sm', t('Show {path} as a table ({n} rows)', { path: found.path.join('.'), n: formatNumber(found.count) }))
    button.type = 'button'
    button.addEventListener('click', () => {
      state.doc.path = found.path
      state.doc.format = 'json'
      void openDoc(state.doc)
    })
    box.append(button)
  }
}

// ---- the table: sorting, filtering, the active cell ----

function refreshView() {
  const rows = state.result.rows
  state.view = applyMask(state.order, state.filter.mask, rows.length)
  grid.setView(state.view)
  const shown = state.view.length
  grid.setEmptyText(rows.length === 0 ? t('This file has column names but no rows.') : t('No rows match “{query}”.', { query: state.filter.query }))
  $('count').textContent = state.filter.mask ? t('{shown} of {total} rows', { shown: formatNumber(shown), total: formatNumber(rows.length) }) : t(rows.length === 1 ? '{n} row' : '{n} rows', { n: formatNumber(rows.length) })
  testReady()
}

const DIRECTIONS = {
  number: ['smallest first', 'largest first'],
  date: ['oldest first', 'newest first'],
  boolean: ['false first', 'true first'],
  text: ['A to Z', 'Z to A'],
}

/** A header asks to sort: A to Z, then Z to A, then back to the file's order. A sort still being worked out counts. */
function cycleSort(col) {
  const current = state.pending ? state.pending.sort : state.sort
  void sortBy(col, current && current.col === col ? (current.dir === 'asc' ? 'desc' : null) : 'asc')
}

/** A column's sort, worked out once (in the worker for a long column) and kept as a promise, so asking twice waits for the same work. */
function sortJob(col) {
  let job = state.sorted.get(col)
  if (!job) {
    const rows = state.result.rows
    const values = new Array(rows.length)
    for (let r = 0; r < values.length; r++) values[r] = rows[r][col] ?? ''
    job = work.sort(values, state.result.columns[col])
    state.sorted.set(col, job)
    job.catch(() => state.sorted.get(col) === job && state.sorted.delete(col))
  }
  return job
}

let sortToken = 0
async function sortBy(col, dir) {
  const result = state.result
  if (!result || result.kind !== 'table') return
  const column = result.columns[col]
  const mine = ++sortToken
  const token = loadToken
  state.pending = null
  if (dir === null) {
    state.sort = null
    state.order = null
    grid.setSort(null)
    refreshView()
    announce(t('Back in the file’s order.'))
    return
  }
  state.pending = { sort: { col, dir } }
  // Say it's sorting only when it takes long enough to notice.
  const slow = setTimeout(() => {
    $('grid').setAttribute('aria-busy', 'true')
    $('count').textContent = t('Sorting…')
  }, 120)
  let sorted
  try {
    sorted = await sortJob(col)
  } catch (err) {
    if (mine === sortToken && token === loadToken && !(err && err.cancelled)) {
      state.pending = null
      notify(errorText(err))
      refreshView()
    }
    return
  } finally {
    clearTimeout(slow)
    if (mine === sortToken) $('grid').removeAttribute('aria-busy')
  }
  // A newer sort, or a newer file, took over while this one ran.
  if (mine !== sortToken || token !== loadToken) return
  state.pending = null
  state.sort = { col, dir }
  state.order = directedOrder(sorted, dir)
  grid.setSort(state.sort)
  refreshView()
  const words = DIRECTIONS[column.type] ?? DIRECTIONS.text
  announce(t('Sorted by {column}, {direction}.', { column: column.name, direction: t(words[dir === 'desc' ? 1 : 0]) }))
}

let filterTimer = 0
let filterSaid = 0
function filterSoon() {
  clearTimeout(filterTimer)
  const big = (state.result?.rows?.length ?? 0) > 50_000
  filterTimer = setTimeout(applyFilter, big ? FILTER_WAIT.big : FILTER_WAIT.small)
}

function applyFilter() {
  const result = state.result
  if (!result || result.kind !== 'table') return
  const query = $('filter').value.trim().toLowerCase()
  const column = Number($('filter-column').value)
  const before = state.filter
  if (query === '') state.filter = { query: '', column, mask: null }
  else {
    // Typing more only narrows the search: check just the rows that matched before.
    const previous = before.mask && before.query && query.includes(before.query) && column === before.column ? before.mask : null
    state.filter = { query, column, mask: filterMask(result.rows, query, { column, previous }).mask }
  }
  refreshView()
  clearTimeout(filterSaid)
  filterSaid = setTimeout(() => announce($('count').textContent), 700)
}

/** The bar under the table: where the active cell is and all of its text. */
function showCell(active) {
  const result = state.result
  if (!result || result.kind !== 'table' || result.columns.length === 0) return
  const column = result.columns[active.col]
  const where = $('cell-where')
  const value = $('cell-value')
  if (active.row === -1) {
    where.textContent = `${column.name} · ${typeLabel(column.type)}`
    value.textContent = state.sort?.col === active.col ? t('Enter sorts the other way.') : t('Enter sorts by this column.')
  } else {
    const r = state.view[active.row]
    where.textContent = t('Row {n} · {column}', { n: formatNumber(r + 1), column: column.name })
    value.textContent = result.rows[r]?.[active.col] ?? ''
  }
  markColumn($('column-list'), active.col)
}

// ---- table or tree ----

async function setMode(mode) {
  const result = state.result
  if (!result || result.kind !== 'table') return
  state.mode = mode
  if (mode === 'table') {
    showScreen('table')
    return
  }
  if (!state.treeValue) {
    setProgress(undefined)
    try {
      state.treeValue = await work.document()
    } catch (err) {
      notify(errorText(err))
    } finally {
      setProgress(null)
    }
  }
  if (state.mode !== 'tree') return
  if (state.treeValue === null || state.treeValue === undefined) {
    modes.set('table')
    state.mode = 'table'
    notify(t('The tree isn’t available for this file.'))
    return
  }
  $('tree-tables').replaceChildren()
  showScreen('tree')
  $('modes').hidden = false
  tree.show(state.treeValue, state.doc.label)
  tree.focus()
}

// ---- reading it differently ----

const READ_AS = { auto: [null, null], 'csv,': ['csv', ','], 'csv;': ['csv', ';'], 'csv|': ['csv', '|'], tsv: ['tsv', null], json: ['json', null], jsonl: ['jsonl', null] }

function syncReadAs(doc, result) {
  let value = 'auto'
  if (doc.format === 'csv') value = `csv${doc.delimiter ?? ','}`
  else if (doc.format) value = doc.format
  $('read-as').value = value
  $('read-as-wrap').hidden = !result
}

function readAs(value) {
  const doc = state.doc
  if (!doc) return
  const [format, delimiter] = READ_AS[value] ?? READ_AS.auto
  Object.assign(doc, { format, delimiter, path: null, header: 'auto' })
  void openDoc(doc)
}

// ---- wiring ----

function openConverter() {
  const result = state.result
  const doc = state.doc
  if (!result || !doc) return
  if (result.kind === 'tree') converter.open({ kind: 'tree', value: result.value, name: doc.name, label: doc.label })
  else if (result.kind === 'table') converter.open({ kind: 'table', table: result, order: state.order, view: state.view, filtered: state.filter.mask !== null, jsonSource: result.jsonSource === true, name: doc.name, label: doc.label })
}

$('open').addEventListener('click', () => void pickFiles())
$('start-open').addEventListener('click', () => void pickFiles())
$('problem-open').addEventListener('click', () => void pickFiles())
$('problem-retry').addEventListener('click', () => state.doc && void openDoc(state.doc))
$('convert').addEventListener('click', openConverter)
$('file-input').addEventListener('change', (event) => {
  addDocs([...event.target.files].map(fromFile))
  event.target.value = ''
})
$('docs').addEventListener('change', (event) => {
  const doc = state.docs.find((d) => String(d.id) === event.target.value)
  if (doc && doc !== state.doc) void openDoc(doc)
})
$('filter').addEventListener('input', filterSoon)
$('filter').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    clearTimeout(filterTimer)
    applyFilter()
  } else if (event.key === 'ArrowDown') {
    event.preventDefault()
    $('grid').focus()
  } else if (event.key === 'Escape' && $('filter').value) {
    event.preventDefault()
    $('filter').value = ''
    applyFilter()
  }
})
$('filter-column').addEventListener('change', applyFilter)
$('header').addEventListener('change', (event) => {
  if (!state.doc) return
  state.doc.header = event.target.checked
  void openDoc(state.doc)
})
$('read-as').addEventListener('change', (event) => readAs(event.target.value))
$('expand-all').addEventListener('click', () => tree.expandAll())
$('collapse-all').addEventListener('click', () => tree.collapseAll())

function setPanel(open) {
  $('columns').hidden = !open
  $('columns-toggle').setAttribute('aria-expanded', String(open))
  try {
    localStorage.setItem(PANEL_KEY, open ? '1' : '0')
  } catch {
    // Not remembered: fine.
  }
}
$('columns-toggle').addEventListener('click', () => setPanel($('columns').hidden))
try {
  setPanel(localStorage.getItem(PANEL_KEY) !== '0')
} catch {
  setPanel(true)
}

// Keyboard: Ctrl+O (⌘O) opens a file, Ctrl+F finds in the table, Ctrl+S converts and saves.
document.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || $('convert-dialog').open) return
  const key = event.key.toLowerCase()
  if (key === 'o') {
    event.preventDefault()
    void pickFiles()
  } else if (key === 'f' && state.mode === 'table' && !$('tools').hidden) {
    event.preventDefault()
    $('filter').focus()
    $('filter').select()
  } else if (key === 's' && !$('convert').disabled) {
    event.preventDefault()
    openConverter()
  }
})

// Pasting data anywhere outside a text field opens it.
document.addEventListener('paste', (event) => {
  const target = event.target
  if ($('convert-dialog').open || (target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]'))) return
  const data = event.clipboardData
  if (!data) return
  if (data.files && data.files.length > 0) {
    event.preventDefault()
    addDocs([...data.files].map(fromFile))
    return
  }
  const text = data.getData('text/plain')
  if (text && text.trim() !== '') {
    event.preventDefault()
    addDocs([fromText(text)])
  }
})

// Dropping files anywhere opens them.
let dragDepth = 0
const carriesFiles = (event) => [...(event.dataTransfer?.types ?? [])].includes('Files')
document.addEventListener('dragenter', (event) => {
  if (!carriesFiles(event)) return
  dragDepth++
  $('drop').hidden = false
})
document.addEventListener('dragover', (event) => {
  if (!carriesFiles(event)) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'copy'
})
document.addEventListener('dragleave', (event) => {
  if (!carriesFiles(event)) return
  dragDepth = Math.max(0, dragDepth - 1)
  if (dragDepth === 0) $('drop').hidden = true
})
document.addEventListener('drop', (event) => {
  if (!carriesFiles(event)) return
  event.preventDefault()
  dragDepth = 0
  $('drop').hidden = true
  addDocs([...event.dataTransfer.files].map(fromFile))
})

// ---- start ----

$('paste-key').textContent = isMac ? '⌘V' : 'Ctrl+V'
$('open').title = isMac ? '⌘O' : 'Ctrl+O'
setTitle(null)
showScreen('start')
testReady()

// Files sent with Open with: the ones the app opened with now, and more whenever the person sends them.
if (typeof bridge?.files?.onOpen === 'function') {
  try {
    bridge.files.onOpen((files) => {
      if (Array.isArray(files) && files.length > 0) addDocs(files.map(fromOpened))
    })
  } catch (err) {
    console.error(err)
  }
}
