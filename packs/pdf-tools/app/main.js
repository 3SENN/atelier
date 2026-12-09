/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// PDF tools: pages from PDFs and pictures in one document, in the order the
// person wants, turned or taken out as they like, then saved as one PDF, some
// pages as a PDF of their own, a PDF per page or per range, or pages as
// pictures. Files come from Open with (atelier.files.onOpen), Add files
// (atelier.files.open), a drop or a paste. Everything happens in this page
// and its workers: nothing is sent anywhere, and the pack asks for no network.
//
// The modules: logic.js (the rules; no DOM), ops.js (the pdf-lib work, shared
// with the companion's service in svc/pdf.js), work.js and worker.js (where
// that work runs), render.js (pdf.js: thumbnails and pictures), pages.js (the
// grid), ui.js and i18n.js (English and Dutch).
import { formatNumber, lang, t, translatePage } from './i18n.js'
import {
  DEFAULT_SETTINGS,
  MAX_PAGES,
  MAX_TOTAL_BYTES,
  PICKER_EXTENSIONS,
  SAVE_MAX_BYTES,
  THUMB_BOX,
  createHistory,
  documentName,
  fileName,
  fill,
  formatBytes,
  formatRanges,
  imageSize,
  jpegOrientation,
  moveBy,
  moveTo,
  normaliseRotation,
  normaliseSettings,
  orientedSize,
  pagesName,
  partName,
  pictureName,
  sameOrder,
  sniffKind,
  splitPlan,
  stemOf,
  uniqueNames,
  zipSize,
} from './logic.js'
import { createPages } from './pages.js'
import { closePdf, createQueue, openPdf, pagePicture, pageThumbnail, picturePicture, pictureThumbnail } from './render.js'
import { commandKey, errorText, isMac, placeIcons, segmented } from './ui.js'
import { createWork } from './work.js'

translatePage()
placeIcons()

const $ = (id) => document.getElementById(id)
/** Atelier's bridge; missing when the page is opened outside Atelier, where the rest still works. */
const bridge = globalThis.atelier ?? null
const work = createWork()
const thumbnails = createQueue(2)
const history = createHistory(50)

const state = {
  /** Every file whose pages are in the document or in Undo: { id, name, stem, kind, blob, size, doc, pages, stored, shape, orientation }. */
  sources: new Map(),
  /** The document, in order: { id, source, page (from 0), rotate (added, clockwise) }. Never changed in place, so Undo can keep it. */
  items: [],
  /** Thumbnails by `${source}:${page}`: { url, width, height }, 'pending' or 'failed'. */
  thumbs: new Map(),
  settings: { ...DEFAULT_SETTINGS },
  ranges: '',
  /** What is being done ({ stop }), or null. */
  busy: null,
}
/** Each page by id, with its place: rebuilt with every change. */
let byId = new Map()
let nextSource = 1
let nextItem = 1

// ---- saying things ----

/** Says something to screen readers (the same text twice is still said). */
function announce(text) {
  const live = $('live')
  live.textContent = ''
  requestAnimationFrame(() => (live.textContent = text))
}

let messageTimer = 0
/** A message above the pages: 'info' fades after a while (with Undo, a little later); 'error' stays until the next. */
function showMessage(text, { tone = 'info', undo = false } = {}) {
  const box = $('message')
  clearTimeout(messageTimer)
  box.hidden = !text
  if (!text) return
  box.className = `ax-notice message${tone === 'error' ? ' ax-notice--danger' : ''}`
  box.setAttribute('role', tone === 'error' ? 'alert' : 'status')
  $('message-text').textContent = text
  $('message-undo').hidden = !undo
  if (tone === 'info') messageTimer = setTimeout(() => (box.hidden = true), undo ? 12_000 : 6_000)
}

/** What the app's sidebar row and tab show: the page count, and progress while it works. */
const status = { text: null, progress: null }
function setStatus(patch) {
  Object.assign(status, patch)
  try {
    void bridge?.status?.set({ ...status })?.catch(() => undefined)
  } catch {
    // An older Atelier: no status on the row.
  }
}

let idleWaiters = []
/** Resolves once nothing is being added or saved. */
const whenIdle = () => (state.busy ? new Promise((resolve) => idleWaiters.push(resolve)) : Promise.resolve())

/** Shows work in progress (text, a fraction or null for "can't tell", and a Stop), or ends it with null. */
function setBusy(text, progress = null, stop = null) {
  state.busy = text ? { stop } : null
  $('busy').hidden = !text
  $('busy-text').textContent = text ?? ''
  $('busy-stop').hidden = !stop
  setProgress(text ? progress : null)
  $('main').setAttribute('aria-busy', String(Boolean(text)))
  renderButtons()
  if (!text) for (const resolve of idleWaiters.splice(0)) resolve()
}

