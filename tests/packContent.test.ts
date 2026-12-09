/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false },
  dialog: { showOpenDialog: vi.fn() },
  nativeImage: {},
  webContents: { getAllWebContents: () => [] },
}))

import { NO_PACK_PERMISSIONS, PACK_MANIFEST_FILE, PACK_SCHEME, type PackApp, type PackManifest } from '@shared/packs'
import { PACK_CONTENT_LIMITS, contentValueProblem, fitContentValue, isOwnContentPath, type PackContentField } from '@shared/packContent'
import { PackContentStore, contentValues, pageContent, withContent } from '../src/main/packs/content'
import { PackEditor, type PackEditorDeps } from '../src/main/packs/editMode'
import { validatePack, type PackFiles } from '../src/main/packs/manifest'

// Edit mode and notes (docs/studio.md › Edit mode and notes): what a content
// field may hold, the person's values and pictures, what a page gets, Share's
// Include my content, the manifest's checks, and the editor's rules.

const dirs: string[] = []
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'atelier-content-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  vi.useRealTimers()
})

const f = (over: Partial<PackContentField> & Pick<PackContentField, 'id' | 'type' | 'default'>): PackContentField => ({ name: over.id, ...over })

const FIELDS: PackContentField[] = [
  f({ id: 'title', type: 'text', default: 'Today’s menu' }),
  f({ id: 'intro', type: 'longText', default: 'Fresh every day.' }),
  f({ id: 'columns', type: 'number', default: 2, min: 1, max: 4 }),
  f({ id: 'prices', type: 'switch', default: true }),
  f({ id: 'layout', type: 'choice', default: 'grid', options: ['grid', 'list'] }),
  f({ id: 'accent', type: 'color', default: '#cc5500' }),
  f({ id: 'hero', type: 'image', default: 'img/hero.png' }),
  f({ id: 'more', type: 'link', default: 'https://example.com' }),
  f({ id: 'dishes', type: 'list', default: ['Soup', 'Bread'] }),
]
const field = (id: string): PackContentField => FIELDS.find((x) => x.id === id) as PackContentField

describe('what a field may hold', () => {
  it('checks each type', () => {
    expect(contentValueProblem(field('title'), 'Lunch')).toBeNull()
    expect(contentValueProblem(field('title'), 'x'.repeat(PACK_CONTENT_LIMITS.textChars + 1))).toMatch(/at most/)
    expect(contentValueProblem(field('title'), 3)).toBe('is text')
    expect(contentValueProblem(field('columns'), 5)).toBe('is at most 4')
    expect(contentValueProblem(field('columns'), 0)).toBe('is at least 1')
    expect(contentValueProblem(field('columns'), Number.NaN)).toBe('is a number')
    expect(contentValueProblem(field('prices'), 'yes')).toBe('is true or false')
    expect(contentValueProblem(field('layout'), 'cards')).toMatch(/one of grid, list/)
    expect(contentValueProblem(field('accent'), '#abc')).toMatch(/colour/)
    expect(contentValueProblem(field('hero'), '')).toBeNull()
    expect(contentValueProblem(field('hero'), '../secret.png')).toMatch(/path in the app/)
    expect(contentValueProblem(field('hero'), 'img/hero.exe')).toMatch(/picture/)
    expect(contentValueProblem(field('more'), 'javascript:alert(1)')).toMatch(/https/)
    expect(contentValueProblem(field('more'), 'help.html#rules')).toBeNull()
    expect(contentValueProblem(field('more'), 'mailto:a@b.c')).toBeNull()
    expect(contentValueProblem(field('dishes'), ['a', 2])).toBe('is a list of text')
    expect(contentValueProblem(field('dishes'), Array.from({ length: PACK_CONTENT_LIMITS.listItems + 1 }, () => 'x'))).toMatch(/at most/)
  })

  it('fits what it can: short colours, numbers as text', () => {
    expect(fitContentValue(field('accent'), '#ABC')).toBe('#aabbcc')
    expect(fitContentValue(field('columns'), '3')).toBe(3)
    expect(fitContentValue(field('columns'), '9')).toBeNull()
    expect(fitContentValue(field('prices'), 'true')).toBeNull()
    expect(isOwnContentPath('__atelier/content/main/abc.png')).toBe(true)
    expect(isOwnContentPath('img/hero.png')).toBe(false)
  })
})

