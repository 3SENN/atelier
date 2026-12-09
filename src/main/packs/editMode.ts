/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Edit mode and notes (docs/studio.md › Edit mode and notes), in main:
//   - each app page's content: the person's values over the defaults
//     (installed), or the draft's defaults; pushed to its pages when they change;
//   - edit mode on an app's tab: Atelier's edit bar over it (trusted UI), the
//     page's overlay, and what the overlay asks for (a value, a picture, the
//     Content sheet, a question for the companion), checked against the mode;
//   - notes on a running draft, sent to its chat with pictures of where they are.
import { readFileSync, statSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { dialog, nativeImage, webContents, type NativeImage, type WebContents } from 'electron'
import { z } from 'zod'
import { PACK_CONTENT_IMAGE_TYPES, PACK_CONTENT_LIMITS, contentValueProblem, fitContentValue, isOwnContentPath, type PackContentApp, type PackContentEvent, type PackContentField, type PackContentValue, type PackContentView, type PackEditMode, type PackNote } from '@shared/packContent'
import { PACK_IPC, PACK_MANIFEST_FILE, parsePackUrl, type PackApp, type PackManifest } from '@shared/packs'
import type { MessageAttachment } from '@shared/chats'
import type { EditBarProps } from '@shared/overlay/packs'
import type { AppContext, WindowContext } from '../features/types'
import { mainT } from '../i18n/mainT'
import { log } from '../log'
import { pageStill } from '../pageStill'
import { paneAnchor, windowOfTab } from '../siteOverlay'
import type { Tab } from '../tabs'
import type { PackContext } from './bridge'
import type { PackMode } from './sandbox'
import { contentValues, pageContent } from './content'
import type { PacksRuntime } from './runtime'
import { BUILD_CONTEXT } from './service'
import type { PackStore } from './store'
import type { Studio } from './studio'

export interface PackEditorDeps {
  store: PackStore
  runtime: PacksRuntime
  studio: Studio
  app: AppContext
  /** The companion who builds, for "Ask …". */
  companionName(): string
  /** Whether a companion can be asked (the AI features are on). */
  canAsk(): boolean
  now?(): number
}

interface Editing {
  mode: Exclude<PackEditMode, 'off'>
  packId: string
  appId: string
  draft: boolean
  tab: Tab
  win: WindowContext
  bar: string | null
}

interface DraftNotes {
  list: PackNote[]
  next: number
  sentAt: number | null
}

const fieldId = z.string().max(40)
const editMessage = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('set'), fieldId, value: z.union([z.string().max(PACK_CONTENT_LIMITS.longTextChars), z.number(), z.boolean(), z.array(z.string().max(PACK_CONTENT_LIMITS.itemChars)).max(PACK_CONTENT_LIMITS.listItems)]) }).strict(),
  z.object({ kind: z.literal('image'), fieldId }).strict(),
  z.object({ kind: z.literal('panel'), fieldId }).strict(),
  z
    .object({
      kind: z.literal('note'),
      note: z.object({ n: z.number().int().min(0).max(10_000), text: z.string().trim().min(1).max(PACK_CONTENT_LIMITS.noteChars), x: z.number().finite(), y: z.number().finite(), element: z.string().max(300), path: z.string().max(600) }).strict(),
    })
    .strict(),
  z.object({ kind: z.literal('removeNote'), n: z.number().int().min(1).max(10_000) }).strict(),
  z
    .object({
      kind: z.literal('ask'),
      text: z.string().max(PACK_CONTENT_LIMITS.noteChars),
      rect: z.object({ x: z.number().finite(), y: z.number().finite(), width: z.number().finite().min(0), height: z.number().finite().min(0) }).strict(),
      element: z.string().max(300),
      path: z.string().max(600),
    })
    .strict(),
  z.object({ kind: z.literal('exit') }).strict(),
])

