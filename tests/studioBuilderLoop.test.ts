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
vi.mock('../src/main/packs/compile', () => ({
  compileProblems: (path: string, text: string) => (text.includes('<<<') ? [`${path}:1: Unexpected token`] : []),
}))

import { PACK_MANIFEST_FILE, type PackManifest } from '@shared/packs'
import { STUDIO_LIMITS } from '@shared/studio'
import { resetClientToolsForTests, runClientTool, type ClientToolContext } from '../src/main/agent/tools/registry'
import { BUILDER_TOOL_NAMES } from '../src/main/packs/agentTools'
import { compileCheck, registerPackBuilderTools, type DraftCheckOutcome } from '../src/main/packs/builder'
import { PackStore } from '../src/main/packs/store'
import { Studio } from '../src/main/packs/studio'

// The builder loop (docs/studio.md › What the companion can do): several
// files in one write, several edits in one call, one change per reply in the
// history, compile problems as the files are written, and the running draft
// reloading once its files have settled.

const dirs: string[] = []
const studios: Studio[] = []
afterEach(() => {
  for (const s of studios.splice(0)) s.dispose()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  vi.useRealTimers()
})
beforeEach(() => resetClientToolsForTests())

/** The agent host's control listeners, to end a reply. */
const control: Array<(signal: unknown) => void> = []
const replyEnds = (chatId: string): void => {
  for (const listener of [...control]) listener({ kind: 'event', chatId, event: { type: 'status', status: 'idle' } })
}

function setup(): { store: PackStore; studio: Studio; runtime: Record<string, ReturnType<typeof vi.fn>>; ctx: ClientToolContext } {
  const dir = mkdtempSync(join(tmpdir(), 'atelier-builder-loop-'))
  dirs.push(dir)
  const store = new PackStore(dir)
  control.length = 0
  const running = new Set<string>()
  const runtime = {
    isDraftRunning: vi.fn((id: string) => running.has(id)),
    setDraftRun: vi.fn((id: string, manifest: PackManifest | null) => {
      if (manifest) running.add(id)
      return manifest !== null
    }),
    endDraftRun: vi.fn(),
    reloadDraftPages: vi.fn(),
    openDraft: vi.fn(() => ({ id: 'tab-1' })),
  }
  const studio = new Studio({
    store,
    runtime: runtime as never,
    app: {
      agent: {
        onControl: (listener: (signal: unknown) => void) => {
          control.push(listener)
          return () => void control.splice(control.indexOf(listener), 1)
        },
        view: () => ({}),
      },
    } as never,
    startChat: () => 'chat-1',
    check: async () => {
      throw new Error('not here')
    },
    broadcast: () => undefined,
  })
  studios.push(studio)
  registerPackBuilderTools({ store, runtime: {} as never, app: {} as never, companionName: () => 'Nova', isOwn: () => true, studio })
  const ctx: ClientToolContext = { chatId: 'c1', companionId: 'nova', isPrivate: false, isRoutine: false, signal: new AbortController().signal, emit: () => undefined, turnId: 't1', ask: () => Promise.reject(new Error('no')) }
  store.createDraft({ id: 'notes', name: 'Notes', description: 'Notes' })
  return { store, studio, runtime, ctx }
}

const text = (store: PackStore, path: string): string | null => store.readDraftBytes('notes', path)?.toString('utf8') ?? null
const body = (r: { content: string }): Record<string, unknown> => JSON.parse(r.content) as Record<string, unknown>

