/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MEETING_SPEAKERS_MAX, UNSETTLED_STATUSES } from '@shared/meetings'
import { DIARIZE_MAX_MS, type SpeechBroker } from '@shared/speech'
import { mainT } from '../i18n/mainT'
import { log } from '../log'
import { assignSpeakers } from '../speech/speakers'
import type { MeetingFileStore } from './store'

// Who said what (MV-20) for one meeting: each stretch's audio (the meeting,
// then each rejoin) goes to the helper's `diarize` once, and its turns go on
// that stretch's 'system' lines. Stretches already done are skipped, so a
// rejoin only costs its own audio. Voices can't be matched across stretches
// (only turns come back), so a later stretch numbers on after the earlier ones.
// A stretch longer than the helper takes is passed over (and said so).

/**
 * Tells the voices apart and writes them on the lines. Resolves with how many
 * voices the meeting has now, or null when its lines changed while this ran
 * (they are left alone). Throws when the helper or its models can't do it.
 */
export async function separateSpeakers(store: MeetingFileStore, broker: Pick<SpeechBroker, 'diarize'>, id: string): Promise<number | null> {
  const detail = store.get(id)
  if (!detail) throw new Error(mainT('meetings.error.gone'))
  const rev = store.transcriptRev(id)
  const stretches = store.stretches(id)
  const from = store.diarizedCount(id)
  const segments = detail.segments
  const speakers = segments.map((s) => s.speaker ?? null)
  let next = speakers.reduce<number>((n, s) => Math.max(n, s ?? 0), 0)
  if (from >= stretches.length) return next
  // With no recording kept at all (Keep audio recordings off) there is nothing to listen to: nothing is
  // marked done, so the page can say why rather than "no voices found".
  if (!stretches.some((s) => s.audioPath)) return next
  const end = Math.max(detail.durationMs, segments.at(-1)?.endMs ?? 0)
  let tooLong = false
  for (let i = from; i < stretches.length; i++) {
    const stretch = stretches[i]!
    if ((stretch.endMs ?? end) - stretch.startMs > DIARIZE_MAX_MS) {
      tooLong = true
      continue
    }
    const inStretch: number[] = []
    segments.forEach((s, j) => {
      if (s.startMs >= stretch.startMs && (stretch.endMs === null || s.startMs < stretch.endMs)) inStretch.push(j)
    })
    // Only the others' lines get a voice; a stretch without them, or without audio, has nothing to do.
    if (!stretch.audioPath || !inStretch.some((j) => segments[j]!.source === 'system')) continue
    let turns: Awaited<ReturnType<NonNullable<SpeechBroker['diarize']>>> | undefined
    try {
      turns = await broker.diarize?.(stretch.audioPath, null)
    } catch (err) {
      log.warn('meetings', 'The helper couldn’t tell speakers apart', { id, error: String(err) })
      throw new Error(mainT('meetings.speakers.failed'))
    }
    if (!turns) throw new Error(mainT('meetings.speakers.unavailable'))
    const local = inStretch.map((j) => {
      const s = segments[j]!
      return { source: s.source, startMs: s.startMs - stretch.startMs, endMs: s.endMs - stretch.startMs }
    })
    const found = assignSpeakers(local, turns)
    let most = 0
    inStretch.forEach((j, k) => {
      const n = found[k] ?? null
      speakers[j] = n === null ? null : n + next
      if (n !== null && n > most) most = n
    })
    next += most
  }
  if (!store.setSpeakers(id, speakers, stretches.length, rev)) return null
  if (tooLong) throw new Error(mainT('meetings.speakers.tooLong', { minutes: DIARIZE_MAX_MS / 60_000 }))
  return speakers.reduce<number>((n, s) => (s !== null && s <= MEETING_SPEAKERS_MAX ? Math.max(n, s) : n), 0)
}

/** How often voices are matched again when the lines keep changing under them. */
const SEPARATE_TRIES = 3

export interface SpeakerSeparation {
  /** Tells a meeting's voices apart, joining a run already going for it; resolves with how many it has. */
  run(id: string): Promise<number>
  /** After a meeting ends or is transcribed again: runs when telling speakers apart is on, and only logs a failure. */
  after(id: string): void
  /** Waits for a run going on this meeting, at most `ms` (a summary waits for the voices this long). */
  wait(id: string, ms: number): Promise<void>
}

/** One run per meeting at a time; the store hears when one starts and ends, so the page can say so. */
export function createSpeakerSeparation(store: MeetingFileStore, broker: Pick<SpeechBroker, 'diarize'>, wanted: () => boolean): SpeakerSeparation {
  const running = new Map<string, Promise<number>>()
  const run = (id: string): Promise<number> => {
    const going = running.get(id)
    if (going) return going
    const next = (async (): Promise<number> => {
      // Lines that changed under it (a rejoin, a transcribe again) are matched again once the meeting has
      // settled; a meeting that is live again gets its turn when it ends.
      for (let tries = 0; tries < SEPARATE_TRIES; tries++) {
        const count = await separateSpeakers(store, broker, id)
        if (count !== null) return count
        const status = store.status(id)
        if (status === null || UNSETTLED_STATUSES.includes(status)) break
      }
      return 0
    })().finally(() => {
      running.delete(id)
      store.setSeparating(id, false)
    })
    running.set(id, next)
    store.setSeparating(id, true)
    return next
  }
  return {
    run,
    after: (id) => {
      if (!wanted() || !store.has(id) || !store.stretches(id).some((s) => s.audioPath)) return
      void run(id).catch((err: unknown) => log.warn('meetings', 'Telling speakers apart failed', { id, error: String(err) }))
    },
    wait: async (id, ms) => {
      const going = running.get(id)
      if (!going) return
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms)
        void going
          .catch(() => 0)
          .then(() => {
            clearTimeout(timer)
            resolve()
          })
      })
    },
  }
}
