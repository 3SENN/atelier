/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Makes one picture: decode it, resize, turn and flip it on an
// OffscreenCanvas, encode it in the chosen format, and draw a small thumbnail
// of the result. It runs in a worker (worker.js), so the page stays smooth
// while a large picture is worked on; when workers can't start, the page runs
// it itself (processor.js), and the companion's service runs it in Atelier's
// tool host (svc/image-tools.js). It touches no page and keeps nothing: each decoded
// picture is closed and each canvas emptied as soon as it has been used.
import { DECODE_LIMIT, HEADER_BYTES, MAX_PIXELS, PREVIEW_BOX, backgroundFor, decodeWidthFor, drawSteps, encodeOptions, orientedSize, outputType, planOutput, previewSize, readImageSize } from './logic.js'

/** An error the page can explain: 'decode' (not a picture it can read), 'too-large' or 'encode'. */
function failure(code, extra = {}) {
  return Object.assign(new Error(code), { code, ...extra })
}

/**
 * The picture as an ImageBitmap, with its full size (source). A picture over
 * the pixel limit is decoded straight to about that limit, so a 200-megapixel
 * photo never sits in memory at full size; one far beyond it isn't opened.
 * An SVG arrives already drawn by the page (workers can't draw SVG).
 */
async function decode(job) {
  if (job.bitmap) return { bitmap: job.bitmap, source: job.sourceSize }
  const head = new Uint8Array(await job.blob.slice(0, HEADER_BYTES).arrayBuffer())
  const header = readImageSize(head)
  const pixels = header ? header.width * header.height : 0
  if (pixels > DECODE_LIMIT) throw failure('too-large', { pixels })
  let bitmap
  try {
    bitmap = pixels > MAX_PIXELS ? await createImageBitmap(job.blob, { resizeWidth: decodeWidthFor(header, MAX_PIXELS), resizeQuality: 'high' }) : await createImageBitmap(job.blob)
  } catch {
    throw failure('decode')
  }
  const source = header ? orientedSize(header, bitmap) : { width: bitmap.width, height: bitmap.height }
  return { bitmap, source }
}

/** Draws a canvas small, for the list's thumbnail. */
async function thumbnail(canvas, plan) {
  const size = previewSize(plan.width, plan.height, PREVIEW_BOX)
  const small = new OffscreenCanvas(size.width, size.height)
  try {
    const ctx = small.getContext('2d')
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(canvas, 0, 0, size.width, size.height)
    return await small.convertToBlob({ type: 'image/webp', quality: 0.8 })
  } finally {
    small.width = 0
    small.height = 0
  }
}

/**
 * Makes one picture with the settings given. The job is
 * { blob, sourceType, settings } for a file, or { bitmap, sourceSize,
 * sourceType, settings } for an SVG the page drew at the planned size; with
 * preview: false (the service, which shows nothing) no thumbnail is drawn.
 * Resolves to { source, width, height, capped, type, blob, size, preview }.
 */
export async function processJob(job) {
  const { bitmap, source } = await decode(job)
  let canvas = null
  try {
    const type = outputType(job.sourceType, job.settings.format)
    const plan = planOutput(source, job.settings, MAX_PIXELS)
    canvas = new OffscreenCanvas(plan.width, plan.height)
    const background = backgroundFor(type)
    const ctx = canvas.getContext('2d', { alpha: !background })
    if (background) {
      ctx.fillStyle = background
      ctx.fillRect(0, 0, plan.width, plan.height)
    }
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    const step = drawSteps(plan)
    ctx.translate(step.translate[0], step.translate[1])
    ctx.scale(step.scale[0], step.scale[1])
    ctx.rotate(step.rotate)
    ctx.drawImage(bitmap, step.x, step.y, step.width, step.height)
    // The drawn canvas is all that's needed from here; let the decoded picture go now.
    bitmap.close()
    let blob
    try {
      blob = await canvas.convertToBlob(encodeOptions(type, job.settings.quality))
    } catch {
      throw failure('encode')
    }
    const preview = job.preview === false ? null : await thumbnail(canvas, plan)
    // A browser that can't write a type falls back to PNG: report what it actually wrote.
    return { source, width: plan.width, height: plan.height, capped: plan.capped, type: blob.type || type, blob, size: blob.size, preview }
  } finally {
    bitmap.close()
    if (canvas) {
      canvas.width = 0
      canvas.height = 0
    }
  }
}