let lastProgress
function setProgress(fraction) {
  const bar = $('busy-progress')
  if (fraction === null) bar.removeAttribute('value')
  else bar.value = fraction
  // The tab and the sidebar row show it too, moving in steps of 5%.
  const step = fraction === null ? null : Math.round(fraction * 20) / 20
  if (step === lastProgress) return
  lastProgress = step
  setStatus({ progress: state.busy ? step : null })
}

function testReady() {
  try {
    bridge?.test?.ready({ pages: state.items.length, selected: pages.selection().length, busy: Boolean(state.busy) })
  } catch {
    // Only test runs read it.
  }
}

const pagesText = (n) => (n === 1 ? t('{n} page', { n: 1 }) : t('{n} pages', { n: formatNumber(n) }))

/** What went wrong adding a file, in words. */
function problemText({ code, name }) {
  switch (code) {
    case 'encrypted':
      return t('“{name}” is protected with a password or locked against changes, so PDF tools can’t use its pages.', { name })
    case 'not-supported':
      return t('“{name}” isn’t a PDF, PNG or JPEG.', { name })
    case 'damaged-image':
      return t('“{name}” couldn’t be read as a picture. It may be damaged.', { name })
    case 'too-large':
      return t('“{name}” would take the files past {max}, the most PDF tools holds at once.', { name, max: formatBytes(MAX_TOTAL_BYTES, lang) })
    case 'too-many-pages':
      return t('“{name}” would take the document past {max} pages, the most PDF tools holds at once.', { name, max: formatNumber(MAX_PAGES) })
    case 'unreadable':
      return t('“{name}” couldn’t be read.', { name })
    default:
      return t('“{name}” couldn’t be opened. It may be damaged, or not really a PDF.', { name })
  }
}

// ---- the grid ----

const pages = createPages($('pages'), {
  scroller: $('scroller'),
  marker: $('marker'),
  t,
  onSelection: () => {
    renderSelection()
    testReady()
  },
  onMove: (ids, index) => place(ids, index),
  onCommand: (name) => command(name),
  onVisible: (id) => wantThumbnail(id),
  onHidden: (id) => dropThumbnail(id),
})

const thumbKey = (item) => `${item.source}:${item.page}`

function viewOf(item, index) {
  const source = state.sources.get(item.source)
  const thumb = state.thumbs.get(thumbKey(item))
  return {
    id: item.id,
    number: index + 1,
    name: source?.name ?? '',
    page: source?.kind === 'pdf' ? item.page + 1 : null,
    rotate: item.rotate,
    shape: source?.shape ?? null,
    thumb: thumb && typeof thumb === 'object' ? thumb : null,
  }
}

/** Draws a page's thumbnail once it comes near the screen. */
function wantThumbnail(id) {
  const entry = byId.get(id)
  if (!entry) return
  const item = entry.item
  const key = thumbKey(item)
  if (state.thumbs.has(key)) return
  state.thumbs.set(key, 'pending')
  thumbnails.add(key, () => makeThumbnail(item)).then((thumb) => {
    const gone = state.thumbs.get(key) !== 'pending' || !state.sources.has(item.source)
    if (gone) {
      if (thumb && typeof thumb === 'object') URL.revokeObjectURL(thumb.url)
      return
    }
    if (thumb === null) state.thumbs.delete(key)
    else state.thumbs.set(key, thumb)
    const now = byId.get(id)
    if (now && thumb && typeof thumb === 'object') pages.repaint(viewOf(now.item, now.index))
  })
}

/** A page scrolled away before its turn: it isn't drawn. */
function dropThumbnail(id) {
  const entry = byId.get(id)
  if (!entry) return
  const key = thumbKey(entry.item)
  if (state.thumbs.get(key) === 'pending' && thumbnails.drop(key)) state.thumbs.delete(key)
}

async function makeThumbnail(item) {
  const source = state.sources.get(item.source)
  if (!source) return null
  const ratio = Math.min(2, window.devicePixelRatio || 1)
  try {
    const made = source.kind === 'pdf' ? await pageThumbnail(source.doc, item.page + 1, THUMB_BOX, ratio) : await pictureThumbnail(source.blob, source.stored, source.orientation, THUMB_BOX, ratio)
    return made ? { url: URL.createObjectURL(made.blob), width: made.width, height: made.height } : null
  } catch {
    // A page pdf.js can't draw keeps its blank sheet; it can still be saved.
    return 'failed'
  }
}