describe('write_pack_files', () => {
  it('is one of the builder’s tools', () => {
    expect(BUILDER_TOOL_NAMES).toContain('write_pack_files')
  })

  it('writes several files in one call, the manifest first, as one change of the reply with the edits after it', async () => {
    const { store, studio, ctx } = setup()
    const manifest = { ...JSON.parse(text(store, PACK_MANIFEST_FILE) ?? '{}'), manifestVersion: 2, contributes: { apps: [{ id: 'main', name: 'Notes', root: 'app', entry: 'index.html', build: 'kit', kit: 1, kind: 'tool' }] } }
    const r = await runClientTool(
      'write_pack_files',
      {
        id: 'notes',
        files: [
          // An asset name only an app's folder allows: it needs the manifest written first.
          { path: 'app/level one.txt', content: 'one' },
          { path: 'app/index.html', content: '<!doctype html><main class="ax-app"></main>' },
          { path: PACK_MANIFEST_FILE, content: JSON.stringify(manifest) },
          { path: 'app/dot.png', content: Buffer.from([1, 2, 3]).toString('base64'), encoding: 'base64' },
        ],
      },
      ctx,
    )
    expect(r.isError).toBeUndefined()
    expect(body(r)).toMatchObject({ ok: true, written: [PACK_MANIFEST_FILE, 'app/level one.txt', 'app/index.html', 'app/dot.png'] })
    expect(text(store, 'app/level one.txt')).toBe('one')
    expect([...(store.readDraftBytes('notes', 'app/dot.png') ?? [])]).toEqual([1, 2, 3])
    // An edit with several changes in the same reply joins the same change.
    await runClientTool('edit_pack_file', { id: 'notes', path: 'app/level one.txt', edits: [{ old: 'one', new: 'two' }] }, { ...ctx, turnId: 't2' })
    const [change] = studio.changes('notes')
    expect(studio.changes('notes')).toHaveLength(1)
    expect(change).toMatchObject({ open: true, author: { kind: 'companion', name: 'Nova' } })
    expect(change?.files.map((f) => f.path).sort()).toEqual(['app/dot.png', 'app/index.html', 'app/level one.txt', PACK_MANIFEST_FILE])
    // The reply ends; going back undoes all of it at once.
    replyEnds('c1')
    studio.goBack('notes', change?.seq as number)
    expect(text(store, 'app/index.html')).toBeNull()
    expect(text(store, 'app/level one.txt')).toBeNull()
    expect(JSON.parse(text(store, PACK_MANIFEST_FILE) ?? '{}').contributes).toEqual({})
  })

  it('writes nothing when a file is listed twice, isn’t base64, or was changed by hand and not read again', async () => {
    const { store, studio, ctx } = setup()
    const twice = await runClientTool('write_pack_files', { id: 'notes', files: [{ path: 'a.js', content: '1' }, { path: 'a.js', content: '2' }] }, ctx)
    expect(twice).toMatchObject({ isError: true, content: expect.stringMatching(/a\.js is in the list more than once.*Nothing was written/) })
    const bad = await runClientTool('write_pack_files', { id: 'notes', files: [{ path: 'a.js', content: '1' }, { path: 'x.png', content: 'not base64!', encoding: 'base64' }] }, ctx)
    expect(bad).toMatchObject({ isError: true, content: expect.stringMatching(/x\.png is not base64/) })
    studio.writeFile('notes', 'b.js', 'mine')
    const theirs = await runClientTool('write_pack_files', { id: 'notes', files: [{ path: 'a.js', content: '1' }, { path: 'b.js', content: 'stale' }] }, ctx)
    expect(theirs).toMatchObject({ isError: true, content: expect.stringMatching(/changed b\.js by hand/) })
    expect(text(store, 'a.js')).toBeNull()
    expect(text(store, 'b.js')).toBe('mine')
  })

  it('lists a file that fails and still writes the others', async () => {
    const { store, ctx } = setup()
    const r = await runClientTool('write_pack_files', { id: 'notes', files: [{ path: 'a.js', content: '1' }, { path: '../out.js', content: 'x' }, { path: 'c.js', content: '3' }] }, ctx)
    expect(r.isError).toBe(true)
    expect(body(r)).toMatchObject({ ok: false, written: ['a.js', 'c.js'], failed: [{ path: '../out.js', error: expect.stringMatching(/not a file path/) }] })
    expect(text(store, 'c.js')).toBe('3')
  })

  it('reports compile problems as files are written', async () => {
    const { ctx } = setup()
    const many = await runClientTool('write_pack_files', { id: 'notes', files: [{ path: 'app/App.tsx', content: 'const a = <<<' }, { path: 'app/ok.tsx', content: 'export {}' }, { path: 'app/notes.txt', content: '<<<' }] }, ctx)
    expect(body(many)).toMatchObject({ compile: ['app/App.tsx:1: Unexpected token'], next: expect.stringMatching(/compile problems/) })
    const one = await runClientTool('write_pack_file', { id: 'notes', path: 'app/b.css', content: '@import "tailwindcss"; <<<' }, ctx)
    expect(body(one).compile).toEqual(['app/b.css:1: Unexpected token'])
    expect(body(await runClientTool('write_pack_file', { id: 'notes', path: 'app/c.ts', content: 'export const c = 1' }, ctx)).compile).toBeUndefined()
    expect(compileCheck('app/x.js', '<<<')).toEqual([])
    expect(compileCheck('app/x.jsx', Buffer.from('<<<'))).toEqual(['app/x.jsx:1: Unexpected token'])
  })
})

