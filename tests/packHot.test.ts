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
  safeStorage: { isEncryptionAvailable: () => false },
  session: { fromPartition: () => ({}) },
}))

import { NO_PACK_PERMISSIONS, PACK_FORMAT, PACK_MANIFEST_FILE, PACK_MANIFEST_VERSION, packAppAt, type PackApp, type PackManifest } from '@shared/packs'
import { STUDIO_LIMITS } from '@shared/studio'
import { clearCompiled, hotModulePrefix, isRefreshBoundary, transformModule } from '../src/main/packs/compile'
import { HOT_CLIENT_PATH, hotClientScript, hotImportMap, hotUpdatePage, type HotPage } from '../src/main/packs/hotClient'
import { servePack, servedHot, type PackFileSource, type PackMode } from '../src/main/packs/sandbox'
import { PackStore } from '../src/main/packs/store'
import { Studio, planHotUpdate } from '../src/main/packs/studio'

// Hot updates for React apps (docs/studio.md › Hot updates): what is compiled
// and served hot (and never for an installed app or a test run), which modules
// can be refreshed in place, and the Studio choosing a hot update or a reload.

const dirs: string[] = []
const studios: Studio[] = []
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'atelier-hot-test-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const s of studios.splice(0)) s.dispose()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  vi.useRealTimers()
  clearCompiled()
})

const lineOf = (code: string, needle: string): number => code.slice(0, code.indexOf(needle)).split('\n').length

const APP = [
  "import { useState, memo } from 'react'",
  "import type { Item } from './types'",
  'export function Counter({ label }: { label: string }) {',
  '  const [n, setN] = useState(0)',
  '  return <button onClick={() => setN(n + 1)}>{label}: {n}</button>',
  '}',
  'const Inner = () => <p>inner</p>',
  'export const Badge = memo(Inner)',
  '// the page',
  'export default function App() {',
  '  return (',
  '    <main>',
  '      <h1>Hello</h1>',
  '      <Counter label="Count" />',
  '    </main>',
  '  )',
  '}',
  '',
].join('\n')

describe('compiling a module hot', () => {
  it('adds the registrations, sets them up on line 1, and keeps every line where the author wrote it', () => {
    const cold = transformModule('app/src/App.tsx', APP).code as string
    const hot = transformModule('app/src/App.tsx', APP, { hot: true }).code as string
    expect(cold).not.toContain('$RefreshReg$')
    expect(hot.startsWith(hotModulePrefix('app/src/App.tsx'))).toBe(true)
    expect(hotModulePrefix('app/src/App.tsx')).not.toContain('\n')
    expect(hot).toContain('$RefreshReg$(')
    expect(hot).toContain('$RefreshSig$()')
    expect(hot.split('\n')).toHaveLength(APP.split('\n').length)
    for (const [needle, line] of [
      ['export function Counter', 3],
      ['useState(0)', 4],
      ['setN(n + 1)', 5],
      ['const Inner', 7],
      ['export const Badge', 8],
      ['export default function App', 10],
      // JSX over several lines is one call, on the line it starts.
      ['_jsxs("main"', 11],
    ] as const) {
      expect(lineOf(hot, needle), needle).toBe(line)
      expect(lineOf(cold, needle), needle).toBe(line)
    }
  })

  it('keeps the hot and the plain result apart', () => {
    const src = 'export const A = () => <i />\n'
    expect(transformModule('app/src/A.tsx', src, { hot: true }).code).toContain('$RefreshReg$')
    expect(transformModule('app/src/A.tsx', src).code).not.toContain('$RefreshReg$')
  })

  it('gives each registration its module’s path, and does nothing without the page’s client', () => {
    const calls: Array<[unknown, string]> = []
    const key = Symbol.for('atelier.hot')
    const { reg, sig } = new Function(`${hotModulePrefix('app/src/a b.tsx')} return { reg: $RefreshReg$, sig: $RefreshSig$ }`)() as { reg: (t: unknown, id: string) => unknown; sig: () => unknown }
    ;(globalThis as Record<symbol, unknown>)[key] = { register: (t: unknown, id: string) => calls.push([t, id]), signature: () => 'sig' }
    try {
      reg('C', 'App')
      expect(calls).toEqual([['C', 'app/src/a b.tsx App']])
      expect(sig()).toBe('sig')
    } finally {
      delete (globalThis as Record<symbol, unknown>)[key]
    }
    expect(() => reg('C', 'App')).not.toThrow()
    expect((sig() as (t: unknown) => unknown)('T')).toBe('T')
  })
})

