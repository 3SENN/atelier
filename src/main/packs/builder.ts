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
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { BrowserWindow, session as electronSession, type WebContents } from 'electron'
import { z } from 'zod'
import { designFindingsOut, designSnapshotScript, lintAppSource, lintRenderedPage, mergeDesignFindings, usesTailwind, type AppSource, type DesignContext, type DesignFinding, type DesignSnapshot } from '@shared/appDesign'
import { PANEL_WIDTH } from '@shared/ipc'
import { APP_PACK_LIMITS, KIT_MAJORS, PACK_ID_PATTERN, PACK_MANIFEST_FILE, describePackPermissions, manifestAppRoots, packAppEntryPath, packToolName, packUrl, type PackApp, type PackManifest, type PackPermissionLine } from '@shared/packs'
import { isFlagOn } from '@shared/flags'
import { looksLikeText } from '@shared/lineDiff'
import { CLIENT_TOOL_IMAGES_MAX, registerClientTool, type ClientTool, type ToolSetup } from '../agent/tools/registry'
import { cdp } from '../cdp'
import type { AppContext } from '../features/types'
import { mainT } from '../i18n/mainT'
import { compileProblems, type PackFileLookup } from './compile'
import { linkLogLines } from './links'
import { validatePack, type PackFiles } from './manifest'
import { pageStepScript, type PageAction, type PageAnswer, type PageTarget } from './playPage'
import { SEARCH_LIMITS, searchLines } from './searchFiles'
import { checkWorldFile } from './worlds'
import type { PacksRuntime } from './runtime'
import { GUIDE_PARTS_LINE } from './buildGuides'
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
  /** Holds the running draft's reload while several files are written (write_pack_files); the release lets it reload once they settle. */
  holdReload?(id: string): () => void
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
  /** How many of `images` are the played app's frames (they come first; panels and world stills follow). */
  played?: number
  /** Which image is the app's picture for the chat's cards (its light view); the last played frame without one. */
  still?: number
  /** Compile problems in the draft's TypeScript, JSX and Tailwind CSS, as "file:line: message". */
  compile?: string[]
  /** What the design check found in the rendered app and panels and in the draft's own CSS. */
  design?: DesignFinding[]
  /** Links the run clicked or opened: "would open <url>" (nothing opens in a test), or why one was refused (links.ts). */
  links?: string[]
}

const id = z.string().regex(PACK_ID_PATTERN)
/** create_pack's pointer to the build guide: the guide itself came once, with Creator mode (BUILD_CONTEXT), so the result doesn't repeat it. */
const GUIDE_POINTER = `The build guide came with Creator mode, earlier in this chat. ${GUIDE_PARTS_LINE}`
/** The builder tools are on in Creator chats only (docs/apps.md › Creator mode); creator_mode turns a chat into one. */
const enabled = (setup: ToolSetup): boolean => !setup.private && !setup.routine && setup.creator === true && isFlagOn(setup.flags, 'pack-builder')
const json = (value: unknown): string => JSON.stringify(value, null, 2)
const lineText = (l: PackPermissionLine): string => `[${l.level}] ${mainT(l.key, l.vars)}`

const PANEL_SETTLE_MS = 1_500
const PAGE_LOAD_MS = 15_000
/** A panel's picture: the side panel's usual width, and a window's height. */
const PANEL_SIZE = { width: PANEL_WIDTH.default, height: 720 }
/** At most this many panels get a picture in one check. */
const PANEL_SHOTS = 2
/** What one test_pack shows the model (the registry keeps no more). */
const PICTURES = CLIENT_TOOL_IMAGES_MAX
/** Time for a theme switch or a new width to settle before a picture. */
const VIEW_SETTLE_MS = 450
const SNAPSHOT_MS = 4_000
/** How long switching a page to light or dark may take before the run goes on without it. */
const SCHEME_MS = 3_000

type Shot = { label: string; mediaType: 'image/jpeg'; data: string }

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** The design check's look at a rendered page, or null when the page didn't answer. */
async function snapshot(wc: WebContents): Promise<DesignSnapshot | null> {
  if (wc.isDestroyed()) return null
  try {
    return ((await Promise.race([wc.executeJavaScript(designSnapshotScript()), sleep(SNAPSHOT_MS).then(() => null)])) as DesignSnapshot | null) ?? null
  } catch {
    return null
  }
}

/**
 * Shows a page in light or dark (prefers-color-scheme), through the page's debugger; false when it can't. The page's
 * renderer answers the command, so a page whose script never yields (a game stuck in a loop) gets a few seconds.
 */
