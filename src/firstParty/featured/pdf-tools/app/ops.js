/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The PDF work, shared by the page (in its worker, worker.js) and the
// companion's service (svc/pdf.js): putting pages together into a new PDF,
// and turning, reading or tidying one. It has no DOM and doesn't import
// pdf-lib itself: each caller passes the module it loaded (the page by its
// import map's name, the worker and the service by the kit's path, the tests
// from node_modules), so the same code runs in all of them.
//
// A new PDF is made by copying pages, which leaves the old file's own parts
// behind: its document details, bookmarks, form and links between pages. That
// is also what keeps an extract small. Turning pages and removing the details
// change the file in place instead, so the rest of it stays.
import { SERVICE_MAX_FILES, fill, imagePageSize, isPdf, jpegOrientation, normaliseRotation, orientationPlan, pageNumberPlacement, pagesOf, parseRanges, sniffKind, splitPlan, stripJpegMetadata } from './logic.js'

const MESSAGES = {
  'not-pdf': '{name} isn’t a PDF.',
  'not-supported': '{name} isn’t a PDF, PNG or JPEG.',
  encrypted: '{name} is protected with a password or locked against changes, so its pages can’t be used. Remove the protection first.',
  damaged: '{name} couldn’t be read as a PDF. It may be damaged.',
  'damaged-image': '{name} couldn’t be read as a picture. It may be damaged.',
  'no-pages': '{name} has no pages.',
  'no-input': 'There are no pages to put in a PDF.',
  ranges: 'Those pages aren’t in {name}: {detail}.',
  'too-many': 'That makes more than {detail} files. Give fewer, longer ranges.',
  failed: 'Something went wrong with {name}: {detail}',
}

/** What went wrong, as a code the page puts in its own words, with an English message for the companion. */
export class PdfToolsError extends Error {
  constructor(code, { file = null, detail = '' } = {}) {
    super(fill(MESSAGES[code] ?? MESSAGES.failed, { name: file ?? 'The file', detail }))
    this.name = 'PdfToolsError'
    this.code = code
    this.file = file
    this.detail = detail
  }
}

/** A parseRanges problem in English words, for the companion. */
export function rangeProblem(result, count) {
  if (result.reason === 'empty') return 'no pages were given'
  if (result.reason === 'outside') return `“${result.part}” goes past the last page (${count})`
  if (result.reason === 'zero') return `“${result.part}”: pages count from 1`
  return `“${result.part}” isn’t a page or a range such as 1-3`
}

/**
 * The operations, made with the pdf-lib module the caller loaded. A file is
 * { name, bytes }; a source for build is { id, name, bytes, kind?, doc? }
 * (kind 'pdf', 'png' or 'jpeg' is found from the bytes when missing; doc is
 * a PDF already opened with openPdf).
 */
