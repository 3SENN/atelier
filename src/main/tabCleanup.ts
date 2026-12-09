/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { pageKey } from '@shared/url'
import { TIDY_IDLE_MS, type TabGroup } from '@shared/tabs'

export { CLOSE_AFTER, closeAfterMs, type CloseAfter } from '@shared/tabs'

// Keeping a window tidy (SH-69, SH-70): which tabs a tidy-up closes and which
// groups it folds away. Pure, so the rules are unit-tested without Electron;
// the tabs feature applies a plan and offers one Undo for all of it.
//
// What a tidy-up never touches: pinned tabs, tabs you keep open (SH-72), the
// tab you're looking at (both sides of a split), tabs playing sound, sharing
// the camera, microphone or screen, or driven by a companion. Groups are
// yours, so closing by age leaves grouped tabs alone, and a duplicate in
// another group stays too.

/** A group whose tabs nobody used for this long folds away in a tidy-up. */
export const IDLE_GROUP_MS = TIDY_IDLE_MS

export interface TidyTab {
  id: string
  url: string
  pinned: boolean
  /** SH-72: Keep open. Never closed by a tidy-up or by age; a kept copy is the one a duplicate check keeps. */
  kept: boolean
  groupId: string | null
  lastActiveAt: number
  /** Shown, playing, capturing or driven by a companion: never closed. */
  keep: boolean
}

/**
 * Copies of a page that is open in another tab. Of each page's copies the one
 * you'd miss stays: the one in view, else one you keep open, else a pinned
 * one, else a grouped one (so a group keeps its tab), else the one you used
 * last. A copy goes only when it is ungrouped or sits in the keeper's own
 * group; a copy you put in another group stays, and so does any you keep open.
 */
export function duplicateTabs(tabs: readonly TidyTab[]): string[] {
  const byPage = new Map<string, TidyTab[]>()
  for (const tab of tabs) {
    const key = pageKey(tab.url)
    if (key === null) continue
    byPage.set(key, [...(byPage.get(key) ?? []), tab])
  }
  const close: string[] = []
  for (const copies of byPage.values()) {
    if (copies.length < 2) continue
    const keeper = [...copies].sort((a, b) => rank(b) - rank(a) || b.lastActiveAt - a.lastActiveAt)[0]
    if (!keeper) continue
    for (const tab of copies) {
      if (tab === keeper || tab.pinned || tab.kept || tab.keep) continue
      if (tab.groupId === null || tab.groupId === keeper.groupId) close.push(tab.id)
    }
  }
  return inOrder(tabs, close)
}

function rank(tab: TidyTab): number {
  return (tab.keep ? 8 : 0) + (tab.kept ? 4 : 0) + (tab.pinned ? 2 : 0) + (tab.groupId !== null ? 1 : 0)
}

/**
 * SH-70, SH-73: when closing by age takes this tab, or null when it never
 * will: pinned, kept open, grouped, not a web page, in view or busy, or no
 * age limit. The tabs feature adds its own rules (normal windows only, never
 * a site you keep active) before asking.
 */
export function closesAt(tab: TidyTab, maxAgeMs: number | null): number | null {
  if (maxAgeMs === null || tab.pinned || tab.kept || tab.keep || tab.groupId !== null || pageKey(tab.url) === null) return null
  return tab.lastActiveAt + maxAgeMs
}

/** Ungrouped, unpinned web pages you don't keep open that nobody used for `maxAgeMs` (SH-70). */
export function staleTabs(tabs: readonly TidyTab[], now: number, maxAgeMs: number): string[] {
  return tabs
    .filter((t) => {
      const at = closesAt(t, maxAgeMs)
      return at !== null && now >= at
    })
    .map((t) => t.id)
}

/** Open groups without the tab in view whose tabs nobody used for `idleMs`: a tidy-up folds them away. */
export function idleGroups(groups: readonly Pick<TabGroup, 'id' | 'collapsed'>[], tabs: readonly TidyTab[], now: number, idleMs = IDLE_GROUP_MS): string[] {
  return groups
    .filter((g) => {
      if (g.collapsed) return false
      const members = tabs.filter((t) => t.groupId === g.id)
      return members.length > 0 && !members.some((t) => t.keep) && members.every((t) => now - t.lastActiveAt >= idleMs)
    })
    .map((g) => g.id)
}

function inOrder(tabs: readonly TidyTab[], ids: readonly string[]): string[] {
  const pick = new Set(ids)
  return tabs.filter((t) => pick.has(t.id)).map((t) => t.id)
}

/**
 * One run per key at a time (Tidy tabs, one per window): a second call while
 * one runs joins it, and gets its result through `joined`, so only the first
 * caller reports it (one toast, one Undo).
 */
export function oneRunAtATime<K, T>(runs: Map<K, Promise<T>>, key: K, start: () => Promise<T>, joined: (result: T) => T): Promise<T> {
  const running = runs.get(key)
  if (running) return running.then(joined)
  const run = start().finally(() => runs.delete(key))
  runs.set(key, run)
  return run
}