describe('the person’s content', () => {
  it('keeps values and pictures per pack and app, and forgets them with the pack', () => {
    const root = tmp()
    const store = new PackContentStore(join(root, 'content.json'))
    const changed: string[] = []
    store.on('changed', (id) => changed.push(id))
    store.set('menu', 'main', 'title', 'Lunch')
    store.set('menu', 'main', 'columns', 3)
    expect(store.values('menu', 'main')).toEqual({ title: 'Lunch', columns: 3 })
    expect(store.has('menu')).toBe(true)
    const pic = store.saveImage('menu', 'main', 'Hero.JPEG', Buffer.from('jpeg bytes'))
    expect(pic).toMatch(/^__atelier\/content\/main\/[0-9a-f]{24}\.jpg$/)
    // The same picture is kept once.
    expect(store.saveImage('menu', 'main', 'again.jpg', Buffer.from('jpeg bytes'))).toBe(pic)
    const disk = store.imagePath('menu', pic.split('/').slice(2).join('/'))
    expect(disk && readFileSync(disk, 'utf8')).toBe('jpeg bytes')
    expect(store.imagePath('menu', '../content.json')).toBeNull()
    expect(() => store.saveImage('menu', 'main', 'evil.exe', Buffer.from('x'))).toThrow(/picture/)

    // Read again from disk.
    const again = new PackContentStore(join(root, 'content.json'))
    expect(again.values('menu', 'main')).toEqual({ title: 'Lunch', columns: 3 })

    store.reset('menu', 'main', 'title')
    expect(store.values('menu', 'main')).toEqual({ columns: 3 })
    store.reset('menu', 'main', null)
    expect(store.has('menu')).toBe(false)
    store.set('menu', 'main', 'title', 'Dinner')
    store.forget('menu')
    expect(store.values('menu', 'main')).toEqual({})
    expect(existsSync(disk as string)).toBe(false)
    expect(changed.every((id) => id === 'menu')).toBe(true)
    expect(changed.length).toBeGreaterThanOrEqual(5)
  })

  it('shows the author’s value where the person’s no longer fits', () => {
    expect(contentValues(FIELDS, { title: 'Lunch', columns: 9, accent: '#ABC', gone: 'x' })).toMatchObject({ title: 'Lunch', columns: 2, accent: '#aabbcc', dishes: ['Soup', 'Bread'] })
  })

  it('gives a page its pictures as addresses inside the pack', () => {
    const app = { root: 'app', content: FIELDS }
    const values = contentValues(FIELDS, { hero: '__atelier/content/main/abc.png' })
    expect(pageContent('menu', app, values).hero).toBe(`${PACK_SCHEME}://menu/__atelier/content/main/abc.png`)
    expect(pageContent('menu', app, contentValues(FIELDS, {})).hero).toBe(`${PACK_SCHEME}://menu/app/img/hero.png`)
    expect(pageContent('menu', app, contentValues(FIELDS, { hero: '' })).hero).toBe('')
  })
})

const APP: PackApp = { id: 'main', name: 'Menu board', root: 'app', entry: 'index.html', build: 'kit', kind: 'tool', content: FIELDS }
const manifest = (over: Partial<PackApp> = {}): PackManifest => ({
  format: 'atelier-pack',
  manifestVersion: 2,
  id: 'menu',
  name: 'Menu',
  version: '1.0.0',
  description: 'A menu board.',
  contributes: { apps: [{ ...APP, ...over }] },
  permissions: { ...NO_PACK_PERMISSIONS },
})
const files = (m: PackManifest): PackFiles =>
  new Map([
    [PACK_MANIFEST_FILE, Buffer.from(JSON.stringify(m))],
    ['app/index.html', Buffer.from('<!doctype html><h1 data-atelier-content="title"></h1><script type="module" src="./main.js"></script>')],
    ['app/main.js', Buffer.from('export {}\n')],
    ['app/img/hero.png', Buffer.from('png')],
  ])

