/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync, inflateSync } from 'node:zlib'
import { zipSync } from 'fflate'
import * as PDFLib from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { readPackFolder } from '../src/main/packs/files'
import { validatePack } from '../src/main/packs/manifest'
// @ts-expect-error: a plain browser module from a first-party pack, without type declarations; typed below.
import * as logicModule from '../src/firstParty/featured/pdf-tools/app/logic.js'
// @ts-expect-error: as above.
import * as opsModule from '../src/firstParty/featured/pdf-tools/app/ops.js'
// @ts-expect-error: as above.
import * as i18nModule from '../src/firstParty/featured/pdf-tools/app/i18n.js'

// PDF tools (src/firstParty/featured/pdf-tools): the featured pack that puts
// pages from PDFs and pictures together, turns, moves and removes them, and
// saves the result as one PDF, a PDF of some pages, a PDF per range or
// pictures; and the service the companion uses for the same work. Its rules
// live in app/logic.js and its PDF work in app/ops.js, with no DOM, so they
// are tested here (ops.js with pdf-lib from node_modules, as the app passes
// the kit's copy); the grid and pdf.js's drawing run only in Chromium.

type Range = { from: number; to: number }
type Parsed = { ok: true; ranges: Range[] } | { ok: false; reason: string; part: string }
type Part = Range & { pages: number[] }
type Plan = { ok: true; parts: Part[]; missing: number[] } | { ok: false; reason: string; part: string }
type Box = { x: number; y: number; width: number; height: number }
type Rect = { left: number; top: number; width: number; height: number }
type Settings = { removeInfo: boolean; pageNumbers: boolean; splitMode: string; imageType: string; dpi: number; selectedOnly: boolean }
type History<T> = { push(s: T): void; undo(c: T): T | null; redo(c: T): T | null; canUndo(): boolean; canRedo(): boolean; states(): T[]; clear(): void }

const logic = logicModule as {
  MAX_TOTAL_BYTES: number
  MAX_PAGES: number
  SAVE_MAX_BYTES: number
  SERVICE_MAX_BYTES: number
  SERVICE_MAX_FILES: number
  PICKER_EXTENSIONS: string[]
  THUMB_BOX: { width: number; height: number }
  EXPORT_DPI: number[]
  EXPORT_MAX_PIXELS: number
  A4: { width: number; height: number }
  DEFAULT_SETTINGS: Settings
  NAME_WORDS: Record<string, string>
  normaliseSettings(raw: unknown): Settings
  isPdf(bytes: Uint8Array): boolean
  sniffKind(bytes: Uint8Array): string | null
  mimeType(kind: string): string
  splitName(name: string): { stem: string; ext: string }
  safeStem(stem: string, fallback?: string): string
  stemOf(name: string, fallback?: string): string
  fileName(stem: string, ext: string): string
  fill(template: string, vars?: Record<string, unknown>): string
  documentName(stems: string[], words?: Record<string, string>): string
  pagesName(stem: string, numbers: number[], words?: Record<string, string>): string
  partName(stem: string, part: Range, total: number): string
  pictureName(stem: string, position: number, total: number, type: string): string
  uniqueNames(names: string[]): string[]
  formatBytes(bytes: number, locale?: string): string
  normaliseRotation(degrees: unknown): number
  parseRanges(text: string, count: number): Parsed
  pagesOf(ranges: Range[]): number[]
  formatRanges(numbers: number[], dash?: string): string
  splitPlan(count: number, text?: string): Plan
  rangeBetween(order: number[], a: number, b: number): number[]
  selectWith(order: number[], state: { selected: Set<number>; anchor: number | null }, id: number, how?: { toggle?: boolean; range?: boolean }): { selected: Set<number>; anchor: number | null }
  pruneSelection(order: number[], selected: Set<number>): Set<number>
  inOrder(order: number[], selected: Set<number>): number[]
  moveBy(order: number[], selected: Set<number> | number[], delta: number): number[]
  moveTo(order: number[], ids: number[], index: number): number[]
  sameOrder(a: number[], b: number[]): boolean
  gridStep(index: number, key: string, columns: number, count: number): number
  insertionIndex(rects: Rect[], x: number, y: number): number
  createHistory<T>(limit?: number): History<T>
  fitBox(width: number, height: number, boxWidth: number, boxHeight: number): { width: number; height: number }
  imagePageSize(width: number, height: number): { width: number; height: number }
  exportScale(width: number, height: number, dpi: number, maxPixels?: number): number
  zipSize(entries: Array<{ name: string; size: number }>): number
  pageNumberPlacement(box: Box, rotation: number, textWidth: (size: number) => number): { x: number; y: number; rotate: number; size: number }
  imageSize(bytes: Uint8Array): { width: number; height: number } | null
  jpegOrientation(bytes: Uint8Array): number
  orientationPlan(orientation: number): { rotate: number; flipH: boolean; flipV: boolean }
  orientedSize(size: { width: number; height: number }, orientation: number): { width: number; height: number }
  stripJpegMetadata(bytes: Uint8Array): Uint8Array
}

type Made = { bytes: Uint8Array; pages: number }
type Source = { id: number | string; name: string; bytes: Uint8Array; kind?: string }
type PagePart = { source: number | string; page: number; rotate: number }
type Ops = {
  build(sources: Source[], documents: PagePart[][], options?: { removeInfo?: boolean; pageNumbers?: boolean }, onProgress?: (p: number) => void): Promise<Made[]>
  merge(files: Array<{ name: string; bytes: Uint8Array }>, options?: { removeInfo?: boolean }): Promise<Made>
  extract(file: { name: string; bytes: Uint8Array }, text: string, options?: { removeInfo?: boolean }): Promise<Made & { numbers: number[] }>
  split(file: { name: string; bytes: Uint8Array }, text?: string, options?: { removeInfo?: boolean }): Promise<{ outputs: Made[]; parts: Part[]; missing: number[]; count: number }>
  imagesToPdf(files: Array<{ name: string; bytes: Uint8Array }>, options?: { removeInfo?: boolean }): Promise<Made>
  rotate(file: { name: string; bytes: Uint8Array }, by: number, text?: string): Promise<Made & { turned: number }>
  removeInfo(file: { name: string; bytes: Uint8Array }): Promise<Made>
  info(file: { name: string; bytes: Uint8Array }): Promise<Record<string, unknown>>
}
const opsLib = opsModule as {
  createOps(lib: typeof PDFLib): Ops
  PdfToolsError: new (code: string, options?: { file?: string; detail?: string }) => Error & { code: string; file: string | null }
  rangeProblem(result: { reason: string; part: string }, count: number): string
}
const ops = opsLib.createOps(PDFLib)
const i18n = i18nModule as { NL: Record<string, string>; TABLES: Record<string, Record<string, string>> }

const PACK = join(__dirname, '..', 'src', 'firstParty', 'featured', 'pdf-tools')
const APP = join(PACK, 'app')

// ---- bytes, built by hand ----

const bytes = (...parts: Array<number[] | string | Uint8Array>): Uint8Array =>
  new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : [...p])))
const be16 = (n: number): number[] => [(n >>> 8) & 255, n & 255]
const be32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const le16 = (n: number): number[] => [n & 255, (n >>> 8) & 255]
const le32 = (n: number): number[] => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]
const has = (haystack: Uint8Array, needle: string): boolean => Buffer.from(haystack).includes(Buffer.from(needle, 'latin1'))

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc32 = (data: Uint8Array): number => {
  let c = 0xffffffff
  for (const b of data) c = (CRC[(c ^ b) & 255] ?? 0) ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const body = bytes(type, data)
  return bytes(be32(data.length), body, be32(crc32(body)))
}