// ---- drawing the page ----

function render() {
  byId = new Map(state.items.map((item, index) => [item.id, { item, index }]))
  const any = state.items.length > 0
  $('start').hidden = any
  $('work').hidden = !any
  $('tools').hidden = !any
  pages.update(state.items.map(viewOf))
  renderMeta()
  renderSelection()
  testReady()
}

/** The sources the document uses, in the order they first come. */
function sourcesInOrder() {
  const seen = new Set()
  const out = []
  for (const item of state.items) {
    if (seen.has(item.source)) continue
    seen.add(item.source)
    const source = state.sources.get(item.source)
    if (source) out.push(source)
  }
  return out
}

function renderMeta() {
  const used = sourcesInOrder()
  const n = state.items.length
  const meta = $('meta')
  meta.hidden = n === 0
  meta.textContent = n === 0 ? '' : [pagesText(n), used.length === 1 ? used[0].name : t('{n} files', { n: used.length }), formatBytes(used.reduce((sum, s) => sum + s.size, 0), lang)].join(' · ')
  document.title = used.length === 1 ? `${used[0].name} · ${t('PDF tools')}` : t('PDF tools')
  setStatus({ text: n > 0 ? pagesText(n) : null })
}

function renderSelection() {
  const picked = pages.selection()
  const n = state.items.length
  $('count').textContent = picked.length > 0 ? t('{n} of {total} selected', { n: formatNumber(picked.length), total: formatNumber(n) }) : pagesText(n)
  $('select-all').hidden = n === 0 || picked.length === n
  $('select-none').hidden = picked.length === 0
  renderPanel()
  renderButtons()
}

function renderButtons() {
  const busy = Boolean(state.busy)
  const picked = pages.selection().length
  for (const id of ['rotate-left', 'rotate-right', 'move-earlier', 'move-later', 'delete']) $(id).disabled = busy || picked === 0
  $('save').disabled = busy || state.items.length === 0
  $('extract').disabled = busy || picked === 0
  $('split').disabled = busy || !currentPlan().ok
  $('pictures').disabled = busy || state.items.length === 0
  $('clear').disabled = busy
  $('undo').disabled = busy || !history.canUndo()
}

/** The split the panel describes: every page, or the ranges typed. */
function currentPlan() {
  if (state.items.length === 0) return { ok: false, reason: 'empty', part: '' }
  return splitPlan(state.items.length, state.settings.splitMode === 'ranges' ? state.ranges || ' ' : '')
}

function rangeText(plan) {
  switch (plan.reason) {
    case 'empty':
      return t('Type the pages for each PDF, such as 1-3, 4-8.')
    case 'zero':
      return t('Pages count from 1.')
    case 'outside':
      return t('“{part}” goes past the last page, {n}.', { part: plan.part, n: state.items.length })
    default:
      return t('“{part}” isn’t a page or a range, such as 1-3.', { part: plan.part })
  }
}

function renderPanel() {
  const n = state.items.length
  const picked = pages.selection()
  const positions = picked.map((id) => (byId.get(id)?.index ?? 0) + 1)
  $('extract-hint').textContent = picked.length === 0 ? t('Select pages to save them as a PDF of their own.') : picked.length === 1 ? t('Page {pages} as a new PDF.', { pages: positions[0] }) : t('Pages {pages} as a new PDF.', { pages: formatRanges(positions) })

  const byRanges = state.settings.splitMode === 'ranges'
  $('ranges-field').hidden = !byRanges
  const plan = currentPlan()
  const wrong = byRanges && !plan.ok && state.ranges.trim() !== ''
  $('ranges').setAttribute('aria-invalid', String(wrong))
  $('split-hint').classList.toggle('is-error', wrong)
  let hint = ''
  if (!plan.ok) hint = n === 0 ? '' : rangeText(plan)
  else if (!byRanges) hint = n === 1 ? t('The one page as a PDF.') : t('One PDF for each of the {n} pages, in a ZIP.', { n: formatNumber(n) })
  else {
    const parts = plan.parts.map((p) => formatRanges(p.pages))
    hint = plan.parts.length === 1 ? t('One PDF: pages {ranges}.', { ranges: parts[0] }) : t('{n} PDFs in a ZIP: pages {ranges}.', { n: plan.parts.length, ranges: parts.join('; ') })
    if (plan.missing.length > 0) hint += ` ${t('Pages {pages} aren’t in any of them.', { pages: formatRanges(plan.missing) })}`
  }
  $('split-hint').textContent = hint

  const only = state.settings.selectedOnly && picked.length > 0
  $('picture-selected').disabled = picked.length === 0
  const count = only ? picked.length : n
  $('pictures-hint').textContent = count === 1 ? t('One picture.') : t('{n} pictures, one for each page, in a ZIP.', { n: formatNumber(count) })
}

