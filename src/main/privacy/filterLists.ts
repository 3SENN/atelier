/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createHash } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { adsAndTrackingLists } from '@ghostery/adblocker'
import { AD_LISTS, type AdListId, type FilterListsStatus } from '@shared/privacyPack'
import { log } from '../log'
import type { FilterBuildReply, FilterBuildRequest } from './filterWorker'

// PV-12, PV-13: the ad and tracker blocker's lists stay current, as Brave's
// do. Before, the engine was downloaded once and read from disk ever after,
// so new ad and tracking domains were never blocked. Now, while blocking is
// on, the lists Atelier always used (Ghostery's copies of EasyList,
// EasyPrivacy, uBlock Origin's and Peter Lowe's), any extra lists the person
// turned on and their own filters are fetched again once a day, built into a
// new engine in a worker thread (filterWorker.ts) and swapped in without a
// restart; the new engine is also written where the next launch reads it. A
// change to the extra lists or your own filters rebuilds at once. A failed or
// suspicious download keeps the engine in use. Nothing is fetched in smoke runs.

export const FILTER_MAX_AGE_MS = 24 * 60 * 60 * 1000
export const FILTER_CHECK_MS = 60 * 60 * 1000
/** The first check waits a little after start, so it never competes with restoring windows. */
export const FILTER_FIRST_CHECK_MS = 20_000
export const FILTER_LIST_MAX_BYTES = 16 * 1024 * 1024
/** An engine with fewer rules than this was built from something other than the lists (an error page, a truncated file) and is never swapped in. */
export const MIN_ENGINE_RULES = 20_000
const BUILD_TIMEOUT_MS = 3 * 60_000
const META_FILE = 'filter-lists.json'

/** uBlock Origin's resources (scriptlets and redirect stubs), beside the lists Ghostery hosts. */
export const RESOURCES_URL = (adsAndTrackingLists[0] ?? '').replace(/\/easylist\/easylist\.txt$/, '/ublock-origin/resources.json')

