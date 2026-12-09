/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Image tools' rules, with no page, canvas or worker in them, so the tests can
// run every one: which file is a picture, what size it comes out, which
// format it is saved as, what it is called, and how sizes read. The page
// (main.js), the job queue (processor.js), the encoder (encode.js, in a
// worker) and the companion's service (svc/image-tools.js) all use these.

// ---- limits ----

/** The pictures Image tools opens, as MIME types. */
export const ACCEPTED_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/bmp', 'image/svg+xml']
/** The same, as the file extensions atelier.files.open takes. */
export const PICKER_EXTENSIONS = ['png', 'jpg', 'jpeg', 'jpe', 'jfif', 'webp', 'gif', 'avif', 'bmp', 'svg']
/** The most pixels a picture is worked on at (about 40 megapixels); larger ones are made smaller first. */
export const MAX_PIXELS = 40_000_000
/** Beyond this, even decoding a picture at a smaller size would hold too much memory, so it isn't opened. */
export const DECODE_LIMIT = 250_000_000
/** How many pictures the page holds at once. */
export const MAX_IMAGES = 200
/** The largest file atelier.files.save takes (50 MB), and so the largest ZIP. */
export const ZIP_MAX_BYTES = 50 * 1024 * 1024
/** How much of a file to read for its size before decoding it: enough to get past a JPEG's metadata. */
export const HEADER_BYTES = 512 * 1024
/** The box the thumbnails are drawn into, in pixels (twice the size they show at, for sharp screens). */
export const PREVIEW_BOX = 144

export const FORMATS = ['keep', 'png', 'jpeg', 'webp']
export const RESIZE_MODES = ['none', 'percent', 'fit']

/** What a person starts with: nothing changed but the encoding, at a quality that keeps photos looking the same. */
export const DEFAULT_SETTINGS = Object.freeze({
  format: 'keep',
  quality: 82,
  resize: 'none',
  percent: 50,
  maxWidth: 1920,
  maxHeight: 1920,
  upscale: false,
  rotate: 0,
  flipH: false,
  flipV: false,
})

// ---- what kind of file it is ----

const ALIASES = {
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'image/x-png': 'image/png',
  'image/x-ms-bmp': 'image/bmp',
  'image/x-bmp': 'image/bmp',
  'image/svg': 'image/svg+xml',
}

const EXTENSION_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jpe: 'image/jpeg',
  jfif: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  bmp: 'image/bmp',
  dib: 'image/bmp',
  svg: 'image/svg+xml',
}

/** A MIME type as one of ACCEPTED_TYPES (aliases such as image/jpg included), or null. */
export function normaliseType(type) {
  const plain = String(type ?? '').toLowerCase().split(';')[0].trim()
  const known = ALIASES[plain] ?? plain
  return ACCEPTED_TYPES.includes(known) ? known : null
}

/** The type a file name's extension suggests, or null. */
export function typeFromName(name) {
  const match = /\.([a-z0-9]+)$/i.exec(String(name ?? ''))
  return match ? (EXTENSION_TYPES[match[1].toLowerCase()] ?? null) : null
}

const startsWith = (bytes, signature, at = 0) => bytes.length >= at + signature.length && signature.every((b, i) => bytes[at + i] === b)
const ascii = (bytes, at, length) => String.fromCharCode(...bytes.subarray(at, at + length))

/** The picture type a file's first bytes show (its "magic number"), or null when they show none. */
export function sniffType(bytes) {
  if (!bytes || bytes.length < 4) return null
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (bytes.length >= 6 && (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a')) return 'image/gif'
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'image/webp'
  if (bytes.length >= 18 && ascii(bytes, 0, 2) === 'BM' && [12, 40, 52, 56, 64, 108, 124].includes(u32le(bytes, 14))) return 'image/bmp'
  if (isAvif(bytes)) return 'image/avif'
  if (looksLikeSvg(bytes)) return 'image/svg+xml'
  return null
}

/** An ISO media file (ftyp box first) whose brands include AVIF. */
function isAvif(bytes) {
  if (bytes.length < 16 || ascii(bytes, 4, 4) !== 'ftyp') return false
  const end = Math.min(u32be(bytes, 0), bytes.length)
  for (let at = 8; at + 4 <= end; at += 4) {
    if (at === 12) continue // the minor version, not a brand
    const brand = ascii(bytes, at, 4)
    if (brand === 'avif' || brand === 'avis') return true
  }
  return false
}

/** Text that opens like an SVG document: markup with an <svg> element near the start. */
function looksLikeSvg(bytes) {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 4096)).replace(/^﻿/, '').trimStart()
  return text.startsWith('<') && /<svg[\s>]/i.test(text)
}