describe('refresh boundaries', () => {
  it('takes modules that export only components', () => {
    expect(isRefreshBoundary(APP)).toBe(true)
    expect(isRefreshBoundary('export function Card() { return null }\n')).toBe(true)
    expect(isRefreshBoundary('function App() { return null }\nexport default App\n')).toBe(true)
    expect(isRefreshBoundary('const A = () => null\nexport default memo(A)\n')).toBe(true)
    expect(isRefreshBoundary('const Tile = () => null\nexport { Tile as default, Tile as Card }\n')).toBe(true)
    expect(isRefreshBoundary('export const Field = forwardRef((p, r) => null)\nexport type FieldProps = { a: 1 }\nexport interface X { b: 2 }\n')).toBe(true)
    expect(isRefreshBoundary('export class Board extends Component { render() { return null } }\n')).toBe(true)
  })

  it('leaves out the entry, hooks, helpers, constants and re-exports', () => {
    // main.tsx: no exports, and it renders the root.
    expect(isRefreshBoundary("import { createRoot } from 'react-dom/client'\ncreateRoot(document.getElementById('root')!).render(<App />)\n")).toBe(false)
    expect(isRefreshBoundary("export function App() { return null }\ncreateRoot(document.body).render(<App />)\n")).toBe(false)
    expect(isRefreshBoundary('export function useCount() { return 1 }\n')).toBe(false)
    expect(isRefreshBoundary('export function Card() { return null }\nexport const cn = (...a) => a.join(" ")\n')).toBe(false)
    expect(isRefreshBoundary('export const API_URL = "x"\nexport function Card() { return null }\n')).toBe(false)
    expect(isRefreshBoundary("export * from './card'\n")).toBe(false)
    expect(isRefreshBoundary('export default function () { return null }\n')).toBe(false)
    expect(isRefreshBoundary('export default () => null\n')).toBe(false)
    expect(isRefreshBoundary('export default { a: 1 }\n')).toBe(false)
    expect(isRefreshBoundary('const x = 1\n')).toBe(false)
    // Names in strings and comments don't count.
    expect(isRefreshBoundary('// export const util = 1\nexport function Card() { return "export const x = 1" }\n')).toBe(true)
  })
})

// ---- serving ----

const reactApp = (over: Partial<PackApp> = {}): PackApp => ({ id: 'main', name: 'Counter', root: 'app', entry: 'index.html', build: 'react', kind: 'tool', kit: 1, ...over })
const PAGE = '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="./src/app.css"><script type="module" src="./src/main.tsx"></script></head><body><div id="root"></div></body></html>'
const MAP = JSON.stringify({ imports: { react: '/__atelier/kit/1/react/index.js', 'react-dom/client': '/__atelier/kit/1/react-dom/client.js' } })
const HOT_MAP = JSON.stringify({ imports: { react: '/__atelier/kit/1/react/development/index.js', 'react-dom/client': '/__atelier/kit/1/react-dom/development/client.js', 'react-refresh/runtime': '/__atelier/kit/1/react-refresh/runtime.js' } })

function source(version: string | null, kit: string): PackFileSource {
  const files = new Map<string, Buffer>([
    ['app/index.html', Buffer.from(PAGE)],
    ['app/src/App.tsx', Buffer.from(APP)],
  ])
  return {
    file: (_i, p) => files.get(p) ?? null,
    appAt: (_i, p) => packAppAt([reactApp()], p),
    kit: (p) => join(kit, ...p.split('/')),
    kitImportMap: () => MAP,
    list: () => [...files.keys()],
    version: () => version,
    toolHost: () => null,
  }
}

function kitWithHot(): string {
  const kit = tmp()
  mkdirSync(join(kit, '1'), { recursive: true })
  writeFileSync(join(kit, '1', 'hot.json'), HOT_MAP)
  return kit
}

