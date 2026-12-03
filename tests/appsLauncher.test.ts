/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest'
import type { AppItem } from '@shared/sidebarApps'
import { LAUNCHER_TOOLS_FROM, filterLauncher, launcherCounts, launcherKind, showLauncherTools, sortLauncher } from '../src/renderer/src/apps/launcherLogic'

// AP-03: Workspace › Apps as one launcher: A to Z, a kind filter and a search only once they help.

const item = (kind: AppItem['kind'], name: string, source = ''): AppItem => ({ ref: `${kind}:${name}`, kind, name, icon: null, source, defaultShow: 'hidden', status: null })

describe('the apps launcher', () => {
  const apps = [item('web', 'figma', 'figma.com'), item('built', 'Habit tracker', 'Made by Pip'), item('pack-app', 'Éclair', 'Bakery pack'), item('pack-panel', 'Notes', 'Notes pack'), item('web', 'App 10'), item('web', 'App 9')]

  it('puts every kind in one list, A to Z whatever the case, accents or numbers', () => {
    expect(sortLauncher(apps).map((a) => a.name)).toEqual(['App 9', 'App 10', 'Éclair', 'figma', 'Habit tracker', 'Notes'])
  })

  it('groups a pack’s apps and panels as one kind, and counts only the kinds there are', () => {
    expect(launcherKind({ kind: 'pack-panel' })).toBe('pack')
    expect(launcherCounts(apps)).toEqual([
      { kind: 'web', count: 3 },
      { kind: 'pack', count: 2 },
      { kind: 'built', count: 1 },
    ])
    expect(launcherCounts([item('web', 'a')])).toEqual([{ kind: 'web', count: 1 }])
  })

  it('finds apps by every word, in their name or where they come from', () => {
    expect(filterLauncher(apps, 'all', 'pack').map((a) => a.name)).toEqual(['Éclair', 'Notes'])
    expect(filterLauncher(apps, 'pack', 'notes').map((a) => a.name)).toEqual(['Notes'])
    expect(filterLauncher(apps, 'web', 'FIG').map((a) => a.name)).toEqual(['figma'])
    expect(filterLauncher(apps, 'built', 'made pip').map((a) => a.name)).toEqual(['Habit tracker'])
    expect(filterLauncher(apps, 'built', 'figma')).toEqual([])
  })

  it('shows its search and filter only once there are enough apps to need them', () => {
    expect(showLauncherTools(LAUNCHER_TOOLS_FROM - 1)).toBe(false)
    expect(showLauncherTools(LAUNCHER_TOOLS_FROM)).toBe(true)
  })
})
