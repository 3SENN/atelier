/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { readPackFolder } from '../src/main/packs/files'
import { validatePack } from '../src/main/packs/manifest'
// @ts-expect-error: a plain browser module from a first-party pack, without type declarations; typed below.
import * as logicModule from '../src/firstParty/featured/image-tools/app/logic.js'
// @ts-expect-error: as above.
import * as i18nModule from '../src/firstParty/featured/image-tools/app/i18n.js'

// Image tools (src/firstParty/featured/image-tools): the featured pack that
// converts, resizes and turns pictures in the page. Its rules live in
// app/logic.js with no page or canvas, so they are tested here; the canvas
// work itself runs only in Chromium.

type Size = { width: number; height: number }
type Settings = { format: string; quality: number; resize: string; percent: number; maxWidth: number | null; maxHeight: number | null; upscale: boolean; rotate: number; flipH: boolean; flipV: boolean }
type Plan = Size & { drawWidth: number; drawHeight: number; rotate: number; flipH: boolean; flipV: boolean; capped: boolean }
type Steps = { translate: [number, number]; scale: [number, number]; rotate: number; x: number; y: number; width: number; height: number }
type ServiceFile = { name: string; type: string; size: number; url: string }
type Made = Size & { type: string; size: number; capped: boolean }
type Info = { name: string; type: string; format: string; size: number; width: number | null; height: number | null }

const logic = logicModule as {
  ACCEPTED_TYPES: string[]
  PICKER_EXTENSIONS: string[]
  MAX_PIXELS: number
  DEFAULT_SETTINGS: Settings
  normaliseType(type: unknown): string | null
  typeFromName(name: string): string | null
  sniffType(bytes: Uint8Array): string | null
  detectType(file: { name?: string; type?: string; head: Uint8Array }): string | null
  formatLabel(type: string): string
  outputType(sourceType: string, format: string): string
  isLossy(type: string): boolean
  encodeOptions(type: string, quality: unknown): { type: string; quality?: number }
  backgroundFor(type: string): string | null
  extensionFor(type: string): string
  splitName(name: string): { stem: string; ext: string }
  outputName(name: string, type: string): string
  uniqueNames(names: string[]): string[]
  formatBytes(bytes: number, locale?: string): string
  percentChange(before: number, after: number): number | null
  formatChange(percent: number | null): string
  formatMegapixels(pixels: number, locale?: string): string
  formatDimensions(width: number, height: number): string
  normaliseRotation(degrees: unknown): number
  normaliseSettings(raw: unknown): Settings
  isTransformed(settings: Settings): boolean
  scaledSize(width: number, height: number, settings: Partial<Settings>): Size
  capPixels(width: number, height: number, maxPixels?: number): Size & { capped: boolean }
  planOutput(source: Size, settings: Partial<Settings>, maxPixels?: number): Plan
  drawSteps(plan: Plan): Steps
  previewSize(width: number, height: number, box?: number): Size
  decodeWidthFor(size: Size, maxPixels?: number): number
  orientedSize(header: Size, decoded: Size): Size
  readImageSize(bytes: Uint8Array): Size | null
  svgSize(text: string): Size | null
  zipSize(entries: Array<{ name: string; size: number }>): number
  poolSize(cores: number): number
  FORMATS: string[]
  DECODE_LIMIT: number
  SERVICE_LIMITS: { convert: number; info: number; budgetMs: number; outputBytes: number }
  exifOrientation(bytes: Uint8Array): number
  serviceFiles(input: unknown, max: number): ServiceFile[]
  serviceSettings(input: unknown): Settings
  serviceResult(source: string, name: string, from: number, made: Made): Record<string, unknown>
  serviceTotals(results: Array<{ from: number; to: number }>): { from: number; to: number; change: number | null }
  serviceFailure(code: string, details?: { pixels?: number }): string
  pictureInfo(file: { name: string; type: string; size: number }, head: Uint8Array): Info | null
}
const i18n = i18nModule as { NL: Record<string, string> }

const APP = join(__dirname, '..', 'src', 'firstParty', 'featured', 'image-tools')
const settings = (over: Partial<Settings> = {}): Settings => ({ ...logic.DEFAULT_SETTINGS, ...over })

// ---- small file headers, built byte by byte ----

const bytes = (...parts: Array<number[] | string>): Uint8Array => new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)))
const be32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const le32 = (n: number): number[] => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]
const be16 = (n: number): number[] => [(n >>> 8) & 255, n & 255]
const le16 = (n: number): number[] => [n & 255, (n >>> 8) & 255]
const le24 = (n: number): number[] => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255]

const png = (w: number, h: number): Uint8Array => bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], be32(13), 'IHDR', be32(w), be32(h), [8, 6, 0, 0, 0])
/** A JPEG with an Exif segment, fill bytes and a DHT table before its frame header. */
const jpeg = (w: number, h: number, sof = 0xc0): Uint8Array =>
  bytes([0xff, 0xd8], [0xff, 0xe1], be16(2 + 10), 'Exif\0\0abcd', [0xff, 0xff, 0xc4], be16(2 + 3), [1, 2, 3], [0xff, sof], be16(17), [8], be16(h), be16(w), [3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])
