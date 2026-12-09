/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { DESKTOP_CALL_APPS } from '@shared/desktopCalls'
import { detectMeeting, type CaptureStartOptions, type CardPayload, type MeetingProvider } from '@shared/meetingCapture'
import { CONTINUE_WITHIN_MS, type AudioOnlyReason, type ContinuationCandidate, type MeetingKind, type MeetingStatus } from '@shared/meetings'
import { appCardFor, siteCardFor, type AppCardInput, type SiteCardInput } from './cards'

// Rejoining a call: when the connection drops, or you leave and come back,
// a new start on the same call within ten minutes of the last one ending
// continues that meeting instead of making a second one. The recorder asks
// this at start, against the recent meetings the store has in memory.
// Rejoins (below) brings the call there from the app's own starts: the
// meeting card on the call's page or desktop app, which offers to carry on
// even on a call that already had its card, and Start in Meetings, which
// picks up the call open in a tab.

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
  return continuationOf(previous, start)?.id ?? null
}

/** The meeting a new start continues (continuationFor), with what it is called. Pure. */
export function continuationOf(previous: readonly ContinuationCandidate[], start: ContinuationStart): ContinuationCandidate | null {
  if (start.kind !== 'meeting' || start.audioOnly) return null
  let best: ContinuationCandidate | null = null
  for (const p of previous) {
    if (p.kind !== 'meeting' || p.audioOnly || !CONTINUABLE.includes(p.status) || p.endedAt === null) continue
    const gap = start.at - p.endedAt
    if (gap < 0 || gap > CONTINUE_WITHIN_MS || !sameCall(p, start)) continue
    if (!best || (best.endedAt ?? 0) < p.endedAt) best = p
  }
  return best
}

/** The call a card or a start is on: its address, or for a desktop app its provider and title. */
export interface RejoinCall {
  url: string | null
  provider?: MeetingProvider | null
  title?: string
}

export interface RejoinsDeps {
  /** MeetingStore.recent: meetings that ended within CONTINUE_WITHIN_MS. */
  recent(now: number): readonly ContinuationCandidate[]
  now(): number
  smoke?: boolean
}

/**
 * Rejoining from the app's own starts (MV-23). A meeting card offers to carry
 * on with the meeting its call had moments ago, once each time that meeting
 * ends (so moving around the call doesn't ask again); Start in Meetings with a
 * call open in a tab records that call, so it carries on too.
 */
export class Rejoins {
  readonly #deps: RejoinsDeps
  readonly #offered = new Set<string>()

  constructor(deps: RejoinsDeps) {
    this.#deps = deps
  }

  /** The meeting a card on `call` would carry on, unless a card already offered it since it ended. */
  find(call: RejoinCall): ContinuationCandidate | null {
    const at = this.#deps.now()
    const found = continuationOf(this.#deps.recent(at), { kind: 'meeting', title: call.title ?? '', provider: call.provider ?? null, url: call.url, at, audioOnly: null, smoke: this.#deps.smoke })
    return found && !this.#offered.has(offerKey(found)) ? found : null
  }

  /** A card offered to carry on with `meeting`: no other card offers it again until it ends again. */
  offered(meeting: ContinuationCandidate): void {
    this.#offered.add(offerKey(meeting))
  }

  /** siteCardFor, offering to carry on with the meeting the call had moments ago (even on a call that had its card). */
  siteCard(input: Omit<SiteCardInput, 'continues'>): { key: string; payload: CardPayload } | null {
    const carryOn = this.find({ url: input.url })
    return this.#mark(siteCardFor({ ...input, continues: carryOn ? (carryOn.name ?? carryOn.title) : null }), carryOn)
  }

  /** appCardFor, offering to carry on when the same app's call with the same title ended moments ago. */
  appCard(input: Omit<AppCardInput, 'continues'>): { key: string; payload: CardPayload } | null {
    const carryOn = this.find({ url: null, provider: DESKTOP_CALL_APPS[input.app].provider, title: input.title })
    return this.#mark(appCardFor({ ...input, continues: carryOn ? (carryOn.name ?? carryOn.title) : null }), carryOn)
  }

  #mark<T extends { payload: CardPayload } | null>(card: T, carryOn: ContinuationCandidate | null): T {
    // Whatever card it got (one asking for permissions too), this end of that meeting has been offered.
    if (carryOn && card) this.offered(carryOn)
    return card
  }

  /**
   * Start in Meetings names no call: when a tab is on a call whose meeting ended moments ago, the
   * start is on that call (its address and tab) and so carries on with it. Any other start is left as it is.
   */
  startFor(o: CaptureStartOptions, tabs: ReadonlyArray<{ id: string; url: string }>): CaptureStartOptions {
    if (o.kind !== 'meeting' || o.url || o.call || o.audioOnly) return o
    const at = this.#deps.now()
    const recent = this.#deps.recent(at)
    let best: { tab: { id: string; url: string }; endedAt: number } | null = null
    for (const tab of tabs) {
      const found = continuationOf(recent, { kind: 'meeting', title: '', provider: null, url: tab.url, at, audioOnly: null, smoke: this.#deps.smoke })
      if (found?.endedAt != null && (!best || best.endedAt < found.endedAt)) best = { tab, endedAt: found.endedAt }
    }
    return best ? { ...o, url: best.tab.url, tabId: best.tab.id } : o
  }
}

const offerKey = (m: ContinuationCandidate): string => `${m.id}:${m.endedAt ?? ''}`