function showSettings() {
  const s = state.settings
  $('opt-info').checked = s.removeInfo
  $('opt-numbers').checked = s.pageNumbers
  splitModes.set(s.splitMode)
  pictureTypes.set(s.imageType)
  $('picture-dpi').value = String(s.dpi)
  $('picture-selected').checked = s.selectedOnly
}

let rememberTimer = 0
function change(patch) {
  state.settings = normaliseSettings({ ...state.settings, ...patch })
  showSettings()
  renderPanel()
  renderButtons()
  clearTimeout(rememberTimer)
  rememberTimer = setTimeout(() => void bridge?.storage?.set('settings', state.settings)?.catch(() => undefined), 500)
}

const splitModes = segmented($('split-mode'), (mode) => {
  change({ splitMode: mode })
  if (mode === 'ranges') $('ranges').focus()
})
const pictureTypes = segmented($('picture-type'), (type) => change({ imageType: type }))

// ---- changing the document (every change can be undone) ----

const snapshot = () => ({ items: state.items, selected: pages.selection(), focus: pages.focused() })

/** Makes a change: the old document goes on the Undo stack, the new one is drawn, and files no one uses any more are let go. */
function commit(items, { select = [], focus = null, scroll = true } = {}) {
  history.push(snapshot())
  state.items = items
  settle(select, focus, scroll)
}

function settle(select, focus, scroll = true) {
  render()
  if (state.items.length > 0) pages.setSelection(select, focus, scroll)
  collect()
  renderButtons()
}

function undo() {
  if (state.busy) return
  const back = history.undo(snapshot())
  if (!back) return
  state.items = back.items
  settle(back.selected, back.focus)
  showMessage('')
  announce(t('Undone.'))
}

function redo() {
  if (state.busy) return
  const again = history.redo(snapshot())
  if (!again) return
  state.items = again.items
  settle(again.selected, again.focus)
  announce(t('Done again.'))
}

/** Lets go of files neither the document nor Undo uses: pdf.js closes them and their thumbnails go. */
function collect() {
  const used = new Set(state.items.map((i) => i.source))
  for (const s of history.states()) for (const i of s.items) used.add(i.source)
  for (const [id, source] of state.sources) {
    if (used.has(id)) continue
    state.sources.delete(id)
    if (source.doc) void closePdf(source.doc)
    source.blob = null
    for (const [key, thumb] of state.thumbs) {
      if (!key.startsWith(`${id}:`)) continue
      if (thumb === 'pending') thumbnails.drop(key)
      else if (typeof thumb === 'object') URL.revokeObjectURL(thumb.url)
      state.thumbs.delete(key)
    }
  }
}

/** A command from the toolbar or the keyboard, for the picked pages (or the page with the focus when none are picked). */
function command(name) {
  if (state.busy) return
  const ids = pages.targets()
  if (ids.length === 0) return
  if (name === 'left' || name === 'right') rotate(ids, name === 'left' ? -90 : 90)
  else if (name === 'delete') remove(ids)
  else if (name === 'earlier' || name === 'later') move(ids, name === 'earlier' ? -1 : 1)
  else if (name === 'first' || name === 'last') place(ids, name === 'first' ? 0 : state.items.length)
}

function rotate(ids, delta) {
  const picked = new Set(ids)
  commit(
    state.items.map((item) => (picked.has(item.id) ? { ...item, rotate: normaliseRotation(item.rotate + delta) } : item)),
    { select: pages.selection(), focus: pages.focused(), scroll: false },
  )
  if (ids.length === 1) announce(t(delta > 0 ? 'Turned page {n} right.' : 'Turned page {n} left.', { n: (byId.get(ids[0])?.index ?? 0) + 1 }))
  else announce(t(delta > 0 ? 'Turned {n} pages right.' : 'Turned {n} pages left.', { n: ids.length }))
}

function remove(ids) {
  const picked = new Set(ids)
  const at = state.items.findIndex((item) => picked.has(item.id))
  const rest = state.items.filter((item) => !picked.has(item.id))
  const next = rest[Math.min(at, rest.length - 1)] ?? null
  commit(rest, { focus: next?.id ?? null })
  showMessage(ids.length === 1 ? t('Removed 1 page.') : t('Removed {n} pages.', { n: formatNumber(ids.length) }), { undo: true })
  if (rest.length === 0) $('start-add').focus()
}

