/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Settings › Features (ST-70 to ST-77): what Atelier runs at all. Hiding a
// sidebar row only moves it to More. A feature that is off runs nothing, and
// its data stays for when it's back on. Off is never hidden (ST-77): an off
// feature stays findable in More and the command bar, and its page offers to
// turn it on. AI is the exception: with AI off its rows are gone altogether,
// as the person chose just the browser.
import type { CommandId } from './shortcuts'
import { destinationOf, destinationOrder, parseInternalUrl, type Destination } from './url'

/** The destinations that belong to the companion: gone while AI is off (ST-71). */
export const AI_DESTINATIONS: readonly Destination[] = ['chats', 'routines', 'connectors', 'skills', 'files']

/** The commands that open or talk to the companion: unavailable while AI is off (ST-71). */
export const AI_COMMANDS: ReadonlySet<CommandId> = new Set<CommandId>(['toggle-panel', 'new-chat', 'voice-hold-to-talk'])

/**
 * ST-71: the Settings pages that only set up the companion. The nav and the
 * command bar leave them out while AI is off (their addresses still open, and
 * Settings › Features turns AI back on).
 */
export const AI_SETTINGS_PAGES: ReadonlySet<string> = new Set(['companions', 'model', 'decisions', 'permissions', 'connectors', 'memory', 'activity'])

/** Settings › Features' rows that belong to AI: with AI off its section shows one line instead (ST-72). */
export const AI_FEATURE_ROWS: ReadonlySet<string> = new Set(['features-memory', 'features-chat-tips', 'features-model', 'features-voice'])

/** The feature switches, as Settings has them. */
export interface FeatureSwitches {
  aiEnabled: boolean
  meetings: boolean
}

/** Every destination whose feature is off. */
export function destinationsOff(s: FeatureSwitches): ReadonlySet<Destination> {
  return new Set([...destinationsGone(s), ...destinationsOffered(s)])
}

/** The destinations that are gone while their feature is off: AI's, with AI off. No row, not in More, not in the command bar. */
export function destinationsGone(s: FeatureSwitches): ReadonlySet<Destination> {
  return new Set(s.aiEnabled ? [] : AI_DESTINATIONS)
}

/**
 * ST-77: the destinations of a feature that is off but stays findable
 * (Meetings): in More, marked off, and in the command bar; opening one shows
 * the page that turns it on.
 */
export function destinationsOffered(s: FeatureSwitches): ReadonlySet<Destination> {
  return new Set<Destination>(s.meetings ? [] : ['meetings'])
}

/**
 * SH-09, SH-07b: the destinations sidebar options list, in your order: the
 * ones whose feature is gone (AI's, with AI off) aren't there to show or hide.
 * An off Meetings stays listed, as it stays in More (ST-77).
 */
export function optionDestinations(order: readonly string[] | null | undefined, s: FeatureSwitches): Destination[] {
  const gone = destinationsGone(s)
  return destinationOrder(order).filter((slot): slot is Destination => slot !== 'more' && !gone.has(slot))
}

/** Whether an atelier:// page is gone with its feature (an AI destination, or a chat, while AI is off). */
export function pageGone(page: string, s: FeatureSwitches): boolean {
  if (!s.aiEnabled && page === 'chat') return true
  return (destinationsGone(s) as ReadonlySet<string>).has(page)
}

/** A feature the switches turn off. */
export type SwitchedFeature = 'ai' | 'meetings'

/**
 * The feature an atelier:// address belongs to when that feature is off, so
 * the page says so instead of drawing a destination that has nothing behind it
 * (an old tab, a bookmark, a link from a chat). Null when the page is fine.
 */
export function featureOffAt(url: string, s: FeatureSwitches): SwitchedFeature | null {
  const route = parseInternalUrl(url)
  if (!route) return null
  const destination = destinationOf(url)
  if (!s.aiEnabled && (route.page === 'chat' || (destination !== null && AI_DESTINATIONS.includes(destination)))) return 'ai'
  if (!s.meetings && destination === 'meetings') return 'meetings'
  return null
}

/**
 * ON-19: what setup's last step offers. With AI on: the first chat, and "Just
 * the browser" unless the organisation sets AI (ST-76). With AI off, by your
 * choice or the organisation's, there is no chat to start (ST-71): the step
 * says why and opens the browser.
 */
export function launchChoices(s: { aiEnabled: boolean; managed?: { aiEnabled?: boolean } }): { firstChat: boolean; justBrowser: boolean; aiOff: 'yours' | 'managed' | null } {
  const managed = s.managed?.aiEnabled !== undefined
  if (!s.aiEnabled) return { firstChat: false, justBrowser: false, aiOff: managed ? 'managed' : 'yours' }
  return { firstChat: true, justBrowser: !managed, aiOff: null }
}