describe('Share › Include my content', () => {
  it('makes the person’s values the copy’s defaults, their pictures its files', () => {
    const out = withContent(files(manifest()), () => ({ title: 'Lunch', columns: 9, hero: '__atelier/content/main/abc.png' }), (rel) => (rel === 'main/abc.png' ? Buffer.from('mine') : null))
    expect(out).not.toBeNull()
    const m = JSON.parse(out?.get(PACK_MANIFEST_FILE)?.toString('utf8') ?? '{}') as PackManifest
    const fields = m.contributes.apps?.[0]?.content ?? []
    expect(fields.find((x) => x.id === 'title')?.default).toBe('Lunch')
    // A value that doesn't fit stays the author's.
    expect(fields.find((x) => x.id === 'columns')?.default).toBe(2)
    expect(fields.find((x) => x.id === 'hero')?.default).toBe('content/abc.png')
    expect(out?.get('app/content/abc.png')?.toString()).toBe('mine')
    expect(validatePack(out as PackFiles).ok).toBe(true)
  })

  it('changes nothing when the person changed nothing', () => {
    expect(withContent(files(manifest()), () => ({}), () => null)).toBeNull()
  })
})

describe('the manifest’s content', () => {
  const problems = (m: PackManifest): string => {
    const check = validatePack(files(m))
    return check.ok ? '' : check.problems.join('\n')
  }

  it('takes fields that fit', () => {
    expect(problems(manifest())).toBe('')
  })

  it('refuses fields that don’t', () => {
    expect(problems(manifest({ content: [f({ id: 'a', type: 'text', default: 'x' }), f({ id: 'a', type: 'text', default: 'y' })] }))).toMatch(/used twice/)
    expect(problems(manifest({ content: [f({ id: 'c', type: 'choice', default: 'x' })] }))).toMatch(/options/)
    expect(problems(manifest({ content: [f({ id: 't', type: 'text', default: 'x', min: 1 })] }))).toMatch(/number/)
    expect(problems(manifest({ content: [f({ id: 'n', type: 'number', default: 1, min: 5, max: 2 })] }))).toMatch(/min/)
    expect(problems(manifest({ content: [f({ id: 'k', type: 'color', default: 'red' })] }))).toMatch(/colour/)
    expect(problems(manifest({ content: [f({ id: 'i', type: 'image', default: 'img/missing.png' })] }))).toMatch(/missing\.png/)
    expect(problems(manifest({ content: [f({ id: 'i', type: 'image', default: '__atelier/content/main/x.png' })] }))).not.toBe('')
    expect(problems(manifest({ content: [f({ id: 'Bad Id', type: 'text', default: 'x' })] }))).not.toBe('')
  })
})

// ---- the editor ----

interface FakeTab {
  id: string
  view: { webContents: ReturnType<typeof fakeContents> }
}

function fakeContents(url: string, id = 7) {
  const sent: Array<[string, unknown]> = []
  const once = new Map<string, () => void>()
  return {
    id,
    sent,
    session: { name: 'pack-session' },
    isDestroyed: () => false,
    getURL: () => url,
    isLoadingMainFrame: () => false,
    send: (channel: string, value: unknown) => void sent.push([channel, value]),
    once: (event: string, fn: () => void) => void once.set(event, fn),
    destroy: () => once.get('destroyed')?.(),
    capturePage: vi.fn(async () => ({ isEmpty: () => false, getSize: () => ({ width: 800, height: 600 }), resize: () => null, toJPEG: () => Buffer.from('jpg') })),
    executeJavaScript: vi.fn(async (code: string) => (code.includes('scroll') ? [0, 0] : [800, 600])),
  }
}

