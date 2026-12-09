/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false },
  session: { fromPartition: () => ({}) },
  ipcMain: { handle: () => undefined, on: () => undefined, removeHandler: () => undefined, off: () => undefined },
}))

import { PACK_MANIFEST_FILE } from '@shared/packs'
import { resetClientToolsForTests, runClientTool, type ClientToolContext } from '../src/main/agent/tools/registry'

type AgentEvent = Parameters<ClientToolContext['emit']>[0]
import { registerPackBuilderTools, type BuilderStudio } from '../src/main/packs/builder'
import { PackStore } from '../src/main/packs/store'

// The companion's file tools in a draft (docs/studio.md › What the companion
// can do): exact edits, moving, deleting, searching and reading in parts, each
// write kept for the Studio's history first, and the person's edits by hand
// passed on once.

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
beforeEach(() => resetClientToolsForTests())

function setup(): { store: PackStore; kept: Array<{ id: string; path: string; turnId: string | null }>; events: AgentEvent[]; edits: string[]; unread: Set<string>; ctx: ClientToolContext } {
  const dir = mkdtempSync(join(tmpdir(), 'atelier-builder-files-'))
  dirs.push(dir)
  const store = new PackStore(dir)
  const kept: Array<{ id: string; path: string; turnId: string | null }> = []
  const edits: string[] = []
  const unread = new Set<string>()
  const studio: BuilderStudio = {
    beforeWrite: (id, path, by) => void kept.push({ id, path, turnId: by.turnId }),
    takeHandEdits: () => edits.splice(0),
    editedByHand: (_id, path) => unread.has(path),
    sawFile: (_id, path) => void unread.delete(path),
    checked: () => null,
  }
  registerPackBuilderTools({ store, runtime: {} as never, app: {} as never, companionName: () => 'Nova', isOwn: () => false, studio })
  const events: AgentEvent[] = []
  const ctx: ClientToolContext = { chatId: 'c1', companionId: 'nova', isPrivate: false, isRoutine: false, signal: new AbortController().signal, emit: (e) => void events.push(e), turnId: 't1', ask: () => Promise.reject(new Error('no')) }
  return { store, kept, events, edits, unread, ctx }
}

const run = (name: string, args: unknown, ctx: ClientToolContext): ReturnType<typeof runClientTool> => runClientTool(name, args, ctx)
const text = (store: PackStore, path: string): string | null => store.readDraftBytes('notes', path)?.toString('utf8') ?? null

