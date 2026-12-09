/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { LearnedView } from '@shared/voice'
import { errorMessage, log } from '../log'
import { writeAtomic } from '../settings'
import { readJson } from '../stores'
import type { LearnedWord, SiteHabits } from './cleanup'
import { HABIT_AFTER, LEARNED_MAX_SITES, LEARNED_MAX_WORDS, learnedWords, remember, siteHabits, type Learned, type LearnedEntry, type Observation } from './learning'

// What dictation learned from corrections (MV-17), in userData/voice-learned.json.
// Nothing is read until learning is on and a dictation needs it, and writes
// wait a few seconds so a burst of corrections is one write. Settings › Voice
// lists it and forgets one fix or all; Reset Atelier deletes the file.

const FILE = 'voice-learned.json'
const SAVE_DELAY_MS = 4000

const wordSchema = z.object({ from: z.string().min(1).max(80), to: z.string().min(1).max(80), seen: z.number().int().min(1), learnedAt: z.number().nullable() })
const fileSchema = z.object({
  // Read one by one: an entry that doesn't fit is dropped, never the rest with it.
  words: z.array(z.unknown()).catch([]),
  sites: z.record(z.string().max(253), z.object({ stop: z.number().int().min(-5).max(5), lower: z.number().int().min(-5).max(5) })).catch({}),
})

function readWords(raw: readonly unknown[]): LearnedEntry[] {
  const words: LearnedEntry[] = []
  for (const w of raw) {
    const parsed = wordSchema.safeParse(w)
    if (parsed.success) words.push(parsed.data)
  }
  return words.slice(-LEARNED_MAX_WORDS)
}

const EMPTY: Learned = { words: [], sites: {} }

export class LearnStore {
  readonly #path: string
  #state: Learned | null = null
  #timer: NodeJS.Timeout | null = null
  #onChange: (() => void) | null = null

  constructor(userData: string) {
    this.#path = join(userData, FILE)
  }

  /** Called after each change (Settings › Voice reloads its list). */
  onChange(fn: (() => void) | null): void {
    this.#onChange = fn
  }

  #load(): Learned {
    if (this.#state) return this.#state
    const raw = readJson(this.#path)
    const parsed = raw === undefined ? null : fileSchema.safeParse(raw)
    this.#state = parsed?.success ? { words: readWords(parsed.data.words), sites: Object.fromEntries(Object.entries(parsed.data.sites).slice(-LEARNED_MAX_SITES)) } : { ...EMPTY }
    return this.#state
  }

  words(): LearnedWord[] {
    return learnedWords(this.#load())
  }

  habits(host: string | null): SiteHabits | null {
    return siteHabits(this.#load(), host)
  }

  /** The spellings in use, for the recognizer's word hints. */
  vocabulary(): string[] {
    return [...new Set(this.words().map((w) => w.to))]
  }

  add(o: Observation, host: string | null): void {
    const before = this.#load()
    const next = remember(before, o, host, Date.now())
    this.#state = next
    this.#schedule()
  }

  /** Everything the file keeps (fixes in use first, then those seen once; sites with habits first), so all of it can be seen and forgotten. */
  view(): LearnedView {
    const s = this.#load()
    const words = s.words.map((w) => ({ from: w.from, to: w.to, seen: w.seen, waiting: w.learnedAt === null }))
    const sites = Object.entries(s.sites).map(([host, v]) => ({ host, noFinalStop: v.stop >= HABIT_AFTER, lowerStart: v.lower >= HABIT_AFTER }))
    return {
      words: [...words.filter((w) => !w.waiting), ...words.filter((w) => w.waiting)],
      sites: [...sites.filter((h) => h.noFinalStop || h.lowerStart), ...sites.filter((h) => !h.noFinalStop && !h.lowerStart)],
    }
  }

  /** Forgets one fix, one site's habits, or (null) everything. */
  forget(what: { from: string; to: string } | { host: string } | null): void {
    const s = this.#load()
    if (what === null) this.#state = { words: [], sites: {} }
    else if ('host' in what) {
      const sites = { ...s.sites }
      delete sites[what.host]
      this.#state = { ...s, sites }
    } else this.#state = { ...s, words: s.words.filter((w) => !(w.from === what.from && w.to === what.to)) }
    this.#schedule()
  }

  /** Writes now (quit). */
  flush(): void {
    if (!this.#timer) return
    clearTimeout(this.#timer)
    this.#timer = null
    this.#write()
  }

  /** Reset Atelier: the file goes, and so does anything learned but not yet saved (a save still waiting would write it back). */
  wipe(dryRun: boolean): string[] {
    const held = this.#state !== null && (this.#state.words.length > 0 || Object.keys(this.#state.sites).length > 0)
    if (!existsSync(this.#path) && !held && !this.#timer) return []
    if (!dryRun) {
      if (this.#timer) clearTimeout(this.#timer)
      this.#timer = null
      this.#state = null
      rmSync(this.#path, { force: true })
      this.#onChange?.()
    }
    return [this.#path]
  }

  #schedule(): void {
    this.#onChange?.()
    if (this.#timer) return
    this.#timer = setTimeout(() => {
      this.#timer = null
      this.#write()
    }, SAVE_DELAY_MS)
    this.#timer.unref?.()
  }

  #write(): void {
    const s = this.#state
    if (!s) return
    try {
      // Nothing learned: no file at all.
      if (s.words.length === 0 && Object.keys(s.sites).length === 0) rmSync(this.#path, { force: true })
      else writeAtomic(this.#path, JSON.stringify(s))
    } catch (err) {
      log.warn('voice', 'learned words not saved', { error: errorMessage(err) })
    }
  }
}