async function served(src: PackFileSource, mode: PackMode, path: string): Promise<{ status: number; text: string }> {
  const res = await servePack(src, 'counter', `atelier-pack://counter/${path}`, mode, null, path.endsWith('.html') ? 'text/html' : null)
  return { status: res.status, text: await res.text() }
}

describe('serving hot', () => {
  it('is for Studio drafts and linked folders only', () => {
    expect(servedHot('draft', null)).toBe(true)
    expect(servedHot('installed', null)).toBe(true)
    expect(servedHot('installed', 'hash\u0000123')).toBe(false)
    expect(servedHot('installed', undefined)).toBe(false)
    expect(servedHot('test', null)).toBe(false)
  })

  it('serves a draft’s page with React’s development build, Fast Refresh and the client before the app’s own modules', async () => {
    const src = source(null, kitWithHot())
    const page = (await served(src, 'draft', 'app/index.html')).text
    const map = `<script type="importmap">${hotImportMap(MAP, HOT_MAP)}</script>`
    expect(page).toContain(`${map}<script type="module" src="/${HOT_CLIENT_PATH}"></script>`)
    expect(page.indexOf(map)).toBeLessThan(page.indexOf('src="./src/main.tsx"'))
    expect(page).toContain('react/development/index.js')
    const module = (await served(src, 'draft', 'app/src/App.tsx')).text
    expect(module.startsWith(hotModulePrefix('app/src/App.tsx'))).toBe(true)
    // The client imports Fast Refresh's runtime by the name the hot import map gives.
    const client = await served(src, 'draft', HOT_CLIENT_PATH)
    expect(client.status).toBe(200)
    expect(client.text).toBe(hotClientScript())
    expect(client.text).toContain('from "react-refresh/runtime"')
  })

  it('serves a module imported again with a query as the module itself', async () => {
    const src = source(null, kitWithHot())
    expect((await served(src, 'draft', 'app/src/App.tsx?t=1765450000000')).text).toBe((await served(src, 'draft', 'app/src/App.tsx')).text)
  })

  it('puts no hot code in an installed app or a test run', async () => {
    const kit = kitWithHot()
    for (const [mode, version] of [
      ['installed', 'hash\u0000123'],
      ['test', null],
    ] as const) {
      const src = source(version, kit)
      const page = (await served(src, mode, 'app/index.html')).text
      expect(page, mode).toContain(`<script type="importmap">${MAP}</script>`)
      expect(page, mode).not.toMatch(/development|react-refresh|hot\.js/)
      expect((await served(src, mode, 'app/src/App.tsx')).text, mode).not.toMatch(/\$Refresh|atelier\.hot/)
      expect((await served(src, mode, HOT_CLIENT_PATH)).status, mode).toBe(404)
    }
  })

  it('serves a draft as before when the kit has no hot build', async () => {
    const src = source(null, tmp())
    const page = (await served(src, 'draft', 'app/index.html')).text
    expect(page).toContain(`<script type="importmap">${MAP}</script>`)
    expect(page).not.toContain(HOT_CLIENT_PATH)
    expect(hotImportMap(MAP, null)).toBeNull()
    expect(hotImportMap(MAP, '{"imports":{}}')).toBeNull()
    expect(hotImportMap(MAP, 'not json')).toBeNull()
  })
})

// ---- the Studio ----

const MANIFEST: PackManifest = {
  format: PACK_FORMAT,
  manifestVersion: PACK_MANIFEST_VERSION,
  id: 'counter',
  name: 'Counter',
  version: '1.0.0',
  description: 'A counter',
  contributes: { apps: [reactApp()] },
  permissions: { ...NO_PACK_PERMISSIONS },
}

const files = (entries: Record<string, string>): Map<string, Buffer> => new Map(Object.entries(entries).map(([p, t]) => [p, Buffer.from(t)]))
const BASE = { [PACK_MANIFEST_FILE]: '{}', 'app/index.html': PAGE, 'app/src/main.tsx': "import { App } from './App'\ncreateRoot(document.body).render(<App />)\n", 'app/src/App.tsx': APP, 'app/src/app.css': '@import "tailwindcss";\n', 'app/src/lib/util.ts': 'export const cn = (...a: string[]) => a.join(" ")\n' }