/** A picture of part of a page, as a chat attachment (JPEG, within the model's long edge). */
function attachment(image: NativeImage, label: string): MessageAttachment | null {
  if (image.isEmpty()) return null
  const { width, height } = image.getSize()
  const long = Math.max(width, height)
  const fitted = long > 1568 ? image.resize(width >= height ? { width: 1568 } : { height: 1568 }) : image
  return { kind: 'image', mediaType: 'image/jpeg', data: fitted.toJPEG(82).toString('base64'), label }
}

export class PackEditor {
  readonly #d: PackEditorDeps
  readonly #now: () => number
  /** Pages with edit mode on, by their webContents id. */
  readonly #editing = new Map<number, Editing>()
  readonly #notes = new Map<string, DraftNotes>()
  readonly #off: () => void

  constructor(deps: PackEditorDeps) {
    this.#d = deps
    this.#now = deps.now ?? Date.now
    const onContent = (packId: string): void => {
      this.#push(packId, 'installed')
      this.#d.app.broadcast({ type: 'packContent', packId } satisfies PackContentEvent)
    }
    deps.store.content.on('changed', onContent)
    this.#off = () => deps.store.content.off('changed', onContent)
  }

  /**
   * The AI switch moved: every page and bar in edit mode hears whether Ask and
   * notes are offered, and notes give way to editing with AI off.
   */
  canAskChanged(): void {
    const can = this.#d.canAsk()
    for (const [id, at] of this.#editing) {
      if (!can && at.mode === 'note') at.mode = 'edit'
      const wc = at.tab.view.webContents
      if (!wc.isDestroyed()) wc.send(PACK_IPC.editMode, this.editState(at))
      this.#showBar(id, at)
    }
  }

