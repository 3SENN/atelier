/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The `projects` service (src/shared/projects.ts): New app's "Build in a
// project folder", the chat's folder, and Pack it. Wired by the packs
// feature, which owns the store and the Studio the draft shows in.
import { existsSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { PACK_ID_PATTERN, PACK_MANIFEST_FILE } from '@shared/packs'
import { PROJECT_NAME_MAX, projectsOffered, type ProjectPackResult, type ProjectStartInput, type ProjectFoldersServices, type ProjectTemplate, type ProjectView } from '@shared/projects'
import type { AppContext } from '../features/types'
import { mainT } from '../i18n/mainT'
import { log } from '../log'
import { slugifyPackId } from '../packs/service'
import { defaultProjectFolder, projectFolderName, projectManifest, scaffoldProject, type MirrorStore, type ProjectMirror, type ProjectRecord, type ProjectRegistry } from './folders'

type Methods = ProjectFoldersServices['projectFolders']

export interface ProjectsServiceDeps {
  store: MirrorStore & { get(id: string): unknown; setDraftChat(id: string, chatId: string): void }
  app: Pick<AppContext, 'settings' | 'agent' | 'broadcast'>
  registry: ProjectRegistry
  mirror: ProjectMirror
  home: string
  /** Shows a folder in Finder or Explorer. */
  reveal(dir: string): void
  now?: () => number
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

export function createProjectsService(deps: ProjectsServiceDeps): Omit<Methods, 'chooseFolder'> & { watchAll(): void } {
  const { store, registry, mirror } = deps
  const now = deps.now ?? Date.now
  const view = (chatId: string, record: ProjectRecord): ProjectView => ({ chatId, dir: record.dir, packId: record.packId, template: record.template, exists: isDir(record.dir) })
  const offered = (): boolean => projectsOffered(deps.app.settings.get() as Parameters<typeof projectsOffered>[0])
  const forDraft = (packId: string): { chatId: string; record: ProjectRecord } => {
    const found = PACK_ID_PATTERN.test(packId) ? registry.forPack(packId) : null
    if (!found) throw new Error(mainT('projects.error.notProject'))
    return found
  }

  return {
    defaultFolder: (name) => defaultProjectFolder(deps.home, name.trim() || 'My app'),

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

