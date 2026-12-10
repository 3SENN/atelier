/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Project folders (developer mode, src/shared/projects.ts) on disk: making
// one from a template, the rules for what of it becomes the pack ("Pack
// it"), which chat builds in which folder, and the copy that keeps the
// folder's draft in step with it.
//
// The folder is the source; Atelier runs it as a Studio draft (packs/dev/<id>/)
// that it copies in a moment after each change. That way the app runs with a
// draft's test limits and installs only through the review card, as every
// Creator draft does: a companion editing the folder's manifest grants itself
// nothing (a folder loaded with Load a folder… would apply its manifest as is).
import { BRAND_NAME } from '@shared/branding'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { z } from 'zod'
import { APP_PACK_LIMITS, PACK_ID_PATTERN, PACK_MANIFEST_FILE, PACK_RESERVED_DIR, isPackAssetPath, isPackPath } from '@shared/packs'
import { PROJECT_NAME_MAX, PROJECT_TEMPLATES, type ProjectPackResult, type ProjectTemplate } from '@shared/projects'
import { log } from '../log'
import { writeAtomic } from '../settings'
import { readJson } from '../stores'
import { reactTemplateFiles, type TemplateBase } from '../packs/templates/react'
import { viteTemplateFiles } from '../packs/templates/vite'

/** Where new projects go: ~/Atelier Projects (the brand's name, so another build keeps its own). */
export const PROJECTS_FOLDER_NAME = `${BRAND_NAME} Projects`

export function projectsRoot(home: string): string {
  return join(home, PROJECTS_FOLDER_NAME)
}

/** A folder name from an app's name: what Finder and Explorer both accept, never empty. */
export function projectFolderName(name: string): string {
  const cleaned = name
    .normalize('NFC')
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, PROJECT_NAME_MAX)
    .trim()
  return cleaned || 'My app'
}

/** ~/Atelier Projects/<name>, or <name> 2, 3… when that folder exists and isn't empty. */
export function defaultProjectFolder(home: string, name: string): string {
  const base = projectFolderName(name)
  for (let n = 1; n < 1000; n++) {
    const dir = join(projectsRoot(home), n === 1 ? base : `${base} ${n}`)
    if (!existsSync(dir) || isEmptyDir(dir)) return dir
  }
  throw new Error('Too many projects with this name.')
}

function isEmptyDir(dir: string): boolean {
  try {
    return readdirSync(dir).filter((n) => n !== '.DS_Store').length === 0
  } catch {
    return false
  }
}

export function templateFiles(template: ProjectTemplate, base: TemplateBase): Map<string, string> {
  return template === 'vite' ? viteTemplateFiles(base) : reactTemplateFiles(base)
}