/** A real PNG (RGB, 8 bits), small enough to make here. */
function png(width: number, height: number): Uint8Array {
  const raw = new Uint8Array((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw.set([x % 256, y % 256, 128], y * (width * 3 + 1) + 1 + x * 3)
  const header = bytes(be32(width), be32(height), [8, 2, 0, 0, 0])
  return bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], chunk('IHDR', header), chunk('IDAT', new Uint8Array(deflateSync(raw))), chunk('IEND', new Uint8Array(0)))
}

/** An Exif block with only an orientation, big- or little-endian. */
const exif = (orientation: number, little = false): number[] => {
  const u16 = little ? le16 : be16
  const u32 = little ? le32 : be32
  const tiff = [...(little ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(42), ...u32(8), ...u16(1), ...u16(0x0112), ...u16(3), ...u32(1), ...u16(orientation), 0, 0, ...u32(0)]
  return [...[...'Exif\0\0'].map((c) => c.charCodeAt(0)), ...tiff]
}
const segment = (marker: number, data: number[] | Uint8Array): number[] => [0xff, marker, ...be16(data.length + 2), ...data]
const text = (s: string): number[] => [...s].map((c) => c.charCodeAt(0))

/**
 * A JPEG laid out as cameras write them: JFIF, Exif (with an orientation), a
 * colour profile, a comment, the tables, the frame, a scan with an escaped
 * 0xFF and a restart, the end, and a second picture after it. pdf-lib reads
 * only the frame; the scan isn't real.
 */
function jpeg(width: number, height: number, { orientation = 0, little = false } = {}): Uint8Array {
  return bytes(
    [0xff, 0xd8],
    segment(0xe0, [...text('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    orientation ? segment(0xe1, exif(orientation, little)) : [],
    segment(0xe1, text('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>GPS 52.1, 4.3</x:xmpmeta>')),
    segment(0xe2, [...text('ICC_PROFILE\0'), 1, 1, 9, 9, 9]),
    segment(0xe2, text('MPF\0secondary')),
    segment(0xed, text('Photoshop 3.0\0IPTC')),
    segment(0xfe, text('made with a test')),
    segment(0xee, text('Adobe\0colours')),
    segment(0xdb, [0, ...new Array(64).fill(1)]),
    segment(0xc0, [8, ...be16(height), ...be16(width), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]),
    segment(0xc4, [0, 1, 2]),
    segment(0xda, [3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0]),
    [0x12, 0xff, 0x00, 0x34, 0xff, 0xd3, 0x56],
    [0xff, 0xd9],
    [0xff, 0xd8],
    segment(0xe1, exif(1)),
    [0xff, 0xd9],
  )
}

/** A PDF whose pages are told apart by their widths (100, 110, 120…), made with pdf-lib. */
async function pdf(widths: number[], setup?: (doc: PDFLib.PDFDocument) => void | Promise<void>): Promise<Uint8Array> {
  const doc = await PDFLib.PDFDocument.create()
  for (const w of widths) doc.addPage([w, 200])
  await setup?.(doc)
  return doc.save()
}
const pdfOf = (n: number, setup?: (doc: PDFLib.PDFDocument) => void | Promise<void>): Promise<Uint8Array> => pdf(Array.from({ length: n }, (_, i) => 100 + i * 10), setup)

/** A PDF written out by hand, with a correct cross-reference table. */
function rawPdf(objects: string[], trailer: string): Uint8Array {
  let body = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((o, i) => {
    offsets.push(body.length)
    body += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = body.length
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  body += `trailer\n<< /Size ${objects.length + 1} ${trailer} >>\nstartxref\n${xref}\n%%EOF\n`
  return new TextEncoder().encode(body)
}
const ENCRYPTED = rawPdf(
  ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>', `<< /Filter /Standard /V 1 /R 2 /O <${'00'.repeat(32)}> /U <${'00'.repeat(32)}> /P -4 >>`],
  `/Root 1 0 R /Encrypt 4 0 R /ID [<${'01'.repeat(16)}> <${'01'.repeat(16)}>]`,
)

const load = (data: Uint8Array): Promise<PDFLib.PDFDocument> => PDFLib.PDFDocument.load(data, { updateMetadata: false })
const widths = (doc: PDFLib.PDFDocument): number[] => doc.getPages().map((p) => Math.round(p.getWidth()))
const turns = (doc: PDFLib.PDFDocument): number[] => doc.getPages().map((p) => p.getRotation().angle)
/** Every page object in a file, in the page tree or not: copying a page can drag others along. */
const pageObjects = (doc: PDFLib.PDFDocument): number =>
  doc.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFLib.PDFDict && o.get(PDFLib.PDFName.of('Type')) === PDFLib.PDFName.of('Page')).length
/** A page's content streams as text. */
function contentText(doc: PDFLib.PDFDocument, page: PDFLib.PDFPage): string {
  const contents = page.node.Contents()
  if (!contents) return ''
  const list = contents instanceof PDFLib.PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents]
  return list
    .map((s) => {
      const raw = s as PDFLib.PDFRawStream
      const data = raw.getContents()
      return Buffer.from(raw.dict.get(PDFLib.PDFName.of('Filter')) ? inflateSync(data) : data).toString('latin1')
    })
    .join('\n')
}
const failure = async (work: Promise<unknown>): Promise<{ code: string; message: string; file: string | null }> => {
  try {
    await work
  } catch (err) {
    const e = err as { code: string; message: string; file: string | null }
    return { code: e.code, message: e.message, file: e.file }
  }
  throw new Error('it did not fail')
}

// ---- the rules (logic.js) ----

describe('PDF tools: which files it takes', () => {
  it('knows a PDF, a PNG and a JPEG by their first bytes, not their names', () => {
    expect(logic.sniffKind(bytes('%PDF-1.7\n'))).toBe('pdf')
    expect(logic.sniffKind(bytes(new Array(300).fill(0x20), '%PDF-1.4'))).toBe('pdf') // a little junk before the header
    expect(logic.sniffKind(png(2, 2))).toBe('png')
    expect(logic.sniffKind(jpeg(4, 3))).toBe('jpeg')
    expect(logic.sniffKind(bytes('GIF89a', [1, 0, 1, 0]))).toBeNull()
    expect(logic.sniffKind(bytes(new Array(1100).fill(0x20), '%PDF-1.4'))).toBeNull()
    expect(logic.sniffKind(bytes('<html>'))).toBeNull()
    expect(logic.sniffKind(new Uint8Array(0))).toBeNull()
    expect(logic.isPdf(bytes('%PDF'))).toBe(false)
  })

  it('offers the picker what the app opens, as atelier.files.open takes them', () => {
    expect(logic.PICKER_EXTENSIONS).toEqual(['pdf', 'png', 'jpg', 'jpeg'])
    for (const ext of logic.PICKER_EXTENSIONS) expect(ext).toMatch(/^\.?[A-Za-z0-9]{1,12}$/)
    expect(logic.mimeType('pdf')).toBe('application/pdf')
    expect(logic.mimeType('jpeg')).toBe('image/jpeg')
  })

  it('keeps settings usable whatever was saved', () => {
    expect(logic.normaliseSettings(null)).toEqual(logic.DEFAULT_SETTINGS)
    expect(logic.DEFAULT_SETTINGS.removeInfo).toBe(true)
    expect(logic.normaliseSettings({ removeInfo: 'no', pageNumbers: true, splitMode: 'odd', imageType: 'gif', dpi: 123, selectedOnly: 1 })).toEqual({ ...logic.DEFAULT_SETTINGS, pageNumbers: true })
    expect(logic.normaliseSettings({ removeInfo: false, splitMode: 'ranges', imageType: 'jpeg', dpi: 300 })).toMatchObject({ removeInfo: false, splitMode: 'ranges', imageType: 'jpeg', dpi: 300 })
  })
})

describe('PDF tools: page ranges', () => {
  it('reads ranges the way people write them', () => {
    expect(logic.parseRanges('1-3, 5, 8-', 10)).toEqual({ ok: true, ranges: [{ from: 1, to: 3 }, { from: 5, to: 5 }, { from: 8, to: 10 }] })
    expect(logic.parseRanges('-3', 10)).toEqual({ ok: true, ranges: [{ from: 1, to: 3 }] })
    expect(logic.parseRanges(' 1 - 3 ;4–6  9', 10)).toEqual({ ok: true, ranges: [{ from: 1, to: 3 }, { from: 4, to: 6 }, { from: 9, to: 9 }] })
    expect(logic.parseRanges('7-5', 10)).toEqual({ ok: true, ranges: [{ from: 7, to: 5 }] })
  })

  it('says which part it can’t use, and why', () => {
    expect(logic.parseRanges('   ', 10)).toEqual({ ok: false, reason: 'empty', part: '' })
    expect(logic.parseRanges('1-3, abc', 10)).toEqual({ ok: false, reason: 'invalid', part: 'abc' })
    expect(logic.parseRanges('-', 10)).toEqual({ ok: false, reason: 'invalid', part: '-' })
    expect(logic.parseRanges('1-2-3', 10)).toEqual({ ok: false, reason: 'invalid', part: '1-2-3' })
    expect(logic.parseRanges('0', 10)).toEqual({ ok: false, reason: 'zero', part: '0' })
    expect(logic.parseRanges('3-12', 10)).toEqual({ ok: false, reason: 'outside', part: '3-12' })
    expect(logic.parseRanges('11', 10)).toEqual({ ok: false, reason: 'outside', part: '11' })
    expect(opsLib.rangeProblem({ reason: 'outside', part: '12' }, 10)).toBe('“12” goes past the last page (10)')
  })

  it('lists the pages of ranges, counting down for a backwards one', () => {
    expect(logic.pagesOf([{ from: 1, to: 3 }, { from: 7, to: 5 }, { from: 2, to: 2 }])).toEqual([1, 2, 3, 7, 6, 5, 2])
  })

  it('writes page numbers short', () => {
    expect(logic.formatRanges([1, 2, 3, 5, 8, 9])).toBe('1–3, 5, 8–9')
    expect(logic.formatRanges([4, 2, 3], '-')).toBe('4, 2-3')
    expect(logic.formatRanges([])).toBe('')
  })

  it('plans a split: a PDF per page, or per range, and the pages left over', () => {
    const each = logic.splitPlan(3)
    expect(each).toEqual({ ok: true, parts: [1, 2, 3].map((n) => ({ from: n, to: n, pages: [n] })), missing: [] })
    expect(logic.splitPlan(10, '1-3, 4-8')).toEqual({
      ok: true,
      parts: [
        { from: 1, to: 3, pages: [1, 2, 3] },
        { from: 4, to: 8, pages: [4, 5, 6, 7, 8] },
      ],
      missing: [9, 10],
    })
    expect(logic.splitPlan(10, '9-')).toMatchObject({ ok: true, parts: [{ from: 9, to: 10 }], missing: [1, 2, 3, 4, 5, 6, 7, 8] })
    expect(logic.splitPlan(10, '1-3, x')).toEqual({ ok: false, reason: 'invalid', part: 'x' })
  })
})

describe('PDF tools: choosing pages', () => {
  const order = [11, 12, 13, 14, 15]
  const none = { selected: new Set<number>(), anchor: null }
  const ids = (s: { selected: Set<number> }): number[] => logic.inOrder(order, s.selected)

  it('picks one page with a click, and adds or takes one away with Ctrl or ⌘', () => {
    const one = logic.selectWith(order, none, 13)
    expect(ids(one)).toEqual([13])
    expect(one.anchor).toBe(13)
    const two = logic.selectWith(order, one, 15, { toggle: true })
    expect(ids(two)).toEqual([13, 15])
    expect(ids(logic.selectWith(order, two, 13, { toggle: true }))).toEqual([15])
    expect(ids(logic.selectWith(order, two, 11))).toEqual([11])
  })

  it('picks a run with Shift, from the anchor either way, adding to it with Ctrl too', () => {
    const start = logic.selectWith(order, none, 12)
    expect(ids(logic.selectWith(order, start, 14, { range: true }))).toEqual([12, 13, 14])
    const back = logic.selectWith(order, logic.selectWith(order, none, 14), 11, { range: true })
    expect(ids(back)).toEqual([11, 12, 13, 14])
    expect(back.anchor).toBe(14)
    const added = logic.selectWith(order, { selected: new Set([15]), anchor: 11 }, 12, { range: true, toggle: true })
    expect(ids(added)).toEqual([11, 12, 15])
    // With no anchor, Shift picks just the page.
    expect(ids(logic.selectWith(order, none, 13, { range: true }))).toEqual([13])
  })

  it('forgets pages that are gone, and keeps the rest in document order', () => {
    expect([...logic.pruneSelection([1, 3], new Set([1, 2, 3]))]).toEqual([1, 3])
    expect(logic.inOrder([5, 4, 3], new Set([3, 5]))).toEqual([5, 3])
    expect(logic.rangeBetween(order, 15, 13)).toEqual([13, 14, 15])
    expect(logic.rangeBetween(order, 99, 13)).toEqual([13])
  })

  it('moves the focus through the grid with the arrow keys', () => {
    // 10 pages, 4 to a row: 0-3, 4-7, 8-9.
    expect(logic.gridStep(0, 'ArrowLeft', 4, 10)).toBe(0)
    expect(logic.gridStep(3, 'ArrowRight', 4, 10)).toBe(4)
    expect(logic.gridStep(9, 'ArrowRight', 4, 10)).toBe(9)
    expect(logic.gridStep(2, 'ArrowUp', 4, 10)).toBe(2)
    expect(logic.gridStep(6, 'ArrowUp', 4, 10)).toBe(2)
    expect(logic.gridStep(5, 'ArrowDown', 4, 10)).toBe(9)
    expect(logic.gridStep(6, 'ArrowDown', 4, 10)).toBe(9) // nothing right below: the last page
    expect(logic.gridStep(8, 'ArrowDown', 4, 10)).toBe(8)
    expect(logic.gridStep(5, 'Home', 4, 10)).toBe(0)
    expect(logic.gridStep(5, 'End', 4, 10)).toBe(9)
    expect(logic.gridStep(0, 'ArrowDown', 0, 3)).toBe(1)
    expect(logic.gridStep(0, 'ArrowDown', 4, 0)).toBe(-1)
  })
})

describe('PDF tools: moving pages', () => {
  const order = [1, 2, 3, 4, 5, 6]

  it('moves pages one place earlier or later, together, stopping at the ends', () => {
    expect(logic.moveBy(order, new Set([3]), -1)).toEqual([1, 3, 2, 4, 5, 6])
    expect(logic.moveBy(order, new Set([3, 4]), -1)).toEqual([1, 3, 4, 2, 5, 6])
    expect(logic.moveBy(order, new Set([3, 4]), 1)).toEqual([1, 2, 5, 3, 4, 6])
    expect(logic.moveBy(order, new Set([1, 4]), -1)).toEqual([1, 2, 4, 3, 5, 6]) // the first page can't go further
    expect(logic.moveBy(order, new Set([1, 2]), -1)).toEqual(order)
    expect(logic.moveBy(order, [6], 1)).toEqual(order)
    expect(logic.moveBy(order, new Set([2, 5]), 1)).toEqual([1, 3, 2, 4, 6, 5])
  })

  it('drops pages before the page at an index, keeping their order', () => {
    expect(logic.moveTo(order, [5], 1)).toEqual([1, 5, 2, 3, 4, 6])
    expect(logic.moveTo(order, [2], 5)).toEqual([1, 3, 4, 5, 2, 6])
    expect(logic.moveTo(order, [2, 5], 6)).toEqual([1, 3, 4, 6, 2, 5])
    expect(logic.moveTo(order, [5, 2], 0)).toEqual([2, 5, 1, 3, 4, 6])
    expect(logic.moveTo(order, [3, 4], 3)).toEqual(order) // dropped where they are
    expect(logic.moveTo(order, [1], 99)).toEqual([2, 3, 4, 5, 6, 1])
  })

  it('agrees with moving them by hand, everywhere', () => {
    for (let mask = 1; mask < 64; mask++) {
      const ids = order.filter((_, i) => mask & (1 << i))
      for (let index = 0; index <= order.length; index++) {
        const before = order.slice(0, index).filter((id) => !ids.includes(id))
        const after = order.slice(index).filter((id) => !ids.includes(id))
        expect(logic.moveTo(order, ids, index)).toEqual([...before, ...ids, ...after])
      }
    }
    expect(logic.sameOrder([1, 2], [1, 2])).toBe(true)
    expect(logic.sameOrder([1, 2], [2, 1])).toBe(false)
  })

  it('finds where dragged pages go from the tiles’ boxes', () => {
    // Three 100 × 140 tiles to a row, 10 apart; seven tiles in three rows.
    const rects = Array.from({ length: 7 }, (_, i) => ({ left: (i % 3) * 110, top: Math.floor(i / 3) * 150, width: 100, height: 140 }))
    expect(logic.insertionIndex(rects, 10, 20)).toBe(0) // left half of the first
    expect(logic.insertionIndex(rects, 80, 20)).toBe(1) // right half of the first
    expect(logic.insertionIndex(rects, 320, 20)).toBe(3) // past the end of the first row
    expect(logic.insertionIndex(rects, 5, 160)).toBe(3)
    expect(logic.insertionIndex(rects, 145, 145)).toBe(4) // in the gap under the first row: the next row
    expect(logic.insertionIndex(rects, 200, 330)).toBe(7) // beside the last, short row
    expect(logic.insertionIndex(rects, 10, 900)).toBe(6) // below everything, in the last row's column
    expect(logic.insertionIndex([], 0, 0)).toBe(0)
  })

  it('keeps an Undo and Redo history, as deep as it is allowed', () => {
    const history = logic.createHistory<string>(2)
    history.push('a')
    history.push('b')
    history.push('c')
    expect(history.states()).toEqual(['b', 'c'])
    expect(history.undo('d')).toBe('c')
    expect(history.undo('c')).toBe('b')
    expect(history.undo('b')).toBeNull()
    expect(history.canRedo()).toBe(true)
    expect(history.redo('b')).toBe('c')
    history.push('x')
    expect(history.canRedo()).toBe(false)
    history.clear()
    expect(history.canUndo()).toBe(false)
  })
})

describe('PDF tools: names', () => {
  const NL = { edited: '{name} (bewerkt)', merged: '{name} (samengevoegd)', page: '{name} (pagina {pages})', pages: '{name} (pagina’s {pages})', many: '{name} ({n} pagina’s)' }

  it('names the whole document after its first file', () => {
    expect(logic.documentName(['report'])).toBe('report (edited).pdf')
    expect(logic.documentName(['report', 'scan'])).toBe('report (merged).pdf')
    expect(logic.documentName(['rapport', 'scan'], NL)).toBe('rapport (samengevoegd).pdf')
    expect(logic.documentName([])).toBe('document (edited).pdf')
  })

  it('names some pages by their numbers, or by how many when the list is long', () => {
    expect(logic.pagesName('report', [3])).toBe('report (page 3).pdf')
    expect(logic.pagesName('report', [2, 3, 4, 5, 8])).toBe('report (pages 2-5, 8).pdf')
    expect(logic.pagesName('report', [1, 3, 5, 7, 9, 11, 13, 15, 17])).toBe('report (9 pages).pdf')
    expect(logic.pagesName('rapport', [1, 2], NL)).toBe('rapport (pagina’s 1-2).pdf')
  })

  it('names split parts and pictures so they sort in order', () => {
    expect(logic.partName('report', { from: 4, to: 8 }, 9)).toBe('report-04-08.pdf')
    expect(logic.partName('report', { from: 7, to: 7 }, 120)).toBe('report-007.pdf')
    expect(logic.pictureName('report', 7, 12, 'png')).toBe('report-07.png')
    expect(logic.pictureName('report', 7, 12, 'jpeg')).toBe('report-07.jpg')
  })

  it('makes names every system can save', () => {
    expect(logic.stemOf('Q3 report.final.PDF')).toBe('Q3 report.final')
    expect(logic.stemOf('a/b\\c:d*e?"f<g>h|i.pdf')).toBe('a_b_c_d_e__f_g_h_i')
    expect(logic.stemOf('CON.pdf')).toBe('_CON')
    expect(logic.stemOf('...pdf')).toBe('document')
    expect(logic.stemOf('')).toBe('document')
    expect(logic.stemOf('', 'pictures')).toBe('pictures')
    expect(logic.fileName(`${'x'.repeat(300)}`, 'pdf')).toHaveLength(124)
    expect(logic.splitName('.hidden')).toEqual({ stem: '.hidden', ext: '' })
    expect(logic.fill('{a} and {b}', { a: 1 })).toBe('1 and {b}')
  })

  it('never lets two files in a ZIP share a name, whatever their case', () => {
    expect(logic.uniqueNames(['a.pdf', 'A.pdf', 'a.pdf'])).toEqual(['a.pdf', 'A (2).pdf', 'a (3).pdf'])
  })

  it('writes sizes the way people read them', () => {
    expect(logic.formatBytes(512)).toBe('512 bytes')
    expect(logic.formatBytes(1536)).toBe('1.5 KB')
    expect(logic.formatBytes(4.2 * 1024 * 1024, 'nl')).toBe('4,2 MB')
    expect(logic.formatBytes(200 * 1024 * 1024)).toBe('200 MB')
    expect(logic.formatBytes(-1)).toBe('–')
  })
})

describe('PDF tools: sizes', () => {
  it('turns in quarter turns', () => {
    expect(logic.normaliseRotation(-90)).toBe(270)
    expect(logic.normaliseRotation(450)).toBe(90)
    expect(logic.normaliseRotation('nonsense')).toBe(0)
  })

  it('fits thumbnails in their box, keeping the shape', () => {
    expect(logic.fitBox(595, 842, 128, 168)).toEqual({ width: 119, height: 168 })
    expect(logic.fitBox(842, 595, 128, 168)).toEqual({ width: 128, height: 90 })
    expect(logic.fitBox(0, 10, 128, 168)).toEqual({ width: 128, height: 168 })
  })

  it('makes a picture a page of its own size, at most A4 the way it lies', () => {
    expect(logic.imagePageSize(800, 600)).toEqual({ width: 600, height: 450 })
    // A phone photo, 4:3: as tall as A4 on its side allows.
    const photo = logic.imagePageSize(4032, 3024)
    expect(photo.height).toBeCloseTo(logic.A4.width, 1)
    expect(photo.width).toBeCloseTo((logic.A4.width * 4) / 3, 0)
    const scan = logic.imagePageSize(2480, 3508) // A4 at 300 dpi
    expect(scan.width).toBeCloseTo(logic.A4.width, 0)
    expect(scan.height).toBeCloseTo(logic.A4.height, 0)
  })

  it('draws pages as pictures at the resolution asked, within the pixel limit', () => {
    expect(logic.exportScale(595, 842, 144)).toBe(2)
    const s = logic.exportScale(5000, 5000, 300)
    expect(5000 * s * 5000 * s).toBeLessThanOrEqual(logic.EXPORT_MAX_PIXELS * 1.0001)
  })

  it('knows the size of a stored ZIP before making it', () => {
    const files = [
      { name: 'report-01.pdf', data: new Uint8Array(1234).fill(7) },
      { name: 'rapport é-02.pdf', data: new Uint8Array(10) },
    ]
    const entries: Record<string, [Uint8Array, { level: 0 }]> = {}
    for (const f of files) entries[f.name] = [f.data, { level: 0 }]
    expect(logic.zipSize(files.map((f) => ({ name: f.name, size: f.data.length })))).toBe(zipSync(entries, { level: 0 }).length)
  })
})

describe('PDF tools: page numbers', () => {
  /** A point on the page in PDF units, where it shows once the page is turned (from the bottom left, y up). */
  const shown = (box: Box, turn: number, x: number, y: number): [number, number] => {
    if (turn === 90) return [y - box.y, box.x + box.width - x]
    if (turn === 180) return [box.x + box.width - x, box.y + box.height - y]
    if (turn === 270) return [box.y + box.height - y, x - box.x]
    return [x - box.x, y - box.y]
  }

  it('puts the number upright and centred at the bottom of the page as it is shown', () => {
    const box = { x: 10, y: 20, width: 595, height: 842 }
    for (const turn of [0, 90, 180, 270]) {
      const spot = logic.pageNumberPlacement(box, turn, (size) => size * 2)
      const width = spot.size * 2
      const a = (spot.rotate * Math.PI) / 180
      const start = shown(box, turn, spot.x, spot.y)
      const end = shown(box, turn, spot.x + Math.cos(a) * width, spot.y + Math.sin(a) * width)
      const up = shown(box, turn, spot.x - Math.sin(a), spot.y + Math.cos(a))
      const shownWidth = turn === 90 || turn === 270 ? box.height : box.width
      // Reads left to right, upright…
      expect(end[0] - start[0]).toBeCloseTo(width)
      expect(end[1] - start[1]).toBeCloseTo(0)
      expect(up[1] - start[1]).toBeCloseTo(1)
      // …centred, a little above the bottom edge.
      expect((start[0] + end[0]) / 2).toBeCloseTo(shownWidth / 2)
      expect(start[1]).toBeGreaterThan(5)
      expect(start[1]).toBeLessThan(40)
      expect(spot.size).toBe(9)
    }
  })

  it('keeps the number small on any page', () => {
    expect(logic.pageNumberPlacement({ x: 0, y: 0, width: 100, height: 100 }, 0, () => 5).size).toBe(7)
    expect(logic.pageNumberPlacement({ x: 0, y: 0, width: 3000, height: 3000 }, 0, () => 5).size).toBe(14)
  })
})

describe('PDF tools: what pictures say about themselves', () => {
  it('reads PNG and JPEG sizes from their headers', () => {
    expect(logic.imageSize(png(30, 20))).toEqual({ width: 30, height: 20 })
    expect(logic.imageSize(jpeg(4032, 3024, { orientation: 6 }))).toEqual({ width: 4032, height: 3024 })
    expect(logic.imageSize(bytes('%PDF-1.7'))).toBeNull()
  })

  it('reads a JPEG’s orientation in either byte order, and 1 when it has none', () => {
    expect(logic.jpegOrientation(jpeg(4, 3, { orientation: 6 }))).toBe(6)
    expect(logic.jpegOrientation(jpeg(4, 3, { orientation: 8, little: true }))).toBe(8)
    expect(logic.jpegOrientation(jpeg(4, 3))).toBe(1)
    expect(logic.jpegOrientation(bytes([0xff, 0xd8], segment(0xe1, [...text('Exif\0\0'), 1, 2, 3])))).toBe(1)
    expect(logic.jpegOrientation(png(2, 2))).toBe(1)
    expect(logic.orientedSize({ width: 4032, height: 3024 }, 6)).toEqual({ width: 3024, height: 4032 })
    expect(logic.orientedSize({ width: 4032, height: 3024 }, 3)).toEqual({ width: 4032, height: 3024 })
  })

  it('shows each Exif orientation the way it is meant, by turning the page and mirroring the picture', () => {
    type Grid = string[][]
    const g: Grid = [
      ['a', 'b', 'c'],
      ['d', 'e', 'f'],
    ]
    const flipH = (m: Grid): Grid => m.map((row) => [...row].reverse())
    const flipV = (m: Grid): Grid => [...m].reverse()
    const turn = (m: Grid): Grid => (m[0] ?? []).map((_, c) => m.map((row) => row[c] ?? '').reverse())
    const transpose = (m: Grid): Grid => (m[0] ?? []).map((_, c) => m.map((row) => row[c] ?? ''))
    // What each orientation means (Exif 2.3, Orientation tag).
    const meant: Record<number, Grid> = { 1: g, 2: flipH(g), 3: turn(turn(g)), 4: flipV(g), 5: transpose(g), 6: turn(g), 7: turn(turn(transpose(g))), 8: turn(turn(turn(g))) }
    for (let o = 1; o <= 8; o++) {
      const plan = logic.orientationPlan(o)
      let shownGrid = plan.flipH ? flipH(g) : plan.flipV ? flipV(g) : g
      for (let q = 0; q < plan.rotate / 90; q++) shownGrid = turn(shownGrid)
      expect({ o, shown: shownGrid }).toEqual({ o, shown: meant[o] })
    }
  })

  it('takes out a JPEG’s Exif, XMP, IPTC, comments and anything after it, and keeps how it looks', () => {
    const original = jpeg(4, 3, { orientation: 6 })
    const clean = logic.stripJpegMetadata(original)
    for (const gone of ['Exif', 'xmpmeta', 'IPTC', 'made with a test', 'MPF']) expect({ gone, found: has(clean, gone) }).toEqual({ gone, found: false })
    for (const kept of ['JFIF', 'ICC_PROFILE', 'Adobe']) expect({ kept, found: has(clean, kept) }).toEqual({ kept, found: true })
    // The tables, the frame and the scan are as they were, up to the end marker.
    const tail = [0xff, 0xda, ...be16(12), 3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0, 0x12, 0xff, 0x00, 0x34, 0xff, 0xd3, 0x56, 0xff, 0xd9]
    expect([...clean.slice(clean.length - tail.length)]).toEqual(tail)
    expect(logic.imageSize(clean)).toEqual({ width: 4, height: 3 })
    expect(clean.byteOffset).toBe(0)
  })

  it('follows a progressive JPEG’s scans to its end', () => {
    const scan = [0xff, 0xda, ...be16(8), 1, 1, 0, 0, 63, 0]
    const progressive = bytes([0xff, 0xd8], segment(0xc2, [8, ...be16(2), ...be16(2), 1, 1, 0x11, 0]), scan, [1, 2], segment(0xc4, [0, 0xff, 0xd9]), scan, [3, 4], [0xff, 0xd9], text('after'))
    const clean = logic.stripJpegMetadata(progressive)
    expect(has(clean, 'after')).toBe(false)
    expect([...clean.slice(-4)]).toEqual([3, 4, 0xff, 0xd9])
  })

  it('leaves a file it can’t follow as it was', () => {
    const odd = bytes([0xff, 0xd8, 0x00, 0x01, 0x02, 0x03])
    expect(logic.stripJpegMetadata(odd)).toBe(odd)
  })
})

// ---- the PDF work (ops.js, with pdf-lib) ----

describe('PDF tools: putting pages together', () => {
  it('merges PDFs in order, with every page', async () => {
    const a = await pdf([100, 110])
    const b = await pdf([200, 210, 220])
    const made = await ops.merge([
      { name: 'a.pdf', bytes: a },
      { name: 'b.pdf', bytes: b },
    ])
    expect(made.pages).toBe(5)
    expect(widths(await load(made.bytes))).toEqual([100, 110, 200, 210, 220])
  })

  it('makes pictures pages in a merge, the right way up', async () => {
    const made = await ops.merge([
      { name: 'a.pdf', bytes: await pdf([100]) },
      { name: 'photo.jpg', bytes: jpeg(4032, 3024, { orientation: 6 }) },
      { name: 'shot.png', bytes: png(80, 60) },
    ])
    const doc = await load(made.bytes)
    expect(made.pages).toBe(3)
    expect(turns(doc)).toEqual([0, 90, 0])
    // The photo is stored on its side: its page is A4-high on its side, and shown turned.
    expect(widths(doc)).toEqual([100, 794, 60])
  })

  it('puts the app’s pages together: any order, turned, from several files, with each file read once', async () => {
    const sources = [
      { id: 'a', name: 'a.pdf', bytes: await pdf([100, 110, 120], (doc) => void doc.getPage(1).setRotation(PDFLib.degrees(90))) },
      { id: 'pic', name: 'pic.png', bytes: png(40, 30) },
    ]
    const seen: number[] = []
    const [out, second] = await ops.build(
      sources,
      [
        [
          { source: 'a', page: 2, rotate: 0 },
          { source: 'pic', page: 0, rotate: 90 },
          { source: 'a', page: 1, rotate: 270 },
          { source: 'a', page: 0, rotate: 180 },
        ],
        [{ source: 'a', page: 0, rotate: 0 }],
      ],
      {},
      (p) => seen.push(p),
    )
    const doc = await load(out!.bytes)
    expect(widths(doc)).toEqual([120, 30, 110, 100])
    expect(turns(doc)).toEqual([0, 90, 0, 180]) // page 2 was already turned 90: 90 + 270 is upright
    expect((await load(second!.bytes)).getPageCount()).toBe(1)
    expect(seen.at(-1)).toBe(1)
    expect(seen.every((p, i) => i === 0 || p > (seen[i - 1] ?? 0))).toBe(true)
  })

  it('copies a page used twice twice, and shares a file’s fonts between its pages', async () => {
    const source = await pdf([100, 110], async (doc) => {
      const font = await doc.embedFont(PDFLib.StandardFonts.Helvetica)
      for (const page of doc.getPages()) page.drawText('Hello', { x: 10, y: 10, size: 12, font })
    })
    const [out] = await ops.build([{ id: 0, name: 'a.pdf', bytes: source }], [[0, 1, 0].map((page) => ({ source: 0, page, rotate: 0 }))])
    const doc = await load(out!.bytes)
    expect(widths(doc)).toEqual([100, 110, 100])
    const refs = doc.getPages().map((p) => p.ref.toString())
    expect(new Set(refs).size).toBe(3)
    const fonts = doc.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFLib.PDFDict && o.get(PDFLib.PDFName.of('Type')) === PDFLib.PDFName.of('Font'))
    expect(fonts.length).toBeLessThanOrEqual(2) // the first copy shares one font; the second copy of page 1 brings its own
  })

  it('leaves behind links to other pages, so taking one page out doesn’t bring the rest', async () => {
    const source = await pdf([100, 200, 300], (doc) => {
      const [first, , last] = doc.getPages()
      last!.drawText('A long way down', { x: 10, y: 10 })
      const ctx = doc.context
      const toLast = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 10, 10], Dest: [last!.ref, 'Fit'] }))
      const viaAction = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 10, 10], A: { S: 'GoTo', D: [last!.ref, 'Fit'] } }))
      const web = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 10, 10], A: { S: 'URI', URI: PDFLib.PDFString.of('https://example.org') }, P: first!.ref }))
      first!.node.set(PDFLib.PDFName.of('Annots'), ctx.obj([toLast, viaAction, web]))
    })
    const made = await ops.extract({ name: 'a.pdf', bytes: source }, '1')
    const doc = await load(made.bytes)
    expect(doc.getPageCount()).toBe(1)
    expect(pageObjects(doc)).toBe(1)
    expect(doc.getPage(0).node.lookup(PDFLib.PDFName.of('Annots'), PDFLib.PDFArray).size()).toBe(1) // the web link stays
  })

  it('numbers the pages when asked', async () => {
    const [out] = await ops.build([{ id: 0, name: 'a.pdf', bytes: await pdf([300, 300]) }], [[0, 1].map((page) => ({ source: 0, page, rotate: page === 1 ? 90 : 0 }))], { pageNumbers: true })
    const doc = await load(out!.bytes)
    expect(contentText(doc, doc.getPage(0))).toMatch(/<31>\s*Tj/i)
    expect(contentText(doc, doc.getPage(1))).toMatch(/<32>\s*Tj/i)
    const [plain] = await ops.build([{ id: 0, name: 'a.pdf', bytes: await pdf([300]) }], [[{ source: 0, page: 0, rotate: 0 }]])
    const without = await load(plain!.bytes)
    expect(contentText(without, without.getPage(0))).not.toMatch(/Tj/)
  })
})

