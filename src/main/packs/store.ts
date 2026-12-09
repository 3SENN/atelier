/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Packs on disk (docs/packs.md › Layout on disk): installed packs, drafts,
// each pack's storage and log, and the index of what is installed and on.
// Installed files are kept in memory too (a pack without an app is at most
// 10 MB), so the atelier-pack:// handler, the tool host and the contribution sync
// read them without touching the disk. An app's folder can hold a game's
// assets (docs/apps.md), so those files stay on disk and are read when served.
// A pack whose files no longer pass validatePack (changed on disk by hand,
// say) loads switched off, with its problems.
import { BRAND_NAME } from '@shared/branding'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { appendFile as appendFileAsync, mkdir as mkdirAsync, readFile as readFileAsync, stat as statAsync, writeFile as writeFileAsync } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { z } from 'zod'
import {
  PACK_FORMAT,
  PACK_ID_PATTERN,
  PACK_LIMITS,
  PACK_MANIFEST_FILE,
  PACK_MANIFEST_NEW_VERSION,
  NO_PACK_PERMISSIONS,
  isPackAssetPath,
  isPackFilePath,
  isPackPath,
  manifestAppRoots,
  manifestAssetRoots,
  manifestHasApps,
  packFileLimits,
  packAppAt,
  withinOptional,
  PACK_HOST_GRANT_LIMITS,
  type PackFileLimits,
  type PackIndexSource,
  type PackScheduledNotification,
  type PackOptionalPermissions,
  type PackLogLine,
  type PackManifest,
  type PackSignatureState,
  type PackSource,
  type PackUpdateInfo,
} from '@shared/packs'
import { writeAtomic } from '../settings'
import { readJson } from '../stores'
import { folderManifest, PackFileError, packHash, packHashOnDisk, readPackFolder, signatureSchema, writePackFolder, type PackSignature } from './files'
import { validatePack, type PackFiles, type PackSkillFile } from './manifest'
import { PackSecrets, type SecretCipher } from './secrets'
import { PackConnectionStore } from './connections'
import { PackContentStore } from './content'
import { NO_POLICY, featuredRefusal, policyRefusal, type PackPolicy } from './policy'

export interface FirstPartyPack {
  files: PackFiles
  enabledByDefault: boolean
}

/**
 * A featured pack (PK-20): one that comes with the browser in a folder of its
 * own (out/featured/<id>/, inside the app), listed under Featured in Browse and
 * added with one click. Until then nothing of it is read but its manifest; once
 * added it loads like an installed pack, its app's files served from that folder.
 */
export interface FeaturedPackSource {
  id: string
  dir: string
}

interface IndexEntry {
  id: string
  enabled: boolean
  source: PackSource
  installedAt: number
  updatedAt: number
  hash: string
  signature: PackSignatureState
  keyId: string | null
  update: PackUpdateInfo | null
  /** What the person granted later of the pack's optionalPermissions. */
  granted: PackOptionalPermissions | null
  /** What fills each of its apps' asset slots: `<pack>/<set>` by slot id; a slot not listed uses the app's own files. */
  assets: Record<string, string> | null
  /** The folder atelier.files.folder may read and write, until the person takes it back. */
  folder: string | null
  /** Notifications it set for later (atelier.notifications.schedule). */
  schedules: PackScheduledNotification[]
  /** Who each of its apps last cast (atelier.cast.pick): companion ids by app id. */
  cast: Record<string, string[]> | null
  /** An index lists it as withdrawn (docs/apps.md › The community index): no updates, and a notice on its page. */
  withdrawn?: { index: string; reason: string | null } | null
}

interface IndexFile {
  version: 1
  packs: IndexEntry[]
  indexes: PackIndexSource[]
  lastUpdateCheck: number | null
  /** The default community indexes were added once; removing one keeps it removed. */
  seeded: boolean
}

const sourceSchema = z.object({ kind: z.enum(['file', 'link', 'index', 'draft', 'first-party', 'dev']), url: z.string().max(2048).optional() })
const entrySchema = z.object({
  id: z.string().regex(PACK_ID_PATTERN),
  enabled: z.boolean(),
  source: sourceSchema,
  installedAt: z.number(),
  updatedAt: z.number(),
  hash: z.string(),
  signature: z.enum(['signed', 'unsigned', 'first-party']),
  keyId: z.string().nullable(),
  update: z.any().nullable().default(null),
  granted: z
    .object({ sites: z.array(z.string().max(260)).max(100), network: z.array(z.string().max(260)).max(50), notifications: z.boolean(), model: z.boolean(), clipboard: z.boolean(), hosts: z.array(z.string().max(260)).max(PACK_HOST_GRANT_LIMITS.total) })
    .partial()
    .nullable()
    .default(null),
  assets: z.record(z.string().max(64), z.string().max(80)).nullable().default(null),
  folder: z.string().max(4096).nullable().default(null),
  schedules: z.array(z.object({ id: z.string().max(64), at: z.number(), title: z.string().max(120), body: z.string().max(500) })).max(50).default([]),
  cast: z.record(z.string().max(64), z.array(z.string().max(64)).max(8)).nullable().default(null),
  withdrawn: z.object({ index: z.string().max(2048), reason: z.string().max(300).nullable() }).nullable().default(null),
})
const indexSchema = z.object({
  version: z.literal(1),
  packs: z.array(z.unknown()).default([]),
  indexes: z.array(z.object({ url: z.string(), name: z.string().nullable(), addedAt: z.number(), lastError: z.string().nullable() })).default([]),
  lastUpdateCheck: z.number().nullable().default(null),
  seeded: z.boolean().default(false),
})

/** A pack as the runtime sees it. */
export interface LoadedPack {
  entry: IndexEntry
  manifest: PackManifest
  /** The files kept in memory: everything but what `onDisk` lists. */
  files: PackFiles
  /** An app's files read from disk when served, with their sizes (installed packs only). */
  onDisk: Map<string, number>
  skills: PackSkillFile[]
  problems: string[]
  firstParty: boolean
}

export interface DraftInfo {
  id: string
  dir: string
  updatedAt: number
  files: PackFiles | null
  manifest: PackManifest | null
  problems: string[]
}

/** What the Packs page shows of a draft: its DraftInfo without the files, and their hash. */
export interface DraftLook {
  /** The draft folder's state when this was read (files, their sizes and times): a hand edit changes it. */
  stamp: string
  updatedAt: number
  manifest: PackManifest | null
  problems: string[]
  /** The draft's pack hash, or null when its files couldn't be read. */
  hash: string | null
}

/** What the companion hears when a draft's file lies behind a link (PackStore.draftThroughLink). */
const THROUGH_LINK = (path: string): string => `${path} leads through a link in the draft's folder. A pack never holds links, so nothing is read or written through one; use a path that isn't a link.`

/** The file the keys people enter for their packs are kept in, encrypted (docs/apps.md › Keys). */
export const PACK_SECRETS_FILE = 'pack-keys.bin'
/** The tokens of the sign-ins packs' apps run (encrypted like the keys). */
export const PACK_SIGNINS_FILE = 'pack-signins.bin'

/** No keychain: nothing can be kept (unit tests pass a cipher of their own). */
const NO_CIPHER: SecretCipher = {
  available: () => false,
  encrypt: () => {
    throw new Error('No keychain.')
  },
  decrypt: () => {
    throw new Error('No keychain.')
  },
}

/**
 * `changed`: what the runtime applies may have changed; `log`: a pack's log has
 * new lines; `shown`: only something the Packs page shows changed (a key
 * entered, a sign-in, the person's own files), so there is nothing to apply.
 */