describe('the builder’s file tools', () => {
  it('create_pack starts a draft and puts a card in the chat', async () => {
    const { store, events, ctx } = setup()
    const r = await run('create_pack', { id: 'notes', name: 'Notes', description: 'Quick notes' }, ctx)
    expect(r.isError).toBeUndefined()
    expect(store.hasDraft('notes')).toBe(true)
    expect(store.draftChat('notes')).toBe('c1')
    expect(events).toContainEqual(expect.objectContaining({ type: 'pack-draft', packId: 'notes', name: 'Notes' }))
  })

  it('a draft made again after its old one was deleted belongs to the chat that makes it', async () => {
    const { store, ctx } = setup()
    await run('create_pack', { id: 'notes', name: 'Notes', description: 'Quick notes' }, ctx)
    expect(store.draftChat('notes')).toBe('c1')
    store.removeDraft('notes')
    expect(store.draftChat('notes')).toBeNull()
    // Even when the old record outlived its draft (deleted in the folder), the new draft is the new chat's.
    store.noteDraftChat('notes', 'c1')
    await run('create_pack', { id: 'notes', name: 'Notes', description: 'Quick notes' }, { ...ctx, chatId: 'c2' })
    expect(store.draftChat('notes')).toBe('c2')
    expect(store.draftOfChat('c2')).toBe('notes')
    // Asking for it again from another chat leaves it with the one building it.
    expect((await run('create_pack', { id: 'notes', name: 'Notes', description: 'Quick notes' }, { ...ctx, chatId: 'c3' })).isError).toBe(true)
    expect(store.draftChat('notes')).toBe('c2')
  })

  it('write_pack_file writes text or base64, keeping the file first', async () => {
    const { store, kept, ctx } = setup()
    store.createDraft({ id: 'notes', name: 'Notes', description: 'Notes' })
    await run('write_pack_file', { id: 'notes', path: 'app/main.js', content: 'let a = 1\n' }, ctx)
    expect(text(store, 'app/main.js')).toBe('let a = 1\n')
    await run('write_pack_file', { id: 'notes', path: 'app/dot.png', content: Buffer.from([1, 2, 3]).toString('base64'), encoding: 'base64' }, ctx)
    expect([...(store.readDraftBytes('notes', 'app/dot.png') ?? [])]).toEqual([1, 2, 3])
    expect((await run('write_pack_file', { id: 'notes', path: 'x.png', content: 'not base64!', encoding: 'base64' }, ctx)).isError).toBe(true)
    expect(kept).toEqual([
      { id: 'notes', path: 'app/main.js', turnId: 't1' },
      { id: 'notes', path: 'app/dot.png', turnId: 't1' },
    ])
  })

  it('edit_pack_file replaces exact text once, or everywhere with all, and says why it can’t', async () => {
    const { store, ctx } = setup()
    store.createDraft({ id: 'notes', name: 'Notes', description: 'Notes' })
    store.writeDraftFile('notes', 'app/main.js', 'const a = 1\nconst b = 1\nlog(a)\n')
    expect((await run('edit_pack_file', { id: 'notes', path: 'app/main.js', old: 'const b = 1', new: 'const b = 2' }, ctx)).isError).toBeUndefined()
    expect(text(store, 'app/main.js')).toBe('const a = 1\nconst b = 2\nlog(a)\n')

    const twice = await run('edit_pack_file', { id: 'notes', path: 'app/main.js', old: 'const', new: 'let' }, ctx)
    expect(twice).toMatchObject({ isError: true, content: expect.stringMatching(/2 times/) })
    await run('edit_pack_file', { id: 'notes', path: 'app/main.js', old: 'const', new: 'let', all: true }, ctx)
    expect(text(store, 'app/main.js')).toBe('let a = 1\nlet b = 2\nlog(a)\n')

    const missing = await run('edit_pack_file', { id: 'notes', path: 'app/main.js', old: 'log(a)\n  extra', new: 'x' }, ctx)
    expect(missing).toMatchObject({ isError: true, content: expect.stringMatching(/line 3/) })
    expect((await run('edit_pack_file', { id: 'notes', path: 'nope.js', old: 'a', new: 'b' }, ctx)).isError).toBe(true)
    // $ patterns in the new text stay as written.
    await run('edit_pack_file', { id: 'notes', path: 'app/main.js', old: 'log(a)', new: 'log("$&$1")' }, ctx)
    expect(text(store, 'app/main.js')).toContain('log("$&$1")')
  })

  it('delete_pack_file and move_pack_file keep both paths first and never touch the manifest', async () => {
    const { store, kept, ctx } = setup()
    store.createDraft({ id: 'notes', name: 'Notes', description: 'Notes' })
    store.writeDraftFile('notes', 'a.js', 'a')
    await run('move_pack_file', { id: 'notes', from: 'a.js', to: 'lib/a.js' }, ctx)
    expect(text(store, 'lib/a.js')).toBe('a')
    expect(text(store, 'a.js')).toBeNull()
    expect(kept.map((k) => k.path)).toEqual(['a.js', 'lib/a.js'])
    await run('delete_pack_file', { id: 'notes', path: 'lib/a.js' }, ctx)
    expect(text(store, 'lib/a.js')).toBeNull()
    expect((await run('delete_pack_file', { id: 'notes', path: PACK_MANIFEST_FILE }, ctx)).isError).toBe(true)
    expect((await run('move_pack_file', { id: 'notes', from: PACK_MANIFEST_FILE, to: 'm.json' }, ctx)).isError).toBe(true)
    expect((await run('delete_pack_file', { id: 'notes', path: 'gone.js' }, ctx)).isError).toBe(true)
  })

  it('changes files with asset names inside an app’s folder', async () => {
    const { store, ctx } = setup()
    store.createDraft({ id: 'notes', name: 'Notes', description: 'Notes' })
    const manifest = JSON.parse(store.readDraftBytes('notes', PACK_MANIFEST_FILE)?.toString('utf8') ?? '{}') as Record<string, unknown>
    store.writeDraftFile('notes', PACK_MANIFEST_FILE, JSON.stringify({ ...manifest, manifestVersion: 2, contributes: { apps: [{ id: 'main', name: 'Notes', root: 'app', entry: 'index.html', build: 'bundled', kind: 'tool' }] } }))
    expect((await run('write_pack_file', { id: 'notes', path: 'app/level one.txt', content: 'a b' }, ctx)).isError).toBeUndefined()
    expect((await run('edit_pack_file', { id: 'notes', path: 'app/level one.txt', old: 'a', new: 'c' }, ctx)).isError).toBeUndefined()
    expect(text(store, 'app/level one.txt')).toBe('c b')
    expect((await run('move_pack_file', { id: 'notes', from: 'app/level one.txt', to: 'app/level 1.txt' }, ctx)).isError).toBeUndefined()
    expect((await run('delete_pack_file', { id: 'notes', path: 'app/level 1.txt' }, ctx)).isError).toBeUndefined()
    expect((await run('write_pack_file', { id: 'notes', path: 'level one.txt', content: 'x' }, ctx)).isError).toBe(true)
  })

  it('search_pack_files finds lines by pattern, in one folder if asked', async () => {
    const { store, ctx } = setup()
    store.createDraft({ id: 'notes', name: 'Notes', description: 'Notes' })
    store.writeDraftFile('notes', 'app/main.js', 'atelier.fetch(url)\nconsole.log(1)\n')
    store.writeDraftFile('notes', 'tools/t.js', 'await atelier.fetch(x)\n')
    const all = await run('search_pack_files', { id: 'notes', pattern: 'atelier\\.fetch\\(' }, ctx)
    expect(all.content).toBe('app/main.js:1: atelier.fetch(url)\ntools/t.js:1: await atelier.fetch(x)')
    const one = await run('search_pack_files', { id: 'notes', pattern: 'ATELIER', path: 'tools/', ignoreCase: true }, ctx)
    expect(one.content).toBe('tools/t.js:1: await atelier.fetch(x)')
    expect((await run('search_pack_files', { id: 'notes', pattern: 'nothing-here' }, ctx)).content).toBe('No matches.')
    expect((await run('search_pack_files', { id: 'notes', pattern: '(' }, ctx)).isError).toBe(true)
  })

  it('search_pack_files stops a pattern that would run away, without holding the main thread', async () => {
    const { store, ctx } = setup()
    store.createDraft({ id: 'notes', name: 'Notes', description: 'Notes' })
    store.writeDraftFile('notes', 'app/long.txt', `${'a'.repeat(40)}!\n`)
    let ticks = 0
    const tick = setInterval(() => ticks++, 20)
    const started = Date.now()
    const r = await run('search_pack_files', { id: 'notes', pattern: '^(a+)+$' }, ctx)
    clearInterval(tick)
    expect(r).toMatchObject({ isError: true, content: expect.stringMatching(/took longer/) })
    expect(Date.now() - started).toBeLessThan(4_500)
    // The main thread kept running meanwhile.
    expect(ticks).toBeGreaterThan(20)
  }, 10_000)

  it('read_pack_file reads a part with numbered lines, and says where the next starts', async () => {
    const { store, ctx } = setup()
    store.createDraft({ id: 'notes', name: 'Notes', description: 'Notes' })
    store.writeDraftFile('notes', 'app/main.js', Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n'))
    expect((await run('read_pack_file', { id: 'notes', path: 'app/main.js' }, ctx)).content).toMatch(/^line 1\nline 2/)
    const part = await run('read_pack_file', { id: 'notes', path: 'app/main.js', offset: 10, limit: 3 }, ctx)
    expect(part.content).toContain('10\tline 10\n11\tline 11\n12\tline 12')
    expect(part.content).toMatch(/13/)
    store.writeDraftFile('notes', 'pic.png', Buffer.from([0x89, 0, 1]))
    expect((await run('read_pack_file', { id: 'notes', path: 'pic.png' }, ctx)).content).toMatch(/binary/)
  })

  it('won’t overwrite or delete a file the person changed by hand until it is read again', async () => {
    const { store, unread, ctx } = setup()
    store.createDraft({ id: 'notes', name: 'Notes', description: 'Notes' })
    store.writeDraftFile('notes', 'app/main.js', 'mine\n')
    unread.add('app/main.js')
    const write = await run('write_pack_file', { id: 'notes', path: 'app/main.js', content: 'stale\n' }, ctx)
    expect(write).toMatchObject({ isError: true, content: expect.stringMatching(/changed app\/main\.js by hand/) })
    expect(text(store, 'app/main.js')).toBe('mine\n')
    expect((await run('delete_pack_file', { id: 'notes', path: 'app/main.js' }, ctx)).isError).toBe(true)
    expect((await run('move_pack_file', { id: 'notes', from: 'app/main.js', to: 'app/old.js' }, ctx)).isError).toBe(true)
    // An exact edit works on the file as it is, so it keeps the person's change.
    expect((await run('edit_pack_file', { id: 'notes', path: 'app/main.js', old: 'mine', new: 'mine too' }, ctx)).isError).toBeUndefined()
    // Once read, it is the companion's to change.
    expect((await run('read_pack_file', { id: 'notes', path: 'app/main.js' }, ctx)).content).toBe('mine too\n')
    expect((await run('write_pack_file', { id: 'notes', path: 'app/main.js', content: 'ours\n' }, ctx)).isError).toBeUndefined()
    expect(text(store, 'app/main.js')).toBe('ours\n')
  })

  it('passes on the person’s edits by hand once, in the next result', async () => {
    const { store, edits, ctx } = setup()
    store.createDraft({ id: 'notes', name: 'Notes', description: 'Notes' })
    edits.push('app/style.css')
    const first = await run('write_pack_file', { id: 'notes', path: 'a.js', content: 'a' }, ctx)
    expect(JSON.parse(first.content).editedByHand).toMatch(/app\/style\.css/)
    const second = await run('write_pack_file', { id: 'notes', path: 'a.js', content: 'b' }, ctx)
    expect(JSON.parse(second.content).editedByHand).toBeUndefined()
  })
})
