/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false },
}))

import { PACK_MANIFEST_FILE, type PackManifest } from '@shared/packs'
import { STUDIO_LIMITS } from '@shared/studio'
import type { DraftCheckOutcome } from '../src/main/packs/builder'
import { PackStore } from '../src/main/packs/store'
import { Studio, packFileName, packIdFrom, type StudioDeps } from '../src/main/packs/studio'

// The Studio in main (docs/studio.md): opening a draft beside its chat,
// edits by hand as changes the companion hears of, going back, checks, and
// bringing a folder in.

const dirs: string[] = []
const studios: Studio[] = []
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'atelier-studio-main-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const s of studios.splice(0)) s.dispose()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  vi.useRealTimers()
})

const OUTCOME: DraftCheckOutcome = {
  ok: true,
  problems: [],
  permissions: [],
  tools: [],
  panels: [{ panel: 'side', ok: true, errors: [] }],
  results: [],
  playtest: { ok: true, app: 'main', errors: [], frames: { average: 8, p95: 12, count: 120 } },
  worlds: null,
  log: ['ready'],
  images: [{ label: 'start', mediaType: 'image/jpeg', data: 'AAAA' }],
  played: 1,
}

function setup(over: Partial<StudioDeps> = {}): { studio: Studio; store: PackStore; runtime: Record<'isDraftRunning' | 'setDraftRun' | 'endDraftRun' | 'reloadDraftPages' | 'openDraft', ReturnType<typeof vi.fn>>; broadcasts: string[]; chats: string[] } {
  const store = new PackStore(tmp())
  const broadcasts: string[] = []
  const chats: string[] = []
  const live = new Set<string>()
  control.length = 0
  const running = new Set<string>()
  const runtime = {
    isDraftRunning: vi.fn((id: string) => running.has(id)),
    setDraftRun: vi.fn((id: string, manifest: PackManifest | null) => {
      if (manifest) running.add(id)
      return manifest !== null
    }),
    endDraftRun: vi.fn((id: string) => void running.delete(id)),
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
        view: (chatId: string) => {
          if (!live.has(chatId)) throw new Error('gone')
          return {}
        },
      },
    } as never,
    startChat: (id) => {
      const chatId = `chat-${chats.length + 1}-${id}`
      chats.push(chatId)
      live.add(chatId)
      return chatId
    },
    check: async () => OUTCOME,
    broadcast: (id) => void broadcasts.push(id),
    ...over,
  })
  studios.push(studio)
  return { studio, store, runtime, broadcasts, chats }
}

/** The agent host's control listeners, to end a reply. */
const control: Array<(signal: unknown) => void> = []
const replyEnds = (chatId: string): void => {
  for (const listener of [...control]) listener({ kind: 'event', chatId, event: { type: 'status', status: 'idle' } })
}

const manifestOf = (store: PackStore, id: string): Record<string, unknown> => JSON.parse(store.readDraftBytes(id, PACK_MANIFEST_FILE)?.toString('utf8') ?? '{}') as Record<string, unknown>

describe('names from outside', () => {
  it('turns a folder name into a pack id that isn’t taken', () => {
    expect(packIdFrom('My Weather Board!', () => false)).toBe('my-weather-board')
    expect(packIdFrom('Ünïcode Café', () => false)).toBe('unicode-cafe')
    expect(packIdFrom('x', () => false)).toBe('my-pack')
    const taken = new Set(['board', 'board-2'])
    expect(packIdFrom('Board', (id) => taken.has(id))).toBe('board-3')
  })

  it('turns a file name into one a pack can hold', () => {
    expect(packFileName('Hero Image (1).PNG')).toBe('Hero-Image-1.png')
    expect(packFileName('Ünïcode Café.txt')).toBe('Unicode-Cafe.txt')
    expect(packFileName('.hidden')).toBe('hidden')
    expect(packFileName('ok_name-2.js')).toBe('ok_name-2.js')
  })
})