/** The manifest in a folder as parsed JSON, or null. */
export function projectManifest(dir: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(readFileSync(join(dir, PACK_MANIFEST_FILE), 'utf8').replace(/^﻿/, ''))
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/**
 * Makes a project folder from a template. An empty or missing folder gets the
 * template; one that is a project already (it has a manifest) is used as it
 * is; anything else is refused, so nothing of the person's is overwritten.
 */
export function scaffoldProject(dir: string, template: ProjectTemplate, base: TemplateBase): { created: boolean; files: string[] } {
  if (!isAbsolute(dir)) throw new Error('Choose the project folder by its full path.')
  if (existsSync(dir)) {
    if (!statSync(dir).isDirectory()) throw new Error('That is a file, not a folder.')
    if (existsSync(join(dir, PACK_MANIFEST_FILE))) return { created: false, files: [] }
    if (!isEmptyDir(dir)) throw new Error(`That folder has files in it already. Choose an empty folder, or one with an ${PACK_MANIFEST_FILE}.`)
  }
  const files = templateFiles(template, base)
  for (const [path, text] of files) {
    const full = join(dir, ...path.split('/'))
    mkdirSync(dirname(full), { recursive: true })
    // 'wx': a file that appeared meanwhile is never overwritten.
    writeFileSync(full, text, { flag: 'wx' })
  }
  return { created: true, files: [...files.keys()] }
}

// ---- Pack it ----

/** Folders that are never part of a pack, wherever they are. */
const NEVER = new Set(['node_modules', '__MACOSX', 'Thumbs.db'])

/**
 * What of a project goes into its pack, from its manifest: a project whose
 * apps are all `bundled` packs its manifest and those apps' folders (dist/);
 * any other packs its sources, without dist/ (unless an app runs from it).
 * node_modules and dotfiles (.git, .env, .npmrc, .npm-cache…) never go.
 */
export interface PackItRules {
  /** The bundled apps' folders, when only they and the manifest go. */
  only: string[] | null
  /** Top-level folders left out of a sources pack. */
  skipTop: string[]
}

export function packItRules(manifest: Record<string, unknown> | null): PackItRules {
  const contributes = manifest?.contributes as { apps?: Array<{ root?: unknown; build?: unknown; icon?: unknown }> } | undefined
  const apps = Array.isArray(contributes?.apps) ? contributes.apps : []
  const roots = apps.map((a) => (typeof a.root === 'string' ? a.root : 'app'))
  if (apps.length > 0 && apps.every((a) => a.build === 'bundled')) {
    const icons = apps.flatMap((a) => (typeof a.icon === 'string' ? [a.icon] : []))
    return { only: [...new Set([...roots, ...icons])], skipTop: [] }
  }
  // A sources pack leaves the build out, unless an app runs from it.
  return { only: null, skipTop: roots.some((r) => r === 'dist' || r.startsWith('dist/')) ? [] : ['dist'] }
}

/** Whether a path (relative, with /) goes into the pack under these rules. */
export function packItIncludes(path: string, rules: PackItRules): boolean {
  const parts = path.split('/')
  if (parts.some((p) => p.startsWith('.') || NEVER.has(p))) return false
  if (parts[0] === PACK_RESERVED_DIR) return false
  if (path === PACK_MANIFEST_FILE) return true
  if (rules.only) return rules.only.some((r) => path === r || path.startsWith(`${r}/`))
  return !rules.skipTop.includes(parts[0] ?? '')
}

/**
 * The project's files as a pack would hold them (Pack it). Files a pack can't
 * hold (a path with characters it refuses, one too big) are left out and
 * named in `problems`; links are never followed.
 */
export function packItFiles(dir: string): { files: Map<string, Buffer>; problems: string[] } {
  if (!existsSync(join(dir, PACK_MANIFEST_FILE))) throw new Error(`The project folder has no ${PACK_MANIFEST_FILE}.`)
  const manifest = projectManifest(dir)
  const rules = packItRules(manifest)
  const appRoots = rules.only ?? appRootsOf(manifest)
  const files = new Map<string, Buffer>()
  const problems: string[] = []
  let total = 0
  const walk = (at: string, depth: number): void => {
    if (depth > 24) return
    let names: string[]
    try {
      names = readdirSync(at).sort()
    } catch {
      return
    }
    for (const name of names) {
      const full = join(at, name)
      const rel = relative(dir, full).split(sep).join('/')
      let st
      try {
        st = lstatSync(full)
      } catch {
        continue
      }
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) {
        // A folder none of whose files could go is never walked (node_modules, .git, dist).
        if (packItIncludes(`${rel}/x`, rules) || (rules.only && rules.only.some((r) => r.startsWith(`${rel}/`)))) walk(full, depth + 1)
        continue
      }
      if (!st.isFile() || !packItIncludes(rel, rules)) continue
      const inApp = appRoots.some((r) => rel.startsWith(`${r}/`))
      if (!(isPackPath(rel) || (inApp && isPackAssetPath(rel)))) {
        problems.push(`${rel}: a pack can’t hold a file at this path.`)
        continue
      }
      if (st.size > APP_PACK_LIMITS.fileBytes) {
        problems.push(`${rel}: larger than ${APP_PACK_LIMITS.fileBytes / 1024 / 1024} MB.`)
        continue
      }
      total += st.size
      if (files.size >= APP_PACK_LIMITS.files || total > APP_PACK_LIMITS.packBytes) throw new Error(`The project is larger than a pack can be (${APP_PACK_LIMITS.files} files, ${APP_PACK_LIMITS.packBytes / 1024 / 1024} MB).`)
      files.set(rel, readFileSync(full))
    }
  }
  walk(dir, 0)
  return { files, problems }
}

