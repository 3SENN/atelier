/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Companions as builders (docs/packs.md › Companions as builders): the client
// tools a companion builds packs with, on both engines. They work on drafts
// in packs/dev/ only. test_pack runs a draft's tools in a throwaway, in-memory
// sandbox and loads its panels off-screen to catch errors; propose_pack puts
// a card in the chat. Nothing here installs, enables or grants anything: the
// person does that from the review, and pack code can't reach these tools.
import { BRAND_NAME } from '@shared/branding'
import { randomUUID } from 'node:crypto'
import { BrowserWindow, session as electronSession, type WebContents } from 'electron'
import { z } from 'zod'
import { APP_PACK_LIMITS, KIT_MAJORS, PACK_ID_PATTERN, PACK_MANIFEST_FILE, describePackPermissions, packAppEntryPath, packToolName, packUrl, type PackApp, type PackManifest, type PackPermissionLine } from '@shared/packs'
import { isFlagOn } from '@shared/flags'
import { looksLikeText } from '@shared/lineDiff'
import { registerClientTool, type ClientTool, type ToolSetup } from '../agent/tools/registry'
import type { AppContext } from '../features/types'
import { mainT } from '../i18n/mainT'
import { validatePack, type PackFiles } from './manifest'
import { SEARCH_LIMITS, searchLines } from './searchFiles'
import { checkWorldFile } from './worlds'
import type { PacksRuntime } from './runtime'
import { BUILD_CONTEXT } from './service'
import { STARTERS, starterFiles } from './starters'
import type { PackStore } from './store'

export interface BuilderDeps {
  store: PackStore
  runtime: PacksRuntime
  app: AppContext
  companionName(id: string): string | null
  /** Whether an installed pack is yours (signed with your author key, or installed from a draft). */
  isOwn(id: string): boolean
  /** The Studio (docs/studio.md): a draft's history, the person's edits and the last check. */
  studio?: BuilderStudio
}

/** What the builder tools tell the Studio, and ask it. */
export interface BuilderStudio {
  /** A companion is about to write `path` in its turn: the history keeps the file as it is (one change per turn). */
  beforeWrite(id: string, path: string, by: { chatId: string; turnId: string | null; companion: string | null }): void
  /** The files the person edited by hand since a companion last looked, once. */
  takeHandEdits(id: string): string[]
  /** Whether the person changed a file by hand since a companion last read it: it is read again before it is overwritten or deleted. */
  editedByHand(id: string, path: string): boolean
  /** A companion read a file of a draft (it has the person's edits now). */
  sawFile(id: string, path: string): void
  /** A check ran: the Studio shows what it found, and keeps its pictures; the run they're under, or null. */
  checked(id: string, outcome: DraftCheckOutcome, by: 'you' | 'companion'): string | null
}

/** What test_pack (and the Studio's Run checks) found. */
export interface DraftCheckOutcome {
  ok: boolean
  problems: string[]
  permissions: PackPermissionLine[]
  tools: Array<{ name: string; agentName: string }>
  panels: Array<{ panel: string; ok: boolean; errors: string[] }>
  results: Array<{ tool: string; ok: boolean; result?: string | null; error?: string }>
  playtest: (Record<string, unknown> & { ok: boolean }) | null
  worlds: Array<{ world: string; ok: boolean; error?: string }> | null
  log: string[]
  images: Array<{ label: string; mediaType: 'image/jpeg'; data: string }>
  /** How many of `images` are the played app's frames (they come first; world stills follow). */
  played?: number
}

const id = z.string().regex(PACK_ID_PATTERN)
/** The builder tools are on in Creator chats only (docs/apps.md › Creator mode); creator_mode turns a chat into one. */
const enabled = (setup: ToolSetup): boolean => !setup.private && !setup.routine && setup.creator === true && isFlagOn(setup.flags, 'pack-builder')
const json = (value: unknown): string => JSON.stringify(value, null, 2)
const lineText = (l: PackPermissionLine): string => `[${l.level}] ${mainT(l.key, l.vars)}`

const PANEL_SETTLE_MS = 1_500
const PAGE_LOAD_MS = 15_000