const gif = (w: number, h: number): Uint8Array => bytes('GIF89a', le16(w), le16(h), [0, 0, 0])
const bmp = (w: number, h: number): Uint8Array => bytes('BM', le32(0), le32(0), le32(54), le32(40), le32(w), le32(h), le16(1), le16(32))
const webpLossy = (w: number, h: number): Uint8Array => bytes('RIFF', le32(0), 'WEBP', 'VP8 ', le32(0), [0, 0, 0], [0x9d, 0x01, 0x2a], le16(w), le16(h))
const webpLossless = (w: number, h: number): Uint8Array => {
  const bits = (w - 1) | ((h - 1) << 14)
  return bytes('RIFF', le32(0), 'WEBP', 'VP8L', le32(0), [0x2f], le32(bits))
}
const webpExtended = (w: number, h: number): Uint8Array => bytes('RIFF', le32(0), 'WEBP', 'VP8X', le32(10), [0x10, 0, 0, 0], le24(w - 1), le24(h - 1))
const ispe = (w: number, h: number): number[] => [...be32(20), ...[...'ispe'].map((c) => c.charCodeAt(0)), 0, 0, 0, 0, ...be32(w), ...be32(h)]
const avif = (...sizes: Size[]): Uint8Array => bytes(be32(24), 'ftyp', 'avif', be32(0), 'mif1', 'miaf', ...sizes.map((s) => ispe(s.width, s.height)))
const text = (s: string): Uint8Array => new TextEncoder().encode(s)
/** A JPEG whose Exif says how to turn it (orientation 1–8), in either byte order, with its frame header after. */
const exifJpeg = (w: number, h: number, orientation: number, order: 'II' | 'MM' = 'II'): Uint8Array => {
  const u16 = order === 'II' ? le16 : be16
  const u32 = order === 'II' ? le32 : be32
  // The TIFF header, then one entry (tag 0x0112, a SHORT) whose value sits in the first two of its four bytes.
  const tiff = [...bytes(order, u16(42), u32(8), u16(1), u16(0x0112), u16(3), u32(1), u16(orientation), [0, 0], u32(0))]
  return bytes([0xff, 0xd8], [0xff, 0xe1], be16(2 + 6 + tiff.length), 'Exif\0\0', tiff, [0xff, 0xc0], be16(17), [8], be16(h), be16(w), [3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])
}

