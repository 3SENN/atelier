/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest'
import { areaPixels, colorFormats, hexOf } from '@shared/overlay/pageTools'
import { cleanName, decodeDataUrl, imageBaseName, imageExtension, sniffImageType } from '@shared/pageTools'

// The page tools' pure parts (PT-01 to PT-03): what a picture's bytes are, the
// names Save image as suggests, the pixels an area covers, and picked colours.

const bytes = (...parts: Array<number[] | string>): Uint8Array => Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)))

describe('what a picture really is (PT-01)', () => {
  it('knows the formats a canvas can read, by their first bytes', () => {
    expect(sniffImageType(bytes([0x89], 'PNG\r\n', [0x1a, 0x0a]))).toBe('image/png')
    expect(sniffImageType(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(sniffImageType(bytes('GIF89a'))).toBe('image/gif')
    expect(sniffImageType(bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8 '))).toBe('image/webp')
    expect(sniffImageType(bytes([0, 0, 0, 0x1c], 'ftypavif'))).toBe('image/avif')
    expect(sniffImageType(bytes('BM', [0, 0]))).toBe('image/bmp')
    expect(sniffImageType(bytes([0xef, 0xbb, 0xbf], '  <svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe('image/svg+xml')
    expect(sniffImageType(bytes('<?xml version="1.0"?><svg/>'))).toBe('image/svg+xml')
    expect(sniffImageType(bytes('<html><body>not a picture</body></html>'))).toBeNull()
    expect(sniffImageType(new Uint8Array())).toBeNull()
  })

  it('suggests a name from the address, else the page’s host, without path characters', () => {
    expect(imageBaseName('https://cdn.example.com/photos/Sunset%20beach.jpg?w=800', 'https://example.com/a')).toBe('Sunset beach')
    expect(imageBaseName('data:image/png;base64,AAAA', 'https://www.example.com/post')).toBe('example.com')
    expect(imageBaseName('https://x.com/photos/', 'not a url')).toBe('photos')
    // A one-letter name says nothing: the page's host, or "image", says more.
    expect(imageBaseName('https://x.com/a', 'https://shop.example/')).toBe('shop.example')
    expect(imageBaseName('blob:https://x.com/1234', 'about:blank')).toBe('image')
    expect(cleanName('a/b:c*d?"e<f>g|h')).toBe('a b c d e f g h')
    expect(imageExtension('image/jpeg')).toBe('jpg')
    expect(imageExtension('image/unknown')).toBe('img')
  })

  it('reads data: addresses, base64 or not', () => {
    expect(decodeDataUrl('data:image/png;base64,AQID')).toEqual({ bytes: new Uint8Array([1, 2, 3]), type: 'image/png' })
    expect(new TextDecoder().decode(decodeDataUrl('data:image/svg+xml,%3Csvg%2F%3E')?.bytes)).toBe('<svg/>')
    expect(decodeDataUrl('https://example.com')).toBeNull()
  })
})

describe('areas and colours (PT-02, PT-03)', () => {
  it('turns an area into pixels inside the image, at least one wide', () => {
    expect(areaPixels({ x: 0.25, y: 0.5, width: 0.5, height: 0.25 }, 200, 100)).toEqual({ x: 50, y: 50, width: 100, height: 25 })
    expect(areaPixels({ x: 0.9, y: 0.9, width: 0.5, height: 0.5 }, 100, 100)).toEqual({ x: 90, y: 90, width: 10, height: 10 })
    expect(areaPixels({ x: -1, y: Number.NaN, width: 0, height: 0 }, 100, 100)).toEqual({ x: 0, y: 0, width: 1, height: 1 })
    expect(areaPixels({ x: 1, y: 1, width: 1, height: 1 }, 10, 10)).toEqual({ x: 9, y: 9, width: 1, height: 1 })
  })

  it('writes colours as hex, rgb() and hsl()', () => {
    expect(hexOf(255, 128.4, -3)).toBe('#ff8000')
    expect(colorFormats('#FF0000')).toEqual({ hex: '#ff0000', rgb: 'rgb(255, 0, 0)', hsl: 'hsl(0, 100%, 50%)' })
    expect(colorFormats('#808080').hsl).toBe('hsl(0, 0%, 50%)')
    expect(colorFormats('#3f8f7a').rgb).toBe('rgb(63, 143, 122)')
  })
})
