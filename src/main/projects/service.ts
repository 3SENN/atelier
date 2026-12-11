/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The `projects` service (src/shared/projects.ts): New app's "Build in a
// project folder", the chat's folder, Pack it, and Continue in a project
// folder… for a draft built in the Studio. Wired by the packs feature, which
// owns the store and the Studio the draft shows in. It also tells the store
// which drafts are a folder's copy, so nothing but that copy writes them.
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { PACK_ID_PATTERN, PACK_MANIFEST_FILE } from '@shared/packs'
import { moveOffered, PROJECT_NAME_MAX, projectsOffered, type ProjectPackResult, type ProjectStartInput, type ProjectFoldersServices, type ProjectTemplate, type ProjectView } from '@shared/projects'
import type { AppContext } from '../features/types'
import { mainT } from '../i18n/mainT'
import { log } from '../log'
import { slugifyPackId } from '../packs/service'
import { defaultProjectFolder, isEmptyDir, projectFolderName, projectManifest, scaffoldProject, templateForDraft, writeDraftToFolder, type MirrorStore, type ProjectMirror, type ProjectRecord, type ProjectRegistry } from './folders'

type Methods = ProjectFoldersServices['projectFolders']

/** What a draft that moves into a folder needs to say of itself (PackStore.draft has it). */
interface DraftForMove {
  files: Map<string, Buffer> | null
  /** What PackStore.draft says of the manifest: its name, its description and its apps' builds. */
  manifest: { name: string; description?: string; contributes?: { apps?: ReadonlyArray<{ build?: unknown }> } } | null
}

/** The folder picker's words and where it opens. */
export interface FolderPick {
  defaultPath: string
  title: string
  message: string
  buttonLabel: string
}

export interface ProjectsServiceDeps {
  store: Omit<MirrorStore, 'draft'> & {
    get(id: string): unknown
    setDraftChat(id: string, chatId: string): void
    draftChat(id: string): string | null
    draft(id: string): DraftForMove
    /** The store's lock on project drafts (PackStore.lockProjectDrafts); the service says which drafts it covers. */
    lockProjectDrafts?(lookup: (id: string) => string | null): void
  }
  app: Pick<AppContext, 'settings' | 'agent' | 'broadcast'>
  registry: ProjectRegistry
  mirror: ProjectMirror
  home: string
  /** Shows a folder in Finder or Explorer. */
  reveal(dir: string): void
  /** The engine a chat runs on (its setup's); by default the agent's view of it. */
  chatEngine?(chatId: string): string | null
  /** Picks the folder a draft moves into, so the person confirms it; null when cancelled. By default a folder dialog on the focused window. */
  pickFolder?(pick: FolderPick): Promise<string | null>
  now?: () => number
}

/** The folder dialog, on the window in front (the one the person asked from). */
async function electronPickFolder(pick: FolderPick): Promise<string | null> {
  const { BrowserWindow, dialog } = await import('electron')
  const options = { properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>, defaultPath: pick.defaultPath, title: pick.title, message: pick.message, buttonLabel: pick.buttonLabel }
  const owner = BrowserWindow.getFocusedWindow()
  const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
  return picked.canceled ? null : (picked.filePaths[0] ?? null)
}

