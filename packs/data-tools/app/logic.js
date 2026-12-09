/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Data tools' logic: reading CSV, TSV, JSON and JSON Lines, working out what
// each column holds, sorting, filtering and writing the data back out. There
// is no DOM here, so the page, its worker, the companion's service
// (svc/data-tools.js) and the tests all use the same code.
//
// Cells are kept as the text the file had. Types (number, date, true/false,
// text) are worked out per column and used for sorting, the column stats and
// typed JSON output; the text itself never changes.

// ---- limits ----

/** The largest file Data tools opens: 50 MB, the same limit Atelier's file bridge has. */
export const MAX_BYTES = 50 * 1024 * 1024
/** A JSON list whose records flatten to more columns than this shows as a tree instead. */
export const MAX_COLUMNS = 2000
/** Unique values are counted up to this many per column, then shown as "10,000+". */
export const UNIQUE_CAP = 10_000
/** Chromium can't scroll an element much taller than about 33 million pixels; the grid stays well under. */
export const MAX_SCROLL_HEIGHT = 15_000_000
/** The separators a CSV file may use, in the order a tie is decided. */
export const DELIMITERS = [',', ';', '\t', '|']
/** Collator options for text: "item 2" before "item 10", and case and accents don't split equal words. */
export const COLLATOR_OPTIONS = { numeric: true, sensitivity: 'base' }

const QUOTE = 34
const LF = 10
const CR = 13

// ---- text ----

/** Text without a leading byte order mark. */
export function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/**
 * Bytes to text. A byte order mark picks UTF-8 or UTF-16; without one the
 * bytes are read as UTF-8, and as Windows-1252 (what older Excel versions
 * save) when they aren't valid UTF-8.
 */
export function decodeBytes(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'utf-8' }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'utf-16le' }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'utf-16be' }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' }
  } catch {
    return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'windows-1252' }
  }
}

/** The 1-based line and column of a character offset; CRLF, LF and a lone CR each end a line. */
export function lineColumnAt(text, offset) {
  let line = 1
  let start = 0
  const end = Math.min(offset, text.length)
  for (let i = 0; i < end; i++) {
    const c = text.charCodeAt(i)
    if (c === LF || (c === CR && text.charCodeAt(i + 1) !== LF)) {
      line++
      start = i + 1
    }
  }
  return { line, column: end - start + 1 }
}

/**
 * The part of the line around an offset, to show where a problem is: { text,
 * caret } with caret the index of the offset's character in text. Tabs
 * become spaces so a caret drawn under it lines up.
 */
export function excerptAt(text, offset, width = 72) {
  const at = Math.max(0, Math.min(offset, text.length))
  let start = at
  while (start > 0 && text.charCodeAt(start - 1) !== LF && text.charCodeAt(start - 1) !== CR) start--
  let end = at
  while (end < text.length && text.charCodeAt(end) !== LF && text.charCodeAt(end) !== CR) end++
  const from = Math.max(start, Math.min(at - Math.floor(width / 2), end - width))
  const to = Math.min(end, from + width)
  return { text: text.slice(from, to).replace(/\t/g, ' '), caret: at - from, cutStart: from > start, cutEnd: to < end }
}

/** A blank cell: nothing, or only spaces. */
export function isBlank(value) {
  if (value === null || value === undefined) return true
  if (typeof value !== 'string') return false
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i)
    if (c !== 32 && c !== 9 && c !== LF && c !== CR && c !== 0xa0) return false
  }
  return true
}

// ---- which format ----

/** A file name's extension in lower case, without the dot ('' when it has none). */
export function extensionOf(name) {
  const m = /\.([A-Za-z0-9]{1,12})$/.exec(String(name ?? ''))
  return m ? m[1].toLowerCase() : ''
}

/** The first character that isn't white space, or ''. */
function firstVisible(text) {
  const m = /\S/.exec(text.length > 4096 ? text.slice(0, 4096) : text)
  return m ? m[0] : ''
}

/** Whether text reads as JSON Lines: a first line that is JSON on its own, and another line after it. */
export function looksLikeJsonLines(text) {
  let start = 0
  // The first line with something on it.
  for (;;) {
    let end = text.indexOf('\n', start)
    if (end === -1) end = text.length
    const line = text.slice(start, end).trim()
    if (line !== '') {
      if (line.length > 4 * 1024 * 1024 || !/^[[{]/.test(line)) return false
      try {
        JSON.parse(line)
      } catch {
        return false
      }
      return /\S/.test(text.slice(end, end + 4096))
    }
    if (end >= text.length) return false
    start = end + 1
  }
}

/**
 * The format to read text as: 'csv', 'tsv', 'json' or 'jsonl'. The file's
 * extension and type lead; pasted text (no name) is told by what it starts
 * with. A .json file that holds JSON Lines reads as JSON Lines.
 */
export function detectFormat(text, { name = '', type = '' } = {}) {
  const ext = extensionOf(name)
  const mime = String(type ?? '').toLowerCase()
  if (ext === 'jsonl' || ext === 'ndjson' || /(ndjson|jsonl|json-seq|jsonlines)/.test(mime)) return 'jsonl'
  if (ext === 'tsv' || ext === 'tab' || mime === 'text/tab-separated-values') return 'tsv'
  if (ext === 'json' || /json/.test(mime)) return looksLikeJsonLines(text) ? 'jsonl' : 'json'
  if (ext === 'csv' || mime === 'text/csv') return 'csv'
  const head = firstVisible(text)
  if (head === '{' || head === '[') return looksLikeJsonLines(text) ? 'jsonl' : 'json'
  return sniffDelimiter(text) === '\t' ? 'tsv' : 'csv'
}

// ---- CSV ----

/** Up to `max` lines from the start of the text, split outside quotes; blank lines left out. */
function sampleLines(text, max) {
  const lines = []
  const end = Math.min(text.length, 256 * 1024)
  let start = 0
  let quoted = false
  for (let i = 0; i < end && lines.length < max; i++) {
    const c = text.charCodeAt(i)
    if (c === QUOTE) quoted = !quoted
    else if (!quoted && (c === LF || c === CR)) {
      if (i > start) lines.push(text.slice(start, i))
      if (c === CR && text.charCodeAt(i + 1) === LF) i++
      start = i + 1
    }
  }
  // A last line cut off by the sample's end would count wrong, so only a whole one counts.
  if (lines.length < max && start < end && end === text.length) lines.push(text.slice(start, end))
  return lines
}

function countOutsideQuotes(line, delimiter) {
  const d = delimiter.charCodeAt(0)
  let quoted = false
  let n = 0
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i)
    if (c === QUOTE) quoted = !quoted
    else if (c === d && !quoted) n++
  }
  return n
}

/**
 * The separator a CSV file uses: comma, semicolon, tab or pipe. Each one is
 * counted on the first lines (outside quotes); the one that splits the most
 * lines into the same number of fields wins, then the one giving more fields.
 * A file with none of them is one column, read with commas.
 */
export function sniffDelimiter(text, maxLines = 30) {
  const lines = sampleLines(stripBom(text), maxLines)
  let best = ','
  let bestScore = 0
  for (const d of DELIMITERS) {
    const freq = new Map()
    for (const line of lines) {
      const n = countOutsideQuotes(line, d)
      freq.set(n, (freq.get(n) ?? 0) + 1)
    }
    let mode = 0
    let modeFreq = 0
    for (const [n, f] of freq) if (n > 0 && (f > modeFreq || (f === modeFreq && n > mode))) [mode, modeFreq] = [n, f]
    if (mode === 0) continue
    const score = (modeFreq / lines.length) * 1000 + Math.min(mode, 100)
    if (score > bestScore) [best, bestScore] = [d, score]
  }
  return best
}

/**
 * Parses CSV (RFC 4180): fields in double quotes may hold the separator, line
 * breaks and doubled quotes (""), and lines end in CRLF, LF or CR. It is
 * lenient where files often aren't: a quote inside an unquoted field is kept
 * as it is, text right after a closing quote joins the field, and blank lines
 * are skipped. A quote that never closes is an error with its line and column.
 *
 * Returns { rows, delimiter, error }. `onProgress(fraction)` is called about
 * once a megabyte.
 */