function appRootsOf(manifest: Record<string, unknown> | null): string[] {
  const apps = (manifest?.contributes as { apps?: Array<{ root?: unknown }> } | undefined)?.apps
  return Array.isArray(apps) ? apps.map((a) => (typeof a.root === 'string' ? a.root : 'app')) : []
}

/** The draft's copy names the draft's id, whatever the folder's manifest says. */
export function withPackId(files: Map<string, Buffer>, packId: string): Map<string, Buffer> {
  const data = files.get(PACK_MANIFEST_FILE)
  if (!data) return files
  try {
    const manifest = JSON.parse(data.toString('utf8').replace(/^﻿/, '')) as Record<string, unknown>
    if (manifest.id === packId) return files
    const out = new Map(files)
    out.set(PACK_MANIFEST_FILE, Buffer.from(`${JSON.stringify({ ...manifest, id: packId }, null, 2)}\n`))
    return out
  } catch {
    // Not JSON: the draft says what is wrong with it.
    return files
  }
}

// ---- which chat builds in which folder ----

export interface ProjectRecord {
  dir: string
  packId: string
  template: ProjectTemplate | null
  at: number
}

const recordSchema = z.object({ dir: z.string().min(1).max(1024), packId: z.string().regex(PACK_ID_PATTERN), template: z.enum(PROJECT_TEMPLATES).nullable(), at: z.number() }).strict()
const fileSchema = z.record(z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), recordSchema)

/**
 * Chat id to project, kept in <data>/projects/chats.json so a chat reopens
 * with its folder after a restart. One per data folder: the packs feature
 * writes it and the Claude Code engine reads it.
 */
export class ProjectRegistry {
  readonly #file: string
  #records: Map<string, ProjectRecord> | null = null

  constructor(dataDir: string) {
    this.#file = join(dataDir, 'projects', 'chats.json')
  }