function reorder(order, ids, words) {
  const now = state.items.map((item) => item.id)
  if (sameOrder(now, order)) return
  commit(
    order.map((id) => byId.get(id).item),
    { select: pages.selection(), focus: pages.focused() ?? ids[0] },
  )
  const first = byId.get(ids[0])
  announce(ids.length === 1 ? t('Moved to place {n}.', { n: (first?.index ?? 0) + 1 }) : words)
}

function move(ids, delta) {
  reorder(moveBy(state.items.map((item) => item.id), new Set(ids), delta), ids, t('Moved {n} pages.', { n: ids.length }))
}

/** Puts pages before the page at `index` (a drop, or Ctrl+Home and Ctrl+End). */
function place(ids, index) {
  if (state.busy) return
  reorder(moveTo(state.items.map((item) => item.id), ids, index), ids, t('Moved {n} pages.', { n: ids.length }))
}

function removeAll() {
  if (state.busy || state.items.length === 0) return
  commit([])
  showMessage(t('Removed all pages.'), { undo: true })
  $('start-add').focus()
}

// ---- adding files ----

/** A file to add: its name, its size when known, and how to read it as a Blob. */
const fromFile = (file) => ({ name: file.name, size: file.size, read: async () => file })
const fromPicked = (file) => ({ name: file.name, size: file.size, read: async () => new Blob([file.data]) })
const fromOpened = (file) => ({
  name: String(file.name ?? ''),
  size: Number(file.size) || 0,
  read: async () => {
    const res = await fetch(file.url)
    if (!res.ok) throw Object.assign(new Error(`${res.status}`), { code: 'unreadable' })
    return res.blob()
  },
})

/** Adds files one batch after another, so two quick drops can't pass the limits together. */
let adding = Promise.resolve()
function addFiles(entries) {
  adding = adding
    .then(whenIdle)
    .then(() => addNow(entries))
    .catch((err) => {
      setBusy(null)
      showMessage(t('Couldn’t add those files: {reason}', { reason: errorText(err) }), { tone: 'error' })
    })
  return adding
}

async function addNow(entries) {
  const problems = []
  const added = []
  let bytes = sourcesInOrder().reduce((sum, s) => sum + s.size, 0)
  let count = state.items.length
  for (const [i, entry] of entries.entries()) {
    const name = String(entry.name || t('Pasted picture'))
    setBusy(entries.length > 1 ? t('Opening {name} ({n} of {total})…', { name, n: i + 1, total: entries.length }) : t('Opening {name}…', { name }))
    if (bytes + (entry.size || 0) > MAX_TOTAL_BYTES) {
      problems.push({ code: 'too-large', name })
      continue
    }
    let source = null
    try {
      const blob = await entry.read()
      const head = new Uint8Array(await blob.slice(0, 512 * 1024).arrayBuffer())
      const kind = sniffKind(head)
      if (!kind) throw Object.assign(new Error(name), { code: 'not-supported' })
      if (bytes + blob.size > MAX_TOTAL_BYTES) throw Object.assign(new Error(name), { code: 'too-large' })
      source = { id: nextSource++, name, stem: stemOf(name), kind, blob, size: blob.size, doc: null, pages: 1, stored: null, shape: null, orientation: 1 }
      if (kind === 'pdf') {
        // pdf.js takes these bytes over; the blob stays for saving.
        source.doc = await openPdf(new Uint8Array(await blob.arrayBuffer()))
        source.pages = source.doc.numPages
      } else {
        source.stored = imageSize(head)
        if (!source.stored) throw Object.assign(new Error(name), { code: 'damaged-image' })
        source.orientation = kind === 'jpeg' ? jpegOrientation(head) : 1
        source.shape = orientedSize(source.stored, source.orientation)
      }
      if (count + source.pages > MAX_PAGES) throw Object.assign(new Error(name), { code: 'too-many-pages' })
    } catch (err) {
      if (source?.doc) await closePdf(source.doc)
      problems.push({ code: err?.code ?? 'damaged', name })
      continue
    }
    bytes += source.size
    count += source.pages
    state.sources.set(source.id, source)
    added.push({ source, items: Array.from({ length: source.pages }, (_, page) => ({ id: nextItem++, source: source.id, page, rotate: 0 })) })
  }
  setBusy(null)

  // New pages go at the end, and the grid shows the first of them.
  const fresh = added.flatMap((a) => a.items)
  if (fresh.length > 0) commit([...state.items, ...fresh], { focus: fresh[0].id })
  const said = []
  if (added.length === 1) said.push(added[0].source.kind === 'pdf' ? t('Added {name}: {pages}.', { name: added[0].source.name, pages: pagesText(added[0].items.length) }) : t('Added {name}.', { name: added[0].source.name }))
  if (added.length > 1) said.push(t('Added {n} files: {pages}.', { n: added.length, pages: pagesText(fresh.length) }))
  for (const problem of problems.slice(0, 3)) said.push(problemText(problem))
  if (problems.length > 3) said.push(t('{n} more files were left out.', { n: problems.length - 3 }))
  if (said.length > 0) showMessage(said.join(' '), { tone: problems.length > 0 ? 'error' : 'info' })
}