export function parseCsv(text, options = {}) {
  const body = stripBom(text)
  const delimiter = options.delimiter ?? sniffDelimiter(body)
  const d = delimiter.charCodeAt(0)
  const n = body.length
  const every = options.progressEvery ?? 1 << 20
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null
  let nextReport = every
  const rows = []
  let row = []
  let error = null
  let i = 0
  // Scans an unquoted stretch from `from` to the next separator or line end.
  const scan = (from) => {
    let j = from
    while (j < n) {
      const c = body.charCodeAt(j)
      if (c === d || c === LF || c === CR) break
      j++
    }
    return j
  }
  while (i < n) {
    // At the start of a field.
    if (body.charCodeAt(i) === QUOTE) {
      const open = i
      let value = ''
      let from = ++i
      for (;;) {
        const q = body.indexOf('"', i)
        if (q === -1) {
          error = { reason: 'quote', offset: open, ...lineColumnAt(body, open) }
          value += body.slice(from)
          i = n
          break
        }
        if (body.charCodeAt(q + 1) === QUOTE) {
          // A doubled quote is one quote in the value.
          value += body.slice(from, q + 1)
          i = from = q + 2
          continue
        }
        value += body.slice(from, q)
        i = q + 1
        break
      }
      if (!error) {
        const j = scan(i)
        if (j > i) value += body.slice(i, j)
        i = j
      }
      row.push(value)
    } else {
      const j = scan(i)
      row.push(body.slice(i, j))
      i = j
    }
    if (error) break
    // At a separator, a line end or the end.
    if (i >= n) break
    const c = body.charCodeAt(i)
    if (c === d) {
      i++
      if (i >= n) row.push('')
      continue
    }
    if (!(row.length === 1 && row[0] === '')) rows.push(row)
    row = []
    i += c === CR && body.charCodeAt(i + 1) === LF ? 2 : 1
    if (onProgress && i >= nextReport) {
      onProgress(i / n)
      nextReport = i + every
    }
  }
  if (row.length > 0 && !(row.length === 1 && row[0] === '')) rows.push(row)
  return { rows, delimiter, error }
}

/** Cells that a spreadsheet would run as a formula start with one of these (OWASP's list). */
const FORMULA_START = /^[=+\-@\t\r]/
const PLAIN_NUMBER = /^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE][+-]?\d+)?$/
const ONLY_SIGNS = /^[+-]+$/

/**
 * Guards a cell against CSV injection: a cell that starts with = + - @ (or a
 * tab or CR) can run as a formula when the file is opened in a spreadsheet,
 * so it gets a ' in front, which the spreadsheet shows as text. Plain numbers
 * such as -12.5 or +31, and a lone - (a common "no value"), are left alone,
 * since they can't run anything.
 */
export function guardFormula(value) {
  const v = String(value ?? '')
  if (!FORMULA_START.test(v) || PLAIN_NUMBER.test(v) || ONLY_SIGNS.test(v)) return v
  return `'${v}`
}

/** One CSV cell, in quotes only when it holds the separator, a quote or a line break. */
export function csvCell(value, delimiter = ',', guard = false) {
  let v = value === null || value === undefined ? '' : String(value)
  if (guard) v = guardFormula(v)
  return v.includes(delimiter) || v.includes('"') || v.includes('\n') || v.includes('\r') ? `"${v.replace(/"/g, '""')}"` : v
}

/**
 * Writes a table as CSV a piece at a time, so a big table never blocks the
 * page for long: yields text for every `chunk` rows. `names` is the header
 * (left out when `header` is false), `order` the row indices to write (all
 * rows when null), `guard` the CSV injection guard (see guardFormula), `bom`
 * a byte order mark for Excel. Lines end in CRLF, as RFC 4180 says.
 */
export function* csvChunks(names, rows, options = {}) {
  const { order = null, delimiter = ',', guard = false, bom = false, header = true, eol = '\r\n', chunk = 5000 } = options
  const width = names.length
  let out = bom ? '﻿' : ''
  if (header && width > 0) out += names.map((name) => csvCell(name, delimiter, guard)).join(delimiter) + eol
  const count = order ? order.length : rows.length
  const parts = []
  for (let k = 0; k < count; k++) {
    const row = rows[order ? order[k] : k]
    const cells = new Array(width)
    for (let c = 0; c < width; c++) cells[c] = csvCell(row[c] ?? '', delimiter, guard)
    parts.push(cells.join(delimiter))
    if (parts.length === chunk) {
      yield out + parts.join(eol) + eol
      out = ''
      parts.length = 0
    }
  }
  yield out + (parts.length > 0 ? parts.join(eol) + eol : '')
}

/** Rows (the first one the header) as CSV text in one go. */
export function toCsv(rows, options = {}) {
  const [names = [], ...rest] = rows
  return [...csvChunks(names, rest, options)].join('')
}

// ---- what a column holds ----

const NUM_DOT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/
const NUM_DOT_GROUPED = /^[+-]?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/
const NUM_COMMA = /^[+-]?(?:\d+|[1-9]\d{0,2}(?:\.\d{3})+)(?:,\d+)?$/
const LEADING_ZERO = /^[+-]?0\d/
const LONG_DIGITS = /^[+-]?\d{16,}/

/**
 * A number from text, or NaN. 'dot' reads 1234.5 and 1,234.5; 'comma' reads
 * 1234,5 and 1.234,5 (as Dutch spreadsheets write it). Values with a leading
 * zero (007, a postcode) aren't numbers: they are codes, and stay text.
 */
export function parseNumber(text, format = 'dot') {
  const v = typeof text === 'string' ? text.trim() : String(text ?? '').trim()
  if (v === '' || LEADING_ZERO.test(v)) return NaN
  if (format === 'comma') return NUM_COMMA.test(v) ? Number(v.replace(/\./g, '').replace(',', '.')) : NaN
  if (NUM_DOT.test(v)) return Number(v)
  if (NUM_DOT_GROUPED.test(v)) return Number(v.replace(/,/g, ''))
  return NaN
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?)?$/i
const YMD_SLASH = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/
const DMY = /^(\d{1,2})[-.](\d{1,2})[-.](\d{4})$/

/**
 * A date as milliseconds since 1970 (UTC), or NaN. Reads ISO 8601 dates and
 * times (2024-05-31, 2024-05-31T14:30:00Z, with or without a zone),
 * 2024/05/31, and day-first 31-05-2024 and 31.05.2024. Slashed day-month
 * dates (05/06/2024) are left as text, since they mean different days in
 * different countries. A time without a zone counts as UTC, so sorting stays
 * consistent.
 */
export function parseDate(text) {
  const v = String(text ?? '').trim()
  if (v.length < 8 || v.length > 40) return NaN
  let y
  let mo
  let d
  let h = 0
  let mi = 0
  let s = 0
  let ms = 0
  let zone = null
  let m = ISO_DATE.exec(v)
  if (m) {
    ;[y, mo, d] = [+m[1], +m[2], +m[3]]
    if (m[4] !== undefined) {
      ;[h, mi, s] = [+m[4], +m[5], +(m[6] ?? 0)]
      ms = m[7] ? Math.round(Number(`0.${m[7]}`) * 1000) : 0
    }
    zone = m[8] ?? null
  } else if ((m = YMD_SLASH.exec(v))) [y, mo, d] = [+m[1], +m[2], +m[3]]
  else if ((m = DMY.exec(v))) [d, mo, y] = [+m[1], +m[2], +m[3]]
  else return NaN
  if (y < 1000 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 60) return NaN
  const t = Date.UTC(y, mo - 1, d, h, mi, Math.min(s, 59), ms)
  const check = new Date(t)
  // 31 April rolls over to 1 May in Date.UTC; it isn't a date.
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return NaN
  if (!zone || zone.toUpperCase() === 'Z') return t
  const z = /^([+-])(\d{2}):?(\d{2})?$/.exec(zone)
  const minutes = (z[1] === '-' ? -1 : 1) * (Number(z[2]) * 60 + Number(z[3] ?? 0))
  return t - minutes * 60_000
}

const TRUE_WORDS = new Set(['true', 'yes', 'waar', 'ja'])
const FALSE_WORDS = new Set(['false', 'no', 'onwaar', 'nee'])

/** true, false, or null when the text isn't a yes or no (true/false, yes/no, and Dutch waar/onwaar, ja/nee). */
export function parseBoolean(text) {
  const v = String(text ?? '').trim().toLowerCase()
  return TRUE_WORDS.has(v) ? true : FALSE_WORDS.has(v) ? false : null
}

