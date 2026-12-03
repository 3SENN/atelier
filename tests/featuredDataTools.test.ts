/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readPackFolder } from '../src/main/packs/files'
import { validatePack } from '../src/main/packs/manifest'
// @ts-expect-error: a plain browser module from a first-party pack, without type declarations; typed below.
import * as logicModule from '../src/firstParty/featured/data-tools/app/logic.js'
// @ts-expect-error: as above.
import * as i18nModule from '../src/firstParty/featured/data-tools/app/i18n.js'

// Data tools (src/firstParty/featured/data-tools): the featured pack that
// opens CSV, TSV, JSON and JSON Lines as a table or a tree and converts
// between them, all in the page. Its rules live in app/logic.js with no DOM,
// so they are tested here; the grid, the tree and the dialog run only in
// Chromium.

type Stats = { count: number; empty: number; unique: number; uniqueCapped: boolean; min?: number | string; max?: number | string; mean?: number; sum?: number; trues?: number; falses?: number }
type Column = { name: string; type: string; numberFormat: string | null; stats: Stats }
type Excerpt = { text: string; caret: number; cutStart: boolean; cutEnd: boolean }
type ParseError = { reason: string; offset: number; line: number; column: number; detail?: string; excerpt?: Excerpt }
type Found = { path: string[]; count: number }
type Result = {
  kind: 'empty' | 'error' | 'table' | 'tree'
  format: string
  delimiter?: string | null
  header?: boolean
  columns: Column[]
  rows: string[][]
  totalRows?: number
  ragged?: number
  value?: unknown
  path?: string[] | null
  shape?: string
  tables?: Found[]
  error: ParseError
  jsonSource?: boolean
  encoding?: string
}
type Sorted = { order: Uint32Array; rank: Uint32Array; filled: number }
type Win = { height: number; first: number; last: number; offset: number }
type WindowInput = { scrollTop?: number; viewport: number; rowHeight: number; count: number; buffer?: number; maxHeight?: number }
type TableLike = { columns: Array<Pick<Column, 'name' | 'type' | 'numberFormat'>>; rows: string[][]; header?: boolean }
type ServiceFile = { name: string; type: string; size: number; url: string }
type Converted = { text: string; name: string; type: string; from: string; to: string; layout: string; rows: number | null; columns: number | null }
type Described = {
  name: string
  format: string
  delimiter?: string
  header?: boolean
  path?: string
  encoding?: string
  rows: number
  rowsDescribed?: number
  columns: Array<Record<string, unknown>>
  columnsTotal?: number
  ragged?: number
  sample: Array<Record<string, unknown>>
}
type Queried = { name: string; rows: Array<Record<string, unknown>>; matched: number; total: number; searched?: number; columnsShown?: number; cut?: string }
type Engine = {
  analyseBytes(bytes: Uint8Array, options?: Record<string, unknown>): Result
  document(): unknown
  exportJson(options?: { order?: Uint32Array | null; layout?: string; limit?: number }): string
  sort(values: string[], type: string, options?: Record<string, unknown>): Sorted
  forget(): void
}

const logic = logicModule as {
  MAX_BYTES: number
  MAX_SCROLL_HEIGHT: number
  UNIQUE_CAP: number
  stripBom(text: string): string
  decodeBytes(bytes: Uint8Array): { text: string; encoding: string }
  lineColumnAt(text: string, offset: number): { line: number; column: number }
  excerptAt(text: string, offset: number, width?: number): Excerpt
  isBlank(value: unknown): boolean
  extensionOf(name: string): string
  looksLikeJsonLines(text: string): boolean
  detectFormat(text: string, hints?: { name?: string; type?: string }): string
  sniffDelimiter(text: string, maxLines?: number): string
  parseCsv(text: string, options?: { delimiter?: string; onProgress?: (p: number) => void; progressEvery?: number }): { rows: string[][]; delimiter: string; error: ParseError | null }
  guardFormula(value: string): string
  csvCell(value: unknown, delimiter?: string, guard?: boolean): string
  csvChunks(names: string[], rows: string[][], options?: Record<string, unknown>): Iterable<string>
  toCsv(rows: string[][], options?: Record<string, unknown>): string
  parseNumber(text: string, format?: string): number
  parseDate(text: string): number
  parseBoolean(text: string): boolean | null
  inferColumnType(values: string[]): { type: string; numberFormat: string | null }
  columnStats(values: string[], type?: string, options?: { numberFormat?: string; uniqueCap?: number }): Stats
  looksLikeHeader(rows: string[][]): boolean
  columnNames(names: string[], width: number, unnamed?: string): string[]
  buildTable(names: string[], rows: string[][], options?: Record<string, unknown>): { columns: Column[]; rows: string[][]; ragged: number }
  locateJsonError(text: string): { reason: string; offset: number } | null
  parseJson(text: string): { value?: unknown; error?: ParseError }
  parseJsonLines(text: string, options?: { onProgress?: (p: number) => void }): { values: unknown[]; error?: ParseError }
  cellText(value: unknown): string
  flattenObject(value: object): Array<[string, string]>
  jsonToTable(value: unknown, options?: { maxColumns?: number }): { names: string[]; rows: string[][]; header: boolean; shape: string } | null
  valueAtPath(value: unknown, path: Array<string | number>): unknown
  findTables(value: unknown, maxDepth?: number): Found[]
  analyse(text: string, options?: Record<string, unknown>): Result
  sortKey(value: string, type: string, numberFormat?: string): number
  compareCells(type: string, options?: Record<string, unknown>): (a: string, b: string) => number
  sortColumn(values: string[], type: string, options?: Record<string, unknown>): Sorted
  directedOrder(sorted: Sorted, direction: 'asc' | 'desc'): Uint32Array
  filterMask(rows: string[][], query: string, options?: { column?: number; previous?: Uint8Array | null }): { mask: Uint8Array; count: number }
  applyMask(order: Uint32Array | null, mask: Uint8Array | null, count?: number): Uint32Array
  virtualWindow(input: WindowInput): Win
  scrollTopFor(index: number, input: Omit<WindowInput, 'buffer'>): number
  columnWidths(columns: Array<{ name: string }>, rows: string[][], options?: Record<string, number>): number[]
  typedValue(raw: string, column: Pick<Column, 'type' | 'numberFormat'>): unknown
  rowObject(columns: Array<Pick<Column, 'name' | 'type' | 'numberFormat'>>, row: string[], typed?: boolean): Record<string, unknown>
  jsonChunks(count: number, itemAt: (k: number) => unknown, options?: { layout?: string; chunk?: number }): Iterable<string>
  tableChunks(table: TableLike, options?: Record<string, unknown>): Iterable<string>
  jsonPreview(value: unknown, options?: { layout?: string; limit?: number }): { text: string; complete: boolean }
  suggestName(source: string, target: string, options?: { layout?: string }): string
  createEngine(): Engine
  rememberRead(read: () => Promise<ArrayBuffer>): () => Promise<ArrayBuffer>
  SERVICE_LIMITS: { bytes: number; rows: number; sample: number; maxSample: number; limit: number; maxLimit: number; columns: number; cellChars: number; answerChars: number }
  SERVICE_TARGETS: Record<string, string>
  serviceSizeProblem(name: string, bytes: number): string | null
  serviceFile(input: unknown): ServiceFile
  servicePath(path: unknown): string[] | null
  serviceConvert(bytes: Uint8Array, file: ServiceFile, options?: Record<string, unknown>): Converted
  serviceOutputProblem(bytes: number, made: { to: string; layout: string }): string | null
  fitItems<T>(items: T[], room: number): T[]
  describeColumn(column: Column): Record<string, unknown>
  serviceDescribe(bytes: Uint8Array, file: ServiceFile, options?: Record<string, unknown>): Described
  serviceQuery(bytes: Uint8Array, file: ServiceFile, options?: Record<string, unknown>): Queried
}

const i18n = i18nModule as { TABLES: Record<string, Record<string, string>> }

const all = (chunks: Iterable<string>): string => [...chunks].join('')
const ids = (order: Uint32Array): number[] => [...order]
const parses = (text: string): boolean => {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

describe('reading text', () => {
  it('strips a byte order mark', () => {
    expect(logic.stripBom('﻿a,b')).toBe('a,b')
    expect(logic.stripBom('a,b')).toBe('a,b')
  })

  it('decodes UTF-8, UTF-16 by their byte order marks, and falls back to Windows-1252', () => {
    expect(logic.decodeBytes(new Uint8Array([0xef, 0xbb, 0xbf, 0x63, 0x61, 0x66, 0xc3, 0xa9]))).toEqual({ text: 'café', encoding: 'utf-8' })
    expect(logic.decodeBytes(new Uint8Array([0xff, 0xfe, 0x61, 0x00, 0xe9, 0x00]))).toEqual({ text: 'aé', encoding: 'utf-16le' })
    expect(logic.decodeBytes(new Uint8Array([0xfe, 0xff, 0x00, 0x61, 0x00, 0xe9]))).toEqual({ text: 'aé', encoding: 'utf-16be' })
    expect(logic.decodeBytes(new TextEncoder().encode('naïve'))).toEqual({ text: 'naïve', encoding: 'utf-8' })
    // An Excel export in Windows-1252: é is 0xE9 on its own, which isn't UTF-8. (Bytes 0x80–0x9F, such as €, are left
    // out: Chromium decodes them by the Encoding Standard, while some Node versions decode them as Latin-1.)
    expect(logic.decodeBytes(new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x3b, 0x31]))).toEqual({ text: 'café;1', encoding: 'windows-1252' })
  })

  it('finds the line and column of an offset with LF, CRLF and CR line ends', () => {
    expect(logic.lineColumnAt('ab\ncd', 4)).toEqual({ line: 2, column: 2 })
    expect(logic.lineColumnAt('ab\r\ncd', 5)).toEqual({ line: 2, column: 2 })
    expect(logic.lineColumnAt('ab\rcd\ref', 7)).toEqual({ line: 3, column: 2 })
    expect(logic.lineColumnAt('abc', 0)).toEqual({ line: 1, column: 1 })
  })

  it('shows the part of the line around a problem, with the caret under it', () => {
    const text = 'first\n\t"b": [1, 2,]\nlast'
    const offset = text.indexOf(']')
    const ex = logic.excerptAt(text, offset)
    expect(ex.text).toBe(' "b": [1, 2,]')
    expect(ex.text[ex.caret]).toBe(']')
    const long = `${'x'.repeat(200)}!${'y'.repeat(200)}`
    const cut = logic.excerptAt(long, 200, 40)
    expect(cut.text.length).toBe(40)
    expect(cut.text[cut.caret]).toBe('!')
    expect(cut.cutStart && cut.cutEnd).toBe(true)
  })

  it('counts only spaces as blank', () => {
    expect(logic.isBlank('')).toBe(true)
    expect(logic.isBlank('  \t ')).toBe(true)
    expect(logic.isBlank(null)).toBe(true)
    expect(logic.isBlank('0')).toBe(false)
  })
})

