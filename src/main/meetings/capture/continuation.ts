/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { detectMeeting, type MeetingProvider } from '@shared/meetingCapture'
import { CONTINUE_WITHIN_MS, type AudioOnlyReason, type ContinuationCandidate, type MeetingKind, type MeetingStatus } from '@shared/meetings'

// Rejoining a call: when the connection drops, or you leave and come back,
// a new start on the same call within ten minutes of the last one ending
// continues that meeting instead of making a second one. The recorder asks
// this at start, against the recent meetings the store has in memory.

/** Settled with a transcript; a summary still being written is kept and written again when the rejoin ends. */
const CONTINUABLE: readonly MeetingStatus[] = ['transcribed', 'summarizing', 'summarized', 'summary-pending']

export interface ContinuationStart {
  kind: MeetingKind
  title: string
  provider: MeetingProvider | null
  url: string | null
  /** When it starts. */
  at: number
  /** Recording audio only: never mixed into a transcribed meeting. */
  audioOnly: AudioOnlyReason | null
  smoke?: boolean
}

function sameTitle(a: string, b: string): boolean {
  const norm = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase()
  return norm(a) !== '' && norm(a) === norm(b)
}

/** The same call: the same address (or the same meeting behind two forms of it), or, with no address, the same app and title. */
function sameCall(previous: ContinuationCandidate, start: ContinuationStart): boolean {
  if (start.url) {
    if (!previous.url) return false
    if (previous.url === start.url) return true
    const a = detectMeeting(previous.url, { smoke: start.smoke })
    const b = detectMeeting(start.url, { smoke: start.smoke })
    return a !== null && a.key === b?.key
  }
  return previous.url === null && start.provider !== null && previous.provider === start.provider && sameTitle(previous.title, start.title)
}

/**
 * The meeting a new start continues, or null for a new meeting. Only
 * meetings (not voice recordings) on the same call, ended at most
 * CONTINUE_WITHIN_MS before, with a transcript to continue; the most recently
 * ended wins. Pure.
 */
export function continuationFor(previous: readonly ContinuationCandidate[], start: ContinuationStart): string | null {
  if (start.kind !== 'meeting' || start.audioOnly) return null
  let best: ContinuationCandidate | null = null
  for (const p of previous) {
    if (p.kind !== 'meeting' || p.audioOnly || !CONTINUABLE.includes(p.status) || p.endedAt === null) continue
    const gap = start.at - p.endedAt
    if (gap < 0 || gap > CONTINUE_WITHIN_MS || !sameCall(p, start)) continue
    if (!best || (best.endedAt ?? 0) < p.endedAt) best = p
  }
  return best?.id ?? null
}