/** Add files: Atelier's file picker (or the browser's, outside Atelier). */
async function pickFiles() {
  if (!bridge?.files?.open) return $('file-input').click()
  try {
    const picked = await bridge.files.open({ accept: PICKER_EXTENSIONS, multiple: true })
    if (Array.isArray(picked) && picked.length > 0) await addFiles(picked.map(fromPicked))
  } catch (err) {
    const big = /too large|50 MB/i.test(errorText(err))
    showMessage(big ? t('Add files takes files up to 50 MB each. Drop bigger ones here, or open them with PDF tools from Downloads or Files.') : t('Couldn’t add those files: {reason}', { reason: errorText(err) }), { tone: 'error' })
  }
}

// ---- saving ----

const words = () => ({
  edited: t('{name} (edited)'),
  merged: t('{name} (merged)'),
  page: t('{name} (page {pages})'),
  pages: t('{name} (pages {pages})'),
  many: t('{name} ({n} pages)'),
  split: t('{name} (split)'),
  pictures: t('{name} (pictures)'),
})

/** The files saved things are named after: the document's PDFs in order, then its pictures (a cover photo doesn't name a report). */
function namingStems() {
  const used = sourcesInOrder()
  return [...used.filter((s) => s.kind === 'pdf'), ...used.filter((s) => s.kind !== 'pdf')].map((s) => s.stem)
}
const docStem = () => namingStems()[0] ?? 'document'
const partOf = (item) => ({ source: item.source, page: item.page, rotate: item.rotate })

function saveFailed(err, what) {
  if (err?.cancelled) return showMessage(t('Stopped.'))
  const name = err?.file ?? ''
  if (['encrypted', 'damaged', 'not-pdf', 'no-pages'].includes(err?.code)) return showMessage(t('Couldn’t read “{name}” to save it. It may be damaged.', { name }), { tone: 'error' })
  if (err?.code === 'damaged-image') return showMessage(t('“{name}” couldn’t be read as a picture. It may be damaged.', { name }), { tone: 'error' })
  showMessage(t('Couldn’t make {what}: {reason}', { what, reason: errorText(err) }), { tone: 'error' })
}

function tooLarge(size) {
  showMessage(t('This comes to {size}, more than the {max} PDF tools can save at once. Save fewer pages, or split them.', { size: formatBytes(size, lang), max: formatBytes(SAVE_MAX_BYTES, lang) }), { tone: 'error' })
}

/** Saves bytes where the person chooses (Atelier's save dialog). */
async function saveBytes(name, bytes) {
  if (bytes.length > SAVE_MAX_BYTES) return tooLarge(bytes.length)
  if (!bridge?.files?.save) return showMessage(t('Saving isn’t available here.'), { tone: 'error' })
  setBusy(t('Choose where to save it…'))
  try {
    const reply = await bridge.files.save(name, bytes)
    if (reply?.saved) showMessage(t('Saved {name}.', { name: reply.name || name }))
  } finally {
    setBusy(null)
  }
}

/** Several files as one stored ZIP (PDFs and pictures are compressed already). */
async function saveZip(name, files) {
  const size = zipSize(files.map((f) => ({ name: f.name, size: f.bytes.length })))
  if (size > SAVE_MAX_BYTES) return tooLarge(size)
  const { zipSync } = await import('fflate')
  const entries = {}
  for (const f of files) entries[f.name] = [f.bytes, { level: 0 }]
  await saveBytes(name, zipSync(entries, { level: 0 }))
}

/** Puts PDFs together in the worker, with progress and a Stop. */
async function build(documents, text) {
  const ids = [...new Set(documents.flat().map((p) => p.source))]
  const read = () =>
    Promise.all(
      ids.map(async (id) => {
        const source = state.sources.get(id)
        return { id, name: source.name, kind: source.kind, bytes: new Uint8Array(await source.blob.arrayBuffer()) }
      }),
    )
  setBusy(text, 0, () => work.cancel())
  try {
    return await work.build(read, documents, { removeInfo: state.settings.removeInfo, pageNumbers: state.settings.pageNumbers }, (p) => setProgress(p))
  } finally {
    setBusy(null)
  }
}