describe('telling the format', () => {
  it('goes by the extension and type first', () => {
    expect(logic.detectFormat('a,b', { name: 'x.csv' })).toBe('csv')
    expect(logic.detectFormat('a\tb', { name: 'x.tsv' })).toBe('tsv')
    expect(logic.detectFormat('{"a":1}', { name: 'x.jsonl' })).toBe('jsonl')
    expect(logic.detectFormat('{"a":1}', { name: 'x.ndjson' })).toBe('jsonl')
    expect(logic.detectFormat('[1]', { name: 'x.json' })).toBe('json')
    expect(logic.detectFormat('a,b', { type: 'text/csv' })).toBe('csv')
    expect(logic.detectFormat('a\tb', { type: 'text/tab-separated-values' })).toBe('tsv')
    expect(logic.detectFormat('[1]', { type: 'application/json' })).toBe('json')
  })

  it('reads a .json file that holds JSON Lines as JSON Lines', () => {
    expect(logic.detectFormat('{"a":1}\n{"a":2}\n', { name: 'events.json' })).toBe('jsonl')
    expect(logic.detectFormat('{\n  "a": 1\n}\n', { name: 'pretty.json' })).toBe('json')
  })

  it('tells pasted text by what it starts with', () => {
    expect(logic.detectFormat('  {"a": 1}')).toBe('json')
    expect(logic.detectFormat('[\n 1,\n 2\n]')).toBe('json')
    expect(logic.detectFormat('{"a":1}\r\n{"a":2}')).toBe('jsonl')
    expect(logic.detectFormat('a\tb\n1\t2')).toBe('tsv')
    expect(logic.detectFormat('a;b\n1;2')).toBe('csv')
    expect(logic.detectFormat('just words')).toBe('csv')
  })

  it('needs a whole first line of JSON and more after it for JSON Lines', () => {
    expect(logic.looksLikeJsonLines('{"a":1}')).toBe(false)
    expect(logic.looksLikeJsonLines('\n\n{"a":1}\n\n{"b":2}')).toBe(true)
    expect(logic.looksLikeJsonLines('{"a":\n1}')).toBe(false)
    expect(logic.looksLikeJsonLines('1\n2')).toBe(false)
  })

  it('knows extensions', () => {
    expect(logic.extensionOf('Data.CSV')).toBe('csv')
    expect(logic.extensionOf('archive.tar.gz')).toBe('gz')
    expect(logic.extensionOf('README')).toBe('')
  })
})

describe('the CSV separator', () => {
  it('picks comma, semicolon, tab or pipe', () => {
    expect(logic.sniffDelimiter('a,b,c\n1,2,3')).toBe(',')
    expect(logic.sniffDelimiter('a;b;c\n1;2;3')).toBe(';')
    expect(logic.sniffDelimiter('a\tb\n1\t2')).toBe('\t')
    expect(logic.sniffDelimiter('a|b|c\n1|2|3')).toBe('|')
  })

  it('prefers the one that splits every line the same way, over commas in Dutch decimals', () => {
    expect(logic.sniffDelimiter('naam;bedrag;btw\nThee;1,50;0,09\nKoffie;2,25;0,14\nKoek;1;0,06')).toBe(';')
  })

  it('ignores separators inside quotes, a byte order mark and blank lines', () => {
    expect(logic.sniffDelimiter('﻿name;note\n"Ann";"one, two, three"\n\n"Bob";"four, five"')).toBe(';')
  })

  it('reads one column as commas', () => {
    expect(logic.sniffDelimiter('name\nAnn\nBob')).toBe(',')
    expect(logic.sniffDelimiter('')).toBe(',')
  })
})

describe('parseCsv (RFC 4180)', () => {
  it('reads quoted fields, doubled quotes, CRLF and line breaks inside quotes', () => {
    const csv = 'name,note\r\n"Smith, Ann","She said ""hi"""\r\nBob,"two\r\nlines"\r\n'
    expect(logic.parseCsv(csv)).toEqual({ rows: [['name', 'note'], ['Smith, Ann', 'She said "hi"'], ['Bob', 'two\r\nlines']], delimiter: ',', error: null })
  })

  it('reads LF and lone CR line ends', () => {
    expect(logic.parseCsv('a,b\n1,2').rows).toEqual([['a', 'b'], ['1', '2']])
    expect(logic.parseCsv('a,b\r1,2\r').rows).toEqual([['a', 'b'], ['1', '2']])
  })

  it('keeps empty fields, a trailing separator and leading spaces, and adds no row for a final line end', () => {
    expect(logic.parseCsv('a,,c\n,b,\n x , y').rows).toEqual([['a', '', 'c'], ['', 'b', ''], [' x ', ' y']])
    expect(logic.parseCsv('a,b,').rows).toEqual([['a', 'b', '']])
    expect(logic.parseCsv('a,b\n\n').rows).toEqual([['a', 'b']])
  })

  it('skips blank lines', () => {
    expect(logic.parseCsv('a,b\n\n1,2\r\n\r\n3,4').rows).toEqual([['a', 'b'], ['1', '2'], ['3', '4']])
  })

  it('strips a byte order mark', () => {
    expect(logic.parseCsv('﻿id,name\n1,Ann').rows[0]).toEqual(['id', 'name'])
  })

  it('is lenient where files often are: stray quotes stay, and text after a closing quote joins the field', () => {
    expect(logic.parseCsv('5" screen,ok').rows).toEqual([['5" screen', 'ok']])
    expect(logic.parseCsv('"abc"def,x').rows).toEqual([['abcdef', 'x']])
  })

  it('reports a quote that never closes, with its line and column', () => {
    const r = logic.parseCsv('a,b\n1,"open\n2,3\n')
    expect(r.error).toMatchObject({ reason: 'quote', line: 2, column: 3 })
  })

  it('uses the separator it is given', () => {
    expect(logic.parseCsv('a;b,c', { delimiter: ';' }).rows).toEqual([['a', 'b,c']])
    expect(logic.parseCsv('a\tb\n1\t2', { delimiter: '\t' }).delimiter).toBe('\t')
  })

  it('reads nothing as no rows', () => {
    expect(logic.parseCsv('').rows).toEqual([])
  })

  it('reports progress as it goes', () => {
    const seen: number[] = []
    const csv = 'a,b\n' + '1,2\n'.repeat(5000)
    logic.parseCsv(csv, { onProgress: (p) => seen.push(p), progressEvery: 4096 })
    expect(seen.length).toBeGreaterThan(3)
    expect(seen.every((p, i) => p > 0 && p <= 1 && (i === 0 || p > (seen[i - 1] ?? 0)))).toBe(true)
  })
})