/**
 * What a column holds, from all of its values: { type, numberFormat }, type
 * one of 'number', 'date', 'boolean' and 'text'. Blank cells don't count; a
 * column of only blanks is text. Every other value must fit the type.
 * Numbers read with a decimal point first, then with a decimal comma (which
 * needs at least one comma). Digit strings of 16 or more digits are IDs, not
 * amounts: they stay text, so they keep every digit.
 */
export function inferColumnType(values) {
  let dot = true
  let comma = true
  let sawComma = false
  let date = true
  let bool = true
  let filled = 0
  for (let i = 0; i < values.length; i++) {
    const raw = values[i]
    if (isBlank(raw)) continue
    const v = String(raw).trim()
    filled++
    if (dot || comma) {
      if (LONG_DIGITS.test(v)) dot = comma = false
      else {
        if (dot && Number.isNaN(parseNumber(v, 'dot'))) dot = false
        if (comma) {
          if (Number.isNaN(parseNumber(v, 'comma'))) comma = false
          else if (v.includes(',')) sawComma = true
        }
      }
    }
    if (date && Number.isNaN(parseDate(v))) date = false
    if (bool && parseBoolean(v) === null) bool = false
    if (!dot && !comma && !date && !bool) break
  }
  if (filled === 0) return { type: 'text', numberFormat: null }
  if (dot) return { type: 'number', numberFormat: 'dot' }
  if (comma && sawComma) return { type: 'number', numberFormat: 'comma' }
  if (date) return { type: 'date', numberFormat: null }
  if (bool) return { type: 'boolean', numberFormat: null }
  return { type: 'text', numberFormat: null }
}

/**
 * A column's numbers: { count (filled cells), empty, unique, uniqueCapped },
 * plus { min, max, mean, sum } for numbers, { min, max } (the cells' own
 * text) for dates and { trues, falses } for true/false. Unique values are
 * counted up to `uniqueCap`. Sums use Neumaier's compensated summation, so a
 * long column of decimals adds up right.
 */
export function columnStats(values, type = 'text', options = {}) {
  const { numberFormat = 'dot', uniqueCap = UNIQUE_CAP } = options
  const seen = new Set()
  let capped = false
  let count = 0
  let empty = 0
  let numbers = 0
  let min = Infinity
  let max = -Infinity
  let sum = 0
  let carry = 0
  let minText = null
  let maxText = null
  let trues = 0
  let falses = 0
  for (let i = 0; i < values.length; i++) {
    const raw = values[i]
    if (isBlank(raw)) {
      empty++
      continue
    }
    const v = String(raw)
    count++
    if (!capped) {
      seen.add(v)
      if (seen.size > uniqueCap) {
        capped = true
        seen.clear()
      }
    }
    if (type === 'number') {
      const x = parseNumber(v, numberFormat)
      if (Number.isNaN(x)) continue
      numbers++
      if (x < min) min = x
      if (x > max) max = x
      const t = sum + x
      carry += Math.abs(sum) >= Math.abs(x) ? sum - t + x : x - t + sum
      sum = t
    } else if (type === 'date') {
      const x = parseDate(v)
      if (Number.isNaN(x)) continue
      if (x < min) [min, minText] = [x, v.trim()]
      if (x > max) [max, maxText] = [x, v.trim()]
    } else if (type === 'boolean') {
      const b = parseBoolean(v)
      if (b === true) trues++
      else if (b === false) falses++
    }
  }
  const stats = { count, empty, unique: capped ? uniqueCap : seen.size, uniqueCapped: capped }
  if (type === 'number' && numbers > 0) {
    const total = sum + carry
    Object.assign(stats, { min, max, sum: total, mean: total / numbers })
  }
  if (type === 'date' && minText !== null) Object.assign(stats, { min: minText, max: maxText })
  if (type === 'boolean') Object.assign(stats, { trues, falses })
  return stats
}

// ---- header and column names ----

/**
 * Whether the first row names the columns: every cell filled, no name twice,
 * and none of them a number or a date. Most exported files have one, so a row
 * of plain words over plain words counts as one.
 */
export function looksLikeHeader(rows) {
  const first = rows[0]
  if (!first || first.length === 0) return false
  const cells = first.map((c) => String(c ?? '').trim())
  if (cells.some((c) => c === '')) return false
  if (new Set(cells).size !== cells.length) return false
  return !cells.some((c) => !Number.isNaN(parseNumber(c, 'dot')) || !Number.isNaN(parseNumber(c, 'comma')) || !Number.isNaN(parseDate(c)))
}

/**
 * `width` column names from a header: a missing or blank name becomes
 * `unnamed` with {n} its position, and a name used twice gets _2, _3…, so
 * every name works as a JSON key.
 */
export function columnNames(names, width, unnamed = 'Column {n}') {
  const out = []
  const used = new Set()
  for (let c = 0; c < width; c++) {
    const base = String(names[c] ?? '').trim() || unnamed.replace('{n}', String(c + 1))
    let name = base
    for (let k = 2; used.has(name); k++) name = `${base}_${k}`
    used.add(name)
    out.push(name)
  }
  return out
}

/**
 * Columns with their type and stats for rows of cells. Rows may be ragged:
 * the widest row sets the number of columns, and a missing cell is blank.
 * Returns { columns: [{ name, type, numberFormat, stats }], rows, ragged };
 * with stats: false (only converting) each column's stats are null.
 */
export function buildTable(names, rows, options = {}) {
  const { unnamed = 'Column {n}', onProgress = null, stats = true } = options
  let width = names.length
  for (let r = 0; r < rows.length; r++) if (rows[r].length > width) width = rows[r].length
  let ragged = 0
  for (let r = 0; r < rows.length; r++) if (rows[r].length !== width) ragged++
  const labels = columnNames(names, width, unnamed)
  const columns = []
  const values = new Array(rows.length)
  for (let c = 0; c < width; c++) {
    for (let r = 0; r < rows.length; r++) values[r] = rows[r][c] ?? ''
    const { type, numberFormat } = inferColumnType(values)
    columns.push({ name: labels[c], type, numberFormat, stats: stats ? columnStats(values, type, { numberFormat: numberFormat ?? 'dot' }) : null })
    if (onProgress) onProgress((c + 1) / width)
  }
  return { columns, rows, ragged }
}

// ---- JSON ----

const JSON_SPACE = new Set([32, 9, LF, CR])

/**
 * Finds where JSON text first goes wrong, for an error the person can act on:
 * { reason, offset } or null when it's fine. Reasons: 'end' (stops too
 * soon), 'char' (something unexpected), 'key' (a property name without
 * double quotes), 'single-quote', 'colon', 'comma', 'trailing-comma',
 * 'string' (no closing quote; the offset is where it opens), 'escape',
 * 'control' (a raw line break or tab in text), 'number', 'after' (more after
 * the end). It runs only when JSON.parse has failed.
 */
export function locateJsonError(text) {
  const n = text.length
  const stack = []
  let i = 0
  const space = () => {
    while (i < n && JSON_SPACE.has(text.charCodeAt(i))) i++
  }
  const fail = (reason, at = i) => ({ reason: at >= n ? 'end' : reason, offset: Math.min(at, n) })
  const string = () => {
    const open = i++
    while (i < n) {
      const c = text.charCodeAt(i)
      if (c === QUOTE) {
        i++
        return null
      }
      if (c === 92) {
        const e = text[i + 1]
        if (e === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) return fail('escape')
          i += 6
          continue
        }
        if (e !== undefined && '"\\/bfnrt'.includes(e)) {
          i += 2
          continue
        }
        return fail('escape')
      }
      if (c < 32) return fail('control')
      i++
    }
    return { reason: 'string', offset: open }
  }
  const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y
  const number = () => {
    NUMBER.lastIndex = i
    const m = NUMBER.exec(text)
    if (!m || m[0] === '' || m[0] === '-') return fail('number')
    i += m[0].length
    if (i < n && /[0-9A-Za-z.]/.test(text[i])) return fail('number')
    return null
  }
  const literal = () => {
    for (const word of ['true', 'false', 'null']) {
      if (text.startsWith(word, i)) {
        i += word.length
        return null
      }
    }
    return fail(text[i] === "'" ? 'single-quote' : 'char')
  }
  // A property name and its colon.
  const member = () => {
    space()
    if (text[i] !== '"') return fail(text[i] === "'" ? 'single-quote' : 'key')
    const bad = string()
    if (bad) return bad
    space()
    if (text[i] !== ':') return fail('colon')
    i++
    return null
  }
  let afterComma = false
  for (;;) {
    // A value starts here.
    space()
    if (i >= n) return fail('end')
    const c = text[i]
    let bad = null
    if (c === '{') {
      i++
      space()
      if (text[i] === '}') i++
      else {
        stack.push('}')
        bad = member()
        if (bad) return bad
        afterComma = false
        continue
      }
    } else if (c === '[') {
      i++
      space()
      if (text[i] === ']') i++
      else {
        stack.push(']')
        afterComma = false
        continue
      }
    } else if ((c === ']' || c === '}') && afterComma) return fail('trailing-comma')
    else if (c === '"') bad = string()
    else if (c === '-' || (c >= '0' && c <= '9')) bad = number()
    else bad = literal()
    if (bad) return bad
    afterComma = false
    // The value is whole: close what it ends, or go on after a comma.
    for (;;) {
      space()
      if (stack.length === 0) return i < n ? fail('after') : null
      if (i >= n) return fail('end')
      const d = text[i]
      if (d === stack[stack.length - 1]) {
        stack.pop()
        i++
        continue
      }
      if (d === ',') {
        i++
        afterComma = true
        if (stack[stack.length - 1] === '}') {
          space()
          if (text[i] === '}') return fail('trailing-comma')
          bad = member()
          if (bad) return bad
          afterComma = false
        }
        break
      }
      return fail(d === ']' || d === '}' ? 'char' : 'comma')
    }
  }
}