describe('PDF tools: document details', () => {
  const titled = (): Promise<Uint8Array> =>
    pdf([100, 110], (doc) => {
      doc.setTitle('Secret plan')
      doc.setAuthor('Ann')
      doc.setSubject('Plans')
      doc.setCreationDate(new Date('2020-01-02T03:04:05Z'))
      const ctx = doc.context
      doc.catalog.set(PDFLib.PDFName.of('Metadata'), ctx.register(ctx.stream('<x:xmpmeta>Secret plan</x:xmpmeta>', { Type: 'Metadata', Subtype: 'XML' })))
      doc.catalog.set(PDFLib.PDFName.of('Outlines'), ctx.register(ctx.obj({ Type: 'Outlines', Count: 0 })))
    })

  it('leaves the details out by default, and never names pdf-lib as the maker', async () => {
    const [out] = await ops.build([{ id: 0, name: 'a.pdf', bytes: await titled() }], [[{ source: 0, page: 0, rotate: 0 }]])
    const doc = await load(out!.bytes)
    expect(doc.getTitle()).toBeUndefined()
    expect(doc.getAuthor()).toBeUndefined()
    expect(doc.getProducer()).toBeUndefined()
    expect(doc.getCreator()).toBeUndefined()
    expect(has(out!.bytes, 'xmpmeta')).toBe(false)
  })

  it('keeps the first file’s details when asked', async () => {
    const [out] = await ops.build([{ id: 0, name: 'a.pdf', bytes: await titled() }], [[{ source: 0, page: 1, rotate: 0 }]], { removeInfo: false })
    const doc = await load(out!.bytes)
    expect(doc.getTitle()).toBe('Secret plan')
    expect(doc.getAuthor()).toBe('Ann')
    expect(doc.getCreationDate()?.toISOString()).toBe('2020-01-02T03:04:05.000Z')
  })

  it('takes a photo’s location out of a PDF made from it, unless told to keep it', async () => {
    const photo = { name: 'photo.jpg', bytes: jpeg(400, 300, { orientation: 6 }) }
    const clean = await ops.imagesToPdf([photo])
    expect(has(clean.bytes, 'Exif')).toBe(false)
    expect(has(clean.bytes, 'xmpmeta')).toBe(false)
    const kept = await ops.imagesToPdf([photo], { removeInfo: false })
    expect(has(kept.bytes, 'Exif')).toBe(true)
    expect(turns(await load(clean.bytes))).toEqual([90])
  })

  it('reads a PDF’s details', async () => {
    const info = await ops.info({ name: 'a.pdf', bytes: await titled() })
    expect(info).toMatchObject({ pages: 2, title: 'Secret plan', author: 'Ann', subject: 'Plans', created: '2020-01-02T03:04:05.000Z', encrypted: false })
    expect(typeof info.producer).toBe('string')
    expect(await ops.info({ name: 'b.pdf', bytes: await pdf([100]) })).toMatchObject({ title: null, author: null, subject: null })
  })

  it('removes the details and metadata from a PDF, keeping its pages and bookmarks', async () => {
    const made = await ops.removeInfo({ name: 'a.pdf', bytes: await titled() })
    const doc = await load(made.bytes)
    expect(made.pages).toBe(2)
    // Before asking for the title: pdf-lib makes an empty details dictionary when asked.
    expect(doc.context.trailerInfo.Info).toBeUndefined()
    expect(doc.getTitle()).toBeUndefined()
    expect(doc.getAuthor()).toBeUndefined()
    expect(doc.catalog.get(PDFLib.PDFName.of('Metadata'))).toBeUndefined()
    expect(doc.catalog.get(PDFLib.PDFName.of('Outlines'))).toBeDefined()
    expect(has(made.bytes, 'Secret plan')).toBe(false)
    // Nothing left over that still holds a title, linked or not.
    const titledObjects = doc.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFLib.PDFDict && o.has(PDFLib.PDFName.of('Title')))
    expect(titledObjects).toEqual([])
  })
})

