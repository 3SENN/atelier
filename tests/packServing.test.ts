/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false },
  session: { fromPartition: () => ({}) },
}))
// Counts what serving reads, passing every call on to the real thing.
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return { ...real, readFile: vi.fn(real.readFile), open: vi.fn(real.open) }
})

import { readFile } from 'node:fs/promises'
import { packAppAt, type PackApp } from '@shared/packs'
import { SOURCE_URL } from '@shared/release'
import { servePack, withPackReferer, type PackFileSource } from '../src/main/packs/sandbox'

// Serving a pack's files (docs/apps.md › The sandbox) without doing more than
// a request needs: a span of a big file reads only that span, files in memory
// aren't copied first, and an app's page is prepared once per pack version.

const dirs: string[] = []
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'atelier-pack-serving-test-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  vi.mocked(readFile).mockClear()
})

const game = (over: Partial<PackApp> = {}): PackApp => ({ id: 'main', name: 'Café', root: 'app', entry: 'index.html', build: 'bundled', kind: 'game', ...over })

describe('serving a span of a big file', () => {
  it('reads only the span, never the whole file', async () => {
    const dir = tmp()
    const file = join(dir, 'song.mp3')
    const data = Buffer.alloc(2 * 1024 * 1024)
    for (let i = 0; i < data.length; i++) data[i] = i % 253
    writeFileSync(file, data)
    const src: PackFileSource = { file: () => null, disk: (_i, p) => (p === 'app/song.mp3' ? file : null), appAt: (_i, p) => packAppAt([game()], p), toolHost: () => null }
    const part = await servePack(src, 'cafe', 'atelier-pack://cafe/app/song.mp3', 'installed', 'bytes=1000000-1065535')
    expect(part.status).toBe(206)
    expect(part.headers.get('content-length')).toBe('65536')
    expect(part.headers.get('content-range')).toBe(`bytes 1000000-1065535/${data.length}`)
    expect(Buffer.from(await part.arrayBuffer()).equals(data.subarray(1000000, 1065536))).toBe(true)
    expect(readFile).not.toHaveBeenCalled()
    const tail = await servePack(src, 'cafe', 'atelier-pack://cafe/app/song.mp3', 'installed', 'bytes=-10')
    expect(Buffer.from(await tail.arrayBuffer()).equals(data.subarray(data.length - 10))).toBe(true)
    expect(readFile).not.toHaveBeenCalled()
  })
})

describe('serving files held in memory', () => {
  it('serves exactly a file’s bytes, even one that shares its memory with others', async () => {
    // Small buffers share Node's pool: a file is a window onto a bigger block of memory.
    const files = new Map([
      ['app/a.json', Buffer.from('{"a":1}')],
      ['app/b.json', Buffer.from('{"b":2}')],
    ])
    expect(files.get('app/b.json')?.byteOffset).toBeGreaterThan(0)
    const src: PackFileSource = { file: (_i, p) => files.get(p) ?? null, appAt: (_i, p) => packAppAt([game()], p), toolHost: () => null }
    expect(await (await servePack(src, 'cafe', 'atelier-pack://cafe/app/b.json')).text()).toBe('{"b":2}')
    expect(await (await servePack(src, 'cafe', 'atelier-pack://cafe/app/a.json')).text()).toBe('{"a":1}')
  })
})

describe('serving an app’s page', () => {
  const PAGE = '<!doctype html><html><head><script>window.boot = 1</script></head><body></body></html>'

  it('prepares a kit app’s page once per pack version, and again when the pack changes', async () => {
    let version: string | null = 'v1'
    let text = PAGE
    const kitImportMap = vi.fn(() => '{"imports":{}}')
    const src: PackFileSource = {
      file: (_i, p) => (p === 'app/index.html' ? Buffer.from(text) : null),
      appAt: (_i, p) => packAppAt([game({ build: 'kit', kit: 1 })], p),
      kitImportMap,
      version: () => version,
      toolHost: () => null,
    }
    const url = 'atelier-pack://kept-page/app/index.html'
    const first = await servePack(src, 'kept-page', url)
    const second = await servePack(src, 'kept-page', url)
    expect(await second.text()).toBe(await first.text())
    expect(second.headers.get('content-security-policy')).toBe(first.headers.get('content-security-policy'))
    expect(first.headers.get('content-security-policy')).toMatch(/'sha256-/)
    expect(kitImportMap).toHaveBeenCalledTimes(1)

    // An update: the page is read again.
    version = 'v2'
    text = PAGE.replace('boot = 1', 'boot = 2')
    expect(await (await servePack(src, 'kept-page', url)).text()).toContain('boot = 2')
    expect(kitImportMap).toHaveBeenCalledTimes(2)

    // Nothing kept for a test run or a linked folder.
    version = null
    await servePack(src, 'kept-page', url)
    await servePack(src, 'kept-page', url)
    expect(kitImportMap).toHaveBeenCalledTimes(4)
  })

  it('never serves a kept page of a pack that stopped running', async () => {
    let running = true
    const src: PackFileSource = {
      file: (_i, p) => (running && p === 'app/index.html' ? Buffer.from(PAGE) : null),
      appAt: (_i, p) => packAppAt([game()], p),
      version: () => 'v1',
      toolHost: () => null,
    }
    const url = 'atelier-pack://stopping/app/index.html'
    expect((await servePack(src, 'stopping', url)).status).toBe(200)
    running = false
    expect((await servePack(src, 'stopping', url)).status).toBe(404)
  })
})

describe('serving the kit and the person’s own files', () => {
  it('answers a path that isn’t a file with a 404, without looking first', async () => {
    const dir = tmp()
    mkdirSync(join(dir, '1', 'three'), { recursive: true })
    writeFileSync(join(dir, '1', 'three', 'three.js'), 'export const REVISION = "186"')
    const src: PackFileSource = { file: () => null, appAt: () => null, kit: (p) => join(dir, ...p.split('/')), own: (_i, p) => join(dir, ...p.split('/')), toolHost: () => null }
    expect((await servePack(src, 'cafe', 'atelier-pack://cafe/__atelier/kit/1/three/three.js')).status).toBe(200)
    expect((await servePack(src, 'cafe', 'atelier-pack://cafe/__atelier/kit/1/three/missing.js')).status).toBe(404)
    expect((await servePack(src, 'cafe', 'atelier-pack://cafe/__atelier/kit/1/three')).status).toBe(404)
    expect((await servePack(src, 'cafe', 'atelier-pack://cafe/__atelier/own/1/missing.png')).status).toBe(404)
  })
})

describe('what a pack page’s requests say about where they come from', () => {
  it('names the browser’s project, never the pack or the page, when a request has no referrer', () => {
    const out = withPackReferer('https://tile.openstreetmap.org/12/2104/1348.png', { Accept: 'image/*' })
    expect(out).toEqual({ Accept: 'image/*', Referer: `${SOURCE_URL}/` })
    expect(out?.Referer).not.toMatch(/pack|seo/i)
  })

  it('keeps a referrer that is there, and leaves other schemes alone', () => {
    expect(withPackReferer('https://example.com/', { referer: 'https://example.com/a' })).toBeNull()
    expect(withPackReferer('atelier-pack://seo/app/index.html', {})).toBeNull()
    expect(withPackReferer('wss://example.com/socket', {})).toBeNull()
  })
})