/** A file's picture type: its bytes first (a .png that holds a JPEG is a JPEG), then the type it came with, then its name. */
export function detectType({ name, type, head }) {
  return sniffType(head) ?? normaliseType(type) ?? typeFromName(name)
}

const LABELS = { 'image/png': 'PNG', 'image/jpeg': 'JPEG', 'image/webp': 'WebP', 'image/gif': 'GIF', 'image/avif': 'AVIF', 'image/bmp': 'BMP', 'image/svg+xml': 'SVG' }

/** A type as people know it: JPEG, PNG, WebP. */
export function formatLabel(type) {
  return LABELS[normaliseType(type)] ?? 'image'
}

// ---- which format it is saved as ----

/**
 * The type a picture is saved as. A chosen format wins. "Keep" keeps PNG,
 * JPEG and WebP; the browser can't write GIF, BMP, SVG or AVIF, so those
 * become the nearest it can: PNG for the first three (sharp edges, no loss),
 * WebP for AVIF (a photo format with transparency, like AVIF).
 */
export function outputType(sourceType, format) {
  if (format === 'png') return 'image/png'
  if (format === 'jpeg') return 'image/jpeg'
  if (format === 'webp') return 'image/webp'
  const source = normaliseType(sourceType)
  if (source === 'image/jpeg' || source === 'image/webp' || source === 'image/png') return source
  if (source === 'image/avif') return 'image/webp'
  return 'image/png'
}

/** Whether a type loses detail to save space, and so takes a quality. */
export function isLossy(type) {
  return type === 'image/jpeg' || type === 'image/webp'
}

/** What OffscreenCanvas.convertToBlob takes for a type and a 1–100 quality. */
export function encodeOptions(type, quality) {
  if (!isLossy(type)) return { type }
  return { type, quality: Math.min(100, Math.max(1, Math.round(Number(quality) || DEFAULT_SETTINGS.quality))) / 100 }
}

/** The colour behind the picture: JPEG has no transparency, so see-through parts turn white rather than black. */
export function backgroundFor(type) {
  return type === 'image/jpeg' ? '#ffffff' : null
}

const EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'image/bmp': 'bmp', 'image/svg+xml': 'svg' }

/** The file extension for a type, without the dot. */
export function extensionFor(type) {
  return EXTENSIONS[normaliseType(type)] ?? 'png'
}

// ---- names ----

/** A name split at its last dot: "photo.jpg" → photo + .jpg. A leading dot (".hidden") is part of the stem. */
export function splitName(name) {
  const text = String(name ?? '')
  const dot = text.lastIndexOf('.')
  return dot > 0 ? { stem: text.slice(0, dot), ext: text.slice(dot) } : { stem: text, ext: '' }
}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** A stem every system can save: no path separators or characters Windows refuses, not a device name, not too long. */
function safeStem(stem) {
  let out = String(stem ?? '')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_')
    .trim()
    .replace(/[. ]+$/, '')
  if (out.length > 120) out = out.slice(0, 120).trim()
  if (!out || /^_+$/.test(out)) out = 'image'
  if (RESERVED.test(out)) out = `_${out}`
  return out
}

/** The name a picture is saved under: its own name with the new type's extension ("IMG_1.JPG" as WebP → "IMG_1.webp"). */
export function outputName(name, type) {
  return `${safeStem(splitName(name).stem)}.${extensionFor(type)}`
}

/**
 * Names that don't clash inside one ZIP: the second "photo.webp" becomes
 * "photo (2).webp". Compared without case, since Windows and macOS would
 * unpack "Photo.webp" over "photo.webp".
 */