function editorSetup(mode: 'installed' | 'draft', canAsk: () => boolean = () => true) {
  const root = tmp()
  const content = new PackContentStore(join(root, 'content.json'))
  const m = manifest()
  const wc = fakeContents(`${PACK_SCHEME}://menu/app/index.html`)
  const tab: FakeTab = { id: 'tab-1', view: { webContents: wc } }
  const surfaces: Array<{ instanceId: string; surface: string }> = []
  const overlay = {
    open: vi.fn((surface: string) => {
      surfaces.push({ instanceId: `bar-${surfaces.length + 1}`, surface })
      return new Promise(() => undefined)
    }),
    update: vi.fn(),
    close: vi.fn(),
    openSurfaces: () => [...surfaces],
  }
  const win = { tabs: { find: (id: string) => (id === tab.id ? tab : undefined), paneBounds: () => null, activeId: () => tab.id }, overlay, window: { isDestroyed: () => false }, send: vi.fn() }
  const sent: Array<{ chatId: string; text: string; pictures: unknown[] }> = []
  const started: Array<{ text: string; options: Record<string, unknown> }> = []
  const studio = { setContent: vi.fn(), ensureChat: vi.fn(() => 'chat-1'), open: vi.fn(() => ({ tabId: tab.id, chatId: 'chat-1' })), changes: vi.fn(() => [] as Array<{ author: { kind: string }; open: boolean; at: number }>) }
  const deps: PackEditorDeps = {
    store: {
      content,
      get: (id: string) => (id === 'menu' && mode === 'installed' ? { manifest: m } : undefined),
      hasDraft: (id: string) => id === 'menu' && mode === 'draft',
      draft: () => ({ manifest: m }),
      file: () => Buffer.from('png'),
      readDraftBytes: () => Buffer.from('png'),
    } as never,
    runtime: {
      sandbox: { packOf: () => ({ packId: 'menu', mode }), appOf: () => ({ packId: 'menu', appId: 'main', kind: 'tool' }) },
      openApp: vi.fn(() => tab),
      draftTabs: () => [tab],
    } as never,
    studio: studio as never,
    app: {
      broadcast: vi.fn(),
      tabsRegistry: { get: (id: string) => (id === tab.id ? tab : undefined) },
      windows: { all: () => [win], focused: () => win },
      agent: { send: (chatId: string, text: string, pictures: unknown[]) => void sent.push({ chatId, text, pictures }), startChat: (text: string, options: Record<string, unknown>) => void started.push({ text, options }) },
    } as never,
    companionName: () => 'Mira',
    canAsk,
    now: () => 1_000,
  }
  const editor = new PackEditor(deps)
  return { editor, content, wc, tab, overlay, studio, sent, started, ctx: { packId: 'menu', mode, manifest: m } as const }
}