describe('writing CSV', () => {
  it('quotes a cell only when it holds the separator, a quote or a line break', () => {
    expect(logic.csvCell('plain')).toBe('plain')
    expect(logic.csvCell('a,b')).toBe('"a,b"')
    expect(logic.csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(logic.csvCell('two\nlines')).toBe('"two\nlines"')
    expect(logic.csvCell('cr\rhere')).toBe('"cr\rhere"')
    expect(logic.csvCell('a;b', ';')).toBe('"a;b"')
    expect(logic.csvCell('a,b', ';')).toBe('a,b')
    expect(logic.csvCell(null)).toBe('')
    expect(logic.csvCell(12)).toBe('12')
  })

  it('guards against CSV injection, leaving plain numbers alone', () => {
    expect(logic.guardFormula('=SUM(A1:A9)')).toBe("'=SUM(A1:A9)")
    expect(logic.guardFormula('+31 6 12345678')).toBe("'+31 6 12345678")
    expect(logic.guardFormula('-2+3')).toBe("'-2+3")
    expect(logic.guardFormula('@cmd')).toBe("'@cmd")
    expect(logic.guardFormula('\t=1')).toBe("'\t=1")
    expect(logic.guardFormula('-12.5')).toBe('-12.5')
    expect(logic.guardFormula('+5')).toBe('+5')
    expect(logic.guardFormula('-1,5')).toBe('-1,5')
    expect(logic.guardFormula('-1e3')).toBe('-1e3')
    expect(logic.guardFormula('-')).toBe('-')
    expect(logic.guardFormula('a=b')).toBe('a=b')
    expect(logic.csvCell('=1+1,2', ',', true)).toBe('"\'=1+1,2"')
  })

  it('writes in chunks that join to the whole, in the order asked, with or without a header and byte order mark', () => {
    const names = ['id', 'name']
    const rows = Array.from({ length: 12 }, (_, i) => [String(i), `n${i}`])
    const whole = all(logic.csvChunks(names, rows, { chunk: 5 }))
    expect([...logic.csvChunks(names, rows, { chunk: 5 })].length).toBe(3)
    expect(whole).toBe(all(logic.csvChunks(names, rows, { chunk: 1000 })))
    expect(whole.split('\r\n')[0]).toBe('id,name')
    expect(whole.endsWith('11,n11\r\n')).toBe(true)
    expect(all(logic.csvChunks(names, rows, { order: new Uint32Array([2, 0]), header: false }))).toBe('2,n2\r\n0,n0\r\n')
    expect(all(logic.csvChunks(names, [], { bom: true }))).toBe('﻿id,name\r\n')
    expect(all(logic.csvChunks(['a', 'b'], [['1', 'x\ty']], { delimiter: '\t' }))).toBe('a\tb\r\n1\t"x\ty"\r\n')
  })

  it('round-trips awkward cells through parseCsv', () => {
    const rows = [
      ['id', 'text', 'empty'],
      ['1', 'comma, inside', ''],
      ['2', 'quote " inside', ''],
      ['3', 'line\nbreak and\r\nCRLF', ''],
      ['4', '  spaces  ', ''],
      ['5', 'émoji 😀 and ñ', 'x'],
    ]
    expect(logic.parseCsv(logic.toCsv(rows)).rows).toEqual(rows)
    expect(logic.parseCsv(logic.toCsv(rows, { delimiter: ';' }), { delimiter: ';' }).rows).toEqual(rows)
  })
})

describe('what a column holds', () => {
  it('reads numbers with a decimal point, and with thousands separators', () => {
    expect(logic.parseNumber('1234.5')).toBe(1234.5)
    expect(logic.parseNumber(' -1e3 ')).toBe(-1000)
    expect(logic.parseNumber('.5')).toBe(0.5)
    expect(logic.parseNumber('0.25')).toBe(0.25)
    expect(logic.parseNumber('1,234,567.89')).toBe(1234567.89)
    expect(logic.parseNumber('+7')).toBe(7)
    expect(logic.parseNumber('0')).toBe(0)
  })

  it('reads numbers with a decimal comma', () => {
    expect(logic.parseNumber('1234,5', 'comma')).toBe(1234.5)
    expect(logic.parseNumber('1.234,5', 'comma')).toBe(1234.5)
    expect(logic.parseNumber('-0,75', 'comma')).toBe(-0.75)
    expect(logic.parseNumber('1.5', 'comma')).toBeNaN()
  })

  it('leaves codes, words and blanks as not a number', () => {
    for (const v of ['007', '01234', '', '  ', 'abc', '1.2.3', '1,5', '12a', 'Infinity', 'NaN', '0x10']) expect(logic.parseNumber(v)).toBeNaN()
  })

  it('reads ISO dates and times, year-first slashes and day-first dashes and dots', () => {
    expect(logic.parseDate('2024-05-31')).toBe(Date.UTC(2024, 4, 31))
    expect(logic.parseDate('2024-05-31T14:30:00Z')).toBe(Date.UTC(2024, 4, 31, 14, 30))
    expect(logic.parseDate('2024-05-31 14:30')).toBe(Date.UTC(2024, 4, 31, 14, 30))
    expect(logic.parseDate('2024-05-31T14:30:00.250+02:00')).toBe(Date.UTC(2024, 4, 31, 12, 30, 0, 250))
    expect(logic.parseDate('2024/5/6')).toBe(Date.UTC(2024, 4, 6))
    expect(logic.parseDate('31-12-2024')).toBe(Date.UTC(2024, 11, 31))
    expect(logic.parseDate('31.12.2024')).toBe(Date.UTC(2024, 11, 31))
    expect(logic.parseDate('2024-02-29')).toBe(Date.UTC(2024, 1, 29))
  })

  it('refuses days that don’t exist and dates that mean different days in different countries', () => {
    for (const v of ['2023-02-29', '2024-04-31', '2024-13-01', '2024-00-10', '05/06/2024', 'yesterday', '2024', '2024-05-31T25:00']) expect(logic.parseDate(v)).toBeNaN()
  })

  it('reads true and false in English and Dutch', () => {
    expect(['true', 'FALSE', 'Yes', 'no', 'ja', 'Nee', 'WAAR', 'onwaar'].map((v) => logic.parseBoolean(v))).toEqual([true, false, true, false, true, false, true, false])
    expect(logic.parseBoolean('maybe')).toBeNull()
    expect(logic.parseBoolean('1')).toBeNull()
  })

  it('works out a column’s type from all of its values, blanks aside', () => {
    expect(logic.inferColumnType(['1', '2.5', '', '-3'])).toEqual({ type: 'number', numberFormat: 'dot' })
    expect(logic.inferColumnType(['1,5', '2', '1.250,75'])).toEqual({ type: 'number', numberFormat: 'comma' })
    expect(logic.inferColumnType(['2024-01-01', '', '31-12-2024'])).toEqual({ type: 'date', numberFormat: null })
    expect(logic.inferColumnType(['true', 'False', 'yes'])).toEqual({ type: 'boolean', numberFormat: null })
    expect(logic.inferColumnType(['0', '1', '1'])).toEqual({ type: 'number', numberFormat: 'dot' })
    expect(logic.inferColumnType(['1', 'two'])).toEqual({ type: 'text', numberFormat: null })
    expect(logic.inferColumnType(['', '  '])).toEqual({ type: 'text', numberFormat: null })
  })

  it('keeps codes with a leading zero and long IDs as text', () => {
    expect(logic.inferColumnType(['1012', '0123', '3511']).type).toBe('text')
    expect(logic.inferColumnType(['1234567890123456', '1234567890123457']).type).toBe('text')
  })

  it('counts filled, empty and unique cells, and sums numbers without drift', () => {
    const stats = logic.columnStats(['0.1', '0.1', '', '0.1', '0.1', '0.1', '0.1', '0.1', '0.1', '0.1', '0.1', ' '], 'number')
    expect(stats).toMatchObject({ count: 10, empty: 2, unique: 1, uniqueCapped: false, min: 0.1, max: 0.1, sum: 1, mean: 0.1 })
    expect(logic.columnStats(['3', '-1', '10'], 'number')).toMatchObject({ min: -1, max: 10, sum: 12, mean: 4 })
    expect(logic.columnStats(['1,5', '2,5'], 'number', { numberFormat: 'comma' })).toMatchObject({ sum: 4, mean: 2 })
  })

  it('caps the unique count', () => {
    const values = Array.from({ length: 50 }, (_, i) => `v${i}`)
    expect(logic.columnStats(values, 'text', { uniqueCap: 10 })).toMatchObject({ count: 50, unique: 10, uniqueCapped: true })
  })

  it('gives dates’ earliest and latest as written, and counts true and false', () => {
    expect(logic.columnStats(['2024-03-01', '31-12-2023', '2024-01-15'], 'date')).toMatchObject({ min: '31-12-2023', max: '2024-03-01' })
    expect(logic.columnStats(['yes', 'no', 'yes', ''], 'boolean')).toMatchObject({ trues: 2, falses: 1, empty: 1 })
  })
})

describe('header and column names', () => {
  it('takes a first row of distinct words as the header', () => {
    expect(logic.looksLikeHeader([['id', 'name'], ['1', 'Ann']])).toBe(true)
    expect(logic.looksLikeHeader([['name', 'city'], ['Ann', 'Delft']])).toBe(true)
    expect(logic.looksLikeHeader([['1', 'Ann'], ['2', 'Bob']])).toBe(false)
    expect(logic.looksLikeHeader([['name', ''], ['Ann', 'x']])).toBe(false)
    expect(logic.looksLikeHeader([['a', 'a'], ['1', '2']])).toBe(false)
    expect(logic.looksLikeHeader([['2024-01-01', 'x']])).toBe(false)
    expect(logic.looksLikeHeader([])).toBe(false)
  })

  it('names unnamed columns and makes every name distinct', () => {
    expect(logic.columnNames(['id', '', 'id', 'id'], 5)).toEqual(['id', 'Column 2', 'id_2', 'id_3', 'Column 5'])
    expect(logic.columnNames([], 2, 'Kolom {n}')).toEqual(['Kolom 1', 'Kolom 2'])
  })

  it('builds columns from ragged rows, counting the rows that differ', () => {
    const table = logic.buildTable(['a', 'b'], [['1', 'x'], ['2'], ['3', 'y', 'extra']])
    expect(table.columns.map((c) => c.name)).toEqual(['a', 'b', 'Column 3'])
    expect(table.columns.map((c) => c.type)).toEqual(['number', 'text', 'text'])
    expect(table.ragged).toBe(2)
    expect(table.columns[1]?.stats).toMatchObject({ count: 2, empty: 1 })
  })
})

describe('JSON', () => {
  it('parses JSON and says where it goes wrong, with line and column', () => {
    expect(logic.parseJson('﻿{"a": [1, 2]}')).toEqual({ value: { a: [1, 2] } })
    const cases: Array<[string, string, number, number]> = [
      ['{\n  "a": 1,\n  "b": [1, 2,]\n}', 'trailing-comma', 3, 14],
      ['{"a": 1,}', 'trailing-comma', 1, 9],
      ["{'a': 1}", 'single-quote', 1, 2],
      ['{a: 1}', 'key', 1, 2],
      ['[1 2]', 'comma', 1, 4],
      ['{"a" 1}', 'colon', 1, 6],
      ['{"a": "text', 'string', 1, 7],
      ['{"a": [1, 2', 'end', 1, 12],
      ['{"a": 1} x', 'after', 1, 10],
      ['["\\x"]', 'escape', 1, 3],
      ['["tab\there"]', 'control', 1, 6],
      ['[01]', 'number', 1, 3],
      ['[1.]', 'number', 1, 3],
      ['[NaN]', 'char', 1, 2],
      ['', 'end', 1, 1],
    ]
    for (const [text, reason, line, column] of cases) {
      const { error } = logic.parseJson(text)
      expect({ text, reason: error?.reason, line: error?.line, column: error?.column }).toEqual({ text, reason, line, column })
    }
  })

  it('agrees with JSON.parse about what is valid, on many broken variants', () => {
    const samples = ['{"a":[1,2,{"b":null}],"c":"x\\ny \\u00e9","d":-0.5e-3,"e":true,"f":false,"g":{}}', '[[],[{}],"\\"",0,1E+2,-0]', '"just text"']
    const inserts = [',', '"', '}', ']', '{', '[', ' ', '1', "'", ':', '\\', '\n', 'x', '.', '-']
    let checked = 0
    for (const sample of samples) {
      expect(logic.locateJsonError(sample)).toBeNull()
      for (let i = 0; i <= sample.length; i++) {
        const variants = [sample.slice(0, i) + sample.slice(i + 1), ...inserts.map((c) => sample.slice(0, i) + c + sample.slice(i))]
        for (const v of variants) {
          expect({ v, valid: logic.locateJsonError(v) === null }).toEqual({ v, valid: parses(v) })
          checked++
        }
      }
    }
    expect(checked).toBeGreaterThan(1000)
  })

  it('handles very deep nesting without running out of stack', () => {
    const deep = '['.repeat(20000) + ']'.repeat(20000)
    expect(logic.locateJsonError(deep)).toBeNull()
    expect(logic.locateJsonError('['.repeat(20000))).toEqual({ reason: 'end', offset: 20000 })
  })

  it('parses JSON Lines, skipping blank lines, and says which line is wrong', () => {
    expect(logic.parseJsonLines('{"a":1}\r\n\r\n{"a":2}\n[3]\n')).toEqual({ values: [{ a: 1 }, { a: 2 }, [3]] })
    const r = logic.parseJsonLines('{"a":1}\n{"a":2}\n{"a" 3}\n{"a":4}')
    expect(r.values).toEqual([{ a: 1 }, { a: 2 }])
    expect(r.error).toMatchObject({ reason: 'colon', line: 3, column: 6 })
  })

  it('turns values into cells', () => {
    expect(['x', 1.5, true, null, undefined, [1, 'a'], { b: 1 }].map((v) => logic.cellText(v))).toEqual(['x', '1.5', 'true', '', '', '[1,"a"]', '{"b":1}'])
  })

  it('flattens nested objects to dotted names, keeping lists whole and the object’s order', () => {
    expect(logic.flattenObject({ b: 1, a: { y: 'x', z: { deep: true } }, '2': 'two', list: [1, 2], none: null, empty: {} })).toEqual([
      ['2', 'two'],
      ['b', '1'],
      ['a.y', 'x'],
      ['a.z.deep', 'true'],
      ['list', '[1,2]'],
      ['none', ''],
      ['empty', '{}'],
    ])
  })

  it('makes a table of a list of records, with a column for every name any of them has', () => {
    expect(logic.jsonToTable([{ id: 1, name: 'Ann' }, { id: 2, city: { name: 'Delft' } }])).toEqual({
      names: ['id', 'name', 'city.name'],
      rows: [
        ['1', 'Ann', ''],
        ['2', '', 'Delft'],
      ],
      header: true,
      shape: 'objects',
    })
  })

  it('makes a table of a list of lists, and of a list of plain values', () => {
    expect(logic.jsonToTable([['id', 'name'], [1, 'Ann']])).toEqual({ names: ['id', 'name'], rows: [['1', 'Ann']], header: true, shape: 'arrays' })
    expect(logic.jsonToTable([[1, 2], [3, 4]])).toMatchObject({ names: [], rows: [['1', '2'], ['3', '4']], header: false })
    expect(logic.jsonToTable(['a', 2, null])).toEqual({ names: ['value'], rows: [['a'], ['2'], ['']], header: true, shape: 'values' })
  })

  it('leaves what isn’t a table to the tree', () => {
    expect(logic.jsonToTable({ a: 1 })).toBeNull()
    expect(logic.jsonToTable([])).toBeNull()
    expect(logic.jsonToTable([{ a: 1 }, 2])).toBeNull()
    expect(logic.jsonToTable([[{ a: 1 }]])).toBeNull()
    expect(logic.jsonToTable([{ a: 1, b: 2, c: 3 }], { maxColumns: 2 })).toBeNull()
  })

  it('finds lists of records inside a document, biggest first', () => {
    const doc = { meta: { total: 3 }, data: [{ a: 1 }, { a: 2 }], result: { items: [{ b: 1 }, { b: 2 }, { b: 3 }] }, tags: ['x'], empty: [] }
    expect(logic.findTables(doc)).toEqual([
      { path: ['result', 'items'], count: 3 },
      { path: ['data'], count: 2 },
    ])
    expect(logic.findTables([{ a: 1 }])).toEqual([])
    expect(logic.valueAtPath(doc, ['result', 'items', 1, 'b'])).toBe(2)
    expect(logic.valueAtPath(doc, ['nothing', 'here'])).toBeUndefined()
  })
})

describe('analyse', () => {
  it('reads a CSV file as a table with typed columns', () => {
    const r = logic.analyse('﻿id;name;price;when;paid\r\n1;Thee;1,50;2024-01-02;ja\r\n2;Koffie;2,25;2024-02-03;nee\r\n', { name: 'orders.csv' })
    expect(r).toMatchObject({ kind: 'table', format: 'csv', delimiter: ';', header: true, ragged: 0 })
    expect(r.columns.map((c) => `${c.name}:${c.type}`)).toEqual(['id:number', 'name:text', 'price:number', 'when:date', 'paid:boolean'])
    expect(r.columns[2]).toMatchObject({ numberFormat: 'comma', stats: { sum: 3.75 } })
    expect(r.rows).toEqual([
      ['1', 'Thee', '1,50', '2024-01-02', 'ja'],
      ['2', 'Koffie', '2,25', '2024-02-03', 'nee'],
    ])
  })

  it('reads the first row as data when told there is no header', () => {
    const r = logic.analyse('a,b\n1,2', { header: false, unnamed: 'Kolom {n}' })
    expect(r.columns.map((c) => c.name)).toEqual(['Kolom 1', 'Kolom 2'])
    expect(r.rows).toEqual([['a', 'b'], ['1', '2']])
    expect(r.header).toBe(false)
  })

  it('reads TSV, and the format it is told', () => {
    expect(logic.analyse('a\tb\n1\t2', { name: 'x.tsv' })).toMatchObject({ kind: 'table', format: 'tsv', delimiter: '\t' })
    expect(logic.analyse('a;b\n1;2', { format: 'csv', delimiter: ',' }).columns.map((c) => c.name)).toEqual(['a;b'])
  })

  it('says when a file is empty', () => {
    expect(logic.analyse('', { name: 'x.csv' }).kind).toBe('empty')
    expect(logic.analyse(' \r\n\t\n', { name: 'x.json' }).kind).toBe('empty')
    expect(logic.analyse('﻿')).toMatchObject({ kind: 'empty' })
  })

  it('gives an error with an excerpt for a file it can’t read', () => {
    const r = logic.analyse('{\n  "a": [1, 2,]\n}', { name: 'x.json' })
    expect(r).toMatchObject({ kind: 'error', format: 'json', error: { reason: 'trailing-comma', line: 2, column: 14 } })
    expect(r.error.excerpt?.text.trim()).toBe('"a": [1, 2,]')
    expect(logic.analyse('a,b\n"x,y', { name: 'x.csv' })).toMatchObject({ kind: 'error', delimiter: ',', error: { reason: 'quote', line: 2, column: 1 } })
  })

  it('shows JSON that isn’t a table as a tree, with the lists inside it', () => {
    const r = logic.analyse('{"meta": {"n": 2}, "rows": [{"a": 1}, {"a": 2}]}', { name: 'x.json' })
    expect(r).toMatchObject({ kind: 'tree', format: 'json', tables: [{ path: ['rows'], count: 2 }] })
    expect(r.value).toEqual({ meta: { n: 2 }, rows: [{ a: 1 }, { a: 2 }] })
  })

  it('shows a list inside a JSON document as the table when given its path', () => {
    const r = logic.analyse('{"meta": {"n": 2}, "rows": [{"a": 1}, {"a": 2}]}', { name: 'x.json', path: ['rows'] })
    expect(r).toMatchObject({ kind: 'table', path: ['rows'], shape: 'objects', rows: [['1'], ['2']] })
  })

  it('reads JSON Lines as a table', () => {
    const r = logic.analyse('{"id":1,"ok":true}\n{"id":2,"ok":false}\n', { name: 'x.jsonl' })
    expect(r).toMatchObject({ kind: 'table', format: 'jsonl', rows: [['1', 'true'], ['2', 'false']] })
    expect(r.columns.map((c) => c.type)).toEqual(['number', 'boolean'])
  })

  it('reports progress from 0 to 1', () => {
    const seen: number[] = []
    logic.analyse('a,b\n' + '1,x\n'.repeat(400_000), { onProgress: (p: number) => seen.push(p) })
    expect(seen.length).toBeGreaterThan(2)
    expect(Math.max(...seen)).toBe(1)
    expect(seen.every((p) => p > 0 && p <= 1)).toBe(true)
  })
})

describe('the engine (what the worker runs)', () => {
  const bytes = (text: string) => new TextEncoder().encode(text)

  it('keeps a JSON table’s document, so saving as JSON keeps its nesting, order and filter', () => {
    const engine = logic.createEngine()
    const r = engine.analyseBytes(bytes('[{"id":1,"tags":["a"],"at":{"x":1}},{"id":2,"tags":[],"at":{"x":2}},{"id":3}]'), { name: 'x.json' })
    expect(r).toMatchObject({ kind: 'table', jsonSource: true, encoding: 'utf-8' })
    expect(r.value).toBeUndefined()
    expect(JSON.parse(engine.exportJson({ order: new Uint32Array([2, 0]) }))).toEqual([{ id: 3 }, { id: 1, tags: ['a'], at: { x: 1 } }])
    expect(engine.exportJson({ order: new Uint32Array([1]), layout: 'lines' })).toBe('{"id":2,"tags":[],"at":{"x":2}}\n')
    expect(engine.exportJson({ layout: 'compact', limit: 1 })).toBe('[{"id":1,"tags":["a"],"at":{"x":1}}]')
    expect(engine.document()).toHaveLength(3)
  })

  it('writes a list inside a document from that list', () => {
    const engine = logic.createEngine()
    engine.analyseBytes(bytes('{"data":[{"a":{"b":1}},{"a":{"b":2}}]}'), { name: 'x.json', path: ['data'] })
    expect(JSON.parse(engine.exportJson({ order: new Uint32Array([1]) }))).toEqual([{ a: { b: 2 } }])
  })

  it('writes a table from lists of lists from its rows instead, and has nothing to write for CSV', () => {
    const engine = logic.createEngine()
    expect(engine.analyseBytes(bytes('[["a","b"],[1,2]]'), { name: 'x.json' }).jsonSource).toBe(false)
    expect(() => engine.exportJson()).toThrow()
    expect(engine.analyseBytes(bytes('a,b\n1,2'), { name: 'x.csv' }).jsonSource).toBeUndefined()
    expect(engine.document()).toBeNull()
  })

  it('leaves a tree’s value in the result', () => {
    const r = logic.createEngine().analyseBytes(bytes('{"a":{"b":[1]}}'), { name: 'x.json' })
    expect(r).toMatchObject({ kind: 'tree', value: { a: { b: [1] } } })
  })
})

describe('sorting', () => {
  it('compares cells by their column’s type, blanks last', () => {
    const num = logic.compareCells('number')
    expect(['10', '', '9', '-1', 'x', '2.5'].sort(num)).toEqual(['-1', '2.5', '9', '10', '', 'x'])
    const text = logic.compareCells('text', { lang: 'en' })
    expect(['item 10', 'Item 2', '', 'apple', 'Éclair', 'banana'].sort(text)).toEqual(['apple', 'banana', 'Éclair', 'Item 2', 'item 10', ''])
    expect(text('abc', 'ABC')).toBe(0)
    const dates = logic.compareCells('date')
    expect(['2024-03-01', '31-12-2023', '2024-01-15'].sort(dates)).toEqual(['31-12-2023', '2024-01-15', '2024-03-01'])
    expect(['true', 'false', ''].sort(logic.compareCells('boolean'))).toEqual(['false', 'true', ''])
    expect(['1,5', '10', '2,25'].sort(logic.compareCells('number', { numberFormat: 'comma' }))).toEqual(['1,5', '2,25', '10'])
  })

  it('sorts a column once: smallest first, ties and blanks in row order, blanks last', () => {
    const values = ['3', '', '1', '3', 'oops', '2', '1']
    const sorted = logic.sortColumn(values, 'number')
    expect(ids(sorted.order)).toEqual([2, 6, 5, 0, 3, 1, 4])
    expect(sorted.filled).toBe(5)
    expect([...sorted.rank]).toEqual([0, 0, 1, 2, 2])
  })

  it('turns a sort around without sorting again, keeping ties in row order and blanks last', () => {
    const sorted = logic.sortColumn(['3', '', '1', '3', 'oops', '2', '1'], 'number')
    expect(ids(logic.directedOrder(sorted, 'desc'))).toEqual([0, 3, 5, 2, 6, 1, 4])
    expect(logic.directedOrder(sorted, 'asc')).toBe(sorted.order)
  })

  it('sorts text in the person’s language, ignoring case and accents for ties', () => {
    const sorted = logic.sortColumn(['b', 'A', 'a', '', 'item 10', 'item 9'], 'text', { lang: 'en' })
    expect(ids(sorted.order)).toEqual([1, 2, 0, 5, 4, 3])
    expect(ids(logic.directedOrder(sorted, 'desc'))).toEqual([4, 5, 0, 1, 2, 3])
  })

  it('gives the same order as a stable sort with the comparator, on random data', () => {
    let seed = 7
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    for (const type of ['number', 'date', 'text', 'boolean']) {
      const values = Array.from({ length: 500 }, () => {
        const r = random()
        if (r < 0.1) return ''
        if (type === 'number') return String(Math.floor(random() * 40) - 20)
        if (type === 'date') return `2024-0${1 + Math.floor(random() * 9)}-1${Math.floor(random() * 9)}`
        if (type === 'boolean') return random() < 0.5 ? 'true' : 'false'
        return ['pear', 'Apple', 'apple', 'fig', 'item 2', 'item 10'][Math.floor(random() * 6)] ?? ''
      })
      const compare = logic.compareCells(type, { lang: 'en' })
      const expected = values.map((_, i) => i).sort((a, b) => compare(values[a] ?? '', values[b] ?? '') || a - b)
      expect(ids(logic.sortColumn(values, type, { lang: 'en' }).order)).toEqual(expected)
    }
  })

  it('has sort keys for typed cells', () => {
    expect(logic.sortKey('1,5', 'number', 'comma')).toBe(1.5)
    expect(logic.sortKey('no', 'boolean')).toBe(0)
    expect(logic.sortKey('', 'number')).toBeNaN()
    expect(logic.sortKey('x', 'text')).toBeNaN()
  })
})

describe('filtering', () => {
  const rows = [
    ['1', 'Ann', 'Delft'],
    ['2', 'Bob', 'Utrecht'],
    ['3', 'Annet', 'Gent'],
    ['4', 'Cem', 'Annecy'],
  ]

  it('finds rows holding the text in any cell, ignoring case', () => {
    expect(logic.filterMask(rows, 'ANN')).toEqual({ mask: new Uint8Array([1, 0, 1, 1]), count: 3 })
    expect(logic.filterMask(rows, '  ')).toEqual({ mask: new Uint8Array([1, 1, 1, 1]), count: 4 })
  })

  it('looks in one column when asked', () => {
    expect(logic.filterMask(rows, 'ann', { column: 1 }).count).toBe(2)
    expect(logic.filterMask(rows, 'ann', { column: 2 }).count).toBe(1)
  })

  it('narrows from the last result to the same answer', () => {
    const first = logic.filterMask(rows, 'an')
    expect(logic.filterMask(rows, 'anne', { previous: first.mask })).toEqual(logic.filterMask(rows, 'anne'))
  })

  it('keeps the rows the mask keeps, in the order given', () => {
    const mask = new Uint8Array([1, 0, 1, 1])
    expect(ids(logic.applyMask(new Uint32Array([3, 2, 1, 0]), mask))).toEqual([3, 2, 0])
    expect(ids(logic.applyMask(null, mask))).toEqual([0, 2, 3])
    expect(ids(logic.applyMask(null, null, 3))).toEqual([0, 1, 2])
    const order = new Uint32Array([1, 0])
    expect(logic.applyMask(order, null)).toBe(order)
  })
})

describe('the grid’s window on the rows', () => {
  it('draws the rows in view and a few either side', () => {
    expect(logic.virtualWindow({ scrollTop: 0, viewport: 300, rowHeight: 30, count: 200_000, buffer: 5 })).toEqual({ height: 6_000_000, first: 0, last: 15, offset: 0 })
    expect(logic.virtualWindow({ scrollTop: 3000, viewport: 300, rowHeight: 30, count: 200_000, buffer: 5 })).toEqual({ height: 6_000_000, first: 95, last: 115, offset: 0 })
    const end = logic.virtualWindow({ scrollTop: 6_000_000, viewport: 300, rowHeight: 30, count: 200_000, buffer: 5 })
    expect(end.last).toBe(200_000)
    expect(logic.virtualWindow({ scrollTop: 0, viewport: 300, rowHeight: 30, count: 0 })).toEqual({ height: 0, first: 0, last: 0, offset: 0 })
  })

  it('scales the scroll range for more rows than a page can be tall, reaching the last row', () => {
    const input = { viewport: 600, rowHeight: 30, count: 2_000_000, buffer: 4 }
    const top = logic.virtualWindow({ ...input, scrollTop: 0 })
    expect(top.height).toBe(logic.MAX_SCROLL_HEIGHT)
    expect(top.first).toBe(0)
    const maxScroll = top.height - input.viewport
    const end = logic.virtualWindow({ ...input, scrollTop: maxScroll })
    expect(end.last).toBe(input.count)
    // The last row sits at the bottom of the scrolling area.
    expect(end.offset + (input.count - 1) * input.rowHeight).toBeCloseTo(top.height - input.rowHeight, 3)
    const middle = logic.virtualWindow({ ...input, scrollTop: maxScroll / 2 })
    expect(middle.first).toBeGreaterThan(900_000)
    expect(middle.last).toBeLessThan(1_100_000)
  })

  it('scrolls just enough to show a row', () => {
    const input = { scrollTop: 3000, viewport: 300, rowHeight: 30, count: 1000 }
    expect(logic.scrollTopFor(105, input)).toBe(3000)
    expect(logic.scrollTopFor(99, input)).toBe(2970)
    expect(logic.scrollTopFor(110, input)).toBe(3000 + 30)
    expect(logic.scrollTopFor(0, input)).toBe(0)
    expect(logic.scrollTopFor(999, input)).toBe(999 * 30 + 30 - 300)
  })

  it('shows the row it scrolled to when the range is scaled', () => {
    const input = { viewport: 600, rowHeight: 30, count: 2_000_000 }
    for (const index of [0, 1, 777_777, 1_500_000, 1_999_999]) {
      const scrollTop = logic.scrollTopFor(index, { ...input, scrollTop: 0 })
      const win = logic.virtualWindow({ ...input, scrollTop, buffer: 0 })
      const rowTop = win.offset + index * input.rowHeight - scrollTop
      expect(rowTop).toBeGreaterThanOrEqual(-0.01)
      expect(rowTop + input.rowHeight).toBeLessThanOrEqual(input.viewport + 0.01)
    }
  })

  it('sizes columns from their names and cells, within bounds', () => {
    const widths = logic.columnWidths([{ name: 'id' }, { name: 'a long column name here' }, { name: 'text' }], [['1', 'x', 'y'.repeat(500)]])
    expect(widths[0]).toBe(72)
    expect(widths[1]).toBeGreaterThan(150)
    expect(widths[2]).toBe(360)
  })
})

describe('writing out', () => {
  const columns = [
    { name: 'id', type: 'number', numberFormat: 'dot' },
    { name: 'price', type: 'number', numberFormat: 'comma' },
    { name: 'paid', type: 'boolean', numberFormat: null },
    { name: 'note', type: 'text', numberFormat: null },
  ]
  const table = {
    columns,
    rows: [
      ['1', '1,50', 'ja', '=cmd'],
      ['2', '', 'nee', 'two\nlines'],
    ],
  }

  it('writes a table as CSV and TSV, guarded when asked', () => {
    expect(all(logic.tableChunks(table, { target: 'csv' }))).toBe('id,price,paid,note\r\n1,"1,50",ja,=cmd\r\n2,,nee,"two\nlines"\r\n')
    expect(all(logic.tableChunks(table, { target: 'csv', delimiter: ';', guard: true, order: new Uint32Array([0]) }))).toBe("id;price;paid;note\r\n1;1,50;ja;'=cmd\r\n")
    expect(all(logic.tableChunks(table, { target: 'tsv', order: new Uint32Array([0]) }))).toBe('id\tprice\tpaid\tnote\r\n1\t1,50\tja\t=cmd\r\n')
    expect(all(logic.tableChunks({ ...table, header: false }, { target: 'csv', header: false, order: new Uint32Array([0]) }))).toBe('1,"1,50",ja,=cmd\r\n')
  })

  it('writes a table as JSON, as text or typed, and as JSON Lines', () => {
    expect(JSON.parse(all(logic.tableChunks(table, { target: 'json' })))).toEqual([
      { id: '1', price: '1,50', paid: 'ja', note: '=cmd' },
      { id: '2', price: '', paid: 'nee', note: 'two\nlines' },
    ])
    expect(JSON.parse(all(logic.tableChunks(table, { target: 'json', typed: true, layout: 'compact' })))).toEqual([
      { id: 1, price: 1.5, paid: true, note: '=cmd' },
      { id: 2, price: null, paid: false, note: 'two\nlines' },
    ])
    expect(all(logic.tableChunks(table, { target: 'jsonl', typed: true, order: new Uint32Array([1]) }))).toBe('{"id":2,"price":null,"paid":false,"note":"two\\nlines"}\n')
  })

  it('types cells that fit their column and keeps the rest as written', () => {
    expect(logic.typedValue('1.234,5', { type: 'number', numberFormat: 'comma' })).toBe(1234.5)
    expect(logic.typedValue('n/a', { type: 'number', numberFormat: 'dot' })).toBe('n/a')
    expect(logic.typedValue('  ', { type: 'text', numberFormat: null })).toBeNull()
    expect(logic.typedValue('007', { type: 'text', numberFormat: null })).toBe('007')
  })

  it('keeps a column called __proto__ as a plain key', () => {
    const row = logic.rowObject([{ name: '__proto__', type: 'text', numberFormat: null }], ['x'])
    expect(Object.getOwnPropertyNames(row)).toEqual(['__proto__'])
    expect(Object.getPrototypeOf(row)).toBe(Object.prototype)
    expect(JSON.stringify(row)).toBe('{"__proto__":"x"}')
  })

  it('writes JSON exactly as JSON.stringify does, whatever the chunk size', () => {
    const items = [{ a: 1, b: [1, { c: null }] }, 'text', 3, [], {}, { nested: { deep: ['x'] } }]
    for (const chunk of [1, 2, 4, 100]) {
      expect(all(logic.jsonChunks(items.length, (k) => items[k], { layout: 'pretty', chunk }))).toBe(`${JSON.stringify(items, null, 2)}\n`)
      expect(all(logic.jsonChunks(items.length, (k) => items[k], { layout: 'compact', chunk }))).toBe(JSON.stringify(items))
      expect(all(logic.jsonChunks(items.length, (k) => items[k], { layout: 'lines', chunk }))).toBe(`${items.map((v) => JSON.stringify(v)).join('\n')}\n`)
    }
    expect(all(logic.jsonChunks(0, () => null, { layout: 'pretty' }))).toBe('[]\n')
    expect(all(logic.jsonChunks(0, () => null, { layout: 'compact' }))).toBe('[]')
    expect(all(logic.jsonChunks(0, () => null, { layout: 'lines' }))).toBe('')
  })

  it('previews the start of JSON as it would be written', () => {
    const value = { name: 'x', list: [1, 2, { deep: [true, null] }], empty: {}, none: [] }
    expect(logic.jsonPreview(value)).toEqual({ text: JSON.stringify(value, null, 2), complete: true })
    expect(logic.jsonPreview(value, { layout: 'compact' })).toEqual({ text: JSON.stringify(value), complete: true })
    const big = Array.from({ length: 10_000 }, (_, i) => ({ i }))
    const preview = logic.jsonPreview(big, { limit: 300 })
    expect(preview.complete).toBe(false)
    expect(preview.text.length).toBe(300)
    expect(JSON.stringify(big, null, 2).startsWith(preview.text)).toBe(true)
    const lines = logic.jsonPreview([{ a: 1 }, { b: 2 }], { layout: 'lines' })
    expect(lines).toEqual({ text: '{"a":1}\n{"b":2}\n', complete: true })
  })

  it('suggests a file name to save as', () => {
    expect(logic.suggestName('orders.csv', 'json')).toBe('orders.json')
    expect(logic.suggestName('orders.tsv', 'csv')).toBe('orders.csv')
    expect(logic.suggestName('orders.csv', 'csv')).toBe('orders-export.csv')
    expect(logic.suggestName('events.jsonl', 'json')).toBe('events.json')
    expect(logic.suggestName('data.json', 'json', { layout: 'pretty' })).toBe('data.pretty.json')
    expect(logic.suggestName('data.json', 'json', { layout: 'compact' })).toBe('data.min.json')
    expect(logic.suggestName('data.min.json', 'json', { layout: 'pretty' })).toBe('data.pretty.json')
    expect(logic.suggestName('', 'csv')).toBe('data.csv')
    expect(logic.suggestName('a<b>:c?.csv', 'json')).toBe('abc.json')
    expect(logic.suggestName(`${'x'.repeat(300)}.csv`, 'json').length).toBeLessThanOrEqual(200)
  })
})

const PACK = join(__dirname, '..', 'src', 'firstParty', 'featured', 'data-tools')
const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text)
const dataFile = (name: string, size = 100): ServiceFile => ({ name, type: '', size, url: `atelier-pack://data-tools/__atelier/opened/${'0'.repeat(32)}/${name}` })
const ORDERS = 'id;name;price;when;paid;note\r\n1;Thee;1,50;2024-01-02;ja;=cmd\r\n2;Koffie;2,25;2024-02-03;nee;\r\n3;Koek;1;2024-03-01;ja;"two\nlines"\r\n'
const orders = (): Uint8Array => bytesOf(ORDERS)
const API = '{"meta":{"n":2},"data":{"items":[{"id":1,"at":{"x":1}},{"id":2,"at":{"x":2}}]}}'
/** A CSV of `rows` rows: n counts up, word repeats every three. */
const counted = (rows: number, columns = 2): string =>
  [['n', 'word', ...Array.from({ length: columns - 2 }, (_, c) => `c${c}`)].join(','), ...Array.from({ length: rows }, (_, i) => [String(i), ['pear', 'fig', 'plum'][i % 3], ...Array.from({ length: columns - 2 }, () => 'x')].join(','))].join('\n')