async function savePdf() {
  if (state.busy || state.items.length === 0) return
  try {
    const [out] = await build([state.items.map(partOf)], t('Making the PDF…'))
    await saveBytes(documentName(namingStems(), words()), out.bytes)
  } catch (err) {
    saveFailed(err, t('the PDF'))
  }
}

async function saveSelected() {
  const ids = pages.selection()
  if (state.busy || ids.length === 0) return
  try {
    const chosen = ids.map((id) => byId.get(id))
    const [out] = await build([chosen.map((c) => partOf(c.item))], t('Making the PDF…'))
    await saveBytes(pagesName(docStem(), chosen.map((c) => c.index + 1), words()), out.bytes)
  } catch (err) {
    saveFailed(err, t('the PDF'))
  }
}

async function saveSplit() {
  const plan = currentPlan()
  if (state.busy || !plan.ok || plan.parts.length === 0) return
  const items = state.items
  const stem = docStem()
  try {
    const outputs = await build(plan.parts.map((part) => part.pages.map((n) => partOf(items[n - 1]))), t('Splitting…'))
    const names = uniqueNames(plan.parts.map((part) => partName(stem, part, items.length)))
    if (outputs.length === 1) await saveBytes(names[0], outputs[0].bytes)
    else await saveZip(fileName(fill(words().split, { name: stem }), 'zip'), names.map((name, i) => ({ name, bytes: outputs[i].bytes })))
  } catch (err) {
    saveFailed(err, t('the PDFs'))
  }
}

/** Every page (or the picked ones) drawn as a picture, one after another, then saved as one picture or a ZIP. */
async function savePictures() {
  if (state.busy || state.items.length === 0) return
  const picked = pages.selection()
  const ids = state.settings.selectedOnly && picked.length > 0 ? picked : state.items.map((item) => item.id)
  const chosen = ids.map((id) => byId.get(id))
  const { imageType: type, dpi } = state.settings
  const total = state.items.length
  const stem = docStem()
  const controller = new AbortController()
  const files = []
  setBusy(t('Making pictures…'), 0, () => controller.abort())
  try {
    let size = 22
    for (const [k, { item, index }] of chosen.entries()) {
      if (controller.signal.aborted) break
      const source = state.sources.get(item.source)
      if (!source) continue
      const bytes = source.kind === 'pdf' ? await pagePicture(source.doc, item.page + 1, item.rotate, { dpi, type }, controller.signal) : await picturePicture(source.blob, item.rotate, { type })
      const name = pictureName(stem, index + 1, total, type)
      size += zipSize([{ name, size: bytes.length }]) - 22
      if (size > SAVE_MAX_BYTES) throw Object.assign(new Error('too large'), { code: 'too-large', size })
      files.push({ name, bytes })
      setProgress((k + 1) / chosen.length)
      // A breath between pages, so the page stays responsive.
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  } catch (err) {
    setBusy(null)
    if (controller.signal.aborted || err?.name === 'RenderingCancelledException') return showMessage(t('Stopped.'))
    if (err?.code === 'too-large') return showMessage(t('These pictures come to more than {max}, the most PDF tools can save at once. Choose JPEG, a lower sharpness, or fewer pages.', { max: formatBytes(SAVE_MAX_BYTES, lang) }), { tone: 'error' })
    return showMessage(t('Couldn’t make the pictures: {reason}', { reason: errorText(err) }), { tone: 'error' })
  }
  setBusy(null)
  if (controller.signal.aborted) return showMessage(t('Stopped.'))
  try {
    if (files.length === 1) await saveBytes(files[0].name, files[0].bytes)
    else await saveZip(fileName(fill(words().pictures, { name: stem }), 'zip'), files)
  } catch (err) {
    showMessage(t('Couldn’t save {name}: {reason}', { name: stem, reason: errorText(err) }), { tone: 'error' })
  }
}

// ---- wiring ----

/** A button's tooltip: its label and its shortcut. */
function shortcut(id, keys) {
  const button = $(id)
  button.title = `${button.getAttribute('aria-label') || button.textContent.trim()} (${keys})`
}

const mod = isMac ? '⌘' : 'Ctrl+'
$('paste-key').textContent = isMac ? '⌘V' : 'Ctrl+V'
$('pages-help').textContent = t('Arrow keys move between pages. Space selects a page and Shift selects a run. {key} with an arrow key moves the selected pages. R turns them right, Shift+R left, and Delete removes them.', { key: isMac ? '⌘' : 'Ctrl' })
shortcut('add', `${mod}O`)
shortcut('save', `${mod}S`)
shortcut('rotate-left', 'Shift+R')
shortcut('rotate-right', 'R')
shortcut('move-earlier', `${mod}←`)
shortcut('move-later', `${mod}→`)
shortcut('delete', isMac ? '⌫' : 'Delete')
shortcut('undo', `${mod}Z`)

$('add').addEventListener('click', () => void pickFiles())
$('start-add').addEventListener('click', () => void pickFiles())
$('save').addEventListener('click', () => void savePdf())
$('extract').addEventListener('click', () => void saveSelected())
$('split').addEventListener('click', () => void saveSplit())
$('pictures').addEventListener('click', () => void savePictures())
$('rotate-left').addEventListener('click', () => command('left'))
$('rotate-right').addEventListener('click', () => command('right'))
$('move-earlier').addEventListener('click', () => command('earlier'))
$('move-later').addEventListener('click', () => command('later'))
$('delete').addEventListener('click', () => command('delete'))
$('undo').addEventListener('click', () => undo())
$('message-undo').addEventListener('click', () => {
  undo()
  pages.focusList()
})
$('message-close').addEventListener('click', () => showMessage(''))
$('busy-stop').addEventListener('click', () => state.busy?.stop?.())
$('clear').addEventListener('click', () => removeAll())
$('select-all').addEventListener('click', () => pages.setSelection(state.items.map((item) => item.id), pages.focused(), false))
$('select-none').addEventListener('click', () => pages.setSelection([], pages.focused(), false))
$('opt-info').addEventListener('change', (event) => change({ removeInfo: event.target.checked }))
$('opt-numbers').addEventListener('change', (event) => change({ pageNumbers: event.target.checked }))
$('picture-dpi').addEventListener('change', (event) => change({ dpi: Number(event.target.value) }))
$('picture-selected').addEventListener('change', (event) => change({ selectedOnly: event.target.checked }))
$('ranges').addEventListener('input', (event) => {
  state.ranges = event.target.value
  renderPanel()
  renderButtons()
})
$('ranges').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault()
    void saveSplit()
  }
})
$('file-input').addEventListener('change', (event) => {
  void addFiles([...event.target.files].map(fromFile))
  event.target.value = ''
})

