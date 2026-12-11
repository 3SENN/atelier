/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The Studio in main (docs/studio.md): a draft running beside its Creator
// chat, reloading once its files have settled (a React app's pages take a
// change in place when they can: hot updates), with its files, its history and
// its checks. A draft runs with the test's limits (the 'draft' mode); a draft
// with problems keeps running the last version that had none. Edits by hand
// are changes in the history like a companion's, and the companion hears of
// them on its next turn.
import { existsSync, watch, type FSWatcher } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { looksLikeText } from '@shared/lineDiff'
import { APP_PACK_LIMITS, PACK_FORMAT, PACK_ID_PATTERN, PACK_MANIFEST_FILE, PACK_MANIFEST_VERSION, NO_PACK_PERMISSIONS, type PackManifest } from '@shared/packs'
import { createHash } from 'node:crypto'
import { contentValueProblem, type PackContentValue } from '@shared/packContent'
import { STUDIO_LIMITS, type StudioChangeAuthor, type StudioCheck, type StudioDraftView, type StudioFile, type StudioFileEntry, type StudioRun } from '@shared/studio'
import type { AppContext } from '../features/types'
import { log } from '../log'
import { mainT } from '../i18n/mainT'
import type { BuilderStudio, DraftCheckOutcome } from './builder'
import { hotTransformAvailable, isReactSource, isRefreshBoundary } from './compile'
import { DraftHistory } from './draftHistory'
import { hotUpdatePage, type HotUpdate } from './hotClient'
import { StudioFrames } from './studioFrames'
import { moveInlineScripts } from './service'
import { PackFileError, readPackFolder } from './files'
import type { PackFiles } from './manifest'
import type { PacksRuntime } from './runtime'
import type { PackStore } from './store'

export interface StudioDeps {
  store: PackStore
  runtime: PacksRuntime
  app: AppContext
  /** Starts a Creator chat that works on a draft, without opening it anywhere; its id. */
  startChat(id: string, name: string): string
  /** Whether AI is on (Settings › Features): with it off no chat starts, and a draft opens on its own. */
  aiOn?(): boolean
  /** Runs the checks the Studio's Run checks shows. */
  check(id: string, signal: AbortSignal): Promise<DraftCheckOutcome>
  /** Tells the chrome a draft changed. */
  broadcast(draftId: string): void
  /** A content edit landed in the draft's defaults: its pages get the values without a reload (docs/studio.md › Edit mode and notes). */
  contentChanged?(draftId: string): void
  /** A companion's reply that changed a draft ended. */
  replyEnded?(draftId: string): void
  now?: () => number
}

/** A name for a pack from a folder's name: lowercase, dashes, 2 to 32 characters. */
export function packIdFrom(name: string, taken: (id: string) => boolean): string {
  let base = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28)
  if (base.length < 2) base = 'my-pack'
  if (!/^[a-z0-9]/.test(base)) base = `p-${base}`.slice(0, 28)
  let id = base
  for (let n = 2; taken(id); n++) id = `${base.slice(0, 28)}-${n}`
  return id
}

/** A file name the draft accepts (letters, digits, dot, dash and underscore). */
export function packFileName(name: string): string {
  const ext = extname(name).toLowerCase().replace(/[^a-z0-9.]/g, '')
  const stem =
    basename(name, extname(name))
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^[-.]+|-+$/g, '')
      .slice(0, 80) || 'file'
  return `${stem}${ext}`
}

/**
 * What a settled change to a draft needs in its pages (docs/studio.md › Hot
 * updates): the modules a hot update imports again, or null for a reload.
 * Only a React app's own files go hot: its stylesheets (swapped in place) and
 * its modules that are Fast Refresh boundaries (isRefreshBoundary: they
 * export only components). The manifest, a page, any other module (main.tsx,
 * a hook, a helper), any other file, a file gone, or an engine without Fast
 * Refresh (sucrase) reloads.
 */