describe('reading only the first rows (for the service)', () => {
  it('works out the columns from the first maxRows rows, and counts them all', () => {
    const r = logic.analyse(counted(10), { maxRows: 4 })
    expect(r).toMatchObject({ kind: 'table', totalRows: 10 })
    expect(r.rows).toHaveLength(4)
    expect(r.columns[0]?.stats).toMatchObject({ count: 4, max: 3 })
    const all = logic.analyse(counted(10))
    expect(all.rows).toHaveLength(10)
    expect(all.totalRows).toBe(10)
  })

  it('does the same for JSON and JSON Lines, a list of lists’ header row aside', () => {
    const records = JSON.stringify(Array.from({ length: 10 }, (_, i) => ({ i })))
    expect(logic.analyse(records, { name: 'x.json', maxRows: 3 })).toMatchObject({ totalRows: 10, rows: [['0'], ['1'], ['2']] })
    const lists = JSON.stringify([['a', 'b'], ...Array.from({ length: 6 }, (_, i) => [i, i])])
    const r = logic.analyse(lists, { name: 'x.json', maxRows: 2 })
    expect(r).toMatchObject({ header: true, totalRows: 6, rows: [['0', '0'], ['1', '1']] })
    expect(r.columns.map((c) => c.name)).toEqual(['a', 'b'])
    expect(logic.analyse('{"a":1}\n{"a":2}\n{"a":3}\n', { name: 'x.jsonl', maxRows: 1 })).toMatchObject({ totalRows: 3, rows: [['1']] })
  })

  it('leaves the stats out when asked, keeping the types', () => {
    expect(logic.analyse('a,b\n1,x', { stats: false }).columns.map((c) => [c.type, c.stats])).toEqual([
      ['number', null],
      ['text', null],
    ])
  })
})

