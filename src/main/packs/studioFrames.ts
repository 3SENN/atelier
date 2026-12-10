/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// A draft's pictures from its checks (docs/studio.md › Checks): each run's
// frames are kept beside the draft's history, so the chat's playtest card
// and the proposal card can show them after the check has left memory. The
// newest STUDIO_LIMITS.runs runs are kept; they go with the draft.
import { randomBytes } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { STUDIO_LIMITS, STUDIO_RUN_PATTERN, type StudioRun } from '@shared/studio'
import { log } from '../log'

/** A picture a check took, as test_pack and Run checks return them. */
export interface CheckImage {
  label: string
  mediaType: 'image/jpeg' | 'image/png'
  data: string
}

const runFile = z.object({
  version: z.literal(1),
  at: z.number(),
  by: z.enum(['you', 'companion']),
  ok: z.boolean(),
  app: z.string().nullable(),
  /** How many of the frames are the app's (the rest are panels and world stills). */
  played: z.number().int().min(0),
  /** Which of the app's frames is its picture for the cards (its light view); the last of them when absent. */
  still: z.number().int().min(0).optional(),
  frames: z.array(z.object({ label: z.string(), file: z.string().regex(/^\d{1,2}\.(jpg|png)$/) })),
})

const MEDIA = { jpg: 'image/jpeg', png: 'image/png' } as const

export class StudioFrames {
  readonly #root: string
  readonly #now: () => number

  /** `root` holds a folder per draft (the history's); the pictures go in its `frames/`. */
  constructor(root: string, now: () => number = Date.now) {
    this.#root = root
    this.#now = now
  }

  #dir(id: string): string {
    return join(this.#root, id, 'frames')
  }

  /** Keeps a check's pictures; the run's id, or null when it took none. `played` is how many of them are the app's frames, `still` the one for the cards. */
  save(id: string, images: readonly CheckImage[], meta: { by: 'you' | 'companion'; ok: boolean; app: string | null; played: number; still?: number }): string | null {
    if (images.length === 0) return null
    const at = this.#now()
    const run = `${at}-${randomBytes(3).toString('hex')}`
    const dir = join(this.#dir(id), run)
    try {
      mkdirSync(dir, { recursive: true })
      const frames = images.slice(0, 16).map((image, i) => {
        const file = `${i}.${image.mediaType === 'image/png' ? 'png' : 'jpg'}`
        writeFileSync(join(dir, file), Buffer.from(image.data, 'base64'))
        return { label: image.label.slice(0, 200), file }
      })
      // Written last: a run without it is one that didn't finish, and is never shown.
      const played = Math.min(meta.played, frames.length)
      const still = meta.still !== undefined && meta.still < played ? { still: meta.still } : {}
      writeFileSync(join(dir, 'run.json'), `${JSON.stringify({ version: 1, at, by: meta.by, ok: meta.ok, app: meta.app, played, ...still, frames })}\n`)
    } catch (err) {
      log.warn('packs', 'A check’s pictures could not be kept', { draft: id, error: err instanceof Error ? err.message : String(err) })
      rmSync(dir, { recursive: true, force: true })
      return null
    }
    this.#prune(id)
    return run
  }

  /** A run's pictures as data URLs, or null when it is gone. */
  read(id: string, run: string): StudioRun | null {
    if (!STUDIO_RUN_PATTERN.test(run)) return null
    const meta = this.#meta(id, run)
    if (!meta) return null
    const frames: StudioRun['frames'] = []
    for (const f of meta.frames) {
      const data = this.#file(id, run, f.file)
      if (data) frames.push({ label: f.label, src: data })
    }
    return { run, at: meta.at, by: meta.by, ok: meta.ok, app: meta.app, frames }
  }

  /** The app's picture: its light view (else its last frame) in the newest run that played it, as a data URL. */
  still(id: string): string | null {
    for (const run of this.#runs(id).reverse()) {
      const meta = this.#meta(id, run)
      if (!meta || meta.played === 0) continue
      const last = meta.frames[meta.still !== undefined && meta.still < meta.played ? meta.still : meta.played - 1]
      const data = last ? this.#file(id, run, last.file) : null
      if (data) return data
    }
    return null
  }

  #meta(id: string, run: string): z.infer<typeof runFile> | null {
    try {
      const parsed = runFile.safeParse(JSON.parse(readFileSync(join(this.#dir(id), run, 'run.json'), 'utf8')))
      return parsed.success ? parsed.data : null
    } catch {
      return null
    }
  }

  #file(id: string, run: string, file: string): string | null {
    try {
      const ext = file.endsWith('.png') ? 'png' : 'jpg'
      return `data:${MEDIA[ext]};base64,${readFileSync(join(this.#dir(id), run, file)).toString('base64')}`
    } catch {
      return null
    }
  }

  /** The draft's runs, oldest first. */
  #runs(id: string): string[] {
    let names: string[]
    try {
      names = readdirSync(this.#dir(id))
    } catch {
      return []
    }
    return names.filter((n) => STUDIO_RUN_PATTERN.test(n)).sort((a, b) => Number(a.split('-')[0]) - Number(b.split('-')[0]) || a.localeCompare(b))
  }

  #prune(id: string): void {
    const runs = this.#runs(id)
    for (const run of runs.slice(0, Math.max(0, runs.length - STUDIO_LIMITS.runs))) rmSync(join(this.#dir(id), run), { recursive: true, force: true })
  }
}
