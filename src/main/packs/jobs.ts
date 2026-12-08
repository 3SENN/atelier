/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Packs' background jobs (contributes.jobs, docs/packs.md › Background jobs):
// a module each, run in the pack's tool host on a timer while Atelier is open
// and the pack is on. Nothing runs while Atelier is closed; a run missed then
// happens once, a minute or so after it starts. A run that answers
// `{ again: true }` has work left (a crawl, results still coming in) and gets
// another shortly (or after `again` seconds, when it says a number, at most
// its interval), up to a limit, then waits for its next turn; a pack may also
// ask for a run soon (atelier.jobs.run) after it queued work. One job of a pack
// runs at a time, and each run is held to the tool host's time limit.

import { PACK_JOB_LIMITS, type PackJob, type PackJobState } from '@shared/packs'

export interface JobOutcome {
  ok: boolean
  value?: unknown
  error?: string
}

export interface PackJobsDeps {
  /** The packs that run now, with their jobs. */
  packs(): Array<{ packId: string; jobs: readonly PackJob[] }>
  /** Runs one job's module (`job:<id>` in the tool host). */
  run(packId: string, jobId: string): Promise<JobOutcome>
  log(packId: string, level: 'info' | 'warn', message: string): void
  /** The pack's page shows what its jobs did. */
  changed?(packId: string): void
  /** Energy saver: jobs wait for twice their time. */
  lighter?(): boolean
  now?(): number
}

interface JobRecord {
  lastRunAt: number | null
  /** When it runs next; null: at its normal time after the last run. */
  dueAt: number | null
  running: boolean
  againRuns: number
  lastSummary: string | null
  lastError: string | null
}

const TICK_MS = 15_000

export class PackJobs {
  readonly #deps: PackJobsDeps
  readonly #records = new Map<string, JobRecord>()
  readonly #startedAt: number
  #timer: ReturnType<typeof setInterval> | null = null
  #soon: ReturnType<typeof setTimeout> | null = null
  #soonAt = Infinity

  constructor(deps: PackJobsDeps) {
    this.#deps = deps
    this.#startedAt = this.#now()
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }

  start(): void {
    if (this.#timer) return
    this.#timer = setInterval(() => this.tick(), TICK_MS)
    this.#timer.unref?.()
  }

  dispose(): void {
    if (this.#timer) clearInterval(this.#timer)
    if (this.#soon) clearTimeout(this.#soon)
    this.#timer = this.#soon = null
    this.#soonAt = Infinity
  }

  #record(packId: string, jobId: string): JobRecord {
    const key = `${packId}\u0000${jobId}`
    let r = this.#records.get(key)
    if (!r) {
      r = { lastRunAt: null, dueAt: null, running: false, againRuns: 0, lastSummary: null, lastError: null }
      this.#records.set(key, r)
    }
    return r
  }

  /** When a job is due: soon when asked, else its interval after the last run, and a while after start-up for the first. */
  #dueAt(job: PackJob, r: JobRecord): number {
    if (r.dueAt !== null) return r.dueAt
    const every = job.every * 60_000 * (this.#deps.lighter?.() ? 2 : 1)
    return r.lastRunAt === null ? this.#startedAt + PACK_JOB_LIMITS.startDelayMs : r.lastRunAt + every
  }

  /** Starts every job that is due, one per pack at a time. */
  tick(): void {
    const now = this.#now()
    for (const { packId, jobs } of this.#deps.packs()) {
      if (jobs.some((j) => this.#record(packId, j.id).running)) continue
      const due = jobs.find((j) => this.#dueAt(j, this.#record(packId, j.id)) <= now)
      if (due) void this.#run(packId, due)
    }
  }

  /** atelier.jobs.run and Run now: the job (or each of the pack's) runs within seconds. */
  runSoon(packId: string, jobId: string | null): { queued: boolean } {
    const pack = this.#deps.packs().find((p) => p.packId === packId)
    if (!pack) return { queued: false }
    const now = this.#now()
    for (const job of pack.jobs) {
      if (jobId !== null && job.id !== jobId) continue
      const r = this.#record(packId, job.id)
      r.dueAt = Math.min(r.dueAt ?? Infinity, now + PACK_JOB_LIMITS.soonMs)
      r.againRuns = 0
    }
    this.#wake(PACK_JOB_LIMITS.soonMs)
    return { queued: true }
  }

  /** A tick in `ms`, sooner than the regular one; an earlier wake-up replaces a later one. */
  #wake(ms: number): void {
    if (ms >= TICK_MS) return
    const at = this.#now() + ms
    if (this.#soon && this.#soonAt <= at) return
    if (this.#soon) clearTimeout(this.#soon)
    this.#soonAt = at
    this.#soon = setTimeout(() => {
      this.#soon = null
      this.#soonAt = Infinity
      this.tick()
    }, ms + 50)
    this.#soon.unref?.()
  }

  async #run(packId: string, job: PackJob): Promise<void> {
    const r = this.#record(packId, job.id)
    r.running = true
    r.dueAt = null
    this.#deps.changed?.(packId)
    let again = false
    let afterMs: number = PACK_JOB_LIMITS.soonMs
    try {
      const outcome = await this.#deps.run(packId, job.id)
      r.lastRunAt = this.#now()
      if (outcome.ok) {
        const { summary, again: more, afterMs: wait } = readAnswer(outcome.value)
        r.lastSummary = summary
        r.lastError = null
        again = more
        afterMs = wait
        this.#deps.log(packId, 'info', `job ${job.id}: ${summary ?? 'done'}${more ? ' (more to do)' : ''}`)
      } else {
        r.lastError = (outcome.error ?? 'failed').slice(0, 300)
        this.#deps.log(packId, 'warn', `job ${job.id} failed: ${r.lastError}`)
      }
    } catch (err) {
      r.lastRunAt = this.#now()
      r.lastError = (err instanceof Error ? err.message : String(err)).slice(0, 300)
      this.#deps.log(packId, 'warn', `job ${job.id} failed: ${r.lastError}`)
    } finally {
      r.running = false
    }
    // Work left: another run shortly (or when the job said), a limited number of times in a row.
    if (again && r.againRuns < PACK_JOB_LIMITS.againMax) {
      const wait = Math.min(Math.max(afterMs, PACK_JOB_LIMITS.soonMs), job.every * 60_000)
      r.againRuns++
      r.dueAt = this.#now() + wait
      this.#wake(wait)
    } else r.againRuns = 0
    this.#deps.changed?.(packId)
  }

  /** What each of a pack's jobs last did, for its page. */
  states(packId: string, jobs: readonly PackJob[]): PackJobState[] {
    return jobs.map((j) => {
      const r = this.#records.get(`${packId}\u0000${j.id}`)
      return { id: j.id, name: j.name, every: j.every, running: r?.running ?? false, lastRunAt: r?.lastRunAt ?? null, lastSummary: r?.lastSummary ?? null, lastError: r?.lastError ?? null }
    })
  }

  /** A pack that was turned off or removed: what its jobs did is forgotten. */
  forget(packId: string): void {
    for (const key of [...this.#records.keys()]) if (key.startsWith(`${packId}\u0000`)) this.#records.delete(key)
  }
}

/**
 * A job's answer: a line of text, or { summary, again }, where again is true
 * (run again in a few seconds) or the seconds to wait before the next run.
 */
export function readAnswer(value: unknown): { summary: string | null; again: boolean; afterMs: number } {
  const soon = PACK_JOB_LIMITS.soonMs
  if (typeof value === 'string') return { summary: value.slice(0, 300) || null, again: false, afterMs: soon }
  if (value && typeof value === 'object') {
    const v = value as { summary?: unknown; again?: unknown }
    const seconds = typeof v.again === 'number' && Number.isFinite(v.again) && v.again > 0 ? v.again : null
    return { summary: typeof v.summary === 'string' ? v.summary.slice(0, 300) || null : null, again: v.again === true || seconds !== null, afterMs: seconds === null ? soon : Math.round(seconds * 1000) }
  }
  return { summary: null, again: false, afterMs: soon }
}