describe('the Studio', () => {
  it('opens a draft beside a new Creator chat, runs it, and finds it again from the chat', () => {
    const { studio, store, runtime, chats } = setup()
    store.createDraft({ id: 'weather', name: 'Weather', description: 'A board' })
    const opened = studio.open('weather', null)
    expect(chats).toHaveLength(1)
    expect(opened).toEqual({ tabId: 'tab-1', chatId: chats[0] })
    expect(runtime.setDraftRun).toHaveBeenCalledWith('weather', expect.objectContaining({ id: 'weather' }), expect.any(Map))
    expect(store.draftChat('weather')).toBe(chats[0])
    expect(studio.forChat(chats[0] as string)).toMatchObject({ id: 'weather', name: 'Weather', chatId: chats[0], installed: false, changes: 0 })
    // Opening again keeps the chat while it lives.
    expect(studio.open('weather', null).chatId).toBe(chats[0])
    expect(chats).toHaveLength(1)
    expect(studio.forChat('nobody')).toBeNull()
  })

  it('with AI off, opens the draft on its own without starting a chat', () => {
    const { studio, store, runtime, chats } = setup({ aiOn: () => false })
    store.createDraft({ id: 'weather', name: 'Weather', description: 'A board' })
    expect(studio.open('weather', null)).toEqual({ tabId: 'tab-1', chatId: null })
    expect(chats).toHaveLength(0)
    expect(runtime.openDraft).toHaveBeenCalled()
    expect(store.draftChat('weather')).toBeNull()
  })

  it('starts no chat when the window can’t hold the draft', () => {
    const { studio, store, runtime, chats } = setup()
    store.createDraft({ id: 'weather', name: 'Weather', description: 'A board' })
    runtime.openDraft.mockImplementation(() => {
      throw new Error('Not in a private window.')
    })
    expect(() => studio.open('weather', null)).toThrow(/private/)
    expect(chats).toHaveLength(0)
  })

  it('refuses drafts that aren’t there', () => {
    const { studio } = setup()
    expect(() => studio.view('ghost')).toThrow()
    expect(() => studio.files('../etc')).toThrow()
  })

  it('keeps edits by hand as changes by You, and tells the companion once', () => {
    const { studio, store } = setup()
    store.createDraft({ id: 'notes', name: 'Notes', description: 'Notes' })
    studio.writeFile('notes', 'app/main.js', 'console.log(1)\n')
    const changes = studio.changes('notes')
    expect(changes[0]).toMatchObject({ author: { kind: 'you' }, files: [{ path: 'app/main.js', change: 'added' }] })
    expect(studio.takeHandEdits('notes')).toEqual(['app/main.js'])
    expect(studio.takeHandEdits('notes')).toEqual([])
    // Named once, but still the person's until the companion reads it.
    expect(studio.editedByHand('notes', 'app/main.js')).toBe(true)
    studio.sawFile('notes', 'app/main.js')
    expect(studio.editedByHand('notes', 'app/main.js')).toBe(false)
    expect(studio.readFile('notes', 'app/main.js')).toMatchObject({ text: 'console.log(1)\n', image: null })
    expect(studio.files('notes')[0]?.path).toBe(PACK_MANIFEST_FILE)
  })

  it('won’t save a manifest that isn’t JSON, a bad path, or move or delete the manifest', () => {
    const { studio, store } = setup()
    store.createDraft({ id: 'notes', name: 'Notes', description: 'Notes' })
    expect(() => studio.writeFile('notes', PACK_MANIFEST_FILE, '{ nope')).toThrow(/JSON/)
    expect(() => studio.writeFile('notes', '../x.js', '')).toThrow()
    expect(() => studio.deleteFile('notes', PACK_MANIFEST_FILE)).toThrow()
    expect(() => studio.moveFile('notes', PACK_MANIFEST_FILE, 'x.json')).toThrow()
    studio.writeFile('notes', 'a.js', 'a')
    studio.writeFile('notes', 'b.js', 'b')
    expect(() => studio.moveFile('notes', 'a.js', 'b.js')).toThrow(/already/)
    expect(() => studio.deleteFile('notes', 'missing.js')).toThrow()
    // A refused write leaves no change behind.
    expect(studio.changes('notes')).toHaveLength(2)
  })

  it('makes a new file only where there is none', () => {
    const { studio, store } = setup()
    store.createDraft({ id: 'notes', name: 'Notes', description: 'Notes' })
    studio.writeFile('notes', 'app/main.js', 'let kept = true\n')
    expect(() => studio.newFile('notes', 'app/main.js')).toThrow(/already/)
    expect(() => studio.newFile('notes', PACK_MANIFEST_FILE)).toThrow(/already/)
    expect(store.readDraftBytes('notes', 'app/main.js')?.toString()).toBe('let kept = true\n')
    studio.newFile('notes', 'app/help.html')
    expect(store.readDraftBytes('notes', 'app/help.html')?.toString()).toBe('')
    expect(studio.changes('notes')[0]).toMatchObject({ author: { kind: 'you' }, files: [{ path: 'app/help.html', change: 'added' }] })
  })

  it('moves and deletes files as changes, and goes back over them', () => {
    const { studio, store } = setup()
    store.createDraft({ id: 'notes', name: 'Notes', description: 'Notes' })
    studio.writeFile('notes', 'a.js', 'A')
    studio.moveFile('notes', 'a.js', 'lib/a.js')
    expect(studio.files('notes').map((f) => f.path)).toEqual([PACK_MANIFEST_FILE, 'lib/a.js'])
    const moved = studio.changes('notes')[0]
    expect(moved?.files).toEqual([
      { path: 'a.js', change: 'removed' },
      { path: 'lib/a.js', change: 'added' },
    ])
    studio.deleteFile('notes', 'lib/a.js')
    studio.goBack('notes', moved?.seq as number)
    expect(store.readDraftBytes('notes', 'a.js')?.toString()).toBe('A')
    expect(store.readDraftBytes('notes', 'lib/a.js')).toBeNull()
    expect(studio.changes('notes')[0]?.wentBackTo).toBe(moved?.seq)
    expect(() => studio.goBack('notes', 999)).toThrow()
  })

  it('adds picked files under a folder with names a pack can hold, never over one there', () => {
    const { studio, store } = setup()
    store.createDraft({ id: 'game', name: 'Game', description: 'A game' })
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    expect(studio.addFiles('game', 'app/assets', [{ name: 'Hero Ship.png', data: png }])).toEqual(['app/assets/Hero-Ship.png'])
    expect(studio.addFiles('game', 'app/assets/', [{ name: 'Hero Ship.png', data: png }])).toEqual(['app/assets/Hero-Ship-2.png'])
    expect(studio.readFile('game', 'app/assets/Hero-Ship.png')).toMatchObject({ text: null, image: expect.stringMatching(/^data:image\/png;base64,/) })
    expect(() => studio.addFiles('game', '../up', [{ name: 'x.png', data: png }])).toThrow()
  })

  it('never reads or writes through a link in the draft’s folder', () => {
    const { studio, store } = setup()
    store.createDraft({ id: 'notes', name: 'Notes', description: 'Notes' })
    studio.writeFile('notes', 'a.js', 'A')
    const outside = tmp()
    writeFileSync(join(outside, 'secret.txt'), 'mine')
    mkdirSync(join(store.draftDir('notes'), 'app'))
    symlinkSync(outside, join(store.draftDir('notes'), 'app', 'lib'))
    symlinkSync(join(outside, 'secret.txt'), join(store.draftDir('notes'), 'notes.txt'))
    const before = studio.changes('notes').length
    // Reading: a linked file isn't in the draft, as readPackFolder has it.
    expect(store.readDraftBytes('notes', 'notes.txt')).toBeNull()
    expect(store.readDraftBytes('notes', 'app/lib/secret.txt')).toBeNull()
    expect(() => store.readDraftFile('notes', 'app/lib/secret.txt')).toThrow(/not in the draft/)
    // Writing, by hand or by the companion, through the linked folder or onto the linked file.
    expect(() => studio.writeFile('notes', 'app/lib/x.js', 'x')).toThrow(/link/)
    expect(() => studio.newFile('notes', 'notes.txt')).toThrow(/link/)
    expect(() => studio.addFiles('notes', 'app/lib', [{ name: 'x.png', data: Buffer.from([1]) }])).toThrow(/link/)
    expect(() => studio.moveFile('notes', 'a.js', 'app/lib/a.js')).toThrow(/link/)
    expect(() => studio.deleteFile('notes', 'app/lib/secret.txt')).toThrow()
    expect(() => store.writeDraftFile('notes', 'notes.txt', 'over')).toThrow(/link/)
    expect(() => store.deleteDraftFile('notes', 'app/lib/secret.txt')).toThrow(/link/)
    expect(() => store.moveDraftFile('notes', 'app/lib/secret.txt', 'b.txt')).toThrow(/link/)
    expect(readdirSync(outside)).toEqual(['secret.txt'])
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('mine')
    expect(studio.changes('notes')).toHaveLength(before)
    // Everything else in the draft works as before.
    studio.writeFile('notes', 'app/main.js', 'ok')
    expect(store.readDraftBytes('notes', 'app/main.js')?.toString()).toBe('ok')
  })

  it('makes one change of a companion’s reply, however many steps it takes, closed when the reply ends', () => {
    const { studio, store } = setup()
    store.createDraft({ id: 'notes', name: 'Notes', description: 'Notes' })
    const by = { chatId: 'c1', turnId: 't1', companion: 'Nova' }
    studio.beforeWrite('notes', 'a.js', by)
    store.writeDraftFile('notes', 'a.js', '1')
    // Each tool step of a reply has its own turn id: still the same change.
    studio.beforeWrite('notes', 'b.js', { ...by, turnId: 't2' })
    store.writeDraftFile('notes', 'b.js', '2')
    expect(studio.changes('notes')).toHaveLength(1)
    expect(studio.changes('notes')[0]).toMatchObject({ open: true, author: { kind: 'companion', name: 'Nova', chatId: 'c1' }, files: [{ path: 'a.js' }, { path: 'b.js' }] })
    // Another chat's reply ending leaves it open; its own reply ending closes it.
    replyEnds('c2')
    expect(studio.changes('notes')[0]?.open).toBe(true)
    replyEnds('c1')
    expect(studio.changes('notes')[0]?.open).toBe(false)
    // The next reply is a change of its own.
    studio.beforeWrite('notes', 'a.js', { ...by, turnId: 't3' })
    store.writeDraftFile('notes', 'a.js', '3')
    expect(studio.changes('notes')).toHaveLength(2)
    // An edit by hand in between closes the companion's change too.
    studio.writeFile('notes', 'c.js', 'c')
    expect(studio.changes('notes').map((c) => c.author.kind)).toEqual(['you', 'companion', 'companion'])
  })

  it('keeps the last check, with its pictures, and says so', async () => {
    const { studio, store, broadcasts } = setup({ now: () => 5000 })
    store.createDraft({ id: 'notes', name: 'Notes', description: 'Notes' })
    const check = await studio.check('notes')
    expect(check).toMatchObject({ at: 5000, by: 'you', ok: true, images: [{ label: 'start', src: 'data:image/jpeg;base64,AAAA' }], playtest: { app: 'main', ok: true } })
    expect(studio.view('notes').lastCheck).toEqual(check)
    expect(broadcasts).toContain('notes')
    studio.checked('notes', { ...OUTCOME, ok: false, problems: ['boom'] }, 'companion')
    expect(studio.view('notes').lastCheck).toMatchObject({ by: 'companion', ok: false, problems: ['boom'] })
  })

  it('keeps each check’s pictures beside the draft, for the chat’s cards (BS-09)', async () => {
    let now = 1000
    const { studio, store } = setup({ now: () => now })
    store.createDraft({ id: 'notes', name: 'Notes', description: 'Notes' })
    expect(studio.still('notes')).toBeNull()
    const first = (await studio.check('notes')).run
    expect(first).toMatch(/^1000-[0-9a-f]{6}$/)
    expect(studio.runFrames('notes', first as string)).toEqual({ run: first, at: 1000, by: 'you', ok: true, app: 'main', frames: [{ label: 'start', src: 'data:image/jpeg;base64,AAAA' }] })
    expect(studio.still('notes')).toBe('data:image/jpeg;base64,AAAA')

    // The still is the last frame the app played, never a world's still after it.
    now = 2000
    const second = studio.checked('notes', { ...OUTCOME, images: [...OUTCOME.images, { label: 'end', mediaType: 'image/jpeg', data: 'BBBB' }, { label: 'worlds/town.json', mediaType: 'image/jpeg', data: 'CCCC' }], played: 2 }, 'companion')
    expect(studio.runFrames('notes', second as string)?.frames.map((f) => f.label)).toEqual(['start', 'end', 'worlds/town.json'])
    expect(studio.still('notes')).toBe('data:image/jpeg;base64,BBBB')
    // A check that drew only worlds isn't the app's picture.
    now = 3000
    studio.checked('notes', { ...OUTCOME, playtest: null, images: [{ label: 'worlds/town.json', mediaType: 'image/jpeg', data: 'DDDD' }], played: 0 }, 'companion')
    expect(studio.still('notes')).toBe('data:image/jpeg;base64,BBBB')
    // No pictures, no run.
    expect(studio.checked('notes', { ...OUTCOME, images: [], played: 0 }, 'you')).toBeNull()

    // The newest runs are kept; an older one is gone, and a made-up id finds nothing.
    for (let i = 0; i < STUDIO_LIMITS.runs; i++) {
      now = 4000 + i
      studio.checked('notes', OUTCOME, 'companion')
    }
    expect(studio.runFrames('notes', first as string)).toBeNull()
    expect(studio.runFrames('notes', '../../x')).toBeNull()
    expect(studio.still('notes')).toBe('data:image/jpeg;base64,AAAA')
  })

  it('takes a draft’s pictures away with its history', () => {
    vi.useFakeTimers()
    const { studio, store } = setup()
    store.createDraft({ id: 'notes', name: 'Notes', description: 'Notes' })
    const run = studio.checked('notes', OUTCOME, 'you') as string
    expect(studio.runFrames('notes', run)).not.toBeNull()
    store.removeDraft('notes')
    vi.advanceTimersByTime(STUDIO_LIMITS.reloadMs + 10)
    expect(studio.runFrames('notes', run)).toBeNull()
    expect(studio.still('notes')).toBeNull()
  })

  it('reruns a running draft a moment after a change, and forgets a deleted one', () => {
    vi.useFakeTimers()
    const { studio, store, runtime, broadcasts } = setup()
    store.createDraft({ id: 'notes', name: 'Notes', description: 'Notes' })
    studio.open('notes', null)
    runtime.setDraftRun.mockClear()
    store.writeDraftFile('notes', 'a.js', '1')
    store.writeDraftFile('notes', 'a.js', '2')
    expect(runtime.setDraftRun).not.toHaveBeenCalled()
    vi.advanceTimersByTime(STUDIO_LIMITS.reloadMs + 10)
    expect(runtime.setDraftRun).toHaveBeenCalledTimes(1)
    expect(runtime.reloadDraftPages).toHaveBeenCalledWith('notes')
    expect(broadcasts.at(-1)).toBe('notes')
    studio.writeFile('notes', 'b.js', 'b')
    store.removeDraft('notes')
    vi.advanceTimersByTime(STUDIO_LIMITS.reloadMs + 10)
    expect(runtime.endDraftRun).toHaveBeenCalledWith('notes')
    expect(studio.history.list('notes')).toEqual([])
  })

  it('keeps running the last good version when a change breaks the draft', () => {
    vi.useFakeTimers()
    const { studio, store, runtime } = setup()
    store.createDraft({ id: 'notes', name: 'Notes', description: 'Notes' })
    studio.open('notes', null)
    runtime.setDraftRun.mockClear()
    store.writeDraftFile('notes', PACK_MANIFEST_FILE, '{ "broken": ')
    vi.advanceTimersByTime(STUDIO_LIMITS.reloadMs + 10)
    expect(runtime.setDraftRun).toHaveBeenCalledWith('notes', null, null)
    expect(studio.view('notes').problems.length).toBeGreaterThan(0)
  })

  it('takes a content edit into the draft’s defaults as a change by You, without reloading its pages', () => {
    vi.useFakeTimers()
    const contentChanged = vi.fn()
    const { studio, store, runtime } = setup({ contentChanged })
    store.createDraft({ id: 'menu', name: 'Menu', description: 'A menu board' })
    const manifest = { ...manifestOf(store, 'menu'), manifestVersion: 2, contributes: { apps: [{ id: 'main', name: 'Menu', root: 'app', entry: 'index.html', build: 'kit', kind: 'tool', content: [{ id: 'title', name: 'Title', type: 'text', default: 'Menu' }, { id: 'hero', name: 'Hero', type: 'image', default: '' }] }] } }
    store.writeDraftFile('menu', PACK_MANIFEST_FILE, JSON.stringify(manifest))
    store.writeDraftFile('menu', 'app/index.html', '<!doctype html><h1 data-atelier-content="title"></h1>')
    studio.open('menu', null)
    vi.advanceTimersByTime(STUDIO_LIMITS.reloadMs + 10)
    runtime.reloadDraftPages.mockClear()
    const before = studio.changes('menu').length
    expect(studio.view('menu').problems).toEqual([])

    studio.setContent('menu', 'main', 'title', 'Lunch')
    vi.advanceTimersByTime(STUDIO_LIMITS.reloadMs + 10)
    expect(contentChanged).toHaveBeenCalledWith('menu')
    expect(runtime.reloadDraftPages).not.toHaveBeenCalled()
    const app = (manifestOf(store, 'menu').contributes as { apps: Array<{ content: Array<{ id: string; default: unknown }> }> }).apps[0]
    expect(app?.content.find((x) => x.id === 'title')?.default).toBe('Lunch')
    expect(studio.changes('menu')).toHaveLength(before + 1)
    expect(studio.changes('menu')[0]).toMatchObject({ author: { kind: 'you' } })

    // A picture goes into the app's content folder, named by its bytes.
    studio.setContent('menu', 'main', 'hero', '', { name: 'Hero Shot.PNG', data: Buffer.from('png bytes') })
    const hero = (manifestOf(store, 'menu').contributes as { apps: Array<{ content: Array<{ id: string; default: unknown }> }> }).apps[0]?.content.find((x) => x.id === 'hero')?.default as string
    expect(hero).toMatch(/^content\/[0-9a-f]{12}\.png$/)
    expect(store.readDraftBytes('menu', `app/${hero}`)?.toString()).toBe('png bytes')

    expect(() => studio.setContent('menu', 'main', 'title', 'x'.repeat(600))).toThrow(/Title/)
    expect(() => studio.setContent('menu', 'main', 'gone', 'x')).toThrow()
  })
})

