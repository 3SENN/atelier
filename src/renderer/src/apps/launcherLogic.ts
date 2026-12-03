/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Workspace › Apps as a launcher (AP-03): every app as an icon and a name,
// A to Z, in one grid. Search and the filter by where an app comes from only
// show once there are enough apps to need them. Pure, so tests run it in node.
import type { AppItem } from '@shared/sidebarApps'

/** Where an app comes from, as the filter groups them. */
export type LauncherKind = 'web' | 'pack' | 'built'
export type LauncherFilter = LauncherKind | 'all'

/** The filter's order: the sites you saved, then what packs bring, then what your companions made. */
export const LAUNCHER_KINDS: readonly LauncherKind[] = ['web', 'pack', 'built']

/** Up to this many apps, the grid shows them all with no search or filter. */
export const LAUNCHER_TOOLS_FROM = 9

export function launcherKind(item: Pick<AppItem, 'kind'>): LauncherKind {
  return item.kind === 'web' ? 'web' : item.kind === 'built' ? 'built' : 'pack'
}

/** A to Z by name, whatever the case or accents; the same name keeps its source order. */
export function sortLauncher<T extends Pick<AppItem, 'name'>>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }))
}

/** How many apps of each kind there are, in the filter's order, leaving out kinds with none. */
export function launcherCounts(items: readonly Pick<AppItem, 'kind'>[]): Array<{ kind: LauncherKind; count: number }> {
  return LAUNCHER_KINDS.map((kind) => ({ kind, count: items.filter((i) => launcherKind(i) === kind).length })).filter((k) => k.count > 0)
}

/** Whether the grid needs its search and filter. */
export function showLauncherTools(total: number): boolean {
  return total >= LAUNCHER_TOOLS_FROM
}

/** The apps of one kind (or all) with every word of the search in their name or where they come from. */
export function filterLauncher<T extends Pick<AppItem, 'kind' | 'name' | 'source'>>(items: readonly T[], filter: LauncherFilter, query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return items.filter((i) => (filter === 'all' || launcherKind(i) === filter) && words.every((w) => `${i.name} ${i.source}`.toLowerCase().includes(w)))
}
