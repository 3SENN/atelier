/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false, getAppPath: () => tmpdir(), on: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false },
  ipcMain: { handle: vi.fn(), on: vi.fn(), off: vi.fn(), removeHandler: vi.fn() },
  session: { fromPartition: () => ({}) },
  BrowserWindow: Object.assign(vi.fn(), { getFocusedWindow: () => null, getAllWindows: () => [] }),
  clipboard: { writeText: vi.fn() },
  dialog: {},
  shell: {},
  nativeImage: { createFromPath: () => ({}) },
  nativeTheme: { on: vi.fn(), off: vi.fn(), shouldUseDarkColors: false },
  Notification: Object.assign(vi.fn(), { isSupported: () => false }),
  net: {},
  protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() },
  webContents: { getAllWebContents: () => [] },
}))
vi.mock('../src/main/tweaks/feature', () => ({ setPackTweakRules: vi.fn() }))

import { NO_PACK_PERMISSIONS, PACK_MANIFEST_FILE, type PackManifest } from '@shared/packs'
import type { PackFiles } from '../src/main/packs/manifest'
import { PacksRuntime } from '../src/main/packs/runtime'
import { PackStore } from '../src/main/packs/store'
import { packAccentEvents } from '../src/main/theme'
import { setPackTweakRules } from '../src/main/tweaks/feature'

// The contribution sync (docs/architecture.md › Packs runtime): most store
// changes touch no pack's skills, tweaks or accents, and those aren't handed
// over again for them.

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  vi.mocked(setPackTweakRules).mockClear()
})

const SKILL = '---\nname: say-hi\ndescription: Says hi.\n---\n\nSay hi.\n'

const pack = (id: string, contributes: PackManifest['contributes'], files: Record<string, string> = {}, sites: string[] = []): PackFiles => {
  const m: PackManifest = { format: 'atelier-pack', manifestVersion: 1, id, name: id, version: '1.0.0', description: 'A pack.', contributes, permissions: { ...NO_PACK_PERMISSIONS, sites } }
  return new Map([[PACK_MANIFEST_FILE, Buffer.from(JSON.stringify(m))], ...Object.entries(files).map(([p, text]) => [p, Buffer.from(text)] as [string, Buffer])])
}

function storeOnly() {
  const dir = mkdtempSync(join(tmpdir(), 'atelier-pack-sync-'))
  dirs.push(dir)
  const store = new PackStore(dir)
  const install = (files: PackFiles): void => void store.install(files, { source: { kind: 'file' }, signature: 'unsigned', keyId: null, enable: true })
  return { dir, store, install }
}

function setup() {
  const { dir, store, install } = storeOnly()
  const skills = { setPackSkills: vi.fn(), setBuiltinsHidden: vi.fn(), builtinNames: () => [] as string[] }
  const app = { dataDir: dir, smoke: false, skillRoutines: { skills }, windows: { all: () => [], focused: () => null, fromWebContents: () => null }, tabsRegistry: { all: () => [] }, broadcast: vi.fn() }
  const runtime = new PacksRuntime({ store, app: app as never, preload: join(dir, 'pack.js'), installSession: () => null })
  return { store, runtime, skills, install, app }
}