/** Loads each panel off-screen in the draft's test sandbox and reports what went wrong. */
async function checkPanels(runtime: PacksRuntime, packId: string, manifest: PackManifest): Promise<Array<{ panel: string; ok: boolean; errors: string[] }>> {
  const out: Array<{ panel: string; ok: boolean; errors: string[] }> = []
  for (const panel of manifest.contributes.panels ?? []) {
    const errors: string[] = []
    const win = new BrowserWindow({ show: false, width: 900, height: 700, webPreferences: { ...runtime.sandbox.viewPreferences(packId, 'test'), offscreen: true } })
    runtime.sandbox.harden(win.webContents, packId)
    win.webContents.setAudioMuted(true)
    win.webContents.on('console-message', (event) => {
      if (event.level === 'error') errors.push(event.message.slice(0, 500))
    })
    try {
      await Promise.race([win.loadURL(packUrl(packId, panel.html)), new Promise((_, reject) => setTimeout(() => reject(new Error('did not load in time')), PAGE_LOAD_MS))])
      await new Promise((r) => setTimeout(r, PANEL_SETTLE_MS))
    } catch (err) {
      errors.push(`Load failed: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      if (!win.isDestroyed()) win.destroy()
    }
    out.push({ panel: panel.id, ok: errors.length === 0, errors: errors.slice(0, 10) })
  }
  return out
}

type PlayStep = { wait: number } | { key: string; holdMs?: number } | { click: [number, number] } | { type: string } | { capture: string }

const PLAY_CAPTURES = 8
const PLAY_SETTLE_MS = 1_200

/** Electron's key codes for the names a companion writes. */
function keyCode(key: string): string {
  const named: Record<string, string> = { arrowleft: 'Left', arrowright: 'Right', arrowup: 'Up', arrowdown: 'Down', enter: 'Enter', escape: 'Escape', esc: 'Escape', space: 'Space', ' ': 'Space', tab: 'Tab', backspace: 'Backspace' }
  return named[key.toLowerCase()] ?? key
}

/** Where a world's still is drawn during a test: a page of the kit the draft never ships (its id can't be a pack's own). */
const STILL_APP = 'atelier-world-still'
const STILL_ROOT = '__still'
const STILL_SIZE = { width: 960, height: 540 }
const STILL_PAGE = '<!doctype html><html><head><meta charset="utf-8"><title>drawing</title><style>html,body{margin:0;height:100%;overflow:hidden;background:#000}canvas{display:block;width:100vw;height:100vh}</style><script type="module" src="./main.js"></script></head><body><canvas></canvas></body></html>'

/** The still's script: the world as the editor frames it (its camera, else over the whole of it), drawn once. */
function stillScript(world: unknown): string {
  return `import * as THREE from 'three'
import { createWorldView } from 'atelier-kit/world.js'
const doc = ${JSON.stringify(world)}
try {
  const canvas = document.querySelector('canvas')
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true })
  renderer.setPixelRatio(1)
  renderer.setSize(${STILL_SIZE.width}, ${STILL_SIZE.height}, false)
  renderer.outputColorSpace = THREE.SRGBColorSpace
  const scene = new THREE.Scene()
  const view = createWorldView(doc, { labels: true })
  scene.add(view.root, view.lights)
  scene.background = view.sky
  scene.fog = new THREE.Fog(view.sky, view.fog.near, view.fog.far)
  const [w, d] = doc.size
  const camera = new THREE.PerspectiveCamera(42, ${STILL_SIZE.width} / ${STILL_SIZE.height}, 0.1, 600)
  camera.position.set(...(doc.camera?.at ?? [w / 2, Math.max(w, d) * 0.8, d * 1.15]))
  camera.lookAt(...(doc.camera?.lookAt ?? [w / 2, 0, d / 2]))
  renderer.render(scene, camera)
  requestAnimationFrame(() => {
    renderer.render(scene, camera)
    document.title = 'ready'
  })
} catch (err) {
  document.title = 'failed: ' + (err && err.message ? err.message : String(err))
}
`
}

/**
 * Stills of a draft's worlds (docs/apps.md › Worlds), so the companion that
 * built one sees it: each drawn off-screen in the test sandbox from the
 * world's own camera, by a kit page added to the test run only.
 */
async function worldStills(runtime: PacksRuntime, packId: string, manifest: PackManifest, files: PackFiles): Promise<{ report: Array<{ world: string; ok: boolean; error?: string }>; images: Array<{ label: string; mediaType: 'image/jpeg'; data: string }> }> {
  const report: Array<{ world: string; ok: boolean; error?: string }> = []
  const images: Array<{ label: string; mediaType: 'image/jpeg'; data: string }> = []
  for (const path of (manifest.contributes.worlds ?? []).slice(0, 2)) {
    const data = files.get(path)
    const check = data ? checkWorldFile(data) : null
    if (!check?.ok) {
      report.push({ world: path, ok: false, error: 'The world file has problems; fix them first.' })
      continue
    }
    const still: PackApp = { id: STILL_APP, name: 'World still', root: STILL_ROOT, entry: 'index.html', build: 'kit', kit: KIT_MAJORS[KIT_MAJORS.length - 1], kind: 'tool' }
    const withStill = new Map(files)
    withStill.set(`${STILL_ROOT}/index.html`, Buffer.from(STILL_PAGE))
    withStill.set(`${STILL_ROOT}/main.js`, Buffer.from(stillScript(check.world)))
    runtime.setTestRun(packId, { ...manifest, contributes: { ...manifest.contributes, apps: [...(manifest.contributes.apps ?? []), still] } }, withStill)
    const win = new BrowserWindow({ show: false, ...STILL_SIZE, useContentSize: true, webPreferences: { ...runtime.sandbox.viewPreferences(packId, 'test'), offscreen: true } })
    runtime.sandbox.harden(win.webContents, packId)
    try {
      await Promise.race([win.loadURL(packUrl(packId, `${STILL_ROOT}/index.html`)), new Promise((_, reject) => setTimeout(() => reject(new Error('did not load in time')), PAGE_LOAD_MS))])
      let title = ''
      for (let waited = 0; waited < 10_000 && !win.isDestroyed(); waited += 100) {
        title = win.webContents.getTitle()
        if (title === 'ready' || title.startsWith('failed:')) break
        await new Promise((r) => setTimeout(r, 100))
      }
      if (title !== 'ready') {
        report.push({ world: path, ok: false, error: title.startsWith('failed:') ? title.slice(8).trim() : 'The world did not draw in time.' })
        continue
      }
      const image = await win.webContents.capturePage()
      if (image.isEmpty()) report.push({ world: path, ok: false, error: 'The still came out empty.' })
      else {
        images.push({ label: path, mediaType: 'image/jpeg', data: image.toJPEG(78).toString('base64') })
        report.push({ world: path, ok: true })
      }
    } catch (err) {
      report.push({ world: path, ok: false, error: err instanceof Error ? err.message : String(err) })
    } finally {
      if (!win.isDestroyed()) win.destroy()
      runtime.setTestRun(packId, manifest, files)
    }
  }
  return { report, images }
}

/**
 * test_pack's playtest (docs/apps.md › Companions as builders): an app played
 * off-screen in the draft's test sandbox, with the frames a companion looks
 * at, its console errors, its frame times and what it reported with
 * atelier.test.ready. The sandbox is the test one: nothing it stores is kept.
 */
async function playtest(runtime: PacksRuntime, packId: string, manifest: PackManifest, o: { app?: string; width?: number; height?: number; steps?: PlayStep[] }, signal: AbortSignal): Promise<{ report: Record<string, unknown> & { ok: boolean }; images: Array<{ label: string; mediaType: 'image/jpeg'; data: string }> }> {
  const app = (manifest.contributes.apps ?? []).find((a) => !o.app || a.id === o.app)
  if (!app) return { report: { ok: false, error: o.app ? `There is no app called ${o.app}.` : 'This draft has no app to play.' }, images: [] }
  const width = o.width ?? 1280
  const height = o.height ?? 720
  const errors: string[] = []
  const captures: Array<{ label: string; data: string }> = []
  const win = new BrowserWindow({ show: false, width, height, useContentSize: true, webPreferences: { ...runtime.sandbox.viewPreferences(packId, 'test'), offscreen: true } })
  runtime.sandbox.harden(win.webContents, packId)
  win.webContents.setAudioMuted(true)
  win.webContents.setFrameRate(60)
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error' && errors.length < 20) errors.push(event.message.slice(0, 500))
  })
  win.webContents.on('render-process-gone', () => errors.push('The app’s page crashed.'))
  const wc = win.webContents
  const capture = async (label: string): Promise<void> => {
    if (captures.length >= PLAY_CAPTURES || wc.isDestroyed()) return
    const image = await wc.capturePage()
    if (image.isEmpty()) return
    const small = image.getSize().width > 960 ? image.resize({ width: 960 }) : image
    captures.push({ label, data: small.toJPEG(78).toString('base64') })
  }
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  let loaded = true
  try {
    await Promise.race([win.loadURL(packUrl(packId, packAppEntryPath(app))), sleep(PAGE_LOAD_MS).then(() => Promise.reject(new Error('did not load in time')))])
    await sleep(PLAY_SETTLE_MS)
  } catch (err) {
    loaded = false
    errors.push(`Load failed: ${err instanceof Error ? err.message : String(err)}`)
  }
  const steps = o.steps ?? []
  const explicit = steps.some((s) => 'capture' in s)
  if (loaded) {
    if (!explicit) await capture('start')
    for (const s of steps) {
      if (signal.aborted || wc.isDestroyed()) break
      if ('wait' in s) await sleep(s.wait)
      else if ('capture' in s) await capture(s.capture)
      else if ('type' in s) await wc.insertText(s.type)
      else if ('key' in s) {
        const code = keyCode(s.key)
        wc.sendInputEvent({ type: 'keyDown', keyCode: code })
        if (code.length === 1) wc.sendInputEvent({ type: 'char', keyCode: code })
        await sleep(s.holdMs ?? 60)
        wc.sendInputEvent({ type: 'keyUp', keyCode: code })
      } else if ('click' in s) {
        const [x, y] = s.click
        wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
        wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
        await sleep(50)
      }
    }
  }
  let frames: { average: number; p95: number; count: number } | null = null
  if (loaded && !wc.isDestroyed()) {
    // Frame times measured in the page: sixty frames, average and the slow end.
    frames = (await Promise.race([
      wc.executeJavaScript('new Promise((resolve) => { const t = []; let last = performance.now(); const tick = (now) => { t.push(now - last); last = now; if (t.length < 60) requestAnimationFrame(tick); else { const s = [...t].sort((a, b) => a - b); resolve({ average: Math.round((t.reduce((a, b) => a + b, 0) / t.length) * 10) / 10, p95: Math.round(s[Math.floor(s.length * 0.95)] * 10) / 10, count: t.length }) } }; requestAnimationFrame(tick) })'),
      sleep(4_000).then(() => null),
    ])) as typeof frames
    if (!explicit) await capture('end')
  }
  const state = runtime.testStates.get(wc.id) ?? null
  runtime.testStates.delete(wc.id)
  if (!win.isDestroyed()) win.destroy()
  const report = {
    ok: loaded && errors.length === 0,
    app: app.id,
    size: [width, height],
    errors,
    frames,
    state,
    captures: captures.map((c, i) => `image ${i + 1}: ${c.label}`),
    ...(state === null ? { hint: 'The app never called atelier.test.ready(state); report its state there so the playtest can see what happened.' } : {}),
  }
  return { report, images: captures.map((c) => ({ label: c.label, mediaType: 'image/jpeg' as const, data: c.data })) }
}

/**
 * Opens a page for a test in a background tab of a normal window, in a fresh
 * in-memory partition with no cookies, sign-ins or permissions: a draft under
 * test never sees your signed-in pages, whatever address a companion picks.
 */
async function openTestPage(app: AppContext, url: string): Promise<{ contents: WebContents; close(): void } | null> {
  if (!/^https?:\/\//i.test(url)) return null
  const front = app.windows.focused()
  const win = front && front.kind === 'normal' ? front : app.windows.all().find((w) => w.kind === 'normal')
  if (!win) return null
  const ses = electronSession.fromPartition(`atelier-pack-testpage-${randomUUID()}`)
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
  ses.on('will-download', (event, item) => {
    event.preventDefault()
    item.cancel()
  })
  const tab = win.tabs.create(url, { activate: false, sandbox: { session: ses } })
  const wc = tab.view.webContents
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, PAGE_LOAD_MS)
    wc.once('did-finish-load', () => {
      clearTimeout(timer)
      resolve()
    })
    wc.once('did-fail-load', () => {
      clearTimeout(timer)
      resolve()
    })
  })
  return {
    contents: wc,
    close: () => {
      if (win.tabs.find(tab.id)) win.tabs.close(tab.id)
      void ses.clearStorageData().catch(() => undefined)
    },
  }
}

/**
 * Checks a draft the way test_pack does (docs/packs.md › Companions as
 * builders), for the companion and for the Studio's Run checks: validation,
 * the permission lines, each panel loaded off-screen, a playtest, world
 * stills, tool calls, all in the throwaway test sandbox.
 */
export async function runDraftChecks(
  deps: Pick<BuilderDeps, 'store' | 'runtime' | 'app'>,
  id: string,
  o: { tests?: Array<{ tool: string; input: Record<string, unknown>; url?: string }>; playtest?: { app?: string; width?: number; height?: number; steps?: PlayStep[] }; chatId: string | null; companionId: string | null; signal: AbortSignal },
): Promise<DraftCheckOutcome> {
  const { store, runtime } = deps
  const empty: DraftCheckOutcome = { ok: false, problems: [], permissions: [], tools: [], panels: [], results: [], playtest: null, worlds: null, log: [], images: [] }
  const draft = store.draft(id)
  const check = draft.files ? validatePack(draft.files) : null
  if (!draft.files || !check || !check.ok) return { ...empty, problems: check && !check.ok ? check.problems : draft.problems.length > 0 ? draft.problems : ['The draft could not be read.'] }
  const manifest = check.pack.manifest
  runtime.setTestRun(id, manifest, draft.files)
  const startedAt = Date.now()
  try {
    const panels = await checkPanels(runtime, id, manifest)
    const play = o.playtest ? await playtest(runtime, id, manifest, o.playtest, o.signal) : null
    const worlds = (manifest.contributes.worlds?.length ?? 0) > 0 ? await worldStills(runtime, id, manifest, draft.files) : null
    const results: DraftCheckOutcome['results'] = []
    for (const t of o.tests ?? []) {
      o.signal.throwIfAborted()
      const page = t.url ? await openTestPage(deps.app, t.url) : null
      if (t.url && !page) {
        results.push({ tool: t.tool, ok: false, error: 'A test page must be an http or https address, and a normal window must be open.' })
        continue
      }
      try {
        const outcome = await runtime.callTool(id, 'test', t.tool, t.input, { chatId: o.chatId, companionId: o.companionId, target: page?.contents ?? null, signal: o.signal })
        const value = outcome.ok ? (typeof outcome.value === 'string' ? outcome.value : JSON.stringify(outcome.value)) : null
        results.push(outcome.ok ? { tool: t.tool, ok: true, result: value && value.length > 4_000 ? `${value.slice(0, 4_000)}…` : value } : { tool: t.tool, ok: false, error: outcome.error })
      } finally {
        page?.close()
      }
    }
    const log = store
      .logLines(id)
      .filter((l) => l.at >= startedAt)
      .slice(-30)
      .map((l) => `${l.level} ${l.source}: ${l.message}`)
    return {
      ok: panels.every((p) => p.ok) && results.every((r) => r.ok) && (!play || play.report.ok),
      problems: [],
      permissions: describePackPermissions(manifest),
      tools: (manifest.contributes.tools ?? []).map((tool) => ({ name: tool.name, agentName: packToolName(id, tool.name) })),
      panels,
      results,
      playtest: play?.report ?? null,
      worlds: worlds?.report ?? null,
      log,
      images: [...(play?.images ?? []), ...(worlds?.images ?? [])],
      played: play?.images.length ?? 0,
    }
  } finally {
    runtime.endTestRun(id)
  }
}

export function registerPackBuilderTools(deps: BuilderDeps): void {
  const { store, runtime } = deps
  /** The person's edits by hand since the companion last looked, as a note in its next result (docs/studio.md). */
  const handEdits = (id: string): { editedByHand?: string } => {
    const paths = deps.studio?.takeHandEdits(id) ?? []
    return paths.length > 0 ? { editedByHand: `The person changed ${paths.slice(0, 10).join(', ')}${paths.length > 10 ? ` and ${paths.length - 10} more` : ''} by hand in the Studio since you last looked: read them again before you change them.` } : {}
  }
  /** A file the person changed by hand that the companion hasn't read since: it reads it before replacing or deleting it. */
  const unread = (id: string, path: string): { content: string; isError: true } | null =>
    deps.studio?.editedByHand(id, path)
      ? { content: `The person changed ${path} by hand in the Studio since you last read it. Read it again with read_pack_file, then make your change on top of theirs (edit_pack_file keeps the rest of the file).`, isError: true }
      : null
  /** Keeps a file as it is before a companion writes it, so the turn can be undone. */
  const keep = (id: string, path: string, ctx: { chatId: string; turnId?: string | null; companionId: string }): void => {
    deps.studio?.beforeWrite(id, path, { chatId: ctx.chatId, turnId: ctx.turnId ?? null, companion: deps.companionName(ctx.companionId) })
  }

  const create = z.object({ id, name: z.string().trim().min(1).max(80), description: z.string().trim().min(1).max(500), starter: z.enum(STARTERS).optional() }).strict()
  registerClientTool({
    name: 'create_pack',
    group: 'packs',
    description:
      `Starts a draft ${BRAND_NAME} pack (skills, routine templates, site tweaks, themes, companions, connectors, sandboxed panels, commands, page menu items and agent tools in plain JavaScript) in a folder you then fill with write_pack_file. Its result explains the format and the window.atelier API. To change an installed pack, use its id: the draft starts from its files and replaces it when the person installs it. A pack's skills go to every companion; to give yourself a skill of your own, use draft_skill instead.`,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The pack id: 2 to 32 lowercase letters, digits and dashes.' },
        name: { type: 'string', description: 'A short name, up to 80 characters.' },
        description: { type: 'string', description: 'One or two sentences on what it does.' },
        starter: { type: 'string', enum: [...STARTERS], description: `Start an app from a working example on the ${BRAND_NAME} kit: game-3d (three.js with the person’s companion), game-2d (canvas), tool (atelier.ai.stream), story (atelier.ai.session with a tool, and the companion’s lines), phone-controller (atelier.server on the Wi-Fi: phones scan a QR code and send motion and buttons over a socket) or sorter (atelier.ai.decide: typed quick decisions with probabilities, acting only when sure).` },
      },
      required: ['id', 'name', 'description'],
      additionalProperties: false,
    },
    parse: create,
    enabled,
    async run(args, ctx) {
      const installed = store.get(args.id)
      if (installed?.firstParty) return { content: `That id belongs to a pack that comes with ${BRAND_NAME}. Pick another id.`, isError: true }
      if (store.hasDraft(args.id)) {
        // A draft no chat builds yet (brought in from a folder, say) becomes this chat's; one being built keeps its chat.
        store.noteDraftChat(args.id, ctx.chatId)
        return { content: `A draft called ${args.id} already exists: keep working on it with write_pack_file, or pick another id.`, isError: true }
      }
      // docs/studio.md: the card that opens the draft in the Studio, beside this chat (posted once the draft exists).
      const card = (): void => ctx.emit({ type: 'pack-draft', id: randomUUID(), packId: args.id, name: args.name })
      // Someone else's pack can't be replaced by a draft of yours (it would be signed by another author): it becomes a remix.
      if (installed && !deps.isOwn(args.id)) {
        return { content: `${args.id} is someone else's pack. A draft of yours can't replace it; call create_pack again with a new id such as "${args.id.slice(0, 25)}-remix", then copy what you need with read_pack_file.`, isError: true }
      }
      if (installed) {
        // Start from the installed pack's files, one version up.
        const files = new Map(store.allFiles(args.id))
        const next = { ...installed.manifest, version: installed.manifest.version.replace(/(\d+)$/, (n) => String(Number(n) + 1)) }
        files.set(PACK_MANIFEST_FILE, Buffer.from(`${JSON.stringify(next, null, 2)}\n`))
        store.writeDraft(args.id, files)
        store.setDraftChat(args.id, ctx.chatId)
        card()
        return { content: json({ ok: true, id: args.id, startedFrom: `the installed ${installed.manifest.version}`, files: [...files.keys()], guide: BUILD_CONTEXT }) }
      }
      if (args.starter) {
        const files = starterFiles(args.starter, { id: args.id, name: args.name, description: args.description, ...(deps.companionName(ctx.companionId) ? { builtBy: deps.companionName(ctx.companionId) as string } : {}) })
        store.writeDraft(args.id, files)
        store.setDraftChat(args.id, ctx.chatId)
        card()
        return {
          content: json({
            ok: true,
            id: args.id,
            starter: args.starter,
            files: [...files.keys()],
            guide: BUILD_CONTEXT,
            next: 'Read app/main.js, change it into what the person asked for, then test_pack with a playtest and look at the frames before you propose it.',
          }),
        }
      }
      store.createDraft({ id: args.id, name: args.name, description: args.description, builtBy: deps.companionName(ctx.companionId) ?? undefined })
      // A new draft is this chat's, even when an earlier draft of the same id was another chat's.
      store.setDraftChat(args.id, ctx.chatId)
      card()
      return { content: json({ ok: true, id: args.id, files: [PACK_MANIFEST_FILE], guide: BUILD_CONTEXT, next: 'Write the manifest and files with write_pack_file, then test_pack.' }) }
    },
  } satisfies ClientTool<z.infer<typeof create>>)

  // A file's text, as large as an app's file may be (a base64 file is a third larger than its bytes).
  const write = z.object({ id, path: z.string().min(1).max(400), content: z.string().max(Math.ceil((APP_PACK_LIMITS.fileBytes * 4) / 3) + 4), encoding: z.enum(['utf8', 'base64']).optional() }).strict()
  registerClientTool({
    name: 'write_pack_file',
    group: 'packs',
    description:
      'Writes one file in a draft pack (creating folders as needed), replacing it if it exists. Paths are relative and use letters, digits, dot, dash and underscore, such as "tools/read-price.js" or "atelier-pack.json". For a small change to a file that exists, use edit_pack_file instead. Give encoding "base64" for a binary file (a picture, a sound, a font). Drafts only; an installed pack never changes.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        path: { type: 'string' },
        content: { type: 'string', description: 'The whole file: its text, or its bytes in base64 with encoding "base64".' },
        encoding: { type: 'string', enum: ['utf8', 'base64'], description: 'utf8 (the default) or base64 for a binary file.' },
      },
      required: ['id', 'path', 'content'],
      additionalProperties: false,
    },
    parse: write,
    enabled,
    async run(args, ctx) {
      if (!store.hasDraft(args.id)) return { content: `There is no draft called ${args.id}. Call create_pack first.`, isError: true }
      let data: string | Buffer = args.content
      if (args.encoding === 'base64') {
        if (!/^[A-Za-z0-9+/\r\n]*={0,2}\s*$/.test(args.content)) return { content: 'That is not base64: give the file\'s bytes in base64, or leave encoding out for text.', isError: true }
        data = Buffer.from(args.content, 'base64')
      }
      const theirs = unread(args.id, args.path)
      if (theirs) return theirs
      keep(args.id, args.path, ctx)
      store.writeDraftFile(args.id, args.path, data)
      return { content: json({ ok: true, path: args.path, bytes: typeof data === 'string' ? Buffer.byteLength(data) : data.length, ...handEdits(args.id) }) }
    },
  } satisfies ClientTool<z.infer<typeof write>>)

  const edit = z.object({ id, path: z.string().min(1).max(400), old: z.string().min(1).max(200_000), new: z.string().max(200_000), all: z.boolean().optional() }).strict()
  registerClientTool({
    name: 'edit_pack_file',
    group: 'packs',
    description:
      'Changes part of one text file in a draft: replaces the exact text `old` with `new`. `old` must appear exactly once (copy enough of the lines around it to make it unique), or set `all` to replace every place it appears. Fails, saying why, when `old` is not in the file. Prefer this to rewriting a whole file.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        path: { type: 'string' },
        old: { type: 'string', description: 'The exact text to replace, with its spacing and line breaks.' },
        new: { type: 'string', description: 'The text to put in its place; empty removes it.' },
        all: { type: 'boolean', description: 'Replace every place it appears.' },
      },
      required: ['id', 'path', 'old', 'new'],
      additionalProperties: false,
    },
    parse: edit,
    enabled,
    async run(args, ctx) {
      if (!store.hasDraft(args.id)) return { content: `There is no draft called ${args.id}. Call create_pack first.`, isError: true }
      const data = store.readDraftBytes(args.id, args.path)
      if (!data) return { content: `${args.path} is not in ${args.id}. Use write_pack_file to make it.`, isError: true }
      const text = data.toString('utf8')
      const count = text.split(args.old).length - 1
      if (count === 0) {
        // The usual slip is spacing or line endings: say so, and where the text's first line is if it is there.
        const first = args.old.split(/\r?\n/)[0]?.trim() ?? ''
        const near = first ? text.split(/\r?\n/).findIndex((l) => l.includes(first)) : -1
        return { content: `That text is not in ${args.path}${near >= 0 ? `; its first line is on line ${near + 1}, so check the spacing and line breaks after it` : ''}. Read the file again with read_pack_file and copy the text exactly.`, isError: true }
      }
      if (count > 1 && !args.all) return { content: `That text appears ${count} times in ${args.path}. Add lines around it so it appears once, or set all to replace every place.`, isError: true }
      if (args.old === args.new) return { content: 'old and new are the same: nothing would change.', isError: true }
      keep(args.id, args.path, ctx)
      store.writeDraftFile(args.id, args.path, args.all ? text.split(args.old).join(args.new) : text.replace(args.old, () => args.new))
      return { content: json({ ok: true, path: args.path, replaced: args.all ? count : 1, ...handEdits(args.id) }) }
    },
  } satisfies ClientTool<z.infer<typeof edit>>)

  const remove = z.object({ id, path: z.string().min(1).max(400) }).strict()
  registerClientTool({
    name: 'delete_pack_file',
    group: 'packs',
    description: 'Deletes one file from a draft (never the manifest). The person can bring it back from the draft\'s history.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, path: { type: 'string' } }, required: ['id', 'path'], additionalProperties: false },
    parse: remove,
    enabled,
    async run(args, ctx) {
      if (!store.hasDraft(args.id)) return { content: `There is no draft called ${args.id}.`, isError: true }
      if (!store.readDraftBytes(args.id, args.path)) return { content: `${args.path} is not in ${args.id}.`, isError: true }
      const theirs = unread(args.id, args.path)
      if (theirs) return theirs
      keep(args.id, args.path, ctx)
      store.deleteDraftFile(args.id, args.path)
      return { content: json({ ok: true, deleted: args.path, ...handEdits(args.id) }) }
    },
  } satisfies ClientTool<z.infer<typeof remove>>)

  const move = z.object({ id, from: z.string().min(1).max(400), to: z.string().min(1).max(400) }).strict()
  registerClientTool({
    name: 'move_pack_file',
    group: 'packs',
    description: 'Moves or renames one file in a draft (never the manifest). Update the paths that point at it (the manifest, imports, links) yourself.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' } }, required: ['id', 'from', 'to'], additionalProperties: false },
    parse: move,
    enabled,
    async run(args, ctx) {
      if (!store.hasDraft(args.id)) return { content: `There is no draft called ${args.id}.`, isError: true }
      const theirs = unread(args.id, args.from) ?? unread(args.id, args.to)
      if (theirs) return theirs
      keep(args.id, args.from, ctx)
      keep(args.id, args.to, ctx)
      store.moveDraftFile(args.id, args.from, args.to)
      return { content: json({ ok: true, from: args.from, to: args.to, ...handEdits(args.id) }) }
    },
  } satisfies ClientTool<z.infer<typeof move>>)

  const search = z.object({ id, pattern: z.string().min(1).max(500), path: z.string().max(400).optional(), ignoreCase: z.boolean().optional() }).strict()
  registerClientTool({
    name: 'search_pack_files',
    group: 'packs',
    description: 'Searches the text files of a draft (or of an installed pack when there is no draft with that id) for a regular expression. Returns "path:line: text" for each match, at most 200. Give path to search one file, or a folder ("app/").',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        pattern: { type: 'string', description: 'A JavaScript regular expression, such as "atelier\\.fetch\\(" or "class \\w+Scene".' },
        path: { type: 'string', description: 'One file, or a folder ending in /.' },
        ignoreCase: { type: 'boolean' },
      },
      required: ['id', 'pattern'],
      additionalProperties: false,
    },
    parse: search,
    enabled,
    async run(args) {
      const files = store.hasDraft(args.id) ? store.draft(args.id).files : (store.get(args.id)?.files ?? null)
      if (!files) return { content: `There is no draft or installed pack called ${args.id}.`, isError: true }
      let re: RegExp
      try {
        re = new RegExp(args.pattern, args.ignoreCase ? 'i' : '')
      } catch (err) {
        return { content: `That pattern is not a valid regular expression: ${err instanceof Error ? err.message : String(err)}`, isError: true }
      }
      // The text to search, bounded; the matching runs off the main thread and stops after a few seconds.
      const texts: Array<[string, string]> = []
      let bytes = 0
      let left = 0
      for (const [path, data] of files) {
        if (args.path && path !== args.path && !(args.path.endsWith('/') && path.startsWith(args.path))) continue
        if (!looksLikeText(data)) continue
        if (bytes + data.length > SEARCH_LIMITS.bytes) {
          left++
          continue
        }
        bytes += data.length
        texts.push([path, data.toString('utf8')])
      }
      const found = await searchLines(texts, re.source, re.flags)
      if (!found.ok) {
        return {
          content:
            found.why === 'timeout'
              ? `The search took longer than ${SEARCH_LIMITS.timeoutMs / 1000} seconds, so it stopped. Narrow the pattern (no nested repeats such as (a+)+) or give a path.`
              : `The search failed: ${found.message}`,
          isError: true,
        }
      }
      const { hits, more } = found
      const skipped = left > 0 ? `\n${left} more files weren't searched (${SEARCH_LIMITS.bytes / 1024 / 1024} MB of text at a time); give a path.` : ''
      return { content: `${hits.length === 0 ? 'No matches.' : `${hits.join('\n')}${more > 0 ? `\n… and ${more} more matches; narrow the pattern or the path.` : ''}`}${skipped}` }
    },
  } satisfies ClientTool<z.infer<typeof search>>)

  /** What one read returns at most: a long file comes in parts. */
  const READ_LINES = 2_000
  const READ_CHARS = 40_000
  const read = z.object({ id, path: z.string().max(400), offset: z.number().int().min(1).optional(), limit: z.number().int().min(1).max(5_000).optional() }).strict()
  registerClientTool({
    name: 'read_pack_file',
    group: 'packs',
    description:
      'Reads one file of a draft, or of an installed pack when there is no draft with that id (the example pack included). An empty path lists the files. Give offset (the first line, from 1) and limit to read part of a long file: lines then come numbered. A file too long for one read comes in parts, and the result says where the next part starts.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, path: { type: 'string' }, offset: { type: 'number', description: 'The first line to read, from 1.' }, limit: { type: 'number', description: 'How many lines.' } },
      required: ['id', 'path'],
      additionalProperties: false,
    },
    parse: read,
    enabled,
    async run(args) {
      const files = store.hasDraft(args.id) ? store.draft(args.id).files : (store.get(args.id)?.files ?? null)
      if (!files) return { content: `There is no draft or installed pack called ${args.id}.`, isError: true }
      if (!args.path || args.path === '.') return { content: json({ id: args.id, from: store.hasDraft(args.id) ? 'draft' : 'installed', files: [...files].map(([p, d]) => ({ path: p, bytes: d.length })), ...handEdits(args.id) }) }
      const data = files.get(args.path)
      if (!data) return { content: `${args.path} is not in ${args.id}.`, isError: true }
      // The companion has the person's edits of this file now.
      if (store.hasDraft(args.id)) deps.studio?.sawFile(args.id, args.path)
      if (!looksLikeText(data)) return { content: `${args.path} is a binary file (${data.length} bytes); it can be replaced with write_pack_file and encoding "base64".` }
      const text = data.toString('utf8')
      const numbered = args.offset !== undefined || args.limit !== undefined
      if (!numbered && text.length <= READ_CHARS) return { content: text }
      // Numbered lines, as many as fit: a long file comes in parts.
      const lines = text.split(/\r?\n/)
      const from = Math.min(args.offset ?? 1, Math.max(1, lines.length))
      const out: string[] = []
      let chars = 0
      let at = from
      for (; at <= lines.length && out.length < (args.limit ?? READ_LINES); at++) {
        const line = `${at}\t${lines[at - 1] as string}`
        if (chars + line.length > READ_CHARS && out.length > 0) break
        out.push(line)
        chars += line.length + 1
      }
      const rest = at <= lines.length ? `\n[Lines ${from} to ${at - 1} of ${lines.length}. Read on with offset ${at}.]` : ''
      return { content: `${out.join('\n')}${rest}` }
    },
  } satisfies ClientTool<z.infer<typeof read>>)

  const step = z.union([
    z.object({ wait: z.number().int().min(0).max(10_000) }).strict(),
    z.object({ key: z.string().min(1).max(20), holdMs: z.number().int().min(0).max(5_000).optional() }).strict(),
    z.object({ click: z.tuple([z.number().min(0).max(4000), z.number().min(0).max(4000)]) }).strict(),
    z.object({ type: z.string().max(500) }).strict(),
    z.object({ capture: z.string().max(60) }).strict(),
  ])
  const test = z
    .object({
      id,
      tests: z.array(z.object({ tool: z.string().min(1).max(24), input: z.record(z.string(), z.unknown()).default({}), url: z.string().max(4096).optional() }).strict()).max(10).optional(),
      playtest: z
        .object({
          app: z.string().max(32).optional(),
          width: z.number().int().min(320).max(1920).optional(),
          height: z.number().int().min(240).max(1200).optional(),
          steps: z.array(step).max(40).optional(),
        })
        .strict()
        .optional(),
    })
    .strict()
  registerClientTool({
    name: 'test_pack',
    group: 'packs',
    description:
      'Checks a draft pack: validates the manifest and files (every problem is listed with where it is), shows the permission lines the person will see, loads each panel off-screen to catch errors, and runs the tool calls you give in a throwaway sandbox (nothing it stores is kept; notifications and new tabs are skipped). Give url to run a tool against that page, opened in a background tab. Returns the results and the draft\'s recent log.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        tests: {
          type: 'array',
          items: {
            type: 'object',
            properties: { tool: { type: 'string', description: 'The tool name as in the manifest.' }, input: { type: 'object' }, url: { type: 'string', description: 'A page to run it on.' } },
            required: ['tool'],
            additionalProperties: false,
          },
        },
        playtest: {
          type: 'object',
          description:
            'Plays an app off-screen in the test sandbox and shows you frames: steps run in order. { wait: ms }, { key: "ArrowRight", holdMs }, { click: [x, y] }, { type: "text" }, { capture: "label" } (at most 8 captures; one is taken at the start and the end without any). Returns console errors, frame times, the states the app reported with atelier.test.ready, and the frames as images.',
          properties: {
            app: { type: 'string', description: 'The app id (default: the first app).' },
            width: { type: 'number' },
            height: { type: 'number' },
            steps: { type: 'array', items: { type: 'object' } },
          },
          additionalProperties: false,
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
    parse: test,
    enabled,
    async run(args, ctx) {
      if (!store.hasDraft(args.id)) return { content: `There is no draft called ${args.id}. Call create_pack first.`, isError: true }
      const outcome = await runDraftChecks(deps, args.id, { tests: args.tests, playtest: args.playtest, chatId: ctx.chatId, companionId: ctx.companionId, signal: ctx.signal })
      const run = deps.studio?.checked(args.id, outcome, 'companion') ?? null
      // BS-09: the pictures it took, in the chat under this step (read from the draft's kept run, not carried in the log).
      if (run && outcome.images.length > 0) {
        const name = store.draft(args.id).manifest?.name ?? args.id
        const app = typeof outcome.playtest?.app === 'string' ? (store.draft(args.id).manifest?.contributes.apps?.find((a) => a.id === outcome.playtest?.app)?.name ?? outcome.playtest.app) : null
        ctx.emit({ type: 'pack-tested', id: randomUUID(), packId: args.id, name, run, ok: outcome.ok && outcome.problems.length === 0, app, count: outcome.images.length })
      }
      if (outcome.problems.length > 0) return { content: json({ ok: false, problems: outcome.problems, ...handEdits(args.id) }), isError: true }
      return {
        content: json({
          ok: outcome.ok,
          problems: [],
          permissions: outcome.permissions.map(lineText),
          tools: outcome.tools,
          panels: outcome.panels,
          results: outcome.results,
          ...(outcome.playtest ? { playtest: outcome.playtest } : {}),
          ...(outcome.worlds ? { worlds: outcome.worlds } : {}),
          log: outcome.log,
          ...handEdits(args.id),
          next: outcome.ok ? (outcome.images.length > 0 ? 'Look at the images: if it looks (and plays) the way the person asked, call propose_pack.' : 'If it does what the person asked, call propose_pack.') : 'Fix what failed, then run test_pack again.',
        }),
        ...(outcome.images.length > 0 ? { images: outcome.images.map((i) => ({ mediaType: i.mediaType, data: i.data })) } : {}),
      }
    },
  } satisfies ClientTool<z.infer<typeof test>>)

  const propose = z.object({ id, note: z.string().trim().max(1_000).default('') }).strict()
  registerClientTool({
    name: 'propose_pack',
    group: 'packs',
    description: 'Puts a card in the chat for the person to review a draft pack (its permissions in plain words, its code) and install it. Run test_pack first: a draft with problems can\'t be proposed. You can\'t install it yourself.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, note: { type: 'string', description: 'One or two sentences for the person.' } }, required: ['id'], additionalProperties: false },
    parse: propose,
    enabled,
    async run(args, ctx) {
      if (!store.hasDraft(args.id)) return { content: `There is no draft called ${args.id}.`, isError: true }
      const draft = store.draft(args.id)
      if (!draft.manifest || draft.problems.length > 0) return { content: json({ ok: false, problems: draft.problems }), isError: true }
      const m = draft.manifest
      ctx.emit({ type: 'pack-proposed', id: randomUUID(), packId: m.id, name: m.name, version: m.version, note: args.note, permissions: describePackPermissions(m) })
      return { content: json({ ok: true, note: 'The card is in the chat. The person reviews and installs it there; you can keep changing the draft until then.' }) }
    },
  } satisfies ClientTool<z.infer<typeof propose>>)

  const list = z.object({}).strict()
  registerClientTool({
    name: 'list_packs',
    group: 'packs',
    description: 'Lists the installed packs (on or off, with their tools as you see them and any problems) and the drafts.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    parse: list,
    enabled,
    async run() {
      return {
        content: json({
          installed: store.all().map((p) => ({
            id: p.manifest.id,
            name: p.manifest.name,
            version: p.manifest.version,
            on: p.entry.enabled,
            comesWithAtelier: p.firstParty,
            tools: (p.manifest.contributes.tools ?? []).map((t) => packToolName(p.manifest.id, t.name)),
            problems: [...p.problems, ...runtime.problems(p.manifest.id)],
          })),
          drafts: store.drafts().map((d) => ({ id: d.id, name: d.manifest?.name ?? d.id, version: d.manifest?.version ?? null, problems: d.problems.length })),
        }),
      }
    },
  } satisfies ClientTool<z.infer<typeof list>>)
}