// Keyboard: Ctrl+O (⌘O) adds files, Ctrl+S saves the PDF, Ctrl+Z undoes and Ctrl+Shift+Z (or Ctrl+Y) does again.
document.addEventListener('keydown', (event) => {
  if (!commandKey(event) || event.altKey) return
  const key = event.key.toLowerCase()
  const inField = event.target instanceof Element && Boolean(event.target.closest('input, textarea, select'))
  if (key === 'o') {
    event.preventDefault()
    void pickFiles()
  } else if (key === 's' && !event.shiftKey) {
    event.preventDefault()
    void savePdf()
  } else if (key === 'z' && !inField) {
    event.preventDefault()
    if (event.shiftKey) redo()
    else undo()
  } else if (key === 'y' && !inField) {
    event.preventDefault()
    redo()
  }
})

// Pasting files (or a copied picture) anywhere outside a text field adds them.
document.addEventListener('paste', (event) => {
  const target = event.target
  if (target instanceof Element && target.closest('input, textarea, select')) return
  const files = [...(event.clipboardData?.files ?? [])]
  if (files.length === 0) return
  event.preventDefault()
  void addFiles(files.map(fromFile))
})

// Dropping files anywhere adds them. Pages dragged within the grid are pages.js's.
let dragDepth = 0
const carriesFiles = (event) => [...(event.dataTransfer?.types ?? [])].includes('Files') && !pages.isMoving(event)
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
  void addFiles([...event.dataTransfer.files].map(fromFile))
})

// ---- start ----

async function start() {
  const saved = bridge?.storage ? await bridge.storage.get('settings').catch(() => null) : null
  state.settings = normaliseSettings(saved ?? DEFAULT_SETTINGS)
  showSettings()
  render()
  // Called now with the files the app was opened with, and again whenever more are sent to it.
  if (typeof bridge?.files?.onOpen === 'function') {
    try {
      bridge.files.onOpen((files) => {
        if (Array.isArray(files) && files.length > 0) void addFiles(files.map(fromOpened))
      })
    } catch (err) {
      console.error(err)
    }
  }
}

void start()