describe('choosing a hot update or a reload', () => {
  it('updates components and stylesheets in place', () => {
    const after = files({ ...BASE, 'app/src/App.tsx': APP.replace('Hello', 'Hi there'), 'app/src/app.css': '@import "tailwindcss";\n.x { color: red }\n' })
    expect(planHotUpdate(MANIFEST, files(BASE), after, true)).toEqual({ modules: ['app/src/App.tsx'] })
    // A new component file is taken in too; an unchanged draft only fetches its stylesheets again.
    expect(planHotUpdate(MANIFEST, files(BASE), files({ ...BASE, 'app/src/Card.tsx': 'export function Card() { return null }\n' }), true)).toEqual({ modules: ['app/src/Card.tsx'] })
    expect(planHotUpdate(MANIFEST, files(BASE), files(BASE), true)).toEqual({ modules: [] })
  })

  it('reloads for anything a hot update can’t take', () => {
    const change = (over: Record<string, string>): Map<string, Buffer> => files({ ...BASE, ...over })
    expect(planHotUpdate(MANIFEST, files(BASE), change({ 'app/src/main.tsx': `${BASE['app/src/main.tsx']}// more\n` }), true)).toBeNull()
    expect(planHotUpdate(MANIFEST, files(BASE), change({ 'app/index.html': `${PAGE}\n` }), true)).toBeNull()
    expect(planHotUpdate(MANIFEST, files(BASE), change({ [PACK_MANIFEST_FILE]: '{ }' }), true)).toBeNull()
    expect(planHotUpdate(MANIFEST, files(BASE), change({ 'app/src/lib/util.ts': 'export const cn = () => ""\n' }), true)).toBeNull()
    expect(planHotUpdate(MANIFEST, files(BASE), change({ 'app/logo.png': 'png' }), true)).toBeNull()
    expect(planHotUpdate(MANIFEST, files(BASE), change({ 'tools/x.js': 'export const run = 1\n' }), true)).toBeNull()
    const gone = files(BASE)
    gone.delete('app/src/lib/util.ts')
    expect(planHotUpdate(MANIFEST, files(BASE), gone, true)).toBeNull()
    // sucrase has no Fast Refresh; an app that isn't React has no hot updates.
    expect(planHotUpdate(MANIFEST, files(BASE), change({ 'app/src/App.tsx': APP.replace('Hello', 'Hi') }), false)).toBeNull()
    const bundled = { ...MANIFEST, contributes: { apps: [reactApp({ build: 'bundled' })] } } as PackManifest
    expect(planHotUpdate(bundled, files(BASE), change({ 'app/src/App.tsx': APP.replace('Hello', 'Hi') }), true)).toBeNull()
  })

  it('sends a page the update, and says reload when the page can’t take it', async () => {
    const page = (answer: unknown): HotPage & { code: string[] } => {
      const code: string[] = []
      return { code, isDestroyed: () => false, executeJavaScript: async (c: string) => (code.push(c), typeof answer === 'function' ? (answer as () => unknown)() : answer) }
    }
    const ok = page('refreshed')
    expect(await hotUpdatePage(ok, { modules: ['app/src/App.tsx'] })).toBe(true)
    expect(ok.code[0]).toContain('Symbol.for("atelier.hot")')
    expect(ok.code[0]).toContain('"modules":["app/src/App.tsx"]')
    expect(await hotUpdatePage(page('reload'), { modules: [] })).toBe(false)
    expect(await hotUpdatePage(page(undefined), { modules: [] })).toBe(false)
    expect(await hotUpdatePage(page(() => Promise.reject(new Error('gone'))), { modules: [] })).toBe(false)
    expect(await hotUpdatePage(page(() => new Promise(() => undefined)), { modules: [] }, 20)).toBe(false)
    expect(await hotUpdatePage({ ...page('refreshed'), isDestroyed: () => true }, { modules: [] })).toBe(false)
  })
})