describe('bringing a folder in', () => {
  it('wraps a web page into an app, moving its inline scripts to files', () => {
    const { studio, store } = setup()
    const dir = join(tmp(), 'Tip Calculator')
    mkdirSync(join(dir, 'css'), { recursive: true })
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Tips</title><link rel="stylesheet" href="css/site.css"><script>document.title = "hi"</script><script src="x.js"></script>')
    writeFileSync(join(dir, 'x.js'), 'void 0\n')
    writeFileSync(join(dir, 'css', 'site.css'), 'body{}')
    const id = studio.importFolder(dir)
    expect(id).toBe('tip-calculator')
    const manifest = manifestOf(store, id)
    expect(manifest).toMatchObject({ id, name: 'Tip Calculator', contributes: { apps: [{ id: 'main', root: 'app', entry: 'index.html', build: 'bundled' }] } })
    const html = store.readDraftBytes(id, 'app/index.html')?.toString('utf8') ?? ''
    expect(html).toContain('<script src="index.inline-1.js"></script>')
    expect(html).toContain('<script src="x.js"></script>')
    expect(store.readDraftBytes(id, 'app/index.inline-1.js')?.toString('utf8')).toBe('document.title = "hi"\n')
    expect(store.readDraftBytes(id, 'app/css/site.css')).not.toBeNull()
    expect(store.draft(id).problems).toEqual([])
  })

  it('brings in a web page’s folder with an app’s limits, not a small pack’s', () => {
    const { studio, store } = setup()
    const dir = join(tmp(), 'big-site')
    mkdirSync(join(dir, 'img'), { recursive: true })
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Big</title>')
    // More files than a pack without apps may hold, and one larger than its 2 MB a file.
    for (let i = 0; i < 230; i++) writeFileSync(join(dir, 'img', `tile-${i}.png`), Buffer.from([0x89, 0x50, 0x4e, 0x47, i % 256]))
    writeFileSync(join(dir, 'img', 'hero.jpg'), Buffer.alloc(3 * 1024 * 1024, 1))
    const id = studio.importFolder(dir)
    expect(store.readDraftBytes(id, 'app/img/hero.jpg')?.length).toBe(3 * 1024 * 1024)
    expect(studio.files(id)).toHaveLength(1 + 1 + 230 + 1)
  })

  it('opens, renames and deletes files with asset names inside an app’s folder, never outside one', () => {
    const { studio, store } = setup()
    const dir = join(tmp(), 'gallery')
    mkdirSync(dir)
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Gallery</title>')
    writeFileSync(join(dir, 'read me & notes.txt'), 'hello')
    const id = studio.importFolder(dir)
    expect(studio.files(id).map((f) => f.path)).toContain('app/read me & notes.txt')
    expect(studio.readFile(id, 'app/read me & notes.txt')).toMatchObject({ text: 'hello' })
    studio.writeFile(id, 'app/read me & notes.txt', 'hello again')
    studio.moveFile(id, 'app/read me & notes.txt', 'app/notes (old).txt')
    expect(store.readDraftBytes(id, 'app/notes (old).txt')?.toString()).toBe('hello again')
    studio.deleteFile(id, 'app/notes (old).txt')
    expect(store.readDraftBytes(id, 'app/notes (old).txt')).toBeNull()
    // Outside an app's folder, a pack's plain names only.
    expect(() => studio.writeFile(id, 'read me.txt', 'x')).toThrow()
    expect(store.draftPathOk(id, 'tools/my tool.js')).toBe(false)
  })

  it('keeps a pack folder’s manifest, under a new id when its own is taken', () => {
    const { studio, store } = setup()
    store.createDraft({ id: 'clock', name: 'Clock', description: 'Taken' })
    const dir = join(tmp(), 'clock-src')
    mkdirSync(dir)
    const own = JSON.parse(store.readDraftBytes('clock', PACK_MANIFEST_FILE)?.toString('utf8') ?? '{}') as Record<string, unknown>
    writeFileSync(join(dir, PACK_MANIFEST_FILE), JSON.stringify({ ...own, name: 'Clock two' }))
    const id = studio.importFolder(dir)
    expect(id).not.toBe('clock')
    expect(manifestOf(store, id)).toMatchObject({ id, name: 'Clock two' })
  })

  it('refuses a folder with nothing to bring in, or a manifest that can’t be read', () => {
    const { studio } = setup()
    const empty = tmp()
    writeFileSync(join(empty, 'notes.txt'), 'hi')
    expect(() => studio.importFolder(empty)).toThrow(/nothing/)
    const bad = tmp()
    writeFileSync(join(bad, PACK_MANIFEST_FILE), '{ nope')
    expect(() => studio.importFolder(bad)).toThrow()
  })
})