export class PackStore extends EventEmitter<{ changed: []; log: [string]; shown: []; draft: [string] }> {
  readonly root: string
  /** The keys people entered for packs' secrets; read only in main. */
  readonly secrets: PackSecrets
  /** Where each pack's connections go and how far it may reach (docs/studio.md › Connections). */
  readonly connections: PackConnectionStore
  /** The person's content for each installed app (docs/studio.md › Edit mode and notes). */
  readonly content: PackContentStore
  /** The sign-ins packs' apps ran, by pack and sign-in id (PackSignIns reads them); read only in main. */
  readonly signInFile: PackSecrets
  /** The organisation's policy (docs/apps.md › Apps for organisations): NO_POLICY for nearly everyone, where every rule is a no-op. */
  #policy: PackPolicy = NO_POLICY
  /** Why the policy keeps a pack from running, by id and the pack's hash; only filled while a policy applies. */
  readonly #refusals = new Map<string, { hash: string; reason: string | null }>()
  readonly #installed: string
  readonly #dev: string
  readonly #data: string
  readonly #logs: string
  readonly #now: () => number
  readonly #firstParty: Map<string, FirstPartyPack>
  /** Featured packs by id: the folder each comes in (PK-20). */
  readonly #featured: Map<string, string>
  #index: IndexFile = { version: 1, packs: [], indexes: [], lastUpdateCheck: null, seeded: false }
  readonly #loaded = new LoadedMap(() => {
    this.#sorted = null
  })
  /** all(), sorted once for every change of #loaded: the runtime asks for it on every request a pack page makes. */
  #sorted: LoadedPack[] | null = null

  /** Installed packs whose app files were stubbed at start-up, still to be checked against their hash. */
  readonly #toVerify = new Set<string>()
  /** Checks under way, so a page served while its pack is being checked waits for that check. */
  readonly #verifying = new Map<string, Promise<void>>()
  readonly #verifyDelayMs: number
  #verifyTimer: ReturnType<typeof setTimeout> | null = null
  /**
   * Whether the memory or energy saver asks Atelier to hold back now
   * (feature.ts sets it): checking a pack whose code all runs in its
   * sandbox, which is checked anyway before it is served, waits until then.
   */
  holdBack: () => boolean = () => false

  constructor(dataDir: string, options: { firstParty?: FirstPartyPack[]; featured?: FeaturedPackSource[]; now?: () => number; defaultIndexes?: ReadonlyArray<{ url: string; name: string }>; verifyDelayMs?: number; cipher?: SecretCipher } = {}) {
    super()
    this.root = join(dataDir, 'packs')
    this.secrets = new PackSecrets(join(this.root, PACK_SECRETS_FILE), options.cipher ?? NO_CIPHER)
    this.connections = new PackConnectionStore(join(this.root, 'connections.json'))
    this.content = new PackContentStore(join(this.root, 'content.json'))
    this.signInFile = new PackSecrets(join(this.root, PACK_SIGNINS_FILE), options.cipher ?? NO_CIPHER)
    this.#installed = join(this.root, 'installed')
    this.#verifyDelayMs = options.verifyDelayMs ?? 5_000
    this.#dev = join(this.root, 'dev')
    this.#data = join(this.root, 'data')
    this.#logs = join(this.root, 'logs')
    this.#now = options.now ?? Date.now
    this.#firstParty = new Map()
    this.#featured = new Map((options.featured ?? []).filter((f) => PACK_ID_PATTERN.test(f.id)).map((f) => [f.id, f.dir]))
    for (const fp of options.firstParty ?? []) {
      const check = validatePack(fp.files)
      if (!check.ok) {
        console.warn('A first-party pack is invalid:', check.problems.join('; '))
        continue
      }
      this.#firstParty.set(check.pack.manifest.id, fp)
    }
    this.#readIndex()
    this.#loadAll()
    if (!this.#index.seeded && options.defaultIndexes) {
      for (const d of options.defaultIndexes) if (!this.#index.indexes.some((i) => i.url === d.url)) this.#index.indexes.push({ url: d.url, name: d.name, addedAt: this.#now(), lastError: null })
      this.#index.seeded = true
      this.#writeIndex()
    }
  }

  // ---- the index ----

  #readIndex(): void {
    const parsed = indexSchema.safeParse(readJson(join(this.root, 'index.json')))
    if (!parsed.success) return
    const packs: IndexEntry[] = []
    for (const raw of parsed.data.packs) {
      const entry = entrySchema.safeParse(raw)
      if (entry.success) packs.push(entry.data as IndexEntry)
    }
    this.#index = { version: 1, packs, indexes: parsed.data.indexes, lastUpdateCheck: parsed.data.lastUpdateCheck, seeded: parsed.data.seeded }
  }

  #writeIndex(): void {
    writeAtomic(join(this.root, 'index.json'), JSON.stringify(this.#index, null, 2))
  }

  #entry(id: string): IndexEntry | undefined {
    return this.#index.packs.find((e) => e.id === id)
  }

  #loadAll(): void {
    this.#loaded.clear()
    for (const [id, fp] of this.#firstParty) {
      let entry = this.#entry(id)
      if (!entry) {
        entry = { id, enabled: fp.enabledByDefault, source: { kind: 'first-party' }, installedAt: 0, updatedAt: 0, hash: packHash(fp.files), signature: 'first-party', keyId: null, update: null, granted: null, assets: null, folder: null, schedules: [], cast: null }
        this.#index.packs.push(entry)
      }
      this.#load(entry, fp.files, true)
    }
    for (const entry of this.#index.packs) {
      if (this.#firstParty.has(entry.id)) continue
      let files: PackFiles
      const dir = this.#dirOf(entry)
      // An app's own files aren't read at start-up: their sizes are enough to load it, and verifyNow checks an
      // installed one's hash afterwards (a linked folder's is read when served, and again whole when it changes).
      const raw = folderManifest(dir)
      const roots = [...manifestAppRoots(raw), ...manifestAssetRoots(raw)]
      const icons = new Set(roots.length > 0 ? appIcons(raw) : [])
      const sizes = new Map<string, number>()
      try {
        files = readPackFolder(dir, undefined, roots.length > 0 ? { stub: (p) => !icons.has(p) && roots.some((r) => p.startsWith(`${r}/`)), sizes } : {})
      } catch (err) {
        console.warn(`Pack ${entry.id} could not be read:`, err instanceof Error ? err.message : err)
        continue
      }
      // A featured pack comes inside the app, checked with it: it loads as the browser's own.
      if (this.#isFeatured(entry)) {
        this.#load(entry, withBrand(files), true, sizes.size > 0 ? sizes : undefined)
        continue
      }
      this.#load(entry, files, false, sizes.size > 0 ? sizes : undefined)
    }
    // Entries whose folder is gone are dropped.
    this.#index.packs = this.#index.packs.filter((e) => this.#loaded.has(e.id))
    if (this.#toVerify.size > 0) this.#verifyLater(this.#verifyDelayMs, false)
  }

  /** The next look at the packs still to be checked; `all` includes those that can wait (see verifyNow). */
  #verifyLater(ms: number, all: boolean): void {
    if (this.#verifyTimer) clearTimeout(this.#verifyTimer)
    this.#verifyTimer = setTimeout(() => {
      this.#verifyTimer = null
      void this.verifyNow(all)
    }, ms)
    this.#verifyTimer.unref?.()
  }

  /**
   * Checks the packs whose app files were only stubbed at start-up: a pack
   * whose files changed on disk since it was installed loads switched off, as
   * one without an app does at once. One at a time, with a pause between.
   *
   * A pack whose code all runs in its sandbox (apps, asset sets, panels,
   * cards) is checked anyway before any of its files is served (verifying),
   * so its check may wait: for a quiet minute after start-up (`all` false
   * leaves it for then), and while a saver holds back. Every other pack
   * (skills, tweaks, tools, anything that reaches past its sandbox) is
   * checked at the first look, as before.
   */
  async verifyNow(all = true): Promise<void> {
    let waiting = false
    for (const id of [...this.#toVerify]) {
      const pack = this.#loaded.get(id)
      if (pack && servedOnly(pack.manifest) && (!all || this.holdBack())) {
        waiting = true
        continue
      }
      await this.#verify(id)
      await new Promise((resolve) => setImmediate(resolve))
    }
    if (waiting) this.#verifyLater(all ? VERIFY_AGAIN_MS : VERIFY_QUIET_MS, true)
  }

  /** A pack still to be checked is checked first (the sandbox waits for this before serving it); null when there's nothing to wait for. */
  verifying(id: string): Promise<void> | null {
    if (this.#toVerify.has(id)) return this.#verify(id)
    return this.#verifying.get(id) ?? null
  }

  #verify(id: string): Promise<void> {
    const under = this.#verifying.get(id)
    if (under) return under
    this.#toVerify.delete(id)
    const check = (async () => {
      const pack = this.#loaded.get(id)
      if (!pack || pack.firstParty || pack.entry.source.kind === 'dev') return
      const hash = await packHashOnDisk(this.#dirOf(pack.entry), pack.files, pack.onDisk.keys())
      if (hash === pack.entry.hash || this.#loaded.get(id) !== pack) return
      pack.problems = ['The pack’s files changed on disk after it was installed.']
      this.emit('changed')
    })().finally(() => this.#verifying.delete(id))
    this.#verifying.set(id, check)
    return check
  }

  #load(entry: IndexEntry, files: PackFiles, firstParty: boolean, stubbed?: Map<string, number>): void {
    const check = validatePack(files)
    if (check.ok) {
      // A linked folder changes on purpose: its hash follows it. Stubbed files are checked by verifyNow.
      // A featured pack (first-party) comes inside the app, checked with it: nothing to wait for.
      if (stubbed && !firstParty && entry.source.kind !== 'dev') this.#toVerify.add(entry.id)
      else this.#toVerify.delete(entry.id)
      const changed = !stubbed && !firstParty && entry.source.kind !== 'dev' && packHash(files) !== entry.hash
      const problems = changed ? ['The pack’s files changed on disk after it was installed.'] : []
      const kept = new Map(files)
      const onDisk = new Map<string, number>()
      // An app's and an asset set's files stay on disk; an app's icon stays in memory, since the sidebar draws it as a data URL.
      const apps = check.pack.manifest.contributes.apps ?? []
      const sets = check.pack.manifest.contributes.assets ?? []
      if ((!firstParty || this.#isFeatured(entry)) && (apps.length > 0 || sets.length > 0)) {
        for (const [p, data] of files) {
          const app = packAppAt(apps, p)
          const inSet = sets.some((s) => p.startsWith(`${s.root}/`))
          if ((!app && !inSet) || (app && p === app.icon)) continue
          onDisk.set(p, stubbed?.get(p) ?? data.length)
          kept.delete(p)
        }
      }
      this.#loaded.set(entry.id, { entry, manifest: check.pack.manifest, files: kept, onDisk, skills: check.pack.skills, problems, firstParty })
      return
    }
    // Keep it listed (so it can be removed), switched off, with what's wrong.
    const manifest = check.manifest ?? fallbackManifest(entry.id)
    this.#loaded.set(entry.id, { entry: { ...entry, enabled: false }, manifest, files, onDisk: new Map(), skills: [], problems: check.problems, firstParty })
  }

  // ---- installed packs ----

  all(): LoadedPack[] {
    this.#sorted ??= [...this.#loaded.values()].sort((a, b) => (a.firstParty === b.firstParty ? a.manifest.name.localeCompare(b.manifest.name) : a.firstParty ? 1 : -1))
    return [...this.#sorted]
  }

  /** Packs that are on and loaded without problems: what the runtime applies. */
  active(): LoadedPack[] {
    return this.all().filter((p) => p.entry.enabled && p.problems.length === 0 && !this.policyRefusal(p.manifest.id))
  }

  get(id: string): LoadedPack | undefined {
    return this.#loaded.get(id)
  }

  require(id: string): LoadedPack {
    const pack = this.#loaded.get(id)
    if (!pack) throw new PackFileError('This pack isn’t installed.')
    return pack
  }

  isActive(id: string): boolean {
    const p = this.#loaded.get(id)
    return Boolean(p && p.entry.enabled && p.problems.length === 0 && !this.policyRefusal(id))
  }

  get policy(): PackPolicy {
    return this.#policy
  }

  setPolicy(policy: PackPolicy): void {
    this.#policy = policy
    this.#refusals.clear()
    this.emit('changed')
  }

  /** Whether the policy installs this pack (from one of its force-install addresses): it stays on and can't be removed. */
  isForced(id: string): boolean {
    if (!this.#policy.managed) return false
    const url = this.#entry(id)?.source.url
    return Boolean(url && this.#policy.forceInstall.some((f) => f.url === url))
  }

  /** Why the organisation keeps an installed pack from running, or null (always null without a policy, at no cost). */
  policyRefusal(id: string): string | null {
    if (!this.#policy.managed) return null
    const p = this.#loaded.get(id)
    if (!p) return null
    if (p.firstParty) return this.#isFeatured(p.entry) ? featuredRefusal(this.#policy, p.manifest) : null
    const cached = this.#refusals.get(id)
    if (cached && cached.hash === p.entry.hash) return cached.reason
    const reason = policyRefusal(this.#policy, p.manifest, p.entry.keyId, p.entry.source, this.isForced(id), 'run')
    this.#refusals.set(id, { hash: p.entry.hash, reason })
    return reason
  }

  /** One of an installed pack's files held in memory, or null. */
  file(id: string, path: string): Buffer | null {
    if (!isPackPath(path)) return null
    return this.#loaded.get(id)?.files.get(path) ?? null
  }

  /** Where one of an installed pack's on-disk app files is, or null. */
  diskPath(id: string, path: string): string | null {
    if ((!isPackPath(path) && !isPackAssetPath(path)) || !this.#loaded.get(id)?.onDisk.has(path)) return null
    return join(this.#dirOf(this.#entry(id)), ...path.split('/'))
  }

  /** Every file of an installed pack, read again from disk when some aren't in memory (export, remix). */
  allFiles(id: string): PackFiles {
    const pack = this.require(id)
    if (pack.onDisk.size === 0) return pack.files
    return readPackFolder(this.#dirOf(pack.entry))
  }

  /** Every file's path and size, in memory or on disk. */
  fileSizes(id: string): Array<{ path: string; size: number }> {
    const pack = this.require(id)
    return [...[...pack.files].map(([path, data]) => ({ path, size: data.length })), ...[...pack.onDisk].map(([path, size]) => ({ path, size }))]
  }

  /** Installs or replaces a pack whose files passed validatePack. */
  install(files: PackFiles, info: { source: PackSource; signature: PackSignatureState; keyId: string | null; enable: boolean; signatureFile?: PackSignature | null }): LoadedPack {
    const check = validatePack(files)
    if (!check.ok) throw new PackFileError(check.problems.join('\n'))
    const id = check.pack.manifest.id
    // A featured pack's id is kept for it, except for a pack someone installed under it before it was featured: that one still updates.
    const earlier = this.#entry(id)
    if (this.#firstParty.has(id) || (this.#featured.has(id) && (!earlier || earlier.source.kind === 'first-party'))) throw new PackFileError(`This id belongs to a pack that comes with ${BRAND_NAME}.`)
    const linked = info.source.kind === 'dev'
    if (linked && (!info.source.url || !isAbsolute(info.source.url))) throw new PackFileError('A linked folder needs its full path.')
    // A linked folder stays where it is; everything else is copied in.
    if (!linked) {
      mkdirSync(this.#installed, { recursive: true })
      writePackFolder(join(this.#installed, id), files)
    }
    const now = this.#now()
    const before = this.#entry(id)
    // What was granted later carries over while the new version still lists it as optional.
    const kept = before?.granted ? keepGranted(before.granted, check.pack.manifest.optionalPermissions) : null
    const entry: IndexEntry = { id, enabled: info.enable, source: info.source, installedAt: before?.installedAt ?? now, updatedAt: now, hash: packHash(files), signature: info.signature, keyId: info.keyId, update: null, granted: kept, assets: before?.assets ?? null, folder: before?.folder ?? null, schedules: before?.schedules ?? [], cast: before?.cast ?? null }
    this.#index.packs = [...this.#index.packs.filter((e) => e.id !== id), entry]
    if (info.signatureFile) writeAtomic(this.#signaturePath(id), JSON.stringify(info.signatureFile, null, 2))
    else rmSync(this.#signaturePath(id), { force: true })
    this.#writeIndex()
    this.#load(entry, files, false)
    this.emit('changed')
    return this.require(id)
  }

  #signaturePath(id: string): string {
    if (!PACK_ID_PATTERN.test(id)) throw new PackFileError('Not a pack.')
    return join(this.root, 'signatures', `${id}.json`)
  }

  /** The author's signature an installed pack came with, kept so an export passes it on unchanged. */
  signature(id: string): PackSignature | null {
    const parsed = signatureSchema.safeParse(readJson(this.#signaturePath(id)))
    return parsed.success ? parsed.data : null
  }

  setEnabled(id: string, enabled: boolean): LoadedPack {
    const pack = this.require(id)
    if (enabled && pack.problems.length > 0) throw new PackFileError('This pack has problems, so it can’t be turned on. Reinstall it or remove it.')
    const entry = this.#entry(id)
    if (entry) entry.enabled = enabled
    pack.entry.enabled = enabled
    this.#writeIndex()
    this.emit('changed')
    return pack
  }

  /** Where an entry's files are: its linked folder, or its copy under installed/. */
  #dirOf(entry: IndexEntry | undefined): string {
    if (!entry) throw new PackFileError('This pack isn’t installed.')
    if (this.#isFeatured(entry)) return this.#featured.get(entry.id) as string
    return entry.source.kind === 'dev' && entry.source.url ? entry.source.url : join(this.#installed, entry.id)
  }

  /** Reads a linked folder again (developer mode); its problems, if any, switch it off until they're fixed. */
  reloadLinked(id: string): LoadedPack {
    const entry = this.#entry(id)
    if (!entry || entry.source.kind !== 'dev') throw new PackFileError('This pack isn’t loaded from a folder.')
    let files: PackFiles
    try {
      files = readPackFolder(this.#dirOf(entry))
    } catch (err) {
      throw new PackFileError(err instanceof Error ? err.message : String(err))
    }
    entry.hash = packHash(files)
    entry.updatedAt = this.#now()
    this.#writeIndex()
    this.#load(entry, files, false)
    this.emit('changed')
    return this.require(id)
  }

  /** Which chat builds each draft (docs/studio.md): kept on disk, so Continue and the Studio find it after a restart. */
  #draftChats: Map<string, string> | null = null

  get #draftChatsFile(): string {
    return join(this.root, 'studio', 'chats.json')
  }

  #chats(): Map<string, string> {
    if (this.#draftChats) return this.#draftChats
    const parsed = z.record(z.string().regex(PACK_ID_PATTERN), z.string().min(1).max(64)).safeParse(readJson(this.#draftChatsFile))
    this.#draftChats = new Map(parsed.success ? Object.entries(parsed.data) : [])
    return this.#draftChats
  }

  #saveChats(): void {
    try {
      mkdirSync(dirname(this.#draftChatsFile), { recursive: true })
      writeAtomic(this.#draftChatsFile, `${JSON.stringify(Object.fromEntries(this.#chats()), null, 2)}\n`)
    } catch {
      // Losing the link only means Continue starts a new chat.
    }
  }

  /** Remembers the chat a companion builds a draft in, so Continue goes back to it. A chat already building it keeps it. */
  noteDraftChat(id: string, chatId: string): void {
    if (this.#chats().has(id)) return
    this.#chats().set(id, chatId)
    this.#saveChats()
  }

  /** The draft's chat is now this one (the one that built it is gone, say). */
  setDraftChat(id: string, chatId: string): void {
    if (this.#chats().get(id) === chatId) return
    this.#chats().set(id, chatId)
    this.#saveChats()
  }

  /** The chat a draft is built in, or null. */
  draftChat(id: string): string | null {
    return this.#chats().get(id) ?? null
  }

  /** The draft a chat builds, or null (the most recently written one when it builds several). */
  draftOfChat(chatId: string): string | null {
    const ids = [...this.#chats()].filter(([id, chat]) => chat === chatId && this.hasDraft(id)).map(([id]) => id)
    if (ids.length <= 1) return ids[0] ?? null
    return ids.map((id) => ({ id, at: this.draftLook(id).updatedAt })).sort((a, b) => b.at - a.at)[0]?.id ?? null
  }

  /** A pack's linked folder (developer mode), or null for any other pack. */
  devFolder(id: string): string | null {
    const entry = this.#entry(id)
    return entry?.source.kind === 'dev' && entry.source.url ? entry.source.url : null
  }

  /** The linked folders of packs that are on (developer mode). */
  linkedFolders(): Array<{ id: string; dir: string }> {
    return this.#index.packs.filter((e) => e.source.kind === 'dev' && e.source.url && e.enabled).map((e) => ({ id: e.id, dir: e.source.url as string }))
  }

  /** Who one of a pack's apps cast last. */
  setCast(id: string, appId: string, companions: string[]): void {
    const entry = this.#entry(id)
    const pack = this.#loaded.get(id)
    if (!entry || !pack) return
    entry.cast = { ...(entry.cast ?? {}), [appId]: companions }
    pack.entry.cast = entry.cast
    this.#writeIndex()
  }

  /** The notifications a pack set for later. */
  setSchedules(id: string, schedules: PackScheduledNotification[]): void {
    const entry = this.#entry(id)
    const pack = this.#loaded.get(id)
    if (!entry || !pack) return
    entry.schedules = schedules
    pack.entry.schedules = schedules
    this.#writeIndex()
  }

  /** Where a pack keeps the person's own files (atelier.files.own): never part of the pack, removed with it. */
  ownDir(id: string): string {
    if (!PACK_ID_PATTERN.test(id)) throw new PackFileError('Not a pack.')
    return join(this.root, 'own', id)
  }

  /**
   * The bytes of the person's own files each pack keeps, measured once (by
   * `measure`, a walk of the folder) and again only after it keeps more, or
   * after the pack is installed afresh: walking every own/ folder for each
   * Packs page update was slow with big ones.
   */
  readonly #ownBytes = new Map<string, { installedAt: number; bytes: number }>()

  ownBytes(id: string, measure: (dir: string) => number): number {
    const installedAt = this.#loaded.get(id)?.entry.installedAt ?? -1
    const kept = this.#ownBytes.get(id)
    if (kept && kept.installedAt === installedAt) return kept.bytes
    const bytes = measure(this.ownDir(id))
    this.#ownBytes.set(id, { installedAt, bytes })
    return bytes
  }

  /** A pack kept more of the person's own files: measured again, and the Packs page told. */
  ownChanged(id: string): void {
    this.#ownBytes.delete(id)
    this.noteShown()
  }

  /** Something the Packs page shows changed that nothing applies (a key entered, a sign-in): it is published again. */
  noteShown(): void {
    this.emit('shown')
  }

  /** The folder a pack may read and write, or null to take it back. */
  setFolder(id: string, folder: string | null): void {
    const entry = this.#entry(id)
    const pack = this.#loaded.get(id)
    if (!entry || !pack) return
    entry.folder = folder
    pack.entry.folder = folder
    this.#writeIndex()
    this.emit('changed')
  }

  /** Picks what fills one of a pack's asset slots: `<pack>/<set>`, or null for the app's own files. */
  setAssetChoice(id: string, slot: string, choice: string | null): void {
    const entry = this.#entry(id)
    const pack = this.#loaded.get(id)
    if (!entry || !pack) return
    const next = { ...(entry.assets ?? {}) }
    if (choice) next[slot] = choice
    else delete next[slot]
    entry.assets = Object.keys(next).length > 0 ? next : null
    pack.entry.assets = entry.assets
    this.#writeIndex()
    this.emit('changed')
  }

  /** What the person granted later of a pack's optionalPermissions (null takes it all back). */
  setGranted(id: string, granted: PackOptionalPermissions | null): void {
    const entry = this.#entry(id)
    const pack = this.#loaded.get(id)
    if (!entry || !pack) return
    entry.granted = granted
    pack.entry.granted = granted
    this.#writeIndex()
    this.emit('changed')
  }

  /** Records (or clears) that an index withdrew a pack. */
  setWithdrawn(id: string, withdrawn: { index: string; reason: string | null } | null): void {
    const entry = this.#entry(id)
    const pack = this.#loaded.get(id)
    if (!entry || !pack) return
    if (JSON.stringify(entry.withdrawn ?? null) === JSON.stringify(withdrawn)) return
    entry.withdrawn = withdrawn
    pack.entry.withdrawn = withdrawn
    this.#writeIndex()
    this.emit('changed')
  }

  setUpdate(id: string, update: PackUpdateInfo | null): void {
    const entry = this.#entry(id)
    const pack = this.#loaded.get(id)
    if (!entry || !pack) return
    // The daily check finds nothing new for nearly every pack: nothing to write, and nothing for the runtime to sync.
    if (JSON.stringify(entry.update ?? null) === JSON.stringify(update)) return
    entry.update = update
    pack.entry.update = update
    this.#writeIndex()
    this.emit('changed')
  }

  lastUpdateCheck(): number | null {
    return this.#index.lastUpdateCheck
  }

  noteUpdateCheck(at = this.#now()): void {
    this.#index.lastUpdateCheck = at
    this.#writeIndex()
  }

  // ---- featured packs (PK-20) ----

  #isFeatured(entry: IndexEntry): boolean {
    return entry.source.kind === 'first-party' && this.#featured.has(entry.id)
  }

  /** The featured packs: each one's manifest (read from its folder, nothing else) and whether it was added. */
  featured(): Array<{ id: string; manifest: PackManifest | null; added: boolean; taken: boolean; refused: string | null }> {
    return [...this.#featured].map(([id, dir]) => {
      const loaded = this.#loaded.get(id)
      // A pack someone installed under this id before it was featured is theirs, not the browser's.
      const taken = Boolean(loaded && !this.#isFeatured(loaded.entry))
      let manifest: PackManifest | null = loaded && !taken ? loaded.manifest : null
      if (!manifest) {
        const raw = folderManifest(dir) as PackManifest | null
        manifest = raw && typeof raw === 'object' && raw.id === id ? raw : null
      }
      return { id, manifest, added: Boolean(loaded) && !taken, taken, refused: manifest ? featuredRefusal(this.#policy, manifest) : null }
    })
  }

  isFeatured(id: string): boolean {
    const entry = this.#entry(id)
    return entry ? this.#isFeatured(entry) : false
  }

  /** Adds a featured pack, switched on; an added one is switched on again. */
  addFeatured(id: string): LoadedPack {
    const dir = this.#featured.get(id)
    if (!dir) throw new PackFileError('There is no featured pack with that id.')
    const existing = this.#loaded.get(id)
    if (existing && !this.#isFeatured(existing.entry)) throw new PackFileError('A pack you installed already uses this id.')
    const raw = folderManifest(dir)
    // An organisation's policy decides about the browser's featured packs as about any other.
    const refused = raw && typeof raw === 'object' ? featuredRefusal(this.#policy, raw as PackManifest) : null
    if (refused) throw new PackFileError(refused)
    if (existing) return existing.entry.enabled ? existing : this.setEnabled(id, true)
    const roots = [...manifestAppRoots(raw), ...manifestAssetRoots(raw)]
    const icons = new Set(roots.length > 0 ? appIcons(raw) : [])
    const sizes = new Map<string, number>()
    let files: PackFiles
    try {
      files = withBrand(readPackFolder(dir, undefined, roots.length > 0 ? { stub: (p) => !icons.has(p) && roots.some((r) => p.startsWith(`${r}/`)), sizes } : {}))
    } catch (err) {
      throw new PackFileError(err instanceof Error ? err.message : String(err))
    }
    const now = this.#now()
    const entry: IndexEntry = { id, enabled: true, source: { kind: 'first-party' }, installedAt: now, updatedAt: now, hash: packHash(files), signature: 'first-party', keyId: null, update: null, granted: null, assets: null, folder: null, schedules: [], cast: null }
    this.#index.packs = [...this.#index.packs.filter((e) => e.id !== id), entry]
    this.#writeIndex()
    this.#load(entry, files, true, sizes.size > 0 ? sizes : undefined)
    const loaded = this.require(id)
    if (loaded.problems.length > 0) {
      // A featured pack that doesn't load (a build without its files) is taken back rather than listed broken.
      this.#index.packs = this.#index.packs.filter((e) => e.id !== id)
      this.#loaded.delete(id)
      this.#writeIndex()
      throw new PackFileError(loaded.problems.join(' '))
    }
    this.emit('changed')
    return loaded
  }

  remove(id: string): void {
    if (this.#firstParty.has(id)) throw new PackFileError(`Packs that come with ${BRAND_NAME} can be turned off, not removed.`)
    const pack = this.require(id)
    // A linked folder is the developer's own: unlinking never deletes it.
    if (pack.entry.source.kind !== 'dev') rmSync(join(this.#installed, id), { recursive: true, force: true })
    rmSync(this.#dataPath(id), { force: true })
    rmSync(this.ownDir(id), { recursive: true, force: true })
    rmSync(this.#logPath(id), { force: true })
    rmSync(this.#signaturePath(id), { force: true })
    this.secrets.forget(id)
    this.signInFile.forget(id)
    // The person's content was for this install: it goes with it, pictures too.
    this.content.forget(id)
    // A draft of it keeps where its servers are; with neither left, that goes too.
    if (!existsSync(this.draftDir(id))) this.connections.forget(id)
    this.#index.packs = this.#index.packs.filter((e) => e.id !== id)
    this.#loaded.delete(id)
    this.#writeIndex()
    this.emit('changed')
  }

  // ---- community indexes ----

  /** The indexes Browse reads: the organisation's, when its policy names them, else the ones the person added. */
  indexes(): PackIndexSource[] {
    const saved = this.#index.indexes.map((i) => ({ ...i }))
    if (!this.#policy.indexes) return saved
    return this.#policy.indexes.map((url) => saved.find((i) => i.url === url) ?? { url, name: null, addedAt: 0, lastError: null })
  }

  saveIndex(source: PackIndexSource): void {
    this.#index.indexes = [...this.#index.indexes.filter((i) => i.url !== source.url), source]
    this.#writeIndex()
    this.emit('changed')
  }

  removeIndex(url: string): void {
    this.#index.indexes = this.#index.indexes.filter((i) => i.url !== url)
    this.#writeIndex()
    this.emit('changed')
  }

  // ---- drafts ----

  draftDir(id: string): string {
    if (!PACK_ID_PATTERN.test(id)) throw new PackFileError('Pack ids use 2 to 32 lowercase letters, digits and dashes.')
    return join(this.#dev, id)
  }

  hasDraft(id: string): boolean {
    return PACK_ID_PATTERN.test(id) && existsSync(join(this.#dev, id, PACK_MANIFEST_FILE))
  }

  draftIds(): string[] {
    if (!existsSync(this.#dev)) return []
    return readdirSync(this.#dev).filter((id) => this.hasDraft(id))
  }

  draft(id: string): DraftInfo {
    const dir = this.draftDir(id)
    let files: PackFiles | null = null
    let problems: string[] = []
    let manifest: PackManifest | null = null
    try {
      files = readPackFolder(dir)
      const check = validatePack(files)
      manifest = check.ok ? check.pack.manifest : check.manifest
      problems = check.ok ? [] : check.problems
      if (manifest && manifest.id !== id) problems = [...problems, `atelier-pack.json: id is "${manifest.id}" but the draft's folder is "${id}". Use "${id}".`]
    } catch (err) {
      problems = [err instanceof Error ? err.message : String(err)]
    }
    let updatedAt = 0
    try {
      updatedAt = statSync(join(dir, PACK_MANIFEST_FILE)).mtimeMs
      for (const p of files?.keys() ?? []) updatedAt = Math.max(updatedAt, statSync(join(dir, ...p.split('/'))).mtimeMs)
    } catch {
      // A file went away mid-read.
    }
    return { id, dir, updatedAt: Math.round(updatedAt), files, manifest, problems }
  }

  drafts(): DraftInfo[] {
    return this.draftIds()
      .map((id) => this.draft(id))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /**
   * Reading, checking and hashing every draft was most of the cost of each
   * Packs page update, so what the page shows of a draft is kept until the
   * draft is written again through the store.
   */
  readonly #draftLooks = new Map<string, DraftLook>()

  draftLook(id: string): DraftLook {
    // Kept while the folder is as it was: writes through the store drop it, and an edit made in the folder
    // itself (Show in folder, an editor) changes the stamp, which costs a stat per file rather than a read.
    const stamp = folderStamp(this.draftDir(id))
    const kept = this.#draftLooks.get(id)
    if (kept && kept.stamp === stamp) return kept
    const d = this.draft(id)
    const look: DraftLook = { stamp, updatedAt: d.updatedAt, manifest: d.manifest, problems: d.problems, hash: d.files ? packHash(d.files) : null }
    this.#draftLooks.set(id, look)
    return look
  }

  /** Writes a whole draft (Share as pack, Remix), replacing one with the same id. */
  writeDraft(id: string, files: PackFiles): void {
    if (!this.hasDraft(id) && this.draftIds().length >= PACK_LIMITS.drafts) throw new PackFileError(`You can keep up to ${PACK_LIMITS.drafts} drafts. Delete one first.`)
    mkdirSync(this.#dev, { recursive: true })
    writePackFolder(this.draftDir(id), files)
    this.#draftChanged(id)
  }

  /** Creates a draft with a minimal manifest; fails if the id is taken by a draft. */
  createDraft(input: { id: string; name: string; description: string; builtBy?: string }): void {
    if (this.hasDraft(input.id)) throw new PackFileError(`A draft called ${input.id} already exists. Use it, or pick another id.`)
    const manifest: PackManifest = {
      format: PACK_FORMAT,
      manifestVersion: PACK_MANIFEST_NEW_VERSION,
      id: input.id,
      name: input.name,
      version: '1.0.0',
      description: input.description,
      ...(input.builtBy ? { builtBy: input.builtBy } : {}),
      contributes: {},
      permissions: { ...NO_PACK_PERMISSIONS },
    }
    this.writeDraft(input.id, new Map([[PACK_MANIFEST_FILE, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`)]]))
  }

  readDraftFile(id: string, path: string): string {
    if (!this.hasDraft(id)) throw new PackFileError(`There is no draft called ${id}.`)
    if (!this.draftPathOk(id, path)) throw new PackFileError(`${path} is not a file path inside the pack.`)
    const full = join(this.draftDir(id), ...path.split('/'))
    if (!this.hasDraft(id)) throw new PackFileError(`There is no draft called ${id}.`)
    if (!existsSync(full) || this.draftThroughLink(id, path)) throw new PackFileError(`${path} is not in the draft.`)
    return readFileSync(full, 'utf8')
  }

  /**
   * Whether the way to a draft's file goes through a link (a symbolic link or
   * a junction), the file itself included. readPackFolder skips links, so a
   * pack never holds one; the draft's file functions don't follow them either,
   * so a link made in the draft's folder can't take a read or a write outside it.
   */
  draftThroughLink(id: string, path: string): boolean {
    let at = this.draftDir(id)
    for (const part of path.split('/')) {
      at = join(at, part)
      try {
        if (lstatSync(at).isSymbolicLink()) return true
      } catch {
        // Not there yet, so neither is anything under it.
        return false
      }
    }
    return false
  }

  /** A draft's manifest as written, or null while it can't be read (being written, say). */
  #draftManifestRaw(id: string): unknown {
    try {
      return JSON.parse(readFileSync(join(this.draftDir(id), PACK_MANIFEST_FILE), 'utf8'))
    } catch {
      return null
    }
  }

  /** The limits a draft's files are held to: an app's when its manifest lists one (docs/apps.md › The manifest). */
  #draftLimits(id: string): PackFileLimits {
    // A manifest being written: the smaller limits.
    return packFileLimits(manifestHasApps(this.#draftManifestRaw(id)))
  }

  /**
   * Whether a draft may hold a file at this path, as validatePack has it: a
   * manifest-style path anywhere, and inside an app's (or asset set's) folder
   * also the asset names games and build tools use ("bangers & mash.png").
   */
  draftPathOk(id: string, path: string): boolean {
    if (isPackPath(path)) return true
    if (!isPackAssetPath(path)) return false
    const raw = this.#draftManifestRaw(id)
    return isPackFilePath(path, [...manifestAppRoots(raw), ...manifestAssetRoots(raw)])
  }

  /** Writes one file of a draft (text, or bytes for pictures, sound and fonts), creating folders as needed. */
  writeDraftFile(id: string, path: string, content: string | Uint8Array): void {
    if (!this.hasDraft(id)) throw new PackFileError(`There is no draft called ${id}. Call create_pack first.`)
    if (!this.draftPathOk(id, path)) throw new PackFileError(`${path} is not a file path inside the pack (letters, digits, dot, dash and underscore; inside an app's folder also spaces and & ' ( ) + , ! @ [ ] ~ =; not under __atelier/).`)
    const size = typeof content === 'string' ? Buffer.byteLength(content) : content.byteLength
    const limit = this.#draftLimits(id).fileBytes
    if (size > limit) throw new PackFileError(`A file is at most ${limit / 1024 / 1024} MB.`)
    if (this.draftThroughLink(id, path)) throw new PackFileError(THROUGH_LINK(path))
    const full = join(this.draftDir(id), ...path.split('/'))
    mkdirSync(dirname(full), { recursive: true })
    if (typeof content === 'string') writeFileSync(full, content, 'utf8')
    else writeFileSync(full, content)
    this.#draftChanged(id)
  }

  /** One file of a draft as bytes, or null when it isn't there. */
  readDraftBytes(id: string, path: string): Buffer | null {
    if (!this.hasDraft(id) || !this.draftPathOk(id, path) || this.draftThroughLink(id, path)) return null
    const full = join(this.draftDir(id), ...path.split('/'))
    try {
      return statSync(full).isFile() ? readFileSync(full) : null
    } catch {
      return null
    }
  }

  deleteDraftFile(id: string, path: string): void {
    if (path === PACK_MANIFEST_FILE || !this.draftPathOk(id, path)) throw new PackFileError(`${path} can't be deleted.`)
    if (this.draftThroughLink(id, path)) throw new PackFileError(THROUGH_LINK(path))
    rmSync(join(this.draftDir(id), ...path.split('/')), { force: true })
    this.#draftChanged(id)
  }

  /** Moves or renames one file of a draft; the manifest stays where it is. */
  moveDraftFile(id: string, from: string, to: string): void {
    if (from === PACK_MANIFEST_FILE || !this.draftPathOk(id, from)) throw new PackFileError(`${from} can't be moved.`)
    if (to === PACK_MANIFEST_FILE || !this.draftPathOk(id, to)) throw new PackFileError(`${to} is not a file path inside the pack (letters, digits, dot, dash and underscore; inside an app's folder also spaces and & ' ( ) + , ! @ [ ] ~ =; not under __atelier/).`)
    if (this.draftThroughLink(id, from)) throw new PackFileError(THROUGH_LINK(from))
    if (this.draftThroughLink(id, to)) throw new PackFileError(THROUGH_LINK(to))
    const dir = this.draftDir(id)
    const source = join(dir, ...from.split('/'))
    const target = join(dir, ...to.split('/'))
    if (!existsSync(source)) throw new PackFileError(`${from} is not in the draft.`)
    if (existsSync(target)) throw new PackFileError(`${to} is already in the draft.`)
    mkdirSync(dirname(target), { recursive: true })
    renameSync(source, target)
    this.#draftChanged(id)
  }

  removeDraft(id: string): void {
    rmSync(this.draftDir(id), { recursive: true, force: true })
    if (!this.#loaded.has(id)) this.connections.forget(id)
    // Its chat goes too: a new draft of this id later belongs to the chat that makes it.
    if (this.#chats().delete(id)) this.#saveChats()
    this.#draftChanged(id)
  }

  /** A draft's files changed: what the Packs page keeps of it goes, and the Studio hears of it. */
  #draftChanged(id: string): void {
    this.#draftLooks.delete(id)
    this.emit('changed')
    this.emit('draft', id)
  }

  // ---- atelier.storage ----

  /**
   * How long storage sets and log lines wait to go to disk together: a game
   * saving every frame or a page logging in a loop writes once, not every
   * time. flush() writes what is waiting at once (at quit).
   */
  writeDelayMs = 500

  /**
   * Each pack's atelier.storage, kept in memory once read, so a get reads no
   * file. A set changes it here at once (get after set sees it, as before)
   * and is written a moment later, beside the file and renamed over it, so a
   * crash never leaves half a file. Kept by the installedAt of the pack it was
   * read for: a pack removed and installed again starts from what is on disk.
   */
  readonly #kept = new Map<string, KeptStorage>()
  #storageTimer: ReturnType<typeof setTimeout> | null = null

  #dataPath(id: string): string {
    if (!PACK_ID_PATTERN.test(id)) throw new PackFileError('Not a pack.')
    return join(this.#data, `${id}.json`)
  }

  /** Whether what is kept was read for the pack that is installed now (not for one since removed). */
  #current(id: string, kept: KeptStorage): boolean {
    return (this.#loaded.get(id)?.entry.installedAt ?? -1) === kept.installedAt
  }

  #keptStorage(id: string): KeptStorage {
    const kept = this.#kept.get(id)
    if (kept && this.#current(id, kept)) return kept
    const raw = readJson(this.#dataPath(id))
    const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
    const fresh: KeptStorage = { data, text: '', installedAt: this.#loaded.get(id)?.entry.installedAt ?? -1, version: 0, written: 0, writing: false }
    this.#kept.set(id, fresh)
    return fresh
  }

  /** A copy: the bridge changes it before writing it back, and a write that's refused (too big) must leave nothing behind. */
  storage(id: string): Record<string, unknown> {
    return { ...this.#keptStorage(id).data }
  }

  writeStorage(id: string, data: Record<string, unknown>): void {
    const text = JSON.stringify(data)
    if (Buffer.byteLength(text) > PACK_LIMITS.storageBytes) throw new PackFileError('This pack’s storage is full (1 MB).')
    const kept = this.#keptStorage(id)
    kept.data = data
    kept.text = text
    kept.version++
    this.#scheduleStorage()
  }

  #scheduleStorage(): void {
    if (this.#storageTimer) return
    this.#storageTimer = setTimeout(() => {
      this.#storageTimer = null
      void this.#writeStorage()
    }, this.writeDelayMs)
    this.#storageTimer.unref?.()
  }

  /** Writes each pack's changed storage, the bytes off the main thread. */
  async #writeStorage(): Promise<void> {
    for (const [id, kept] of [...this.#kept]) {
      if (!this.#current(id, kept)) {
        this.#kept.delete(id)
        continue
      }
      if (kept.writing || kept.written >= kept.version) continue
      kept.writing = true
      const version = kept.version
      const path = this.#dataPath(id)
      // Not writeAtomic's temp name: flush() may write with that one while this write is under way.
      const temp = `${path}.${process.pid}.later.tmp`
      try {
        await mkdirAsync(dirname(path), { recursive: true })
        await writeFileAsync(temp, kept.text, { mode: 0o600 })
        // Checked and renamed in one step, so a newer write made by flush() in between is never replaced by this older one.
        if (this.#kept.get(id) === kept && kept.written < version && this.#current(id, kept)) {
          renameSync(temp, path)
          kept.written = version
        } else rmSync(temp, { force: true })
      } catch (err) {
        rmSync(temp, { force: true })
        this.log(id, { level: 'error', source: 'storage', message: `atelier.storage could not be saved: ${err instanceof Error ? err.message : String(err)}` })
      } finally {
        kept.writing = false
      }
      // Set again while it was being written: that goes too.
      if (kept.written < kept.version && this.#kept.get(id) === kept) this.#scheduleStorage()
    }
  }

  /** Writes what storage and the logs still hold back, now and synchronously (quit, Windows ending the session). */
  flush(): void {
    if (this.#storageTimer) clearTimeout(this.#storageTimer)
    this.#storageTimer = null
    for (const [id, kept] of this.#kept) {
      if (kept.written >= kept.version || !this.#current(id, kept)) continue
      try {
        writeAtomic(this.#dataPath(id), kept.text)
        kept.written = kept.version
      } catch {
        // Nothing more can be done while quitting.
      }
    }
    if (this.#logTimer) clearTimeout(this.#logTimer)
    this.#logTimer = null
    for (const [id, lines] of [...this.#logQueue]) {
      this.#logQueue.delete(id)
      if (!this.#hasLog(id)) continue
      try {
        mkdirSync(this.#logs, { recursive: true })
        appendFileSync(this.#logPath(id), lines.join(''), { mode: 0o600 })
      } catch {
        // A log line that can't be written is dropped.
      }
    }
  }

  /** Forgets what storage and the logs hold back without writing it (Reset, which removes the folder). */
  dropPending(): void {
    if (this.#storageTimer) clearTimeout(this.#storageTimer)
    if (this.#logTimer) clearTimeout(this.#logTimer)
    this.#storageTimer = this.#logTimer = null
    this.#kept.clear()
    this.#logQueue.clear()
    for (const id of this.#logWriting.keys()) this.#logEpoch.set(id, (this.#logEpoch.get(id) ?? 0) + 1)
    this.#logWriting.clear()
    this.#logSizes.clear()
  }

  // ---- logs ----

  /**
   * Lines go to disk together, a moment later, appended off the main thread;
   * a log is trimmed then too, once it has grown past what it keeps, rather
   * than now and then on the line's way in. A pack logs at most LOG_RATE
   * lines a second (an organisation's audit log keeps every line).
   */
  readonly #logQueue = new Map<string, string[]>()
  /** The lines being appended right now, by pack: logLines shows them while they are on their way. */
  readonly #logWriting = new Map<string, string>()
  /** Bumped when a log is cleared, so lines appended from before the clear are removed again. */
  readonly #logEpoch = new Map<string, number>()
  /** Each log file's size as far as this run knows (read once, then counted). */
  readonly #logSizes = new Map<string, number>()
  readonly #logRate = new Map<string, { second: number; count: number }>()
  #logTimer: ReturnType<typeof setTimeout> | null = null
  #logChain: Promise<void> = Promise.resolve()

  #logPath(id: string): string {
    if (!PACK_ID_PATTERN.test(id)) throw new PackFileError('Not a pack.')
    return join(this.#logs, `${id}.log`)
  }

  /** A log goes on only for a pack that is still here (installed, or a draft under test). */
  #hasLog(id: string): boolean {
    return this.#loaded.has(id) || this.hasDraft(id)
  }

  log(id: string, line: Omit<PackLogLine, 'at'> & { at?: number }): void {
    if (!PACK_ID_PATTERN.test(id)) return
    const at = line.at ?? this.#now()
    if (!this.#policy.audit) {
      const second = Math.floor(Date.now() / 1000)
      const rate = this.#logRate.get(id)
      if (!rate || rate.second !== second) this.#logRate.set(id, { second, count: 1 })
      else if (++rate.count > LOG_RATE) {
        if (rate.count === LOG_RATE + 1) this.#queueLog(id, { at, level: 'warn', source: 'atelier', message: `More than ${LOG_RATE} log lines in a second: the rest of that second is left out.` })
        return
      }
    }
    this.#queueLog(id, { at, level: line.level, source: line.source.slice(0, 80), message: line.message.slice(0, 2_000) })
  }

  #queueLog(id: string, full: PackLogLine): void {
    const lines = this.#logQueue.get(id) ?? []
    lines.push(`${JSON.stringify(full)}\n`)
    this.#logQueue.set(id, lines)
    if (!this.#logTimer) {
      this.#logTimer = setTimeout(() => {
        this.#logTimer = null
        this.#logChain = this.#logChain.then(() => this.#writeLogs())
      }, this.writeDelayMs)
      this.#logTimer.unref?.()
    }
    this.emit('log', id)
  }

  /** Appends every pack's waiting lines, and trims a log that has grown well past what it keeps. */
  async #writeLogs(): Promise<void> {
    const batch = [...this.#logQueue]
    this.#logQueue.clear()
    for (const [id, lines] of batch) {
      if (!this.#hasLog(id)) continue
      const path = this.#logPath(id)
      const text = lines.join('')
      const epoch = this.#logEpoch.get(id) ?? 0
      this.#logWriting.set(id, text)
      try {
        await mkdirAsync(this.#logs, { recursive: true })
        let size = this.#logSizes.get(id)
        if (size === undefined) size = await statAsync(path).then((st) => st.size, () => 0)
        await appendFileAsync(path, text, { mode: 0o600 })
        this.#logSizes.set(id, size + Buffer.byteLength(text))
        // Cleared, or the pack removed, while the lines were on their way: they go with the rest.
        if ((this.#logEpoch.get(id) ?? 0) !== epoch || !this.#hasLog(id)) {
          rmSync(path, { force: true })
          this.#logSizes.delete(id)
          continue
        }
        // An audit log (far longer) only once it has grown well past what it keeps.
        const audit = this.#policy.audit
        if (size + Buffer.byteLength(text) > (audit ? 4_000_000 : 400_000)) {
          const keep = audit ? PACK_LIMITS.auditLogLines : PACK_LIMITS.logLines
          const kept = `${(await readFileAsync(path, 'utf8')).split('\n').filter(Boolean).slice(-keep).join('\n')}\n`
          if ((this.#logEpoch.get(id) ?? 0) === epoch) {
            const temp = `${path}.${process.pid}.tmp`
            await writeFileAsync(temp, kept, { mode: 0o600 })
            renameSync(temp, path)
            this.#logSizes.set(id, Buffer.byteLength(kept))
          }
        }
      } catch {
        // A log line that can't be written is dropped.
      } finally {
        if (this.#logWriting.get(id) === text) this.#logWriting.delete(id)
      }
    }
  }

  logLines(id: string): PackLogLine[] {
    let text = ''
    try {
      text = readFileSync(this.#logPath(id), 'utf8')
    } catch {
      // No log yet, or not a pack.
    }
    // Lines still on their way: being appended (unless they already landed), then waiting.
    const writing = this.#logWriting.get(id)
    if (writing && !text.endsWith(writing)) text += writing
    text += (this.#logQueue.get(id) ?? []).join('')
    return text
      .split('\n')
      .filter(Boolean)
      .slice(-(this.#policy.audit ? PACK_LIMITS.auditLogLines : PACK_LIMITS.logLines))
      .flatMap((l) => {
        try {
          return [JSON.parse(l) as PackLogLine]
        } catch {
          return []
        }
      })
  }

  clearLog(id: string): void {
    this.#logEpoch.set(id, (this.#logEpoch.get(id) ?? 0) + 1)
    this.#logQueue.delete(id)
    this.#logWriting.delete(id)
    this.#logSizes.delete(id)
    rmSync(this.#logPath(id), { force: true })
    this.emit('log', id)
  }
}

/** How long after the first look the packs that can wait are checked, and how long a saver holds them back again. */
const VERIFY_QUIET_MS = 60_000
const VERIFY_AGAIN_MS = 10 * 60_000

/** Contributions that only run in the pack's sandbox, from files it serves: a pack with nothing else is checked before it is served. */
const SERVED_ONLY = new Set(['apps', 'assets', 'panels', 'cards'])

function servedOnly(m: PackManifest): boolean {
  return (m.provides ?? []).length === 0 && Object.entries(m.contributes).every(([kind, items]) => SERVED_ONLY.has(kind) || !Array.isArray(items) || items.length === 0)
}

/** One pack's atelier.storage in memory: `version` counts its sets, `written` the last one on disk. */
interface KeptStorage {
  data: Record<string, unknown>
  /** `data` as JSON, as the last set measured it. */
  text: string
  installedAt: number
  version: number
  written: number
  writing: boolean
}

/** Log lines a pack may write in one second. */
const LOG_RATE = 50

/** The loaded packs, saying when they change, so what is derived from them (the sorted list) is made again only then. */
class LoadedMap extends Map<string, LoadedPack> {
  readonly #onChange: () => void

  constructor(onChange: () => void) {
    super()
    this.#onChange = onChange
  }

  override set(key: string, value: LoadedPack): this {
    super.set(key, value)
    this.#onChange()
    return this
  }

  override delete(key: string): boolean {
    const had = super.delete(key)
    if (had) this.#onChange()
    return had
  }

  override clear(): void {
    super.clear()
    this.#onChange()
  }
}

function fallbackManifest(id: string): PackManifest {
  return { format: PACK_FORMAT, manifestVersion: PACK_MANIFEST_NEW_VERSION, id, name: id, version: '0.0.0', description: '', contributes: {}, permissions: { ...NO_PACK_PERMISSIONS } }
}

/** The part of what was granted that a new version still lists as optional; null when nothing is left. */
function keepGranted(granted: PackOptionalPermissions, optional: PackOptionalPermissions | undefined): PackOptionalPermissions | null {
  const out: PackOptionalPermissions = {}
  const sites = (granted.sites ?? []).filter((h) => withinOptional(optional, { sites: [h] }))
  const network = (granted.network ?? []).filter((h) => withinOptional(optional, { network: [h] }))
  if (sites.length) out.sites = sites
  if (network.length) out.network = network
  for (const k of ['notifications', 'model', 'clipboard'] as const) if (granted[k] && withinOptional(optional, { [k]: true })) out[k] = true
  // Websites the person named stay while the new version may still ask for them.
  if (granted.hosts?.length && optional?.anyHost) out.hosts = granted.hosts
  return Object.keys(out).length > 0 ? out : null
}

/** The icons an unchecked manifest's apps name; they stay in memory, since the sidebar draws them. */
function appIcons(raw: unknown): string[] {
  const apps = (raw as { contributes?: { apps?: unknown } } | null)?.contributes?.apps
  if (!Array.isArray(apps)) return []
  return apps.flatMap((a) => (a && typeof a === 'object' && typeof (a as { icon?: unknown }).icon === 'string' ? [(a as { icon: string }).icon] : []))
}

/** A featured pack's manifest names the browser as {brand} (one folder serves both brandings): the name goes in as it loads. */
function withBrand(files: PackFiles): PackFiles {
  const raw = files.get(PACK_MANIFEST_FILE)
  if (!raw) return files
  const text = raw.toString('utf8')
  if (!text.includes('{brand}')) return files
  const out = new Map(files)
  out.set(PACK_MANIFEST_FILE, Buffer.from(text.replaceAll('{brand}', BRAND_NAME)))
  return out
}

/** A folder's state, cheaply: each file's path, size and time, without reading any (a draft's cache key). */
function folderStamp(dir: string, limit = 6000): string {
  const parts: string[] = []
  const walk = (at: string, rel: string): void => {
    let names: string[]
    try {
      names = readdirSync(at)
    } catch {
      return
    }
    for (const name of names.sort()) {
      if (parts.length >= limit) return
      const full = join(at, name)
      let st
      try {
        st = statSync(full)
      } catch {
        continue
      }
      if (st.isDirectory()) walk(full, `${rel}${name}/`)
      else parts.push(`${rel}${name}:${st.size}:${Math.round(st.mtimeMs)}`)
    }
  }
  walk(dir, '')
  return createHash('sha1').update(parts.join('|')).digest('hex')
}