async function emulateScheme(wc: WebContents, value: 'light' | 'dark'): Promise<boolean> {
  try {
    const answered = await Promise.race([cdp.send(wc, 'Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] }).then(() => true), sleep(SCHEME_MS).then(() => false)])
    if (!answered) return false
    await sleep(VIEW_SETTLE_MS)
    return true
  } catch {
    return false
  }
}

/** A panel's design findings say which panel they're in. */
const inPanel = (panel: string, findings: DesignFinding[]): DesignFinding[] => findings.map((f) => ({ ...f, where: `panel ${panel}${f.where ? `: ${f.where}` : ''}` }))

/**
 * Loads each panel off-screen in the draft's test sandbox at a side panel's
 * width: what went wrong, a picture of the first few in light, and what the
 * design check found in them.
 */
async function checkPanels(runtime: PacksRuntime, packId: string, manifest: PackManifest, o: { shots: number }): Promise<{ report: Array<{ panel: string; ok: boolean; errors: string[] }>; images: Shot[]; design: DesignFinding[] }> {
  const report: Array<{ panel: string; ok: boolean; errors: string[] }> = []
  const images: Shot[] = []
  const design: DesignFinding[] = []
  for (const panel of manifest.contributes.panels ?? []) {
    const errors: string[] = []
    const win = new BrowserWindow({ show: false, ...PANEL_SIZE, useContentSize: true, webPreferences: { ...runtime.sandbox.viewPreferences(packId, 'test'), offscreen: true } })
    runtime.sandbox.harden(win.webContents, packId)
    win.webContents.setAudioMuted(true)
    win.webContents.on('console-message', (event) => {
      if (event.level === 'error') errors.push(event.message.slice(0, 500))
    })
    let release: (() => void) | null = null
    try {
      await Promise.race([win.loadURL(packUrl(packId, panel.html)), new Promise((_, reject) => setTimeout(() => reject(new Error('did not load in time')), PAGE_LOAD_MS))])
      await sleep(PANEL_SETTLE_MS)
      const wc = win.webContents
      try {
        release = cdp.acquire(wc)
        await emulateScheme(wc, 'light')
      } catch {
        release = null
      }
      if (images.length < o.shots && !wc.isDestroyed()) {
        const image = await wc.capturePage()
        if (!image.isEmpty()) images.push({ label: `panel ${panel.id}`, mediaType: 'image/jpeg', data: image.resize({ width: PANEL_SIZE.width }).toJPEG(78).toString('base64') })
      }
      const snap = await snapshot(wc)
      if (snap) design.push(...inPanel(panel.id, lintRenderedPage({ light: snap })))
    } catch (err) {
      errors.push(`Load failed: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      release?.()
      if (!win.isDestroyed()) win.destroy()
    }
    report.push({ panel: panel.id, ok: errors.length === 0, errors: errors.slice(0, 10) })
  }
  return { report, images, design }
}

/** What a step points at: its visible words (a string), or a CSS selector. */
type StepTarget = string | { text: string } | { selector: string }

type PlayStep =
  | { wait: number }
  | { key: string; holdMs?: number }
  | { click: [number, number] | StepTarget }
  | { hover: [number, number] | StepTarget }
  | { scroll: { y: number } | { to: string } }
  | { type: string }
  | { capture: string }

/** The pictures a run ends with: the app in light and dark at the size it played at, and at a phone's width. */
export const PLAY_VIEWS = ['light', 'dark', 'phone'] as const
export type PlayView = (typeof PLAY_VIEWS)[number]
const PHONE = { width: 390, height: 844 }
/** Frames are at most this wide; a click's [x, y] is in their pixels. */
const FRAME_WIDTH = 960

const stepTarget = z.union([z.string().trim().min(1).max(200), z.object({ text: z.string().trim().min(1).max(200) }).strict(), z.object({ selector: z.string().trim().min(1).max(500) }).strict()])
const stepPoint = z.tuple([z.number().min(0).max(4000), z.number().min(0).max(4000)])

/** One playtest step as a companion writes it. */
export const PLAY_STEP = z.union([
  z.object({ wait: z.number().int().min(0).max(10_000) }).strict(),
  z.object({ key: z.string().min(1).max(20), holdMs: z.number().int().min(0).max(5_000).optional() }).strict(),
  z.object({ click: z.union([stepPoint, stepTarget]) }).strict(),
  z.object({ hover: z.union([stepPoint, stepTarget]) }).strict(),
  z.object({ scroll: z.union([z.object({ y: z.number().int().min(-100_000).max(100_000) }).strict(), z.object({ to: z.string().trim().min(1).max(500) }).strict()]) }).strict(),
  z.object({ type: z.string().max(500) }).strict(),
  z.object({ capture: z.string().max(60) }).strict(),
])

/** A step's target as the page looks for it: words, or a selector. */
export function pageTarget(target: StepTarget): PageTarget {
  return typeof target === 'string' ? { text: target } : target
}

/** A step in a few words, for what a run reports. */
export function describeStep(s: PlayStep): string {
  const what = (t: [number, number] | StepTarget): string => (Array.isArray(t) ? `[${t[0]}, ${t[1]}]` : typeof t === 'string' ? `"${t}"` : 'text' in t ? `"${t.text}"` : t.selector)
  if ('wait' in s) return `wait ${s.wait} ms`
  if ('key' in s) return `key ${s.key}`
  if ('click' in s) return `click ${what(s.click)}`
  if ('hover' in s) return `hover ${what(s.hover)}`
  if ('scroll' in s) return 'y' in s.scroll ? `scroll ${s.scroll.y}` : `scroll to ${s.scroll.to}`
  if ('type' in s) return `type "${s.type.length > 30 ? `${s.type.slice(0, 29)}…` : s.type}"`
  return `capture "${s.capture}"`
}

/** Electron's key codes for the names a companion writes. */
function keyCode(key: string): string {
  const named: Record<string, string> = { arrowleft: 'Left', arrowright: 'Right', arrowup: 'Up', arrowdown: 'Down', enter: 'Enter', escape: 'Escape', esc: 'Escape', space: 'Space', ' ': 'Space', tab: 'Tab', backspace: 'Backspace' }
  return named[key.toLowerCase()] ?? key
}

/** Runs a step's part in the page (playPage.ts), with a time limit. */
async function inPage(wc: WebContents, action: PageAction): Promise<PageAnswer> {
  try {
    return ((await Promise.race([wc.executeJavaScript(pageStepScript(action)), sleep(5_000).then(() => null)])) as PageAnswer | null) ?? { ok: false, error: 'the page did not answer in time' }
  } catch (err) {
    return { ok: false, error: `the page could not run it: ${err instanceof Error ? err.message : String(err)}` }
  }
}

/** Runs one step (not a capture): an error when it can't be done, saying what the page shows; a note when it did something worth knowing. */
async function runStep(wc: WebContents, s: Exclude<PlayStep, { capture: string }>, scale: number): Promise<{ error?: string; note?: string }> {
  if ('wait' in s) {
    await sleep(s.wait)
    return {}
  }
  if ('key' in s) {
    const code = keyCode(s.key)
    wc.sendInputEvent({ type: 'keyDown', keyCode: code })
    // The character is what types a letter, and for Enter what submits a form or presses a focused button.
    if (code.length === 1) wc.sendInputEvent({ type: 'char', keyCode: code })
    else if (code === 'Enter' || code === 'Return') wc.sendInputEvent({ type: 'char', keyCode: '\r' })
    else if (code === 'Space') wc.sendInputEvent({ type: 'char', keyCode: ' ' })
    await sleep(s.holdMs ?? 60)
    wc.sendInputEvent({ type: 'keyUp', keyCode: code })
    return {}
  }
  if ('type' in s) {
    const focus = await inPage(wc, { do: 'focused' })
    if (!focus.ok) return { error: focus.error }
    await wc.insertText(s.type)
    return {}
  }
  if ('scroll' in s) {
    const done = 'y' in s.scroll ? await inPage(wc, { do: 'scroll', y: s.scroll.y }) : await inPage(wc, { do: 'find', target: { selector: s.scroll.to, orText: true }, why: 'scroll' })
    await sleep(120)
    return done.ok ? (done.note ? { note: done.note } : {}) : { error: done.error }
  }
  const click = 'click' in s
  const target = click ? s.click : s.hover
  let x: number
  let y: number
  let note: string | undefined
  if (Array.isArray(target)) {
    // The frames are smaller than the page: a point in them is scaled up to the page's.
    x = Math.round(target[0] * scale)
    y = Math.round(target[1] * scale)
  } else {
    const hit = await inPage(wc, { do: 'find', target: pageTarget(target), why: click ? 'click' : 'hover' })
    if (!hit.ok) return { error: hit.error }
    x = hit.x ?? 0
    y = hit.y ?? 0
    note = hit.note
  }
  wc.sendInputEvent({ type: 'mouseMove', x, y })
  if (click) {
    wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
    wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
  }
  await sleep(click ? 50 : 150)
  return note ? { note } : {}
}

const PLAY_CAPTURES = 8
/** write_pack_files' files and edit_pack_file's edits in one call. */
const WRITE_MANY_MAX = 40
const EDITS_MAX = 50
const PLAY_SETTLE_MS = 1_200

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

/** How a playtest runs: the app, its size, the steps, the views it ends with. */
export interface PlaytestOptions {
  app?: string
  width?: number
  height?: number
  steps?: PlayStep[]
}

/**
 * test_pack's playtest (docs/apps.md › Companions as builders): an app played
 * off-screen in the draft's test sandbox, with the frames a companion looks
 * at, its console errors, its frame times and what it reported with
 * atelier.test.ready. The run ends with views: light and dark at its size,
 * and a phone's width; the design check reads the page in each. The sandbox
 * is the test one: nothing it stores is kept.
 */
async function playtest(
  runtime: PacksRuntime,
  packId: string,
  manifest: PackManifest,
  o: PlaytestOptions & { views: readonly PlayView[]; room: number; design: DesignContext },
  signal: AbortSignal,
): Promise<{ report: Record<string, unknown> & { ok: boolean }; images: Shot[]; still: number; design: DesignFinding[] }> {
  const app = (manifest.contributes.apps ?? []).find((a) => !o.app || a.id === o.app)
  if (!app) return { report: { ok: false, error: o.app ? `There is no app called ${o.app}.` : 'This draft has no app to play.' }, images: [], still: 0, design: [] }
  const width = o.width ?? 1280
  const height = o.height ?? 720
  // Frames of a wide page are scaled down; a click's [x, y] is in the frames' pixels and scaled back up.
  const frameWidth = Math.min(width, FRAME_WIDTH)
  const scale = width / frameWidth
  const errors: string[] = []
  const shots: Shot[] = []
  const labels = new Set<string>()
  const win = new BrowserWindow({ show: false, width, height, useContentSize: true, webPreferences: { ...runtime.sandbox.viewPreferences(packId, 'test'), offscreen: true } })
  runtime.sandbox.harden(win.webContents, packId)
  win.webContents.setAudioMuted(true)
  win.webContents.setFrameRate(60)
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error' && errors.length < 20) errors.push(event.message.slice(0, 500))
  })
  win.webContents.on('render-process-gone', () => errors.push('The app’s page crashed.'))
  const wc = win.webContents
  const capture = async (label: string, wide = frameWidth): Promise<boolean> => {
    if (wc.isDestroyed()) return false
    const image = await wc.capturePage()
    if (image.isEmpty()) return false
    let name = label
    for (let n = 2; labels.has(name); n++) name = `${label} (${n})`
    labels.add(name)
    shots.push({ label: name, mediaType: 'image/jpeg', data: image.resize({ width: wide }).toJPEG(78).toString('base64') })
    return true
  }
  // Step captures share the call's pictures with the views, the panels and the worlds.
  const stepRoom = Math.min(PLAY_CAPTURES, o.room)
  let stepShots = 0
  let skipped = 0
  const stepCapture = async (label: string): Promise<void> => {
    if (stepShots >= stepRoom) skipped++
    else if (await capture(label)) stepShots++
  }
  const wcId = wc.id
  const steps = o.steps ?? []
  const explicit = steps.some((s) => 'capture' in s)
  const notes: string[] = []
  let failed: { step: number; did: string; error: string } | null = null
  let frames: { average: number; p95: number; count: number } | null = null
  let design: DesignFinding[] = []
  let loaded = true
  // Any throw (an app that closes its own window mid-run, a crash) becomes part of the report; cleanup always runs.
  try {
    try {
      await Promise.race([win.loadURL(packUrl(packId, packAppEntryPath(app))), sleep(PAGE_LOAD_MS).then(() => Promise.reject(new Error('did not load in time')))])
      await sleep(PLAY_SETTLE_MS)
    } catch (err) {
      loaded = false
      errors.push(`Load failed: ${err instanceof Error ? err.message : String(err)}`)
    }
    await playAndLook()
  } catch (err) {
    errors.push(`The test stopped: ${err instanceof Error ? err.message : String(err)}`)
  }
  const state = runtime.testStates.get(wcId) ?? null
  runtime.testStates.delete(wcId)
  if (!win.isDestroyed()) win.destroy()
  /** The steps, the frame timing and the views with their design check, on the loaded page. */
  async function playAndLook(): Promise<void> {
    if (loaded) {
      if (!explicit && steps.length > 0) await stepCapture('start')
      for (const [i, s] of steps.entries()) {
        if (signal.aborted || wc.isDestroyed()) break
        if ('capture' in s) {
          await stepCapture(s.capture)
          continue
        }
        const done = await runStep(wc, s, scale)
        if (done.note) notes.push(`step ${i + 1} (${describeStep(s)}): ${done.note}`)
        if (done.error) {
          // The rest would play on a screen the companion didn't expect: the views show where it stopped.
          failed = { step: i + 1, did: describeStep(s), error: done.error }
          break
        }
      }
    }
    if (loaded && !wc.isDestroyed()) {
      // Frame times measured in the page: sixty frames, average and the slow end.
      frames = (await Promise.race([
        wc.executeJavaScript('new Promise((resolve) => { const t = []; let last = performance.now(); const tick = (now) => { t.push(now - last); last = now; if (t.length < 60) requestAnimationFrame(tick); else { const s = [...t].sort((a, b) => a - b); resolve({ average: Math.round((t.reduce((a, b) => a + b, 0) / t.length) * 10) / 10, p95: Math.round(s[Math.floor(s.length * 0.95)] * 10) / 10, count: t.length }) } }; requestAnimationFrame(tick) })'),
        sleep(4_000).then(() => null),
      ])) as typeof frames
      // The views, and the design check's look at each: light, dark, then a phone's width.
      let release: (() => void) | null = null
      try {
        release = cdp.acquire(wc)
      } catch {
        release = null
      }
      try {
        const themed = release ? await emulateScheme(wc, 'light') : false
        if (o.views.includes('light')) await capture(themed ? 'light' : 'end')
        const light = await snapshot(wc)
        let dark: DesignSnapshot | null = null
        if (themed && (await emulateScheme(wc, 'dark'))) {
          if (o.views.includes('dark')) await capture('dark')
          dark = await snapshot(wc)
        }
        let phone: DesignSnapshot | null = null
        if (o.views.includes('phone') && !win.isDestroyed()) {
          if (themed) await emulateScheme(wc, 'light')
          win.setContentSize(PHONE.width, PHONE.height)
          await sleep(VIEW_SETTLE_MS)
          await capture(`phone ${PHONE.width}×${PHONE.height}`, PHONE.width)
          phone = await snapshot(wc)
        }
        if (light) design = lintRenderedPage({ light, dark, phone }, o.design)
      } finally {
        release?.()
      }
    }
  }
  // The cards' picture (a proposal, the Studio): the light view; without one, a frame at the app's own size
  // (a step's capture, then dark), and the phone's only when it's all there is: cut to a card, it showed a zoomed strip.
  const phoneView = `phone ${PHONE.width}×${PHONE.height}`
  const first = (pick: (label: string) => boolean): number => shots.findIndex((s) => pick(s.label))
  const stillAt = [first((l) => l === 'light' || l === 'end'), first((l) => l !== 'dark' && !l.startsWith(phoneView)), first((l) => l === 'dark')].find((i) => i >= 0)
  const report = {
    ok: loaded && errors.length === 0 && failed === null,
    app: app.id,
    size: [width, height],
    pictures: `Frames of the app at this size are ${frameWidth}×${Math.round(height / scale)} px; a click: [x, y] is in their pixels.`,
    errors,
    frames,
    state,
    captures: shots.map((c, i) => `image ${i + 1}: ${c.label}`),
    ...(failed ? { failedStep: failed } : {}),
    ...(notes.length > 0 ? { notes: notes.slice(0, 10) } : {}),
    ...(skipped > 0 ? { skipped: `${skipped} capture${skipped === 1 ? ' was' : 's were'} left out: one call shows ${PICTURES} pictures, the views and panels included. Ask for fewer views (views: ["light"]) to keep more.` } : {}),
    ...(state === null ? { hint: 'The app never called atelier.test.ready(state); report its state there so the playtest can see what happened.' } : {}),
  }
  return { report, images: shots, still: stillAt ?? Math.max(0, shots.length - 1), design }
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

/** Files Atelier compiles when it serves a React app: their problems show when they're written and in every check. */
const COMPILED = /\.(?:tsx?|mts|jsx|css)$/i

/**
 * A written file's compile problems ("src/App.tsx:12: …"), none for other files or when the compiler
 * can't say. Given the draft's files, its local imports are checked as well: a path that names no
 * file, a name the file doesn't export.
 */
export function compileCheck(path: string, data: string | Buffer, files?: PackFileLookup): string[] {
  if (!COMPILED.test(path)) return []
  if (typeof data !== 'string' && !looksLikeText(data)) return []
  try {
    return compileProblems(path, typeof data === 'string' ? data : data.toString('utf8'), files).slice(0, 10)
  } catch {
    return []
  }
}

/** The app folder a file of a pack sits in, by the manifest's app roots (the longest that holds it). */
function appRootFor(path: string, roots: readonly string[]): string | undefined {
  return [...roots].sort((a, b) => b.length - a.length).find((root) => path.startsWith(`${root}/`))
}

/** A draft's files as the write checks see them: on disk, read only when a check asks. */
export function draftLookup(store: Pick<PackStore, 'draftDir' | 'readDraftBytes'>, id: string, path: string): PackFileLookup {
  const dir = store.draftDir(id)
  let roots: string[] = []
  try {
    roots = manifestAppRoots(JSON.parse(store.readDraftBytes(id, PACK_MANIFEST_FILE)?.toString('utf8') ?? 'null'))
  } catch {
    // No manifest yet, or not JSON: "@/" falls back to the folder before src/.
  }
  const root = appRootFor(path, roots)
  return {
    exists: (p) => {
      try {
        return statSync(join(dir, ...p.split('/'))).isFile()
      } catch {
        return false
      }
    },
    read: (p) => store.readDraftBytes(id, p),
    ...(root !== undefined ? { root } : {}),
  }
}

/** A draft's files held in memory (the checks over a whole draft). */
function filesLookup(files: PackFiles, roots: readonly string[], path: string): PackFileLookup {
  const root = appRootFor(path, roots)
  return { exists: (p) => files.has(p), read: (p) => files.get(p) ?? null, ...(root !== undefined ? { root } : {}) }
}

/** What the design check reads of a draft's apps: their own pages and CSS, never vendored or minified copies. */
export function draftSource(files: PackFiles, roots: readonly string[]): AppSource {
  const source: AppSource = { pages: [], styles: [] }
  for (const [path, data] of files) {
    if (!roots.some((root) => path.startsWith(`${root}/`))) continue
    if (data.length > 512 * 1024 || /(?:^|\/)(?:vendor|node_modules|dist)\/|\.min\.(?:css|html?)$/i.test(path) || !looksLikeText(data)) continue
    if (/\.html?$/i.test(path)) source.pages.push({ path, html: data.toString('utf8') })
    else if (/\.css$/i.test(path)) source.styles.push({ path, css: data.toString('utf8') })
  }
  return source
}

/**
 * Checks a draft the way test_pack does (docs/packs.md › Companions as
 * builders), for the companion and for the Studio's Run checks: validation,
 * compiling, the permission lines, each panel loaded off-screen, a playtest
 * ending with its views, world stills, tool calls, all in the throwaway test
 * sandbox, and the design check over what rendered and the draft's own CSS.
 */
export async function runDraftChecks(
  deps: Pick<BuilderDeps, 'store' | 'runtime' | 'app'>,
  id: string,
  o: { tests?: Array<{ tool: string; input: Record<string, unknown>; url?: string }>; playtest?: PlaytestOptions; views?: readonly PlayView[]; chatId: string | null; companionId: string | null; signal: AbortSignal },
): Promise<DraftCheckOutcome> {
  const { store, runtime } = deps
  const empty: DraftCheckOutcome = { ok: false, problems: [], permissions: [], tools: [], panels: [], results: [], playtest: null, worlds: null, log: [], images: [] }
  const draft = store.draft(id)
  const check = draft.files ? validatePack(draft.files) : null
  if (!draft.files || !check || !check.ok) return { ...empty, problems: check && !check.ok ? check.problems : draft.problems.length > 0 ? draft.problems : ['The draft could not be read.'] }
  const manifest = check.pack.manifest
  const files = draft.files
  const compile: string[] = []
  const roots = (manifest.contributes.apps ?? []).map((a) => a.root)
  for (const [path, data] of files) {
    if (compile.length >= 30) break
    compile.push(...compileCheck(path, data, filesLookup(files, roots, path)))
  }
  const source = draftSource(files, (manifest.contributes.apps ?? []).map((a) => a.root))
  const react = (manifest.contributes.apps ?? []).some((a) => String(a.build) === 'react')
  const tailwind = source.styles.some((s) => usesTailwind(s.css))
  // One call shows PICTURES pictures: the views and panel pictures first, step captures in the room left.
  const views = o.views ?? PLAY_VIEWS
  const panelShots = views.length > 0 ? Math.min(manifest.contributes.panels?.length ?? 0, PANEL_SHOTS) : 0
  const worldShots = Math.min(manifest.contributes.worlds?.length ?? 0, 2)
  const room = Math.max(0, PICTURES - (o.playtest ? views.length : 0) - panelShots - worldShots)
  runtime.setTestRun(id, manifest, files)
  const startedAt = Date.now()
  try {
    const panels = await checkPanels(runtime, id, manifest, { shots: panelShots })
    const played = o.playtest ? (manifest.contributes.apps ?? []).find((a) => !o.playtest?.app || a.id === o.playtest.app) : undefined
    const design: DesignContext = { kitIcons: !!played && played.build !== 'bundled', react: !!played && String(played.build) === 'react', tailwind }
    const play = o.playtest ? await playtest(runtime, id, manifest, { ...o.playtest, views, room, design }, o.signal) : null
    const worlds = (manifest.contributes.worlds?.length ?? 0) > 0 ? await worldStills(runtime, id, manifest, files) : null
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
    const lines = store.logLines(id).filter((l) => l.at >= startedAt)
    const log = lines.slice(-30).map((l) => `${l.level} ${l.source}: ${l.message}`)
    const links = linkLogLines(lines.map((l) => l.message)).slice(-20)
    const playedImages = play?.images ?? []
    return {
      ok: panels.report.every((p) => p.ok) && results.every((r) => r.ok) && (!play || play.report.ok) && compile.length === 0,
      problems: [],
      permissions: describePackPermissions(manifest),
      tools: (manifest.contributes.tools ?? []).map((tool) => ({ name: tool.name, agentName: packToolName(id, tool.name) })),
      panels: panels.report,
      results,
      playtest: play?.report ?? null,
      worlds: worlds?.report ?? null,
      log,
      // The app's frames first, then the panels', then the worlds'.
      images: [...playedImages, ...panels.images, ...(worlds?.images ?? [])],
      played: playedImages.length,
      ...(playedImages.length > 0 ? { still: play?.still ?? playedImages.length - 1 } : {}),
      compile,
      design: mergeDesignFindings(play?.design ?? [], panels.design, lintAppSource(source, { react, tailwind })),
      ...(links.length > 0 ? { links } : {}),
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
  /** A write's compile problems, for its result: the app would throw them when it loads. */
  const compiled = (problems: string[]): { compile?: string[]; next?: string } => (problems.length > 0 ? { compile: problems, next: 'Fix the compile problems before you test: the app throws them when it loads.' } : {})

  const create = z.object({ id, name: z.string().trim().min(1).max(80), description: z.string().trim().min(1).max(500), starter: z.enum(STARTERS).optional() }).strict()
  registerClientTool({
    name: 'create_pack',
    group: 'packs',
    description:
      `Starts a draft ${BRAND_NAME} pack (apps, skills, routine templates, site tweaks, themes, companions, connectors, sandboxed panels, commands, page menu items and agent tools) in a folder you then fill with write_pack_files. Its result lists the draft's files and where the build guide's parts are. To change an installed pack, use its id: the draft starts from its files and replaces it when the person installs it. A pack's skills go to every companion; to give yourself a skill of your own, use draft_skill instead.`,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The pack id: 2 to 32 lowercase letters, digits and dashes.' },
        name: { type: 'string', description: 'A short name, up to 80 characters.' },
        description: { type: 'string', description: 'One or two sentences on what it does.' },
        starter: { type: 'string', enum: [...STARTERS], description: `Start an app from a working example, with a design.md brief to rewrite. React (TSX and Tailwind that ${BRAND_NAME} compiles): app (the default, and the one for an app with several sections: the shell with its sidebar and a page with a list, search, an add dialog with a form, sample data, its empty, loading and error states and storage; add a page per section), dashboard (one page: stats, a chart and a table that sorts, filters and pages), list-detail (a list beside the chosen item, stacked on a phone) or tool (input beside the result; it asks the model only when it’s an AI tool). Kit (plain JavaScript): kit-app (no framework, on ${BRAND_NAME} UI’s shell), game-3d (three.js with the person’s companion), game-2d (canvas), story (atelier.ai.session with a tool, and the companion’s lines), phone-controller (atelier.server on the Wi-Fi: phones scan a QR code and send motion and buttons over a socket) or sorter (atelier.ai.decide: typed quick decisions with probabilities, acting only when sure).` },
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
        return { content: json({ ok: true, id: args.id, startedFrom: `the installed ${installed.manifest.version}`, files: [...files.keys()], guide: GUIDE_POINTER }) }
      }
      if (args.starter) {
        const files = starterFiles(args.starter, { id: args.id, name: args.name, description: args.description, ...(deps.companionName(ctx.companionId) ? { builtBy: deps.companionName(ctx.companionId) as string } : {}) })
        // The next step names the starter's own brief and main file (a React starter's App.tsx, a kit one's main.js).
        const brief = [...files.keys()].find((path) => /(^|\/)design\.md$/.test(path))
        const main = ['app/src/App.tsx', 'app/main.js'].find((path) => files.has(path)) ?? "the app's files"
        store.writeDraft(args.id, files)
        store.setDraftChat(args.id, ctx.chatId)
        card()
        return {
          content: json({
            ok: true,
            id: args.id,
            starter: args.starter,
            files: [...files.keys()],
            guide: GUIDE_POINTER,
            next: `${brief ? `Rewrite ${brief} for what the person asked (the audience and the job, the mode, the brand and fonts, the density, the layout, the key screens and their states, sample data) and tell them the direction in two sentences. Then read` : 'Read'} ${main}, change it into what the person asked for (write_pack_files for several files at once), then test_pack with a playtest and look at the light, dark and phone pictures before you propose it.`,
          }),
        }
      }
      store.createDraft({ id: args.id, name: args.name, description: args.description, builtBy: deps.companionName(ctx.companionId) ?? undefined })
      // A new draft is this chat's, even when an earlier draft of the same id was another chat's.
      store.setDraftChat(args.id, ctx.chatId)
      card()
      return { content: json({ ok: true, id: args.id, files: [PACK_MANIFEST_FILE], guide: GUIDE_POINTER, next: 'Write the manifest and files with write_pack_files, then test_pack. For an app, a starter is quicker: see the apps part of the guide.' }) }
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
      return { content: json({ ok: true, path: args.path, bytes: typeof data === 'string' ? Buffer.byteLength(data) : data.length, ...compiled(compileCheck(args.path, data, draftLookup(store, args.id, args.path))), ...handEdits(args.id) }) }
    },
  } satisfies ClientTool<z.infer<typeof write>>)

  // Several files in one call: one step for the companion, one reload for the Studio, one change in the history.
  const writeMany = z
    .object({
      id,
      files: z
        .array(z.object({ path: z.string().min(1).max(400), content: z.string().max(Math.ceil((APP_PACK_LIMITS.fileBytes * 4) / 3) + 4), encoding: z.enum(['utf8', 'base64']).optional() }).strict())
        .min(1)
        .max(WRITE_MANY_MAX),
    })
    .strict()
  registerClientTool({
    name: 'write_pack_files',
    group: 'packs',
    description: `Writes several files of a draft pack in one call (up to ${WRITE_MANY_MAX}), each created or replaced as with write_pack_file: the way to lay out an app or make a change that spans files. The Studio reloads once, after the last. Before anything is written, every file is checked (base64, and files the person changed by hand that you haven't read again); a file that then fails is listed, and the others are still written. The result lists compile problems in TypeScript, JSX and Tailwind CSS files.`,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        files: {
          type: 'array',
          description: 'The files, written in this order (the manifest first if it is among them).',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'A relative path, such as "app/src/App.tsx".' },
              content: { type: 'string', description: 'The whole file: its text, or its bytes in base64 with encoding "base64".' },
              encoding: { type: 'string', enum: ['utf8', 'base64'] },
            },
            required: ['path', 'content'],
            additionalProperties: false,
          },
        },
      },
      required: ['id', 'files'],
      additionalProperties: false,
    },
    parse: writeMany,
    enabled,
    async run(args, ctx) {
      if (!store.hasDraft(args.id)) return { content: `There is no draft called ${args.id}. Call create_pack first.`, isError: true }
      const twice = args.files.map((f) => f.path).filter((p, i, all) => all.indexOf(p) !== i)
      if (twice.length > 0) return { content: `${[...new Set(twice)].join(', ')} ${twice.length === 1 ? 'is' : 'are'} in the list more than once: give each file once. Nothing was written.`, isError: true }
      const bad = args.files.filter((f) => f.encoding === 'base64' && !/^[A-Za-z0-9+/\r\n]*={0,2}\s*$/.test(f.content)).map((f) => f.path)
      if (bad.length > 0) return { content: `${bad.join(', ')} ${bad.length === 1 ? 'is' : 'are'} not base64: give the bytes in base64, or leave encoding out for text. Nothing was written.`, isError: true }
      const theirs = args.files.map((f) => f.path).filter((p) => deps.studio?.editedByHand(args.id, p))
      if (theirs.length > 0) return { content: `The person changed ${theirs.join(', ')} by hand in the Studio since you last read ${theirs.length === 1 ? 'it' : 'them'}. Read ${theirs.length === 1 ? 'it' : 'them'} again with read_pack_file, then make your change on top of theirs. Nothing was written.`, isError: true }
      const manifest = args.files.filter((f) => f.path === PACK_MANIFEST_FILE)
      const rest = args.files.filter((f) => f.path !== PACK_MANIFEST_FILE)
      // Kept before any is written (going back restores the manifest last by itself).
      for (const f of args.files) keep(args.id, f.path, ctx)
      const written: string[] = []
      const failed: Array<{ path: string; error: string }> = []
      const problems: string[] = []
      let bytes = 0
      const release = deps.studio?.holdReload?.(args.id)
      try {
        // Written with the manifest first: the paths an app's folder allows come from it.
        for (const f of [...manifest, ...rest]) {
          const data = f.encoding === 'base64' ? Buffer.from(f.content, 'base64') : f.content
          try {
            store.writeDraftFile(args.id, f.path, data)
            written.push(f.path)
            bytes += typeof data === 'string' ? Buffer.byteLength(data) : data.length
          } catch (err) {
            failed.push({ path: f.path, error: err instanceof Error ? err.message : String(err) })
          }
        }
      } finally {
        release?.()
      }
      // Checked once all are written, so an import of a file later in the list finds it.
      for (const f of [...manifest, ...rest]) {
        if (!written.includes(f.path)) continue
        problems.push(...compileCheck(f.path, f.encoding === 'base64' ? Buffer.from(f.content, 'base64') : f.content, draftLookup(store, args.id, f.path)))
      }
      return {
        content: json({ ok: failed.length === 0, written, bytes, ...(failed.length > 0 ? { failed } : {}), ...compiled(problems.slice(0, 30)), ...handEdits(args.id) }),
        ...(failed.length > 0 ? { isError: true } : {}),
      }
    },
  } satisfies ClientTool<z.infer<typeof writeMany>>)

  const change = z.object({ old: z.string().min(1).max(200_000), new: z.string().max(200_000), all: z.boolean().optional() }).strict()
  const edit = z
    .object({ id, path: z.string().min(1).max(400), old: z.string().min(1).max(200_000).optional(), new: z.string().max(200_000).optional(), all: z.boolean().optional(), edits: z.array(change).min(1).max(EDITS_MAX).optional() })
    .strict()
    .refine((a) => (a.edits ? a.old === undefined && a.new === undefined && a.all === undefined : a.old !== undefined && a.new !== undefined), { message: 'Give old and new for one change, or edits (a list of { old, new }) for several, not both.' })
  registerClientTool({
    name: 'edit_pack_file',
    group: 'packs',
    description: `Changes part of one text file in a draft: replaces the exact text \`old\` with \`new\`. \`old\` must appear exactly once (copy enough of the lines around it to make it unique), or set \`all\` to replace every place it appears. For several changes to one file, give \`edits\` (up to ${EDITS_MAX} of { old, new, all }) instead: they apply in order, each to the text the one before left, and if any can't apply nothing changes. Fails, saying why, when a text is not in the file. Prefer this to rewriting a whole file.`,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        path: { type: 'string' },
        old: { type: 'string', description: 'The exact text to replace, with its spacing and line breaks.' },
        new: { type: 'string', description: 'The text to put in its place; empty removes it.' },
        all: { type: 'boolean', description: 'Replace every place it appears.' },
        edits: {
          type: 'array',
          description: 'Several changes to this file, in order, instead of old and new.',
          items: { type: 'object', properties: { old: { type: 'string' }, new: { type: 'string' }, all: { type: 'boolean' } }, required: ['old', 'new'], additionalProperties: false },
        },
      },
      required: ['id', 'path'],
      additionalProperties: false,
    },
    parse: edit,
    enabled,
    async run(args, ctx) {
      if (!store.hasDraft(args.id)) return { content: `There is no draft called ${args.id}. Call create_pack first.`, isError: true }
      const data = store.readDraftBytes(args.id, args.path)
      if (!data) return { content: `${args.path} is not in ${args.id}. Use write_pack_file to make it.`, isError: true }
      const list = args.edits ?? [{ old: args.old as string, new: args.new as string, all: args.all }]
      let text = data.toString('utf8')
      let replaced = 0
      for (const [i, e] of list.entries()) {
        const which = list.length > 1 ? `Edit ${i + 1} of ${list.length}: ` : ''
        const nothing = list.length > 1 ? ' Nothing was changed.' : ''
        const count = text.split(e.old).length - 1
        if (count === 0) {
          // The usual slip is spacing or line endings: say so, and where the text's first line is if it is there.
          const first = e.old.split(/\r?\n/)[0]?.trim() ?? ''
          const near = first ? text.split(/\r?\n/).findIndex((l) => l.includes(first)) : -1
          return { content: `${which}That text is not in ${args.path}${i > 0 ? ' (after the edits before it)' : ''}${near >= 0 ? `; its first line is on line ${near + 1}, so check the spacing and line breaks after it` : ''}. Read the file again with read_pack_file and copy the text exactly.${nothing}`, isError: true }
        }
        if (count > 1 && !e.all) return { content: `${which}That text appears ${count} times in ${args.path}. Add lines around it so it appears once, or set all to replace every place.${nothing}`, isError: true }
        if (e.old === e.new) return { content: `${which}old and new are the same: nothing would change.${nothing}`, isError: true }
        text = e.all ? text.split(e.old).join(e.new) : text.replace(e.old, () => e.new)
        replaced += e.all ? count : 1
      }
      keep(args.id, args.path, ctx)
      store.writeDraftFile(args.id, args.path, text)
      return { content: json({ ok: true, path: args.path, replaced, ...compiled(compileCheck(args.path, text, draftLookup(store, args.id, args.path))), ...handEdits(args.id) }) }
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
      'Reads one file of a draft, or of an installed pack when there is no draft with that id. An empty path lists the files. Give offset (the first line, from 1) and limit to read part of a long file: lines then come numbered. A file too long for one read comes in parts, and the result says where the next part starts.',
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

  const test = z
    .object({
      id,
      tests: z.array(z.object({ tool: z.string().min(1).max(24), input: z.record(z.string(), z.unknown()).default({}), url: z.string().max(4096).optional() }).strict()).max(10).optional(),
      playtest: z
        .object({
          app: z.string().max(32).optional(),
          width: z.number().int().min(320).max(1920).optional(),
          height: z.number().int().min(240).max(1200).optional(),
          steps: z.array(PLAY_STEP).max(40).optional(),
        })
        .strict()
        .optional(),
      views: z.array(z.enum(PLAY_VIEWS)).max(PLAY_VIEWS.length).optional(),
    })
    .strict()
  registerClientTool({
    name: 'test_pack',
    group: 'packs',
    description:
      "Checks a draft pack: validates the manifest and files (every problem is listed with where it is), compiles its TypeScript, JSX and Tailwind CSS, shows the permission lines the person will see, loads each panel off-screen (with a picture of it) to catch errors, and runs the tool calls you give in a throwaway sandbox (nothing it stores is kept; notifications and new tabs are skipped, and links lists each link that would open, \"would open <url>\", or why it couldn't). Give url to run a tool against that page, opened in a background tab. Returns the results, the design problems found in the rendered app and panels (each with where it is and the fix), and the draft's recent log. One call shows at most 8 pictures; pictures lists what each is.",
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
            'Plays an app off-screen in the test sandbox and shows you frames. Steps run in order: { wait: ms }; { key: "ArrowRight", holdMs }; { click: "Add habit" } (a button, link, tab, label or field by its visible words), { click: { selector: "#save" } } or { click: [x, y] } (x and y are pixels of the frames you get back, which are at most 960 px wide: the result says their size); { hover: same forms }; { scroll: { y: 600 } } (down by that many pixels, negative goes up) or { scroll: { to: "#footer" } }; { type: "text" } (into the field that has focus: click it first); { capture: "label" }. Without captures, one is taken at the start. A step that can\'t be done stops the run and says what the page shows instead. The run ends with the views. Returns console errors, frame times, the states the app reported with atelier.test.ready, and the frames as images.',
          properties: {
            app: { type: 'string', description: 'The app id (default: the first app).' },
            width: { type: 'number', description: 'The window, 1280 by default.' },
            height: { type: 'number', description: 'The window, 720 by default.' },
            steps: { type: 'array', items: { type: 'object' } },
          },
          additionalProperties: false,
        },
        views: {
          type: 'array',
          items: { type: 'string', enum: [...PLAY_VIEWS] },
          description: 'The pictures a playtest ends with: "light" and "dark" at its size, "phone" at 390×844. All three by default; ask for fewer to save tokens, or [] for none (then panels get no picture either). Step captures come on top, within the 8.',
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
    parse: test,
    enabled,
    async run(args, ctx) {
      if (!store.hasDraft(args.id)) return { content: `There is no draft called ${args.id}. Call create_pack first.`, isError: true }
      const outcome = await runDraftChecks(deps, args.id, { tests: args.tests, playtest: args.playtest, views: args.views, chatId: ctx.chatId, companionId: ctx.companionId, signal: ctx.signal })
      const run = deps.studio?.checked(args.id, outcome, 'companion') ?? null
      // BS-09: the pictures it took, in the chat under this step (read from the draft's kept run, not carried in the log).
      if (run && outcome.images.length > 0) {
        const name = store.draft(args.id).manifest?.name ?? args.id
        const app = typeof outcome.playtest?.app === 'string' ? (store.draft(args.id).manifest?.contributes.apps?.find((a) => a.id === outcome.playtest?.app)?.name ?? outcome.playtest.app) : null
        ctx.emit({ type: 'pack-tested', id: randomUUID(), packId: args.id, name, run, ok: outcome.ok && outcome.problems.length === 0, app, count: outcome.images.length })
      }
      if (outcome.problems.length > 0) return { content: json({ ok: false, problems: outcome.problems, ...handEdits(args.id) }), isError: true }
      const compile = outcome.compile ?? []
      const design = outcome.design ?? []
      const fixDesign = design.some((f) => !f.hint)
      const images = outcome.images.slice(0, PICTURES)
      return {
        content: json({
          ok: outcome.ok,
          problems: [],
          ...(compile.length > 0 ? { compile } : {}),
          permissions: outcome.permissions.map(lineText),
          tools: outcome.tools,
          panels: outcome.panels,
          results: outcome.results,
          ...(outcome.playtest ? { playtest: outcome.playtest } : {}),
          ...(outcome.worlds ? { worlds: outcome.worlds } : {}),
          // Links (links.ts): nothing opens in a test, so the companion checks its links here.
          ...(outcome.links?.length ? { links: outcome.links } : {}),
          ...(design.length > 0 ? { design: designFindingsOut(design) } : {}),
          ...(images.length > 0 ? { pictures: images.map((i, n) => `image ${n + 1}: ${i.label}`) } : {}),
          log: outcome.log,
          ...handEdits(args.id),
          next: !outcome.ok
            ? compile.length > 0
              ? 'Fix the compile problems and what failed, then run test_pack again.'
              : 'Fix what failed, then run test_pack again.'
            : fixDesign
              ? 'Fix the design problems (and anything off in the pictures), then run test_pack again before propose_pack.'
              : images.length > 0
                ? 'Look at the images: if it looks (and plays) the way the person asked, call propose_pack.'
                : 'If it does what the person asked, call propose_pack.',
        }),
        ...(images.length > 0 ? { images: images.map((i) => ({ mediaType: i.mediaType, data: i.data })) } : {}),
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
