/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest'
import { CLOSE_AFTER, closeAfterMs } from '@shared/tabs'
import { pageKey, samePage } from '@shared/url'
import { duplicateTabs, idleGroups, staleTabs, type TidyTab } from '../src/main/tabCleanup'

// Tidy tabs (SH-69) and tabs that close by themselves (SH-70): which tabs a
// tidy-up closes, which it must never touch, and which groups it folds away.

const HOUR = 3_600_000
const DAY = 24 * HOUR
const now = 100 * DAY

function tab(id: string, url: string, patch: Partial<TidyTab> = {}): TidyTab {
  return { id, url, pinned: false, groupId: null, lastActiveAt: now - HOUR, keep: false, ...patch }
}

describe('a page’s identity (samePage, duplicates)', () => {
  it('ignores the fragment, a trailing slash and the host’s case, but not the query', () => {
    expect(pageKey('https://Example.com/a/#top')).toBe(pageKey('https://example.com/a'))
    expect(pageKey('https://example.com/a?x=1')).not.toBe(pageKey('https://example.com/a?x=2'))
    expect(pageKey('atelier://history')).toBeNull()
    expect(samePage('https://example.com/a#one', 'https://EXAMPLE.com/a/')).toBe(true)
  })
})

describe('duplicate tabs (SH-69)', () => {
  it('keeps the copy you used last and closes the others', () => {
    const tabs = [tab('old', 'https://news.test/a', { lastActiveAt: now - DAY }), tab('new', 'https://news.test/a#comments'), tab('other', 'https://news.test/b')]
    expect(duplicateTabs(tabs)).toEqual(['old'])
  })

  it('never closes the tab in view, a pinned copy or a tab it must keep, and prefers to keep those', () => {
    const tabs = [
      tab('seen', 'https://a.test/', { keep: true, lastActiveAt: now - DAY }),
      tab('recent', 'https://a.test/'),
      tab('pinned', 'https://b.test/', { pinned: true, lastActiveAt: now - DAY }),
      tab('loose', 'https://b.test/'),
    ]
    expect(duplicateTabs(tabs)).toEqual(['recent', 'loose'])
  })

  it('leaves a copy you put in another group, but closes one in the keeper’s own group', () => {
    const tabs = [
      tab('kept', 'https://docs.test/x', { groupId: 'g1' }),
      tab('same-group', 'https://docs.test/x', { groupId: 'g1', lastActiveAt: now - DAY }),
      tab('other-group', 'https://docs.test/x', { groupId: 'g2', lastActiveAt: now - DAY }),
      tab('ungrouped', 'https://docs.test/x', { lastActiveAt: now - 2 * DAY }),
    ]
    expect(duplicateTabs(tabs)).toEqual(['same-group', 'ungrouped'])
  })

  it('only counts web pages', () => {
    expect(duplicateTabs([tab('a', 'atelier://history'), tab('b', 'atelier://history'), tab('c', 'about:blank'), tab('d', 'about:blank')])).toEqual([])
  })
})

describe('tabs that close by themselves (SH-70)', () => {
  it('has never, a day, a week and a month, never by default being null', () => {
    expect(CLOSE_AFTER).toEqual(['never', 'day', 'week', 'month'])
    expect(closeAfterMs('never')).toBeNull()
    expect(closeAfterMs('day')).toBe(DAY)
    expect(closeAfterMs('week')).toBe(7 * DAY)
  })

  it('closes ungrouped, unpinned web tabs past the age, and nothing it must keep', () => {
    const tabs = [
      tab('stale', 'https://a.test/', { lastActiveAt: now - 2 * DAY }),
      tab('fresh', 'https://b.test/', { lastActiveAt: now - HOUR }),
      tab('pinned', 'https://c.test/', { pinned: true, lastActiveAt: now - 9 * DAY }),
      tab('grouped', 'https://d.test/', { groupId: 'g', lastActiveAt: now - 9 * DAY }),
      tab('playing', 'https://e.test/', { keep: true, lastActiveAt: now - 9 * DAY }),
      tab('page', 'atelier://history', { lastActiveAt: now - 9 * DAY }),
    ]
    expect(staleTabs(tabs, now, DAY)).toEqual(['stale'])
    expect(staleTabs(tabs, now, 7 * DAY)).toEqual([])
  })
})

describe('quiet groups (SH-69)', () => {
  it('folds open groups nobody used for an hour, never one holding the tab in view', () => {
    const groups = [
      { id: 'quiet', collapsed: false },
      { id: 'busy', collapsed: false },
      { id: 'in-view', collapsed: false },
      { id: 'folded', collapsed: true },
      { id: 'empty', collapsed: false },
    ]
    const tabs = [
      tab('q1', 'https://q.test/1', { groupId: 'quiet', lastActiveAt: now - 2 * HOUR }),
      tab('q2', 'https://q.test/2', { groupId: 'quiet', lastActiveAt: now - 3 * HOUR }),
      tab('b1', 'https://b.test/1', { groupId: 'busy', lastActiveAt: now - 2 * HOUR }),
      tab('b2', 'https://b.test/2', { groupId: 'busy', lastActiveAt: now - 60_000 }),
      tab('v1', 'https://v.test/1', { groupId: 'in-view', lastActiveAt: now - 5 * HOUR, keep: true }),
      tab('f1', 'https://f.test/1', { groupId: 'folded', lastActiveAt: now - 5 * HOUR }),
    ]
    expect(idleGroups(groups, tabs, now)).toEqual(['quiet'])
  })
})