export function planHotUpdate(manifest: PackManifest, before: PackFiles, after: PackFiles, hotEngine?: boolean): HotUpdate | null {
  const apps = (manifest.contributes.apps ?? []).filter((a) => a.build === 'react')
  if (apps.length === 0 || !(hotEngine ?? hotTransformAvailable())) return null
  const modules: string[] = []
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    const was = before.get(path)
    const now = after.get(path)
    if (was && now && was.equals(now)) continue
    if (!now || path === PACK_MANIFEST_FILE || !apps.some((a) => path.startsWith(`${a.root}/`))) return null
    if (/\.css$/i.test(path)) continue
    if (!isReactSource(path) || !isRefreshBoundary(now.toString('utf8'))) return null
    modules.push(path)
  }
  return { modules: modules.sort() }
}

const dataUrlType: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' }

export class Studio implements BuilderStudio {
  readonly history: DraftHistory
  /** Each check's pictures, kept beside the history (BS-09). */
  readonly frames: StudioFrames
  readonly #d: StudioDeps
  readonly #now: () => number
  readonly #checks = new Map<string, StudioCheck>()
  /**
   * Files the person changed by hand that the companion hasn't read since, by
   * draft; each says whether a tool result has named it yet. The companion
   * can't overwrite or delete one of these until it reads it again.
   */
  readonly #handEdits = new Map<string, Map<string, boolean>>()
  readonly #watchers = new Map<string, FSWatcher>()
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Drafts whose last change was only a content edit: their pages take the values in place of a reload. */
  readonly #quiet = new Set<string>()
  /** Drafts the person just changed themselves: they reload sooner. */
  readonly #hand = new Set<string>()
  /** Drafts whose reload waits for a batch of writes to end (write_pack_files), and those that changed meanwhile. */
  readonly #holds = new Map<string, number>()
  readonly #held = new Set<string>()
  /** The files each running draft's pages were last given: what a hot update is worked out against. */
  readonly #ran = new Map<string, PackFiles>()
  readonly #off: () => void

  constructor(deps: StudioDeps) {
    this.#d = deps
    this.#now = deps.now ?? Date.now
    this.history = new DraftHistory(
      join(deps.store.root, 'studio'),
      {
        read: (id, path) => deps.store.readDraftBytes(id, path),
        write: (id, path, data) => deps.store.writeDraftFile(id, path, data),
        // Going back never takes the manifest away: without it there is no draft.
        remove: (id, path) => {
          if (path !== PACK_MANIFEST_FILE) deps.store.deleteDraftFile(id, path)
        },
      },
      this.#now,
    )
    this.frames = new StudioFrames(join(deps.store.root, 'studio'), this.#now)
    const onDraft = (id: string): void => this.#changed(id)
    deps.store.on('draft', onDraft)
    // A companion's reply that wrote files is one change: it closes when the reply ends.
    const offControl = deps.app.agent.onControl?.((signal) => {
      if (signal.kind !== 'event' || signal.event.type !== 'status' || signal.event.status !== 'idle') return
      this.#replyEnded(signal.chatId)
    })
    this.#off = () => {
      deps.store.off('draft', onDraft)
      offControl?.()
    }
  }