describe('the Studio’s hot updates', () => {
  function setup(answer: string): { studio: Studio; store: PackStore; runtime: Record<'reloadDraftPages' | 'setDraftRun', ReturnType<typeof vi.fn>>; page: { executeJavaScript: ReturnType<typeof vi.fn>; reloadIgnoringCache: ReturnType<typeof vi.fn> } } {
    const store = new PackStore(tmp())
    const page = { executeJavaScript: vi.fn(async () => answer), reloadIgnoringCache: vi.fn(), isDestroyed: () => false }
    const runtime = {
      isDraftRunning: () => true,
      setDraftRun: vi.fn(() => true),
      endDraftRun: vi.fn(),
      reloadDraftPages: vi.fn(),
      openDraft: vi.fn(() => ({ id: 'tab-1' })),
      draftTabs: () => [{ view: { webContents: page } }],
      connectionStatesOf: () => [],
    }
    const studio = new Studio({ store, runtime: runtime as never, app: { agent: { view: () => ({}) } } as never, aiOn: () => false, startChat: () => 'chat', check: async () => ({}) as never, broadcast: () => undefined })
    studios.push(studio)
    store.writeDraft('counter', files({ ...BASE, [PACK_MANIFEST_FILE]: JSON.stringify(MANIFEST) }))
    return { studio, store, runtime, page }
  }

  const settle = async (): Promise<void> => {
    await vi.advanceTimersByTimeAsync(STUDIO_LIMITS.reloadMs + 10)
  }

  it('takes a settled change to a component in place, in every page of the draft', async () => {
    vi.useFakeTimers()
    const { studio, store, runtime, page } = setup('refreshed')
    studio.open('counter', null)
    store.writeDraftFile('counter', 'app/src/App.tsx', APP.replace('Hello', 'Hi there'))
    await vi.advanceTimersByTimeAsync(STUDIO_LIMITS.reloadMs - 100)
    // Still settling: nothing yet.
    expect(page.executeJavaScript).not.toHaveBeenCalled()
    await settle()
    expect(page.executeJavaScript).toHaveBeenCalledTimes(1)
    expect(page.executeJavaScript.mock.calls[0]?.[0]).toContain('"modules":["app/src/App.tsx"]')
    expect(page.reloadIgnoringCache).not.toHaveBeenCalled()
    expect(runtime.reloadDraftPages).not.toHaveBeenCalled()
  })

  it('reloads a page that can’t take the update', async () => {
    vi.useFakeTimers()
    const { studio, store, page } = setup('reload')
    studio.open('counter', null)
    store.writeDraftFile('counter', 'app/src/App.tsx', APP.replace('Hello', 'Hi there'))
    await settle()
    expect(page.executeJavaScript).toHaveBeenCalledTimes(1)
    expect(page.reloadIgnoringCache).toHaveBeenCalledTimes(1)
  })

  it('reloads for a change to the entry, and works out the next change from what the pages run', async () => {
    vi.useFakeTimers()
    const { studio, store, runtime, page } = setup('refreshed')
    studio.open('counter', null)
    store.writeDraftFile('counter', 'app/src/main.tsx', `${BASE['app/src/main.tsx']}// more\n`)
    await settle()
    expect(runtime.reloadDraftPages).toHaveBeenCalledWith('counter')
    expect(page.executeJavaScript).not.toHaveBeenCalled()
    // The entry is as the pages have it now: the next component change goes hot.
    store.writeDraftFile('counter', 'app/src/App.tsx', APP.replace('Hello', 'Hi'))
    await settle()
    expect(page.executeJavaScript).toHaveBeenCalledTimes(1)
    expect(runtime.reloadDraftPages).toHaveBeenCalledTimes(1)
  })

  it('keeps reloading a draft with problems as before', async () => {
    vi.useFakeTimers()
    const { studio, store, runtime, page } = setup('refreshed')
    studio.open('counter', null)
    store.writeDraftFile('counter', PACK_MANIFEST_FILE, '{ not json')
    await settle()
    expect(runtime.reloadDraftPages).toHaveBeenCalledTimes(1)
    expect(page.executeJavaScript).not.toHaveBeenCalled()
  })
})