describe('edit_pack_file with several edits', () => {
  it('applies them in order, each to what the one before left', async () => {
    const { store, ctx } = setup()
    store.writeDraftFile('notes', 'app/main.js', 'const a = 1\nconst b = 1\nlog(a)\n')
    const r = await runClientTool('edit_pack_file', { id: 'notes', path: 'app/main.js', edits: [{ old: 'const a = 1', new: 'const a = 2' }, { old: 'const', new: 'let', all: true }, { old: 'let a = 2', new: 'let a = 3' }] }, ctx)
    expect(body(r)).toMatchObject({ ok: true, replaced: 4 })
    expect(text(store, 'app/main.js')).toBe('let a = 3\nlet b = 1\nlog(a)\n')
  })

  it('changes nothing when one of them can’t apply, and says which', async () => {
    const { store, ctx } = setup()
    store.writeDraftFile('notes', 'app/main.js', 'one\ntwo\ntwo\n')
    const missing = await runClientTool('edit_pack_file', { id: 'notes', path: 'app/main.js', edits: [{ old: 'one', new: 'uno' }, { old: 'three', new: 'tres' }] }, ctx)
    expect(missing).toMatchObject({ isError: true, content: expect.stringMatching(/^Edit 2 of 2: That text is not in app\/main\.js \(after the edits before it\).*Nothing was changed\.$/) })
    const twice = await runClientTool('edit_pack_file', { id: 'notes', path: 'app/main.js', edits: [{ old: 'one', new: 'uno' }, { old: 'two', new: 'dos' }] }, ctx)
    expect(twice).toMatchObject({ isError: true, content: expect.stringMatching(/^Edit 2 of 2: That text appears 2 times/) })
    expect(text(store, 'app/main.js')).toBe('one\ntwo\ntwo\n')
  })

  it('keeps the one-change form, and refuses both forms at once or neither', async () => {
    const { store, ctx } = setup()
    store.writeDraftFile('notes', 'a.js', 'x = 1')
    expect((await runClientTool('edit_pack_file', { id: 'notes', path: 'a.js', old: 'x = 1', new: 'x = 2' }, ctx)).isError).toBeUndefined()
    expect(text(store, 'a.js')).toBe('x = 2')
    expect((await runClientTool('edit_pack_file', { id: 'notes', path: 'a.js', old: 'x', new: 'y', edits: [{ old: 'x', new: 'y' }] }, ctx)).isError).toBe(true)
    expect((await runClientTool('edit_pack_file', { id: 'notes', path: 'a.js' }, ctx)).isError).toBe(true)
    expect((await runClientTool('edit_pack_file', { id: 'notes', path: 'a.js', edits: [] }, ctx)).isError).toBe(true)
  })

  it('reports compile problems in the file it changed', async () => {
    const { store, ctx } = setup()
    store.writeDraftFile('notes', 'app/App.tsx', 'export const A = () => <div/>')
    const r = await runClientTool('edit_pack_file', { id: 'notes', path: 'app/App.tsx', old: '<div/>', new: '<<<div/>' }, ctx)
    expect(body(r).compile).toEqual(['app/App.tsx:1: Unexpected token'])
  })
})