export function uniqueNames(names) {
  const taken = new Set()
  return names.map((name) => {
    const { stem, ext } = splitName(name)
    let candidate = name
    for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${stem} (${n})${ext}`
    taken.add(candidate.toLowerCase())
    return candidate
  })
}

// ---- numbers as people read them ----

const UNITS = ['KB', 'MB', 'GB', 'TB']

/** A file size: "512 bytes", "980 KB", "4.2 MB" (with the locale's decimal mark: "4,2 MB" in Dutch). */
export function formatBytes(bytes, locale = 'en') {
  if (!Number.isFinite(bytes) || bytes < 0) return '–'
  const number = (value, digits) => new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value)
  if (bytes < 1024) return `${number(bytes, 0)} ${bytes === 1 ? 'byte' : 'bytes'}`
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024
    unit++
  }
  const digits = (v) => (v < 10 || (unit > 0 && v < 100) ? 1 : 0)
  // 1023.9 KB would round to "1,024 KB": show it as the next unit up.
  if (Number(value.toFixed(digits(value))) >= 1024 && unit < UNITS.length - 1) {
    value /= 1024
    unit++
  }
  return `${number(value, digits(value))} ${UNITS[unit]}`
}

/** How much smaller or larger, in whole percent (−77 is 77% smaller), or null with nothing to compare against. */
export function percentChange(before, after) {
  if (!Number.isFinite(before) || !Number.isFinite(after) || before <= 0) return null
  const change = Math.round(((after - before) / before) * 100)
  return change === 0 ? 0 : change
}

/** A change as text: "−77%" (a real minus sign), "+12%" or "0%". */
export function formatChange(percent) {
  if (percent === null || !Number.isFinite(percent)) return ''
  if (percent === 0) return '0%'
  return `${percent < 0 ? '−' : '+'}${Math.abs(percent)}%`
}

/** Megapixels with at most one decimal: 40, 12.2. */
export function formatMegapixels(pixels, locale = 'en') {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(pixels / 1_000_000)
}

/** Width × height, without thousands separators (they read as noise in a size). */
export function formatDimensions(width, height) {
  return `${Math.round(width)} × ${Math.round(height)}`
}

// ---- settings ----

const whole = (value, min, max) => {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : null
}

/** A quarter turn: 0, 90, 180 or 270 (clockwise), from any number of degrees. */
export function normaliseRotation(degrees) {
  const quarter = Math.round((Number(degrees) || 0) / 90)
  return (((quarter % 4) + 4) % 4) * 90
}

/**
 * Settings that are always usable, from whatever was saved or typed: unknown
 * values fall back to the defaults, numbers are kept in range. An empty
 * maximum width or height (null) means no limit that way.
 */
export function normaliseSettings(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}
  const d = DEFAULT_SETTINGS
  const limit = (key) => (key in r ? whole(r[key], 1, 20_000) : d[key])
  return {
    format: FORMATS.includes(r.format) ? r.format : d.format,
    quality: whole(r.quality, 1, 100) ?? d.quality,
    resize: RESIZE_MODES.includes(r.resize) ? r.resize : d.resize,
    percent: whole(r.percent, 1, 400) ?? d.percent,
    maxWidth: limit('maxWidth'),
    maxHeight: limit('maxHeight'),
    upscale: r.upscale === true,
    rotate: normaliseRotation(r.rotate),
    flipH: r.flipH === true,
    flipV: r.flipV === true,
  }
}

/** Whether a picture is turned or flipped at all. */
export function isTransformed(settings) {
  return settings.rotate !== 0 || settings.flipH || settings.flipV
}

// ---- sizes ----

/**
 * The size after the resize setting, for a picture already turned the way it
 * will be saved. "Percent" scales either way (asking for 200% is asking to
 * enlarge). "Fit within" makes it small enough for the box, keeping its shape,
 * and never larger unless upscale is on. Always at least 1 × 1.
 */
export function scaledSize(width, height, settings) {
  if (settings.resize === 'percent') {
    const factor = settings.percent / 100
    return { width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor)) }
  }
  if (settings.resize === 'fit') {
    const boxW = settings.maxWidth ?? Infinity
    const boxH = settings.maxHeight ?? Infinity
    let factor = Math.min(boxW / width, boxH / height)
    if (!Number.isFinite(factor)) return { width, height }
    if (!settings.upscale) factor = Math.min(factor, 1)
    return {
      width: Math.max(1, Math.min(boxW, Math.round(width * factor))),
      height: Math.max(1, Math.min(boxH, Math.round(height * factor))),
    }
  }
  return { width, height }
}

/** A size made small enough to stay within maxPixels, keeping its shape; capped says whether it had to be. */
export function capPixels(width, height, maxPixels = MAX_PIXELS) {
  if (width * height <= maxPixels) return { width, height, capped: false }
  const factor = Math.sqrt(maxPixels / (width * height))
  return { width: Math.max(1, Math.floor(width * factor)), height: Math.max(1, Math.floor(height * factor)), capped: true }
}

/**
 * Everything the encoder needs to draw one picture: the size it is saved at
 * (width × height), the size the picture is drawn at before turning
 * (drawWidth × drawHeight), the turn and the flips, and whether the size limit
 * made it smaller. The resize box applies to the picture as it is saved, so a
 * portrait photo turned on its side fits a landscape box the way it looks.
 */
export function planOutput(source, settings, maxPixels = MAX_PIXELS) {
  const rotate = normaliseRotation(settings.rotate)
  const sideways = rotate === 90 || rotate === 270
  const turned = sideways ? { width: source.height, height: source.width } : { width: source.width, height: source.height }
  const resized = scaledSize(turned.width, turned.height, settings)
  const { width, height, capped } = capPixels(resized.width, resized.height, maxPixels)
  return {
    width,
    height,
    drawWidth: sideways ? height : width,
    drawHeight: sideways ? width : height,
    rotate,
    flipH: settings.flipH === true,
    flipV: settings.flipV === true,
    capped,
  }
}

/**
 * The canvas steps for a plan, in the order they are applied to the context:
 * move to the centre, flip, turn (clockwise), then draw the picture centred.
 * Canvas transforms act on the picture in reverse, so it is turned first and
 * flipped after: "Flip horizontally" mirrors it the way it looks, turned or not.
 */
export function drawSteps(plan) {
  return {
    translate: [plan.width / 2, plan.height / 2],
    scale: [plan.flipH ? -1 : 1, plan.flipV ? -1 : 1],
    rotate: (plan.rotate * Math.PI) / 180,
    x: -plan.drawWidth / 2,
    y: -plan.drawHeight / 2,
    width: plan.drawWidth,
    height: plan.drawHeight,
  }
}

/** A thumbnail's size: the picture shrunk to fit a square box, never enlarged. */
export function previewSize(width, height, box = PREVIEW_BOX) {
  const factor = Math.min(1, box / width, box / height)
  return { width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor)) }
}

/**
 * The width to ask createImageBitmap for when a picture is over the pixel
 * limit, so it is decoded straight to about maxPixels instead of at full
 * size first. The height follows from the picture's shape.
 */
export function decodeWidthFor(size, maxPixels = MAX_PIXELS) {
  const factor = Math.min(1, Math.sqrt(maxPixels / (size.width * size.height)))
  return Math.max(1, Math.floor(size.width * factor))
}

/**
 * The picture's real size from its header, turned the way the decoder showed
 * it: a phone photo is often stored on its side with a note to turn it, so
 * when the decoded picture is the other way round, so is the size.
 */
export function orientedSize(header, decoded) {
  const headerWide = header.width >= header.height
  const decodedWide = decoded.width >= decoded.height
  const square = decoded.width === decoded.height || header.width === header.height
  return square || headerWide === decodedWide ? { width: header.width, height: header.height } : { width: header.height, height: header.width }
}

// ---- reading sizes from headers ----

function u16be(b, at) {
  return (b[at] << 8) | b[at + 1]
}
function u16le(b, at) {
  return b[at] | (b[at + 1] << 8)
}
function u24le(b, at) {
  return b[at] | (b[at + 1] << 8) | (b[at + 2] << 16)
}
function u32be(b, at) {
  return ((b[at] << 24) >>> 0) + ((b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3])
}
function u32le(b, at) {
  return (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16)) + ((b[at + 3] << 24) >>> 0)
}
function i32le(b, at) {
  return b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)
}

const size = (width, height) => (width > 0 && height > 0 ? { width, height } : null)

/** A JPEG's size from its frame header (SOF0–SOF15, not DHT, JPG or DAC), walking the segments before it. */
function jpegSize(b) {
  let at = 2
  while (at + 9 < b.length) {
    if (b[at] !== 0xff) return null
    const marker = b[at + 1]
    if (marker === 0xff) {
      at++ // fill byte
      continue
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2 // markers without a length
      continue
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return size(u16be(b, at + 7), u16be(b, at + 5))
    at += 2 + u16be(b, at + 2)
  }
  return null
}

function webpSize(b) {
  const chunk = ascii(b, 12, 4)
  if (chunk === 'VP8 ' && b.length >= 30) return size(u16le(b, 26) & 0x3fff, u16le(b, 28) & 0x3fff)
  if (chunk === 'VP8L' && b.length >= 25 && b[20] === 0x2f) {
    const [b0, b1, b2, b3] = [b[21], b[22], b[23], b[24]]
    return size(1 + (((b1 & 0x3f) << 8) | b0), 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)))
  }
  if (chunk === 'VP8X' && b.length >= 30) return size(1 + u24le(b, 24), 1 + u24le(b, 27))
  return null
}

function bmpSize(b) {
  if (u32le(b, 14) === 12) return size(u16le(b, 18), u16le(b, 20)) // the old OS/2 header
  if (b.length < 26) return null
  return size(Math.abs(i32le(b, 18)), Math.abs(i32le(b, 22))) // a negative height means stored top-down
}

/** An AVIF's size from its image spatial extents ("ispe"); the largest one, since a thumbnail has its own. */
function avifSize(b) {
  let best = null
  for (let at = 4; at + 16 <= b.length; at++) {
    if (b[at] !== 0x69 || ascii(b, at, 4) !== 'ispe') continue
    const found = size(u32be(b, at + 8), u32be(b, at + 12))
    if (found && (!best || found.width * found.height > best.width * best.height)) best = found
  }
  return best
}

/**
 * A picture's stored size from the first bytes of its file, without decoding
 * it, or null when they don't say (SVG, a damaged file, a header past the
 * bytes given). Used to refuse a picture too large to decode, and to decode a
 * very large one straight to a smaller size.
 */
export function readImageSize(bytes) {
  const type = sniffType(bytes)
  if (type === 'image/png') return bytes.length >= 24 && ascii(bytes, 12, 4) === 'IHDR' ? size(u32be(bytes, 16), u32be(bytes, 20)) : null
  if (type === 'image/jpeg') return jpegSize(bytes)
  if (type === 'image/gif') return bytes.length >= 10 ? size(u16le(bytes, 6), u16le(bytes, 8)) : null
  if (type === 'image/webp') return webpSize(bytes)
  if (type === 'image/bmp') return bmpSize(bytes)
  if (type === 'image/avif') return avifSize(bytes)
  return null
}

const CSS_PIXELS = { '': 1, px: 1, pt: 4 / 3, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 }

/** An SVG length in CSS pixels ("24", "24px", "2in"), or null for relative ones ("100%", "2em"). */
function svgLength(value) {
  const match = /^\s*([0-9]*\.?[0-9]+(?:e[+-]?\d+)?)\s*([a-z%]*)\s*$/i.exec(String(value ?? ''))
  if (!match) return null
  const unit = CSS_PIXELS[match[2].toLowerCase()]
  const n = Number(match[1]) * (unit ?? NaN)
  return Number.isFinite(n) && n > 0 ? n : null
}

/**
 * The size an SVG asks to be drawn at, from its root element: width and
 * height when both are absolute, one of them and the viewBox's shape, or the
 * viewBox alone. Null when it says nothing usable.
 */
export function svgSize(text) {
  const tag = /<svg\b([^>]*)>/i.exec(String(text ?? ''))
  if (!tag) return null
  const attr = (name) => new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag[1])
  const read = (name) => {
    const m = attr(name)
    return m ? (m[2] ?? m[3]) : null
  }
  const width = svgLength(read('width'))
  const height = svgLength(read('height'))
  const box = (read('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  const boxOk = box.length === 4 && box[2] > 0 && box[3] > 0 && box.every(Number.isFinite)
  const round = (w, h) => ({ width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) })
  if (width && height) return round(width, height)
  if (boxOk && width) return round(width, (width * box[3]) / box[2])
  if (boxOk && height) return round((height * box[2]) / box[3], height)
  if (boxOk) return round(box[2], box[3])
  return null
}

// ---- the ZIP ----

/** The size of a ZIP that stores these files as they are: each file, its two headers with its name, and the end record. */
export function zipSize(entries) {
  const encoder = new TextEncoder()
  return entries.reduce((total, e) => total + e.size + 30 + 46 + 2 * encoder.encode(e.name).length, 22)
}

// ---- work ----

/** How many pictures to work on at once: two, or three on a computer with eight cores or more. */
export function poolSize(cores) {
  return Number(cores) >= 8 ? 3 : 2
}

// ---- which way a photo is shown ----

/** The Exif orientation in a TIFF block (II or MM byte order) from `start` to `end`: 1–8, or 1 when it isn't there. */
function tiffOrientation(b, start, end) {
  if (start + 8 > end) return 1
  const order = ascii(b, start, 2)
  if (order !== 'II' && order !== 'MM') return 1
  const u16 = (at) => (order === 'II' ? u16le(b, at) : u16be(b, at))
  const ifd = start + (order === 'II' ? u32le(b, start + 4) : u32be(b, start + 4))
  if (ifd + 2 > end) return 1
  const count = u16(ifd)
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12
    if (entry + 12 > end) return 1
    if (u16(entry) !== 0x0112) continue
    const value = u16(entry + 8)
    return value >= 1 && value <= 8 ? value : 1
  }
  return 1
}

/**
 * A JPEG's Exif orientation from the first bytes of its file: 1 (upright) to
 * 8, and 1 when it has none. Phones often store a photo on its side with a
 * note to turn it; 5 to 8 mean it is shown with width and height swapped.
 */
export function exifOrientation(b) {
  if (sniffType(b) !== 'image/jpeg') return 1
  let at = 2
  while (at + 4 <= b.length && b[at] === 0xff) {
    const marker = b[at + 1]
    if (marker === 0xff) {
      at++ // fill byte
      continue
    }
    if (marker === 0xda || marker === 0xd9) return 1 // the picture itself starts: no Exif before it
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2
      continue
    }
    const length = u16be(b, at + 2)
    if (marker === 0xe1 && length >= 16 && ascii(b, at + 4, 6) === 'Exif\0\0') return tiffOrientation(b, at + 10, Math.min(b.length, at + 2 + length))
    at += 2 + length
  }
  return 1
}

// ---- the companion's service (svc/image-tools.js) ----

/**
 * What one call to the image-tools service takes: up to 20 pictures to
 * convert (a big photo takes a second or two to decode and encode) or 50 to
 * read, and about 20 seconds of work, so a call ends well inside Atelier's
 * 30 seconds; a picture not started by then comes back as not done, to send
 * again. A file it hands back is at most 50 MB (atelier.files.output).
 */
export const SERVICE_LIMITS = Object.freeze({ convert: 20, info: 50, budgetMs: 20_000, outputBytes: 50 * 1024 * 1024 })

/**
 * The files a service call was given (input.files), each as Atelier hands
 * it over: { name, type, size, url }, url a read-only address in this pack's
 * origin. Throws, in words a companion can act on, when there are none, too
 * many, or something that isn't a file.
 */
export function serviceFiles(input, max) {
  const files = input && typeof input === 'object' && Array.isArray(input.files) ? input.files : []
  if (files.length === 0) throw new Error('Send at least one picture in files, each as { "$file": "<ref>" }.')
  if (files.length > max) throw new Error(`Send at most ${max} pictures in one call, and the rest in another.`)
  return files.map((file, i) => {
    if (!file || typeof file !== 'object' || typeof file.url !== 'string') throw new Error(`files[${i}] is not a file. Pass each picture as { "$file": "<ref>" }.`)
    return { name: String(file.name || `image-${i + 1}`), type: String(file.type ?? ''), size: Number(file.size) || 0, url: file.url }
  })
}

const given = (value) => value !== undefined && value !== null

/**
 * A convert call's options as the app's settings (see normaliseSettings):
 * format ('keep' by default), quality from 0 to 1 (the app's 1–100), and a
 * resize by percent (1–100) or within maxWidth × maxHeight. Never larger,
 * never turned or flipped. Throws for options that can't be used.
 */
export function serviceSettings(input) {
  const r = input && typeof input === 'object' ? input : {}
  if (given(r.format) && !FORMATS.includes(r.format)) throw new Error(`format is one of ${FORMATS.join(', ')}.`)
  const quality = given(r.quality) ? Number(r.quality) : null
  if (quality !== null && !(quality >= 0 && quality <= 1)) throw new Error('quality goes from 0 to 1.')
  const percent = given(r.percent) ? Number(r.percent) : null
  if (percent !== null && !(percent > 0 && percent <= 100)) throw new Error('percent goes from 1 to 100: Image tools never makes a picture larger.')
  for (const key of ['maxWidth', 'maxHeight']) {
    if (given(r[key]) && !(Number(r[key]) >= 1)) throw new Error(`${key} is a number of pixels, 1 or more.`)
  }
  const box = given(r.maxWidth) || given(r.maxHeight)
  if (box && percent !== null) throw new Error('Give percent, or maxWidth and maxHeight, not both.')
  return normaliseSettings({
    format: r.format ?? 'keep',
    quality: quality === null ? DEFAULT_SETTINGS.quality : Math.round(quality * 100),
    resize: box ? 'fit' : percent !== null ? 'percent' : 'none',
    percent: percent ?? DEFAULT_SETTINGS.percent,
    maxWidth: given(r.maxWidth) ? r.maxWidth : null,
    maxHeight: given(r.maxHeight) ? r.maxHeight : null,
    upscale: false,
  })
}

/** One converted picture in the answer: its name before and after, its type, its bytes before and after (from, to), the change in percent and its size. */
export function serviceResult(source, name, from, made) {
  const out = { source, name, type: made.type, from, to: made.size, change: percentChange(from, made.size), width: made.width, height: made.height }
  if (made.capped) out.capped = `Made smaller to stay within ${MAX_PIXELS / 1_000_000} megapixels.`
  return out
}

/** All the converted pictures' bytes before and after, and the change in percent. */
export function serviceTotals(results) {
  const from = results.reduce((sum, r) => sum + r.from, 0)
  const to = results.reduce((sum, r) => sum + r.to, 0)
  return { from, to, change: percentChange(from, to) }
}

/** Why a picture wasn't done, for a companion to pass on: by the code encode.js (or the service) gives. */
export function serviceFailure(code, details = {}) {
  if (code === 'type') return 'Not a picture Image tools reads (PNG, JPEG, WebP, GIF, AVIF, BMP or SVG).'
  if (code === 'read') return 'Couldn’t read the file. Send it again.'
  if (code === 'decode') return 'Couldn’t open it: it may be damaged, or in a format this browser can’t read.'
  if (code === 'too-large') return `Too large to open (${formatMegapixels(details.pixels ?? 0)} megapixels; the most is ${DECODE_LIMIT / 1_000_000}).`
  if (code === 'output') return `It came out larger than ${SERVICE_LIMITS.outputBytes / 1024 / 1024} MB, the most one file can be. Ask for a smaller size, or JPEG or WebP.`
  if (code === 'time') return 'Not done: the call ran out of time first. Send this picture again in another call.'
  return 'Couldn’t make it in that format. Try another format or a smaller size.'
}

/**
 * What a picture's first bytes say about it, without decoding it: { name,
 * type, format, size (bytes), width, height }, the size as the picture is
 * shown (a phone photo stored on its side counts as turned). width and height
 * are null when the header doesn't say (an SVG without a size, a damaged
 * file); null as a whole when it isn't a picture Image tools reads.
 */
export function pictureInfo(file, head) {
  const type = detectType({ name: file.name, type: file.type, head })
  if (!type) return null
  let found = type === 'image/svg+xml' ? svgSize(new TextDecoder('utf-8', { fatal: false }).decode(head)) : readImageSize(head)
  if (found && exifOrientation(head) >= 5) found = { width: found.height, height: found.width }
  return { name: file.name, type, format: formatLabel(type), size: file.size, width: found?.width ?? null, height: found?.height ?? null }
}
