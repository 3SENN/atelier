/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// PDF tools' rules, with no page, canvas, worker or PDF library in them, so
// the tests can run every one: which files it takes, page ranges as people
// write them ("1-3, 5, 8-"), selecting and moving pages, the split plan,
// names, the size of a page made from a picture, where a page number goes,
// and the few bytes of PNG and JPEG it reads itself. The page (main.js,
// pages.js, render.js), the PDF work both the page and the companion use
// (ops.js) and the service (svc/pdf.js) all use these.

// ---- limits ----

/** The most the files on the page may come to together. */
export const MAX_TOTAL_BYTES = 200 * 1024 * 1024
/** The most pages the page holds at once, so a very long document stays quick. */
export const MAX_PAGES = 2000
/** The largest file atelier.files.save takes (50 MB), and so the largest PDF or ZIP the page saves. */
export const SAVE_MAX_BYTES = 50 * 1024 * 1024
/** What one service call may read in all: a call has 30 seconds. */
export const SERVICE_MAX_BYTES = 100 * 1024 * 1024
/** How many files one service answer may hold (what Atelier keeps for a pack at once). */
export const SERVICE_MAX_FILES = 50
/** The extensions atelier.files.open is given. */
export const PICKER_EXTENSIONS = ['pdf', 'png', 'jpg', 'jpeg']
/** The box a page's thumbnail fits in, in CSS pixels. */
export const THUMB_BOX = Object.freeze({ width: 128, height: 168 })
/** The resolutions pages are saved as pictures at. */
export const EXPORT_DPI = [96, 150, 300]
/** The most pixels one page is drawn at as a picture (about 40 megapixels). */
export const EXPORT_MAX_PIXELS = 40_000_000
/** A4 in PDF units (points): the largest page a picture becomes. */
export const A4 = Object.freeze({ width: 595.28, height: 841.89 })

/** What a person starts with, and what is remembered between visits. */
export const DEFAULT_SETTINGS = Object.freeze({
  removeInfo: true,
  pageNumbers: false,
  splitMode: 'pages',
  imageType: 'png',
  dpi: 150,
  selectedOnly: false,
})

/** Settings that are always usable, from whatever was saved: anything unknown falls back to the default. */
export function normaliseSettings(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}
  const d = DEFAULT_SETTINGS
  const flag = (key) => (typeof r[key] === 'boolean' ? r[key] : d[key])
  return {
    removeInfo: flag('removeInfo'),
    pageNumbers: flag('pageNumbers'),
    splitMode: r.splitMode === 'ranges' ? 'ranges' : 'pages',
    imageType: r.imageType === 'jpeg' ? 'jpeg' : 'png',
    dpi: EXPORT_DPI.includes(r.dpi) ? r.dpi : d.dpi,
    selectedOnly: flag('selectedOnly'),
  }
}

// ---- which files it takes ----

const ascii = (bytes, at, length) => String.fromCharCode(...bytes.subarray(at, at + length))
const u16be = (b, at) => (b[at] << 8) | b[at + 1]
const u32be = (b, at) => ((b[at] << 24) >>> 0) + ((b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3])

/** Whether bytes are a PDF: "%PDF-" in the first kilobyte (some files have a little before it). */
export function isPdf(bytes) {
  if (!bytes || bytes.length < 5) return false
  const end = Math.min(bytes.length - 4, 1024)
  for (let at = 0; at < end; at++) {
    if (bytes[at] === 0x25 && bytes[at + 1] === 0x50 && bytes[at + 2] === 0x44 && bytes[at + 3] === 0x46 && bytes[at + 4] === 0x2d) return true
  }
  return false
}

/** What a file is by its first bytes: 'pdf', 'png', 'jpeg', or null for anything else (the name and type aren't trusted). */
export function sniffKind(bytes) {
  if (!bytes || bytes.length < 4) return null
  if (bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => bytes[i] === b)) return 'png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg'
  if (isPdf(bytes)) return 'pdf'
  return null
}