export function createOps(lib) {
  const { PDFDocument, PDFName, PDFArray, PDFDict, PDFRef, StandardFonts, degrees, rgb } = lib
  const LOAD = { ignoreEncryption: true, updateMetadata: false, parseSpeed: lib.ParseSpeeds?.Fastest ?? Infinity }
  const SAVE = { useObjectStreams: true, addDefaultPage: false, objectsPerTick: Infinity }
  const key = (text) => PDFName.of(text)
  const reason = (err) => String(err?.message ?? err)

  /**
   * Reads a PDF with pdf-lib. A protected one is refused: pdf-lib can't
   * decrypt, so its pages would come out unreadable. `allowEncrypted` is for
   * reading what it says about itself, and nothing else.
   */
  async function openPdf(bytes, file, { allowEncrypted = false } = {}) {
    if (!isPdf(bytes)) throw new PdfToolsError('not-pdf', { file })
    let doc
    try {
      doc = await PDFDocument.load(bytes, LOAD)
    } catch (err) {
      throw new PdfToolsError('damaged', { file, detail: reason(err) })
    }
    if (doc.isEncrypted) {
      if (allowEncrypted) return doc
      throw new PdfToolsError('encrypted', { file })
    }
    let count = 0
    try {
      count = doc.getPageCount()
    } catch (err) {
      throw new PdfToolsError('damaged', { file, detail: reason(err) })
    }
    if (count === 0) throw new PdfToolsError('no-pages', { file })
    return doc
  }

  /** A destination that names a page object of the same file. */
  function pointsAtPage(value, context) {
    const dest = value instanceof PDFRef ? context.lookup(value) : value
    return dest instanceof PDFArray && dest.size() > 0 && dest.get(0) instanceof PDFRef
  }

  function isInternalLink(annot, context) {
    if (annot.get(key('Subtype')) !== key('Link')) return false
    if (pointsAtPage(annot.get(key('Dest')), context)) return true
    const action = annot.lookupMaybe(key('A'), PDFDict)
    return Boolean(action && action.get(key('S')) === key('GoTo') && pointsAtPage(action.get(key('D')), context))
  }

  /**
   * Readies a file's pages to be copied. A copied page brings everything it
   * points at, so links to other pages, an annotation's note of its own page
   * and article threads would drag the rest of the file along: they go. With
   * `stripMetadata`, so do the pages' own metadata and other programs' notes.
   */
  function preparePages(doc, { stripMetadata }) {
    const context = doc.context
    for (const page of doc.getPages()) {
      const node = page.node
      node.delete(key('B'))
      if (stripMetadata) {
        node.delete(key('Metadata'))
        node.delete(key('PieceInfo'))
      }
      const annots = node.lookupMaybe(key('Annots'), PDFArray)
      if (!annots) continue
      const kept = []
      for (let i = 0; i < annots.size(); i++) {
        const entry = annots.get(i)
        const annot = entry instanceof PDFRef ? context.lookup(entry) : entry
        if (annot instanceof PDFDict) {
          annot.delete(key('P'))
          if (isInternalLink(annot, context)) continue
        }
        kept.push(entry)
      }
      if (kept.length !== annots.size()) node.set(key('Annots'), context.obj(kept))
    }
  }

  /** Bytes that start their own buffer: pdf-lib reads a JPEG from its buffer's start, whatever the view. */
  const own = (bytes) => (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice())

  /** Puts a picture in a new document, with how to show it (its Exif orientation). */
  async function embedPicture(out, source, stripMetadata) {
    try {
      if (source.kind === 'png') return { image: await out.embedPng(own(source.bytes)), plan: orientationPlan(1) }
      if (source.kind === 'jpeg') {
        const plan = orientationPlan(jpegOrientation(source.bytes))
        return { image: await out.embedJpg(own(stripMetadata ? stripJpegMetadata(source.bytes) : source.bytes)), plan }
      }
    } catch (err) {
      throw new PdfToolsError('damaged-image', { file: source.name, detail: reason(err) })
    }
    throw new PdfToolsError('not-supported', { file: source.name })
  }

  /** Copies the document details (title, author, …) from one PDF to another, dated now. */
  function copyInfo(from, to) {
    const read = (fn) => {
      try {
        return fn()
      } catch {
        return undefined
      }
    }
    const title = read(() => from.getTitle())
    const author = read(() => from.getAuthor())
    const subject = read(() => from.getSubject())
    const keywords = read(() => from.getKeywords())
    const creator = read(() => from.getCreator())
    const producer = read(() => from.getProducer())
    const created = read(() => from.getCreationDate())
    if (title) to.setTitle(title)
    if (author) to.setAuthor(author)
    if (subject) to.setSubject(subject)
    if (keywords) to.setKeywords([keywords])
    if (creator) to.setCreator(creator)
    if (producer) to.setProducer(producer)
    if (created) to.setCreationDate(created)
    to.setModificationDate(new Date())
  }

  /** A small grey number at the bottom of every page, upright however the page is turned. */
  async function numberPages(out) {
    const font = await out.embedFont(StandardFonts.Helvetica)
    out.getPages().forEach((page, i) => {
      const text = String(i + 1)
      const spot = pageNumberPlacement(page.getCropBox(), page.getRotation().angle, (size) => font.widthOfTextAtSize(text, size))
      page.drawText(text, { x: spot.x, y: spot.y, size: spot.size, font, color: rgb(0.36, 0.36, 0.36), rotate: degrees(spot.rotate) })
    })
  }

  /**
   * One new PDF from `parts` ([{ source, page, rotate }]: page counts from 0
   * in a PDF; a picture is one page), with the opened PDFs in `opened`. Pages
   * from one file are copied together, so they share its fonts and pictures in
   * the result; a page used twice is copied twice.
   */
  async function assemble(parts, sources, opened, { removeInfo, pageNumbers }) {
    if (parts.length === 0) throw new PdfToolsError('no-input')
    const out = await PDFDocument.create({ updateMetadata: false })
    const copied = new Array(parts.length)
    const batches = new Map()
    for (const [at, part] of parts.entries()) {
      const doc = opened.get(part.source)
      if (!doc) continue
      if (!(Number.isInteger(part.page) && part.page >= 0 && part.page < doc.getPageCount())) {
        throw new PdfToolsError('ranges', { file: sources.get(part.source)?.name, detail: `page ${Number(part.page) + 1}` })
      }
      if (!batches.has(part.source)) batches.set(part.source, [])
      const list = batches.get(part.source)
      let batch = list.find((b) => !b.some((e) => e.page === part.page))
      if (!batch) list.push((batch = []))
      batch.push({ at, page: part.page })
    }
    for (const [id, list] of batches) {
      for (const batch of list) {
        const pages = await out.copyPages(opened.get(id), batch.map((e) => e.page))
        batch.forEach((e, k) => (copied[e.at] = pages[k]))
      }
    }
    const pictures = new Map()
    for (const [at, part] of parts.entries()) {
      const extra = normaliseRotation(part.rotate)
      if (copied[at]) {
        const page = out.addPage(copied[at])
        if (extra) page.setRotation(degrees(normaliseRotation(page.getRotation().angle + extra)))
        continue
      }
      const source = sources.get(part.source)
      if (!source) throw new PdfToolsError('no-input')
      if (!pictures.has(part.source)) pictures.set(part.source, await embedPicture(out, source, removeInfo))
      const { image, plan } = pictures.get(part.source)
      const size = imagePageSize(image.width, image.height)
      const page = out.addPage([size.width, size.height])
      // A negative width or height draws the picture mirrored, in the same place.
      page.drawImage(image, {
        x: plan.flipH ? size.width : 0,
        y: plan.flipV ? size.height : 0,
        width: plan.flipH ? -size.width : size.width,
        height: plan.flipV ? -size.height : size.height,
      })
      const turn = normaliseRotation(plan.rotate + extra)
      if (turn) page.setRotation(degrees(turn))
    }
    if (pageNumbers) await numberPages(out)
    if (!removeInfo) {
      const first = parts.find((p) => opened.has(p.source))
      if (first) copyInfo(opened.get(first.source), out)
    }
    return { bytes: await out.save(SAVE), pages: parts.length }
  }

  /**
   * Makes PDFs from the pages of some files: `documents` is a list of page
   * lists ([[{ source, page, rotate }]]), one for each PDF to make. Each file
   * is read once, however many PDFs use it. onProgress gets a fraction from 0
   * to 1. Returns [{ bytes, pages }].
   */
  async function build(sourceList, documents, { removeInfo = true, pageNumbers = false } = {}, onProgress = () => undefined) {
    const sources = new Map(sourceList.map((s) => [s.id, { ...s, kind: s.kind ?? (s.doc ? 'pdf' : sniffKind(s.bytes)) }]))
    const needed = [...new Set(documents.flat().map((p) => p.source))]
    const opened = new Map()
    const steps = needed.length + documents.length
    let done = 0
    for (const id of needed) {
      const source = sources.get(id)
      if (!source) throw new PdfToolsError('no-input')
      if (source.kind === 'pdf') {
        const doc = source.doc ?? (await openPdf(source.bytes, source.name))
        preparePages(doc, { stripMetadata: removeInfo })
        opened.set(id, doc)
      } else if (source.kind !== 'png' && source.kind !== 'jpeg') {
        throw new PdfToolsError('not-supported', { file: source.name })
      }
      onProgress(++done / steps)
    }
    const outputs = []
    for (const parts of documents) {
      outputs.push(await assemble(parts, sources, opened, { removeInfo, pageNumbers }))
      onProgress(++done / steps)
    }
    return outputs
  }

  /** A PDF opened once, with its page count and the pages some ranges name. */
  async function openWithPages(file, text) {
    const doc = await openPdf(file.bytes, file.name)
    const count = doc.getPageCount()
    const parsed = parseRanges(text, count)
    if (!parsed.ok) throw new PdfToolsError('ranges', { file: file.name, detail: rangeProblem(parsed, count) })
    return { doc, count, numbers: pagesOf(parsed.ranges) }
  }

  const single = (file, doc) => [{ id: 0, name: file.name, bytes: file.bytes, kind: 'pdf', doc }]
  const pagesFrom = (numbers) => numbers.map((n) => ({ source: 0, page: n - 1, rotate: 0 }))

  return {
    openPdf,
    build,

    /** Every page of some PDFs (a PNG or JPEG picture is a page), in order, as one PDF. Returns { bytes, pages }. */
    async merge(files, options = {}) {
      const sources = []
      const parts = []
      for (const [id, file] of files.entries()) {
        const kind = sniffKind(file.bytes)
        if (kind === 'pdf') {
          const doc = await openPdf(file.bytes, file.name)
          sources.push({ id, name: file.name, bytes: file.bytes, kind, doc })
          for (let page = 0; page < doc.getPageCount(); page++) parts.push({ source: id, page, rotate: 0 })
        } else if (kind === 'png' || kind === 'jpeg') {
          sources.push({ id, name: file.name, bytes: file.bytes, kind })
          parts.push({ source: id, page: 0, rotate: 0 })
        } else {
          throw new PdfToolsError('not-supported', { file: file.name })
        }
      }
      const [out] = await build(sources, [parts], options)
      return out
    },

    /** The pages "1-3, 5" of a PDF (in the order written) as a new PDF. Returns { bytes, pages, numbers }. */
    async extract(file, text, options = {}) {
      const { doc, numbers } = await openWithPages(file, text)
      const [out] = await build(single(file, doc), [pagesFrom(numbers)], options)
      return { ...out, numbers }
    },

    /**
     * A PDF as several: one per range of "1-3, 4-8", or one per page with no
     * ranges. Returns { outputs: [{ bytes, pages }], parts, missing (the pages
     * in no range), count }. At most SERVICE_MAX_FILES files.
     */
    async split(file, text = '', options = {}) {
      const doc = await openPdf(file.bytes, file.name)
      const count = doc.getPageCount()
      const plan = splitPlan(count, text)
      if (!plan.ok) throw new PdfToolsError('ranges', { file: file.name, detail: rangeProblem(plan, count) })
      if (plan.parts.length > SERVICE_MAX_FILES) throw new PdfToolsError('too-many', { file: file.name, detail: String(SERVICE_MAX_FILES) })
      const outputs = await build(single(file, doc), plan.parts.map((part) => pagesFrom(part.pages)), options)
      return { outputs, parts: plan.parts, missing: plan.missing, count }
    },

    /** PNG and JPEG pictures as a PDF, a page each, the way up each is meant to be seen. Returns { bytes, pages }. */
    async imagesToPdf(files, options = {}) {
      const sources = files.map((f, id) => ({ id, name: f.name, bytes: f.bytes, kind: sniffKind(f.bytes) }))
      for (const s of sources) if (s.kind !== 'png' && s.kind !== 'jpeg') throw new PdfToolsError('not-supported', { file: s.name })
      const [out] = await build(sources, [sources.map((s) => ({ source: s.id, page: 0, rotate: 0 }))], options)
      return out
    },

    /** Turns pages of a PDF clockwise ("2, 4"; every page when no ranges), keeping the rest of the file as it was. */
    async rotate(file, by, text = '') {
      const doc = await openPdf(file.bytes, file.name)
      const pages = doc.getPages()
      let chosen = null
      if (String(text ?? '').trim()) {
        const parsed = parseRanges(text, pages.length)
        if (!parsed.ok) throw new PdfToolsError('ranges', { file: file.name, detail: rangeProblem(parsed, pages.length) })
        chosen = new Set(pagesOf(parsed.ranges))
      }
      const turn = normaliseRotation(by)
      pages.forEach((page, i) => {
        if (!chosen || chosen.has(i + 1)) page.setRotation(degrees(normaliseRotation(page.getRotation().angle + turn)))
      })
      return { bytes: await doc.save(SAVE), pages: pages.length, turned: chosen ? chosen.size : pages.length }
    },

    /** A PDF without its document details and metadata, otherwise as it was. Returns { bytes, pages }. */
    async removeInfo(file) {
      const doc = await openPdf(file.bytes, file.name)
      const context = doc.context
      const drop = (dict, name) => {
        const value = dict.get(key(name))
        if (value instanceof PDFRef) context.delete(value)
        dict.delete(key(name))
      }
      // pdf-lib writes every object it holds, so the old details are deleted, not only unlinked.
      const info = context.trailerInfo.Info
      if (info instanceof PDFRef) context.delete(info)
      context.trailerInfo.Info = undefined
      drop(doc.catalog, 'Metadata')
      drop(doc.catalog, 'PieceInfo')
      for (const page of doc.getPages()) {
        drop(page.node, 'Metadata')
        drop(page.node, 'PieceInfo')
      }
      return { bytes: await doc.save(SAVE), pages: doc.getPageCount() }
    },

    /** What a PDF says about itself. For a protected one: whether it is, and its page count when that can be read. */
    async info(file) {
      const doc = await openPdf(file.bytes, file.name, { allowEncrypted: true })
      const encrypted = doc.isEncrypted
      const read = (fn) => {
        if (encrypted) return null
        try {
          return fn() ?? null
        } catch {
          return null
        }
      }
      const date = (fn) => {
        const d = read(fn)
        return d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString() : null
      }
      let pages = null
      try {
        pages = doc.getPageCount()
      } catch {
        if (!encrypted) throw new PdfToolsError('damaged', { file: file.name })
      }
      return {
        pages,
        title: read(() => doc.getTitle()),
        author: read(() => doc.getAuthor()),
        subject: read(() => doc.getSubject()),
        producer: read(() => doc.getProducer()),
        created: date(() => doc.getCreationDate()),
        modified: date(() => doc.getModificationDate()),
        encrypted,
      }
    },
  }
}