describe('the running draft reloads once its files settle', () => {
  const open = (): ReturnType<typeof setup> => {
    vi.useFakeTimers()
    const s = setup()
    s.studio.open('notes', null)
    vi.advanceTimersByTime(STUDIO_LIMITS.reloadMs + 10)
    s.runtime.reloadDraftPages?.mockClear()
    return s
  }

  it('waits until the companion’s writes have stopped for a moment', () => {
    const { store, runtime } = open()
    expect(STUDIO_LIMITS.reloadMs).toBeGreaterThanOrEqual(800)
    store.writeDraftFile('notes', 'a.js', '1')
    vi.advanceTimersByTime(STUDIO_LIMITS.reloadMs - 100)
    store.writeDraftFile('notes', 'b.js', '2')
    vi.advanceTimersByTime(STUDIO_LIMITS.reloadMs - 100)
    expect(runtime.reloadDraftPages).not.toHaveBeenCalled()
    vi.advanceTimersByTime(200)
    expect(runtime.reloadDraftPages).toHaveBeenCalledTimes(1)
  })

  it('reloads sooner after the person’s own save', () => {
    const { studio, runtime } = open()
    studio.writeFile('notes', 'a.js', 'mine')
    vi.advanceTimersByTime(STUDIO_LIMITS.handReloadMs + 10)
    expect(runtime.reloadDraftPages).toHaveBeenCalledTimes(1)
  })

  it('holds the reload through a batch of writes and reloads once after it', () => {
    const { store, studio, runtime } = open()
    store.writeDraftFile('notes', 'a.js', '1')
    const release = studio.holdReload('notes')
    vi.advanceTimersByTime(STUDIO_LIMITS.reloadMs * 3)
    store.writeDraftFile('notes', 'b.js', '2')
    vi.advanceTimersByTime(STUDIO_LIMITS.reloadMs * 3)
    expect(runtime.reloadDraftPages).not.toHaveBeenCalled()
    release()
    release()
    vi.advanceTimersByTime(STUDIO_LIMITS.reloadMs + 10)
    expect(runtime.reloadDraftPages).toHaveBeenCalledTimes(1)
    // A hold with nothing written meanwhile reloads nothing.
    studio.holdReload('notes')()
    vi.advanceTimersByTime(STUDIO_LIMITS.reloadMs * 2)
    expect(runtime.reloadDraftPages).toHaveBeenCalledTimes(1)
  })

  it('reloads once for write_pack_files', async () => {
    const { runtime, ctx } = open()
    await runClientTool('write_pack_files', { id: 'notes', files: Array.from({ length: 5 }, (_, i) => ({ path: `f${i}.js`, content: String(i) })) }, ctx)
    vi.advanceTimersByTime(STUDIO_LIMITS.reloadMs + 10)
    expect(runtime.reloadDraftPages).toHaveBeenCalledTimes(1)
  })
})

describe('the Checks', () => {
  const OUTCOME: DraftCheckOutcome = {
    ok: true,
    problems: [],
    permissions: [],
    tools: [],
    panels: [],
    results: [],
    playtest: { ok: true, app: 'main', errors: [], frames: null },
    worlds: null,
    log: [],
    images: [
      { label: 'start', mediaType: 'image/jpeg', data: 'AAAA' },
      { label: 'light', mediaType: 'image/jpeg', data: 'BBBB' },
      { label: 'dark', mediaType: 'image/jpeg', data: 'CCCC' },
      { label: 'phone 390×844', mediaType: 'image/jpeg', data: 'DDDD' },
      { label: 'panel side', mediaType: 'image/jpeg', data: 'EEEE' },
    ],
    played: 4,
    still: 1,
  }

  it('list compile problems with the draft’s problems, and keep the design findings', () => {
    const { studio } = setup()
    studio.checked('notes', { ...OUTCOME, compile: ['app/App.tsx:3: Unexpected token'], design: [{ rule: 'contrast', what: 'Low', where: 'p', fix: 'Darker' }] }, 'companion')
    expect(studio.view('notes').lastCheck).toMatchObject({ ok: false, problems: ['app/App.tsx:3: Unexpected token'], design: [{ rule: 'contrast', what: 'Low', where: 'p', fix: 'Darker' }] })
    studio.checked('notes', OUTCOME, 'you')
    expect(studio.view('notes').lastCheck).toMatchObject({ ok: true, problems: [], design: [] })
  })

  it('show the app’s light view on the cards, not its phone or panel picture', () => {
    const { studio } = setup()
    studio.checked('notes', OUTCOME, 'companion')
    expect(studio.still('notes')).toBe('data:image/jpeg;base64,BBBB')
    // Without a light view, the last frame the app played.
    studio.checked('notes', { ...OUTCOME, still: undefined }, 'companion')
    expect(studio.still('notes')).toBe('data:image/jpeg;base64,DDDD')
  })
})