  dispose(): void {
    this.#off()
    for (const [id, at] of [...this.#editing]) this.#end(id, at)
  }

  // ---- what an app's page gets ----

  /** The app a page is of, in its mode, with its content fields; null for any other page. */
  #appOf(url: string, packId: string, mode: PackMode, manifest: PackManifest): PackApp | null {
    const at = this.#d.runtime.sandbox.appOf(url, mode)
    if (!at || at.packId !== packId) return null
    return manifest.contributes.apps?.find((a) => a.id === at.appId) ?? null
  }

  #values(packId: string, mode: PackMode, app: PackApp): Record<string, PackContentValue> {
    return contentValues(app.content ?? [], mode === 'installed' ? this.#d.store.content.values(packId, app.id) : {})
  }

  /** What an app's page starts with: its fields and their values (pictures as addresses), and edit mode if it is on. */
  pageInfo(sender: WebContents, ctx: PackContext): { content: { appId: string; fields: PackContentField[]; values: Record<string, PackContentValue> } | null; edit: ReturnType<PackEditor['editState']> | null } {
    const app = this.#appOf(sender.getURL(), ctx.packId, ctx.mode, ctx.manifest)
    const content = app?.content?.length ? { appId: app.id, fields: app.content, values: pageContent(ctx.packId, app, this.#values(ctx.packId, ctx.mode, app)) } : null
    const at = this.#editing.get(sender.id)
    return { content, edit: at && at.packId === ctx.packId ? this.editState(at) : null }
  }

  /** Sends an app's pages its content again (the person or the draft changed it). */
  #push(packId: string, mode: PackMode): void {
    for (const wc of webContents.getAllWebContents()) {
      if (wc.isDestroyed() || parsePackUrl(wc.getURL())?.packId !== packId) continue
      const at = this.#d.runtime.sandbox.packOf(wc.session)
      if (!at || at.packId !== packId || at.mode !== mode) continue
      const manifest = this.#manifest(packId, mode === 'draft')
      const app = manifest ? this.#appOf(wc.getURL(), packId, mode, manifest) : null
      if (app?.content?.length) wc.send(PACK_IPC.content, pageContent(packId, app, this.#values(packId, mode, app)))
    }
  }

  /** The Studio took a content edit into the draft's defaults: its pages and the chrome hear of it. */
  draftContentChanged(packId: string): void {
    this.#push(packId, 'draft')
    this.#d.app.broadcast({ type: 'packContent', packId } satisfies PackContentEvent)
  }

  // ---- the chrome's Content sheet and sections ----

  #manifest(packId: string, draft: boolean): PackManifest | null {
    if (draft) return this.#d.store.hasDraft(packId) ? this.#d.store.draft(packId).manifest : null
    return this.#d.store.get(packId)?.manifest ?? null
  }

  #preview(packId: string, draft: boolean, app: PackApp, value: PackContentValue): string | null {
    if (typeof value !== 'string' || value === '') return null
    const type = PACK_CONTENT_IMAGE_TYPES[extname(value).toLowerCase()]
    if (!type) return null
    let data: Buffer | null = null
    if (isOwnContentPath(value)) {
      const disk = this.#d.store.content.imagePath(packId, value.split('/').slice(2).join('/'))
      data = disk && statSync(disk).size <= 2 * 1024 * 1024 ? readFileSync(disk) : null
    } else {
      const path = `${app.root}/${value}`
      data = draft ? this.#d.store.readDraftBytes(packId, path) : this.#d.store.file(packId, path)
      if (data && data.length > 2 * 1024 * 1024) data = null
    }
    return data ? `data:${type};base64,${data.toString('base64')}` : null
  }

  view(packId: string, draft: boolean): PackContentView {
    const manifest = this.#manifest(packId, draft)
    if (!manifest) throw new Error(draft ? mainT('packs.error.missingDraft') : mainT('packs.error.off'))
    const apps: PackContentApp[] = (manifest.contributes.apps ?? [])
      .filter((a) => (a.content?.length ?? 0) > 0)
      .map((app) => {
        const values = this.#values(packId, draft ? 'draft' : 'installed', app)
        return {
          appId: app.id,
          name: app.name,
          fields: (app.content ?? []).map((field) => {
            const value = values[field.id] ?? field.default
            return { field, value, changed: !draft && JSON.stringify(value) !== JSON.stringify(field.default), preview: field.type === 'image' ? this.#preview(packId, draft, app, value) : null }
          }),
        }
      })
    return { packId, name: manifest.name, draft, apps, companion: this.#d.companionName(), canAsk: this.#d.canAsk() }
  }

  #field(packId: string, draft: boolean, appId: string, id: string): { app: PackApp; field: PackContentField } {
    const app = this.#manifest(packId, draft)?.contributes.apps?.find((a) => a.id === appId)
    const field = app?.content?.find((f) => f.id === id)
    if (!app || !field) throw new Error(mainT('content.error.noField'))
    return { app, field }
  }

  /** The person's value (installed) or the draft's default (one change by You). */
  set(packId: string, draft: boolean, appId: string, id: string, value: PackContentValue): PackContentView {
    const { field } = this.#field(packId, draft, appId, id)
    const fitted = fitContentValue(field, value)
    if (fitted === null || (field.type === 'image' && typeof fitted === 'string' && fitted !== '' && (draft ? isOwnContentPath(fitted) : !isOwnContentPath(fitted) && fitted !== field.default))) {
      throw new Error(mainT('content.error.value', { field: field.name, problem: contentValueProblem(field, value) ?? '' }))
    }
    if (draft) this.#d.studio.setContent(packId, appId, id, fitted)
    else if (JSON.stringify(fitted) === JSON.stringify(field.default)) this.#d.store.content.reset(packId, appId, id)
    else this.#d.store.content.set(packId, appId, id, fitted)
    return this.view(packId, draft)
  }

  reset(packId: string, draft: boolean, appId: string, id: string | null): PackContentView {
    if (draft) throw new Error(mainT('content.error.resetDraft'))
    if (id !== null) this.#field(packId, draft, appId, id)
    this.#d.store.content.reset(packId, appId, id)
    return this.view(packId, draft)
  }

  async pickImage(packId: string, draft: boolean, appId: string, id: string, win: WindowContext | null = this.#d.app.windows.focused()): Promise<PackContentView | null> {
    const { field } = this.#field(packId, draft, appId, id)
    if (field.type !== 'image') throw new Error(mainT('content.error.noField'))
    const options = { title: mainT('content.pick.title', { field: field.name }), properties: ['openFile' as const], filters: [{ name: mainT('content.pick.filter'), extensions: Object.keys(PACK_CONTENT_IMAGE_TYPES).map((e) => e.slice(1)) }] }
    // A smoke run (a throwaway profile, no one to pick) takes the picture it names.
    const smoke = process.env.ATELIER_SMOKE ? process.env.ATELIER_SMOKE_CONTENT_IMAGE : undefined
    let path: string | null = smoke ?? null
    if (!smoke) {
      const picked = win ? await dialog.showOpenDialog(win.window, options) : await dialog.showOpenDialog(options)
      path = picked.canceled ? null : (picked.filePaths[0] ?? null)
    }
    if (!path) return null
    if (statSync(path).size > PACK_CONTENT_LIMITS.imageBytes) throw new Error(mainT('content.error.tooBig', { mb: PACK_CONTENT_LIMITS.imageBytes / 1024 / 1024 }))
    const data = readFileSync(path)
    if (draft) this.#d.studio.setContent(packId, appId, id, '', { name: basename(path), data })
    else this.#d.store.content.set(packId, appId, id, this.#d.store.content.saveImage(packId, appId, basename(path), data))
    return this.view(packId, draft)
  }

  /** The Content sheet over the app's tab (the overlay's other fields, and the bar's Content). */
  openSheet(packId: string, draft: boolean, appId: string, id: string | null, win: WindowContext | null = this.#d.app.windows.focused()): void {
    win?.send({ type: 'packContentOpen', packId, draft, appId, fieldId: id } satisfies PackContentEvent)
  }

  // ---- edit mode on a tab ----

  editState(at: Editing): { mode: PackEditMode; labels: Record<string, string>; canAsk: boolean; notes: PackNote[] } {
    const companion = this.#d.companionName()
    return {
      mode: at.mode,
      canAsk: this.#d.canAsk(),
      notes: at.draft ? (this.#notes.get(at.packId)?.list ?? []).map((n) => ({ ...n })) : [],
      labels: {
        code: mainT('content.overlay.code'),
        askPlaceholder: mainT('content.overlay.askPlaceholder'),
        ask: mainT('content.overlay.ask', { companion }),
        asked: mainT('content.overlay.asked', { companion }),
        notePlaceholder: mainT('content.overlay.notePlaceholder'),
        noteSave: mainT('content.overlay.noteSave'),
        noteDelete: mainT('content.overlay.noteDelete'),
        sent: mainT('content.overlay.sent', { companion }),
        done: mainT('content.overlay.done'),
        failed: mainT('content.overlay.failed'),
      },
    }
  }

  #barState(at: Editing): EditBarProps {
    const manifest = this.#manifest(at.packId, at.draft)
    const app = manifest?.contributes.apps?.find((a) => a.id === at.appId)
    return {
      tabId: at.tab.id,
      packId: at.packId,
      appId: at.appId,
      app: (app?.name ?? manifest?.name ?? at.packId).slice(0, 80),
      draft: at.draft,
      mode: at.mode,
      open: (this.#notes.get(at.packId)?.list ?? []).filter((n) => n.state === 'open').length,
      companion: this.#d.companionName().slice(0, 80),
      fields: app?.content?.length ?? 0,
      canAsk: this.#d.canAsk(),
    }
  }

  #tab(tabId: string | null): Tab | null {
    if (tabId) return this.#d.app.tabsRegistry.get(tabId) ?? null
    const win = this.#d.app.windows.focused()
    const active = win?.tabs.activeId()
    return active ? (this.#d.app.tabsRegistry.get(active) ?? null) : null
  }

  /** Turns edit mode on an app's tab to a mode; 'off' ends it. What it is now. */
  setMode(tabId: string | null, mode: PackEditMode): PackEditMode {
    const tab = this.#tab(tabId)
    if (!tab || tab.view.webContents.isDestroyed()) throw new Error(mainT('content.error.noApp'))
    const wc = tab.view.webContents
    const current = this.#editing.get(wc.id)
    if (mode === 'off') {
      if (current) this.#end(wc.id, current)
      return 'off'
    }
    const at = this.#d.runtime.sandbox.packOf(wc.session)
    if (!at || (at.mode !== 'installed' && at.mode !== 'draft')) throw new Error(mainT('content.error.noApp'))
    const manifest = this.#manifest(at.packId, at.mode === 'draft')
    const app = manifest ? this.#appOf(wc.getURL(), at.packId, at.mode, manifest) : null
    if (!app) throw new Error(mainT('content.error.noApp'))
    // Notes are for the companion building it: a draft's, and only with AI on.
    const next = mode === 'note' && (at.mode !== 'draft' || !this.#d.canAsk()) ? 'edit' : mode
    const win = windowOfTab(this.#d.app.windows, tab)
    if (!win) throw new Error(mainT('content.error.noApp'))
    if (current) {
      current.mode = next
      current.appId = app.id
    } else {
      const entry: Editing = { mode: next, packId: at.packId, appId: app.id, draft: at.mode === 'draft', tab, win, bar: null }
      this.#editing.set(wc.id, entry)
      const gone = (): void => {
        const still = this.#editing.get(wc.id)
        if (still) this.#end(wc.id, still)
      }
      wc.once('destroyed', gone)
    }
    const entry = this.#editing.get(wc.id) as Editing
    wc.send(PACK_IPC.editMode, this.editState(entry))
    this.#showBar(wc.id, entry)
    return next
  }

  /** What edit mode is on a tab, and whether its bar shows (the smoke run checks it). */
  stateOf(tabId: string): { mode: Exclude<PackEditMode, 'off'>; bar: boolean; drawn: boolean } | null {
    const at = [...this.#editing.values()].find((e) => e.tab.id === tabId)
    if (!at) return null
    const host = at.win.overlay as typeof at.win.overlay & { openSurfaces?: () => { instanceId: string; rect: unknown; hidden: boolean }[] }
    const bar = (host.openSurfaces?.() ?? []).find((s) => s.instanceId === at.bar)
    return { mode: at.mode, bar: at.bar !== null, drawn: Boolean(bar && bar.rect && !bar.hidden) }
  }

  /** The right-click menu on an app's own page: Edit this app, Leave notes (a draft's), Stop editing. */
  menuItems(tab: Tab): Array<{ label: string; click(): void }> {
    const wc = tab.view.webContents
    if (wc.isDestroyed()) return []
    const at = this.#d.runtime.sandbox.packOf(wc.session)
    if (!at || (at.mode !== 'installed' && at.mode !== 'draft')) return []
    const manifest = this.#manifest(at.packId, at.mode === 'draft')
    const app = manifest ? this.#appOf(wc.getURL(), at.packId, at.mode, manifest) : null
    if (!app) return []
    const current = this.#editing.get(wc.id)?.mode ?? 'off'
    const go = (mode: PackEditMode) => () => this.#tryMode(tab.id, mode)
    const items: Array<{ label: string; click(): void }> = []
    if (current !== 'edit' && ((app.content?.length ?? 0) > 0 || this.#d.canAsk())) items.push({ label: mainT('content.menu.edit'), click: go('edit') })
    if (current !== 'note' && at.mode === 'draft' && this.#d.canAsk()) items.push({ label: mainT('content.menu.notes'), click: go('note') })
    if (current !== 'off') items.push({ label: mainT('content.menu.stop'), click: go('off') })
    return items
  }

  /** The Studio's and the pack page's Edit: its app in front, in a mode. */
  edit(packId: string, draft: boolean, mode: Exclude<PackEditMode, 'off'>): void {
    const win = this.#d.app.windows.focused() ?? this.#d.app.windows.all()[0] ?? null
    let tab: Tab | null = null
    if (draft) {
      const opened = this.#d.studio.open(packId, win)
      tab = opened.tabId ? (this.#d.app.tabsRegistry.get(opened.tabId) ?? null) : null
    } else {
      const app = this.#d.store.get(packId)?.manifest.contributes.apps?.[0]
      if (app) tab = this.#d.runtime.openApp(packId, app.id, win)
    }
    if (!tab) throw new Error(mainT('content.error.noApp'))
    const target = tab
    const wc = target.view.webContents
    // A tab that is still loading takes edit mode once its page has started.
    if (wc.isLoadingMainFrame()) wc.once('did-finish-load', () => void this.#tryMode(target.id, mode))
    else this.#tryMode(target.id, mode)
  }

  #tryMode(tabId: string, mode: PackEditMode): void {
    try {
      this.setMode(tabId, mode)
    } catch (err) {
      log.warn('packs', 'Edit mode could not start', { error: err instanceof Error ? err.message : String(err) })
    }
  }

  #end(contentsId: number, at: Editing): void {
    this.#editing.delete(contentsId)
    // A closed tab has let its view go, and a closed window its overlay.
    const wc = at.tab.view?.webContents
    if (wc && !wc.isDestroyed()) wc.send(PACK_IPC.editMode, null)
    try {
      if (at.bar && at.win.window && !at.win.window.isDestroyed()) at.win.overlay.close(at.bar)
    } catch {
      // Already gone with its window.
    }
    at.bar = null
  }

  #showBar(contentsId: number, at: Editing): void {
    const props = this.#barState(at)
    if (at.bar) return void at.win.overlay.update(at.bar, props)
    const host = at.win.overlay as typeof at.win.overlay & { openSurfaces?: () => { instanceId: string; surface: string }[] }
    const before = new Set((host.openSurfaces?.() ?? []).map((s) => s.instanceId))
    let result: Promise<unknown>
    try {
      result = at.win.overlay.open('edit-bar', paneAnchor(at.win, at.tab), props, { tabId: at.tab.id })
    } catch (err) {
      log.warn('packs', 'The edit bar could not open', { error: err instanceof Error ? err.message : String(err) })
      return
    }
    at.bar = (host.openSurfaces?.() ?? []).find((s) => s.surface === 'edit-bar' && !before.has(s.instanceId))?.instanceId ?? null
    void result.then(
      (outcome) => {
        if (this.#editing.get(contentsId) !== at) return
        at.bar = null
        const value = outcome && typeof outcome === 'object' && 'value' in outcome ? (outcome as { value: unknown }).value : null
        // Done on the bar ends edit mode; the bar gone some other way (the overlay reloaded) comes back.
        if (value === 'done') this.#end(contentsId, at)
        else setTimeout(() => this.#editing.get(contentsId) === at && this.#showBar(contentsId, at), 250)
      },
      () => {
        if (this.#editing.get(contentsId) === at) at.bar = null
      },
    )
  }

  /** Every page and bar of a draft hears its notes again. */
  #notesChanged(packId: string): void {
    for (const [id, at] of this.#editing) {
      if (at.packId !== packId || !at.draft) continue
      const wc = at.tab.view.webContents
      if (!wc.isDestroyed()) wc.send(PACK_IPC.editMode, this.editState(at))
      this.#showBar(id, at)
    }
    this.#d.app.broadcast({ type: 'packContent', packId } satisfies PackContentEvent)
  }

  // ---- what the page's overlay asks for ----

  async onEdit(sender: WebContents, ctx: PackContext, payload: unknown): Promise<{ ok: boolean; error?: string }> {
    const at = this.#editing.get(sender.id)
    const message = editMessage.safeParse(payload)
    if (!at || at.packId !== ctx.packId || !message.success) return { ok: false }
    const m = message.data
    try {
      if (m.kind === 'exit') {
        this.#end(sender.id, at)
        return { ok: true }
      }
      if (m.kind === 'note' || m.kind === 'removeNote') {
        if (!at.draft || at.mode !== 'note' || !this.#d.canAsk()) return { ok: false }
        if (m.kind === 'note') this.#upsertNote(at.packId, m.note)
        else this.removeNote(at.packId, m.n)
        return { ok: true }
      }
      if (at.mode !== 'edit') return { ok: false }
      if (m.kind === 'set') this.set(at.packId, at.draft, at.appId, m.fieldId, m.value)
      else if (m.kind === 'image') await this.pickImage(at.packId, at.draft, at.appId, m.fieldId, at.win)
      else if (m.kind === 'panel') this.openSheet(at.packId, at.draft, at.appId, m.fieldId, at.win)
      else if (m.kind === 'ask') await this.#ask(sender, at, m)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  /** Pictures of a page: all of it, and close-ups around spots (in the page's CSS pixels of the view). */
  async #pictures(wc: WebContents, spots: Array<{ x: number; y: number; width: number; height: number; label: string }>, overview: string | null): Promise<MessageAttachment[]> {
    const out: MessageAttachment[] = []
    // A picture that can't be taken (the compositor's UnknownVizError, a view off screen) is left out: the message still goes.
    if (overview) {
      const image = await pageStill(wc, 'edit mode: the app')
      const whole = image ? attachment(image, overview) : null
      if (whole) out.push(whole)
    }
    const view = await wc.executeJavaScript('[innerWidth, innerHeight]', true).catch(() => [0, 0]) as [number, number]
    for (const spot of spots) {
      const w = Math.max(spot.width + 48, 320)
      const h = Math.max(spot.height + 48, 200)
      const x = Math.max(0, Math.min(spot.x + spot.width / 2 - w / 2, view[0] - w))
      const y = Math.max(0, Math.min(spot.y + spot.height / 2 - h / 2, view[1] - h))
      const width = Math.min(w, view[0])
      const height = Math.min(h, view[1])
      if (width < 8 || height < 8) continue
      const image = await pageStill(wc, 'edit mode: a spot', { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) })
      const crop = image ? attachment(image, spot.label) : null
      if (crop) out.push(crop)
    }
    return out.slice(0, 4)
  }

  /** "Ask …" from edit mode: a spot of the app goes to the chat that builds it, or to a new Creator chat about the installed pack. */
  async #ask(wc: WebContents, at: Editing, m: { text: string; rect: { x: number; y: number; width: number; height: number }; element: string; path: string }): Promise<void> {
    if (!this.#d.canAsk()) throw new Error(mainT('content.error.noAi'))
    const manifest = this.#manifest(at.packId, at.draft)
    const app = manifest?.contributes.apps?.find((a) => a.id === at.appId)
    const name = app?.name ?? manifest?.name ?? at.packId
    const pictures = await this.#pictures(wc, [{ ...m.rect, label: mainT('content.ask.crop') }], mainT('content.ask.whole'))
    const text = m.text ? mainT('content.ask.message', { app: name, text: m.text, element: m.element, path: m.path }) : mainT('content.ask.messageEmpty', { app: name, element: m.element, path: m.path })
    const chatId = at.draft ? this.#d.studio.ensureChat(at.packId) : null
    if (chatId) {
      this.#d.app.agent.send(chatId, text, pictures)
      return
    }
    const installed = this.#d.store.get(at.packId)
    const context = `${BUILD_CONTEXT}\n\nThe pack to change is "${at.packId}"${installed ? ` (installed ${installed.manifest.version})` : ''}. Start with create_pack with that id: its draft starts from the installed files. Then read ${PACK_MANIFEST_FILE} and the app's files before you change them.`
    this.#d.app.agent.startChat(text, { context, open: 'panel', creator: true, attachments: pictures })
  }

  // ---- notes ----

  notes(packId: string): PackNote[] {
    return (this.#notes.get(packId)?.list ?? []).map((n) => ({ ...n }))
  }

  #upsertNote(packId: string, note: Omit<PackNote, 'state'>): void {
    const notes = this.#notes.get(packId) ?? { list: [], next: 1, sentAt: null }
    this.#notes.set(packId, notes)
    const existing = note.n > 0 ? notes.list.find((n) => n.n === note.n) : undefined
    if (existing) {
      if (existing.state !== 'open') return
      existing.text = note.text
    } else {
      if (notes.list.filter((n) => n.state === 'open').length >= PACK_CONTENT_LIMITS.notes) throw new Error(mainT('content.error.tooManyNotes', { count: PACK_CONTENT_LIMITS.notes }))
      notes.list.push({ n: notes.next++, text: note.text, x: note.x, y: note.y, element: note.element, path: note.path, state: 'open' })
    }
    this.#notesChanged(packId)
  }

  removeNote(packId: string, n: number): PackNote[] {
    const notes = this.#notes.get(packId)
    if (notes) notes.list = notes.list.filter((x) => x.n !== n)
    this.#notesChanged(packId)
    return this.notes(packId)
  }

  clearNotes(packId: string): PackNote[] {
    const notes = this.#notes.get(packId)
    if (notes) notes.list = notes.list.filter((x) => x.state === 'open')
    if (notes && notes.list.length === 0) notes.next = 1
    this.#notesChanged(packId)
    return this.notes(packId)
  }

  /** Sends the open notes to the draft's chat: one message, with the app and its numbered pins, and close-ups. How many went. */
  async sendNotes(packId: string): Promise<number> {
    const notes = this.#notes.get(packId)
    const open = notes?.list.filter((n) => n.state === 'open') ?? []
    if (!notes || open.length === 0) return 0
    if (!this.#d.canAsk()) throw new Error(mainT('content.error.noAi'))
    const page = [...this.#editing.entries()].find(([, at]) => at.packId === packId && at.draft)
    const wc = page ? page[1].tab.view.webContents : (this.#d.runtime.draftTabs(packId)[0]?.view.webContents ?? null)
    let pictures: MessageAttachment[] = []
    if (wc && !wc.isDestroyed()) {
      // The pins show in the picture: the page is in note mode while it is taken.
      if (page && page[1].mode !== 'note') this.setMode(page[1].tab.id, 'note')
      await new Promise((r) => setTimeout(r, 120))
      const scroll = (await wc.executeJavaScript('[scrollX, scrollY]', true).catch(() => [0, 0])) as [number, number]
      const spots = open.slice(0, 3).map((n) => ({ x: n.x - scroll[0] - 4, y: n.y - scroll[1] - 4, width: 8, height: 8, label: mainT('content.notes.crop', { n: n.n }) }))
      pictures = await this.#pictures(wc, spots, mainT('content.notes.whole'))
    }
    const manifest = this.#manifest(packId, true)
    const name = manifest?.name ?? packId
    const list = open.map((n) => mainT('content.notes.item', { n: n.n, text: n.text, element: n.element })).join('\n')
    const chatId = this.#d.studio.ensureChat(packId)
    this.#d.app.agent.send(chatId, mainT('content.notes.message', { app: name, list }), pictures)
    for (const n of open) n.state = 'sent'
    notes.sentAt = this.#now()
    this.#notesChanged(packId)
    return open.length
  }

  /** A companion's reply that changed the draft ended: the notes it was sent show as done. */
  replyEnded(packId: string): void {
    const notes = this.#notes.get(packId)
    if (!notes?.sentAt) return
    const landed = this.#d.studio.changes(packId).some((c) => c.author.kind === 'companion' && !c.open && c.at >= (notes.sentAt as number))
    if (!landed) return
    for (const n of notes.list) if (n.state === 'sent') n.state = 'done'
    notes.sentAt = null
    this.#notesChanged(packId)
  }
}
