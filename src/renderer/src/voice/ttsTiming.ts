/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { TTS_SAMPLE_RATE, type TtsMark } from '@shared/tts'

// Which word the Atelier voice is saying. The model gives no word timings, only where each piece of the text starts
// and where its speech ends, so a piece's time is shared out over its words by their length, with a little more
// after a comma or a full stop, where the voice pauses. Good enough to follow along; the system voices' own word
// events are used where they read.

/** Letters a second at speed 1, for a piece whose end isn't known yet. */
const LETTERS_PER_SECOND = 14

function weight(word: string): number {
  const letters = word.replace(/[^\p{L}\p{N}]/gu, '').length
  const pause = /[.!?…]["'”’)\]]*$/.test(word) ? 6 : /[,;:–—]$/.test(word) ? 3 : 0
  return letters + 1 + pause
}

/** The word of `text` being said at `sample` (of the read-aloud's audio): its start and length, or null between pieces. */
export function wordAt(text: string, marks: readonly TtsMark[], sample: number, rate: number): [number, number] | null {
  let mark: TtsMark | undefined
  for (const m of marks) if (m.from <= sample && (!mark || m.from >= mark.from)) mark = m
  if (!mark) return null
  const words = Array.from(text.slice(mark.start, mark.end).matchAll(/\S+/g), (m) => ({ start: mark.start + (m.index ?? 0), word: m[0], weight: weight(m[0]) }))
  if (!words.length) return null
  const total = words.reduce((s, w) => s + w.weight, 0)
  const end = mark.speechEnd ?? mark.from + (total / (LETTERS_PER_SECOND * rate)) * TTS_SAMPLE_RATE
  if (sample >= end) return null
  const at = ((sample - mark.from) / Math.max(1, end - mark.from)) * total
  let sum = 0
  for (const w of words) {
    sum += w.weight
    if (at < sum) return [w.start, w.word.length]
  }
  return null
}

/** Where a stretch of audio played: its first sample and the audio clock time it started at. */
export interface Played {
  sample: number
  time: number
  length: number
}

/** The sample playing at audio clock time `now`, from the stretches scheduled so far (in order). */
export function sampleAt(played: readonly Played[], now: number): number {
  let current: Played | undefined
  for (const p of played) {
    if (p.time <= now) current = p
    else break
  }
  if (!current) return -1
  return current.sample + Math.min(current.length, Math.round((now - current.time) * TTS_SAMPLE_RATE))
}