describe('files read once (Open with)', () => {
  it('reads once, and gives every later call the same bytes', async () => {
    let reads = 0
    const read = logic.rememberRead(async () => {
      reads++
      return new Uint8Array([1, 2, 3]).buffer
    })
    const [a, b] = await Promise.all([read(), read()])
    const c = await read()
    expect(reads).toBe(1)
    expect(b).toBe(a)
    expect(c).toBe(a)
  })

  it('reads again after a read that failed, so Try again works', async () => {
    let reads = 0
    const read = logic.rememberRead(async () => {
      reads++
      if (reads === 1) throw new Error('404 Not Found')
      return new ArrayBuffer(2)
    })
    await expect(read()).rejects.toThrow('404')
    expect((await read()).byteLength).toBe(2)
    await read()
    expect(reads).toBe(2)
  })

  it('is how the page reads a file it was opened with, whose address doesn’t last', () => {
    const main = readFileSync(join(PACK, 'app', 'main.js'), 'utf8')
    expect(main).toMatch(/const fromOpened = [\s\S]*?read: rememberRead\(async \(\) => \{\s*const res = await fetch\(file\.url\)/)
  })
})

describe('the service: what it is given', () => {
  it('takes the file Atelier hands over, up to 50 MB', () => {
    const file = dataFile('orders.csv', 1234)
    expect(logic.serviceFile({ file })).toEqual(file)
    expect(() => logic.serviceFile({})).toThrow(/\{ "\$file": "<ref>" \}/)
    expect(() => logic.serviceFile({ file: { $file: 'chat:1' } })).toThrow(/\$file/)
    expect(() => logic.serviceFile({ file: dataFile('big.csv', 60 * 1024 * 1024) })).toThrow('big.csv is 60 MB; Data tools reads files up to 50 MB.')
    expect(logic.serviceSizeProblem('x.csv', logic.MAX_BYTES)).toBeNull()
    expect(logic.serviceSizeProblem('', logic.MAX_BYTES + 1)).toMatch(/^The file is 50 MB/)
  })

  it('reads a path into a JSON document as dotted names or a list', () => {
    expect(logic.servicePath('data.items')).toEqual(['data', 'items'])
    expect(logic.servicePath(' data . items ')).toEqual(['data', 'items'])
    expect(logic.servicePath(['result', 'a.b'])).toEqual(['result', 'a.b'])
    expect(logic.servicePath('')).toBeNull()
    expect(logic.servicePath(undefined)).toBeNull()
  })

  it('says what is wrong with a file that doesn’t read, and where', () => {
    expect(() => logic.serviceDescribe(bytesOf('{"a": [1, 2,]}'), dataFile('bad.json'))).toThrow('bad.json doesn’t read as JSON: there is a comma just before a closing bracket, at line 1, column 13. That line reads: {"a": [1, 2,]}')
    expect(() => logic.serviceQuery(bytesOf('a,b\n"open'), dataFile('bad.csv'))).toThrow(/bad\.csv doesn’t read as CSV: a quoted value starts there but never closes, at line 2, column 1/)
    expect(() => logic.serviceDescribe(bytesOf(' \n'), dataFile('blank.csv'))).toThrow('blank.csv is empty: there is no data in it.')
  })

  it('names the lists inside JSON that isn’t a table, to pass as path', () => {
    expect(() => logic.serviceDescribe(bytesOf(API), dataFile('api.json'))).toThrow('api.json is JSON, but not a list of records. Lists of records in it: data.items (2 records). Pass one as path.')
    expect(() => logic.serviceQuery(bytesOf(API), dataFile('api.json'), { path: 'meta' })).toThrow(/There is no list of records at meta in api\.json\. Lists of records in it: data\.items/)
    expect(() => logic.serviceDescribe(bytesOf('{"a":1}'), dataFile('one.json'))).toThrow(/Nothing in it reads as a table/)
  })
})

describe('the service: convert', () => {
  const convert = (to: string, more: Record<string, unknown> = {}, bytes = orders(), name = 'orders.csv') => logic.serviceConvert(bytes, dataFile(name), { to, ...more })

  it('writes a table as JSON, with numbers and true/false as values', () => {
    const made = convert('json')
    expect(made).toMatchObject({ name: 'orders.json', type: 'application/json', from: 'csv', to: 'json', layout: 'pretty', rows: 3, columns: 6 })
    expect(JSON.parse(made.text)).toEqual([
      { id: 1, name: 'Thee', price: 1.5, when: '2024-01-02', paid: true, note: '=cmd' },
      { id: 2, name: 'Koffie', price: 2.25, when: '2024-02-03', paid: false, note: null },
      { id: 3, name: 'Koek', price: 1, when: '2024-03-01', paid: true, note: 'two\nlines' },
    ])
    expect(made.text.startsWith('[\n  {\n')).toBe(true)
    const compact = convert('json', { pretty: false })
    expect(compact).toMatchObject({ name: 'orders.min.json', layout: 'compact' })
    expect(compact.text).toBe(JSON.stringify(JSON.parse(made.text)))
    expect(convert('jsonl')).toMatchObject({ name: 'orders.jsonl', type: 'application/x-ndjson', layout: 'lines' })
    expect(convert('jsonl').text.split('\n')[0]).toBe('{"id":1,"name":"Thee","price":1.5,"when":"2024-01-02","paid":true,"note":"=cmd"}')
  })

  it('writes CSV and TSV with the injection guard on, the cells otherwise as they were', () => {
    const csv = convert('csv')
    expect(csv).toMatchObject({ name: 'orders-export.csv', type: 'text/csv' })
    expect(csv.text).toBe('id,name,price,when,paid,note\r\n1,Thee,"1,50",2024-01-02,ja,\'=cmd\r\n2,Koffie,"2,25",2024-02-03,nee,\r\n3,Koek,1,2024-03-01,ja,"two\nlines"\r\n')
    expect(convert('tsv')).toMatchObject({ name: 'orders.tsv', type: 'text/tab-separated-values' })
    expect(convert('tsv').text.split('\r\n')[1]).toBe("1\tThee\t1,50\t2024-01-02\tja\t'=cmd")
    // A file without a header row gets none.
    expect(convert('csv', {}, bytesOf('Ann,1\nBob,2'), 'people.csv').text).toBe('Ann,1\r\nBob,2\r\n')
  })

  it('writes JSON read from JSON from its own records, keeping their nesting, and a list inside a document by its path', () => {
    const records = '[{"id":1,"tags":["a"],"at":{"x":1}},{"id":2}]'
    expect(JSON.parse(convert('json', {}, bytesOf(records), 'r.json').text)).toEqual(JSON.parse(records))
    expect(convert('jsonl', { path: 'data.items' }, bytesOf(API), 'api.json')).toMatchObject({ text: '{"id":1,"at":{"x":1}}\n{"id":2,"at":{"x":2}}\n', rows: 2 })
    expect(convert('csv', { path: ['data', 'items'] }, bytesOf(API), 'api.json').text).toBe('id,at.x\r\n1,1\r\n2,2\r\n')
  })

  it('writes JSON that isn’t a table again as JSON, and nothing else', () => {
    expect(convert('json', { pretty: false }, bytesOf('{\n  "a": [1, {"b": null}]\n}'), 'doc.json')).toMatchObject({ text: '{"a":[1,{"b":null}]}', name: 'doc.min.json', rows: null, columns: null })
    expect(convert('jsonl', {}, bytesOf('[1, [2], {"c": 3}]'), 'mixed.json')).toMatchObject({ text: '1\n[2]\n{"c":3}\n', rows: 3 })
    expect(() => convert('csv', {}, bytesOf(API), 'api.json')).toThrow(/Pass one as path/)
  })

  it('refuses a format it doesn’t write', () => {
    expect(() => convert('xlsx')).toThrow('to is one of csv, tsv, json or jsonl.')
    expect(() => convert('constructor')).toThrow(/to is one of/)
  })

  it('says when the result is too large to hand back, and what is smaller', () => {
    const over = logic.MAX_BYTES + 1
    expect(logic.serviceOutputProblem(logic.MAX_BYTES, { to: 'json', layout: 'pretty' })).toBeNull()
    expect(logic.serviceOutputProblem(over, { to: 'json', layout: 'pretty' })).toBe('As JSON it comes to 50 MB, more than the 50 MB one file can be. Compact JSON (pretty: false) or JSON Lines is smaller.')
    expect(logic.serviceOutputProblem(over, { to: 'jsonl', layout: 'lines' })).toMatch(/CSV is usually smallest\.$/)
    expect(logic.serviceOutputProblem(over, { to: 'csv', layout: 'pretty' })).toMatch(/one file can be\.$/)
  })
})

describe('the service: describe', () => {
  it('gives the format, the row count and each column’s type and numbers', () => {
    const d = logic.serviceDescribe(orders(), dataFile('orders.csv'))
    expect(d).toMatchObject({ name: 'orders.csv', format: 'csv', delimiter: ';', header: true, rows: 3 })
    expect(d.rowsDescribed).toBeUndefined()
    expect(d.columns).toEqual([
      { name: 'id', type: 'number', filled: 3, empty: 0, unique: 3, min: 1, max: 3, mean: 2, sum: 6 },
      { name: 'name', type: 'text', filled: 3, empty: 0, unique: 3 },
      { name: 'price', type: 'number', filled: 3, empty: 0, unique: 3, decimalComma: true, min: 1, max: 2.25, mean: 1.58333333333, sum: 4.75 },
      { name: 'when', type: 'date', filled: 3, empty: 0, unique: 3, min: '2024-01-02', max: '2024-03-01' },
      { name: 'paid', type: 'boolean', filled: 3, empty: 0, unique: 2, trues: 2, falses: 1 },
      { name: 'note', type: 'text', filled: 2, empty: 1, unique: 2 },
    ])
    expect(d.sample[1]).toEqual({ id: 2, name: 'Koffie', price: 2.25, when: '2024-02-03', paid: false, note: null })
  })

  it('shows the first 5 rows, or as many as asked up to 20', () => {
    const bytes = bytesOf(counted(30))
    expect(logic.serviceDescribe(bytes, dataFile('x.csv')).sample).toHaveLength(5)
    expect(logic.serviceDescribe(bytes, dataFile('x.csv'), { sample: 0 }).sample).toEqual([])
    expect(logic.serviceDescribe(bytes, dataFile('x.csv'), { sample: 99 }).sample).toHaveLength(logic.SERVICE_LIMITS.maxSample)
    expect(logic.serviceDescribe(bytes, dataFile('x.csv'), { sample: 2 }).sample).toEqual([
      { n: 0, word: 'pear' },
      { n: 1, word: 'fig' },
    ])
  })

  it('says how it read the file: the encoding, the list inside a document, ragged rows', () => {
    // café;1 in Windows-1252, as older Excel saves it.
    const cp1252 = new Uint8Array([...bytesOf('name;n\n'), 0x63, 0x61, 0x66, 0xe9, 0x3b, 0x31])
    expect(logic.serviceDescribe(cp1252, dataFile('old.csv'))).toMatchObject({ encoding: 'windows-1252', sample: [{ name: 'café', n: 1 }] })
    expect(logic.serviceDescribe(bytesOf(API), dataFile('api.json'), { path: 'data.items' })).toMatchObject({ format: 'json', path: 'data.items', rows: 2, columns: [{ name: 'id' }, { name: 'at.x' }] })
    expect(logic.serviceDescribe(bytesOf('a,b\n1,2\n3\n'), dataFile('r.csv')).ragged).toBe(1)
  })

  it('works out the columns from the first million rows of a longer file, and says so', () => {
    const rows = logic.SERVICE_LIMITS.rows + 2
    const d = logic.serviceDescribe(bytesOf(`n\n${'7\n'.repeat(rows)}`), dataFile('long.csv'), { sample: 1 })
    expect(d).toMatchObject({ rows, rowsDescribed: logic.SERVICE_LIMITS.rows, columns: [{ name: 'n', type: 'number', filled: logic.SERVICE_LIMITS.rows }], sample: [{ n: 7 }] })
  })

  it('lists at most 200 columns of a wide file, and keeps its answer under the limit', () => {
    const d = logic.serviceDescribe(bytesOf(counted(20, 250).replace(/,x/g, `,${'y'.repeat(4000)}`)), dataFile('wide.csv'), { sample: 20 })
    expect(d.columns).toHaveLength(logic.SERVICE_LIMITS.columns)
    expect(d.columnsTotal).toBe(250)
    expect(JSON.stringify(d).length).toBeLessThanOrEqual(logic.SERVICE_LIMITS.answerChars)
    expect(d.sample.length).toBeGreaterThan(0)
    expect(d.sample.length).toBeLessThan(20)
    expect(String(d.sample[0]?.c0)).toBe(`${'y'.repeat(logic.SERVICE_LIMITS.cellChars)}…`)
  })

  it('marks a unique count it stopped counting', () => {
    const column = { name: 'id', type: 'text', numberFormat: null, stats: { count: 20_000, empty: 0, unique: 10_000, uniqueCapped: true } }
    expect(logic.describeColumn(column)).toEqual({ name: 'id', type: 'text', filled: 20_000, empty: 0, unique: 10_000, uniqueCapped: true })
  })

  it('fits as many items as the room allows, in order', () => {
    const items = [{ a: 1 }, { a: 2 }, { a: 3 }] // 7 characters each, and a comma
    expect(logic.fitItems(items, 100)).toBe(items)
    expect(logic.fitItems(items, 16)).toEqual([{ a: 1 }, { a: 2 }])
    expect(logic.fitItems(items, 7)).toEqual([])
  })
})

describe('the service: query', () => {
  const query = (options: Record<string, unknown>, bytes = orders()) => logic.serviceQuery(bytes, dataFile('orders.csv'), options)

  it('finds rows holding a text in any column, or in one by its name in any case', () => {
    const any = query({ filter: { contains: 'KO' } })
    expect(any).toMatchObject({ name: 'orders.csv', matched: 2, total: 3 })
    expect(any.rows.map((r) => r.name)).toEqual(['Koffie', 'Koek'])
    expect(query({ filter: { column: 'NAME', contains: 'thee' } }).rows).toEqual([{ id: 1, name: 'Thee', price: 1.5, when: '2024-01-02', paid: true, note: '=cmd' }])
    expect(query({ filter: { column: 'note', contains: 'thee' } })).toMatchObject({ rows: [], matched: 0 })
    expect(query({ filter: { contains: '' } }).matched).toBe(3)
  })

  it('sorts by a column’s type, either way, with empty cells last', () => {
    expect(query({ sort: { column: 'price', desc: true } }).rows.map((r) => r.price)).toEqual([2.25, 1.5, 1])
    expect(query({ sort: { column: 'when' } }).rows.map((r) => r.id)).toEqual([1, 2, 3])
    expect(query({ sort: { column: 'note' } }).rows.map((r) => r.note)).toEqual(['=cmd', 'two\nlines', null])
    expect(query({ sort: { column: 'note', desc: true } }).rows.map((r) => r.note)).toEqual(['two\nlines', '=cmd', null])
    expect(query({ filter: { contains: 'ko' }, sort: { column: 'id', desc: true } }).rows.map((r) => r.id)).toEqual([3, 2])
  })

  it('returns 50 rows unless asked for more, and never more than 200', () => {
    const bytes = bytesOf(counted(300))
    expect(query({}, bytes)).toMatchObject({ matched: 300, total: 300 })
    expect(query({}, bytes).rows).toHaveLength(logic.SERVICE_LIMITS.limit)
    expect(query({ limit: 500 }, bytes).rows).toHaveLength(logic.SERVICE_LIMITS.maxLimit)
    expect(query({ limit: 0 }, bytes).rows).toHaveLength(1)
    expect(query({ filter: { column: 'word', contains: 'fig' }, limit: 3 }, bytes).rows).toEqual([
      { n: 1, word: 'fig' },
      { n: 4, word: 'fig' },
      { n: 7, word: 'fig' },
    ])
  })

  it('names the columns there are when asked for one that isn’t', () => {
    expect(() => query({ sort: { column: 'cost' } })).toThrow('sort.column: there is no column "cost". The columns are: id, name, price, when, paid, note.')
    expect(() => query({ filter: { column: 'cost', contains: 'x' } })).toThrow(/^filter\.column: there is no column "cost"/)
    expect(() => query({ filter: { column: 'name' } })).toThrow('filter.contains is the text to look for.')
    expect(() => query({ sort: {} })).toThrow('sort.column is the name of the column to sort by.')
  })

  it('cuts long cells, and returns fewer rows when they wouldn’t fit in one answer', () => {
    const long = 'z'.repeat(2000)
    const bytes = bytesOf(['a,b,c,d,e,f,g,h,i,j', ...Array.from({ length: 200 }, () => Array.from({ length: 10 }, () => long).join(','))].join('\n'))
    const q = query({ limit: 200 }, bytes)
    expect(q.rows.length).toBeGreaterThan(0)
    expect(q.rows.length).toBeLessThan(200)
    expect(q.cut).toBe(`Only ${q.rows.length} of the 200 rows asked for fit in one answer; ask for fewer.`)
    expect(q.rows[0]?.a).toBe(`${'z'.repeat(logic.SERVICE_LIMITS.cellChars)}…`)
    expect(JSON.stringify(q).length).toBeLessThanOrEqual(logic.SERVICE_LIMITS.answerChars)
  })
})

describe('the service in the manifest', () => {
  type Schema = { type?: string; properties: Record<string, Record<string, unknown>>; required: string[]; additionalProperties: boolean }
  const manifest = JSON.parse(readFileSync(join(PACK, 'atelier-pack.json'), 'utf8')) as {
    manifestVersion: number
    uses?: string[]
    contributes: { apps: Array<{ root: string }> }
    provides: Array<{ service: string; description: string; agent: boolean; module: string; methods: Record<string, { description: string; input: Schema }> }>
  }
  const svc = manifest.provides[0]!
  const method = (name: string) => svc.methods[name]!
  const number = (n: number) => n.toLocaleString('en')

  it('is a service the companion can use, answered by a module outside the app’s folder', () => {
    expect(manifest.manifestVersion).toBe(2)
    expect(manifest.provides).toHaveLength(1)
    expect(svc).toMatchObject({ service: 'data-tools', agent: true, module: 'svc/data-tools.js' })
    expect(existsSync(join(PACK, svc.module))).toBe(true)
    expect(svc.module.startsWith(`${manifest.contributes.apps[0]?.root}/`)).toBe(false)
    expect(Object.keys(svc.methods).sort()).toEqual(['convert', 'describe', 'query'])
    expect(manifest.uses).toBeUndefined()
  })

  it('marks the data file as a file, and holds the options to the service’s limits', () => {
    for (const name of Object.keys(svc.methods)) {
      const input = method(name).input
      expect(input.properties.file).toMatchObject({ type: 'object', 'x-atelier-file': true })
      expect(input.required).toContain('file')
      expect(input.additionalProperties).toBe(false)
    }
    expect(method('convert').input.properties.to?.enum).toEqual(Object.keys(logic.SERVICE_TARGETS))
    expect(method('convert').input.required).toEqual(['file', 'to'])
    expect(method('describe').input.properties.sample).toMatchObject({ minimum: 0, maximum: logic.SERVICE_LIMITS.maxSample })
    expect(method('query').input.properties.limit).toMatchObject({ minimum: 1, maximum: logic.SERVICE_LIMITS.maxLimit })
  })

  it('tells a companion what each method does, gives back, and its limits', () => {
    for (const name of Object.keys(svc.methods)) {
      const description = method(name).description
      expect(description).toContain(`${logic.MAX_BYTES / 1024 / 1024} MB`)
      expect(description).toMatch(/Answers \{/)
      expect(description.length).toBeLessThanOrEqual(500)
    }
    for (const name of ['describe', 'query']) expect(method(name).description).toContain(`${number(logic.SERVICE_LIMITS.rows)} rows`)
    expect(method('describe').description).toContain(`unique up to ${number(logic.UNIQUE_CAP)}`)
    expect(method('query').description).toContain(`at most ${logic.SERVICE_LIMITS.maxLimit} per call (default ${logic.SERVICE_LIMITS.limit})`)
    expect(method('convert').description).toContain('formulas')
  })

  it('passes Atelier’s manifest check', () => {
    const check = validatePack(readPackFolder(PACK))
    expect(check.ok ? [] : check.problems).toEqual([])
  })

  it('answers each method with a function, importing the app’s rules by path', () => {
    const source = readFileSync(join(PACK, svc.module), 'utf8')
    const exported = [...source.matchAll(/^export async function (\w+)\(/gm)].map((m) => m[1])
    expect(exported.sort()).toEqual(Object.keys(svc.methods).sort())
    const imports = [...source.matchAll(/^import \{([^}]+)\} from '([^']+)'/gm)]
    // The tool host has no import map: only paths in the pack's origin resolve.
    expect(imports.map((m) => m[2])).toEqual(['/app/logic.js'])
    for (const name of (imports[0]?.[1] ?? '').split(',').map((n) => n.trim()).filter(Boolean)) expect({ name, exported: typeof (logic as Record<string, unknown>)[name] }).toEqual({ name, exported: 'function' })
  })
})

describe('words', () => {
  const app = join(__dirname, '..', 'src', 'firstParty', 'featured', 'data-tools', 'app')
  const nl = i18n.TABLES.nl ?? {}
  // Format names read the same in Dutch.
  const SAME = new Set(['CSV', 'TSV', 'JSON', 'JSON Lines'])
  const unescape = (s: string) => s.replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c))

  /** Every English text the page shows: data-t in the HTML, t('…') in the scripts, and the tables of words main.js passes to t. */
  function texts(): string[] {
    const out = new Set<string>()
    const html = readFileSync(join(app, 'index.html'), 'utf8')
    for (const m of html.matchAll(/<\w+[^>]*\sdata-t(?=[\s>])[^>]*>([^<]*)</g)) out.add((m[1] ?? '').trim())
    for (const m of html.matchAll(/aria-label="([^"]*)"[^>]*data-t-label/g)) out.add(m[1] ?? '')
    for (const m of html.matchAll(/placeholder="([^"]*)"[^>]*data-t-placeholder/g)) out.add(m[1] ?? '')
    for (const file of ['main.js', 'grid.js', 'tree.js', 'columns.js', 'convert.js']) {
      const source = readFileSync(join(app, file), 'utf8')
      for (const m of source.matchAll(/\bt\(\s*(?:[^'()]*?\?\s*)?'((?:[^'\\]|\\.)*)'(?:\s*:\s*'((?:[^'\\]|\\.)*)')?/g)) {
        out.add(unescape(m[1] ?? ''))
        if (m[2]) out.add(unescape(m[2]))
      }
      for (const name of ['REASONS', 'DIRECTIONS', 'TYPE_LABELS']) {
        const block = new RegExp(`const ${name} = \\{([\\s\\S]*?)\\n?\\}\\n`).exec(source)?.[1]
        // Every quoted string in the table, the quoted keys ('single-quote':) matched too so they can be left out.
        if (block) for (const m of block.matchAll(/'((?:[^'\\]|\\.)*)'(\s*:)?/g)) if (!m[2]) out.add(unescape(m[1] ?? ''))
      }
    }
    out.delete('')
    return [...out]
  }

  it('finds the page’s texts', () => {
    const found = texts()
    expect(found.length).toBeGreaterThan(120)
    expect(found).toContain('Open a data file')
    expect(found).toContain('Sorted by {column}, {direction}.')
    expect(found).toContain('A to Z')
  })

  it('has every text in Dutch', () => {
    const missing = texts().filter((text) => !SAME.has(text) && !(text in nl))
    expect(missing).toEqual([])
  })

  it('keeps the same {placeholders} in Dutch', () => {
    const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
    for (const [en, translated] of Object.entries(nl)) expect({ en, names: names(translated) }).toEqual({ en, names: names(en) })
  })
})

describe('the pack’s files', () => {
  const root = join(__dirname, '..', 'src', 'firstParty', 'featured', 'data-tools')
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name)
      return statSync(path).isDirectory() ? files(path) : [path]
    })

  it('has the manifest Atelier ships', () => {
    const manifest = JSON.parse(readFileSync(join(root, 'atelier-pack.json'), 'utf8'))
    expect(manifest).toMatchObject({ format: 'atelier-pack', manifestVersion: 2, id: 'data-tools', name: 'Data tools', version: '1.0.0', author: { name: '{brand}' } })
    expect(manifest.contributes.apps).toEqual([{ id: 'main', name: 'Data tools', root: 'app', entry: 'index.html', build: 'kit', kit: 1, kind: 'tool', icon: 'app/icon.svg' }])
    expect(manifest.contributes.openWith).toEqual([{ id: 'data', app: 'main', accept: ['text/csv', 'text/tab-separated-values', 'application/json', '.csv', '.tsv', '.json', '.jsonl', '.ndjson'] }])
    expect(manifest.permissions).toEqual({ sites: [], network: [], pageScripts: false, notifications: false, model: false, clipboard: true, files: true })
  })

  it('starts every source file with the licence header', () => {
    for (const file of files(root).filter((f) => /\.(js|css|html|svg)$/.test(f))) {
      const head = readFileSync(file, 'utf8').slice(0, 400)
      expect({ file, licensed: head.includes('Mozilla Public') && head.includes('https://mozilla.org/MPL/2.0/') }).toEqual({ file, licensed: true })
    }
  })

  it('keeps its code readable and small enough to review whole', () => {
    let reviewed = 0
    for (const file of files(root).filter((f) => /\.(m?js|html?|svg)$/.test(f))) {
      const text = readFileSync(file, 'utf8')
      reviewed += Buffer.byteLength(text)
      expect({ file, longest: Math.max(...text.split('\n').map((l) => l.length)) <= 2000 }).toEqual({ file, longest: true })
    }
    expect(reviewed).toBeLessThan(1024 * 1024)
  })

  it('takes its look from Atelier UI, with no colours of its own', () => {
    const html = readFileSync(join(root, 'app', 'index.html'), 'utf8')
    expect(html).toContain('href="/__atelier/kit/1/atelier-kit/ui.css"')
    const css = readFileSync(join(root, 'app', 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i)
  })

  it('reaches nothing outside the page', () => {
    for (const file of files(join(root, 'app')).filter((f) => f.endsWith('.js'))) {
      const text = readFileSync(file, 'utf8')
      expect({ file, remote: /https?:\/\/(?!mozilla\.org|www\.w3\.org)/.test(text) }).toEqual({ file, remote: false })
    }
  })
})