/** What a download must look like to be used as a list: text with rules, not a web page, within the size limit. */
export function looksLikeAdList(text: string): boolean {
  if (!text || text.length > FILTER_LIST_MAX_BYTES || /^\s*</.test(text)) return false
  return /^(\|\||@@|##|[^\s!#\[][^\n]*(\$|##|\^))/m.test(text)
}

/** The lists and filters an engine was built from, so a change is noticed. */
export function filterSignature(extra: readonly AdListId[], custom: string): string {
  return createHash('sha256').update(JSON.stringify([[...extra].sort(), custom.trim()])).digest('hex').slice(0, 16)
}

interface Meta {
  updatedAt: number | null
  signature: string
  rules: number
  customRules: number
  /** The engine file's modification time when this record was written: any other means the file isn't the one built here (Ghostery rebuilt it from the base lists after an update, or it was deleted). */
  engineMtime: number | null
}

export interface FilterListsDeps {
  /** Atelier's data folder (the engine file and filter-lists.json). */
  dir: string
  enginePath: string
  fetchText(url: string): Promise<string>
  /** Builds an engine (the worker thread, or a stand-in in tests). */
  build(req: FilterBuildRequest): Promise<FilterBuildReply>
  /** Puts a new engine in use (AdBlocker.replace). */
  swap(bytes: Uint8Array): void
  /** Whether blocking runs anywhere; the lists are fetched only then. */
  active(): boolean
  extraLists(): readonly AdListId[]
  custom(): string
  now?(): number
  /** No downloads (smoke runs). */
  offline?: boolean
}

export class FilterLists {
  readonly #deps: FilterListsDeps
  readonly #now: () => number
  #meta: Meta | null = null
  #state: FilterListsStatus['state'] = 'idle'
  #running: Promise<FilterListsStatus> | null = null
  #timers: ReturnType<typeof setTimeout>[] = []

  constructor(deps: FilterListsDeps) {
    this.#deps = deps
    this.#now = deps.now ?? Date.now
  }

  /** Checks a little after start and then every hour; each check fetches only when the engine is a day old or its lists changed. */
  start(): void {
    const first = setTimeout(() => void this.ensure(), FILTER_FIRST_CHECK_MS)
    const every = setInterval(() => void this.ensure(), FILTER_CHECK_MS)
    first.unref?.()
    every.unref?.()
    this.#timers.push(first, every)
  }

  stop(): void {
    for (const t of this.#timers.splice(0)) clearTimeout(t)
  }

  #engineMtime(): Promise<number | null> {
    return stat(this.#deps.enginePath).then((s) => s.mtimeMs, () => null)
  }

  async #readMeta(): Promise<Meta> {
    if (this.#meta) return this.#meta
    try {
      const raw = JSON.parse(await readFile(join(this.#deps.dir, META_FILE), 'utf8')) as Partial<Meta>
      this.#meta = {
        updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : null,
        signature: String(raw.signature ?? ''),
        rules: Number(raw.rules) || 0,
        customRules: Number(raw.customRules) || 0,
        engineMtime: typeof raw.engineMtime === 'number' ? raw.engineMtime : null,
      }
    } catch {
      // No record yet: the engine on disk is the first one Atelier downloaded, with the base lists only.
      const built = await this.#engineMtime()
      this.#meta = { updatedAt: built, signature: filterSignature([], ''), rules: 0, customRules: 0, engineMtime: built }
    }
    return this.#meta
  }

  /**
   * Whether the engine in use is current: built within a day, from the lists
   * and filters set now, and still the file that was built from them.
   */
  async fresh(): Promise<boolean> {
    const meta = await this.#readMeta()
    const signature = filterSignature(this.#deps.extraLists(), this.#deps.custom())
    if (meta.updatedAt === null || this.#now() - meta.updatedAt >= FILTER_MAX_AGE_MS || meta.signature !== signature) return false
    return meta.engineMtime !== null && (await this.#engineMtime()) === meta.engineMtime
  }

  /** Fetches and rebuilds when the engine is stale or its lists changed, and blocking is on. */
  async ensure(): Promise<FilterListsStatus> {
    if (this.#deps.offline || !this.#deps.active() || (await this.fresh())) {
      // A change that turned out to need nothing (a list switched on and off again) isn't left showing as updating.
      if (this.#state === 'updating' && !this.#running) this.#state = 'idle'
      return this.status()
    }
    return this.update()
  }

  /** A change to the lists or filters is about to rebuild the engine: the status says so at once (PV-13). */
  pending(): void {
    if (!this.#deps.offline && this.#deps.active()) this.#state = 'updating'
  }

  /**
   * Fetches every list now and swaps in the new engine. One run at a time: a
   * call during a run waits for it, and when the lists or filters changed
   * while it ran, runs again so the newest ones are in the engine.
   */
  async update(): Promise<FilterListsStatus> {
    if (this.#deps.offline) return this.status()
    this.#running ??= this.#update().finally(() => {
      this.#running = null
    })
    const status = await this.#running
    const now = filterSignature(this.#deps.extraLists(), this.#deps.custom())
    if (status.state === 'idle' && this.#meta && this.#meta.signature !== now) return this.update()
    return status
  }

  async #update(): Promise<FilterListsStatus> {
    this.#state = 'updating'
    const extra = this.#deps.extraLists()
    const custom = this.#deps.custom()
    try {
      // The base lists must all arrive; an extra list that fails is left out this time and tried again tomorrow.
      const base = await Promise.all(adsAndTrackingLists.map((url) => this.#fetchList(url)))
      const extras = await Promise.all(
        AD_LISTS.filter((l) => extra.includes(l.id)).map((l) =>
          this.#fetchList(l.url).catch((err: unknown) => {
            log.warn('adblock', 'An extra filter list could not be fetched', { list: l.id, error: err instanceof Error ? err.message : String(err) })
            return ''
          }),
        ),
      )
      const resources = await this.#deps.fetchText(RESOURCES_URL).catch(() => '')
      const reply = await this.#deps.build({ lists: [...base, ...extras], custom, resources: resources.trim().startsWith('{') || resources.trim().startsWith('[') ? resources : '' })
      if (!reply.ok) throw new Error(reply.error)
      if (reply.rules < MIN_ENGINE_RULES) throw new Error(`The new engine has only ${reply.rules} rules.`)
      this.#deps.swap(reply.bytes)
      await writeFile(this.#deps.enginePath, reply.bytes).catch((err: unknown) => log.warn('adblock', 'The new engine could not be saved', { error: String(err) }))
      this.#meta = { updatedAt: this.#now(), signature: filterSignature(extra, custom), rules: reply.rules, customRules: reply.customRules, engineMtime: await this.#engineMtime() }
      await writeFile(join(this.#deps.dir, META_FILE), JSON.stringify({ version: 1, ...this.#meta })).catch(() => undefined)
      this.#state = 'idle'
      log.info('adblock', 'Filter lists updated', { rules: reply.rules, extra: extra.length, customRules: reply.customRules })
    } catch (err) {
      this.#state = 'failed'
      log.warn('adblock', 'Updating the filter lists failed; the current engine stays in use', { error: err instanceof Error ? err.message : String(err) })
    }
    return this.status()
  }

  async #fetchList(url: string): Promise<string> {
    const text = await this.#deps.fetchText(url)
    if (!looksLikeAdList(text)) throw new Error(`${url} is not a filter list.`)
    return text
  }

  status(): FilterListsStatus {
    const meta = this.#meta
    return { updatedAt: meta?.updatedAt ?? null, rules: meta?.rules ?? 0, customRules: meta?.customRules ?? 0, state: this.#state }
  }

  /** The status, after reading the record on disk the first time. */
  async statusNow(): Promise<FilterListsStatus> {
    await this.#readMeta()
    return this.status()
  }
}

/** Runs one build in out/main/filterWorker.js, ending the thread afterwards; a build that hangs is stopped. */
export function workerBuild(workerPath: string = join(__dirname, 'filterWorker.js')): (req: FilterBuildRequest) => Promise<FilterBuildReply> {
  return (req) =>
    new Promise((resolve) => {
      let worker: Worker
      try {
        worker = new Worker(workerPath)
      } catch (err) {
        resolve({ ok: false, error: err instanceof Error ? err.message : String(err) })
        return
      }
      const done = (reply: FilterBuildReply): void => {
        clearTimeout(timer)
        resolve(reply)
        void worker.terminate().catch(() => undefined)
      }
      const timer = setTimeout(() => done({ ok: false, error: 'Building the filter engine took too long.' }), BUILD_TIMEOUT_MS)
      worker.once('message', (reply: FilterBuildReply) => done(reply))
      worker.once('error', (err) => done({ ok: false, error: err.message }))
      worker.postMessage(req)
    })
}
