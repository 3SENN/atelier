/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The page tools' overlay (PT-02, PT-03): one surface over the tab with a
// still of it, in which the person drags out an area to copy or save, takes
// the visible part or the whole page, or picks a colour with a loupe.

export const PAGE_TOOLS_SURFACES = ['page-capture'] as const

export type PageCaptureMode = 'screenshot' | 'color'

export interface PageCaptureProps {
  mode: PageCaptureMode
  /** The still: a PNG (colour, where every pixel counts) or a JPEG (screenshot) data URL. */
  image: string
  /** Its size in device pixels. */
  width: number
  height: number
  /** Whether the whole page (beyond what shows) can be captured: web pages only. */
  fullPage: boolean
}

/** An area of the still, as fractions of its width and height (0 to 1), so zoom and scale never shift it. */
export interface PageCaptureArea {
  x: number
  y: number
  width: number
  height: number
}

export type PageCaptureAnswer = { action: 'copy' | 'save'; area: 'visible' | 'full' | PageCaptureArea } | { color: string }

export type PageToolsSurfaceProps = { 'page-capture': PageCaptureProps }

/** The pixel rectangle an area covers in an image of `width` by `height`, at least one pixel, inside the image. */
export function areaPixels(area: PageCaptureArea, width: number, height: number): { x: number; y: number; width: number; height: number } {
  const clamp = (v: number): number => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0))
  const x = Math.floor(clamp(area.x) * width)
  const y = Math.floor(clamp(area.y) * height)
  const right = Math.ceil(clamp(area.x + area.width) * width)
  const bottom = Math.ceil(clamp(area.y + area.height) * height)
  return { x: Math.min(x, width - 1), y: Math.min(y, height - 1), width: Math.max(1, Math.min(right, width) - Math.min(x, width - 1)), height: Math.max(1, Math.min(bottom, height) - Math.min(y, height - 1)) }
}

/** '#rrggbb' from 0–255 channels. */
export function hexOf(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, '0')).join('')}`
}

/** The ways a picked colour can be copied, from '#rrggbb'. */
export function colorFormats(hex: string): { hex: string; rgb: string; hsl: string } {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  const [r, g, b] = m ? [1, 2, 3].map((i) => Number.parseInt(m[i] as string, 16)) : [0, 0, 0]
  const rn = (r as number) / 255
  const gn = (g as number) / 255
  const bn = (b as number) / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  const d = max - min
  let h = 0
  let s = 0
  if (d !== 0) {
    s = d / (1 - Math.abs(2 * l - 1))
    h = max === rn ? ((gn - bn) / d) % 6 : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4
    h = Math.round(h * 60)
    if (h < 0) h += 360
  }
  return { hex: hex.toLowerCase(), rgb: `rgb(${r}, ${g}, ${b})`, hsl: `hsl(${h}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)` }
}