describe('the editor', () => {
  it('gives an installed app’s page its fields and the person’s values', () => {
    const { editor, content, wc, ctx } = editorSetup('installed')
    content.set('menu', 'main', 'title', 'Lunch')
    const info = editor.pageInfo(wc as never, ctx)
    expect(info.content?.appId).toBe('main')
    expect(info.content?.values).toMatchObject({ title: 'Lunch', hero: `${PACK_SCHEME}://menu/app/img/hero.png` })
    expect(info.edit).toBeNull()
  })

  it('sets, checks and resets an installed app’s content; a draft’s goes to the Studio', () => {
    const { editor, content } = editorSetup('installed')
    const view = editor.set('menu', false, 'main', 'title', 'Lunch')
    expect(view.apps[0]?.fields.find((x) => x.field.id === 'title')).toMatchObject({ value: 'Lunch', changed: true })
    expect(view).toMatchObject({ companion: 'Mira', canAsk: true })
    expect(() => editor.set('menu', false, 'main', 'columns', 9)).toThrow(/at most 4/)
    expect(() => editor.set('menu', false, 'main', 'nope', 'x')).toThrow()
    // A picture of the app's own, or one of the person's: never anything else.
    expect(() => editor.set('menu', false, 'main', 'hero', 'img/other.png')).toThrow()
    // The author's value again is no change of the person's.
    editor.set('menu', false, 'main', 'title', 'Today’s menu')
    expect(content.values('menu', 'main')).toEqual({})
    editor.set('menu', false, 'main', 'columns', 3)
    expect(editor.reset('menu', false, 'main', null).apps[0]?.fields.every((x) => !x.changed)).toBe(true)

    const draft = editorSetup('draft')
    draft.editor.set('menu', true, 'main', 'title', 'Lunch')
    expect(draft.studio.setContent).toHaveBeenCalledWith('menu', 'main', 'title', 'Lunch')
    expect(() => draft.editor.reset('menu', true, 'main', null)).toThrow()
  })

  it('takes the overlay’s edits only while edit mode is on, and ends it when the tab goes', async () => {
    const { editor, wc, ctx, overlay } = editorSetup('installed')
    expect(await editor.onEdit(wc as never, ctx, { kind: 'set', fieldId: 'title', value: 'Lunch' })).toEqual({ ok: false })
    expect(editor.setMode('tab-1', 'edit')).toBe('edit')
    expect(overlay.open).toHaveBeenCalledWith('edit-bar', expect.anything(), expect.objectContaining({ app: 'Menu board', mode: 'edit', draft: false, companion: 'Mira' }), { tabId: 'tab-1' })
    expect(wc.sent.at(-1)?.[1]).toMatchObject({ mode: 'edit', canAsk: true })
    expect(await editor.onEdit(wc as never, ctx, { kind: 'set', fieldId: 'title', value: 'Lunch' })).toEqual({ ok: true })
    expect(await editor.onEdit(wc as never, ctx, { kind: 'set', fieldId: 'columns', value: 9 })).toMatchObject({ ok: false, error: expect.stringMatching(/at most 4/) })
    expect(await editor.onEdit(wc as never, ctx, { kind: 'eval', code: 'x' })).toEqual({ ok: false })
    // Notes are a draft's: an installed app stays in edit mode.
    expect(editor.setMode('tab-1', 'note')).toBe('edit')
    expect(await editor.onEdit(wc as never, ctx, { kind: 'note', note: { n: 0, text: 'Bigger', x: 1, y: 2, element: 'h1', path: 'h1' } })).toEqual({ ok: false })
    wc.destroy()
    expect(await editor.onEdit(wc as never, ctx, { kind: 'set', fieldId: 'title', value: 'x' })).toEqual({ ok: false })
    expect(overlay.close).toHaveBeenCalledWith('bar-1')
  })

  it('keeps a draft’s notes, sends them together with pictures, and marks them done when the change lands', async () => {
    const { editor, wc, ctx, studio, sent } = editorSetup('draft')
    editor.setMode('tab-1', 'note')
    expect(await editor.onEdit(wc as never, ctx, { kind: 'note', note: { n: 0, text: 'Make the title bigger', x: 10, y: 20, element: 'the heading “Today’s menu”', path: 'h1' } })).toEqual({ ok: true })
    expect(await editor.onEdit(wc as never, ctx, { kind: 'note', note: { n: 0, text: 'Prices in bold', x: 30, y: 40, element: 'a price', path: 'li > b' } })).toEqual({ ok: true })
    // Typing in a note again changes it; removing takes it away.
    await editor.onEdit(wc as never, ctx, { kind: 'note', note: { n: 2, text: 'Prices in bold, please', x: 30, y: 40, element: 'a price', path: 'li > b' } })
    expect(editor.notes('menu').map((n) => [n.n, n.text, n.state])).toEqual([
      [1, 'Make the title bigger', 'open'],
      [2, 'Prices in bold, please', 'open'],
    ])
    expect(await editor.sendNotes('menu')).toBe(2)
    expect(sent).toHaveLength(1)
    expect(sent[0]?.chatId).toBe('chat-1')
    expect(sent[0]?.text).toMatch(/1\. Make the title bigger/)
    expect(sent[0]?.text).toMatch(/2\. Prices in bold, please/)
    expect(sent[0]?.pictures.length).toBeGreaterThanOrEqual(2)
    expect(editor.notes('menu').every((n) => n.state === 'sent')).toBe(true)
    // Nothing more to send; sent notes can't be typed over.
    expect(await editor.sendNotes('menu')).toBe(0)
    // A reply that changed nothing leaves them sent; one that did marks them done.
    editor.replyEnded('menu')
    expect(editor.notes('menu')[0]?.state).toBe('sent')
    studio.changes.mockReturnValue([{ author: { kind: 'companion' }, open: false, at: 2_000 }])
    editor.replyEnded('menu')
    expect(editor.notes('menu').every((n) => n.state === 'done')).toBe(true)
    expect(editor.clearNotes('menu')).toEqual([])
  })

  it('sends notes and questions without the pictures the compositor won’t take', async () => {
    const { editor, wc, ctx, sent } = editorSetup('draft')
    wc.capturePage.mockRejectedValue(new Error('UnknownVizError'))
    editor.setMode('tab-1', 'note')
    await editor.onEdit(wc as never, ctx, { kind: 'note', note: { n: 0, text: 'Bigger title', x: 10, y: 20, element: 'the heading', path: 'h1' } })
    expect(await editor.sendNotes('menu')).toBe(1)
    expect(sent[0]).toMatchObject({ chatId: 'chat-1', text: expect.stringMatching(/Bigger title/), pictures: [] })
    editor.setMode('tab-1', 'edit')
    expect(await editor.onEdit(wc as never, ctx, { kind: 'ask', text: 'Make this a carousel', rect: { x: 10, y: 10, width: 200, height: 100 }, element: 'the picture', path: 'img.hero' })).toEqual({ ok: true })
    expect(sent[1]).toMatchObject({ chatId: 'chat-1', text: expect.stringMatching(/carousel/), pictures: [] })
  }, 15_000)

  it('offers no notes with AI off, and leaves notes when AI goes off', async () => {
    let ai = false
    const { editor, wc, ctx, overlay } = editorSetup('draft', () => ai)
    expect(editor.setMode('tab-1', 'note')).toBe('edit')
    expect(overlay.open).toHaveBeenCalledWith('edit-bar', expect.anything(), expect.objectContaining({ mode: 'edit', canAsk: false }), { tabId: 'tab-1' })
    expect(await editor.onEdit(wc as never, ctx, { kind: 'note', note: { n: 0, text: 'Bigger', x: 1, y: 2, element: 'h1', path: 'h1' } })).toEqual({ ok: false })
    ai = true
    expect(editor.setMode('tab-1', 'note')).toBe('note')
    ai = false
    editor.canAskChanged()
    expect(wc.sent.at(-1)?.[1]).toMatchObject({ mode: 'edit', canAsk: false })
    expect(editor.stateOf('tab-1')?.mode).toBe('edit')
  })

  it('asks about a spot: a draft’s chat, or a new Creator chat for an installed pack', async () => {
    const draft = editorSetup('draft')
    draft.editor.setMode('tab-1', 'edit')
    expect(await draft.editor.onEdit(draft.wc as never, draft.ctx, { kind: 'ask', text: 'Make this a carousel', rect: { x: 10, y: 10, width: 200, height: 100 }, element: 'the picture', path: 'img.hero' })).toEqual({ ok: true })
    expect(draft.sent[0]).toMatchObject({ chatId: 'chat-1', text: expect.stringMatching(/Make this a carousel/) })
    expect(draft.sent[0]?.pictures).toHaveLength(2)

    const installed = editorSetup('installed')
    installed.editor.setMode('tab-1', 'edit')
    await installed.editor.onEdit(installed.wc as never, installed.ctx, { kind: 'ask', text: 'Add a footer', rect: { x: 0, y: 0, width: 10, height: 10 }, element: 'the page', path: 'body' })
    expect(installed.started[0]?.options).toMatchObject({ creator: true, open: 'panel', context: expect.stringMatching(/"menu"/), attachments: expect.any(Array) })
  })
})