describe('PDF tools: the companion’s operations', () => {
  it('takes pages out in the order written', async () => {
    const source = { name: 'report.pdf', bytes: await pdfOf(6) }
    const made = await ops.extract(source, '5-3, 1')
    expect(made.numbers).toEqual([5, 4, 3, 1])
    expect(widths(await load(made.bytes))).toEqual([140, 130, 120, 100])
    const wrong = await failure(ops.extract(source, '2-9'))
    expect(wrong.code).toBe('ranges')
    expect(wrong.message).toContain('goes past the last page (6)')
  })

  it('splits per page, or per range, saying which pages no range took', async () => {
    const source = { name: 'report.pdf', bytes: await pdfOf(5) }
    const each = await ops.split(source)
    expect(each.outputs.map((o) => o.pages)).toEqual([1, 1, 1, 1, 1])
    const ranged = await ops.split(source, '1-2, 4')
    expect(ranged.outputs.map((o) => o.pages)).toEqual([2, 1])
    expect(ranged.missing).toEqual([3, 5])
    expect(widths(await load(ranged.outputs[1]!.bytes))).toEqual([130])
    expect((await failure(ops.split({ name: 'long.pdf', bytes: await pdfOf(logic.SERVICE_MAX_FILES + 1) }))).code).toBe('too-many')
  })

  it('turns pages in place, keeping what the file already had', async () => {
    const source = await pdf([100, 110, 120], (doc) => {
      doc.getPage(2).setRotation(PDFLib.degrees(270))
      doc.setTitle('Kept')
    })
    const some = await ops.rotate({ name: 'a.pdf', bytes: source }, 90, '2, 3')
    const doc = await load(some.bytes)
    expect(turns(doc)).toEqual([0, 90, 0])
    expect(some.turned).toBe(2)
    expect(doc.getTitle()).toBe('Kept')
    expect(turns(await load((await ops.rotate({ name: 'a.pdf', bytes: source }, 180)).bytes))).toEqual([180, 180, 90])
  })

  it('makes a PDF from pictures, one page each', async () => {
    const made = await ops.imagesToPdf([
      { name: 'a.png', bytes: png(800, 600) },
      { name: 'b.jpg', bytes: jpeg(2480, 3508) },
    ])
    const doc = await load(made.bytes)
    expect(made.pages).toBe(2)
    expect(widths(doc)).toEqual([600, 595])
    expect((await failure(ops.imagesToPdf([{ name: 'c.pdf', bytes: await pdf([100]) }]))).code).toBe('not-supported')
    // A picture that is a view into a larger buffer (pdf-lib reads a JPEG from its buffer's start).
    const padded = bytes(new Array(64).fill(7), jpeg(300, 200)).subarray(64)
    const viewed = await ops.imagesToPdf([{ name: 'd.jpg', bytes: padded }], { removeInfo: false })
    expect(widths(await load(viewed.bytes))).toEqual([225])
  })

  it('refuses a protected PDF in plain words, but says what it can about it', async () => {
    const locked = await failure(ops.merge([{ name: 'locked.pdf', bytes: ENCRYPTED }]))
    expect(locked).toMatchObject({ code: 'encrypted', file: 'locked.pdf' })
    expect(locked.message).toMatch(/^locked\.pdf is protected with a password/)
    expect(await ops.info({ name: 'locked.pdf', bytes: ENCRYPTED })).toMatchObject({ encrypted: true, title: null, author: null })
  })

  it('says when a file isn’t a PDF, or is broken', async () => {
    expect((await failure(ops.removeInfo({ name: 'a.png', bytes: png(2, 2) }))).code).toBe('not-pdf')
    expect((await failure(ops.merge([{ name: 'notes.txt', bytes: bytes('hello') }]))).code).toBe('not-supported')
    const broken = await failure(ops.merge([{ name: 'broken.pdf', bytes: bytes('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF') }]))
    expect(['damaged', 'no-pages']).toContain(broken.code)
    expect((await failure(ops.build([], [[]]))).code).toBe('no-input')
    expect(new opsLib.PdfToolsError('damaged-image', { file: 'x.jpg' }).message).toBe('x.jpg couldn’t be read as a picture. It may be damaged.')
  })
})