/** The MIME type of a kind. */
export function mimeType(kind) {
  return { pdf: 'application/pdf', png: 'image/png', jpeg: 'image/jpeg' }[kind] ?? 'application/octet-stream'
}

// ---- names ----

/** A name split at its last dot: "report.pdf" → report + .pdf. A leading dot (".hidden") is part of the stem. */
export function splitName(name) {
  const text = String(name ?? '')
  const dot = text.lastIndexOf('.')
  return dot > 0 ? { stem: text.slice(0, dot), ext: text.slice(dot) } : { stem: text, ext: '' }
}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** A name every system can save: no path separators or characters Windows refuses, not a device name, not too long. */
export function safeStem(stem, fallback = 'document') {
  let out = String(stem ?? '')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
  if (out.length > 120) out = out.slice(0, 120).trim()
  if (!out || /^[_.]+$/.test(out)) out = fallback
  if (RESERVED.test(out)) out = `_${out}`
  return out
}

/** A file's name without its extension, safe to build other names from. */
export function stemOf(name, fallback = 'document') {
  return safeStem(splitName(name).stem, fallback)
}

/** A whole file name: a safe stem and an extension. */
export function fileName(stem, ext) {
  return `${safeStem(stem)}.${ext}`
}

/** Fills {names} in a text. */
export function fill(template, vars = {}) {
  return String(template).replace(/\{(\w+)\}/g, (whole, key) => (key in vars ? String(vars[key]) : whole))
}

/** The words outputs are named with, in English (the service's); the page passes its own. */
export const NAME_WORDS = Object.freeze({
  edited: '{name} (edited)',
  merged: '{name} (merged)',
  page: '{name} (page {pages})',
  pages: '{name} (pages {pages})',
  many: '{name} ({n} pages)',
  split: '{name} (split)',
  pictures: '{name} (pictures)',
  rotated: '{name} (rotated)',
})

/** The name of the whole arranged document: "report (edited).pdf", or "report (merged).pdf" from several files. */
export function documentName(stems, words = NAME_WORDS) {
  const first = stems[0] ?? 'document'
  return fileName(fill(stems.length > 1 ? words.merged : words.edited, { name: first }), 'pdf')
}

/** The name of a PDF of some pages: "report (pages 2-5, 8).pdf", or "report (12 pages).pdf" when the list is long. */
export function pagesName(stem, numbers, words = NAME_WORDS) {
  const label = formatRanges(numbers, '-')
  const template = numbers.length === 1 ? words.page : label.length <= 24 ? words.pages : words.many
  return fileName(fill(template, { name: stem, pages: label, n: numbers.length }), 'pdf')
}

const pad = (n, total) => String(n).padStart(Math.max(2, String(total).length), '0')

/** A part of a split, named so the parts sort in order: "report-01.pdf", "report-04-08.pdf". */
export function partName(stem, part, total) {
  return fileName(`${stem}-${pad(part.from, total)}${part.to !== part.from ? `-${pad(part.to, total)}` : ''}`, 'pdf')
}

/** A page saved as a picture: "report-07.png". */
export function pictureName(stem, position, total, type) {
  return fileName(`${stem}-${pad(position, total)}`, type === 'jpeg' ? 'jpg' : 'png')
}

/**
 * Names that don't clash inside one ZIP: the second "a.pdf" becomes
 * "a (2).pdf". Compared without case, since Windows and macOS would unpack
 * "A.pdf" over "a.pdf".
 */
