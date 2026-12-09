/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest'
import { setLanguage } from '@shared/i18n/core'
import { CLOSE_AFTER, CLOSING_SOON_SHARE, closeAfterMs, closesInWords, closingSoonIn, closingSoonMs } from '@shared/tabs'
import { pageKey, samePage } from '@shared/url'
import { closesAt, duplicateTabs, idleGroups, oneRunAtATime, staleTabs, type TidyTab } from '../src/main/tabCleanup'

// Tidy tabs (SH-69) and tabs that close by themselves (SH-70): which tabs a
// tidy-up closes, which it must never touch, and which groups it folds away;
// tabs you keep open (SH-72), and when a tab closes and starts saying so (SH-73).

const HOUR = 3_600_000
const DAY = 24 * HOUR
const now = 100 * DAY

function tab(id: string, url: string, patch: Partial<TidyTab> = {}): TidyTab {
  return { id, url, pinned: false, kept: false, groupId: null, lastActiveAt: now - HOUR, keep: false, ...patch }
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

describe('tabs you keep open (SH-72)', () => {
  it('are never stale, however old', () => {
    const tabs = [tab('kept', 'https://a.test/', { kept: true, lastActiveAt: now - 90 * DAY }), tab('loose', 'https://b.test/', { lastActiveAt: now - 90 * DAY })]
    expect(staleTabs(tabs, now, DAY)).toEqual(['loose'])
  })

  it('are never closed as a duplicate, and a kept copy is the one that stays', () => {
    const tabs = [tab('recent', 'https://a.test/x'), tab('kept', 'https://a.test/x#top', { kept: true, lastActiveAt: now - 9 * DAY })]
    expect(duplicateTabs(tabs)).toEqual(['recent'])
    // Two kept copies both stay; a loose third goes.
    const both = [tab('k1', 'https://b.test/', { kept: true }), tab('k2', 'https://b.test/', { kept: true, lastActiveAt: now - DAY }), tab('loose', 'https://b.test/', { lastActiveAt: now - 2 * DAY })]
    expect(duplicateTabs(both)).toEqual(['loose'])
    // The copy in view still wins over a kept one, which stays anyway.
    const seen = [tab('kept', 'https://c.test/', { kept: true }), tab('seen', 'https://c.test/', { keep: true, lastActiveAt: now - DAY })]
    expect(duplicateTabs(seen)).toEqual([])
  })

  it('keep a kept copy in its group as the keeper, so a loose copy elsewhere goes', () => {
    const tabs = [tab('grouped-kept', 'https://d.test/', { kept: true, groupId: 'g', lastActiveAt: now - DAY }), tab('grouped', 'https://d.test/', { groupId: 'g' }), tab('loose', 'https://d.test/')]
    expect(duplicateTabs(tabs)).toEqual(['grouped', 'loose'])
  })
})

describe('when a tab closes by itself (SH-73)', () => {
  it('is its last use plus the age limit for a tab that can close', () => {
    expect(closesAt(tab('a', 'https://a.test/', { lastActiveAt: now - 2 * DAY }), 7 * DAY)).toBe(now + 5 * DAY)
    expect(closesAt(tab('a', 'http://a.test/'), DAY)).toBe(now - HOUR + DAY)
  })

  it('is null for every tab the rules never close, and with the setting at never', () => {
    const limit = 7 * DAY
    expect(closesAt(tab('pinned', 'https://a.test/', { pinned: true }), limit)).toBeNull()
    expect(closesAt(tab('kept', 'https://a.test/', { kept: true }), limit)).toBeNull()
    expect(closesAt(tab('grouped', 'https://a.test/', { groupId: 'g' }), limit)).toBeNull()
    expect(closesAt(tab('in-view', 'https://a.test/', { keep: true }), limit)).toBeNull()
    expect(closesAt(tab('page', 'atelier://history'), limit)).toBeNull()
    expect(closesAt(tab('blank', 'about:blank'), limit)).toBeNull()
    expect(closesAt(tab('file', 'file:///tmp/a.html'), limit)).toBeNull()
    expect(closesAt(tab('loose', 'https://a.test/'), closeAfterMs('never'))).toBeNull()
  })

  it('agrees with staleTabs: a tab is stale exactly when its time has come', () => {
    const tabs = [tab('due', 'https://a.test/', { lastActiveAt: now - DAY }), tab('soon', 'https://b.test/', { lastActiveAt: now - DAY + 1 })]
    expect(staleTabs(tabs, now, DAY)).toEqual(['due'])
    expect(tabs.map((t) => closesAt(t, DAY))).toEqual([now, now + 1])
  })

  it('follows each setting value', () => {
    const t = tab('a', 'https://a.test/', { lastActiveAt: now })
    expect(CLOSE_AFTER.map((c) => closesAt(t, closeAfterMs(c)))).toEqual([null, now + DAY, now + 7 * DAY, now + 30 * DAY])
  })
})

describe('the closing-soon cue (SH-73)', () => {
  it('shows in the last quarter of the period: 6 hours of a day, 42 hours of a week, 7.5 days of a month', () => {
    expect(CLOSING_SOON_SHARE).toBe(0.25)
    expect(closingSoonMs('never')).toBeNull()
    expect(closingSoonMs('day')).toBe(6 * HOUR)
    expect(closingSoonMs('week')).toBe(42 * HOUR)
    expect(closingSoonMs('month')).toBe(7.5 * DAY)
  })

  it('gives the time left only inside that stretch, and never with the setting at never', () => {
    expect(closingSoonIn(now + 42 * HOUR, now, 'week')).toBe(42 * HOUR)
    expect(closingSoonIn(now + 42 * HOUR + 1, now, 'week')).toBeNull()
    expect(closingSoonIn(now + 5 * HOUR, now, 'day')).toBe(5 * HOUR)
    expect(closingSoonIn(now + 7 * HOUR, now, 'day')).toBeNull()
    expect(closingSoonIn(now - HOUR, now, 'week')).toBe(0)
    expect(closingSoonIn(now + HOUR, now, 'never')).toBeNull()
    expect(closingSoonIn(null, now, 'week')).toBeNull()
    expect(closingSoonIn(undefined, now, 'week')).toBeNull()
  })

  it('says when in words: a few minutes, minutes, hours, then days', () => {
    const MINUTE = 60_000
    expect(closesInWords(0)).toBe('in a few minutes')
    expect(closesInWords(14 * MINUTE)).toBe('in a few minutes')
    expect(closesInWords(26 * MINUTE)).toBe('in 25 minutes')
    expect(closesInWords(55 * MINUTE)).toBe('in 1 hour')
    expect(closesInWords(3 * HOUR + 10 * MINUTE)).toBe('in 3 hours')
    expect(closesInWords(23 * HOUR + 40 * MINUTE)).toBe('in 1 day')
    expect(closesInWords(42 * HOUR)).toBe('in 2 days')
    expect(closesInWords(7.5 * DAY)).toBe('in 8 days')
    expect(closesInWords(Number.NaN)).toBe('in a few minutes')
  })

  it('says it in Dutch too', () => {
    setLanguage('nl')
    try {
      expect(closesInWords(5 * 60_000)).toBe('over een paar minuten')
      expect(closesInWords(3 * HOUR)).toBe('over 3 uur')
      expect(closesInWords(DAY)).toBe('over 1 dag')
      expect(closesInWords(2 * DAY)).toBe('over 2 dagen')
    } finally {
      setLanguage('en')
    }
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

describe('one Tidy tabs run per window', () => {
  it('lets a second caller join the run in progress, marked as joined, and starts afresh after it', async () => {
    const runs = new Map<number, Promise<{ undo: string | null; joined?: boolean }>>()
    const finish: Array<() => void> = []
    const start = (): Promise<{ undo: string | null }> => {
      const n = finish.length + 1
      return new Promise((resolve) => finish.push(() => resolve({ undo: `u${n}` })))
    }
    const joined = (r: { undo: string | null }) => ({ ...r, undo: null, joined: true })
    const first = oneRunAtATime(runs, 1, start, joined)
    const second = oneRunAtATime(runs, 1, start, joined)
    // Another window runs on its own.
    const other = oneRunAtATime(runs, 2, start, joined)
    expect(finish).toHaveLength(2)
    for (const f of finish) f()
    // The first caller reports the run and has its Undo; the one that joined gets no Undo of its own.
    expect(await first).toEqual({ undo: 'u1' })
    expect(await second).toEqual({ undo: null, joined: true })
    expect(await other).toEqual({ undo: 'u2' })
    expect(runs.size).toBe(0)
    const third = oneRunAtATime(runs, 1, start, joined)
    expect(finish).toHaveLength(3)
    finish[2]!()
    expect(await third).toEqual({ undo: 'u3' })
  })
})