describe('Image tools: which files are pictures', () => {
  it('knows each format by its first bytes', () => {
    expect(logic.sniffType(png(4, 3))).toBe('image/png')
    expect(logic.sniffType(jpeg(4, 3))).toBe('image/jpeg')
    expect(logic.sniffType(gif(4, 3))).toBe('image/gif')
    expect(logic.sniffType(bmp(4, 3))).toBe('image/bmp')
    expect(logic.sniffType(webpLossy(4, 3))).toBe('image/webp')
    expect(logic.sniffType(avif({ width: 4, height: 3 }))).toBe('image/avif')
    expect(logic.sniffType(text('﻿  <?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBe('image/svg+xml')
    expect(logic.sniffType(text('<!doctype html><p>hello</p>'))).toBeNull()
    expect(logic.sniffType(text('just some notes'))).toBeNull()
    expect(logic.sniffType(new Uint8Array(0))).toBeNull()
  })

  it('reads types and names, with their aliases', () => {
    expect(logic.normaliseType('image/jpg')).toBe('image/jpeg')
    expect(logic.normaliseType('IMAGE/PNG; charset=binary')).toBe('image/png')
    expect(logic.normaliseType('image/x-ms-bmp')).toBe('image/bmp')
    expect(logic.normaliseType('image/tiff')).toBeNull()
    expect(logic.normaliseType(undefined)).toBeNull()
    expect(logic.typeFromName('Holiday.JPEG')).toBe('image/jpeg')
    expect(logic.typeFromName('drawing.svg')).toBe('image/svg+xml')
    expect(logic.typeFromName('notes.txt')).toBeNull()
    expect(logic.typeFromName('download')).toBeNull()
  })

  it('trusts the bytes over the type and the name, and falls back to them', () => {
    expect(logic.detectType({ name: 'photo.png', type: 'image/png', head: jpeg(1, 1) })).toBe('image/jpeg')
    expect(logic.detectType({ name: 'download', type: 'image/webp', head: new Uint8Array(2) })).toBe('image/webp')
    expect(logic.detectType({ name: 'logo.svg', type: '', head: text('<!-- a long comment first -->') })).toBe('image/svg+xml')
    expect(logic.detectType({ name: 'notes.txt', type: 'text/plain', head: text('hello') })).toBeNull()
  })

  it('offers the picker the extensions of every accepted type', () => {
    for (const type of logic.ACCEPTED_TYPES) expect(logic.PICKER_EXTENSIONS.some((ext) => logic.typeFromName(`x.${ext}`) === type)).toBe(true)
    for (const ext of logic.PICKER_EXTENSIONS) expect(ext).toMatch(/^[A-Za-z0-9]{1,12}$/) // what atelier.files.open takes
  })

  it('names the formats the way people know them', () => {
    expect(logic.formatLabel('image/jpeg')).toBe('JPEG')
    expect(logic.formatLabel('image/webp')).toBe('WebP')
    expect(logic.formatLabel('image/svg+xml')).toBe('SVG')
  })
})

describe('Image tools: sizes from file headers', () => {
  it('reads each format without decoding it', () => {
    expect(logic.readImageSize(png(4032, 3024))).toEqual({ width: 4032, height: 3024 })
    expect(logic.readImageSize(jpeg(6000, 4000))).toEqual({ width: 6000, height: 4000 })
    expect(logic.readImageSize(jpeg(640, 480, 0xc2))).toEqual({ width: 640, height: 480 }) // progressive
    expect(logic.readImageSize(gif(320, 200))).toEqual({ width: 320, height: 200 })
    expect(logic.readImageSize(bmp(800, -600))).toEqual({ width: 800, height: 600 }) // stored top-down
    expect(logic.readImageSize(webpLossy(1600, 1200))).toEqual({ width: 1600, height: 1200 })
    expect(logic.readImageSize(webpLossless(1000, 16384))).toEqual({ width: 1000, height: 16384 })
    expect(logic.readImageSize(webpExtended(20000, 3))).toEqual({ width: 20000, height: 3 })
  })

  it('takes the largest AVIF extent, not its thumbnail’s', () => {
    expect(logic.readImageSize(avif({ width: 160, height: 120 }, { width: 8064, height: 6048 }))).toEqual({ width: 8064, height: 6048 })
  })

  it('says nothing when the header is cut off, damaged or absent', () => {
    expect(logic.readImageSize(png(10, 10).subarray(0, 20))).toBeNull()
    expect(logic.readImageSize(bytes([0xff, 0xd8, 0xff, 0xe0], be16(4), [0, 0]))).toBeNull()
    expect(logic.readImageSize(bytes([0xff, 0xd8], [0x12, 0x34, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull()
    expect(logic.readImageSize(png(0, 10))).toBeNull()
    expect(logic.readImageSize(text('<svg width="10" height="10"/>'))).toBeNull()
  })
})

describe('Image tools: the format each picture is saved as', () => {
  it('keeps PNG, JPEG and WebP under Keep, and saves the rest as the nearest the browser can write', () => {
    expect(logic.outputType('image/png', 'keep')).toBe('image/png')
    expect(logic.outputType('image/jpeg', 'keep')).toBe('image/jpeg')
    expect(logic.outputType('image/webp', 'keep')).toBe('image/webp')
    expect(logic.outputType('image/gif', 'keep')).toBe('image/png')
    expect(logic.outputType('image/bmp', 'keep')).toBe('image/png')
    expect(logic.outputType('image/svg+xml', 'keep')).toBe('image/png')
    expect(logic.outputType('image/avif', 'keep')).toBe('image/webp')
  })

  it('uses a chosen format whatever came in', () => {
    for (const source of logic.ACCEPTED_TYPES) {
      expect(logic.outputType(source, 'png')).toBe('image/png')
      expect(logic.outputType(source, 'jpeg')).toBe('image/jpeg')
      expect(logic.outputType(source, 'webp')).toBe('image/webp')
    }
  })

  it('gives quality only to the formats that use it, in range', () => {
    expect(logic.isLossy('image/jpeg') && logic.isLossy('image/webp')).toBe(true)
    expect(logic.isLossy('image/png')).toBe(false)
    expect(logic.encodeOptions('image/png', 50)).toEqual({ type: 'image/png' })
    expect(logic.encodeOptions('image/jpeg', 82)).toEqual({ type: 'image/jpeg', quality: 0.82 })
    expect(logic.encodeOptions('image/webp', 400)).toEqual({ type: 'image/webp', quality: 1 })
    expect(logic.encodeOptions('image/webp', 0.2)).toEqual({ type: 'image/webp', quality: 0.01 })
    expect(logic.encodeOptions('image/jpeg', 'nonsense')).toEqual({ type: 'image/jpeg', quality: logic.DEFAULT_SETTINGS.quality / 100 })
  })

  it('draws JPEG on white, since it has no transparency', () => {
    expect(logic.backgroundFor('image/jpeg')).toBe('#ffffff')
    expect(logic.backgroundFor('image/png')).toBeNull()
    expect(logic.backgroundFor('image/webp')).toBeNull()
  })
})

describe('Image tools: names', () => {
  it('swaps the extension for the new format', () => {
    expect(logic.outputName('photo.jpg', 'image/webp')).toBe('photo.webp')
    expect(logic.outputName('IMG_0042.JPG', 'image/jpeg')).toBe('IMG_0042.jpg')
    expect(logic.outputName('archive.tar.png', 'image/jpeg')).toBe('archive.tar.jpg')
    expect(logic.outputName('download', 'image/png')).toBe('download.png')
    expect(logic.outputName('.hidden', 'image/png')).toBe('.hidden.png')
    expect(logic.extensionFor('image/jpeg')).toBe('jpg')
  })

  it('makes names every system can save', () => {
    expect(logic.outputName('a/b\\c:d*e?"f<g>h|i.png', 'image/png')).toBe('a_b_c_d_e__f_g_h_i.png')
    expect(logic.outputName('  trailing dots... .gif', 'image/png')).toBe('trailing dots.png')
    expect(logic.outputName('.png', 'image/png')).toBe('.png.png')
    expect(logic.outputName('', 'image/webp')).toBe('image.webp')
    expect(logic.outputName('???.png', 'image/webp')).toBe('image.webp')
    expect(logic.outputName('CON.png', 'image/png')).toBe('_CON.png')
    expect(logic.outputName(`${'x'.repeat(300)}.png`, 'image/png')).toHaveLength(124)
  })

  it('splits a name at its last dot', () => {
    expect(logic.splitName('a.b.c')).toEqual({ stem: 'a.b', ext: '.c' })
    expect(logic.splitName('.env')).toEqual({ stem: '.env', ext: '' })
  })

  it('never lets two files in a ZIP share a name, whatever their case', () => {
    expect(logic.uniqueNames(['photo.webp', 'photo.webp', 'Photo.webp', 'other.png'])).toEqual(['photo.webp', 'photo (2).webp', 'Photo (3).webp', 'other.png'])
    expect(logic.uniqueNames(['a.png', 'a (2).png', 'a.png'])).toEqual(['a.png', 'a (2).png', 'a (3).png'])
    expect(logic.uniqueNames(['noext', 'noext'])).toEqual(['noext', 'noext (2)'])
    expect(logic.uniqueNames([])).toEqual([])
  })
})

describe('Image tools: numbers as people read them', () => {
  it('formats file sizes', () => {
    expect(logic.formatBytes(0)).toBe('0 bytes')
    expect(logic.formatBytes(1)).toBe('1 byte')
    expect(logic.formatBytes(512)).toBe('512 bytes')
    expect(logic.formatBytes(1536)).toBe('1.5 KB')
    expect(logic.formatBytes(980 * 1024)).toBe('980 KB')
    expect(logic.formatBytes(4.2 * 1024 * 1024)).toBe('4.2 MB')
    expect(logic.formatBytes(48.13 * 1024 * 1024)).toBe('48.1 MB')
    expect(logic.formatBytes(512 * 1024 * 1024)).toBe('512 MB')
    expect(logic.formatBytes(1023.99 * 1024)).toBe('1 MB')
    expect(logic.formatBytes(-1)).toBe('–')
    expect(logic.formatBytes(Number.NaN)).toBe('–')
  })

  it('uses the person’s decimal mark', () => {
    expect(logic.formatBytes(4.2 * 1024 * 1024, 'nl')).toBe('4,2 MB')
    expect(logic.formatMegapixels(12_200_000, 'nl')).toBe('12,2')
    expect(logic.formatMegapixels(40_000_000)).toBe('40')
  })

  it('writes the change the way the list shows it', () => {
    const change = logic.percentChange(4.2 * 1024 * 1024, 980 * 1024)
    expect(change).toBe(-77)
    expect(logic.formatChange(change)).toBe('−77%')
    expect(logic.formatChange(logic.percentChange(100, 112))).toBe('+12%')
    expect(logic.formatChange(logic.percentChange(1000, 1001))).toBe('0%')
    expect(logic.percentChange(0, 10)).toBeNull()
    expect(logic.formatChange(null)).toBe('')
  })

  it('writes dimensions without separators', () => {
    expect(logic.formatDimensions(4032, 3024)).toBe('4032 × 3024')
  })
})

describe('Image tools: settings', () => {
  it('falls back to the defaults for anything it can’t use', () => {
    expect(logic.normaliseSettings(null)).toEqual(logic.DEFAULT_SETTINGS)
    expect(logic.normaliseSettings('nonsense')).toEqual(logic.DEFAULT_SETTINGS)
    const s = logic.normaliseSettings({ format: 'tiff', quality: 'high', resize: 'stretch', percent: null, upscale: 'yes', flipH: 1 })
    expect(s).toEqual(logic.DEFAULT_SETTINGS)
  })

  it('keeps numbers in range and turns in quarter turns', () => {
    const s = logic.normaliseSettings({ format: 'webp', quality: 140, resize: 'percent', percent: 0, maxWidth: 99_999, maxHeight: 0, rotate: -90, flipV: true })
    expect(s).toMatchObject({ format: 'webp', quality: 100, resize: 'percent', percent: 1, maxWidth: 20_000, maxHeight: 1, rotate: 270, flipV: true, flipH: false })
    expect(logic.normaliseRotation(450)).toBe(90)
    expect(logic.normaliseRotation(-180)).toBe(180)
    expect(logic.normaliseRotation(44)).toBe(0)
  })

  it('keeps an empty maximum as no limit', () => {
    const s = logic.normaliseSettings({ resize: 'fit', maxWidth: null, maxHeight: '' })
    expect(s.maxWidth).toBeNull()
    expect(s.maxHeight).toBeNull()
  })

  it('knows when a picture is turned or flipped', () => {
    expect(logic.isTransformed(settings())).toBe(false)
    expect(logic.isTransformed(settings({ rotate: 180 }))).toBe(true)
    expect(logic.isTransformed(settings({ flipH: true }))).toBe(true)
  })
})

describe('Image tools: resizing', () => {
  it('scales by percent, enlarging only when asked to', () => {
    expect(logic.scaledSize(4000, 3000, settings({ resize: 'percent', percent: 25 }))).toEqual({ width: 1000, height: 750 })
    expect(logic.scaledSize(100, 50, settings({ resize: 'percent', percent: 200 }))).toEqual({ width: 200, height: 100 })
    expect(logic.scaledSize(3, 3, settings({ resize: 'percent', percent: 1 }))).toEqual({ width: 1, height: 1 })
  })

  it('fits within a box, keeping the shape and never enlarging unless asked', () => {
    const fit = settings({ resize: 'fit', maxWidth: 1920, maxHeight: 1080 })
    expect(logic.scaledSize(4000, 3000, fit)).toEqual({ width: 1440, height: 1080 })
    expect(logic.scaledSize(6000, 2000, fit)).toEqual({ width: 1920, height: 640 })
    expect(logic.scaledSize(800, 600, fit)).toEqual({ width: 800, height: 600 })
    expect(logic.scaledSize(800, 600, { ...fit, upscale: true })).toEqual({ width: 1440, height: 1080 })
  })

  it('fits one way when the other is left empty, and not at all with both empty', () => {
    expect(logic.scaledSize(4000, 3000, settings({ resize: 'fit', maxWidth: 1000, maxHeight: null }))).toEqual({ width: 1000, height: 750 })
    expect(logic.scaledSize(4000, 3000, settings({ resize: 'fit', maxWidth: null, maxHeight: 300 }))).toEqual({ width: 400, height: 300 })
    expect(logic.scaledSize(4000, 3000, settings({ resize: 'fit', maxWidth: null, maxHeight: null }))).toEqual({ width: 4000, height: 3000 })
  })

  it('stays within the box after rounding', () => {
    for (const [w, h] of [[1999, 1001], [3001, 2999], [7, 13], [12345, 6789]] as const) {
      const out = logic.scaledSize(w, h, settings({ resize: 'fit', maxWidth: 333, maxHeight: 211 }))
      expect(out.width).toBeLessThanOrEqual(333)
      expect(out.height).toBeLessThanOrEqual(211)
      expect(Math.abs(out.width / out.height - w / h)).toBeLessThan(0.05 * (w / h) + 0.5)
    }
  })

  it('changes nothing with Original', () => {
    expect(logic.scaledSize(123, 45, settings())).toEqual({ width: 123, height: 45 })
  })

  it('caps the pixels, keeping the shape', () => {
    expect(logic.capPixels(4000, 3000)).toEqual({ width: 4000, height: 3000, capped: false })
    const big = logic.capPixels(12000, 8000)
    expect(big.capped).toBe(true)
    expect(big.width * big.height).toBeLessThanOrEqual(logic.MAX_PIXELS)
    expect(big.width * big.height).toBeGreaterThan(logic.MAX_PIXELS * 0.999)
    expect(big.width / big.height).toBeCloseTo(1.5, 2)
  })
})

describe('Image tools: the plan for one picture', () => {
  it('saves at the resized size and draws at it, with no turn', () => {
    const plan = logic.planOutput({ width: 4000, height: 3000 }, settings({ resize: 'percent', percent: 50 }))
    expect(plan).toEqual({ width: 2000, height: 1500, drawWidth: 2000, drawHeight: 1500, rotate: 0, flipH: false, flipV: false, capped: false })
  })

  it('applies the box to the picture as it will look once turned', () => {
    // A landscape photo turned on its side is portrait: a 1000 × 1000 box makes it 750 × 1000.
    const plan = logic.planOutput({ width: 4000, height: 3000 }, settings({ resize: 'fit', maxWidth: 1000, maxHeight: 1000, rotate: 90 }))
    expect(plan).toMatchObject({ width: 750, height: 1000, drawWidth: 1000, drawHeight: 750, rotate: 90 })
    const tall = logic.planOutput({ width: 4000, height: 3000 }, settings({ resize: 'fit', maxWidth: 3000, maxHeight: null, rotate: 270 }))
    expect(tall).toMatchObject({ width: 3000, height: 4000 })
  })

  it('makes a picture over the limit smaller, and says so', () => {
    const plan = logic.planOutput({ width: 12000, height: 9000 }, settings())
    expect(plan.capped).toBe(true)
    expect(plan.width * plan.height).toBeLessThanOrEqual(logic.MAX_PIXELS)
    // Enlarging past the limit is capped too.
    const enlarged = logic.planOutput({ width: 6000, height: 4000 }, settings({ resize: 'percent', percent: 300 }))
    expect(enlarged.capped).toBe(true)
    expect(enlarged.width * enlarged.height).toBeLessThanOrEqual(logic.MAX_PIXELS)
    // Shrunk below it, a very large picture needs no note.
    expect(logic.planOutput({ width: 12000, height: 9000 }, settings({ resize: 'fit', maxWidth: 2000, maxHeight: 2000 })).capped).toBe(false)
  })

  /** Where a point of the picture (in its own pixels, scaled to the draw size) lands on the canvas. */
  const land = (steps: Steps, px: number, py: number): [number, number] => {
    const x = steps.x + px
    const y = steps.y + py
    const cos = Math.round(Math.cos(steps.rotate))
    const sin = Math.round(Math.sin(steps.rotate))
    const rx = x * cos - y * sin
    const ry = x * sin + y * cos
    return [rx * steps.scale[0] + steps.translate[0], ry * steps.scale[1] + steps.translate[1]]
  }

  it('draws the picture exactly over the canvas for every turn and flip', () => {
    for (const rotate of [0, 90, 180, 270]) {
      for (const flipH of [false, true]) {
        for (const flipV of [false, true]) {
          const plan = logic.planOutput({ width: 300, height: 200 }, settings({ rotate, flipH, flipV }))
          const steps = logic.drawSteps(plan)
          const corners = [land(steps, 0, 0), land(steps, steps.width, 0), land(steps, 0, steps.height), land(steps, steps.width, steps.height)]
          expect(Math.min(...corners.map((c) => c[0]))).toBeCloseTo(0)
          expect(Math.max(...corners.map((c) => c[0]))).toBeCloseTo(plan.width)
          expect(Math.min(...corners.map((c) => c[1]))).toBeCloseTo(0)
          expect(Math.max(...corners.map((c) => c[1]))).toBeCloseTo(plan.height)
        }
      }
    }
  })

  it('turns clockwise, then flips the way the picture looks', () => {
    const at = (over: Partial<Settings>): [number, number] => {
      const plan = logic.planOutput({ width: 300, height: 200 }, settings(over))
      return land(logic.drawSteps(plan), 0, 0).map((n) => Math.round(n) + 0) as [number, number] // + 0 turns −0 into 0
    }
    // The picture's top-left corner…
    expect(at({})).toEqual([0, 0])
    expect(at({ rotate: 90 })).toEqual([200, 0]) // …goes top-right after a turn to the right,
    expect(at({ rotate: 270 })).toEqual([0, 300]) // bottom-left after a turn to the left,
    expect(at({ rotate: 90, flipH: true })).toEqual([0, 0]) // and back on the left when the turned picture is mirrored.
    expect(at({ flipV: true })).toEqual([0, 200])
  })

  it('sizes thumbnails to fit the box, never enlarging', () => {
    expect(logic.previewSize(4000, 3000, 144)).toEqual({ width: 144, height: 108 })
    expect(logic.previewSize(100, 1000, 144)).toEqual({ width: 14, height: 144 })
    expect(logic.previewSize(20, 10, 144)).toEqual({ width: 20, height: 10 })
    expect(logic.previewSize(10000, 1, 144)).toEqual({ width: 144, height: 1 })
  })
})

describe('Image tools: very large pictures', () => {
  it('decodes one over the limit straight to about the limit', () => {
    const header = { width: 16000, height: 12000 } // 192 megapixels
    const width = logic.decodeWidthFor(header)
    const height = Math.ceil((width * header.height) / header.width)
    expect(width * height).toBeLessThanOrEqual(logic.MAX_PIXELS * 1.001)
    expect(width * height).toBeGreaterThan(logic.MAX_PIXELS * 0.99)
    expect(logic.decodeWidthFor({ width: 100, height: 100 })).toBe(100)
  })

  it('turns the header’s size the way the decoder turned the picture', () => {
    expect(logic.orientedSize({ width: 4032, height: 3024 }, { width: 3024, height: 4032 })).toEqual({ width: 3024, height: 4032 })
    expect(logic.orientedSize({ width: 4032, height: 3024 }, { width: 2016, height: 1512 })).toEqual({ width: 4032, height: 3024 })
    expect(logic.orientedSize({ width: 500, height: 500 }, { width: 250, height: 250 })).toEqual({ width: 500, height: 500 })
  })
})

describe('Image tools: SVG sizes', () => {
  it('reads width and height, in any absolute unit', () => {
    expect(logic.svgSize('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="16">')).toEqual({ width: 24, height: 16 })
    expect(logic.svgSize("<svg width='2in' height='72pt' stroke-width='3'>")).toEqual({ width: 192, height: 96 })
  })

  it('uses the viewBox when the size is missing or relative', () => {
    expect(logic.svgSize('<svg viewBox="0 0 800 600">')).toEqual({ width: 800, height: 600 })
    expect(logic.svgSize('<svg width="100%" height="100%" viewBox="0,0,48,24">')).toEqual({ width: 48, height: 24 })
    expect(logic.svgSize('<svg width="200" viewBox="0 0 100 50">')).toEqual({ width: 200, height: 100 })
    expect(logic.svgSize('<svg height="10" viewBox="0 0 100 50">')).toEqual({ width: 20, height: 10 })
  })

  it('says nothing when there is nothing to go on', () => {
    expect(logic.svgSize('<svg>')).toBeNull()
    expect(logic.svgSize('<svg viewBox="0 0 0 10">')).toBeNull()
    expect(logic.svgSize('<html>')).toBeNull()
  })
})

describe('Image tools: the ZIP', () => {
  it('knows the size of a stored ZIP before making it', () => {
    const files = [
      { name: 'photo.webp', data: new Uint8Array(1234).fill(7) },
      { name: 'photo (2).webp', data: new Uint8Array(10) },
      { name: 'café 写真.png', data: new Uint8Array(500).fill(1) },
    ]
    const entries: Record<string, [Uint8Array, { level: 0 }]> = {}
    for (const f of files) entries[f.name] = [f.data, { level: 0 }]
    const zipped = zipSync(entries, { level: 0 })
    expect(logic.zipSize(files.map((f) => ({ name: f.name, size: f.data.length })))).toBe(zipped.length)
  })
})

describe('Image tools: work', () => {
  it('works on two pictures at once, three on a big computer', () => {
    expect(logic.poolSize(2)).toBe(2)
    expect(logic.poolSize(4)).toBe(2)
    expect(logic.poolSize(8)).toBe(3)
    expect(logic.poolSize(Number.NaN)).toBe(2)
  })
})

describe('Image tools: which way a photo is shown', () => {
  it('reads the Exif orientation in either byte order', () => {
    expect(logic.exifOrientation(exifJpeg(4032, 3024, 6))).toBe(6)
    expect(logic.exifOrientation(exifJpeg(4032, 3024, 8, 'MM'))).toBe(8)
    expect(logic.exifOrientation(exifJpeg(10, 10, 1))).toBe(1)
    // The frame header after the Exif is still found.
    expect(logic.readImageSize(exifJpeg(4032, 3024, 6))).toEqual({ width: 4032, height: 3024 })
  })

  it('takes a photo without one, a damaged one, or another format as upright', () => {
    expect(logic.exifOrientation(jpeg(10, 10))).toBe(1) // an "Exif" segment too short to hold a TIFF header
    expect(logic.exifOrientation(exifJpeg(10, 10, 9))).toBe(1)
    expect(logic.exifOrientation(exifJpeg(10, 10, 6).subarray(0, 20))).toBe(1)
    expect(logic.exifOrientation(png(10, 10))).toBe(1)
    expect(logic.exifOrientation(new Uint8Array(0))).toBe(1)
  })
})

describe('Image tools: the service, what it is given', () => {
  const file = (name: string): Record<string, unknown> => ({ name, type: 'image/jpeg', size: 1000, url: `atelier-pack://image-tools/__atelier/opened/${'0'.repeat(32)}/${name}` })

  it('takes the files Atelier hands over, one to the limit', () => {
    expect(logic.serviceFiles({ files: [file('a.jpg'), { url: 'u' }] }, 20)).toEqual([
      { name: 'a.jpg', type: 'image/jpeg', size: 1000, url: expect.stringContaining('a.jpg') },
      { name: 'image-2', type: '', size: 0, url: 'u' },
    ])
    expect(() => logic.serviceFiles({ files: [] }, 20)).toThrow(/at least one picture/)
    expect(() => logic.serviceFiles({}, 20)).toThrow(/at least one picture/)
    expect(() => logic.serviceFiles({ files: Array.from({ length: 21 }, (_, i) => file(`${i}.jpg`)) }, 20)).toThrow(/at most 20/)
    // A placeholder Atelier didn't swap, or anything else that isn't a file.
    expect(() => logic.serviceFiles({ files: [{ $file: 'chat:1' }] }, 20)).toThrow(/files\[0\] is not a file/)
  })

  it('keeps the format and quality by default, and changes nothing else', () => {
    expect(logic.serviceSettings({})).toEqual({ ...logic.DEFAULT_SETTINGS, resize: 'none', maxWidth: null, maxHeight: null })
    expect(logic.serviceSettings({ format: 'webp', quality: 0.6 })).toMatchObject({ format: 'webp', quality: 60, resize: 'none' })
    expect(logic.serviceSettings({ quality: 0 }).quality).toBe(1)
    expect(logic.serviceSettings({ quality: 1 }).quality).toBe(100)
  })

  it('resizes by percent or within a box, never larger and never turned', () => {
    expect(logic.serviceSettings({ percent: 25 })).toMatchObject({ resize: 'percent', percent: 25, upscale: false, rotate: 0, flipH: false, flipV: false })
    expect(logic.serviceSettings({ maxWidth: 1920 })).toMatchObject({ resize: 'fit', maxWidth: 1920, maxHeight: null, upscale: false })
    const box = logic.serviceSettings({ maxWidth: 1920, maxHeight: 1080 })
    expect(logic.planOutput({ width: 4000, height: 3000 }, box)).toMatchObject({ width: 1440, height: 1080 })
    expect(logic.planOutput({ width: 800, height: 600 }, box)).toMatchObject({ width: 800, height: 600 })
    expect(logic.planOutput({ width: 4000, height: 3000 }, logic.serviceSettings({ percent: 100 }))).toMatchObject({ width: 4000, height: 3000 })
  })

  it('refuses options it can’t use, saying which', () => {
    expect(() => logic.serviceSettings({ format: 'gif' })).toThrow(/format is one of keep, png, jpeg, webp/)
    expect(() => logic.serviceSettings({ quality: 82 })).toThrow(/quality goes from 0 to 1/)
    expect(() => logic.serviceSettings({ percent: 200 })).toThrow(/never makes a picture larger/)
    expect(() => logic.serviceSettings({ percent: 0 })).toThrow(/percent/)
    expect(() => logic.serviceSettings({ maxWidth: 0 })).toThrow(/maxWidth/)
    expect(() => logic.serviceSettings({ percent: 50, maxHeight: 500 })).toThrow(/not both/)
  })
})

describe('Image tools: the service, what it answers', () => {
  it('says what each picture became, and in all', () => {
    const made = { type: 'image/webp', size: 250, width: 1920, height: 1440, capped: false }
    expect(logic.serviceResult('IMG_1.JPG', 'IMG_1.webp', 1000, made)).toEqual({ source: 'IMG_1.JPG', name: 'IMG_1.webp', type: 'image/webp', from: 1000, to: 250, change: -75, width: 1920, height: 1440 })
    expect(logic.serviceResult('huge.png', 'huge.png', 100, { ...made, capped: true })).toHaveProperty('capped', expect.stringContaining('40 megapixels'))
    expect(logic.serviceTotals([{ from: 1000, to: 250 }, { from: 1000, to: 750 }])).toEqual({ from: 2000, to: 1000, change: -50 })
    expect(logic.serviceTotals([])).toEqual({ from: 0, to: 0, change: null })
  })

  it('explains each way a picture can fail', () => {
    for (const code of ['type', 'read', 'decode', 'too-large', 'output', 'time', 'encode', 'something new']) expect(logic.serviceFailure(code, { pixels: 300_000_000 })).toMatch(/\.$/)
    expect(logic.serviceFailure('too-large', { pixels: 300_000_000 })).toContain('300 megapixels')
    expect(logic.serviceFailure('output')).toContain('50 MB')
    expect(logic.serviceFailure('time')).toContain('another call')
  })

  it('reads type and size from a picture’s first bytes, turned the way it is shown', () => {
    const file = (name: string, type = '') => ({ name, type, size: 5000 })
    expect(logic.pictureInfo(file('a.png'), png(640, 480))).toEqual({ name: 'a.png', type: 'image/png', format: 'PNG', size: 5000, width: 640, height: 480 })
    expect(logic.pictureInfo(file('phone.jpg'), exifJpeg(4032, 3024, 6))).toMatchObject({ format: 'JPEG', width: 3024, height: 4032 })
    expect(logic.pictureInfo(file('upright.jpg'), exifJpeg(4032, 3024, 3))).toMatchObject({ width: 4032, height: 3024 })
    expect(logic.pictureInfo(file('logo.svg'), text('<svg viewBox="0 0 48 24"></svg>'))).toMatchObject({ type: 'image/svg+xml', width: 48, height: 24 })
    // Nothing in the header: the service decodes it instead.
    expect(logic.pictureInfo(file('logo.svg'), text('<svg></svg>'))).toMatchObject({ width: null, height: null })
    expect(logic.pictureInfo(file('notes.txt', 'text/plain'), text('hello'))).toBeNull()
  })
})

describe('Image tools: the service in the manifest', () => {
  type Method = { description: string; input: { properties: Record<string, Record<string, unknown> & { items?: Record<string, unknown> }>; required: string[]; additionalProperties: boolean } }
  const manifest = JSON.parse(readFileSync(join(APP, 'atelier-pack.json'), 'utf8')) as {
    manifestVersion: number
    uses?: string[]
    contributes: { apps: Array<{ root: string }> }
    provides: Array<{ service: string; description: string; agent: boolean; module: string; methods: Record<string, Method> }>
  }
  const svc = manifest.provides[0]!
  const method = (name: string): Method => svc.methods[name]!

  it('is a service the companion can use, answered by a module outside the app’s folder', () => {
    expect(manifest.manifestVersion).toBe(2)
    expect(manifest.provides).toHaveLength(1)
    expect(svc).toMatchObject({ service: 'image-tools', agent: true, module: 'svc/image-tools.js' })
    expect(existsSync(join(APP, svc.module))).toBe(true)
    expect(svc.module.startsWith(`${manifest.contributes.apps[0]?.root}/`)).toBe(false)
    expect(Object.keys(svc.methods).sort()).toEqual(['convert', 'info'])
    expect(manifest.uses).toBeUndefined()
  })

  it('marks the pictures as files, and holds them to the service’s limits', () => {
    for (const [name, max] of [['convert', logic.SERVICE_LIMITS.convert], ['info', logic.SERVICE_LIMITS.info]] as const) {
      const files = method(name).input.properties.files!
      expect(files.items).toMatchObject({ type: 'object', 'x-atelier-file': true })
      expect(files).toMatchObject({ type: 'array', minItems: 1, maxItems: max })
      expect(method(name).input.required).toEqual(['files'])
      expect(method(name).input.additionalProperties).toBe(false)
    }
    expect(method('convert').input.properties.format?.enum).toEqual(logic.FORMATS)
    expect(method('convert').input.properties.percent).toMatchObject({ maximum: 100 })
  })

  it('tells a companion what each method does, gives back, and its limits', () => {
    for (const [name, max] of [['convert', logic.SERVICE_LIMITS.convert], ['info', logic.SERVICE_LIMITS.info]] as const) {
      const description = method(name).description
      expect(description).toContain(`Up to ${max} pictures per call`)
      expect(description).toContain(`${logic.SERVICE_LIMITS.budgetMs / 1000} seconds`)
      expect(description).toMatch(/Answers \{/)
      expect(description.length).toBeLessThanOrEqual(500)
    }
    expect(method('convert').description).toContain(`${logic.SERVICE_LIMITS.outputBytes / 1024 / 1024} MB`)
    expect(method('convert').description).toContain(`${logic.MAX_PIXELS / 1_000_000} megapixels`)
    expect(method('convert').description).toContain('Never makes them larger')
  })

  it('passes Atelier’s manifest check', () => {
    const check = validatePack(readPackFolder(APP))
    expect(check.ok ? [] : check.problems).toEqual([])
  })

  it('answers each method with a function, importing the app’s modules by path', async () => {
    const source = readFileSync(join(APP, svc.module), 'utf8')
    const exported = [...source.matchAll(/^export async function (\w+)\(/gm)].map((m) => m[1])
    expect(exported.sort()).toEqual(Object.keys(svc.methods).sort())
    const imports = [...source.matchAll(/^import \{([^}]+)\} from '([^']+)'/gm)]
    expect(imports.length).toBeGreaterThan(0)
    for (const [, names, from] of imports) {
      // The tool host has no import map: only paths in the pack's origin resolve.
      const base = /^\/app\/([\w-]+)\.js$/.exec(from ?? '')?.[1]
      expect({ from, byPath: Boolean(base) }).toEqual({ from, byPath: true })
      const mod = (await import(`../src/firstParty/featured/image-tools/app/${base}.js`)) as Record<string, unknown>
      for (const name of (names ?? '').split(',').map((n) => n.trim()).filter(Boolean)) expect({ from, name, found: name in mod }).toEqual({ from, name, found: true })
    }
  })
})

describe('Image tools: the pack', () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? files(join(dir, name)) : [join(dir, name)]))
  const all = files(APP)
  const manifest = JSON.parse(readFileSync(join(APP, 'atelier-pack.json'), 'utf8')) as {
    id: string
    contributes: { apps: Array<{ id: string; icon: string; root: string; entry: string }>; openWith: Array<{ app: string; accept: string[] }> }
    permissions: Record<string, unknown>
  }

  it('opens with every type the app accepts', () => {
    expect(manifest.id).toBe('image-tools')
    const [app] = manifest.contributes.apps
    expect(manifest.contributes.openWith[0]?.app).toBe(app?.id)
    expect([...(manifest.contributes.openWith[0]?.accept ?? [])].sort()).toEqual([...logic.ACCEPTED_TYPES].sort())
    expect(all.map((f) => f.slice(APP.length + 1).replace(/\\/g, '/'))).toEqual(expect.arrayContaining([app?.icon, `${app?.root}/${app?.entry}`]))
  })

  it('asks for nothing beyond files: no network, no model, no clipboard', () => {
    expect(manifest.permissions).toMatchObject({ sites: [], network: [], model: false, clipboard: false, files: true })
  })

  it('keeps its code readable and under the review budget, each file with the licence header', () => {
    let reviewed = 0
    for (const file of all) {
      const source = readFileSync(file, 'utf8')
      if (/\.(js|html|svg)$/.test(file)) reviewed += Buffer.byteLength(source)
      if (/\.js$/.test(file)) expect(source.split('\n').every((line) => line.length <= 2000)).toBe(true)
      if (!/\.json$/.test(file)) expect(source.slice(0, 400)).toContain('This Source Code Form is subject to the terms of the Mozilla Public')
    }
    expect(reviewed).toBeLessThan(1024 * 1024)
  })

  it('has Dutch for every text the page shows', () => {
    const main = readFileSync(join(APP, 'app', 'main.js'), 'utf8')
    const html = readFileSync(join(APP, 'app', 'index.html'), 'utf8')
    const used = new Set<string>()
    for (const m of main.matchAll(/\bt\(\s*'([^']+)'/g)) used.add(m[1] ?? '')
    for (const m of html.matchAll(/<\w+[^>]*\sdata-t(?=[\s>])[^>]*>([^<]+)</g)) used.add((m[1] ?? '').trim())
    for (const m of html.matchAll(/aria-label="([^"]+)"[^>]*\sdata-t-label/g)) used.add(m[1] ?? '')
    used.delete('')
    expect(used.size).toBeGreaterThan(30)
    const missing = [...used].filter((s) => !(s in i18n.NL))
    expect(missing).toEqual([])
  })
})
