/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Drawing pages, with pdf.js from the kit: small thumbnails for the grid and
// full pictures for Save as pictures. Every PDF on the page shares one pdf.js
// worker, which reads and parses; drawing happens here. Each canvas is
// emptied as soon as it has been turned into a small WebP or the saved
// picture, and each page lets go of what pdf.js kept for it, so only what is
// on screen costs memory.
import * as pdfjs from 'pdfjs-dist'
import { EXPORT_MAX_PIXELS, exportScale, fitBox, normaliseRotation, orientedSize } from './logic.js'

pdfjs.GlobalWorkerOptions.workerSrc = '/__atelier/kit/1/pdfjs/pdf.worker.min.mjs'

let worker = null
let open = 0

/** An error the page explains in words: 'encrypted' or 'damaged'. */
const failure = (code, err) => Object.assign(new Error(String(err?.message ?? code)), { code })

/**
 * Opens a PDF's bytes (pdf.js takes them over). A file that needs a password,
 * or that its maker locked, is refused here: the PDF is put together with
 * pdf-lib, which can't decrypt, so saving it would fail later.
 */
export async function openPdf(bytes) {
  worker ??= new pdfjs.PDFWorker({ name: 'PDF tools' })
  const task = pdfjs.getDocument({ data: bytes, worker, verbosity: pdfjs.VerbosityLevel.ERRORS, enableXfa: false, disableWorkerRendering: true })
  let doc
  try {
    doc = await task.promise
  } catch (err) {
    void task.destroy().catch(() => undefined)
    throw failure(err?.name === 'PasswordException' ? 'encrypted' : 'damaged', err)
  }
  open++
  const permissions = await doc.getPermissions().catch(() => null)
  if (permissions !== null) {
    await closePdf(doc)
    throw failure('encrypted')
  }
  return doc
}

/** Lets a PDF go; the shared worker stops with the last one. */
export async function closePdf(doc) {
  try {
    await doc.destroy()
  } catch {
    // Already gone.
  } finally {
    open = Math.max(0, open - 1)
    if (open === 0 && worker) {
      worker.destroy()
      worker = null
    }
  }
}

const toBlob = (canvas, type, quality) => new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The picture couldn’t be made.'))), type, quality))

function release(canvas) {
  if (!canvas) return
  canvas.width = 0
  canvas.height = 0
}

/** Draws one page of a PDF onto a new canvas at a viewport; stops early when `signal` is aborted. */
async function draw(page, viewport, signal) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(viewport.width))
  canvas.height = Math.max(1, Math.round(viewport.height))
  const task = page.render({ canvas, viewport })
  const stop = () => task.cancel()
  signal?.addEventListener('abort', stop)
  try {
    await task.promise
    return canvas
  } catch (err) {
    release(canvas)
    throw err
  } finally {
    signal?.removeEventListener('abort', stop)
  }
}

/**
 * A page's thumbnail: drawn to fit `box` (CSS pixels) at the screen's
 * density, as a small WebP. Returns { blob, width, height } with the page's
 * shape as it is shown (its own turn included), or null when cancelled.
 */
export async function pageThumbnail(doc, number, box, ratio, signal) {
  const page = await doc.getPage(number)
  let canvas = null
  try {
    if (signal?.aborted) return null
    const base = page.getViewport({ scale: 1 })
    const fit = fitBox(base.width, base.height, box.width * ratio, box.height * ratio)
    canvas = await draw(page, page.getViewport({ scale: fit.width / base.width }), signal)
    return { blob: await toBlob(canvas, 'image/webp', 0.82), width: base.width, height: base.height }
  } catch (err) {
    if (err?.name === 'RenderingCancelledException') return null
    throw err
  } finally {
    release(canvas)
    page.cleanup()
  }
}

/** A picture's thumbnail, decoded straight to a small size and turned by its Exif. Returns { blob, width, height }. */
export async function pictureThumbnail(blob, size, orientation, box, ratio) {
  const shown = orientedSize(size, orientation)
  const fit = fitBox(shown.width, shown.height, box.width * ratio, box.height * ratio)
  const bitmap = await createImageBitmap(blob, { resizeWidth: Math.min(fit.width, shown.width), resizeQuality: 'medium' })
  const canvas = document.createElement('canvas')
  try {
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    canvas.getContext('2d').drawImage(bitmap, 0, 0)
    return { blob: await toBlob(canvas, 'image/webp', 0.82), width: shown.width, height: shown.height }
  } finally {
    bitmap.close()
    release(canvas)
  }
}

const encodeType = (type) => (type === 'jpeg' ? 'image/jpeg' : 'image/png')

/** A PDF page as a PNG or JPEG at `dpi`, turned `rotate` more (clockwise). */
export async function pagePicture(doc, number, rotate, { dpi, type }, signal) {
  const page = await doc.getPage(number)
  let canvas = null
  try {
    const rotation = normaliseRotation(page.rotate + rotate)
    const base = page.getViewport({ scale: 1, rotation })
    const scale = exportScale(base.width, base.height, dpi)
    canvas = await draw(page, page.getViewport({ scale, rotation }), signal)
    return new Uint8Array(await (await toBlob(canvas, encodeType(type), 0.9)).arrayBuffer())
  } finally {
    release(canvas)
    page.cleanup()
  }
}

/** A picture page as a PNG or JPEG: its own pixels (up to the limit), turned by its Exif and then `rotate` more. */
export async function picturePicture(blob, rotate, { type }) {
  const bitmap = await createImageBitmap(blob)
  const canvas = document.createElement('canvas')
  try {
    const scale = Math.min(1, Math.sqrt(EXPORT_MAX_PIXELS / (bitmap.width * bitmap.height)))
    const w = Math.max(1, Math.round(bitmap.width * scale))
    const h = Math.max(1, Math.round(bitmap.height * scale))
    const turn = normaliseRotation(rotate)
    const sideways = turn === 90 || turn === 270
    canvas.width = sideways ? h : w
    canvas.height = sideways ? w : h
    const ctx = canvas.getContext('2d')
    if (type === 'jpeg') {
      // JPEG has no transparency: see-through parts are white, as on paper.
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
    ctx.translate(canvas.width / 2, canvas.height / 2)
    ctx.rotate((turn * Math.PI) / 180)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, -w / 2, -h / 2, w, h)
    return new Uint8Array(await (await toBlob(canvas, encodeType(type), 0.9)).arrayBuffer())
  } finally {
    bitmap.close()
    release(canvas)
  }
}

/**
 * A queue of thumbnails to draw, a few at a time, in the order asked for.
 * add(key, run) resolves with what run gave, or null when dropped; drop(key)
 * forgets one that hasn't started (and says whether it did), so pages
 * scrolled past are never drawn.
 */
export function createQueue(limit = 2) {
  const waiting = []
  let running = 0
  const pump = () => {
    while (running < limit && waiting.length > 0) {
      const job = waiting.shift()
      running++
      job
        .run()
        .then(job.resolve, () => job.resolve(null))
        .finally(() => {
          running--
          pump()
        })
    }
  }
  return {
    add(key, run) {
      return new Promise((resolve) => {
        waiting.push({ key, run, resolve })
        queueMicrotask(pump)
      })
    },
    drop(key) {
      const at = waiting.findIndex((job) => job.key === key)
      if (at < 0) return false
      waiting.splice(at, 1)[0].resolve(null)
      return true
    },
    clear() {
      for (const job of waiting.splice(0)) job.resolve(null)
    },
  }
}
