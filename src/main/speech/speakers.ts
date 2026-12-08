/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */
// Who said what (MV-20): the helper's `diarize` answers with turns of the
// recording (who spoke when, speakers numbered as it found them); this puts
// them on a meeting's 'system' lines, by time. The microphone is the person
// recording ("You"), so its lines get none. Pure, and one sweep over lines
// and turns sorted by time: each line looks only at the turns that overlap
// it, so a long meeting (or one turn that spans all of it) stays cheap.
import type { SpeakerTurn, SpeechSource } from '../../shared/speech'

export interface TimedSegment {
  source: SpeechSource
  startMs: number
  endMs: number
}

/** A line gets a speaker only when that speaker covers at least this share of it. */
export const MIN_SHARE = 0.3
/** The recording holds the microphone too: the voice that fills this share of its lines is the person recording. */
const OWN_VOICE_SHARE = 0.5

/** For each segment (by index), how long each speaker overlaps it. */
function overlapsPerSegment(segments: readonly TimedSegment[], turns: readonly SpeakerTurn[]): Array<Map<number, number>> {
  const out = segments.map(() => new Map<number, number>())
  const order = segments.map((_, i) => i).sort((a, b) => segments[a]!.startMs - segments[b]!.startMs)
  const sorted = turns.filter((t) => t.endMs > t.startMs).sort((a, b) => a.startMs - b.startMs)
  // Turns that started before the current line ends and haven't ended before it starts.
  const active: SpeakerTurn[] = []
  let next = 0
  for (const i of order) {
    const { startMs: from, endMs: to } = segments[i]!
    if (to <= from) continue
    while (next < sorted.length && sorted[next]!.startMs < to) active.push(sorted[next++]!)
    // Lines come in order of start, so a turn over before this one starts is over for every later one too.
    let kept = 0
    for (const t of active) if (t.endMs > from) active[kept++] = t
    active.length = kept
    const m = out[i]!
    for (const t of active) {
      const shared = Math.min(t.endMs, to) - Math.max(t.startMs, from)
      if (shared > 0) m.set(t.speaker, (m.get(t.speaker) ?? 0) + shared)
    }
  }
  return out
}

const ranked = (m: Map<number, number>): [number, number][] => [...m].sort((a, b) => b[1] - a[1] || a[0] - b[0])

/**
 * The speaker of each segment, in order: null for microphone lines and for
 * lines no speaker covers enough of; otherwise 1, 2, 3… numbered by who is
 * heard first, so the labels read in the meeting's order.
 */
export function assignSpeakers(segments: readonly TimedSegment[], turns: readonly SpeakerTurn[]): (number | null)[] {
  const out: (number | null)[] = segments.map(() => null)
  if (!turns.length || !segments.length) return out
  const overlaps = overlapsPerSegment(segments, turns)

  // The person recording: the voice heard most while the microphone has words.
  const onMic = new Map<number, number>()
  let micTime = 0
  segments.forEach((s, i) => {
    if (s.source !== 'mic' || s.endMs <= s.startMs) return
    micTime += s.endMs - s.startMs
    for (const [speaker, ms] of overlaps[i]!) onMic.set(speaker, (onMic.get(speaker) ?? 0) + ms)
  })
  const top = ranked(onMic)[0]
  const own = top && micTime > 0 && top[1] / micTime >= OWN_VOICE_SHARE ? top[0] : null

  const numbers = new Map<number, number>()
  const order = segments.map((_, i) => i).sort((a, b) => segments[a]!.startMs - segments[b]!.startMs)
  for (const i of order) {
    const s = segments[i]!
    const length = s.endMs - s.startMs
    if (s.source !== 'system' || length <= 0) continue
    const best = ranked(overlaps[i]!).find(([speaker]) => speaker !== own)
    if (!best || best[1] / length < MIN_SHARE) continue
    if (!numbers.has(best[0])) numbers.set(best[0], numbers.size + 1)
    out[i] = numbers.get(best[0])!
  }
  return out
}
