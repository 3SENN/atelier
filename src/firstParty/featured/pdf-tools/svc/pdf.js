/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// PDF tools as a service the person's companion (and other packs) can call
// (docs/apps.md › Services): "merge these PDFs" or "take pages 3 to 5 out of
// this" ends here, in the pack's own code, on this computer. Atelier runs it
// in the pack's hidden tool host page, which has no import map and no
// workers, so pdf-lib and the app's own modules (ops.js, the same PDF work the
// app's worker does, and logic.js) are imported by path. Nothing is drawn, so
// pdf.js isn't needed, and nothing is sent anywhere.
//
// Files come in as { name, type, size, url } (Atelier swaps the caller's
// { $file } for one) and are read from the pack's own origin. Made files go
// back through atelier.files.output, whose placeholder goes in the answer and
// becomes a real file for the caller. A call has 30 seconds, so one call
// reads at most SERVICE_MAX_BYTES.
import * as PDFLib from '/__atelier/kit/1/pdf-lib/pdf-lib.esm.min.js'
import { createOps } from '/app/ops.js'
import { NAME_WORDS, SERVICE_MAX_BYTES, documentName, fileName, fill, formatBytes, formatRanges, pagesName, partName, stemOf, uniqueNames } from '/app/logic.js'

const ops = createOps(PDFLib)

/** Reads the files a call was given, in order, refusing more than a call can finish in time. */
async function read(files) {
  const list = Array.isArray(files) ? files : [files]
  if (list.length === 0 || list.some((f) => !f || typeof f.url !== 'string')) throw new Error('Give the PDFs as files, not as text.')
  const declared = list.reduce((n, f) => n + (Number(f.size) || 0), 0)
  if (declared > SERVICE_MAX_BYTES) throw tooLarge(declared)
  const out = []
  let total = 0
  for (const file of list) {
    const response = await fetch(file.url).catch(() => null)
    if (!response?.ok) throw new Error(`${file.name || 'A file'} couldn’t be read.`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    total += bytes.length
    if (total > SERVICE_MAX_BYTES) throw tooLarge(total)
    out.push({ name: String(file.name || 'document.pdf'), bytes })
  }
  return out
}

function tooLarge(bytes) {
  return new Error(`These files come to ${formatBytes(bytes)}; PDF tools takes up to ${formatBytes(SERVICE_MAX_BYTES)} in one call. Open them in the PDF tools app instead.`)
}

/** Hands a made PDF to the caller: the placeholder Atelier turns into a real file. */
function output(name, bytes) {
  const put = globalThis.atelier?.files?.output
  if (typeof put !== 'function') throw new Error('This version of Atelier can’t take files back from PDF tools.')
  return put(name, bytes, 'application/pdf')
}

/** The document details (title, author, dates) stay only when the caller asks, as in the app. */
const options = (input) => ({ removeInfo: input?.keepInfo !== true })

/** merge({ files, keepInfo? }): every page of each file, in order, as one PDF. Answers { file, pages }. */
export async function merge(input) {
  const files = await read(input.files)
  const made = await ops.merge(files, options(input))
  return { file: await output(documentName(files.map((f) => stemOf(f.name)), NAME_WORDS), made.bytes), pages: made.pages }
}

/** extract({ file, pages, keepInfo? }): the pages "1-3, 5" as a new PDF. Answers { file, pages }. */
export async function extract(input) {
  const [file] = await read(input.file)
  const made = await ops.extract(file, input.pages, options(input))
  return { file: await output(pagesName(stemOf(file.name), made.numbers, NAME_WORDS), made.bytes), pages: made.pages }
}

/** split({ file, ranges?, keepInfo? }): a PDF per range, or per page. Answers { files, ranges, notIncluded? }. */
export async function split(input) {
  const [file] = await read(input.file)
  const made = await ops.split(file, input.ranges ?? '', options(input))
  const stem = stemOf(file.name)
  const names = uniqueNames(made.parts.map((part) => partName(stem, part, made.count)))
  const files = []
  for (const [i, out] of made.outputs.entries()) files.push(await output(names[i], out.bytes))
  const answer = { files, ranges: made.parts.map((p) => formatRanges(p.pages, '-')) }
  if (made.missing.length > 0) answer.notIncluded = formatRanges(made.missing, '-')
  return answer
}

/** rotate({ file, degrees, pages? }): pages turned clockwise, the rest of the file kept. Answers { file, pages, turned }. */
export async function rotate(input) {
  const [file] = await read(input.file)
  const made = await ops.rotate(file, Number(input.degrees), input.pages ?? '')
  const name = fileName(fill(NAME_WORDS.rotated, { name: stemOf(file.name) }), 'pdf')
  return { file: await output(name, made.bytes), pages: made.pages, turned: made.turned }
}

/** imagesToPdf({ files, keepInfo? }): PNG and JPEG pictures as one PDF, a page each. Answers { file, pages }. */
export async function imagesToPdf(input) {
  const files = await read(input.files)
  const made = await ops.imagesToPdf(files, options(input))
  const stem = stemOf(files[0]?.name, 'pictures')
  const name = fileName(files.length > 1 ? fill(NAME_WORDS.many, { name: stem, n: files.length }) : stem, 'pdf')
  return { file: await output(name, made.bytes), pages: made.pages }
}

/** info({ file }): what a PDF says about itself. Answers { pages, title, author, subject, producer, created, modified, encrypted }. */
export async function info(input) {
  const [file] = await read(input.file)
  return ops.info(file)
}

/** removeInfo({ file }): the PDF without its document details and metadata. Answers { file, pages }. */
export async function removeInfo(input) {
  const [file] = await read(input.file)
  const made = await ops.removeInfo(file)
  return { file: await output(fileName(stemOf(file.name), 'pdf'), made.bytes), pages: made.pages }
}
