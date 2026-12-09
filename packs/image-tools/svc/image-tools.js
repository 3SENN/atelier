/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Image tools as a service the person's companion (and other packs) can call
// (docs/apps.md › Services): "make these pictures smaller" ends here, in the
// pack's own code, on this computer. It runs in Atelier's hidden tool host
// page for this pack, which has no import map and allows no workers, so it
// imports the app's modules by path and makes one picture at a time itself,
// with the encoder the app's workers use (encode.js) and the same rules
// (logic.js). Pictures come in as files Atelier hands over ({ name, type,
// size, url }); results go back through atelier.files.output.
import { processJob } from '/app/encode.js'
import { HEADER_BYTES, MAX_PIXELS, SERVICE_LIMITS, detectType, outputName, pictureInfo, planOutput, serviceFailure, serviceFiles, serviceResult, serviceSettings, serviceTotals, uniqueNames } from '/app/logic.js'
import { drawSvg, loadSvg } from '/app/processor.js'

/** An error whose code serviceFailure explains. */
const failure = (code) => Object.assign(new Error(code), { code })

const reasonFor = (err) => (err?.code ? serviceFailure(err.code, err) : String(err?.message ?? err))

async function fetchBlob(file) {
  const response = await fetch(file.url).catch(() => null)
  if (!response?.ok) throw failure('read')
  return response.blob()
}

/** The first `max` bytes of a file, without reading the rest of a big one. */
async function readHead(file, max) {
  const response = await fetch(file.url, { headers: { Range: `bytes=0-${max - 1}` } }).catch(() => null)
  if (!response?.ok) throw failure('read')
  if (!response.body) return new Uint8Array(await response.arrayBuffer()).subarray(0, max)
  const reader = response.body.getReader()
  const out = new Uint8Array(max)
  let length = 0
  while (length < max) {
    const { done, value } = await reader.read()
    if (done) break
    const take = Math.min(value.length, max - length)
    out.set(value.subarray(0, take), length)
    length += take
  }
  void reader.cancel().catch(() => undefined)
  return out.subarray(0, length)
}

/** Makes one picture: { blob, type, size, width, height, capped }, and the bytes it started from. */
async function makeOne(file, settings) {
  const blob = await fetchBlob(file)
  const head = new Uint8Array(await blob.slice(0, 4096).arrayBuffer())
  const type = detectType({ name: file.name, type: file.type || blob.type, head })
  if (!type) throw failure('type')
  if (type !== 'image/svg+xml') return { from: blob.size, made: await processJob({ blob, sourceType: type, settings, preview: false }) }
  // An SVG is drawn at the size it is saved at, so it stays sharp (as the app does, in its page).
  const svg = await loadSvg(blob)
  try {
    const plan = planOutput(svg.size, settings, MAX_PIXELS)
    const bitmap = drawSvg(svg, plan.drawWidth, plan.drawHeight)
    return { from: blob.size, made: await processJob({ bitmap, sourceSize: svg.size, sourceType: type, settings, preview: false }) }
  } finally {
    svg.release()
  }
}

/**
 * convert({ files, format?, quality?, percent?, maxWidth?, maxHeight? }):
 * each picture made again in the format and size asked, without its hidden
 * details. Answers { files, results, total, failed? }: files are the new
 * pictures, results say what each became, failed lists what wasn't done.
 */
export async function convert(input) {
  const files = serviceFiles(input, SERVICE_LIMITS.convert)
  const settings = serviceSettings(input)
  const output = globalThis.atelier?.files?.output
  if (typeof output !== 'function') throw new Error('This version of Atelier can’t take files back from Image tools.')
  const deadline = Date.now() + SERVICE_LIMITS.budgetMs
  const outputs = []
  const results = []
  const failed = []
  const names = []
  for (const file of files) {
    if (Date.now() > deadline) {
      failed.push({ source: file.name, reason: serviceFailure('time') })
      continue
    }
    try {
      const { from, made } = await makeOne(file, settings)
      const bytes = new Uint8Array(await made.blob.arrayBuffer())
      if (bytes.length > SERVICE_LIMITS.outputBytes) throw failure('output')
      // Two pictures called photo.jpg come back as photo.webp and photo (2).webp.
      const name = uniqueNames([...names, outputName(file.name, made.type)]).at(-1)
      outputs.push(await output(name, bytes, made.type))
      names.push(name)
      results.push(serviceResult(file.name, name, from, made))
    } catch (err) {
      failed.push({ source: file.name, reason: reasonFor(err) })
    }
  }
  return { files: outputs, results, total: serviceTotals(results), ...(failed.length > 0 ? { failed } : {}) }
}

/** The size of a picture whose header doesn't say, by decoding it. */
async function measure(file, type) {
  const blob = await fetchBlob(file)
  if (type === 'image/svg+xml') {
    const svg = await loadSvg(blob)
    svg.release()
    return svg.size
  }
  let bitmap
  try {
    bitmap = await createImageBitmap(blob)
  } catch {
    throw failure('decode')
  }
  const size = { width: bitmap.width, height: bitmap.height }
  bitmap.close()
  return size
}

/**
 * info({ files }): each picture's type, size in bytes, and width and height
 * as it is shown, from its header; decoded only when the header doesn't say.
 * Answers { results: [{ name, type, format, size, width, height }] }, with
 * { name, error } for a file it can't read.
 */
export async function info(input) {
  const files = serviceFiles(input, SERVICE_LIMITS.info)
  const deadline = Date.now() + SERVICE_LIMITS.budgetMs
  const results = []
  for (const file of files) {
    if (Date.now() > deadline) {
      results.push({ name: file.name, error: serviceFailure('time') })
      continue
    }
    try {
      const found = pictureInfo(file, await readHead(file, HEADER_BYTES))
      if (!found) throw failure('type')
      if (found.width === null) Object.assign(found, await measure(file, found.type))
      results.push(found)
    } catch (err) {
      results.push({ name: file.name, error: reasonFor(err) })
    }
  }
  return { results }
}
