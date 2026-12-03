/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false },
}))

import { NO_PACK_PERMISSIONS, PACK_LIMITS, PACK_MANIFEST_FILE, type PackManifest } from '@shared/packs'
import type { PackFiles } from '../src/main/packs/manifest'
import { PackStore } from '../src/main/packs/store'

// atelier.storage and pack logs (docs/packs.md › The sandbox and the bridge,
// › Logs): kept in memory and written together a moment later, so a pack that
// saves or logs in a loop doesn't write the disk on the main thread each time,
// with what a pack sees unchanged.

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  vi.restoreAllMocks()
})

const pack = (id: string): PackFiles => {
  const m: PackManifest = { format: 'atelier-pack', manifestVersion: 1, id, name: id, version: '1.0.0', description: 'A pack.', contributes: {}, permissions: { ...NO_PACK_PERMISSIONS } }
  return new Map([[PACK_MANIFEST_FILE, Buffer.from(JSON.stringify(m))]])
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'atelier-pack-storage-'))
  dirs.push(dir)
  const store = new PackStore(dir)
  store.writeDelayMs = 10
  const install = (): void => void store.install(pack('notes'), { source: { kind: 'file' }, signature: 'unsigned', keyId: null, enable: true })
  install()
  return { dir, store, install, dataFile: join(store.root, 'data', 'notes.json'), logFile: join(store.root, 'logs', 'notes.log') }
}

/** What atelier.storage.set does (bridge.ts): read, change, write back. */
function set(store: PackStore, key: string, value: unknown): void {
  const data = store.storage('notes')
  data[key] = value
  store.writeStorage('notes', data)
}

const settle = (ms = 80): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Waits until the writes that go out a moment later have gone (a busy machine takes longer). */
async function until(done: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms
  while (!done()) {
    if (Date.now() > end) throw new Error('Timed out waiting for the write.')
    await settle(10)
  }
}

const lineCount = (file: string): number => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').length : 0)

describe('atelier.storage', () => {
  it('sees a set at once, and writes a burst of sets once, a moment later, whole', async () => {
    const { dir, store, dataFile } = setup()
    for (let i = 0; i < 100; i++) set(store, 'n', i)
    expect(store.storage('notes')).toEqual({ n: 99 })
    expect(existsSync(dataFile)).toBe(false)
    await until(() => existsSync(dataFile))
    expect(JSON.parse(readFileSync(dataFile, 'utf8'))).toEqual({ n: 99 })
    expect(readdirSync(join(store.root, 'data')).filter((n) => n.endsWith('.tmp'))).toEqual([])
    expect(new PackStore(dir).storage('notes')).toEqual({ n: 99 })
  })

  it('leaves nothing behind of a set that is refused for being too big', () => {
    const { store } = setup()
    set(store, 'a', 1)
    expect(() => set(store, 'big', 'x'.repeat(PACK_LIMITS.storageBytes))).toThrow(/full/)
    expect(store.storage('notes')).toEqual({ a: 1 })
  })

  it('writes what is waiting at once when Atelier quits', () => {
    const { store, dataFile } = setup()
    store.writeDelayMs = 60_000
    set(store, 'a', 1)
    store.flush()
    expect(JSON.parse(readFileSync(dataFile, 'utf8'))).toEqual({ a: 1 })
  })

  it('never brings back a removed pack’s storage', async () => {
    const { store, install, dataFile } = setup()
    set(store, 'a', 1)
    store.remove('notes')
    await settle()
    expect(existsSync(dataFile)).toBe(false)
    install()
    expect(store.storage('notes')).toEqual({})
    store.flush()
    expect(existsSync(dataFile)).toBe(false)
  })
})

describe('pack logs', () => {
  it('shows a line at once and writes the lines together a moment later', async () => {
    const { store, logFile } = setup()
    store.log('notes', { level: 'info', source: 'tool', message: 'one' })
    store.log('notes', { level: 'info', source: 'tool', message: 'two' })
    expect(store.logLines('notes').map((l) => l.message)).toEqual(['one', 'two'])
    expect(existsSync(logFile)).toBe(false)
    await until(() => lineCount(logFile) === 2)
    expect(store.logLines('notes').map((l) => l.message)).toEqual(['one', 'two'])
  })

  it('keeps a pack that logs in a loop to a few lines a second, and says the rest were left out', () => {
    const { store } = setup()
    for (let i = 0; i < 500; i++) store.log('notes', { level: 'error', source: 'app', message: `frame ${i}` })
    const lines = store.logLines('notes')
    expect(lines.length).toBeLessThan(100)
    expect(lines.at(-1)?.message).toMatch(/left out/)
  })

  it('clears lines still on their way, and they stay cleared', async () => {
    const { store, logFile } = setup()
    store.log('notes', { level: 'info', source: 'tool', message: 'old' })
    store.clearLog('notes')
    expect(store.logLines('notes')).toEqual([])
    store.log('notes', { level: 'info', source: 'tool', message: 'new' })
    await until(() => lineCount(logFile) === 1)
    expect(store.logLines('notes').map((l) => l.message)).toEqual(['new'])
    expect(readFileSync(logFile, 'utf8')).not.toContain('old')
  })

  it('trims a log that has grown past what it keeps, off the line’s way in', async () => {
    const { store, logFile } = setup()
    let now = 1_000_000_000
    // A second apart, so the rate limit lets every line in.
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => (now += 1_000))
    for (let i = 0; i < 2_000; i++) store.log('notes', { level: 'info', source: 'tool', message: `line ${i} ${'x'.repeat(200)}` })
    clock.mockRestore()
    await until(() => lineCount(logFile) === PACK_LIMITS.logLines)
    const lines = readFileSync(logFile, 'utf8').trim().split('\n')
    expect(JSON.parse(lines.at(-1) as string).message).toMatch(/^line 1999 /)
  })
})