describe('the contribution sync', () => {
  it('hands skills, tweaks and accents over only when what they come from changed', () => {
    const { store, runtime, skills, install } = setup()
    let accents = 0
    const onAccents = (): void => void accents++
    packAccentEvents.on('changed', onAccents)
    try {
      install(pack('greeter', { skills: ['skills/hi'], tweaks: [{ id: 'quiet', match: ['example.com'], css: 'quiet.css' }], themes: [{ id: 'mint', name: 'Mint', accent: '#2bb39a' }] }, { 'skills/hi/SKILL.md': SKILL, 'quiet.css': '#promo { display: none }' }, ['example.com']))
      runtime.sync()
      expect(skills.setPackSkills).toHaveBeenCalledTimes(1)
      expect(skills.setPackSkills.mock.calls[0]?.[0].map((s: { name: string }) => s.name)).toEqual(['say-hi'])
      expect(setPackTweakRules).toHaveBeenCalledTimes(1)
      expect(accents).toBe(1)

      // A draft written, an index read, a sync for nothing: nothing to hand over.
      store.createDraft({ id: 'scratch', name: 'Scratch', description: 'Draft.' })
      store.saveIndex({ url: 'https://x.test/index.json', name: null, addedAt: 1, lastError: null })
      runtime.sync()
      runtime.sync()
      expect(skills.setPackSkills).toHaveBeenCalledTimes(1)
      expect(setPackTweakRules).toHaveBeenCalledTimes(1)
      expect(accents).toBe(1)

      // Turning the pack off takes all of it away at once.
      store.setEnabled('greeter', false)
      runtime.sync()
      expect(skills.setPackSkills).toHaveBeenCalledTimes(2)
      expect(skills.setPackSkills.mock.calls[1]?.[0]).toEqual([])
      expect(vi.mocked(setPackTweakRules).mock.calls.at(-1)?.[0]).toBeNull()
      expect(accents).toBe(2)
    } finally {
      packAccentEvents.off('changed', onAccents)
      runtime.dispose()
    }
  })

  it('knows at once that a pack turned on runs, before the batched sync', () => {
    const { store, runtime, install } = setup()
    try {
      install(pack('notes', {}))
      runtime.sync()
      store.setEnabled('notes', false)
      runtime.sync()
      expect(runtime.isRunning('notes')).toBe(false)
      store.setEnabled('notes', true)
      runtime.invalidate()
      expect(runtime.isRunning('notes')).toBe(true)
    } finally {
      runtime.dispose()
    }
  })
})

describe('new-tab cards', () => {
  it('runs only the cards shown, answers from what they said last, and runs a stale one again in the background', async () => {
    const { runtime, install, app } = setup()
    let now = 1_000_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    let said = 'first'
    const call = vi.spyOn(runtime.tools, 'call').mockImplementation(async () => ({ ok: true, value: said }))
    try {
      const cards = Array.from({ length: 6 }, (_, i) => ({ id: `c${i}`, title: `Card ${i}`, module: 'cards/c.js' }))
      install(pack('board', { cards }, { 'cards/c.js': 'export async function run() { return "x" }\n' }))
      runtime.sync()
      const shown = await runtime.cards()
      expect(shown.map((c) => c.cardId)).toEqual(['c0', 'c1', 'c2', 'c3'])
      expect(call).toHaveBeenCalledTimes(4)

      // A new tab a moment later: what they said, at once, and nothing runs.
      expect((await runtime.cards()).map((c) => c.lines)).toEqual([['first'], ['first'], ['first'], ['first']])
      expect(call).toHaveBeenCalledTimes(4)

      // Five minutes on: the old lines at once, and the cards run again behind them.
      now += 5 * 60_000
      said = 'second'
      expect((await runtime.cards()).map((c) => c.lines[0])).toEqual(['first', 'first', 'first', 'first'])
      expect(call).toHaveBeenCalledTimes(8)
      await new Promise((r) => setTimeout(r, 0))
      expect(app.broadcast).toHaveBeenCalledWith({ type: 'pack-cards' })
      expect((await runtime.cards()).map((c) => c.lines[0])).toEqual(['second', 'second', 'second', 'second'])
      expect(call).toHaveBeenCalledTimes(8)
    } finally {
      clock.mockRestore()
      call.mockRestore()
      runtime.dispose()
    }
  })
})

describe('the store', () => {
  it('sorts its packs once per change, and lists one installed or removed at once', () => {
    const { store, install } = storeOnly()
    install(pack('zebra', {}))
    install(pack('apple', {}))
    const first = store.all()
    expect(first.map((p) => p.manifest.id)).toEqual(['apple', 'zebra'])
    first.reverse()
    expect(store.all().map((p) => p.manifest.id)).toEqual(['apple', 'zebra'])
    install(pack('mango', {}))
    expect(store.all().map((p) => p.manifest.id)).toEqual(['apple', 'mango', 'zebra'])
    store.remove('apple')
    expect(store.all().map((p) => p.manifest.id)).toEqual(['mango', 'zebra'])
  })

  it('writes nothing and says nothing when an update check finds what it found before', () => {
    const { store, install } = storeOnly()
    install(pack('notes', {}))
    let changed = 0
    store.on('changed', () => changed++)
    store.setUpdate('notes', null)
    expect(changed).toBe(0)
    store.setUpdate('notes', { version: '1.1.0', url: 'https://x.test/n.atelierpack', added: [] })
    store.setUpdate('notes', { version: '1.1.0', url: 'https://x.test/n.atelierpack', added: [] })
    expect(changed).toBe(1)
    store.setUpdate('notes', null)
    expect(changed).toBe(2)
  })
})
