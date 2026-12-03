/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, BrowserWindow: { getFocusedWindow: () => null }, Menu: {}, clipboard: {}, nativeImage: {}, dialog: {}, shell: {} }))
const feedback = vi.hoisted(() => ({ saveTarget: vi.fn(), savedToast: vi.fn(), toast: vi.fn(), copyPng: vi.fn() }))
vi.mock('../src/main/pageTools/feedback', () => feedback)
const encode = vi.hoisted(() => vi.fn(async () => ({ bytes: new Uint8Array([1, 2, 3]) })))
vi.mock('../src/main/intake/preprocess', () => ({ sharedPreprocessor: () => ({ encode }) }))

import { areaPixels, colorFormats, hexOf } from '@shared/overlay/pageTools'
import { cleanName, decodeDataUrl, imageBaseName, imageExtension, sniffImageType } from '@shared/pageTools'
import type { OpenWithSubject } from '@shared/openWith'
import { DownloadManager } from '../src/main/downloads'
import type { AppContext, WindowContext } from '../src/main/features/types'
import { registerOpenWith } from '../src/main/openWith'
import { createPageToolsFeature } from '../src/main/pageTools/feature'
import { saveImageAs } from '../src/main/pageTools/images'
import type { Tab } from '../src/main/tabs'

// The page tools (PT-01 to PT-04): what a picture's bytes are, the names Save
// image as suggests and when it asks, the pixels an area covers, picked
// colours, and where Open with offers a file from a normal or private window.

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

const dirs: string[] = []
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'atelier-page-tools-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  vi.clearAllMocks()
})

describe('Save image as (PT-01)', () => {
  const png = bytes([0x89], 'PNG\r\n', [0x1a, 0x0a], [0, 0, 0, 0])
  const tabWith = (fetch: () => Promise<Response>): Tab =>
    ({ id: 't1', view: { webContents: { isDestroyed: () => false, getURL: () => 'https://news.example/story', session: { fetch } } } }) as unknown as Tab
  const win = {} as WindowContext

  it('asks where to save a conversion before fetching, so a cancel fetches nothing', async () => {
    const fetch = vi.fn(async () => new Response(png.buffer as ArrayBuffer, { headers: { 'content-type': 'image/png' } }))
    feedback.saveTarget.mockResolvedValueOnce(null)
    await saveImageAs(win, tabWith(fetch), 'https://cdn.example/photos/sunset.png', 'webp')
    expect(feedback.saveTarget).toHaveBeenCalledWith(win, 'sunset', 'webp', expect.any(String))
    expect(fetch).not.toHaveBeenCalled()
    expect(encode).not.toHaveBeenCalled()

    const path = join(tmp(), 'sunset.webp')
    feedback.saveTarget.mockResolvedValueOnce(path)
    await saveImageAs(win, tabWith(fetch), 'https://cdn.example/photos/sunset.png', 'webp')
    expect(fetch).toHaveBeenCalledOnce()
    expect(feedback.saveTarget.mock.invocationCallOrder[1]!).toBeLessThan(fetch.mock.invocationCallOrder[0]!)
    expect(encode).toHaveBeenCalledWith(expect.any(Uint8Array), 'image/png', 'image/webp')
    expect(feedback.savedToast).toHaveBeenCalledWith(win, path, expect.any(String), 't1')
  })
})

describe('Open with from normal and private windows (PT-04, SH-32b)', () => {
  function setup() {
    const dir = tmp()
    writeFileSync(join(dir, 'report.pdf'), '%PDF-1.7')
    const granted: string[] = []
    const opened: Array<{ url: string }> = []
    const ctx = {
      content: {
        libraryFiles: { get: (id: string) => (id === 'lib1' ? { id, name: 'report.pdf', mediaType: 'application/pdf', state: 'ready' } : null), pathOf: () => join(dir, 'report.pdf') },
        viewer: { grantLocal: (path: string) => (granted.push(path), { token: 'tok' }), served: () => null },
      },
      windows: { focused: () => null, all: () => [] },
    } as unknown as AppContext
    const feature = createPageToolsFeature()
    feature.app?.(ctx)
    const packOpened: unknown[] = []
    const offPack = registerOpenWith({ id: 'pack:pdf-tools/pdfs', title: 'PDF tools', owner: 'pdf-tools', icon: null, accept: ['application/pdf'], open: (files) => void packOpened.push(...files) })
    const windowOf = (kind: 'normal' | 'private') => {
      const win = { kind, tabs: { openInternal: (url: string) => void opened.push({ url }) } } as unknown as WindowContext
      return (feature.window?.(win) as { openWith: { targets(s: OpenWithSubject): Array<{ id: string; owner: string | null }>; open(s: OpenWithSubject, id: string): Promise<void> } }).openWith
    }
    return { dir, granted, opened, packOpened, windowOf, dispose: () => (offPack(), feature.dispose?.()) }
  }

  it('offers a private window only the browser’s own viewer', async () => {
    const t = setup()
    try {
      const file: OpenWithSubject = { kind: 'library', id: 'lib1' }
      expect(t.windowOf('normal').targets(file).map((x) => x.id)).toEqual(['files:viewer', 'pack:pdf-tools/pdfs'])
      const privateWindow = t.windowOf('private')
      expect(privateWindow.targets(file)).toEqual([expect.objectContaining({ id: 'files:viewer', owner: null })])
      await expect(privateWindow.open(file, 'pack:pdf-tools/pdfs')).rejects.toThrow()
      expect(t.packOpened).toEqual([])
      await privateWindow.open(file, 'files:viewer')
      expect(t.granted).toEqual([join(t.dir, 'report.pdf')])
      expect(t.opened).toHaveLength(1)
    } finally {
      t.dispose()
    }
  })

  it('keeps a private window’s download out of normal windows altogether', async () => {
    const t = setup()
    try {
      const folder = join(t.dir, 'Downloads')
      mkdirSync(folder)
      const normal = new EventEmitter()
      const privateSession = new EventEmitter()
      const manager = new DownloadManager(normal as never, join(t.dir, 'data'), folder, {
        prefs: () => ({ downloadDir: null, askWhereToSave: false }),
        origin: () => ({ tabId: null, byAgent: false, windowId: null }),
        classify: () => 'none',
        broadcast: () => undefined,
        notify: () => undefined,
        appFocused: () => true,
      })
      manager.attach(privateSession as never, true)
      const item = Object.assign(new EventEmitter(), {
        savePath: '',
        getFilename: () => 'secret.pdf',
        getURL: () => 'https://files.example.com/secret.pdf',
        getMimeType: () => 'application/pdf',
        getTotalBytes: () => 8,
        getReceivedBytes: () => 8,
        setSavePath(path: string) {
          this.savePath = path
        },
      })
      privateSession.emit('will-download', {}, item, null)
      writeFileSync(item.savePath, '%PDF-1.7')
      item.emit('done', {}, 'completed')
      await new Promise((resolve) => setTimeout(resolve, 20))
      const download: OpenWithSubject = { kind: 'download', id: manager.list()[0]!.id }
      expect(t.windowOf('normal').targets(download)).toEqual([])
      await expect(t.windowOf('normal').open(download, 'pack:pdf-tools/pdfs')).rejects.toThrow()
      await expect(t.windowOf('normal').open(download, 'files:viewer')).rejects.toThrow()
      expect(t.windowOf('private').targets(download).map((x) => x.id)).toEqual(['files:viewer'])
      expect(t.packOpened).toEqual([])
    } finally {
      t.dispose()
    }
  })
})