  #all(): Map<string, ProjectRecord> {
    if (this.#records) return this.#records
    const parsed = fileSchema.safeParse(readJson(this.#file))
    this.#records = new Map(parsed.success ? Object.entries(parsed.data).filter(([, r]) => isAbsolute(r.dir)) : [])
    return this.#records
  }

  #save(): void {
    try {
      mkdirSync(dirname(this.#file), { recursive: true })
      writeAtomic(this.#file, `${JSON.stringify(Object.fromEntries(this.#all()), null, 2)}\n`)
    } catch (err) {
      log.warn('packs', 'The project folders list could not be saved', { error: err instanceof Error ? err.message : String(err) })
    }
  }

  get(chatId: string): ProjectRecord | null {
    return this.#all().get(chatId) ?? null
  }

  set(chatId: string, record: ProjectRecord): void {
    this.#all().set(chatId, record)
    this.#save()
  }

  /** The chat goes; its folder stays where it is (it is the person's). */
  remove(chatId: string): void {
    if (this.#all().delete(chatId)) this.#save()
  }

  /** A duplicated chat builds in the same folder. */
  copy(fromChatId: string, toChatId: string): void {
    const record = this.get(fromChatId)
    if (record) this.set(toChatId, record)
  }

  /** The newest chat's record for a draft. */
  forPack(packId: string): { chatId: string; record: ProjectRecord } | null {
    let best: { chatId: string; record: ProjectRecord } | null = null
    for (const [chatId, record] of this.#all()) if (record.packId === packId && (!best || record.at > best.record.at)) best = { chatId, record }
    return best
  }

  /** Every folder in use, once per draft. */
  projects(): ProjectRecord[] {
    const byPack = new Map<string, ProjectRecord>()
    for (const record of this.#all().values()) {
      const kept = byPack.get(record.packId)
      if (!kept || record.at > kept.at) byPack.set(record.packId, record)
    }
    return [...byPack.values()]
  }
}

const registries = new Map<string, ProjectRegistry>()

/** The registry of a data folder: one instance, so the packs feature and the engine see the same records. */
export function projectRegistry(dataDir: string): ProjectRegistry {
  let registry = registries.get(dataDir)
  if (!registry) {
    registry = new ProjectRegistry(dataDir)
    registries.set(dataDir, registry)
  }
  return registry
}

// ---- the draft's copy ----

/** What the copy needs of the pack store (PackStore has all of it). */
export interface MirrorStore {
  hasDraft(id: string): boolean
  writeDraft(id: string, files: Map<string, Buffer>): void
  readDraftBytes(id: string, path: string): Buffer | null
  writeDraftFile(id: string, path: string, content: string | Uint8Array): void
  deleteDraftFile(id: string, path: string): void
  draft(id: string): { files: Map<string, Buffer> | null }
}

/** How long a burst of saves (a build writing many files) settles before the copy runs once. */
export const MIRROR_SETTLE_MS = 300

/**
 * Keeps each project's draft in step with its folder: the whole draft the
 * first time, then only the files that changed. The Studio sees the draft
 * change and reloads the app, as it does for a companion's writes.
 */
export class ProjectMirror {
  readonly #store: MirrorStore
  readonly #onSynced: (packId: string, result: ProjectPackResult) => void
  readonly #watchers = new Map<string, { dir: string; watcher: FSWatcher; timer: ReturnType<typeof setTimeout> | null }>()

  constructor(store: MirrorStore, onSynced: (packId: string, result: ProjectPackResult) => void = () => undefined) {
    this.#store = store
    this.#onSynced = onSynced
  }

  /**
   * Copies the folder into the draft now (Pack it, and every settled change).
   * A settled change never makes the draft again once the person deleted it
   * (`create: false`); New app and Pack it do.
   */
  sync(packId: string, dir: string, o: { create?: boolean } = {}): ProjectPackResult {
    const { files: read, problems } = packItFiles(dir)
    const files = withPackId(read, packId)
    if (!this.#store.hasDraft(packId)) {
      if (o.create === false) return { packId, files: 0, problems: [] }
      this.#store.writeDraft(packId, files)
      return { packId, files: files.size, problems }
    }
    const before = this.#store.draft(packId).files ?? new Map<string, Buffer>()
    // The manifest last: a draft never runs new files under an old manifest's rules for long.
    const order = [...files.keys()].sort((a, b) => Number(a === PACK_MANIFEST_FILE) - Number(b === PACK_MANIFEST_FILE))
    for (const path of order) {
      const data = files.get(path) as Buffer
      const had = before.get(path) ?? this.#store.readDraftBytes(packId, path)
      if (had && had.equals(data)) continue
      try {
        this.#store.writeDraftFile(packId, path, data)
      } catch (err) {
        problems.push(`${path}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    for (const path of before.keys()) {
      if (files.has(path) || path === PACK_MANIFEST_FILE) continue
      try {
        this.#store.deleteDraftFile(packId, path)
      } catch (err) {
        problems.push(`${path}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    return { packId, files: files.size, problems }
  }

  /** Watches a folder; a burst of changes copies once, a moment after it settles. */
  watch(packId: string, dir: string): void {
    const current = this.#watchers.get(packId)
    if (current?.dir === dir) return
    if (current) this.unwatch(packId)
    try {
      const watcher = watch(dir, { recursive: true }, (_event, name) => {
        const path = name ? String(name).split(sep).join('/') : ''
        // Dependencies, git and editors' files never reach the pack, so they never cost a copy.
        if (path && path.split('/').some((p) => NEVER.has(p) || p.startsWith('.'))) return
        this.#schedule(packId)
      })
      watcher.on('error', () => this.unwatch(packId))
      this.#watchers.set(packId, { dir, watcher, timer: null })
    } catch (err) {
      log.warn('packs', 'A project folder could not be watched', { error: err instanceof Error ? err.message : String(err) })
    }
  }

  watching(packId: string): boolean {
    return this.#watchers.has(packId)
  }

  #schedule(packId: string): void {
    const w = this.#watchers.get(packId)
    if (!w) return
    if (w.timer) clearTimeout(w.timer)
    w.timer = setTimeout(() => {
      w.timer = null
      try {
        this.#onSynced(packId, this.sync(packId, w.dir, { create: false }))
      } catch (err) {
        log.warn('packs', 'A project folder could not be copied into its draft', { error: err instanceof Error ? err.message : String(err) })
      }
    }, MIRROR_SETTLE_MS)
  }

  unwatch(packId: string): void {
    const w = this.#watchers.get(packId)
    if (!w) return
    if (w.timer) clearTimeout(w.timer)
    w.watcher.close()
    this.#watchers.delete(packId)
  }

  dispose(): void {
    for (const id of [...this.#watchers.keys()]) this.unwatch(id)
  }
}
