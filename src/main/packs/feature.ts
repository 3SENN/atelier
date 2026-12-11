/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Packs in main (docs/packs.md): the store, the runtime (sandbox, bridge,
// tool host, contribution sync), the service and the builder tools. The
// services that need a window (file pickers, Reveal in Finder, panels in this
// window) come from window(); index.ts binds the merged services and the
// companion exporter once every feature has started.
import { randomUUID } from 'node:crypto'
import { registerMenuContribution } from '@shared/menuModel'
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { app as electronApp, dialog, safeStorage, shell, type Session } from 'electron'
import type { StudioServices } from '@shared/studio'
import type { PackConnectionServices } from '@shared/packConnections'
import type { PackContentServices } from '@shared/packContent'
import { APP_PACK_LIMITS, DEFAULT_PACK_INDEXES, FEATURED_PACKS, acceptsFile, PACK_APP_FILE_EXTENSION, PACK_ARCHIVE_EXTENSIONS, PACK_FILE_EXTENSION, PACK_MANIFEST_FILE, PACK_WORLD_FILE_EXTENSION, packsPageUrl, type PacksServices } from '@shared/packs'
import { projectsOffered } from '@shared/projects'
import { WORLDS_PACK_ID } from '@shared/worlds'
import type { Services } from '@shared/services'
import type { AppContext, Feature, ServiceParts, SessionInfo } from '../features/types'
import { mainT } from '../i18n/mainT'
import { log } from '../log'
import { mayPreload, onResourceChange, resourceState, type SaverState } from '../resourceSaver'
import { onSessionEnd } from '../system/sessionEnd'
import { registerResetStep } from '../reset'
import { registerStorageCategory } from '../storage'
import { pathSize } from '../coreStorage'
import { registerPageMenuSection } from '../pageMenu'
import { registerPackAgentTools } from './agentTools'
import { companionHandoff, openForCompanion } from './companionFiles'
import { DevLinks } from './devLinks'
import { PackEditor } from './editMode'
import type { CastSource } from './runtime'
import { registerPackBuilderTools, runDraftChecks } from './builder'
import { PackFileError } from './files'
import { featuredOffered, organisationPolicy, packPolicyFrom } from './policy'
import { firstPartyPacks } from './firstParty'
import { PacksRuntime } from './runtime'
import { BUILD_CONTEXT, createPacksService } from './service'
import { hotUpdatePage } from './hotClient'
import { Studio, planHotUpdate } from './studio'
import { AuthorKey, TrustedKeys, type KeyVault } from './signing'
import type { SecretCipher } from './secrets'
import { createServerIndicator } from './serverBar'
import { PACK_SECRETS_FILE, PACK_SIGNINS_FILE, PackStore } from './store'
import { ProjectMirror, projectRegistry, projectsRoot } from '../projects/folders'
import { createProjectsService } from '../projects/service'

type Ns = PacksServices['packs']
type StudioNs = StudioServices['studio']

interface Binding {
  services: Services | null
  installSession: ((session: Session, info: SessionInfo) => void) | null
  companionText(id: string): string | null
  companionName(id: string): string | null
  /** The companions an app may cast (docs/apps.md › The cast): visible ones, with what speak needs; never memory. */
  cast: CastSource | null
}

let bound: Binding = { services: null, installSession: null, companionText: () => null, companionName: () => null, cast: null }
let afterBind: (() => void) | null = null
let current: { store: PackStore; runtime: PacksRuntime; service: ReturnType<typeof createPacksService>; serverBar: ReturnType<typeof createServerIndicator>; studio: Studio; editor: PackEditor } | null = null

/** index.ts calls this once the services are merged: pack companions, connectors and routines go through them, and pack partitions get the webRequest mux. */
export function bindPacks(binding: Partial<Binding>): void {
  bound = { ...bound, ...binding }
  afterBind?.()
}

const opened = new Map<string, import('@shared/packs').PackReview | { error: string }>()

/** A double-clicked .atelierpack or .atelierapp: its review, shown on atelier://packs in this window. */
export function openPackFile(path: string, win: import('../features/types').WindowContext | null): void {
  if (!current || !win) return
  let token: string
  try {
    if (statSync(path).size > APP_PACK_LIMITS.packBytes + 1024 * 1024) throw new PackFileError(mainT('packs.error.tooBig'))
    const review = current.service.reviewArchive(readFileSync(path), { kind: 'file' })
    opened.set(review.token, review)
    token = review.token
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    log.warn('packs', 'An opened pack file could not be read', { error: message })
    // The page says what went wrong with which file, rather than opening on nothing.
    token = randomUUID()
    opened.set(token, { error: mainT('packs.error.openFile', { name: basename(path), reason: message }) })
  }
  win.tabs.openInternal(`${packsPageUrl()}?opened=${token}`, { newTab: true })
}

/** The running packs (smoke checks); null before start-up. */
export function packsRuntime(): typeof current {
  return current
}

function keyVault(smoke: boolean): KeyVault {
  return {
    encrypt(plain) {
      if (safeStorage.isEncryptionAvailable()) return safeStorage.encryptString(plain.toString('base64'))
      if (smoke) return Buffer.from(plain.toString('base64'))
      throw new PackFileError(mainT('packs.error.keychain'))
    },
    decrypt(sealed) {
      if (safeStorage.isEncryptionAvailable()) return Buffer.from(safeStorage.decryptString(sealed), 'base64')
      if (smoke) return Buffer.from(sealed.toString('utf8'), 'base64')
      throw new PackFileError(mainT('packs.error.keychain'))
    },
  }
}

/** The keys people enter for packs' secrets (docs/apps.md › Keys): the system keychain, or in a smoke run (a throwaway profile) plain text. */
function secretCipher(smoke: boolean): SecretCipher {
  return {
    available: () => safeStorage.isEncryptionAvailable() || smoke,
    encrypt: (text) => (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : Buffer.from(text, 'utf8')),
    decrypt: (data) => (safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(data) : data.toString('utf8')),
  }
}

export function createPacksFeature(): Feature {
  const stops: Array<() => void> = []

  return {
    name: 'packs',
    app(app: AppContext): ServiceParts {
      // The community index comes with Atelier, but never into a smoke run, which reaches nothing outside the machine.
      const store = new PackStore(app.dataDir, { firstParty: firstPartyPacks(), cipher: secretCipher(app.smoke), ...(app.smoke ? {} : { defaultIndexes: DEFAULT_PACK_INDEXES }) })
      const author = new AuthorKey(store.root, keyVault(app.smoke))
      const trusted = new TrustedKeys(store.root)
      const serverBar = createServerIndicator(app)
      // Short of memory or on battery, with that saver on: what is only kept for speed (idle tool hosts) goes.
      const lighter = (state: SaverState = resourceState()): boolean => {
        const s = app.settings.get()
        return !mayPreload(state, { memorySaver: s.memorySaver, energySaver: s.energySaver })
      }
      const runtime = new PacksRuntime({ store, app, preload: join(__dirname, '../preload/pack.js'), installSession: () => bound.installSession, cast: () => bound.cast, serverIndicator: serverBar, lighter: () => lighter() })
      const service = createPacksService({ store, runtime, author, trusted, app, services: () => bound.services, companionText: (id) => bound.companionText(id) })
      // The Studio (docs/studio.md): drafts running beside their Creator chats, with their history and checks.
      // Edit mode (docs/studio.md › Edit mode and notes) hears of its content edits and of replies that end.
      let editor: PackEditor | null = null
      const studio = new Studio({
        store,
        runtime,
        app,
        startChat: (id, name) =>
          app.agent.startChat(mainT('packs.remix.message', { name }), { context: `${BUILD_CONTEXT}

The draft to work on is "${id}". Start with read_pack_file("${id}", "${PACK_MANIFEST_FILE}") and ask what to change if the person hasn't said.`, open: 'none', creator: true }),
        aiOn: () => app.settings.get().aiEnabled !== false,
        // Run checks plays the first app for two seconds: what it looks like when it opens, and a moment later.
        check: (id, signal) => {
          const hasApp = (store.draft(id).manifest?.contributes.apps?.length ?? 0) > 0
          return runDraftChecks({ store, runtime, app }, id, { ...(hasApp ? { playtest: { steps: [{ capture: 'start' }, { wait: 2_000 }, { capture: 'after 2 seconds' }] } } : {}), chatId: null, companionId: null, signal })
        },
        broadcast: (draftId) => app.broadcast({ type: 'studio', draftId }),
        contentChanged: (draftId) => editor?.draftContentChanged(draftId),
        replyEnded: (draftId) => editor?.replyEnded(draftId),
      })
      stops.push(() => studio.dispose())
      // Project folders (developer mode, src/shared/projects.ts): a folder on disk runs as its draft in the Studio,
      // copied in a moment after each change, while Claude Code builds in it.
      const projectMirror = new ProjectMirror(store, (draftId) => app.broadcast({ type: 'studio', draftId }))
      const projects = createProjectsService({ store, app, registry: projectRegistry(app.dataDir), mirror: projectMirror, home: electronApp.getPath('home'), reveal: (dir) => void shell.openPath(dir) })
      const onProjectSettings = (next: { claudeCodeProjects?: boolean; engine?: string; aiEnabled?: boolean }, previous: { claudeCodeProjects?: boolean; engine?: string; aiEnabled?: boolean }): void => {
        if (next.claudeCodeProjects !== previous.claudeCodeProjects || next.engine !== previous.engine || next.aiEnabled !== previous.aiEnabled) projects.watchAll()
      }
      app.settings.on('changed', onProjectSettings)
      stops.push(() => void app.settings.off('changed', onProjectSettings), () => projectMirror.dispose())
      if (!app.smoke) projects.watchAll()
      const companionNow = (): string => {
        const id = bound.cast?.activeId()
        return (id ? bound.companionName(id) : null) ?? mainT('content.companion')
      }
      // ST-71: with AI off, edit mode still edits content by hand, but offers no Ask and no notes to the companion.
      const packEditor = new PackEditor({ store, runtime, studio, app, companionName: companionNow, canAsk: () => app.settings.get().aiEnabled !== false })
      editor = packEditor
      // The AI switch reaches edit mode that is already on: Ask and notes come and go with it.
      const onSettings = (next: { aiEnabled?: boolean }, previous: { aiEnabled?: boolean }): void => {
        if ((next.aiEnabled !== false) !== (previous.aiEnabled !== false)) packEditor.canAskChanged()
      }
      app.settings.on('changed', onSettings)
      stops.push(() => void app.settings.off('changed', onSettings))
      runtime.content = { page: (sender, ctx) => packEditor.pageInfo(sender, ctx), edit: (sender, ctx, payload) => packEditor.onEdit(sender, ctx, payload) }
      stops.push(
        () => {
          runtime.content = null
          packEditor.dispose()
        },
        // Right-click on an app: Edit this app, Leave notes, Stop editing.
        registerPageMenuSection({ id: 'packs:edit', order: 35, build: (_params, tab) => packEditor.menuItems(tab) }),
      )
      current = { store, runtime, service, serverBar, studio, editor: packEditor }
      // Checking big apps' files at start-up waits while a saver holds back (they're checked before they're served).
      store.holdBack = () => lighter()
      stops.push(
        onResourceChange((state, before) => {
          if (lighter(state) && !lighter(before)) runtime.tools.lighten()
          if (!lighter(state) && lighter(before)) void store.verifyNow()
        }),
      )
      // Pack storage and logs go to disk a moment after they change: what is still waiting goes when Atelier quits,
      // and when Windows ends the session, which sends no before-quit.
      const flush = (): void => store.flush()
      electronApp.on('before-quit', flush)
      stops.push(() => electronApp.off('before-quit', flush), onSessionEnd(flush))
      // Worlds: Share… in the viewer saves an .atelierworld, a signed pack holding just the world.
      runtime.worldShare = async (ref, contents) => {
        const { name, data } = service.exportWorld(ref)
        let target: string | null
        if (app.smoke) target = join(mkdtempSync(join(tmpdir(), 'atelier-smoke-worlds-')), name)
        else {
          const owner = app.windows.fromWebContents(contents.id)?.window ?? app.windows.focused()?.window
          const options = { defaultPath: join(electronApp.getPath('downloads'), name), filters: [{ name: mainT('packs.file.worldFilter'), extensions: [PACK_WORLD_FILE_EXTENSION] }] }
          const picked = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
          target = picked.canceled || !picked.filePath ? null : picked.filePath
        }
        if (!target) return null
        writeFileSync(target, data)
        return target
      }
      app.featuredFor = (file) =>
        FEATURED_PACKS.filter((f) => !store.get(f.id) && featuredOffered(store.policy, f.id) && f.accept.length > 0 && acceptsFile(f.accept, file.name, file.type)).map((f) => f.apps[0]?.name ?? f.id)
      registerPackAgentTools({
        store,
        runtime,
        handoff: (ctx) => companionHandoff(app, ctx),
        openIn: (ctx, ref, appName) => openForCompanion(app, ctx, ref, appName),
        projectsOffered: () => projectsOffered(app.settings.get() as Parameters<typeof projectsOffered>[0]),
        moveToProject: async (ctx, packId) => {
          const moved = await projects.continueInFolder(packId, { chatId: ctx.chatId })
          return moved ? { dir: moved.dir, packId: moved.packId } : null
        },
      })
      registerPackBuilderTools({
        store,
        runtime,
        app,
        companionName: (id) => bound.companionName(id),
        isOwn: (id) => {
          const pack = store.get(id)
          return Boolean(pack && (pack.entry.source.kind === 'draft' || (pack.entry.keyId && pack.entry.keyId === author.keyId())))
        },
        studio,
      })

      let pending: ReturnType<typeof setTimeout> | null = null
      const publish = (): void => {
        if (pending) clearTimeout(pending)
        pending = setTimeout(() => {
          pending = null
          try {
            app.broadcast({ type: 'packs', state: service.stateNow() })
          } catch (err) {
            log.warn('packs', 'Publishing the packs state failed', { error: err instanceof Error ? err.message : String(err) })
          }
        }, 150)
      }
      // Developer mode: a linked folder reloads on change, and its open tabs and tool host with it.
      // A React app's change goes in place where it can (docs/studio.md › Hot updates), as in the Studio.
      const devLinks = new DevLinks(store, (id, change) => {
        runtime.tools.reset(id)
        const plan = change ? planHotUpdate(change.manifest, change.before, change.after) : null
        if (!plan) return runtime.reloadPages(id)
        for (const page of runtime.pages(id)) {
          void hotUpdatePage(page, plan).then((took) => {
            if (!took && !page.isDestroyed()) page.reloadIgnoringCache()
          })
        }
      })
      stops.push(() => devLinks.dispose())
      // Store changes come in bursts (an install, an update check, a companion writing a draft's files): which
      // packs run is worked out again at once, and everything else is synced once, after the burst.
      // A microtask, not a later macrotask: a burst from one install or update is still synced once, but
      // always before any IPC call or timer runs, so nothing can use a pack that runs (invalidate says so at
      // once) before its tools, tool host and Open with entries exist. With setImmediate, a call in that gap
      // started a tool host the late sync then tore down mid-load.
      let syncing = false
      let stopped = false
      const onChanged = (): void => {
        runtime.invalidate()
        if (syncing) return
        syncing = true
        queueMicrotask(() => {
          syncing = false
          if (stopped) return
          runtime.sync()
          devLinks.sync()
          publish()
        })
      }
      stops.push(() => {
        stopped = true
      })
      store.on('changed', onChanged)
      store.on('shown', publish)
      // A log line changes only that pack's log: its page reads it again (at most twice a second), and the
      // whole state, which reads every draft and pack, isn't built for it.
      const logTimers = new Map<string, ReturnType<typeof setTimeout>>()
      const onLog = (id: string): void => {
        if (logTimers.has(id)) return
        logTimers.set(
          id,
          setTimeout(() => {
            logTimers.delete(id)
            app.broadcast({ type: 'pack-log', packId: id })
          }, 500),
        )
      }
      store.on('log', onLog)
      stops.push(
        () => store.off('changed', onChanged),
        () => store.off('shown', publish),
        () => store.off('log', onLog),
        () => {
          for (const t of logTimers.values()) clearTimeout(t)
          logTimers.clear()
        },
      )
      runtime.sync()
      afterBind = () => runtime.sync()
      // The organisation's policy, read in the background (never in the way of start-up); nothing happens without one.
      void organisationPolicy(app.smoke)
        .then(packPolicyFrom)
        .then(async ({ policy, problems }) => {
          for (const p of problems) log.warn('packs', 'An organisation policy value was ignored', { problem: p })
          if (!policy.managed) return
          store.setPolicy(policy)
          for (const p of await service.applyPolicy()) log.warn('packs', 'A pack the policy installs could not be installed', { problem: p })
        })
        .catch((err: unknown) => log.warn('packs', 'The organisation policy could not be applied', { error: err instanceof Error ? err.message : String(err) }))

      // Settings › Your data and Reset Atelier: the packs folder (your author key only with the secrets).
      const removePacks = async (dryRun: boolean, secrets: boolean): Promise<{ removed: string[] }> => {
        const { readdirSync, rmSync, existsSync } = await import('node:fs')
        if (!existsSync(store.root)) return { removed: [] }
        const isSecret = (n: string): boolean => n === 'author-key.json' || n === PACK_SECRETS_FILE || n === PACK_SIGNINS_FILE
        const names = readdirSync(store.root).filter((n) => (secrets ? isSecret(n) : !isSecret(n)))
        if (!dryRun) {
          // What storage and the logs still hold back would otherwise be written into the emptied folder.
          if (!secrets) store.dropPending()
          for (const n of names) rmSync(join(store.root, n), { recursive: true, force: true })
          for (const p of store.all()) if (!p.firstParty) void runtime.sandbox.clear(p.manifest.id)
        }
        if (!dryRun && secrets) {
          store.secrets.reload()
          store.signInFile.reload()
        }
        return { removed: names.map((n) => join('packs', n)) }
      }
      // AP-02: the Packs page from the menus: the main menu's tools, and the menu bar's Extensions menu after the Web Store's rows.
      const openPacks = (itemId: string, windowId: number | null): void => {
        const win = (windowId !== null ? app.windows.get(windowId) : null) ?? app.windows.focused() ?? app.windows.all()[0]
        win?.tabs.openInternal(itemId === 'packs-browse' ? packsPageUrl({ tab: 'browse' }) : packsPageUrl())
      }
      stops.push(
        registerMenuContribution({ id: 'p-packs-main', target: 'main-menu:tools', build: () => [{ id: 'packs-open', label: mainT('packs.menu.entry'), icon: 'package' }], run: openPacks }),
        registerMenuContribution({
          id: 'p-packs-menu',
          target: 'extensions',
          build: () => [
            { id: 'packs-sep', label: '', type: 'separator' },
            { id: 'packs-open', label: mainT('packs.menu.manage') },
            { id: 'packs-browse', label: mainT('packs.menu.browse') },
          ],
          run: openPacks,
        }),
      )
      stops.push(
        registerStorageCategory({ id: 'packs', label: mainT('packs.storage.label'), order: 65, measure: () => pathSize(store.root) }),
        registerResetStep({ id: 'packs', order: 45, label: mainT('packs.storage.reset'), run: ({ dryRun }) => removePacks(dryRun, false) }),
        registerResetStep({ id: 'packs-author-key', order: 46, label: mainT('packs.storage.resetKey'), secrets: true, run: ({ dryRun }) => removePacks(dryRun, true) }),
      )

      if (!app.smoke) {
        // Updates: once a day while Atelier runs, the first look a minute after start. Not while a saver holds back
        // (on battery, short of memory): the look waits for the saver to let go, or for the next one.
        const check = (): void => {
          if (lighter()) return
          void service.checkUpdatesIfDue().catch((err: unknown) => log.warn('packs', 'Update check failed', { error: err instanceof Error ? err.message : String(err) }))
        }
        const first = setTimeout(check, 60_000)
        const every = setInterval(check, 6 * 60 * 60_000)
        first.unref?.()
        every.unref?.()
        stops.push(
          () => clearTimeout(first),
          () => clearInterval(every),
          onResourceChange((state, before) => {
            if (!lighter(state) && lighter(before)) check()
          }),
        )
      }

      const { stateNow: _s, summary: _m, reviewArchive: _r, exportArchive: _e, checkUpdatesIfDue: _c, ...methods } = service
      const openedReview: Ns['openedReview'] = (token) => {
        const review = opened.get(token) ?? null
        opened.delete(token)
        if (review && 'error' in review) throw new PackFileError(review.error)
        return review
      }
      const studioMethods: Omit<StudioNs, 'open' | 'addFiles' | 'importFolder'> = {
        forChat: (chatId) => studio.forChat(chatId),
        view: (id) => studio.view(id),
        files: (id) => studio.files(id),
        readFile: (id, path) => studio.readFile(id, path),
        writeFile: (id, path, text) => studio.writeFile(id, path, text),
        newFile: (id, path) => studio.newFile(id, path),
        deleteFile: (id, path) => studio.deleteFile(id, path),
        moveFile: (id, from, to) => studio.moveFile(id, from, to),
        changes: (id) => studio.changes(id),
        diff: (id, seq) => studio.diff(id, seq),
        goBack: (id, seq) => studio.goBack(id, seq),
        check: (id) => studio.check(id),
        frames: (id, run) => studio.runFrames(id, run),
        still: (id) => studio.still(id),
      }
      // Connections (docs/studio.md › Connections): where a pack's servers are, and how far it may reach.
      const connectionMethods: PackConnectionServices['packConnections'] = {
        view: (id, draft) => runtime.connectionsView(id, draft),
        set: (id, draft, connectionId, choice) => runtime.setConnection(id, draft, connectionId, choice),
        setReach: (id, draft, reach) => runtime.setReach(id, draft, reach),
        test: (url) => runtime.testConnection(url),
        servers: (kind) => runtime.serverOptions(kind),
        closed: (id) => runtime.connectClosed(id),
      }
      // Edit mode and notes (docs/studio.md › Edit mode and notes).
      const contentMethods: PackContentServices['packContent'] = {
        view: (id, draft) => packEditor.view(id, draft),
        set: (id, draft, appId, fieldId, value) => packEditor.set(id, draft, appId, fieldId, value),
        reset: (id, draft, appId, fieldId) => packEditor.reset(id, draft, appId, fieldId),
        pickImage: (id, draft, appId, fieldId) => packEditor.pickImage(id, draft, appId, fieldId),
        setMode: (tabId, mode) => packEditor.setMode(tabId, mode),
        edit: (id, draft, mode) => packEditor.edit(id, draft, mode),
        notes: (id) => packEditor.notes(id),
        removeNote: (id, n) => packEditor.removeNote(id, n),
        sendNotes: (id) => packEditor.sendNotes(id),
        clearNotes: (id) => packEditor.clearNotes(id),
        openSheet: (id, draft, appId, fieldId) => packEditor.openSheet(id, draft, appId, fieldId),
      }
      return { packs: { ...methods, openedReview } satisfies Ns, studio: studioMethods, packConnections: connectionMethods, packContent: contentMethods, projectFolders: projects }
    },
    window(win): ServiceParts {
      const exportDir = (): string => mkdtempSync(join(tmpdir(), 'atelier-smoke-packs-'))
      const need = (): NonNullable<typeof current> => {
        if (!current) throw new PackFileError(mainT('packs.error.notReady'))
        return current
      }
      const packs: Partial<Ns> = {
        async reviewFile() {
          const { service } = need()
          const smokeFile = process.env.ATELIER_SMOKE_PACK_FILE
          let file: string | null = null
          if (smokeFile && need().runtime && process.env.ATELIER_SMOKE) file = smokeFile
          else {
            const picked = await dialog.showOpenDialog(win.window, { properties: ['openFile'], filters: [{ name: mainT('packs.file.filter'), extensions: [...PACK_ARCHIVE_EXTENSIONS] }] })
            file = picked.canceled ? null : (picked.filePaths[0] ?? null)
          }
          if (!file) return null
          if (statSync(file).size > APP_PACK_LIMITS.packBytes + 1024 * 1024) throw new PackFileError(mainT('packs.error.tooBig'))
          return service.reviewArchive(readFileSync(file), { kind: 'file' })
        },
        async loadFolder() {
          const { service } = need()
          const smokeFolder = process.env.ATELIER_SMOKE_PACK_FOLDER
          let dir: string | null = null
          if (smokeFolder && process.env.ATELIER_SMOKE) dir = smokeFolder
          else {
            const picked = await dialog.showOpenDialog(win.window, { properties: ['openDirectory'], title: mainT('packs.devFolder.pick') })
            dir = picked.canceled ? null : (picked.filePaths[0] ?? null)
          }
          return dir ? service.reviewFolder(dir) : null
        },
        async exportPack(id, from, share) {
          const { service } = need()
          const image = share?.image ? Buffer.from(share.image.slice(share.image.indexOf(',') + 1), 'base64') : null
          const { name, data } = service.exportArchive(id, from, share ? { note: share.note?.trim() || null, image } : null, { content: share?.includeContent === true })
          let target: string | null
          if (process.env.ATELIER_SMOKE) target = join(exportDir(), name)
          else {
            const picked = await dialog.showSaveDialog(win.window, { defaultPath: join(electronApp.getPath('downloads'), name), filters: [{ name: mainT('packs.file.filter'), extensions: [[PACK_APP_FILE_EXTENSION, PACK_WORLD_FILE_EXTENSION].find((ext) => name.endsWith(`.${ext}`)) ?? PACK_FILE_EXTENSION] }] })
            target = picked.canceled || !picked.filePath ? null : picked.filePath
          }
          if (!target) return null
          writeFileSync(target, data)
          // The share image goes beside the file too, as companion Export does, for posting where the file is shared.
          if (image) {
            try {
              writeFileSync(target.replace(/\.[^./\\]+$/, '') + '.png', image)
            } catch (err) {
              log.warn('packs', 'The share image could not be saved beside the pack', { error: err instanceof Error ? err.message : String(err) })
            }
          }
          return target
        },
        async saveLog(id) {
          const { store } = need()
          const pack = store.require(id)
          const name = `${pack.manifest.id}-log.jsonl`
          const lines = store.logLines(id).map((l) => JSON.stringify(l)).join('\n')
          let target: string | null
          if (process.env.ATELIER_SMOKE) target = join(mkdtempSync(join(tmpdir(), 'atelier-smoke-log-')), name)
          else {
            const picked = await dialog.showSaveDialog(win.window, { defaultPath: join(electronApp.getPath('downloads'), name), filters: [{ name: mainT('packs.file.logFilter'), extensions: ['jsonl'] }] })
            target = picked.canceled || !picked.filePath ? null : picked.filePath
          }
          if (!target) return null
          writeFileSync(target, lines ? `${lines}\n` : '')
          return target
        },
        revealDraft(id) {
          const { store } = need()
          if (!store.hasDraft(id)) throw new PackFileError(mainT('packs.error.missingDraft'))
          shell.showItemInFolder(join(store.draftDir(id), PACK_MANIFEST_FILE))
        },
        openPanel(id, panelId, beside) {
          const { service, runtime } = need()
          service.prepareOpen(id)
          runtime.openPanel(id, panelId, win, beside === true)
        },
        openApp: (id, appId) => {
          const { service, runtime } = need()
          service.prepareOpen(id)
          runtime.openApp(id, appId, win)
        },
        openWorld(ref) {
          const { service, runtime } = need()
          if (service.prepareWorld(ref)) runtime.openApp(WORLDS_PACK_ID, 'main', win, `world=${encodeURIComponent(ref)}`)
        },
        openCard: (id, cardId) => need().runtime.openCard(id, cardId, win),
      }
      const studio: Partial<StudioNs> = {
        open: (id) => need().studio.open(id, win),
        async addFiles(id, folder) {
          const picked = await dialog.showOpenDialog(win.window, { properties: ['openFile', 'multiSelections'], title: mainT('studio.addFiles.pick') })
          if (picked.canceled) return []
          const files = picked.filePaths.slice(0, 50).map((path) => {
            if (statSync(path).size > APP_PACK_LIMITS.fileBytes) throw new PackFileError(mainT('studio.error.fileTooBig', { name: basename(path) }))
            return { name: basename(path), data: readFileSync(path) }
          })
          return need().studio.addFiles(id, folder, files)
        },
        async importFolder() {
          const smokeFolder = process.env.ATELIER_SMOKE_STUDIO_FOLDER
          let dir: string | null = null
          if (smokeFolder && process.env.ATELIER_SMOKE) dir = smokeFolder
          else {
            const picked = await dialog.showOpenDialog(win.window, { properties: ['openDirectory'], title: mainT('studio.import.pick') })
            dir = picked.canceled ? null : (picked.filePaths[0] ?? null)
          }
          return dir ? need().studio.importFolder(dir) : null
        },
      }
      // The window's own: its file picker, its Content sheet, its tab in front.
      const packContent: Partial<PackContentServices['packContent']> = {
        pickImage: (id, draft, appId, fieldId) => need().editor.pickImage(id, draft, appId, fieldId, win),
        openSheet: (id, draft, appId, fieldId) => need().editor.openSheet(id, draft, appId, fieldId, win),
        setMode: (tabId, mode) => need().editor.setMode(tabId ?? win.tabs.activeId(), mode),
      }
      // Project folders: the folder picker opens on this window, in ~/Atelier Projects when it exists.
      const projects = {
        async chooseFolder(): Promise<string | null> {
          const root = projectsRoot(electronApp.getPath('home'))
          const picked = await dialog.showOpenDialog(win.window, { properties: ['openDirectory', 'createDirectory'], title: mainT('projects.folder.pick'), ...(existsSync(root) ? { defaultPath: root } : {}) })
          return picked.canceled ? null : (picked.filePaths[0] ?? null)
        },
      }
      // A sleeping pack tab wakes in a fresh view: it needs its sandbox rules again.
      win.tabs.on('view-replaced', (tab) => current?.runtime.hardenTab(tab))
      return { packs, studio, packContent, projectFolders: projects }
    },
    tab(tab) {
      current?.runtime.hardenTab(tab)
    },
    dispose() {
      for (const stop of stops.splice(0)) {
        try {
          stop()
        } catch {
          // Already gone.
        }
      }
      current?.store.flush()
      current?.runtime.dispose()
      current = null
      afterBind = null
    },
  }
}