// ---- the pack ----

describe('PDF tools: the manifest', () => {
  const manifest = JSON.parse(readFileSync(join(PACK, 'atelier-pack.json'), 'utf8'))
  type Schema = { type?: string; properties?: Record<string, Schema & { items?: Schema; 'x-atelier-file'?: boolean }>; required?: string[]; additionalProperties?: boolean; items?: Schema; 'x-atelier-file'?: boolean }
  const svc = manifest.provides[0] as { service: string; description: string; agent: boolean; module: string; methods: Record<string, { description: string; input: Schema }> }

  it('passes Atelier’s manifest check', () => {
    const check = validatePack(readPackFolder(PACK))
    expect(check.ok ? [] : check.problems).toEqual([])
  })

  it('is the featured pack Atelier ships, opening PDFs and pictures', () => {
    expect(manifest).toMatchObject({ format: 'atelier-pack', manifestVersion: 2, id: 'pdf-tools', name: 'PDF tools', version: '1.0.0', author: { name: '{brand}' } })
    expect(manifest.contributes.apps).toEqual([{ id: 'main', name: 'PDF tools', root: 'app', entry: 'index.html', build: 'kit', kit: 1, kind: 'tool', icon: 'app/icon.svg' }])
    expect(manifest.contributes.openWith).toEqual([
      { id: 'pdfs', app: 'main', accept: ['application/pdf', '.pdf'] },
      { id: 'pictures', app: 'main', accept: ['image/png', 'image/jpeg', '.png', '.jpg', '.jpeg'] },
    ])
  })

  it('asks for nothing beyond files: no network, no model, no clipboard', () => {
    expect(manifest.permissions).toEqual({ sites: [], network: [], pageScripts: false, notifications: false, model: false, clipboard: false, files: true })
  })

  it('offers the companion its service, from a module outside the app’s folder', () => {
    expect(manifest.provides).toHaveLength(1)
    expect(svc).toMatchObject({ service: 'pdf-tools', agent: true, module: 'svc/pdf.js' })
    expect(Object.keys(svc.methods).sort()).toEqual(['extract', 'imagesToPdf', 'info', 'merge', 'removeInfo', 'rotate', 'split'])
    expect(svc.module.startsWith('app/')).toBe(false)
    expect(manifest.uses).toBeUndefined()
  })

  it('marks every file a method takes as a file, and checks its other inputs', () => {
    for (const [name, method] of Object.entries(svc.methods)) {
      const props = method.input.properties ?? {}
      const fileFields = Object.entries(props).filter(([, p]) => p['x-atelier-file'] === true || p.items?.['x-atelier-file'] === true)
      expect({ name, files: fileFields.length }).toEqual({ name, files: 1 })
      for (const [, field] of fileFields) {
        const file = field.items ?? field
        expect(file).toMatchObject({ type: 'object', 'x-atelier-file': true })
      }
      expect(method.input).toMatchObject({ type: 'object', additionalProperties: false })
      expect(method.input.required?.every((r) => r in props)).toBe(true)
    }
    expect(svc.methods.merge!.input.properties!.files).toMatchObject({ type: 'array', minItems: 1 })
    expect(svc.methods.rotate!.input.properties!.degrees).toMatchObject({ enum: [90, 180, 270] })
  })

  it('tells a companion what each method does, gives back, and how much it takes', () => {
    for (const [name, method] of Object.entries(svc.methods)) {
      expect({ name, ok: method.description.length <= 500 }).toEqual({ name, ok: true })
      expect(method.description).toMatch(/Answers \{/)
      expect(method.description).toContain(`${logic.SERVICE_MAX_BYTES / 1024 / 1024} MB`)
      expect(method.description).toContain('30 seconds')
    }
    expect(svc.methods.split!.description).toContain(`At most ${logic.SERVICE_MAX_FILES} files`)
    expect(svc.description.length).toBeLessThanOrEqual(500)
  })

  it('answers each method with an async function, importing the app’s modules and pdf-lib by path', async () => {
    const source = readFileSync(join(PACK, svc.module), 'utf8')
    const exported = [...source.matchAll(/^export async function (\w+)\(/gm)].map((m) => m[1])
    expect(exported.sort()).toEqual(Object.keys(svc.methods).sort())
    const imports = [...source.matchAll(/^import (.+) from '([^']+)'/gm)]
    expect(imports.length).toBeGreaterThan(0)
    for (const [, names, from] of imports) {
      // The tool host has no import map: only paths in the pack's origin resolve.
      expect({ from, byPath: /^\/(app\/[\w-]+\.js|__atelier\/kit\/1\/.+\.m?js)$/.test(from ?? '') }).toEqual({ from, byPath: true })
      const base = /^\/app\/([\w-]+)\.js$/.exec(from ?? '')?.[1]
      if (!base) continue
      const mod = (await import(`../src/firstParty/featured/pdf-tools/app/${base}.js`)) as Record<string, unknown>
      for (const name of (names ?? '').replace(/[{}]/g, '').split(',').map((n) => n.trim()).filter(Boolean)) expect({ from, name, found: name in mod }).toEqual({ from, name, found: true })
    }
    expect(source).toContain("from '/__atelier/kit/1/pdf-lib/pdf-lib.esm.min.js'")
  })
})

describe('PDF tools: words', () => {
  const nl = i18n.TABLES.nl ?? {}
  const unescape = (s: string): string => s.replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c))

  /** Every English text the page shows: data-t and data-t-label in the HTML, t('…') in the scripts, and the turns pages.js passes to t. */
  function texts(): string[] {
    const out = new Set<string>()
    const html = readFileSync(join(APP, 'index.html'), 'utf8')
    for (const m of html.matchAll(/<\w+[^>]*\sdata-t(?=[\s>])[^>]*>([^<]*)</g)) out.add((m[1] ?? '').trim())
    for (const m of html.matchAll(/aria-label="([^"]*)"[^>]*data-t-label/g)) out.add(m[1] ?? '')
    for (const file of readdirSync(APP).filter((f) => f.endsWith('.js'))) {
      const source = readFileSync(join(APP, file), 'utf8')
      for (const m of source.matchAll(/\bt\(\s*(?:[^'()]*?\?\s*)?'((?:[^'\\]|\\.)*)'(?:\s*:\s*'((?:[^'\\]|\\.)*)')?/g)) {
        out.add(unescape(m[1] ?? ''))
        if (m[2]) out.add(unescape(m[2]))
      }
      const turns = /const TURNS = \{([\s\S]*?)\}\n/.exec(source)?.[1]
      if (turns) for (const m of turns.matchAll(/'((?:[^'\\]|\\.)*)'/g)) out.add(m[1] ?? '')
    }
    out.delete('')
    return [...out]
  }

  it('finds the page’s texts', () => {
    const found = texts()
    expect(found.length).toBeGreaterThan(100)
    expect(found).toContain('Add PDFs or pictures')
    expect(found).toContain('{n} of {total} selected')
    expect(found).toContain('Turned {n} pages left.')
    expect(found).toContain('upside down')
  })

  it('has every text in Dutch', () => {
    expect(texts().filter((text) => !(text in nl))).toEqual([])
  })

  it('keeps the same {placeholders} in Dutch', () => {
    const names = (s: string): string[] => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? '').sort()
    for (const [en, translated] of Object.entries(nl)) expect({ en, names: names(translated) }).toEqual({ en, names: names(en) })
  })

  it('names saved files in the person’s words, with the same blanks as the English', () => {
    for (const key of ['{name} (edited)', '{name} (merged)', '{name} (page {pages})', '{name} (pages {pages})', '{name} ({n} pages)']) expect(Object.values(logic.NAME_WORDS)).toContain(key)
  })
})

describe('PDF tools: the pack’s files', () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name)
      return statSync(path).isDirectory() ? files(path) : [path]
    })
  const all = files(PACK)

  it('has the app’s entry page, icon and service module', () => {
    const rel = all.map((f) => f.slice(PACK.length + 1).replace(/\\/g, '/'))
    expect(rel).toEqual(expect.arrayContaining(['atelier-pack.json', 'app/index.html', 'app/icon.svg', 'app/logic.js', 'app/ops.js', 'svc/pdf.js']))
  })

  it('starts every source file with the licence header', () => {
    for (const file of all.filter((f) => /\.(js|css|html|svg)$/.test(f))) {
      const head = readFileSync(file, 'utf8').slice(0, 400)
      expect({ file, licensed: head.includes('Mozilla Public') && head.includes('https://mozilla.org/MPL/2.0/') }).toEqual({ file, licensed: true })
    }
  })

  it('keeps its code readable and small enough to review whole', () => {
    let reviewed = 0
    for (const file of all.filter((f) => /\.(m?js|html?|svg)$/.test(f))) {
      const source = readFileSync(file, 'utf8')
      reviewed += Buffer.byteLength(source)
      expect({ file, longest: Math.max(...source.split('\n').map((l) => l.length)) <= 2000 }).toEqual({ file, longest: true })
    }
    expect(reviewed).toBeLessThan(1024 * 1024)
  })

  it('keeps the rules and the PDF work free of the page', () => {
    for (const name of ['logic.js', 'ops.js']) {
      const source = readFileSync(join(APP, name), 'utf8')
      const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
      expect({ name, dom: /\b(document|window|navigator|self|globalThis)\.\w/.test(code) }).toEqual({ name, dom: false })
      expect({ name, imports: [...source.matchAll(/^import .+ from '([^']+)'/gm)].map((m) => m[1]).filter((from) => from !== './logic.js') }).toEqual({ name, imports: [] })
    }
  })

  it('takes its look from Atelier UI, with no colours of its own', () => {
    const html = readFileSync(join(APP, 'index.html'), 'utf8')
    expect(html).toContain('href="/__atelier/kit/1/atelier-kit/ui.css"')
    const css = readFileSync(join(APP, 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i)
    // The thumbnail box in CSS is the one logic.js draws for.
    expect(css).toContain(`--thumb-w: ${logic.THUMB_BOX.width}px`)
    expect(css).toContain(`--thumb-h: ${logic.THUMB_BOX.height}px`)
  })

  it('reaches nothing outside the pack', () => {
    for (const file of all.filter((f) => f.endsWith('.js'))) {
      const source = readFileSync(file, 'utf8')
      expect({ file, remote: /https?:\/\/(?!mozilla\.org|www\.w3\.org)/.test(source) }).toEqual({ file, remote: false })
    }
  })

  it('loads pdf.js and pdf-lib from the kit: by name in the page, by path in workers and the service', () => {
    const read = (path: string): string => readFileSync(join(PACK, path), 'utf8')
    expect(read('app/render.js')).toContain("from 'pdfjs-dist'")
    expect(read('app/render.js')).toContain("workerSrc = '/__atelier/kit/1/pdfjs/pdf.worker.min.mjs'")
    expect(read('app/worker.js')).toContain("from '/__atelier/kit/1/pdf-lib/pdf-lib.esm.min.js'")
    expect(read('app/work.js')).toContain("import('pdf-lib')")
  })
})