export function uniqueNames(names) {
  const taken = new Set()
  return names.map((name) => {
    const { stem, ext } = splitName(name)
    let candidate = name
    for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${stem} (${n})${ext}`
    taken.add(candidate.toLowerCase())
    return candidate
  })
}

// ---- numbers as people read them ----

const UNITS = ['KB', 'MB', 'GB']

/** A file size: "512 bytes", "980 KB", "4.2 MB" (with the locale's decimal mark: "4,2 MB" in Dutch). */
export function formatBytes(bytes, locale = 'en') {
  if (!Number.isFinite(bytes) || bytes < 0) return '–'
  const number = (value, digits) => new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value)
  if (bytes < 1024) return `${number(bytes, 0)} ${bytes === 1 ? 'byte' : 'bytes'}`
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024
    unit++
  }
  const digits = (v) => (v < 10 || (unit > 0 && v < 100) ? 1 : 0)
  if (Number(value.toFixed(digits(value))) >= 1024 && unit < UNITS.length - 1) {
    value /= 1024
    unit++
  }
  return `${number(value, digits(value))} ${UNITS[unit]}`
}

/** A quarter turn: 0, 90, 180 or 270 (clockwise), from any number of degrees. */
export function normaliseRotation(degrees) {
  const quarter = Math.round((Number(degrees) || 0) / 90)
  return (((quarter % 4) + 4) % 4) * 90
}

// ---- page ranges ----

/**
 * Pages as people write them: "1-3, 5, 8-" (8 to the last page), "-3" (up to
 * 3), "7-5" (7, 6 and 5, backwards). Commas, semicolons or spaces go between
 * the parts, and any dash works. Pages count from 1 and must be in the
 * document. Returns { ok: true, ranges: [{ from, to }] }, or { ok: false,
 * reason, part } with the part it couldn't use: reason 'empty', 'invalid'
 * (not a page or a range), 'zero' or 'outside' (past the last page).
 */
export function parseRanges(text, count) {
  const source = String(text ?? '')
    .replace(/[‐-―−]/g, '-')
    .replace(/\s*-\s*/g, '-')
    .trim()
  if (!source) return { ok: false, reason: 'empty', part: '' }
  const ranges = []
  for (const part of source.split(/[\s,;]+/).filter(Boolean)) {
    const single = /^\d+$/.test(part)
    const span = /^(\d*)-(\d*)$/.exec(part)
    if (!single && (!span || (span[1] === '' && span[2] === ''))) return { ok: false, reason: 'invalid', part }
    const from = single ? Number(part) : span[1] === '' ? 1 : Number(span[1])
    const to = single ? from : span[2] === '' ? count : Number(span[2])
    if (from < 1 || to < 1) return { ok: false, reason: 'zero', part }
    if (from > count || to > count) return { ok: false, reason: 'outside', part }
    ranges.push({ from, to })
  }
  return { ok: true, ranges }
}

/** Every page of some ranges, in order (a backwards range counts down), counting from 1. */
export function pagesOf(ranges) {
  const out = []
  for (const { from, to } of ranges) {
    const step = from <= to ? 1 : -1
    for (let n = from; n !== to + step; n += step) out.push(n)
  }
  return out
}

/** Page numbers written short: [1, 2, 3, 5, 8, 9] → "1–3, 5, 8–9". */
export function formatRanges(numbers, dash = '–') {
  const parts = []
  for (let i = 0; i < numbers.length; ) {
    let j = i
    while (j + 1 < numbers.length && numbers[j + 1] === numbers[j] + 1) j++
    parts.push(j > i ? `${numbers[i]}${dash}${numbers[j]}` : String(numbers[i]))
    i = j + 1
  }
  return parts.join(', ')
}

/**
 * What Split makes from a document of `count` pages: one part per page with
 * no ranges, else one part per range ("1-3, 4-8"). `missing` lists the pages
 * in no part, so the page can say so. Returns { ok: true, parts: [{ from, to,
 * pages }], missing }, or parseRanges' { ok: false, … }.
 */
export function splitPlan(count, text = '') {
  if (!String(text ?? '').trim()) {
    return { ok: true, parts: Array.from({ length: count }, (_, i) => ({ from: i + 1, to: i + 1, pages: [i + 1] })), missing: [] }
  }
  const parsed = parseRanges(text, count)
  if (!parsed.ok) return parsed
  const parts = parsed.ranges.map((r) => ({ from: r.from, to: r.to, pages: pagesOf([r]) }))
  const covered = new Set(parts.flatMap((p) => p.pages))
  const missing = []
  for (let n = 1; n <= count; n++) if (!covered.has(n)) missing.push(n)
  return { ok: true, parts, missing }
}

// ---- choosing pages ----

/** The ids from a to b in the order, both included, whichever comes first. */
export function rangeBetween(order, a, b) {
  const i = order.indexOf(a)
  const j = order.indexOf(b)
  if (i < 0 || j < 0) return j >= 0 ? [b] : []
  return order.slice(Math.min(i, j), Math.max(i, j) + 1)
}

/**
 * The selection after a click on a page (or Space, or Shift with an arrow
 * key). A plain click picks just that page; `toggle` (Ctrl or ⌘) adds or
 * takes it away; `range` (Shift) picks everything from the anchor to it,
 * added to what is picked when `toggle` is held too. The anchor is where the
 * next Shift range starts. Returns { selected: Set, anchor }.
 */
export function selectWith(order, state, id, { toggle = false, range = false } = {}) {
  const selected = new Set(state?.selected ?? [])
  const anchor = state?.anchor ?? null
  if (range) {
    const from = anchor !== null && order.includes(anchor) ? anchor : id
    const span = rangeBetween(order, from, id)
    return { selected: toggle ? new Set([...selected, ...span]) : new Set(span), anchor: from }
  }
  if (toggle) {
    if (selected.has(id)) selected.delete(id)
    else selected.add(id)
    return { selected, anchor: id }
  }
  return { selected: new Set([id]), anchor: id }
}

/** The selection with only the pages still in the order. */
export function pruneSelection(order, selected) {
  const present = new Set(order)
  return new Set([...selected].filter((id) => present.has(id)))
}

/** The selected ids, in the order the pages are in. */
export function inOrder(order, selected) {
  return order.filter((id) => selected.has(id))
}

// ---- moving pages ----

/**
 * The order after moving the selected pages one place earlier (delta -1) or
 * later (+1). Each moves past the page next to it; one held back by the start,
 * the end or another selected page that can't move stays where it is, so a
 * block keeps together.
 */
export function moveBy(order, selected, delta) {
  const out = [...order]
  const picked = selected instanceof Set ? selected : new Set(selected)
  const swap = (i, j) => ([out[i], out[j]] = [out[j], out[i]])
  if (delta < 0) {
    for (let i = 1; i < out.length; i++) if (picked.has(out[i]) && !picked.has(out[i - 1])) swap(i - 1, i)
  } else {
    for (let i = out.length - 2; i >= 0; i--) if (picked.has(out[i]) && !picked.has(out[i + 1])) swap(i, i + 1)
  }
  return out
}

/**
 * The order after moving some pages to one place, as a drop does: they go,
 * together and in the order they were in, before the page that was at `index`
 * (or at the end when index is the number of pages).
 */
export function moveTo(order, ids, index) {
  const moving = new Set(ids)
  const block = order.filter((id) => moving.has(id))
  const rest = order.filter((id) => !moving.has(id))
  const at = order.slice(0, Math.max(0, Math.min(index, order.length))).filter((id) => !moving.has(id)).length
  return [...rest.slice(0, at), ...block, ...rest.slice(at)]
}

/** Whether two orders are the same. */
export function sameOrder(a, b) {
  return a.length === b.length && a.every((id, i) => id === b[i])
}

/**
 * Where an arrow key (or Home, End) moves the focus in a grid of `count`
 * pages, `columns` wide: left and right go one page, up and down one row.
 * Down from the row above a short last row lands on the last page.
 */
export function gridStep(index, key, columns, count) {
  if (count <= 0) return -1
  const cols = Math.max(1, Math.floor(columns) || 1)
  const last = count - 1
  const at = Math.max(0, Math.min(index, last))
  switch (key) {
    case 'ArrowLeft':
      return Math.max(0, at - 1)
    case 'ArrowRight':
      return Math.min(last, at + 1)
    case 'ArrowUp':
      return at - cols >= 0 ? at - cols : at
    case 'ArrowDown':
      if (at + cols <= last) return at + cols
      return Math.floor(at / cols) < Math.floor(last / cols) ? last : at
    case 'Home':
      return 0
    case 'End':
      return last
    default:
      return at
  }
}

/**
 * Where a page dropped at (x, y) goes, from the tiles' boxes in order
 * ({ left, top, width, height }): before the first tile in the pointer's row
 * whose middle is right of it, or after that row. Rows are found from the
 * boxes, so it works at any width.
 */
export function insertionIndex(rects, x, y) {
  const n = rects.length
  if (n === 0) return 0
  let start = 0
  while (start < n) {
    let end = start
    while (end + 1 < n && Math.abs(rects[end + 1].top - rects[start].top) < rects[start].height / 2) end++
    const bottom = Math.max(...rects.slice(start, end + 1).map((r) => r.top + r.height))
    if (y < bottom || end === n - 1) {
      for (let i = start; i <= end; i++) if (x < rects[i].left + rects[i].width / 2) return i
      return end + 1
    }
    start = end + 1
  }
  return n
}

// ---- undo ----

/** A history of states for Undo and Redo, at most `limit` deep. */
export function createHistory(limit = 50) {
  const past = []
  const future = []
  return {
    /** Keeps the state before a change. */
    push(state) {
      past.push(state)
      if (past.length > limit) past.shift()
      future.length = 0
    },
    /** The state to go back to, keeping the current one for Redo; null when there's none. */
    undo(current) {
      if (past.length === 0) return null
      future.push(current)
      return past.pop()
    },
    redo(current) {
      if (future.length === 0) return null
      past.push(current)
      return future.pop()
    },
    canUndo: () => past.length > 0,
    canRedo: () => future.length > 0,
    /** Every state kept, so what they show isn't let go of. */
    states: () => [...past, ...future],
    clear() {
      past.length = 0
      future.length = 0
    },
  }
}

// ---- sizes ----

/** A width and height scaled to fit a box, keeping the shape (smaller or larger). */
export function fitBox(width, height, boxWidth, boxHeight) {
  if (!(width > 0 && height > 0)) return { width: boxWidth, height: boxHeight }
  const scale = Math.min(boxWidth / width, boxHeight / height)
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

/**
 * The page a picture becomes, in points: its size at 96 pixels to the inch,
 * made smaller to fit A4 the way the picture lies (a wide picture on A4 on its
 * side), never larger.
 */
export function imagePageSize(width, height, box = A4) {
  const w = Math.max(1, width) * 0.75
  const h = Math.max(1, height) * 0.75
  const wide = w > h
  const scale = Math.min(1, (wide ? box.height : box.width) / w, (wide ? box.width : box.height) / h)
  const round = (n) => Math.max(1, Math.round(n * scale * 100) / 100)
  return { width: round(w), height: round(h) }
}

/** The scale to draw a page at for a picture of `dpi`, made smaller to stay within maxPixels. */
export function exportScale(width, height, dpi, maxPixels = EXPORT_MAX_PIXELS) {
  const scale = dpi / 72
  const pixels = width * scale * height * scale
  return pixels > maxPixels ? scale * Math.sqrt(maxPixels / pixels) : scale
}

/** The size of a ZIP that stores these files as they are: each file, its two headers with its name, and the end record. */
export function zipSize(entries) {
  const encoder = new TextEncoder()
  return entries.reduce((total, e) => total + e.size + 30 + 46 + 2 * encoder.encode(e.name).length, 22)
}

// ---- page numbers ----

/**
 * Where a page number goes so it reads the right way up, centred at the
 * bottom of the page as it is shown, however the page is turned. `box` is the
 * page's crop box in points, `rotation` its turn (clockwise), `textWidth(size)`
 * the number's width at a font size. Returns { x, y, rotate, size } for
 * pdf-lib's drawText: where the text starts, and its angle the way PDF counts
 * it (anticlockwise).
 */
export function pageNumberPlacement(box, rotation, textWidth) {
  const turn = normaliseRotation(rotation)
  const short = Math.min(box.width, box.height)
  const size = Math.min(14, Math.max(7, Math.round(short / 66)))
  const margin = Math.max(10, Math.round(short * 0.035))
  const width = textWidth(size)
  const { x, y, width: w, height: h } = box
  if (turn === 90) return { x: x + w - margin, y: y + h / 2 - width / 2, rotate: 90, size }
  if (turn === 180) return { x: x + w / 2 + width / 2, y: y + h - margin, rotate: 180, size }
  if (turn === 270) return { x: x + margin, y: y + h / 2 + width / 2, rotate: 270, size }
  return { x: x + w / 2 - width / 2, y: y + margin, rotate: 0, size }
}

// ---- pictures: sizes, which way up, and what they say about themselves ----

/** A PNG's or JPEG's stored size from its header, or null. */
export function imageSize(bytes) {
  const kind = sniffKind(bytes)
  if (kind === 'png') return bytes.length >= 24 && ascii(bytes, 12, 4) === 'IHDR' ? sized(u32be(bytes, 16), u32be(bytes, 20)) : null
  if (kind === 'jpeg') return jpegSize(bytes)
  return null
}

const sized = (width, height) => (width > 0 && height > 0 ? { width, height } : null)

/** The JPEG markers that start a frame (SOF0–SOF15, not DHT, JPG or DAC). */
const isFrame = (marker) => marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc

/**
 * Walks a JPEG's segments up to its first scan, calling visit(marker, start,
 * end) for each one with a length (start is the marker's 0xFF, end just past
 * the segment). Returns where the scan starts, or -1 when the file isn't laid
 * out as a JPEG should be. visit can return true to stop early.
 */
function walkJpeg(b, visit) {
  if (!(b && b.length > 4 && b[0] === 0xff && b[1] === 0xd8)) return -1
  let at = 2
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) return -1
    const marker = b[at + 1]
    if (marker === 0xff) {
      at++ // fill byte
      continue
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2 // markers without a length
      continue
    }
    if (marker === 0xda) return at
    if (marker === 0xd9) return -1
    const length = u16be(b, at + 2)
    if (length < 2 || at + 2 + length > b.length) return -1
    if (visit(marker, at, at + 2 + length)) return at
    at += 2 + length
  }
  return -1
}

function jpegSize(b) {
  let found = null
  walkJpeg(b, (marker, at) => {
    if (!isFrame(marker) || at + 9 > b.length) return false
    found = sized(u16be(b, at + 7), u16be(b, at + 5))
    return true
  })
  return found
}

/** The orientation (1–8) a JPEG's Exif asks it to be shown at; 1 when it says nothing. */
export function jpegOrientation(bytes) {
  let found = 1
  walkJpeg(bytes, (marker, at, end) => {
    if (marker !== 0xe1 || end - at < 18 || ascii(bytes, at + 4, 6) !== 'Exif\0\0') return false
    const o = exifOrientation(bytes, at + 10, end)
    if (o) found = o
    return o !== null
  })
  return found
}

/** The orientation tag in a TIFF block (Exif's IFD0), or null. */
function exifOrientation(b, tiff, end) {
  if (tiff + 8 > end) return null
  const little = b[tiff] === 0x49 && b[tiff + 1] === 0x49
  const big = b[tiff] === 0x4d && b[tiff + 1] === 0x4d
  if (!little && !big) return null
  const u16 = (at) => (little ? b[at] | (b[at + 1] << 8) : (b[at] << 8) | b[at + 1])
  const u32 = (at) => (little ? (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16)) + ((b[at + 3] << 24) >>> 0) : u32be(b, at))
  if (u16(tiff + 2) !== 42) return null
  const ifd = tiff + u32(tiff + 4)
  if (ifd + 2 > end) return null
  const entries = u16(ifd)
  for (let i = 0; i < entries; i++) {
    const entry = ifd + 2 + i * 12
    if (entry + 12 > end) return null
    if (u16(entry) === 0x0112) {
      const value = u16(entry + 8)
      return value >= 1 && value <= 8 ? value : null
    }
  }
  return null
}

/**
 * How to show a picture stored with an Exif orientation, as a PDF page can:
 * the page's turn (clockwise) and a mirror of the picture before it is
 * turned. 5 and 7 (turned and mirrored) mirror top to bottom, since turning a
 * picture mirrored that way is the same as mirroring the turned picture
 * side to side.
 */
export function orientationPlan(orientation) {
  const plans = {
    2: { rotate: 0, flipH: true, flipV: false },
    3: { rotate: 180, flipH: false, flipV: false },
    4: { rotate: 0, flipH: false, flipV: true },
    5: { rotate: 90, flipH: false, flipV: true },
    6: { rotate: 90, flipH: false, flipV: false },
    7: { rotate: 270, flipH: false, flipV: true },
    8: { rotate: 270, flipH: false, flipV: false },
  }
  return plans[orientation] ?? { rotate: 0, flipH: false, flipV: false }
}

/** A stored size the way the picture is shown: on its side for orientations 5 to 8. */
export function orientedSize(size, orientation) {
  return orientation >= 5 && orientation <= 8 ? { width: size.height, height: size.width } : { width: size.width, height: size.height }
}

/** Where a JPEG's image data ends: just past the end marker that follows its scans (pictures tucked in after it are left out). */
function scanEnd(b, sos) {
  let at = sos
  while (at + 4 <= b.length) {
    let i = at + 2 + u16be(b, at + 2)
    // The coded data, up to the next marker that isn't an escaped 0xFF or a restart.
    while (i + 1 < b.length && !(b[i] === 0xff && b[i + 1] !== 0x00 && !(b[i + 1] >= 0xd0 && b[i + 1] <= 0xd7))) i++
    while (i + 2 < b.length && b[i + 1] === 0xff) i++ // fill bytes
    if (i + 1 >= b.length) return b.length
    if (b[i + 1] === 0xd9) return i + 2
    at = i // a table, or the next scan of a progressive JPEG
  }
  return b.length
}

/**
 * A JPEG without what it says about itself: Exif (where and when it was taken,
 * the camera, a thumbnail), XMP, IPTC, comments and other programs' notes, and
 * anything after the picture. The colour profile and Adobe's colour note stay,
 * so it looks the same. A file it can't follow comes back unchanged.
 */
export function stripJpegMetadata(bytes) {
  const keep = [bytes.subarray(0, 2)]
  const sos = walkJpeg(bytes, (marker, start, end) => {
    const icc = marker === 0xe2 && end - start > 16 && ascii(bytes, start + 4, 12) === 'ICC_PROFILE\0'
    const drop = marker === 0xfe || marker === 0xe1 || marker === 0xed || (marker >= 0xe2 && marker <= 0xef && marker !== 0xee && !icc)
    if (!drop) keep.push(bytes.subarray(start, end))
    return false
  })
  if (sos < 0) return bytes
  keep.push(bytes.subarray(sos, scanEnd(bytes, sos)))
  const out = new Uint8Array(keep.reduce((n, part) => n + part.length, 0))
  let at = 0
  for (const part of keep) {
    out.set(part, at)
    at += part.length
  }
  return out
}
