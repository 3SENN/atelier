/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { writeFile } from 'node:fs/promises'
import type { WindowContext } from '../features/types'
import { IMAGE_FORMATS, IMAGE_SAVE_MAX_BYTES, decodeDataUrl, imageBaseName, imageExtension, sniffImageType, type ImageFormat } from '@shared/pageTools'
import { mainT } from '../i18n/mainT'
import { sharedPreprocessor } from '../intake/preprocess'
import { log } from '../log'
import { openWithTargetId } from '../openWith'
import type { Tab } from '../tabs'
import { saveTarget, savedToast, toast } from './feedback'

// PT-01 Save image as, and PT-04 Open image with: the picture's bytes come
// through the tab's own session (so the page's cookies apply, as they did when
// the page showed it), from a data: address, or for a blob: from the page
// itself, by a script in an isolated world of its own (READ_WORLD), so the
// page's scripts can't see the read or replace the fetch it uses. Main never
// decodes them: converting happens in the sandboxed preprocessing renderer,
// which drops EXIF and GPS on the way.

/** Scripts that read the page run in a world of their own, out of the page's reach (as the page actions do). */
const READ_WORLD = 1051

class ImageError extends Error {}

/** Reads at most `max` bytes of a response; throws when there are more. */
async function readCapped(response: Response, max: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length') ?? '0')
  if (declared > max) throw new ImageError(mainT('pageTools.image.tooBig'))
  const reader = response.body?.getReader()
  if (!reader) return new Uint8Array(await response.arrayBuffer())
  const parts: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > max) {
      void reader.cancel()
      throw new ImageError(mainT('pageTools.image.tooBig'))
    }
    parts.push(value)
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/** The picture at `src` in a tab: its bytes, what they really are, and a name to suggest. */
export async function imageFromTab(tab: Tab, src: string): Promise<{ bytes: Uint8Array; type: string; name: string }> {
  const wc = tab.view.webContents
  if (wc.isDestroyed()) throw new ImageError(mainT('pageTools.image.failed'))
  const pageUrl = wc.getURL()
  let bytes: Uint8Array
  let declared = ''
  if (src.startsWith('data:')) {
    const decoded = decodeDataUrl(src)
    if (!decoded) throw new ImageError(mainT('pageTools.image.unreadable'))
    bytes = decoded.bytes
    declared = decoded.type
  } else if (src.startsWith('blob:')) {
    // A blob: address only means something inside its page; read it there and hand the bytes back as base64.
    const base64 = (await wc.executeJavaScriptInIsolatedWorld(READ_WORLD, [
      {
        code: `(async () => { const b = await (await fetch(${JSON.stringify(src)})).blob(); if (b.size > ${IMAGE_SAVE_MAX_BYTES}) return null; const r = new FileReader(); return await new Promise((ok) => { r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, '')); r.onerror = () => ok(null); r.readAsDataURL(b) }) })()`,
      },
    ])) as string | null
    if (typeof base64 !== 'string') throw new ImageError(mainT('pageTools.image.tooBig'))
    bytes = new Uint8Array(Buffer.from(base64, 'base64'))
  } else if (/^https?:/i.test(src)) {
    const response = await wc.session.fetch(src, { headers: { referer: pageUrl } })
    if (!response.ok) throw new ImageError(mainT('pageTools.image.failed'))
    declared = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? ''
    bytes = await readCapped(response, IMAGE_SAVE_MAX_BYTES)
  } else {
    throw new ImageError(mainT('pageTools.image.failed'))
  }
  if (bytes.length > IMAGE_SAVE_MAX_BYTES) throw new ImageError(mainT('pageTools.image.tooBig'))
  const type = sniffImageType(bytes) ?? (declared.startsWith('image/') ? declared : null)
  if (!type) throw new ImageError(mainT('pageTools.image.unreadable'))
  return { bytes, type, name: imageBaseName(src, pageUrl) }
}

/** Save image as: the picture as it is, or converted (and so without its metadata) to PNG, JPEG or WebP. */
export async function saveImageAs(win: WindowContext, tab: Tab, src: string, format: ImageFormat | 'original'): Promise<void> {
  // The original of a web address goes through downloads like any other file (its name, its folder, its list).
  if (format === 'original' && /^https?:/i.test(src)) {
    tab.view.webContents.downloadURL(src)
    return
  }
  try {
    if (format === 'original') {
      // A data: or blob: picture's extension is what its bytes are, so it is read before the dialog.
      const image = await imageFromTab(tab, src)
      const ext = imageExtension(image.type)
      const path = await saveTarget(win, image.name, ext, mainT('pageTools.image.filter', { format: ext.toUpperCase() }))
      if (!path) return
      await writeFile(path, image.bytes)
      savedToast(win, path, mainT('pageTools.image.saved'), tab.id)
      return
    }
    const spec = IMAGE_FORMATS[format]
    const processor = sharedPreprocessor()
    if (!processor) throw new ImageError(mainT('pageTools.image.failed'))
    // Ask where first, so a cancel fetches nothing; the name comes from the address alone.
    const wc = tab.view.webContents
    const name = imageBaseName(src, wc.isDestroyed() ? '' : wc.getURL())
    const path = await saveTarget(win, name, spec.ext, mainT('pageTools.image.filter', { format: spec.label }))
    if (!path) return
    const image = await imageFromTab(tab, src)
    const out = await processor.encode(image.bytes, image.type, spec.mediaType)
    await writeFile(path, out.bytes)
    savedToast(win, path, mainT('pageTools.image.savedClean', { format: spec.label }), tab.id)
  } catch (err) {
    log.warn('page-tools', 'Save image as failed', { format, error: err instanceof Error ? err.message : String(err) })
    toast(win, err instanceof ImageError ? err.message : mainT('pageTools.image.failed'), 'error', tab.id)
  }
}

/** Open image with: the picture goes to the app as a file, held in memory for it. */
export async function openImageWith(win: WindowContext, tab: Tab, src: string, targetId: string): Promise<void> {
  try {
    const image = await imageFromTab(tab, src)
    const ext = imageExtension(image.type)
    const opened = await openWithTargetId(targetId, [{ name: `${image.name}.${ext}`, type: image.type, size: image.bytes.length, bytes: image.bytes }], win)
    if (!opened) throw new ImageError(mainT('pageTools.openWith.failed'))
  } catch (err) {
    log.warn('page-tools', 'Open image with failed', { target: targetId, error: err instanceof Error ? err.message : String(err) })
    toast(win, err instanceof Error && err.message ? err.message : mainT('pageTools.openWith.failed'), 'error', tab.id)
  }
}
