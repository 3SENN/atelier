/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseHTML } from 'linkedom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// test_pack's playtest (docs/apps.md › Companions as builders): steps by
// words, selector, point, scroll and hover; the three views a run ends with;
// panel pictures; the 8 pictures a call shows; and the design check over
// what rendered. Electron's window is a fake that records what it was asked.

const fake = vi.hoisted(() => {
  type Shot = { w: number; h: number; scheme: string; url: string }
  const state = {
    inputs: [] as Array<Record<string, unknown>>,
    typed: [] as string[],
    actions: [] as Array<Record<string, unknown>>,
    scheme: new Map<object, string>(),
    answer: (_action: Record<string, unknown>): unknown => ({ ok: true, x: 10, y: 20 }),
    snapshot: (_url: string): unknown => null,
  }
  let nextId = 1
  class FakeContents {
    id = nextId++
    url = ''
    constructor(readonly win: FakeWindow) {}
    on(): this {
      return this
    }
    setAudioMuted(): void {}
    setFrameRate(): void {}
    isDestroyed(): boolean {
      return this.win.destroyed
    }
    sendInputEvent(e: Record<string, unknown>): void {
      state.inputs.push(e)
    }
    async insertText(text: string): Promise<void> {
      state.typed.push(text)
    }
    async capturePage(): Promise<unknown> {
      const shot: Shot = { w: this.win.size[0], h: this.win.size[1], scheme: state.scheme.get(this) ?? 'system', url: this.url }
      return { isEmpty: () => false, resize: ({ width }: { width: number }) => ({ toJPEG: () => Buffer.from(JSON.stringify({ ...shot, width })) }) }
    }
    async executeJavaScript(code: string): Promise<unknown> {
      if (code.includes('collectDesignSnapshot')) return state.snapshot(this.url)
      if (code.includes('function pageStep')) {
        const action = JSON.parse(code.slice(code.lastIndexOf(')({') + 2, -1)) as Record<string, unknown>
        state.actions.push(action)
        return state.answer(action)
      }
      return { average: 16.7, p95: 18, count: 60 }
    }
  }
  class FakeWindow {
    size: [number, number]
    destroyed = false
    webContents: FakeContents
    constructor(o: { width: number; height: number }) {
      this.size = [o.width, o.height]
      this.webContents = new FakeContents(this)
    }
    async loadURL(url: string): Promise<void> {
      this.webContents.url = url
    }
    setContentSize(w: number, h: number): void {
      this.size = [w, h]
    }
    isDestroyed(): boolean {
      return this.destroyed
    }
    destroy(): void {
      this.destroyed = true
    }
  }
  return { state, FakeWindow }
})

vi.mock('electron', async () => {
  const { tmpdir: tmp } = await import('node:os')
  return {
    BrowserWindow: fake.FakeWindow,
    app: { getPath: () => tmp(), isPackaged: false },
    safeStorage: { isEncryptionAvailable: () => false },
    session: { fromPartition: () => ({}) },
    ipcMain: { handle: () => undefined, on: () => undefined, removeHandler: () => undefined, off: () => undefined },
  }
})
vi.mock('../src/main/cdp', () => ({
  cdp: {
    acquire: () => () => undefined,
    send: async (wc: object, method: string, params: { features: Array<{ value: string }> }) => {
      if (method === 'Emulation.setEmulatedMedia') fake.state.scheme.set(wc, params.features[0]?.value ?? '')
    },
  },
}))
vi.mock('../src/main/packs/compile', () => ({
  compileProblems: (path: string, text: string) => (text.includes('<<<') ? [`${path}:1: Unexpected token`] : []),
}))

import type { DesignSnapshot } from '@shared/appDesign'
import { NO_PACK_PERMISSIONS, PACK_MANIFEST_FILE, type PackManifest } from '@shared/packs'
import { resetClientToolsForTests, runClientTool, type ClientToolContext } from '../src/main/agent/tools/registry'
import { PLAY_STEP, describeStep, pageTarget, registerPackBuilderTools, runDraftChecks } from '../src/main/packs/builder'
import { pageStep, pageStepScript, type PageAction } from '../src/main/packs/playPage'
import { PackStore } from '../src/main/packs/store'