  /** A chat's reply ended: the drafts it was changing close their change, and the Studio shows it done. */
  #replyEnded(chatId: string): void {
    for (const id of this.#d.store.draftIds()) {
      if (!this.history.finishChat(id, chatId)) continue
      this.#d.broadcast(id)
      this.#d.replyEnded?.(id)
    }
  }

  // ---- the running draft ----

  /**
   * A draft's files changed: once they have stayed unchanged for a moment it
   * runs them, its tabs reload and the chrome reads it again. A companion
   * writes in bursts, so each write starts the wait again; a batch being
   * written holds it until its last file is in.
   */
  #changed(id: string): void {
    if ((this.#holds.get(id) ?? 0) > 0) {
      this.#held.add(id)
      return
    }
    const pending = this.#timers.get(id)
    if (pending) clearTimeout(pending)
    this.#timers.set(
      id,
      setTimeout(() => {
        this.#timers.delete(id)
        this.#hand.delete(id)
        if (!this.#d.store.hasDraft(id)) {
          // Deleted (or installed and removed): it stops running, and its history goes with it.
          this.#stopWatching(id)
          this.#d.runtime.endDraftRun(id)
          this.#checks.delete(id)
          this.#handEdits.delete(id)
          this.#ran.delete(id)
          if (!this.#d.store.hasDraft(id)) this.history.remove(id)
        } else if (this.#d.runtime.isDraftRunning(id)) {
          const before = this.#ran.get(id) ?? null
          const taken = this.#run(id)
          // A content edit changes only the defaults: the pages take the values where they are, mid-edit.
          if (this.#quiet.has(id)) this.#d.contentChanged?.(id)
          else this.#refresh(id, before, taken)
        }
        this.#quiet.delete(id)
        this.#d.broadcast(id)
      }, this.#hand.has(id) ? STUDIO_LIMITS.handReloadMs : STUDIO_LIMITS.reloadMs),
    )
  }

  /** Holds a draft's reload while a batch of files is written; the release lets it reload once they settle (BuilderStudio). */
  holdReload(id: string): () => void {
    this.#holds.set(id, (this.#holds.get(id) ?? 0) + 1)
    const pending = this.#timers.get(id)
    if (pending) {
      clearTimeout(pending)
      this.#timers.delete(id)
      this.#held.add(id)
    }
    let released = false
    return () => {
      if (released) return
      released = true
      const left = (this.#holds.get(id) ?? 1) - 1
      if (left > 0) return void this.#holds.set(id, left)
      this.#holds.delete(id)
      if (this.#held.delete(id)) this.#changed(id)
    }
  }

  /** Takes in a draft's latest files, and returns them: a version with problems isn't run (the last good one keeps running). */
  #run(id: string): { manifest: PackManifest; files: PackFiles } | null {
    const d = this.#d.store.draft(id)
    const taken = d.problems.length === 0 && d.manifest !== null && d.files !== null ? { manifest: d.manifest, files: d.files } : null
    this.#d.runtime.setDraftRun(id, taken?.manifest ?? null, taken?.files ?? null)
    if (taken) this.#ran.set(id, taken.files)
    return taken
  }

  /**
   * A settled change reaches the draft's pages: a React app's take it in place
   * when they can (planHotUpdate, then each page's hot client); a page that
   * can't, and every other change, reloads as before.
   */
  #refresh(id: string, before: PackFiles | null, taken: { manifest: PackManifest; files: PackFiles } | null): void {
    const plan = before && taken ? planHotUpdate(taken.manifest, before, taken.files) : null
    if (!plan) return this.#d.runtime.reloadDraftPages(id)
    for (const tab of this.#d.runtime.draftTabs(id)) {
      const page = tab.view.webContents
      void hotUpdatePage(page, plan).then((took) => {
        if (!took && !page.isDestroyed()) page.reloadIgnoringCache()
      })
    }
  }

  /** Edits made in the folder itself (an editor, Show in folder) reach the running draft too. */
  #watch(id: string): void {
    if (this.#watchers.has(id)) return
    try {
      const watcher = watch(this.#d.store.draftDir(id), { recursive: true }, (_event, name) => {
        if (name && /(^|[\\/])(\.git|node_modules|\.DS_Store)([\\/]|$)/.test(String(name))) return
        this.#changed(id)
      })
      watcher.on('error', () => this.#stopWatching(id))
      this.#watchers.set(id, watcher)
    } catch (err) {
      log.warn('packs', 'A draft folder could not be watched', { error: err instanceof Error ? err.message : String(err) })
    }
  }

  #stopWatching(id: string): void {
    this.#watchers.get(id)?.close()
    this.#watchers.delete(id)
  }

  #need(id: string): void {
    if (!PACK_ID_PATTERN.test(id) || !this.#d.store.hasDraft(id)) throw new PackFileError(mainT('packs.error.missingDraft'))
  }

  /** The chat that builds a draft, if it still exists. */
  #liveChat(id: string): string | null {
    const chatId = this.#d.store.draftChat(id)
    if (!chatId) return null
    try {
      this.#d.app.agent.view(chatId)
      return chatId
    } catch {
      return null
    }
  }

  /** Runs a draft and shows it beside its Creator chat (a new chat when the one that built it is gone). */
  open(id: string, win: import('../features/types').WindowContext | null): { tabId: string | null; chatId: string | null } {
    this.#need(id)
    this.#run(id)
    this.#watch(id)
    // The tab first: a window that can't hold it (a private one) refuses before a chat starts.
    const tab = this.#d.runtime.openDraft(id, win)
    let chatId = this.#liveChat(id)
    // With AI off no chat can start: the app opens on its own, and edit mode still changes its content by hand.
    if (!chatId && (this.#d.aiOn?.() ?? true)) {
      chatId = this.#d.startChat(id, this.#d.store.draft(id).manifest?.name ?? id)
      this.#d.store.setDraftChat(id, chatId)
    }
    this.#d.broadcast(id)
    return { tabId: tab?.id ?? null, chatId }
  }

  // ---- what the Studio bar shows ----

  view(id: string): StudioDraftView {
    this.#need(id)
    const d = this.#d.store.draft(id)
    const m = d.manifest
    return {
      id,
      name: m?.name ?? id,
      version: m?.version ?? null,
      description: m?.description ?? null,
      problems: d.problems,
      running: this.#d.runtime.isDraftRunning(id),
      showable: (m?.contributes.apps?.length ?? 0) > 0 || (m?.contributes.panels?.length ?? 0) > 0,
      chatId: this.#liveChat(id),
      installed: this.#d.store.get(id) !== undefined,
      updatedAt: d.updatedAt,
      changes: this.history.count(id),
      lastCheck: this.#checks.get(id) ?? null,
      connects: {
        connections: m?.connections?.length ?? 0,
        missing: m?.connections?.length ? this.#d.runtime.connectionStatesOf(id, 'draft', m).filter((c) => c.required && c.url === null).length : 0,
        hosts: m?.permissions.network.length ?? 0,
      },
    }
  }

  forChat(chatId: string): StudioDraftView | null {
    const id = this.#d.store.draftOfChat(chatId)
    return id ? this.view(id) : null
  }

  // ---- files ----

  files(id: string): StudioFileEntry[] {
    this.#need(id)
    const files = this.#d.store.draft(id).files ?? new Map<string, Buffer>()
    return [...files]
      .map(([path, data]) => ({ path, bytes: data.length, text: looksLikeText(data) }))
      .sort((a, b) => (a.path === PACK_MANIFEST_FILE ? -1 : b.path === PACK_MANIFEST_FILE ? 1 : a.path.localeCompare(b.path)))
  }

  readFile(id: string, path: string): StudioFile {
    this.#need(id)
    const data = this.#d.store.readDraftBytes(id, path)
    if (!data) throw new PackFileError(mainT('studio.error.noFile', { path }))
    const type = dataUrlType[extname(path).toLowerCase()]
    const text = looksLikeText(data) && data.length <= STUDIO_LIMITS.editBytes ? data.toString('utf8') : null
    const image = type && data.length <= STUDIO_LIMITS.previewBytes ? `data:${type};base64,${data.toString('base64')}` : null
    return { path, bytes: data.length, text, image }
  }

  /** One change by the person: kept in the history, and noted for the companion. */
  #byHand(id: string, paths: string[], write: () => void, quiet = false): void {
    if (quiet) this.#quiet.add(id)
    else this.#quiet.delete(id)
    this.#hand.add(id)
    const you: StudioChangeAuthor = { kind: 'you', name: null, chatId: null }
    const seq = this.history.begin(id, you, `you:${this.#now()}:${Math.random().toString(36).slice(2, 8)}`)
    for (const path of paths) this.history.before(id, seq, path)
    try {
      write()
    } finally {
      // A write that failed leaves the change empty, and closing drops it.
      this.history.finish(id)
    }
    this.#noteHandEdits(id, paths)
  }

  /** Files changed by hand (or by going back): the companion hears of them, and reads them before it changes them. */
  #noteHandEdits(id: string, paths: readonly string[]): void {
    const edits = this.#handEdits.get(id) ?? new Map<string, boolean>()
    for (const path of paths) edits.set(path, false)
    this.#handEdits.set(id, edits)
  }

  writeFile(id: string, path: string, text: string): void {
    this.#need(id)
    if (!this.#d.store.draftPathOk(id, path)) throw new PackFileError(mainT('studio.error.path', { path }))
    if (this.#d.store.draftThroughLink(id, path)) throw new PackFileError(mainT('studio.error.throughLink', { path }))
    if (path === PACK_MANIFEST_FILE) {
      // A manifest that isn't JSON would leave the draft unreadable: say so before it is saved.
      try {
        JSON.parse(text)
      } catch (err) {
        throw new PackFileError(mainT('studio.error.manifestJson', { reason: err instanceof Error ? err.message : String(err) }))
      }
    }
    this.#byHand(id, [path], () => this.#d.store.writeDraftFile(id, path, text))
  }

  /** New file: an empty file by hand, never over one the draft has (that is Save's to replace). */
  newFile(id: string, path: string): void {
    this.#need(id)
    if (path === PACK_MANIFEST_FILE || this.#d.store.readDraftBytes(id, path) !== null) throw new PackFileError(mainT('studio.error.exists', { path }))
    this.writeFile(id, path, '')
  }

  /** Copies files the person picked into the draft, under `folder`; the paths they got. */
  addFiles(id: string, folder: string, picked: Array<{ name: string; data: Buffer }>): string[] {
    this.#need(id)
    const dir = folder.replace(/^\/+|\/+$/g, '')
    if (dir && !this.#d.store.draftPathOk(id, `${dir}/x`)) throw new PackFileError(mainT('studio.error.path', { path: folder }))
    const taken = new Set(this.files(id).map((f) => f.path))
    const paths: Array<{ path: string; data: Buffer }> = []
    for (const file of picked) {
      let name = packFileName(file.name)
      let path = dir ? `${dir}/${name}` : name
      for (let n = 2; taken.has(path); n++) {
        name = `${basename(packFileName(file.name), extname(file.name).toLowerCase())}-${n}${extname(file.name).toLowerCase()}`
        path = dir ? `${dir}/${name}` : name
      }
      taken.add(path)
      paths.push({ path, data: file.data })
    }
    const linked = paths.find((p) => this.#d.store.draftThroughLink(id, p.path))
    if (linked) throw new PackFileError(mainT('studio.error.throughLink', { path: linked.path }))
    this.#byHand(
      id,
      paths.map((p) => p.path),
      () => {
        for (const p of paths) this.#d.store.writeDraftFile(id, p.path, p.data)
      },
    )
    return paths.map((p) => p.path)
  }

  /**
   * A content field's default in the draft's manifest (docs/studio.md › Edit
   * mode and notes): one change by You, and a picture goes into the app's
   * content/ folder with it. The running app takes the value without a reload.
   */
  setContent(id: string, appId: string, fieldId: string, value: PackContentValue, picture?: { name: string; data: Buffer }): void {
    this.#need(id)
    const raw = this.#d.store.readDraftBytes(id, PACK_MANIFEST_FILE)
    if (!raw) throw new PackFileError(mainT('packs.error.missingDraft'))
    const manifest = JSON.parse(raw.toString('utf8')) as PackManifest
    const app = manifest.contributes?.apps?.find((a) => a.id === appId)
    const field = app?.content?.find((f) => f.id === fieldId)
    if (!app || !field) throw new PackFileError(mainT('content.error.noField'))
    const paths = [PACK_MANIFEST_FILE]
    let file: { path: string; data: Buffer } | null = null
    let next = value
    if (picture) {
      const ext = extname(picture.name).toLowerCase()
      const name = `content/${createHash('sha256').update(picture.data).digest('hex').slice(0, 12)}${ext === '.jpeg' ? '.jpg' : ext}`
      file = { path: `${app.root}/${name}`, data: picture.data }
      next = name
      paths.push(file.path)
    }
    const problem = contentValueProblem(field, next)
    if (problem) throw new PackFileError(mainT('content.error.value', { field: field.name, problem }))
    field.default = next
    const text = `${JSON.stringify(manifest, null, 2)}\n`
    this.#byHand(
      id,
      paths,
      () => {
        if (file && !this.#d.store.readDraftBytes(id, file.path)) this.#d.store.writeDraftFile(id, file.path, file.data)
        this.#d.store.writeDraftFile(id, PACK_MANIFEST_FILE, text)
      },
      true,
    )
  }

  /** The chat that builds a draft, while it exists. */
  chatOf(id: string): string | null {
    return this.#liveChat(id)
  }

  /** The chat that builds a draft, started (without opening it) when there is none. */
  ensureChat(id: string): string {
    this.#need(id)
    const live = this.#liveChat(id)
    if (live) return live
    const chatId = this.#d.startChat(id, this.#d.store.draft(id).manifest?.name ?? id)
    this.#d.store.setDraftChat(id, chatId)
    return chatId
  }

  deleteFile(id: string, path: string): void {
    this.#need(id)
    if (path === PACK_MANIFEST_FILE) throw new PackFileError(mainT('studio.error.manifestStays'))
    if (!this.#d.store.readDraftBytes(id, path)) throw new PackFileError(mainT('studio.error.noFile', { path }))
    this.#byHand(id, [path], () => this.#d.store.deleteDraftFile(id, path))
  }

  moveFile(id: string, from: string, to: string): void {
    this.#need(id)
    if (from === PACK_MANIFEST_FILE || to === PACK_MANIFEST_FILE) throw new PackFileError(mainT('studio.error.manifestStays'))
    if (!this.#d.store.draftPathOk(id, to)) throw new PackFileError(mainT('studio.error.path', { path: to }))
    if (this.#d.store.draftThroughLink(id, to)) throw new PackFileError(mainT('studio.error.throughLink', { path: to }))
    if (!this.#d.store.readDraftBytes(id, from)) throw new PackFileError(mainT('studio.error.noFile', { path: from }))
    if (this.#d.store.readDraftBytes(id, to)) throw new PackFileError(mainT('studio.error.exists', { path: to }))
    this.#byHand(id, [from, to], () => this.#d.store.moveDraftFile(id, from, to))
  }

  // ---- history ----

  changes(id: string): ReturnType<DraftHistory['list']> {
    this.#need(id)
    return this.history.list(id)
  }

  diff(id: string, seq: number): ReturnType<DraftHistory['diff']> {
    this.#need(id)
    return this.history.diff(id, seq)
  }

  goBack(id: string, seq: number): void {
    this.#need(id)
    this.#hand.add(id)
    const back = this.history.goBack(id, seq, { kind: 'you', name: null, chatId: null })
    if (back === null) throw new PackFileError(mainT('studio.error.noChange'))
    const touched = this.history.list(id).find((c) => c.seq === back)?.files.map((f) => f.path) ?? []
    this.#noteHandEdits(id, touched)
  }

  // ---- checks ----

  /** Run checks: validation, the permission lines, each panel, and the first app played for two seconds. */
  async check(id: string): Promise<StudioCheck> {
    this.#need(id)
    const outcome = await this.#d.check(id, new AbortController().signal)
    this.checked(id, outcome, 'you')
    return this.#checks.get(id) as StudioCheck
  }

  // ---- what the builder tools tell the Studio (BuilderStudio) ----

  beforeWrite(id: string, path: string, by: { chatId: string; turnId: string | null; companion: string | null }): void {
    if (!this.#d.store.hasDraft(id)) return
    this.#quiet.delete(id)
    this.#hand.delete(id)
    // One change per reply: a reply's tool steps each have their own turn id, so the change is the
    // chat's until the reply ends (#replyEnded) or someone else changes the draft.
    const seq = this.history.begin(id, { kind: 'companion', name: by.companion, chatId: by.chatId }, `chat:${by.chatId}`)
    this.history.before(id, seq, path)
  }

  /** An app's name in the draft's manifest, for its id. */
  #appName(id: string, appId: string): string {
    if (!this.#d.store.hasDraft(id)) return appId
    return this.#d.store.draft(id).manifest?.contributes.apps?.find((a) => a.id === appId)?.name ?? appId
  }

  takeHandEdits(id: string): string[] {
    const edits = this.#handEdits.get(id)
    if (!edits) return []
    const named = [...edits].filter(([, told]) => !told).map(([path]) => path).sort()
    for (const path of named) edits.set(path, true)
    return named
  }

  editedByHand(id: string, path: string): boolean {
    return this.#handEdits.get(id)?.has(path) ?? false
  }

  sawFile(id: string, path: string): void {
    this.#handEdits.get(id)?.delete(path)
  }

  checked(id: string, outcome: DraftCheckOutcome, by: 'you' | 'companion'): string | null {
    const app = outcome.playtest ? this.#appName(id, String(outcome.playtest.app ?? '')) : null
    // Compile problems keep the app from loading: the Checks list them with the draft's own problems.
    const problems = [...outcome.problems, ...(outcome.compile ?? [])]
    const ok = outcome.ok && problems.length === 0
    const run = this.frames.save(id, outcome.images, { by, ok, app, played: outcome.played ?? 0, ...(outcome.still !== undefined ? { still: outcome.still } : {}) })
    this.#checks.set(id, {
      at: this.#now(),
      by,
      ok,
      problems,
      permissions: outcome.permissions,
      panels: outcome.panels,
      playtest: outcome.playtest
        ? {
            app: app ?? '',
            ok: outcome.playtest.ok,
            errors: Array.isArray(outcome.playtest.errors) ? (outcome.playtest.errors as string[]) : [],
            frames: (outcome.playtest.frames ?? null) as NonNullable<StudioCheck['playtest']>['frames'],
            state: outcome.playtest.state ?? null,
          }
        : null,
      results: outcome.results,
      images: outcome.images.map((i) => ({ label: i.label, src: `data:${i.mediaType};base64,${i.data}` })),
      log: outcome.log,
      run,
      design: outcome.design ?? [],
    })
    this.#d.broadcast(id)
    return run
  }

  /** A check's pictures, or null once they're gone. */
  runFrames(id: string, run: string): StudioRun | null {
    return this.frames.read(id, run)
  }

  /** The app's last picture (propose_pack's card), or null. */
  still(id: string): string | null {
    return this.frames.still(id)
  }

  // ---- bringing a folder in ----

  /**
   * A folder as a new draft (docs/studio.md › Opening it): a pack's folder
   * keeps its manifest (under a new id when its own is taken); any other
   * folder with an index.html becomes an app of its own, its files under app/.
   */
  importFolder(dir: string): string {
    // A pack's folder is held to its manifest's limits; any other becomes an app, so it gets an app's.
    const files = readPackFolder(dir, existsSync(join(dir, PACK_MANIFEST_FILE)) ? undefined : APP_PACK_LIMITS)
    const taken = (id: string): boolean => this.#d.store.hasDraft(id) || this.#d.store.get(id) !== undefined
    const manifestData = files.get(PACK_MANIFEST_FILE)
    let id: string
    const out: PackFiles = new Map()
    if (manifestData) {
      let manifest: Record<string, unknown>
      try {
        manifest = JSON.parse(manifestData.toString('utf8')) as Record<string, unknown>
      } catch {
        throw new PackFileError(mainT('studio.error.folderManifest'))
      }
      const own = typeof manifest.id === 'string' && PACK_ID_PATTERN.test(manifest.id) ? manifest.id : null
      id = own && !taken(own) ? own : packIdFrom(own ?? basename(dir), taken)
      for (const [path, data] of files) out.set(path, data)
      out.set(PACK_MANIFEST_FILE, Buffer.from(`${JSON.stringify({ ...manifest, id }, null, 2)}\n`))
    } else {
      if (!files.has('index.html')) throw new PackFileError(mainT('studio.error.folderEmpty'))
      id = packIdFrom(basename(dir), taken)
      const name = basename(dir).slice(0, 80) || id
      const manifest: PackManifest = {
        format: PACK_FORMAT,
        // Apps need the manifest's second version.
        manifestVersion: PACK_MANIFEST_VERSION,
        id,
        name,
        version: '1.0.0',
        description: mainT('studio.import.description', { name }),
        contributes: { apps: [{ id: 'main', name, root: 'app', entry: 'index.html', build: 'bundled', kind: 'tool' }] },
        permissions: { ...NO_PACK_PERMISSIONS },
      }
      for (const [path, data] of files) out.set(`app/${path}`, data)
      // A pack page runs no inline script (its CSP): each page's scripts move to files beside it.
      for (const [path, data] of files) {
        if (!/\.html?$/i.test(path) || !looksLikeText(data)) continue
        const folder = path.includes('/') ? `${path.slice(0, path.lastIndexOf('/'))}/` : ''
        const stem = basename(path).replace(/\.html?$/i, '')
        const { html, scripts } = moveInlineScripts(data.toString('utf8'), (n) => `${stem}.inline-${n}.js`)
        if (scripts.size === 0) continue
        out.set(`app/${path}`, Buffer.from(html))
        for (const [name, code] of scripts) out.set(`app/${folder}${name}`, Buffer.from(code))
      }
      out.set(PACK_MANIFEST_FILE, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`))
    }
    this.#d.store.writeDraft(id, out)
    return id
  }

  dispose(): void {
    this.#off()
    for (const t of this.#timers.values()) clearTimeout(t)
    this.#timers.clear()
    this.#holds.clear()
    this.#held.clear()
    for (const id of [...this.#watchers.keys()]) this.#stopWatching(id)
  }
}
