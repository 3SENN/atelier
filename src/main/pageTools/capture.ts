/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { writeFile } from 'node:fs/promises'
import { clipboard, nativeImage, type NativeImage, type WebContents } from 'electron'
import { areaPixels, colorFormats, type PageCaptureAnswer, type PageCaptureArea, type PageCaptureMode, type PageCaptureProps } from '@shared/overlay/pageTools'
import { cleanName } from '@shared/pageTools'
import { cdp } from '../cdp'
import type { WindowContext } from '../features/types'
import { mainT } from '../i18n/mainT'
import { log } from '../log'
import { paneAnchor } from '../siteOverlay'
import type { Tab } from '../tabs'
import { copyPng, saveTarget, savedToast, toast } from './feedback'

// PT-02 screenshots and PT-03 the colour picker. One capture of what the tab
// shows becomes the overlay's still; the person's choice comes back as an
// area of it (fractions, so zoom never shifts it), the visible part, the
// whole page, or a colour. Copying and saving happen here, from the
// full-resolution capture; the whole page is drawn by Chromium itself
// (Page.captureScreenshot beyond the viewport) and written as it comes.

/** Chromium can't draw an image taller than about this many pixels; longer pages stop here. */
const MAX_FULL_PAGE_PX = 16_384

/** A still's pixels at its real density (a Retina capture is twice its size in points). */
function pixelsOf(image: NativeImage): { bitmap: Buffer; width: number; height: number } {
  const size = image.getSize()
  const scale = Math.max(1, ...image.getScaleFactors())
  let width = Math.round(size.width * scale)
  let height = Math.round(size.height * scale)
  let bitmap = image.toBitmap({ scaleFactor: scale })
  if (bitmap.length !== width * height * 4) {
    bitmap = image.toBitmap()
    width = size.width
    height = size.height
  }
  if (bitmap.length !== width * height * 4) throw new Error('unexpected capture size')
  return { bitmap, width, height }
}

/** One area of a still, at full resolution. */
export function cropStill(image: NativeImage, area: PageCaptureArea): NativeImage {
  const { bitmap, width, height } = pixelsOf(image)
  const r = areaPixels(area, width, height)
  const out = Buffer.alloc(r.width * r.height * 4)
  for (let row = 0; row < r.height; row++) {
    const from = ((r.y + row) * width + r.x) * 4
    bitmap.copy(out, row * r.width * 4, from, from + r.width * 4)
  }
  return nativeImage.createFromBitmap(out, { width: r.width, height: r.height })
}

/** The whole page as PNG bytes, drawn by Chromium; `trimmed` when it was longer than an image can be. */
export async function captureFullPage(wc: WebContents, scale: number): Promise<{ png: Buffer; trimmed: number | null }> {
  const release = cdp.acquire(wc)
  try {
    const metrics = await cdp.send<{ cssContentSize?: { width: number; height: number }; contentSize?: { width: number; height: number } }>(wc, 'Page.getLayoutMetrics')
    const content = metrics.cssContentSize ?? metrics.contentSize
    if (!content) throw new Error('no layout metrics')
    const width = Math.max(1, Math.ceil(content.width))
    const limit = Math.floor(MAX_FULL_PAGE_PX / Math.max(1, scale))
    const height = Math.max(1, Math.min(Math.ceil(content.height), limit))
    const shot = await cdp.send<{ data: string }>(wc, 'Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, fromSurface: true, clip: { x: 0, y: 0, width, height, scale: 1 } })
    return { png: Buffer.from(shot.data, 'base64'), trimmed: content.height > limit ? Math.round(limit * scale) : null }
  } finally {
    release()
  }
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/** Opens the overlay over a tab in one of its modes and carries out what the person picks. */
export async function openPageCapture(win: WindowContext, tab: Tab, mode: PageCaptureMode): Promise<void> {
  const wc = tab.view.webContents
  if (wc.isDestroyed()) return
  const chromeDrawn = win.tabs.isChromeDrawn(tab)
  let still: NativeImage
  let pixels: { width: number; height: number }
  try {
    // An atelier:// page is drawn by the chrome: its part of the window is the still.
    still = chromeDrawn ? await win.chrome.capturePage(win.tabs.contentBounds()) : await wc.capturePage()
    if (still.isEmpty()) throw new Error('empty capture')
    pixels = pixelsOf(still)
  } catch (err) {
    log.warn('page-tools', 'The capture failed', { error: err instanceof Error ? err.message : String(err) })
    toast(win, mainT('pageTools.capture.failed'), 'error', tab.id)
    return
  }
  // The colour picker needs every pixel as it is; a screenshot's still only has to look right.
  const image = mode === 'color' ? still.toDataURL() : `data:image/jpeg;base64,${still.toJPEG(85).toString('base64')}`
  const props: PageCaptureProps = { mode, image, width: pixels.width, height: pixels.height, fullPage: !chromeDrawn && /^https?:/i.test(wc.getURL()) }
  let result
  try {
    result = await win.overlay.open('page-capture', paneAnchor(win, tab), props, { tabId: tab.id })
  } catch (err) {
    log.warn('page-tools', 'The capture overlay could not open', { error: err instanceof Error ? err.message : String(err) })
    toast(win, mainT('pageTools.capture.failed'), 'error', tab.id)
    return
  }
  if (!('value' in result)) return
  await carryOut(win, tab, still, pixels.width / Math.max(1, still.getSize().width), result.value as PageCaptureAnswer)
}

async function carryOut(win: WindowContext, tab: Tab, still: NativeImage, scale: number, answer: PageCaptureAnswer): Promise<void> {
  if ('color' in answer) {
    const color = /^#[0-9a-f]{6}$/i.test(answer.color) ? colorFormats(answer.color).hex : /^rgb\(\d{1,3}, \d{1,3}, \d{1,3}\)$/.test(answer.color) ? answer.color : null
    if (!color) return
    clipboard.writeText(color)
    toast(win, mainT('pageTools.color.copied', { color }), 'success', tab.id)
    return
  }
  const wc = tab.view.webContents
  const name = cleanName(`${hostOf(wc.isDestroyed() ? '' : wc.getURL()) || 'page'} screenshot`)
  try {
    let png: Buffer
    let trimmed: number | null = null
    if (answer.area === 'full') {
      if (wc.isDestroyed()) return
      const full = await captureFullPage(wc, scale)
      png = full.png
      trimmed = full.trimmed
    } else {
      png = (answer.area === 'visible' ? still : cropStill(still, answer.area)).toPNG()
    }
    const detail = trimmed ? mainT('pageTools.capture.trimmed', { height: trimmed }) : undefined
    if (answer.action === 'copy') {
      await copyPng(png)
      toast(win, mainT('pageTools.capture.copied'), 'success', tab.id, detail)
      return
    }
    const path = await saveTarget(win, name, 'png', 'PNG')
    if (!path) return
    await writeFile(path, png)
    savedToast(win, path, mainT('pageTools.capture.saved'), tab.id, detail)
  } catch (err) {
    log.warn('page-tools', 'The screenshot failed', { error: err instanceof Error ? err.message : String(err) })
    toast(win, mainT('pageTools.capture.failed'), 'error', tab.id)
  }
}