/** A short app name from what the person asked for: its first words. */
export function nameFromDescription(description: string): string {
  const words = description.replace(/\s+/g, ' ').trim().split(' ').slice(0, 5).join(' ')
  return projectFolderName(words.replace(/[.,;:!?]+$/, '')).slice(0, 40)
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** What moving a draft into a folder may be asked from: the Studio (not while the chat works), or the chat itself through its tool. */
export interface MoveFrom {
  /** The chat that asks (move_to_project_folder): it must be the draft's, and it is working by then. */
  chatId?: string
}

export type ProjectsService = Omit<Methods, 'chooseFolder' | 'continueInFolder'> & {
  continueInFolder(packId: string, from?: MoveFrom): Promise<ProjectView | null>
  watchAll(): void
}

export function createProjectsService(deps: ProjectsServiceDeps): ProjectsService {
  const { store, registry, mirror } = deps
  const now = deps.now ?? Date.now
  const view = (chatId: string, record: ProjectRecord): ProjectView => ({ chatId, dir: record.dir, packId: record.packId, template: record.template, exists: isDir(record.dir) })
  const offered = (): boolean => projectsOffered(deps.app.settings.get() as Parameters<typeof projectsOffered>[0])
  const forDraft = (packId: string): { chatId: string; record: ProjectRecord } => {
    const found = PACK_ID_PATTERN.test(packId) ? registry.forPack(packId) : null
    if (!found) throw new Error(mainT('projects.error.notProject'))
    return found
  }
  // A project's draft is its folder's copy: the store refuses every other write to it, naming the folder.
  // Only while that copy is kept: with project folders turned off, or the folder gone, the draft is editable again.
  store.lockProjectDrafts?.((id) => {
    const dir = registry.forPack(id)?.record.dir ?? null
    return dir && offered() && isDir(dir) ? dir : null
  })
  const chatEngine =
    deps.chatEngine ??
    ((chatId: string): string | null => {
      try {
        return deps.app.agent.view(chatId).setup.engine
      } catch {
        return null
      }
    })
  /** The chat a draft moves with, or why it can't move. */
  const movable = (packId: string, from: MoveFrom): string => {
    if (!PACK_ID_PATTERN.test(packId) || !store.hasDraft(packId)) throw new Error(mainT('projects.error.noDraft'))
    if (registry.forPack(packId)) throw new Error(mainT('projects.error.already'))
    const chatId = store.draftChat(packId)
    if (!chatId || (from.chatId !== undefined && from.chatId !== chatId)) throw new Error(mainT('projects.error.otherChat'))
    if (registry.get(chatId)) throw new Error(mainT('projects.error.already'))
    if (!moveOffered(deps.app.settings.get() as Parameters<typeof moveOffered>[0], chatEngine(chatId))) throw new Error(mainT('projects.error.moveOff'))
    // From the Studio, the chat must be quiet: a reply still writing the draft would lose what it writes after the copy.
    if (from.chatId === undefined && deps.app.agent.isRunning(chatId)) throw new Error(mainT('projects.error.busy'))
    return chatId
  }
  /** The picker, opened on ~/Atelier Projects/<name>: made for the dialog to show, and taken away again when another folder (or none) was picked. */
  const pick = async (suggested: string): Promise<string | null> => {
    const made = !existsSync(suggested)
    if (made) mkdirSync(suggested, { recursive: true })
    let picked: string | null = null
    try {
      picked = await (deps.pickFolder ?? electronPickFolder)({ defaultPath: suggested, title: mainT('projects.move.title'), message: mainT('projects.move.message'), buttonLabel: mainT('projects.move.button') })
      return picked
    } finally {
      if (made && (picked === null || resolve(picked) !== suggested) && isEmptyDir(suggested)) {
        try {
          // Empty but for what Finder leaves (.DS_Store), so nothing of the person's goes.
          rmSync(suggested, { recursive: true, force: true })
        } catch {
          // Left as an empty folder: nothing of the person's is lost.
        }
      }
    }
  }

  return {
    defaultFolder: (name, description) => defaultProjectFolder(deps.home, name.trim() || (description.trim() ? nameFromDescription(description) : '') || 'My app'),

    start(input: ProjectStartInput) {
      if (!offered()) throw new Error(mainT('projects.error.off'))
      const description = input.description.trim()
      if (!description) throw new Error(mainT('projects.error.empty'))
      const name = (input.name?.trim() || nameFromDescription(description)).slice(0, PROJECT_NAME_MAX)
      const dir = input.folder ? resolve(input.folder) : defaultProjectFolder(deps.home, name)
      if (!isAbsolute(dir)) throw new Error(mainT('projects.error.folder'))
      // A folder that is a project already keeps its manifest and its id, unless another draft has that id.
      const existing = existsSync(join(dir, PACK_MANIFEST_FILE)) ? projectManifest(dir) : null
      const own = typeof existing?.id === 'string' && PACK_ID_PATTERN.test(existing.id) ? existing.id : null
      const taken = (id: string): boolean => store.hasDraft(id) || store.get(id) !== undefined
      const sameFolder = own ? registry.forPack(own)?.record.dir === dir : false
      const packId = own && (sameFolder || !taken(own)) ? own : slugifyPackId(own ?? projectFolderName(basename(dir)), taken)
      const made = scaffoldProject(dir, input.template, { id: packId, name, description: description.slice(0, 300) })
      const template: ProjectTemplate | null = made.created ? input.template : null
      // The draft first, so the Studio has something to show when the chat opens.
      const copied = mirror.sync(packId, dir)
      if (copied.problems.length > 0) log.info('packs', 'Some project files stay out of its draft', { count: copied.problems.length })
      const chatId = deps.app.agent.startChat(mainT('projects.chat.message', { description }), {
        ...(input.companionId ? { companionId: input.companionId } : {}),
        context: mainT('projects.chat.context', { dir, id: packId }),
        open: 'none',
        creator: true,
      })
      // Saved before the chat's first message reaches Claude Code, which reads it at launch: the engine
      // finds its CLI (an await) before it launches, and this runs before any of that.
      registry.set(chatId, { dir, packId, template, at: now() })
      store.setDraftChat(packId, chatId)
      mirror.watch(packId, dir)
      deps.app.broadcast({ type: 'studio', draftId: packId })
      return { chatId, packId, dir }
    },

    forChat(chatId) {
      const record = registry.get(chatId)
      return record ? view(chatId, record) : null
    },

    forDraft(packId) {
      const found = PACK_ID_PATTERN.test(packId) ? registry.forPack(packId) : null
      return found ? view(found.chatId, found.record) : null
    },

    packIt(packId): ProjectPackResult {
      const { record } = forDraft(packId)
      if (!isDir(record.dir)) throw new Error(mainT('projects.error.gone', { dir: record.dir }))
      const result = mirror.sync(packId, record.dir)
      deps.app.broadcast({ type: 'studio', draftId: packId })
      return result
    },

    reveal(packId) {
      const { record } = forDraft(packId)
      if (!isDir(record.dir)) throw new Error(mainT('projects.error.gone', { dir: record.dir }))
      deps.reveal(record.dir)
    },

    async continueInFolder(packId, from = {}) {
      movable(packId, from)
      const manifest = store.draft(packId).manifest
      const name = (manifest?.name ?? packId).slice(0, PROJECT_NAME_MAX)
      const picked = await pick(defaultProjectFolder(deps.home, name))
      if (!picked) return null
      const dir = resolve(picked)
      // Asked again: the person may have taken a while over the folder.
      const chatId = movable(packId, from)
      const draft = store.draft(packId)
      if (!draft.files) throw new Error(mainT('projects.error.noDraft'))
      const template: ProjectTemplate = templateForDraft(draft.manifest, draft.files)
      const written = writeDraftToFolder(dir, draft.files, template, { id: packId, name, description: (draft.manifest?.description ?? '').slice(0, 300) })
      log.info('packs', 'A draft moved into a project folder', { files: written.files.length, added: written.added.length })
      // The folder is the source from here: the draft is its copy, and the chat's next message runs Claude Code there.
      const record: ProjectRecord = { dir, packId, template, at: now() }
      registry.set(chatId, record)
      store.setDraftChat(packId, chatId)
      mirror.sync(packId, dir, { create: false })
      mirror.watch(packId, dir)
      deps.app.broadcast({ type: 'studio', draftId: packId })
      return view(chatId, record)
    },

    /** Watches every project's folder while project folders are on; none while they are off. */
    watchAll() {
      if (!offered()) {
        mirror.dispose()
        return
      }
      for (const record of registry.projects()) {
        if (!store.hasDraft(record.packId) || !isDir(record.dir)) continue
        try {
          // Changes made while Atelier was closed reach the draft first.
          mirror.sync(record.packId, record.dir)
        } catch (err) {
          log.warn('packs', 'A project folder could not be copied into its draft', { error: err instanceof Error ? err.message : String(err) })
        }
        mirror.watch(record.packId, record.dir)
      }
    },
  }
}