describe('playtest steps', () => {
  it('take words, a selector or a point to click or hover, a scroll, typing and captures', () => {
    for (const step of [
      { click: 'Add habit' },
      { click: { selector: '#save' } },
      { click: { text: 'Save' } },
      { click: [480, 270] },
      { hover: 'Settings' },
      { hover: [10, 10] },
      { scroll: { y: 600 } },
      { scroll: { y: -200 } },
      { scroll: { to: '#footer' } },
      { type: 'Read 10 pages' },
      { key: 'Enter', holdMs: 100 },
      { wait: 300 },
      { capture: 'after adding' },
    ]) {
      expect(PLAY_STEP.safeParse(step).success, JSON.stringify(step)).toBe(true)
    }
    for (const bad of [{ click: '' }, { click: { css: 'a' } }, { click: [1] }, { scroll: { x: 10 } }, { scroll: {} }, { hover: 'a', click: 'b' }, { tap: 'x' }]) {
      expect(PLAY_STEP.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
    }
  })

  it('describe themselves in a few words, and point the page at words or a selector', () => {
    expect(describeStep({ click: 'Add habit' })).toBe('click "Add habit"')
    expect(describeStep({ click: { selector: '#save' } })).toBe('click #save')
    expect(describeStep({ hover: [3, 4] })).toBe('hover [3, 4]')
    expect(describeStep({ scroll: { to: '#footer' } })).toBe('scroll to #footer')
    expect(describeStep({ scroll: { y: -120 } })).toBe('scroll -120')
    expect(pageTarget('Save')).toEqual({ text: 'Save' })
    expect(pageTarget({ selector: '#a' })).toEqual({ selector: '#a' })
  })
})

/** pageStep in a small DOM: layout from data-rect ("x,y,w,h"), visibility from data-hidden. */
function inPage(html: string, o: { hit?: string | ((x: number, y: number) => string | null); focus?: string } = {}): (action: PageAction) => ReturnType<typeof pageStep> {
  const { window, document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`)
  const proto = (window as unknown as { Element: { prototype: Record<string, unknown> } }).Element.prototype
  proto.getBoundingClientRect = function (this: Element) {
    const [x, y, w, h] = (this.getAttribute('data-rect') ?? '10,10,100,20').split(',').map(Number) as [number, number, number, number]
    return { x, y, left: x, top: y, width: w, height: h, right: x + w, bottom: y + h }
  }
  proto.scrollIntoView = function () {}
  if (o.focus) Object.defineProperty(document, 'activeElement', { value: document.querySelector(o.focus), configurable: true })
  // What lies at a point: nothing (so the target is hit), or the element o.hit names.
  ;(document as unknown as Record<string, unknown>).elementFromPoint = (x: number, y: number) => {
    const at = typeof o.hit === 'function' ? o.hit(x, y) : o.hit
    return at ? document.querySelector(at) : null
  }
  const globals: Record<string, unknown> = {
    document,
    getComputedStyle: (el: Element) => ({ visibility: el.hasAttribute('data-hidden') ? 'hidden' : 'visible', display: 'block', opacity: '1', overflowY: 'visible' }),
    innerWidth: 1280,
    innerHeight: 720,
    HTMLInputElement: (window as unknown as Record<string, unknown>).HTMLInputElement,
    HTMLTextAreaElement: (window as unknown as Record<string, unknown>).HTMLTextAreaElement,
  }
  return (action) => {
    const before = Object.fromEntries(Object.keys(globals).map((k) => [k, (globalThis as Record<string, unknown>)[k]]))
    Object.assign(globalThis, globals)
    try {
      return pageStep(action)
    } finally {
      Object.assign(globalThis, before)
    }
  }
}

describe('a step in the page', () => {
  const PAGE = `<h1>Habits</h1>
<button id="add">Add</button><button id="add-habit">Add habit</button>
<input id="q" placeholder="Search habits">
<div class="card" data-rect="10,90,300,60"><h3 data-rect="10,100,200,20">Morning run</h3></div>
<button data-hidden>Hidden thing</button>`

  it('finds a control by its exact words first, then by part of them, then any text', () => {
    const step = inPage(PAGE)
    expect(step({ do: 'find', target: { text: 'add' }, why: 'click' })).toMatchObject({ ok: true, name: 'button "Add"', x: 60, y: 20 })
    expect(step({ do: 'find', target: { text: 'habit' }, why: 'click' })).toMatchObject({ ok: true, name: 'button "Add habit"' })
    expect(step({ do: 'find', target: { text: 'Search habits' }, why: 'click' })).toMatchObject({ ok: true, name: 'text field "Search habits"' })
    expect(step({ do: 'find', target: { text: 'Morning run' }, why: 'click' })).toMatchObject({ ok: true, name: 'h3 "Morning run"', y: 110 })
  })

  it('says when several match, and finds by selector, falling back to words for scroll to', () => {
    const step = inPage('<button class="x">Delete</button><button class="x">Delete</button><p id="end">The end</p>')
    expect(step({ do: 'find', target: { text: 'Delete' }, why: 'click' })).toMatchObject({ ok: true, note: expect.stringMatching(/^2 matches; used the first/) })
    expect(step({ do: 'find', target: { selector: '#end' }, why: 'scroll' })).toEqual({ ok: true, name: 'p "The end"' })
    expect(step({ do: 'find', target: { selector: 'The end', orText: true }, why: 'scroll' })).toEqual({ ok: true, name: 'p "The end"' })
  })

  it('says what the page shows when it can’t find the target', () => {
    const step = inPage(PAGE)
    const missing = step({ do: 'find', target: { text: 'Remove habit' }, why: 'click' })
    expect(missing).toEqual({ ok: false, error: expect.stringContaining('nothing on the page says "Remove habit"; buttons and links here: "Add", "Add habit"; fields: "Search habits"; headings: "Habits", "Morning run"') })
    expect(JSON.stringify(missing)).not.toContain('Hidden thing')
    expect(step({ do: 'find', target: { selector: '#nope' }, why: 'click' })).toEqual({ ok: false, error: expect.stringMatching(/^nothing matches "#nope"; buttons and links here/) })
    expect(step({ do: 'find', target: { selector: 'button[' }, why: 'click' })).toEqual({ ok: false, error: '"button[" is not a valid CSS selector' })
    expect(inPage('')({ do: 'find', target: { text: 'x' }, why: 'click' })).toEqual({ ok: false, error: 'nothing on the page says "x"; the page shows nothing yet' })
  })

  it('won’t click what something else lies over', () => {
    const step = inPage('<button id="b">Save</button><div id="veil">veil</div>', { hit: '#veil' })
    expect(step({ do: 'find', target: { text: 'Save' }, why: 'click' })).toEqual({ ok: false, error: expect.stringMatching(/^button "Save" is covered by div "veil"/) })
  })

  it('clicks the open dialog’s control, not the one it hides', () => {
    const page = '<main aria-hidden="true"><button id="a" data-rect="10,10,100,20">Save</button></main><div role="dialog" aria-modal="true"><button id="b" data-rect="10,300,100,20">Save</button></div>'
    expect(inPage(page)({ do: 'find', target: { text: 'Save' }, why: 'click' })).toMatchObject({ ok: true, y: 310 })
    // Not hidden from assistive tech, but a modal is open: its own control first.
    expect(inPage(page.replace(' aria-hidden="true"', ''))({ do: 'find', target: { selector: 'button' }, why: 'click' })).toMatchObject({ ok: true, y: 310 })
    expect(inPage('<p data-rect="10,10,100,20" inert>Morning run</p><div role="dialog" aria-modal="true" data-rect="0,200,400,300"><p data-rect="10,300,100,20">Morning run</p></div>')({ do: 'find', target: { text: 'Morning run' }, why: 'click' })).toMatchObject({ ok: true, y: 310 })
  })

  it('tries the next match when something lies over the first', () => {
    const step = inPage('<button data-rect="10,10,100,20">Delete</button><button data-rect="10,100,100,20">Delete</button><div id="veil">veil</div>', { hit: (_x, y) => (y < 50 ? '#veil' : null) })
    expect(step({ do: 'find', target: { text: 'Delete' }, why: 'click' })).toMatchObject({ ok: true, y: 110, note: expect.stringMatching(/^2 matches; used number 2/) })
  })

  it('types only into a field that has focus, and says when nothing scrolls', () => {
    expect(inPage('<input id="n" aria-label="Name">', { focus: '#n' })({ do: 'focused' })).toEqual({ ok: true, editable: true, name: 'text field "Name"' })
    expect(inPage('<button id="b">Go</button>', { focus: '#b' })({ do: 'focused' })).toEqual({ ok: false, error: expect.stringMatching(/^nothing to type into: focus is on button "Go"\. Click the field first/) })
    expect(inPage('<p>short</p>')({ do: 'scroll', y: 400 })).toEqual({ ok: true, note: 'Nothing on the page scrolls: it all fits.' })
  })

  it('runs as a script that parses', () => {
    expect(() => new Function(pageStepScript({ do: 'scroll', y: 10 }))).not.toThrow()
  })
})

// ---- the checks, end to end against the fake window ----

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  vi.useRealTimers()
})
beforeEach(() => {
  resetClientToolsForTests()
  fake.state.inputs.length = 0
  fake.state.typed.length = 0
  fake.state.actions.length = 0
  fake.state.answer = (action) => (action.do === 'focused' ? { ok: true, editable: true } : action.do === 'scroll' ? { ok: true, note: 'Scrolled the page to 300 of 900 px.' } : { ok: true, x: 100, y: 50 })
  fake.state.snapshot = () => null
})

const MANIFEST: PackManifest = {
  format: 'atelier-pack',
  manifestVersion: 2,
  id: 'habits',
  name: 'Habits',
  version: '1.0.0',
  description: 'Habits.',
  contributes: { apps: [{ id: 'main', name: 'Habits', root: 'app', entry: 'index.html', build: 'kit', kit: 1, kind: 'tool' }], panels: [{ id: 'side', title: 'Side', html: 'panel.html' }] },
  permissions: { ...NO_PACK_PERMISSIONS },
}

function setup(files: Record<string, string> = {}): { store: PackStore; runtime: Record<string, unknown> } {
  const dir = mkdtempSync(join(tmpdir(), 'atelier-playtest-'))
  dirs.push(dir)
  const store = new PackStore(dir)
  store.writeDraft(
    'habits',
    new Map(
      Object.entries({ [PACK_MANIFEST_FILE]: JSON.stringify(MANIFEST), 'app/index.html': '<!doctype html><title>Habits</title><div id="root"></div><script type="module" src="./main.js"></script>', 'app/main.js': 'export {}\n', 'panel.html': '<!doctype html><title>Side</title><main class="ax-app"></main>', ...files }).map(([p, d]) => [p, Buffer.from(d)]),
    ),
  )
  const runtime = { sandbox: { viewPreferences: () => ({}), harden: () => undefined }, setTestRun: vi.fn(), endTestRun: vi.fn(), testStates: new Map(), callTool: vi.fn() }
  return { store, runtime }
}

/** Runs a check under fake timers, moving time on until it ends. */
async function settle<T>(work: Promise<T>): Promise<T> {
  let done = false
  void work.then(
    () => (done = true),
    () => (done = true),
  )
  for (let i = 0; i < 2_000 && !done; i++) await vi.advanceTimersByTimeAsync(100)
  return work
}

const check = (setupResult: ReturnType<typeof setup>, o: Partial<Parameters<typeof runDraftChecks>[2]> = {}): ReturnType<typeof runDraftChecks> => {
  vi.useFakeTimers()
  return settle(runDraftChecks({ store: setupResult.store, runtime: setupResult.runtime as never, app: {} as never }, 'habits', { chatId: null, companionId: null, signal: new AbortController().signal, playtest: {}, ...o }))
}
const shot = (data: string): { w: number; h: number; scheme: string; width: number; url: string } => JSON.parse(Buffer.from(data, 'base64').toString()) as never

const blank = (over: Partial<DesignSnapshot> = {}): DesignSnapshot => ({ viewport: [1280, 720], pageWidth: 1280, sticksOut: null, content: [0, 1280], nav: false, sections: 1, texts: [], svgs: [], buttons: [], cut: [], natives: [], unnamed: [], labels: [], scrollers: [], tight: [], styles: [], focusLost: [], classes: [], ...over })

describe('a playtest’s pictures', () => {
  it('end with the app in light, in dark and at a phone’s width, then each panel', async () => {
    const outcome = await check(setup())
    expect(outcome.problems).toEqual([])
    expect(outcome.images.map((i) => i.label)).toEqual(['light', 'dark', 'phone 390×844', 'panel side'])
    expect(outcome.played).toBe(3)
    expect(outcome.still).toBe(0)
    const [light, dark, phone, panel] = outcome.images.map((i) => shot(i.data))
    expect(light).toMatchObject({ w: 1280, h: 720, width: 960, scheme: 'light' })
    expect(dark).toMatchObject({ w: 1280, width: 960, scheme: 'dark' })
    expect(phone).toMatchObject({ w: 390, h: 844, width: 390, scheme: 'light' })
    expect(panel).toMatchObject({ w: 390, width: 390, url: expect.stringContaining('panel.html') })
    expect(outcome.playtest).toMatchObject({ ok: true, pictures: expect.stringContaining('960×540'), captures: ['image 1: light', 'image 2: dark', 'image 3: phone 390×844'] })
  })

  it('take fewer views when asked, and none (nor panel pictures) for []', async () => {
    expect((await check(setup(), { views: ['light'] })).images.map((i) => i.label)).toEqual(['light', 'panel side'])
    expect((await check(setup(), { views: ['phone'] })).images.map((i) => i.label)).toEqual(['phone 390×844', 'panel side'])
    expect((await check(setup(), { views: [] })).images).toEqual([])
  })

  it('keep step captures within the 8 pictures a call shows, and say what they left out', async () => {
    const steps = Array.from({ length: 6 }, (_, i) => ({ capture: `c${i + 1}` }))
    const outcome = await check(setup(), { playtest: { steps } })
    // Three views and a panel picture leave room for four captures.
    expect(outcome.images.map((i) => i.label)).toEqual(['c1', 'c2', 'c3', 'c4', 'light', 'dark', 'phone 390×844', 'panel side'])
    expect(outcome.playtest?.skipped).toMatch(/^2 captures were left out/)
    expect(outcome.still).toBe(4)
    expect((await check(setup(), { playtest: { steps }, views: [] })).images.map((i) => i.label)).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6'])
  })

  it('give the cards a picture at the app’s size when there is no light view, never the phone’s if another will do', async () => {
    // Seen in a run: a playtest of captures, dark and phone gave its proposal the phone frame, cut to a zoomed strip.
    const steps = [{ capture: 'notes in list' }, { capture: 'edit dialog' }]
    const both = await check(setup(), { playtest: { steps }, views: ['dark', 'phone'] })
    expect(both.images.map((i) => i.label)).toEqual(['notes in list', 'edit dialog', 'dark', 'phone 390×844', 'panel side'])
    expect(both.still).toBe(0)
    const views = await check(setup(), { views: ['dark', 'phone'] })
    expect(views.images.map((i) => i.label)).toEqual(['dark', 'phone 390×844', 'panel side'])
    expect(views.still).toBe(0)
    expect((await check(setup(), { views: ['phone'] })).still).toBe(0)
  })
})

describe('a playtest’s steps', () => {
  it('scale a click in the frames’ pixels to the page’s, and find targets by words or selector', async () => {
    const outcome = await check(setup(), { playtest: { steps: [{ click: [480, 270] }, { click: 'Add habit' }, { hover: { selector: '#menu' } }, { scroll: { y: 300 } }, { type: 'Read' }] }, views: ['light'] })
    const downs = fake.state.inputs.filter((e) => e.type === 'mouseDown')
    expect(downs.map((e) => [e.x, e.y])).toEqual([
      [640, 360],
      [100, 50],
    ])
    expect(fake.state.actions).toEqual([
      { do: 'find', target: { text: 'Add habit' }, why: 'click' },
      { do: 'find', target: { selector: '#menu' }, why: 'hover' },
      { do: 'scroll', y: 300 },
      { do: 'focused' },
    ])
    expect(fake.state.inputs.filter((e) => e.type === 'mouseMove')).toHaveLength(3)
    expect(fake.state.typed).toEqual(['Read'])
    expect(outcome.images[0]?.label).toBe('start')
    expect(outcome.playtest).toMatchObject({ ok: true, notes: ['step 4 (scroll 300): Scrolled the page to 300 of 900 px.'] })
  })

  it('press Enter the way a keyboard does, so a form submits', async () => {
    await check(setup(), { playtest: { steps: [{ type: 'Read' }, { key: 'Enter' }, { key: 'a' }] }, views: ['light'] })
    expect(fake.state.inputs.filter((e) => e.type === 'keyDown' || e.type === 'char').map((e) => [e.type, e.keyCode])).toEqual([
      ['keyDown', 'Enter'],
      ['char', '\r'],
      ['keyDown', 'a'],
      ['char', 'a'],
    ])
  })

  it('stop at a step that can’t be done, saying what the page shows, and still end with the views', async () => {
    fake.state.answer = () => ({ ok: false, error: 'nothing on the page says "Add"; buttons and links here: "New habit"' })
    const outcome = await check(setup(), { playtest: { steps: [{ wait: 10 }, { click: 'Add' }, { type: 'never' }] } })
    expect(outcome.ok).toBe(false)
    expect(outcome.playtest).toMatchObject({ ok: false, failedStep: { step: 2, did: 'click "Add"', error: expect.stringContaining('"New habit"') } })
    expect(fake.state.typed).toEqual([])
    expect(outcome.images.map((i) => i.label)).toEqual(['start', 'light', 'dark', 'phone 390×844', 'panel side'])
  })
})

describe('what a check finds besides errors', () => {
  it('runs the design check on the app, its panels and its own CSS', async () => {
    fake.state.snapshot = (url) =>
      url.includes('panel.html')
        ? blank({ viewport: [390, 720], unnamed: [{ where: 'button.close', kind: 'button' }] })
        : blank({ texts: [{ where: 'p.meta "2 days"', size: 13, weight: 400, fg: [170, 170, 170, 1], bg: [255, 255, 255, 1] }], svgs: [{ where: 'button "Add"', lucide: false, sprite: false, shapes: 1, library: false }] })
    const outcome = await check(setup({ 'app/style.css': '.a { color: #111; background: #fafafa; border-color: #ddd; outline-color: #00f }' }))
    expect(outcome.design?.map((f) => f.rule)).toEqual(['contrast', 'icons', 'unlabelled', 'colours'])
    expect(outcome.design?.find((f) => f.rule === 'unlabelled')?.where).toBe('panel side: button.close')
    expect(outcome.design?.find((f) => f.rule === 'colours')?.where).toBe('app/style.css: 4')
    // A check passes with design findings: they are for the companion to fix, never a failure.
    expect(outcome.ok).toBe(true)
  })

  it('fails on compile problems, listing them with the file and line', async () => {
    const outcome = await check(setup({ 'app/src/App.tsx': 'export const A = () => <<<div/>' }), { playtest: undefined })
    expect(outcome.compile).toEqual(['app/src/App.tsx:1: Unexpected token'])
    expect(outcome.ok).toBe(false)
  })

  it('test_pack gives the model the pictures’ legend, the design findings and the views it asked for', async () => {
    const { store, runtime } = setup()
    registerPackBuilderTools({ store, runtime: runtime as never, app: {} as never, companionName: () => 'Nova', isOwn: () => true })
    fake.state.snapshot = () => blank({ buttons: [1, 2, 3].map((n) => ({ where: `button "B${n}"`, primary: true })), classes: ['bg-blue-500'] })
    const ctx: ClientToolContext = { chatId: 'c1', companionId: 'nova', isPrivate: false, isRoutine: false, signal: new AbortController().signal, emit: () => undefined, ask: () => Promise.reject(new Error('no')) }
    vi.useFakeTimers()
    const result = await settle(runClientTool('test_pack', { id: 'habits', playtest: {}, views: ['light', 'dark'] }, ctx))
    const body = JSON.parse(result.content) as { ok: boolean; pictures: string[]; design: Array<{ what: string; where?: string; fix: string }>; next: string }
    expect(body.pictures).toEqual(['image 1: light', 'image 2: dark', 'image 3: panel side'])
    expect(result.images).toHaveLength(3)
    expect(body.design[0]).toEqual({ what: '3 primary buttons show at once', where: expect.stringContaining('button "B1"'), fix: expect.any(String) })
    expect(body.next).toMatch(/^Fix the design problems/)
    expect((await runClientTool('test_pack', { id: 'habits', views: ['sepia'] }, ctx)).isError).toBe(true)
  })
})

describe('links in a test run', () => {
  it('test_pack lists what would have opened and what was refused, from the run’s own log', async () => {
    const { store, runtime } = setup()
    // Before the run: not listed.
    store.log('habits', { level: 'info', source: 'test bridge', message: 'would open https://old.example.org/', at: 1 })
    vi.useFakeTimers()
    // The store keeps its own clock; the lines carry the run's (faked) time.
    runtime.callTool = vi.fn(async () => {
      store.log('habits', { level: 'info', source: 'test bridge', message: 'would open https://news.example.org/a', at: Date.now() })
      store.log('habits', { level: 'warn', source: 'test bridge', message: 'link refused: A link opens only right after a click or key press in the page.', at: Date.now() })
      store.log('habits', { level: 'info', source: 'test tool', message: 'looked', at: Date.now() })
      return { ok: true, value: 'ok' }
    })
    const outcome = await settle(runDraftChecks({ store, runtime: runtime as never, app: {} as never }, 'habits', { chatId: null, companionId: null, signal: new AbortController().signal, tests: [{ tool: 'look', input: {} }], views: [] }))
    expect(outcome.links).toEqual(['would open https://news.example.org/a', 'link refused: A link opens only right after a click or key press in the page.'])
    resetClientToolsForTests()
    registerPackBuilderTools({ store, runtime: runtime as never, app: {} as never, companionName: () => 'Nova', isOwn: () => true })
    const ctx: ClientToolContext = { chatId: 'c1', companionId: 'nova', isPrivate: false, isRoutine: false, signal: new AbortController().signal, emit: () => undefined, ask: () => Promise.reject(new Error('no')) }
    const result = await settle(runClientTool('test_pack', { id: 'habits', tests: [{ tool: 'look', input: {} }], views: [] }, ctx))
    expect((JSON.parse(result.content) as { links?: string[] }).links).toContain('would open https://news.example.org/a')
  })
})
