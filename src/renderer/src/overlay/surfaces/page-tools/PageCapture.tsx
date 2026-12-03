/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactElement } from 'react'
import { Copy, Download, Maximize, Monitor, X } from 'lucide-react'
import { colorFormats, hexOf, type PageCaptureAnswer, type PageCaptureArea, type PageCaptureProps } from '@shared/overlay/pageTools'
import { useT } from '../../../i18n/useT'
import { Button, IconButton } from '../../../ui'
import type { SurfaceComponentProps } from '../../types'
import './page-capture.css'

// The page tools' overlay (PT-02, PT-03). A still of the tab fills its pane, so
// nothing on the page moves or reacts while the person works:
// - screenshot: drag out an area, then Copy (Enter) or Save; or take what
//   shows (Visible) or the whole page (Full page) in one press.
// - colour: a loupe follows the pointer with the colour under it; a click
//   copies it as hex (Shift-click as rgb()).
// Esc closes either. Main does the copying and saving, from the full-size capture.

/** The loupe: this many pixels across, each drawn this big. */
const LOUPE_PIXELS = 11
const LOUPE_ZOOM = 10
/** A drag shorter than this (CSS px) is a click, not an area. */
const MIN_DRAG = 4

export function PageCapture({ props, resolve, close }: SurfaceComponentProps<PageCaptureProps>): ReactElement {
  const t = useT()
  const root = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const [area, setArea] = useState<PageCaptureArea | null>(null)
  const [pointer, setPointer] = useState<{ x: number; y: number; hex: string } | null>(null)
  const pixels = useRef<ImageData | null>(null)
  const loupe = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    root.current?.focus()
  }, [])

  // The colour picker reads the still's pixels once, at full size.
  useEffect(() => {
    if (props.mode !== 'color') return
    let gone = false
    const img = new Image()
    img.onload = () => {
      if (gone) return
      const canvas = new OffscreenCanvas(img.naturalWidth, img.naturalHeight)
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) return
      ctx.drawImage(img, 0, 0)
      pixels.current = ctx.getImageData(0, 0, canvas.width, canvas.height)
    }
    img.src = props.image
    return () => {
      gone = true
      pixels.current = null
    }
  }, [props.image, props.mode])

  const answer = useCallback((value: PageCaptureAnswer) => resolve(value), [resolve])

  /** Where a pointer event is, as fractions of the still (0 to 1). */
  const fractionOf = (e: { clientX: number; clientY: number }): { fx: number; fy: number; px: number; py: number } => {
    const box = root.current?.getBoundingClientRect()
    if (!box || box.width === 0 || box.height === 0) return { fx: 0, fy: 0, px: 0, py: 0 }
    const px = Math.min(box.width, Math.max(0, e.clientX - box.left))
    const py = Math.min(box.height, Math.max(0, e.clientY - box.top))
    return { fx: px / box.width, fy: py / box.height, px, py }
  }

  const sample = (fx: number, fy: number): string | null => {
    const data = pixels.current
    if (!data) return null
    const x = Math.min(data.width - 1, Math.floor(fx * data.width))
    const y = Math.min(data.height - 1, Math.floor(fy * data.height))
    const i = (y * data.width + x) * 4
    const canvas = loupe.current
    const ctx = canvas?.getContext('2d')
    if (canvas && ctx) {
      // The pixels around the pointer, big and sharp, with the one in the middle outlined.
      const half = Math.floor(LOUPE_PIXELS / 2)
      for (let dy = -half; dy <= half; dy++) {
        for (let dx = -half; dx <= half; dx++) {
          const sx = Math.min(data.width - 1, Math.max(0, x + dx))
          const sy = Math.min(data.height - 1, Math.max(0, y + dy))
          const j = (sy * data.width + sx) * 4
          ctx.fillStyle = `rgb(${data.data[j]}, ${data.data[j + 1]}, ${data.data[j + 2]})`
          ctx.fillRect((dx + half) * LOUPE_ZOOM, (dy + half) * LOUPE_ZOOM, LOUPE_ZOOM, LOUPE_ZOOM)
        }
      }
    }
    return hexOf(data.data[i] ?? 0, data.data[i + 1] ?? 0, data.data[i + 2] ?? 0)
  }

  const onPointerDown = (e: PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    if (props.mode === 'color') return
    const { px, py } = fractionOf(e)
    e.currentTarget.setPointerCapture(e.pointerId)
    setArea(null)
    setDrag({ x0: px, y0: py, x1: px, y1: py })
  }

  const onPointerMove = (e: PointerEvent<HTMLDivElement>): void => {
    if (props.mode === 'color') {
      const { fx, fy, px, py } = fractionOf(e)
      const hex = sample(fx, fy)
      if (hex) setPointer({ x: px, y: py, hex })
      return
    }
    if (!drag) return
    const { px, py } = fractionOf(e)
    setDrag({ ...drag, x1: px, y1: py })
  }

  const onPointerUp = (e: PointerEvent<HTMLDivElement>): void => {
    if (props.mode === 'color') {
      if (e.button !== 0) return
      const { fx, fy } = fractionOf(e)
      const hex = sample(fx, fy)
      if (hex) answer({ color: e.shiftKey ? colorFormats(hex).rgb : hex })
      return
    }
    if (!drag) return
    const box = root.current?.getBoundingClientRect()
    setDrag(null)
    if (!box || Math.abs(drag.x1 - drag.x0) < MIN_DRAG || Math.abs(drag.y1 - drag.y0) < MIN_DRAG) return
    const x = Math.min(drag.x0, drag.x1)
    const y = Math.min(drag.y0, drag.y1)
    setArea({ x: x / box.width, y: y / box.height, width: Math.abs(drag.x1 - drag.x0) / box.width, height: Math.abs(drag.y1 - drag.y0) / box.height })
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      if (area) setArea(null)
      else close()
    } else if (e.key === 'Enter' && area) {
      e.preventDefault()
      answer({ action: 'copy', area })
    }
  }

  // The selection on screen: the live drag, else the chosen area.
  const box = root.current?.getBoundingClientRect()
  const shown = drag
    ? { left: Math.min(drag.x0, drag.x1), top: Math.min(drag.y0, drag.y1), width: Math.abs(drag.x1 - drag.x0), height: Math.abs(drag.y1 - drag.y0) }
    : area && box
      ? { left: area.x * box.width, top: area.y * box.height, width: area.width * box.width, height: area.height * box.height }
      : null
  const size = shown && box ? `${Math.round((shown.width / box.width) * props.width)} × ${Math.round((shown.height / box.height) * props.height)}` : null

  return (
    <div
      ref={root}
      className={`page-capture page-capture--${props.mode}`}
      role="application"
      aria-label={props.mode === 'color' ? t('pageTools.color.label') : t('pageTools.capture.label')}
      tabIndex={-1}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={() => setPointer(null)}
      onKeyDown={onKeyDown}
    >
      <img className="page-capture__still" src={props.image} alt="" draggable={false} />
      {props.mode === 'screenshot' && <div className={`page-capture__veil${shown ? ' page-capture__veil--cut' : ''}`} style={shown ? { clipPath: cutOut(shown) } : undefined} />}
      {shown && <div className="page-capture__selection" style={{ left: shown.left, top: shown.top, width: shown.width, height: shown.height }} />}
      {size && shown && (
        <span className="page-capture__size" style={{ left: shown.left, top: Math.max(4, shown.top - 26) }}>
          {size}
        </span>
      )}
      {props.mode === 'color' && (
        // One loupe, shown while the pointer is over the still, so its canvas keeps its pixels between moves.
        <div className="page-capture__loupe" hidden={!pointer} style={pointer ? loupeAt(pointer, box) : undefined}>
          <canvas ref={loupe} width={LOUPE_PIXELS * LOUPE_ZOOM} height={LOUPE_PIXELS * LOUPE_ZOOM} />
          <span className="page-capture__swatch" style={pointer ? { background: pointer.hex } : undefined} />
          <span className="page-capture__hex" aria-live="polite">
            {pointer?.hex ?? ''}
          </span>
        </div>
      )}
      <div className="page-capture__bar" onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}>
        <span className="page-capture__hint">{props.mode === 'color' ? t('pageTools.color.hint') : area ? t('pageTools.capture.hintArea') : t('pageTools.capture.hint')}</span>
        {props.mode === 'screenshot' && area && (
          <>
            <Button size="sm" variant="primary" icon={<Copy aria-hidden />} onClick={() => answer({ action: 'copy', area })}>
              {t('pageTools.capture.copy')}
            </Button>
            <Button size="sm" icon={<Download aria-hidden />} onClick={() => answer({ action: 'save', area })}>
              {t('pageTools.capture.save')}
            </Button>
          </>
        )}
        {props.mode === 'screenshot' && !area && (
          <>
            <Button size="sm" icon={<Monitor aria-hidden />} onClick={() => answer({ action: 'copy', area: 'visible' })}>
              {t('pageTools.capture.visible')}
            </Button>
            {props.fullPage && (
              <Button size="sm" icon={<Maximize aria-hidden />} onClick={() => answer({ action: 'save', area: 'full' })}>
                {t('pageTools.capture.fullPage')}
              </Button>
            )}
          </>
        )}
        <IconButton size="sm" label={t('pageTools.capture.close')} icon={<X aria-hidden />} onClick={close} />
      </div>
    </div>
  )
}

/** The veil with a hole where the selection is (a polygon that walks around the edge, then the hole). */
function cutOut(r: { left: number; top: number; width: number; height: number }): string {
  const x0 = `${r.left}px`
  const y0 = `${r.top}px`
  const x1 = `${r.left + r.width}px`
  const y1 = `${r.top + r.height}px`
  return `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${x0} ${y0}, ${x0} ${y1}, ${x1} ${y1}, ${x1} ${y0}, ${x0} ${y0})`
}

/** The loupe sits beside the pointer and flips to the other side near an edge. */
function loupeAt(p: { x: number; y: number }, box: DOMRect | undefined): { left: number; top: number } {
  const size = LOUPE_PIXELS * LOUPE_ZOOM + 16
  const gap = 20
  const w = box?.width ?? Infinity
  const h = box?.height ?? Infinity
  const left = p.x + gap + size > w ? p.x - gap - size : p.x + gap
  const top = p.y + gap + size + 28 > h ? p.y - gap - size - 28 : p.y + gap
  return { left: Math.max(4, left), top: Math.max(4, top) }
}
