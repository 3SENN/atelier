/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The page tools' pure helpers (PT-01, PT-02): what kind of picture some bytes
// are, and the file names Save image as and screenshots suggest.

export type ImageFormat = 'png' | 'jpeg' | 'webp'

export const IMAGE_FORMATS: Record<ImageFormat, { mediaType: 'image/png' | 'image/jpeg' | 'image/webp'; ext: string; label: string }> = {
  png: { mediaType: 'image/png', ext: 'png', label: 'PNG' },
  jpeg: { mediaType: 'image/jpeg', ext: 'jpg', label: 'JPEG' },
  webp: { mediaType: 'image/webp', ext: 'webp', label: 'WebP' },
}

/** The largest picture Save image as converts. */
export const IMAGE_SAVE_MAX_BYTES = 40 * 1024 * 1024

const ascii = (bytes: Uint8Array, at: number, text: string): boolean => [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0))

/**
 * The media type some bytes really are, from their first bytes (a server's
 * content-type is often missing or wrong); null when it isn't a picture we know.
 */
export function sniffImageType(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && ascii(bytes, 1, 'PNG')) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 6 && (ascii(bytes, 0, 'GIF87a') || ascii(bytes, 0, 'GIF89a'))) return 'image/gif'
  if (bytes.length >= 12 && ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) return 'image/webp'
  if (bytes.length >= 12 && ascii(bytes, 4, 'ftyp') && (ascii(bytes, 8, 'avif') || ascii(bytes, 8, 'avis'))) return 'image/avif'
  if (bytes.length >= 2 && ascii(bytes, 0, 'BM')) return 'image/bmp'
  if (bytes.length >= 4 && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0) return 'image/x-icon'
  // SVG is text: an XML declaration or an <svg> element near the start.
  const head = new TextDecoder().decode(bytes.subarray(0, 512)).replace(/^﻿/, '').trimStart().toLowerCase()
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'image/svg+xml'
  return null
}

const EXT_OF: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/x-icon': 'ico',
  'image/svg+xml': 'svg',
}

export function imageExtension(mediaType: string): string {
  return EXT_OF[mediaType] ?? 'img'
}

/**
 * A file name (without extension) for a picture from its address: the last part
 * of the path when it says something, else the page's host, else "image".
 */
export function imageBaseName(src: string, pageUrl: string): string {
  let base = ''
  try {
    const u = new URL(src)
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '')
      base = last.replace(/\.[a-z0-9]{1,5}$/i, '')
    }
  } catch {
    base = ''
  }
  if (!base || base.length < 2) {
    try {
      base = new URL(pageUrl).hostname.replace(/^www\./, '')
    } catch {
      base = ''
    }
  }
  return cleanName(base) || 'image'
}

/** No path characters, no control characters, not too long. */
export function cleanName(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100)
}

/** A data: URL's bytes and type, or null when it isn't one. */
export function decodeDataUrl(url: string): { bytes: Uint8Array; type: string } | null {
  const m = /^data:([^;,]*)((?:;[^;,]*)*?)(;base64)?,(.*)$/is.exec(url)
  if (!m) return null
  const type = (m[1] || 'text/plain').toLowerCase()
  const body = m[4] ?? ''
  try {
    if (m[3]) return { bytes: Uint8Array.from(atob(body.replace(/\s+/g, '')), (c) => c.charCodeAt(0)), type }
    return { bytes: new TextEncoder().encode(decodeURIComponent(body)), type }
  } catch {
    return null
  }
}