/** JSON text to { value }, or { error: { reason, offset, line, column, detail } }. */
export function parseJson(text) {
  const body = stripBom(text)
  try {
    return { value: JSON.parse(body) }
  } catch (err) {
    const found = locateJsonError(body)
    const fromMessage = /position (\d+)/.exec(String(err && err.message))
    const offset = found ? found.offset : fromMessage ? Number(fromMessage[1]) : 0
    return { error: { reason: found ? found.reason : 'invalid', offset, ...lineColumnAt(body, offset), detail: String(err && err.message) } }
  }
}

/**
 * JSON Lines (one JSON value a line; blank lines skipped) to { values }, or
 * { values, error } at the first line that isn't JSON, with that line and
 * the column in it.
 */
export function parseJsonLines(text, options = {}) {
  const body = stripBom(text)
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null
  const values = []
  const n = body.length
  let nextReport = 1 << 20
  let line = 0
  let start = 0
  while (start <= n) {
    let end = body.indexOf('\n', start)
    if (end === -1) end = n
    line++
    const raw = body.charCodeAt(end - 1) === CR && end > start ? body.slice(start, end - 1) : body.slice(start, end)
    if (!isBlank(raw)) {
      try {
        values.push(JSON.parse(raw))
      } catch (err) {
        const found = locateJsonError(raw)
        const at = found ? found.offset : 0
        return { values, error: { reason: found ? found.reason : 'invalid', offset: start + at, line, column: at + 1, detail: String(err && err.message) } }
      }
    }
    start = end + 1
    if (onProgress && start >= nextReport) {
      onProgress(Math.min(1, start / n))
      nextReport = start + (1 << 20)
    }
  }
  return { values }
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** A JSON value as a cell: text as it is, numbers and true/false as text, null as blank, lists and objects as compact JSON. */
export function cellText(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

/**
 * An object's values as [name, cell] pairs, nested objects as dotted names
 * ({ a: { b: 1 } } gives a.b). Lists stay one cell of JSON, so a list of
 * tags doesn't become a column per tag; an empty object is the cell {}.
 * Pairs keep the object's order, which an object built from them wouldn't
 * (names that are numbers would jump to the front).
 */
export function flattenObject(value, prefix = '', out = [], depth = 0) {
  for (const key of Object.keys(value)) {
    const v = value[key]
    const name = prefix ? `${prefix}.${key}` : key
    if (isPlainObject(v) && depth < 32 && Object.keys(v).length > 0) flattenObject(v, name, out, depth + 1)
    else out.push([name, cellText(v)])
  }
  return out
}

/**
 * A JSON value as a table, or null when it isn't one: a list of objects (a
 * column for every name any of them has, nested names dotted), a list of
 * lists of plain values (the first one the header when it looks like one),
 * or a list of plain values (one column, "value"). Returns { names, rows,
 * header, shape } with shape 'objects', 'arrays' or 'values'.
 */
export function jsonToTable(value, options = {}) {
  const maxColumns = options.maxColumns ?? MAX_COLUMNS
  if (!Array.isArray(value) || value.length === 0) return null
  if (value.every(isPlainObject)) {
    const index = new Map()
    const names = []
    const rows = new Array(value.length)
    for (let r = 0; r < value.length; r++) {
      const row = []
      for (const [name, text] of flattenObject(value[r])) {
        let c = index.get(name)
        if (c === undefined) {
          c = names.length
          index.set(name, c)
          names.push(name)
          if (names.length > maxColumns) return null
        }
        row[c] = text
      }
      rows[r] = row
    }
    for (const row of rows) for (let c = 0; c < names.length; c++) if (row[c] === undefined) row[c] = ''
    return { names, rows, header: true, shape: 'objects' }
  }
  const plain = (v) => v === null || typeof v !== 'object'
  if (value.every((v) => Array.isArray(v) && v.length <= maxColumns && v.every(plain))) {
    const rows = value.map((r) => r.map(cellText))
    const header = looksLikeHeader(rows)
    return { names: header ? rows[0] : [], rows: header ? rows.slice(1) : rows, header, shape: 'arrays' }
  }
  if (value.every(plain)) return { names: ['value'], rows: value.map((v) => [cellText(v)]), header: true, shape: 'values' }
  return null
}

/** The value at a path of property names (or list positions), or undefined. */
export function valueAtPath(value, path) {
  let v = value
  for (const key of path ?? []) {
    if (v === null || typeof v !== 'object') return undefined
    v = v[key]
  }
  return v
}

/**
 * Lists of records inside a JSON object, such as the data in { "data": [ … ] }
 * that an API sends: [{ path, count }], biggest first, at most five, looking
 * up to three names deep.
 */
export function findTables(value, maxDepth = 3) {
  const found = []
  const walk = (v, path) => {
    if (!isPlainObject(v) || path.length >= maxDepth || found.length >= 20) return
    for (const key of Object.keys(v)) {
      const child = v[key]
      if (Array.isArray(child) && child.length > 0 && child.slice(0, 50).every(isPlainObject)) found.push({ path: [...path, key], count: child.length })
      else walk(child, [...path, key])
    }
  }
  walk(value, [])
  return found.sort((a, b) => b.count - a.count).slice(0, 5)
}

// ---- reading a whole file ----

/**
 * Reads text as data. Options: name and type (to pick the format), format
 * and delimiter (to override what was detected), header ('auto', true or
 * false), path (a list inside a JSON document to show as the table), unnamed
 * (the name for a column without one, with {n}) and onProgress(fraction).
 * For the service: maxRows keeps only the first rows (the costly part, the
 * columns' types and stats, then takes a known time), and stats: false
 * leaves the stats out.
 *
 * Returns one of:
 * - { kind: 'empty', format }
 * - { kind: 'error', format, error: { reason, line, column, offset, detail, excerpt } }
 * - { kind: 'table', format, delimiter, header, columns, rows, totalRows, ragged, value?, path, shape }
 *   (value is the JSON document for JSON and JSON Lines; totalRows counts
 *   the rows before maxRows, so it is rows.length unless some were left out)
 * - { kind: 'tree', format, value, tables }
 */
export function analyse(text, options = {}) {
  const body = stripBom(text)
  const report = typeof options.onProgress === 'function' ? options.onProgress : () => undefined
  const format = options.format ?? detectFormat(body, options)
  if (isBlank(body)) return { kind: 'empty', format }
  const maxRows = Number.isFinite(options.maxRows) && options.maxRows > 0 ? Math.floor(options.maxRows) : Infinity
  const build = (names, rows) => buildTable(names, rows.length > maxRows ? rows.slice(0, maxRows) : rows, { unnamed: options.unnamed, stats: options.stats !== false, onProgress: (p) => report(0.6 + 0.4 * p) })
  const withExcerpt = (error, source) => ({ ...error, excerpt: excerptAt(source, error.offset) })
  const fromJson = (value, path) => {
    const at = path && path.length > 0 ? valueAtPath(value, path) : value
    // Past maxRows only the first records are flattened (one more, for a header row).
    const table = jsonToTable(Array.isArray(at) && at.length > maxRows + 1 ? at.slice(0, maxRows + 1) : at)
    if (!table) return { kind: 'tree', format, value, tables: findTables(value) }
    const totalRows = at.length - (table.shape === 'arrays' && table.header ? 1 : 0)
    return { kind: 'table', format, delimiter: null, header: table.header, path: path ?? null, shape: table.shape, value, totalRows, ...build(table.names, table.rows) }
  }
  if (format === 'json') {
    const parsed = parseJson(body)
    if (parsed.error) return { kind: 'error', format, error: withExcerpt(parsed.error, body) }
    report(0.6)
    return fromJson(parsed.value, options.path)
  }
  if (format === 'jsonl') {
    const parsed = parseJsonLines(body, { onProgress: (p) => report(0.6 * p) })
    if (parsed.error) return { kind: 'error', format, error: withExcerpt(parsed.error, body) }
    return fromJson(parsed.values, null)
  }
  const delimiter = format === 'tsv' ? '\t' : (options.delimiter ?? sniffDelimiter(body))
  const parsed = parseCsv(body, { delimiter, onProgress: (p) => report(0.6 * p) })
  if (parsed.error) return { kind: 'error', format, delimiter, error: withExcerpt(parsed.error, body) }
  if (parsed.rows.length === 0) return { kind: 'empty', format }
  const header = options.header === true || options.header === false ? options.header : looksLikeHeader(parsed.rows)
  const names = header ? parsed.rows[0] : []
  const rows = header ? parsed.rows.slice(1) : parsed.rows
  return { kind: 'table', format, delimiter, header, path: null, shape: 'csv', totalRows: rows.length, ...build(names, rows) }
}

// ---- sorting ----

/** The value a cell sorts by in a typed column: a number, or NaN when it's blank or doesn't fit. */
export function sortKey(value, type, numberFormat = 'dot') {
  if (isBlank(value)) return NaN
  if (type === 'number') return parseNumber(value, numberFormat ?? 'dot')
  if (type === 'date') return parseDate(value)
  if (type === 'boolean') {
    const b = parseBoolean(value)
    return b === null ? NaN : b ? 1 : 0
  }
  return NaN
}

/**
 * A comparator for two cells of a column: numbers by size, dates by time,
 * false before true, text in the person's language ("item 2" before
 * "item 10"). Blank cells, and cells that don't fit a typed column, go last.
 */
export function compareCells(type, options = {}) {
  const numberFormat = options.numberFormat ?? 'dot'
  if (type === 'text') {
    const collator = options.collator ?? new Intl.Collator(options.lang, COLLATOR_OPTIONS)
    return (a, b) => {
      const ea = isBlank(a)
      const eb = isBlank(b)
      if (ea || eb) return ea === eb ? 0 : ea ? 1 : -1
      return collator.compare(a, b)
    }
  }
  return (a, b) => {
    const ka = sortKey(a, type, numberFormat)
    const kb = sortKey(b, type, numberFormat)
    const na = Number.isNaN(ka)
    const nb = Number.isNaN(kb)
    if (na || nb) return na === nb ? 0 : na ? 1 : -1
    return ka < kb ? -1 : ka > kb ? 1 : 0
  }
}

/**
 * Sorts a column once: { order, rank, filled }. `order` lists the row
 * indices from smallest to largest, ties in row order, with blank and
 * unreadable cells last (also in row order); `filled` is how many come
 * before those; `rank[k]` numbers the distinct values, so equal values share
 * one. directedOrder turns it around without sorting again.
 */
export function sortColumn(values, type, options = {}) {
  const n = values.length
  const filledRows = []
  const blankRows = []
  let rank
  if (type === 'text') {
    const collator = options.collator ?? new Intl.Collator(options.lang, COLLATOR_OPTIONS)
    for (let i = 0; i < n; i++) (isBlank(values[i]) ? blankRows : filledRows).push(i)
    filledRows.sort((a, b) => collator.compare(values[a], values[b]) || a - b)
    rank = new Uint32Array(filledRows.length)
    for (let k = 1; k < filledRows.length; k++) rank[k] = rank[k - 1] + (collator.compare(values[filledRows[k - 1]], values[filledRows[k]]) === 0 ? 0 : 1)
  } else {
    const keys = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      keys[i] = sortKey(values[i], type, options.numberFormat)
      ;(Number.isNaN(keys[i]) ? blankRows : filledRows).push(i)
    }
    filledRows.sort((a, b) => (keys[a] < keys[b] ? -1 : keys[a] > keys[b] ? 1 : a - b))
    rank = new Uint32Array(filledRows.length)
    for (let k = 1; k < filledRows.length; k++) rank[k] = rank[k - 1] + (keys[filledRows[k - 1]] === keys[filledRows[k]] ? 0 : 1)
  }
  const order = new Uint32Array(n)
  order.set(filledRows, 0)
  order.set(blankRows, filledRows.length)
  return { order, rank, filled: filledRows.length }
}

/**
 * A sorted column's rows, 'asc' or 'desc'. Descending keeps equal values in
 * row order (as a stable sort would) and blank cells still last.
 */
export function directedOrder(sorted, direction) {
  const { order, rank, filled } = sorted
  if (direction !== 'desc') return order
  const out = new Uint32Array(order.length)
  let w = 0
  let end = filled
  while (end > 0) {
    let start = end - 1
    while (start > 0 && rank[start - 1] === rank[end - 1]) start--
    for (let k = start; k < end; k++) out[w++] = order[k]
    end = start
  }
  for (let k = filled; k < order.length; k++) out[w++] = order[k]
  return out
}

// ---- filtering ----

/**
 * Which rows hold the query (ignoring case), in any cell or in one column:
 * { mask, count } with mask[r] 1 for a match. Typing more narrows a search,
 * so `previous` (the mask for a shorter query) skips rows that already
 * didn't match. An empty query matches every row.
 */
export function filterMask(rows, query, options = {}) {
  const { column = -1, previous = null } = options
  const q = String(query ?? '').trim().toLowerCase()
  const n = rows.length
  const mask = new Uint8Array(n)
  let count = 0
  for (let r = 0; r < n; r++) {
    if (previous && previous[r] === 0) continue
    const row = rows[r]
    let hit = q === ''
    if (!hit && column >= 0) {
      const v = row[column]
      hit = typeof v === 'string' && v.length >= q.length && v.toLowerCase().includes(q)
    } else if (!hit) {
      for (let c = 0; c < row.length; c++) {
        const v = row[c]
        if (typeof v === 'string' && v.length >= q.length && v.toLowerCase().includes(q)) {
          hit = true
          break
        }
      }
    }
    if (hit) {
      mask[r] = 1
      count++
    }
  }
  return { mask, count }
}

/** The rows of `order` (all rows 0…count-1 when null) that the mask keeps, in that order. */
export function applyMask(order, mask, count = mask ? mask.length : 0) {
  const total = order ? order.length : count
  if (!mask) {
    if (order) return order
    const all = new Uint32Array(total)
    for (let i = 0; i < total; i++) all[i] = i
    return all
  }
  let kept = 0
  for (let k = 0; k < total; k++) if (mask[order ? order[k] : k]) kept++
  const out = new Uint32Array(kept)
  let w = 0
  for (let k = 0; k < total; k++) {
    const r = order ? order[k] : k
    if (mask[r]) out[w++] = r
  }
  return out
}

// ---- the grid's window on the rows ----

/**
 * Which rows to draw for a scroll position, with every row the same height.
 * Past MAX_SCROLL_HEIGHT the scroll range is scaled, so millions of rows
 * still scroll. Returns { height (of the scrolling area), first, last (one
 * past), offset }: row k's top is offset + k * rowHeight.
 */
export function virtualWindow({ scrollTop = 0, viewport, rowHeight, count, buffer = 6, maxHeight = MAX_SCROLL_HEIGHT }) {
  const { height, at, top } = scrollRange(scrollTop, viewport, rowHeight, count, maxHeight)
  const exact = top / rowHeight
  const first = Math.max(0, Math.floor(exact) - buffer)
  const last = Math.min(count, Math.ceil(exact + viewport / rowHeight) + buffer)
  return { height, first, last, offset: at - top }
}

/**
 * The scrolling area's height, the scroll position kept inside it (at), and
 * where that is among all the rows (top, in pixels as if every row were
 * drawn). Unscaled, top is the scroll position itself, exactly.
 */
function scrollRange(scrollTop, viewport, rowHeight, count, maxHeight) {
  const full = count * rowHeight
  const height = Math.min(full, maxHeight)
  const maxScroll = Math.max(0, height - viewport)
  const fullScroll = Math.max(0, full - viewport)
  const at = Math.min(Math.max(0, scrollTop), maxScroll)
  const top = full <= maxHeight ? at : maxScroll > 0 ? (at / maxScroll) * fullScroll : 0
  return { height, at, top, maxScroll, fullScroll, scaled: full > maxHeight }
}

/** The scroll position that shows row `index` whole, moving as little as it can. */
export function scrollTopFor(index, { scrollTop = 0, viewport, rowHeight, count, maxHeight = MAX_SCROLL_HEIGHT }) {
  const { top: current, maxScroll, fullScroll, scaled } = scrollRange(scrollTop, viewport, rowHeight, count, maxHeight)
  const toScroll = (px) => Math.max(0, Math.min(maxScroll, !scaled ? px : fullScroll > 0 ? (px / fullScroll) * maxScroll : 0))
  const top = index * rowHeight
  if (top < current) return toScroll(top)
  if (top + rowHeight > current + viewport) return toScroll(top + rowHeight - viewport)
  return scrollTop
}

/** Column widths in pixels from the names and a spread-out sample of cells. */
export function columnWidths(columns, rows, options = {}) {
  const { sample = 400, charWidth = 7.4, min = 72, max = 360, padding = 30 } = options
  const step = Math.max(1, Math.floor(rows.length / sample))
  return columns.map((column, c) => {
    let longest = String(column.name).length + 2
    for (let r = 0; r < rows.length && longest < 60; r += step) {
      const v = rows[r][c]
      if (typeof v === 'string' && v.length > longest) longest = Math.min(v.length, 60)
    }
    return Math.round(Math.min(max, Math.max(min, longest * charWidth + padding)))
  })
}

// ---- writing out ----

/** A cell as a JSON value for typed output: numbers and true/false as values, blank as null, the rest as text. */
export function typedValue(raw, column) {
  if (isBlank(raw)) return null
  if (column.type === 'number') {
    const x = parseNumber(raw, column.numberFormat ?? 'dot')
    return Number.isFinite(x) ? x : raw
  }
  if (column.type === 'boolean') {
    const b = parseBoolean(raw)
    return b === null ? raw : b
  }
  return raw
}

/**
 * A row as an object, keyed by the column names (built with fromEntries, so
 * a column named __proto__ is just a key). Typed turns numbers and
 * true/false into JSON values and blank cells into null.
 */
export function rowObject(columns, row, typed = false) {
  const pairs = new Array(columns.length)
  for (let c = 0; c < columns.length; c++) {
    const raw = row[c] ?? ''
    pairs[c] = [columns[c].name, typed ? typedValue(raw, columns[c]) : raw]
  }
  return Object.fromEntries(pairs)
}

/**
 * Writes `count` items as JSON a piece at a time: layout 'pretty' (two-space
 * indents, as JSON.stringify(list, null, 2) writes it), 'compact' or 'lines'
 * (JSON Lines: one compact value a line). itemAt(k) gives the k-th item.
 */
export function* jsonChunks(count, itemAt, options = {}) {
  const { layout = 'pretty', chunk = 2000 } = options
  if (layout === 'lines') {
    let parts = []
    for (let k = 0; k < count; k++) {
      parts.push(JSON.stringify(itemAt(k)) ?? 'null')
      if (parts.length === chunk) {
        yield parts.join('\n') + '\n'
        parts = []
      }
    }
    if (parts.length > 0) yield parts.join('\n') + '\n'
    return
  }
  const pretty = layout === 'pretty'
  if (count === 0) {
    yield pretty ? '[]\n' : '[]'
    return
  }
  const sep = pretty ? ',\n' : ','
  let out = pretty ? '[\n' : '['
  for (let k = 0; k < count; k++) {
    const item = itemAt(k)
    const text = pretty ? `  ${(JSON.stringify(item, null, 2) ?? 'null').replace(/\n/g, '\n  ')}` : (JSON.stringify(item) ?? 'null')
    out += (k > 0 ? sep : '') + text
    if ((k + 1) % chunk === 0) {
      yield out
      out = ''
    }
  }
  yield out + (pretty ? '\n]\n' : ']')
}

/**
 * Writes a table in a format, a piece at a time: target 'csv' or 'tsv'
 * (options: delimiter, guard, bom, header) or 'json' or 'jsonl' (layout,
 * typed). `order` picks and orders the rows (all when null).
 */
export function* tableChunks(table, options = {}) {
  const { target = 'csv', order = null } = options
  const names = table.columns.map((c) => c.name)
  const count = order ? order.length : table.rows.length
  if (target === 'csv' || target === 'tsv') {
    const delimiter = target === 'tsv' ? '\t' : (options.delimiter ?? ',')
    yield* csvChunks(names, table.rows, { order, delimiter, guard: options.guard === true, bom: options.bom === true, header: options.header !== false })
    return
  }
  const typed = options.typed === true
  const itemAt = (k) => rowObject(table.columns, table.rows[order ? order[k] : k], typed)
  yield* jsonChunks(count, itemAt, { layout: target === 'jsonl' ? 'lines' : (options.layout ?? 'pretty') })
}

/**
 * The start of a JSON value as `layout` would write it, without writing the
 * whole of a big document: { text, complete }. Used for the preview.
 */
export function jsonPreview(value, options = {}) {
  const { layout = 'pretty', limit = 4000 } = options
  if (layout === 'lines' && Array.isArray(value)) {
    let text = ''
    for (let k = 0; k < value.length; k++) {
      const line = jsonPreview(value[k], { layout: 'compact', limit: limit - text.length })
      text += line.text + (line.complete ? '\n' : '')
      if (!line.complete || text.length >= limit) return { text: text.slice(0, limit), complete: false }
    }
    return { text, complete: true }
  }
  const pretty = layout === 'pretty'
  const STOP = {}
  let out = ''
  const write = (s) => {
    out += s
    if (out.length > limit) throw STOP
  }
  const walk = (v, indent) => {
    if (v === null || typeof v !== 'object') return write(JSON.stringify(v) ?? 'null')
    const inner = `${indent}  `
    const open = pretty ? `\n${inner}` : ''
    const close = pretty ? `\n${indent}` : ''
    if (Array.isArray(v)) {
      if (v.length === 0) return write('[]')
      write('[')
      for (let k = 0; k < v.length; k++) {
        write((k > 0 ? ',' : '') + open)
        walk(v[k], inner)
      }
      return write(`${close}]`)
    }
    const keys = Object.keys(v)
    if (keys.length === 0) return write('{}')
    write('{')
    keys.forEach((key, k) => {
      write(`${k > 0 ? ',' : ''}${open}${JSON.stringify(key)}${pretty ? ': ' : ':'}`)
      walk(v[key], inner)
    })
    return write(`${close}}`)
  }
  try {
    walk(value, '')
    return { text: out, complete: true }
  } catch (err) {
    if (err !== STOP) throw err
    return { text: out.slice(0, limit), complete: false }
  }
}

/**
 * A file name to save as: the source's name with the new extension. Saving
 * JSON as JSON gets .pretty.json or .min.json, and other same-format saves
 * -export, so the original isn't overwritten by accident. Characters
 * Windows doesn't allow in names are left out.
 */
export function suggestName(source, target, options = {}) {
  const ext = { csv: 'csv', tsv: 'tsv', json: 'json', jsonl: 'jsonl' }[target] ?? 'txt'
  const clean = String(source ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim()
  const sourceExt = extensionOf(clean)
  let base = (sourceExt ? clean.slice(0, -(sourceExt.length + 1)) : clean).replace(/\.(min|pretty)$/i, '').trim()
  if (base === '' || /^\.+$/.test(base)) base = 'data'
  base = base.slice(0, 180)
  if (target === 'json' && options.layout === 'compact') return `${base}.min.json`
  if (target === 'json' && sourceExt === 'json') return `${base}.pretty.json`
  if (sourceExt === ext) return `${base}-export.${ext}`
  return `${base}.${ext}`
}

// ---- the engine: what the page asks a worker (or itself) to do ----

/**
 * The work that can run off the page's main thread, in one object so a
 * worker and the page use it the same way. It keeps the last JSON document
 * it read, so a JSON table can be saved as JSON with its nesting without
 * reading the file again, and without the page holding a second copy.
 */
export function createEngine() {
  let source = null
  return {
    /** Reads bytes as data (see analyse); the result says which text encoding it used. */
    analyseBytes(bytes, options = {}) {
      const { text, encoding } = decodeBytes(bytes)
      const result = analyse(text, options)
      source = null
      if (result.kind === 'table' && result.value !== undefined) {
        // The page gets the rows; the document stays here for JSON output and the tree.
        if (result.shape === 'objects' || result.shape === 'values') source = { value: result.value, path: result.path }
        else source = { value: result.value, path: null, unpicked: true }
        result.jsonSource = !source.unpicked
        delete result.value
      }
      return { ...result, encoding }
    },
    /** The JSON document of the last table read from JSON, or null. */
    document() {
      return source ? source.value : null
    },
    /** The last JSON table's records as JSON text, picked and ordered by `order`, in `layout`. */
    exportJson({ order = null, layout = 'pretty', limit = Infinity } = {}) {
      if (!source || source.unpicked) throw new Error('There is no JSON document to write from.')
      const items = source.path && source.path.length > 0 ? valueAtPath(source.value, source.path) : source.value
      const count = Math.min(order ? order.length : items.length, limit)
      return [...jsonChunks(count, (k) => items[order ? order[k] : k], { layout })].join('')
    },
    /** Sorts one column's cells (see sortColumn). */
    sort(values, type, options = {}) {
      return sortColumn(values, type, options)
    },
    forget() {
      source = null
    },
  }
}

// ---- files read once ----

/**
 * A file read that happens once: the first call reads, every later call gets
 * the same bytes. A file Atelier opens the app with comes at an address that
 * stops working after a while (or when the pack's scope resets), so a file
 * opened again from the list of open files must not fetch it again. A read
 * that fails isn't kept, so trying again reads afresh. The bytes are shared:
 * whoever gets them copies them rather than moving them (work.js does).
 */
export function rememberRead(read) {
  let kept = null
  return () => {
    kept ??= Promise.resolve()
      .then(read)
      .catch((err) => {
        kept = null
        throw err
      })
    return kept
  }
}

// ---- the companion's service (svc/data-tools.js) ----

/**
 * What the data-tools service takes and gives back. A file is read whole, up
 * to MAX_BYTES. describe and query look at its first `rows` rows: working out
 * each column's type and stats is the costly part, and a million rows takes a
 * few seconds even on a slow computer, well inside Atelier's 30. Their answers
 * stay under `answerChars` of JSON (Atelier takes up to 1 MB): at most
 * `columns` columns, cells cut at `cellChars` characters, and fewer rows than
 * asked when they would be more.
 */
export const SERVICE_LIMITS = Object.freeze({ bytes: MAX_BYTES, rows: 1_000_000, sample: 5, maxSample: 20, limit: 50, maxLimit: 200, columns: 200, cellChars: 500, answerChars: 800_000 })

/** The formats convert writes, with each one's media type. */
export const SERVICE_TARGETS = Object.freeze({ csv: 'text/csv', tsv: 'text/tab-separated-values', json: 'application/json', jsonl: 'application/x-ndjson' })

const FORMAT_NAMES = { csv: 'CSV', tsv: 'TSV', json: 'JSON', jsonl: 'JSON Lines' }

/** Why a file doesn't read, for a companion (main.js says the same to people, in their language). */
const SERVICE_REASONS = {
  quote: 'a quoted value starts there but never closes',
  end: 'the data stops before it is complete',
  char: 'something unexpected is there',
  key: 'a name has no double quotes',
  'single-quote': 'it has single quotes where JSON needs double ones',
  colon: 'a colon is missing after a name',
  comma: 'a comma is missing between two values',
  'trailing-comma': 'there is a comma just before a closing bracket',
  string: 'a text has no closing quote',
  escape: 'a backslash code JSON doesn’t know',
  control: 'a text holds a raw line break or tab',
  number: 'a number isn’t written the way JSON needs',
  after: 'there is more after the end of the data',
  invalid: 'it isn’t valid',
}

const given = (value) => value !== undefined && value !== null
const megabytes = (bytes) => `${Math.round((bytes / 1024 / 1024) * 10) / 10} MB`

/** A whole number within min…max, or `fallback` when none is given. */
function wholeIn(value, min, max, fallback) {
  if (!given(value)) return fallback
  const n = Math.floor(Number(value))
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

/** Why a file of this many bytes is too large for the service, or null. */
export function serviceSizeProblem(name, bytes) {
  return bytes > MAX_BYTES ? `${name || 'The file'} is ${megabytes(bytes)}; Data tools reads files up to ${megabytes(MAX_BYTES)}.` : null
}

/**
 * The file a service call was given (input.file), as Atelier hands it over:
 * { name, type, size, url }, url a read-only address in this pack's origin.
 * Throws, in words a companion can act on, for no file or one too large.
 */
export function serviceFile(input) {
  const file = input && typeof input === 'object' ? input.file : null
  if (!file || typeof file !== 'object' || typeof file.url !== 'string') throw new Error('Send the data file in file, as { "$file": "<ref>" }.')
  const out = { name: String(file.name ?? ''), type: String(file.type ?? ''), size: Number(file.size) || 0, url: file.url }
  const problem = serviceSizeProblem(out.name, out.size)
  if (problem) throw new Error(problem)
  return out
}

/** A list inside a JSON document, as "data.items" or ["data", "items"], the way analyse takes it; null for none. */
export function servicePath(path) {
  const parts = typeof path === 'string' ? path.split('.') : Array.isArray(path) ? path.map(String) : []
  const clean = parts.map((p) => p.trim()).filter(Boolean)
  return clean.length > 0 ? clean : null
}

/**
 * Reads a file's bytes for the service (see analyse; options: path, maxRows,
 * stats): { result, engine, label }, result a table or a tree, engine holding
 * a JSON table's document. An empty file, or one that doesn't read, is an
 * error that says what is wrong and where.
 */
export function serviceRead(bytes, file, options = {}) {
  const label = file.name || 'The file'
  const engine = createEngine()
  const result = engine.analyseBytes(bytes, { name: file.name, type: file.type, path: options.path ?? null, maxRows: options.maxRows, stats: options.stats })
  if (result.kind === 'empty') throw new Error(`${label} is empty: there is no data in it.`)
  if (result.kind === 'error') {
    const e = result.error
    const line = e.excerpt ? e.excerpt.text.trim().slice(0, 100) : ''
    throw new Error(`${label} doesn’t read as ${FORMAT_NAMES[result.format] ?? result.format}: ${SERVICE_REASONS[e.reason] ?? SERVICE_REASONS.invalid}, at line ${e.line}, column ${e.column}.${line ? ` That line reads: ${line}` : ''}`)
  }
  return { result, engine, label }
}

/** The error for JSON that isn't a list of records: it names the lists inside it, to pass as path. */
function treeProblem(result, label, path) {
  const where = path ? `There is no list of records at ${path.join('.')} in ${label}.` : `${label} is JSON, but not a list of records.`
  const lists = result.tables.map((t) => `${t.path.join('.')} (${t.count} ${t.count === 1 ? 'record' : 'records'})`)
  return new Error(lists.length > 0 ? `${where} Lists of records in it: ${lists.join(', ')}. Pass one as path.` : `${where} Nothing in it reads as a table.`)
}

/**
 * convert's work, short of the file it ends in: the text to write and what it
 * is. A table is written from its rows (CSV and TSV with the CSV injection
 * guard on, JSON with numbers and true/false as values); a table read from
 * JSON is written as JSON from its own records, keeping their nesting; JSON
 * that isn't a table can be written again as JSON. Options: to, pretty
 * (JSON, default true), path. Returns { text, name, type, from, to, layout,
 * rows, columns }.
 */
export function serviceConvert(bytes, file, options = {}) {
  const to = options.to
  if (!Object.hasOwn(SERVICE_TARGETS, to)) throw new Error('to is one of csv, tsv, json or jsonl.')
  const layout = to === 'jsonl' ? 'lines' : options.pretty === false ? 'compact' : 'pretty'
  const path = servicePath(options.path)
  const { result, engine, label } = serviceRead(bytes, file, { path, stats: false })
  const done = (text, rows, columns) => ({ text, name: suggestName(file.name, to, { layout }), type: SERVICE_TARGETS[to], from: result.format, to, layout, rows, columns })
  if (result.kind === 'tree') {
    const value = result.value
    const items = Array.isArray(value) ? value.length : null
    if (to === 'json') return done(layout === 'pretty' ? `${JSON.stringify(value, null, 2)}\n` : JSON.stringify(value), items, null)
    if (to === 'jsonl' && Array.isArray(value)) return done(value.map((v) => `${JSON.stringify(v) ?? 'null'}\n`).join(''), items, null)
    throw treeProblem(result, label, path)
  }
  const rows = result.rows.length
  const columns = result.columns.length
  if ((to === 'json' || to === 'jsonl') && result.jsonSource) return done(engine.exportJson({ layout }), rows, columns)
  const header = to === 'json' || to === 'jsonl' || result.header !== false
  return done([...tableChunks(result, { target: to, guard: true, typed: true, layout, header })].join(''), rows, columns)
}

/** Why a converted file of `bytes` bytes can't be handed back, or null: one file is at most 50 MB. */
export function serviceOutputProblem(bytes, made) {
  if (bytes <= MAX_BYTES) return null
  const smaller = made.to === 'json' && made.layout === 'pretty' ? ' Compact JSON (pretty: false) or JSON Lines is smaller.' : made.to === 'csv' || made.to === 'tsv' ? '' : ' CSV is usually smallest.'
  return `As ${FORMAT_NAMES[made.to]} it comes to ${megabytes(bytes)}, more than the ${megabytes(MAX_BYTES)} one file can be.${smaller}`
}

const cut = (value) => (typeof value === 'string' && value.length > SERVICE_LIMITS.cellChars ? `${value.slice(0, SERVICE_LIMITS.cellChars)}…` : value)
const tidy = (x) => (Number.isFinite(x) ? Number(x.toPrecision(12)) : x)

/** Rows (by index) as objects for an answer: typed as convert writes JSON, long cells cut. */
function rowsOut(columns, rows, indices) {
  return indices.map((r) => rowObject(columns, rows[r].map(cut), true))
}

/** The characters an answer has left for its list of rows: the limit, less what it holds already and room for a note. */
const roomLeft = (answer) => SERVICE_LIMITS.answerChars - JSON.stringify(answer).length - 200

/** As many of `items`, in order, as fit in `room` characters of JSON (each with its comma). */
export function fitItems(items, room) {
  let used = 0
  let n = 0
  for (; n < items.length; n++) {
    used += JSON.stringify(items[n]).length + 1
    if (used > room) break
  }
  return n === items.length ? items : items.slice(0, n)
}

/** One column as describe gives it: its type, how many cells are filled, empty and unique, and the type's own numbers. */
export function describeColumn(column) {
  const s = column.stats
  const out = { name: cut(column.name), type: column.type, filled: s.count, empty: s.empty, unique: s.unique }
  if (s.uniqueCapped) out.uniqueCapped = true
  if (column.type === 'number') {
    if (column.numberFormat === 'comma') out.decimalComma = true
    if (s.min !== undefined) Object.assign(out, { min: s.min, max: s.max, mean: tidy(s.mean), sum: tidy(s.sum) })
  } else if (column.type === 'date' && s.min !== undefined) Object.assign(out, { min: s.min, max: s.max })
  else if (column.type === 'boolean') Object.assign(out, { trues: s.trues, falses: s.falses })
  return out
}

/**
 * describe: what a file holds, without all of it. Options: sample (rows to
 * show, default 5, at most 20), path. Returns { name, format, delimiter?,
 * header?, path?, encoding?, rows, rowsDescribed?, columns, columnsTotal?,
 * ragged?, sample }; rowsDescribed is there when only the first rows were
 * looked at.
 */
export function serviceDescribe(bytes, file, options = {}) {
  const sample = wholeIn(options.sample, 0, SERVICE_LIMITS.maxSample, SERVICE_LIMITS.sample)
  const path = servicePath(options.path)
  const { result, label } = serviceRead(bytes, file, { path, maxRows: SERVICE_LIMITS.rows })
  if (result.kind === 'tree') throw treeProblem(result, label, path)
  const columns = result.columns.slice(0, SERVICE_LIMITS.columns)
  const answer = { name: file.name, format: result.format }
  if (result.format === 'csv') answer.delimiter = result.delimiter
  if (result.format === 'csv' || result.format === 'tsv') answer.header = result.header
  if (result.path) answer.path = result.path.join('.')
  if (result.encoding && result.encoding !== 'utf-8') answer.encoding = result.encoding
  answer.rows = result.totalRows
  if (result.totalRows > result.rows.length) answer.rowsDescribed = result.rows.length
  answer.columns = columns.map(describeColumn)
  if (result.columns.length > columns.length) answer.columnsTotal = result.columns.length
  if (result.ragged) answer.ragged = result.ragged
  const first = Array.from({ length: Math.min(sample, result.rows.length) }, (_, i) => i)
  answer.sample = []
  answer.sample = fitItems(rowsOut(columns, result.rows, first), roomLeft(answer))
  return answer
}

/** A column's position by its name (exactly, else ignoring case); an error naming the columns there are when it has none. */
function columnIndex(columns, name, what) {
  const wanted = String(name ?? '')
  let i = columns.findIndex((c) => c.name === wanted)
  if (i < 0) i = columns.findIndex((c) => c.name.toLowerCase() === wanted.toLowerCase())
  if (i >= 0) return i
  const listed = columns.slice(0, 50).map((c) => c.name)
  throw new Error(`${what}: there is no column "${wanted}". The columns are: ${listed.join(', ')}${columns.length > 50 ? `, and ${columns.length - 50} more` : ''}.`)
}

/**
 * query: rows that hold a text (in one column, or any), sorted by a column,
 * at most `limit` (default 50, at most 200). Options: filter { column?,
 * contains }, sort { column, desc? }, limit, path. Returns { name, rows,
 * matched, total, searched?, columnsShown?, cut? }: rows as objects, matched
 * how many rows match, total how many the file has, searched how many were
 * looked at when not all.
 */
export function serviceQuery(bytes, file, options = {}) {
  const limit = wholeIn(options.limit, 1, SERVICE_LIMITS.maxLimit, SERVICE_LIMITS.limit)
  const path = servicePath(options.path)
  const filter = options.filter && typeof options.filter === 'object' ? options.filter : null
  const sort = options.sort && typeof options.sort === 'object' ? options.sort : null
  if (filter && typeof filter.contains !== 'string') throw new Error('filter.contains is the text to look for.')
  if (sort && !given(sort.column)) throw new Error('sort.column is the name of the column to sort by.')
  const { result, label } = serviceRead(bytes, file, { path, maxRows: SERVICE_LIMITS.rows, stats: false })
  if (result.kind === 'tree') throw treeProblem(result, label, path)
  const { columns, rows } = result
  const within = filter && given(filter.column) ? columnIndex(columns, filter.column, 'filter.column') : -1
  const mask = filter && filter.contains.trim() !== '' ? filterMask(rows, filter.contains, { column: within }).mask : null
  let order = null
  if (sort) {
    const c = columnIndex(columns, sort.column, 'sort.column')
    const values = new Array(rows.length)
    for (let r = 0; r < rows.length; r++) values[r] = rows[r][c] ?? ''
    order = directedOrder(sortColumn(values, columns[c].type, { numberFormat: columns[c].numberFormat }), sort.desc === true ? 'desc' : 'asc')
  }
  const view = applyMask(order, mask, rows.length)
  const shown = columns.slice(0, SERVICE_LIMITS.columns)
  const answer = { name: file.name, rows: [], matched: view.length, total: result.totalRows }
  if (result.totalRows > rows.length) answer.searched = rows.length
  if (columns.length > shown.length) answer.columnsShown = shown.length
  const wanted = Math.min(limit, view.length)
  answer.rows = fitItems(rowsOut(shown, rows, Array.from(view.subarray(0, wanted))), roomLeft(answer))
  if (answer.rows.length < wanted) answer.cut = `Only ${answer.rows.length} of the ${wanted} rows asked for fit in one answer; ask for fewer.`
  return answer
}
