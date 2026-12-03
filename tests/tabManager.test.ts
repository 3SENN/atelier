/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A page view without Chromium: an address, a back list and the calls TabManager makes.
const fake = vi.hoisted(() => {
  let nextId = 1
  class FakeWebContents {
    readonly id = nextId++
    #entries: { url: string; title: string }[] = []
    #index = -1
    #destroyed = false
    readonly navigationHistory = {
      restore: ({ index, entries }: { index: number; entries: { url: string; title: string }[] }) => {
        this.#entries = entries.slice()
        this.#index = index
      },
      getAllEntries: () => this.#entries.slice(),
      getActiveIndex: () => this.#index,
      canGoBack: () => this.#index > 0,
      canGoForward: () => this.#index < this.#entries.length - 1,
      length: () => this.#entries.length,
    }
    loadURL(url: string): Promise<void> {
      this.#entries = [...this.#entries.slice(0, this.#index + 1), { url, title: url }]
      this.#index = this.#entries.length - 1
      return Promise.resolve()
    }
    getURL(): string {
      return this.#entries[this.#index]?.url ?? ''
    }
    getTitle(): string {
      return this.#entries[this.#index]?.title ?? ''
    }
    isDestroyed(): boolean {
      return this.#destroyed
    }
    close(): void {
      this.#destroyed = true
    }
    isLoading(): boolean {
      return false
    }
    isCrashed(): boolean {
      return false
    }
    isCurrentlyAudible(): boolean {
      return false
    }
    isAudioMuted(): boolean {
      return false
    }
    getZoomFactor(): number {
      return 1
    }
    // The tests drive the manager directly; no page events arrive.
    on(): this {
      return this
    }
    removeListener(): this {
      return this
    }
    setBackgroundThrottling(): void {}
    send(): void {}
    executeJavaScriptInIsolatedWorld(): Promise<unknown> {
      return Promise.resolve(undefined)
    }
  }
  class WebContentsView {
    readonly webContents: FakeWebContents
    constructor(opts?: { webContents?: FakeWebContents }) {
      this.webContents = opts?.webContents ?? new FakeWebContents()
    }
    setBorderRadius(): void {}
    setVisible(): void {}
    setBounds(): void {}
  }
  return { WebContentsView }
})

vi.mock('electron', () => ({
  WebContentsView: fake.WebContentsView,
  Menu: { buildFromTemplate: () => ({ popup: () => undefined }) },
  clipboard: { writeText: () => undefined },
  shell: { openExternal: () => Promise.resolve() },
  app: { isPackaged: false, getPath: () => '' },
  webContents: { getAllWebContents: () => [] },
}))

import type { SavedTab } from '@shared/windows'
import { SETTINGS } from '@shared/settingsRegistry'
import { closeAfterMs } from '@shared/tabs'
import { closesAt, staleTabs, type TidyTab } from '../src/main/tabCleanup'
import { TabManager, type Tab } from '../src/main/tabs'

// TabManager itself, around fake page views: when a tab counts as used
// (SH-70, SH-71), where new tabs go and which group they join (SH-23,
// SH-23a), and an app window handing its Atelier pages on (WA-02).

const HOUR = 3_600_000
const DAY = 24 * HOUR
const T0 = Date.UTC(2026, 10, 2, 9)

function manager(): TabManager {
  const window = {
    on: () => undefined,
    contentView: { addChildView: () => undefined, removeChildView: () => undefined },
    getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
    isFullScreen: () => false,
    setFullScreen: () => undefined,
  }
  return new TabManager({
    window: window as never,
    session: {} as never,
    preloadPath: '',
    history: { record: () => undefined, updateTitle: () => undefined } as never,
    bridge: { rejectAll: () => undefined } as never,
  })
}

const saved = (url: string, lastActiveAt?: number): SavedTab => ({ url, title: url, pinned: false, groupId: null, entries: [{ url, title: url }], index: 0, ...(lastActiveAt === undefined ? {} : { lastActiveAt }) })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(T0)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('when a tab was last used (SH-70, SH-71)', () => {
  it('counts the tab you leave as used until you leave it, and the one you come to as the most recent', () => {
    const tabs = manager()
    const front = tabs.create('https://front.test/')
    const other = tabs.create('https://other.test/', { activate: false })
    // Two days in front, then you switch away.
    vi.setSystemTime(T0 + 2 * DAY)
    tabs.activate(other.id)
    expect(T0 + 2 * DAY - front.lastActiveAt).toBeLessThan(1000)
    expect(other.lastActiveAt).toBeGreaterThan(front.lastActiveAt)
  })

  it('counts both sides of a split as used when you leave them', () => {
    const tabs = manager()
    const left = tabs.create('https://left.test/')
    const right = tabs.create('https://right.test/', { activate: false })
    const away = tabs.create('https://away.test/', { activate: false })
    tabs.openSplitWith(left.id, right.id)
    vi.setSystemTime(T0 + DAY)
    tabs.activate(away.id)
    expect(T0 + DAY - right.lastActiveAt).toBeLessThan(1000)
    expect(T0 + DAY - left.lastActiveAt).toBeLessThan(1000)
  })

  it('saves the tab in view as used now and the others as when you left them', () => {
    const tabs = manager()
    tabs.create('https://kept.test/')
    const left = tabs.create('https://left.test/', { activate: false })
    tabs.activate(left.id)
    vi.setSystemTime(T0 + HOUR)
    tabs.activate(tabs.all()[0]!.id)
    vi.setSystemTime(T0 + 3 * DAY)
    const ages = tabs.serialize().map((t) => t.lastActiveAt)
    expect(ages[0]).toBe(T0 + 3 * DAY)
    expect(T0 + HOUR - (ages[1] ?? 0)).toBeLessThan(1000)
  })

  it('brings saved ages back at startup: a time from the future as now, and the tab in view as used now', () => {
    const tabs = manager()
    tabs.restore([saved('https://a.test/', T0 - 3 * DAY), saved('https://b.test/', T0 - DAY), saved('https://c.test/', T0 + 5 * DAY)], { lazy: true, activeIndex: 1 })
    const [a, b, c] = tabs.all()
    // The first tab was the active one while the window filled; choosing the saved active tab doesn't make it new.
    expect(a?.lastActiveAt).toBe(T0 - 3 * DAY)
    expect(b?.lastActiveAt).toBe(T0)
    expect(c?.lastActiveAt).toBe(T0)
  })

  it('counts tabs saved without an age (a reopened window, files from before) as just used', () => {
    const tabs = manager()
    tabs.restore([saved('https://a.test/'), saved('https://b.test/')], { lazy: true, activeIndex: 1 })
    for (const tab of tabs.all()) expect(T0 - tab.lastActiveAt).toBeLessThan(1000)
  })

  it('counts tabs Undo or ⇧⌘T brings back as just used', () => {
    const tabs = manager()
    tabs.create('https://front.test/')
    const old = tabs.create('https://old.test/', { activate: false })
    const other = tabs.create('https://other.test/', { activate: false })
    old.lastActiveAt = T0 - 9 * DAY
    other.lastActiveAt = T0 - 9 * DAY
    vi.setSystemTime(T0 + DAY)
    const done = tabs.closeWithUndo([old.id])
    expect(done?.closed).toBe(1)
    expect(tabs.undoClear(done?.id ?? '')).toBe(1)
    const back = tabs.all().find((t) => tabs.info(t).url === 'https://old.test/')
    expect(back?.lastActiveAt).toBe(T0 + DAY)
    tabs.close(other.id)
    expect(tabs.reopenClosed()).toBe(true)
    const reopened = tabs.all().find((t) => tabs.info(t).url === 'https://other.test/')
    expect(T0 + DAY - (reopened?.lastActiveAt ?? 0)).toBeLessThan(1000)
  })
})

describe('a tab you keep open (SH-72)', () => {
  const urlOf = (tabs: TabManager, url: string) => tabs.all().find((t) => tabs.info(t).url === url)

  it('stays where it is, shows in its info and changes nothing else', () => {
    const tabs = manager()
    tabs.create('https://front.test/')
    const tab = tabs.create('https://kept.test/', { activate: false })
    const before = tabs.all().map((t) => t.id)
    tabs.setKept(tab.id, true)
    expect(tabs.info(tab).kept).toBe(true)
    expect(tabs.info(tab).pinned).toBe(false)
    expect(tabs.all().map((t) => t.id)).toEqual(before)
    tabs.setKept(tab.id, false)
    expect(tabs.info(tab).kept).toBe(false)
  })

  it('is left by Clear, like a pinned tab, but closes when you close it', () => {
    const tabs = manager()
    tabs.create('https://front.test/')
    const kept = tabs.create('https://kept.test/', { activate: false })
    tabs.create('https://loose.test/', { activate: false })
    tabs.setKept(kept.id, true)
    expect(tabs.clearUnpinned()?.closed).toBe(2)
    expect(tabs.all().map((t) => tabs.info(t).url)).toEqual(['https://kept.test/'])
    tabs.close(kept.id)
    expect(urlOf(tabs, 'https://kept.test/')).toBeUndefined()
  })

  it('is saved in session.json only when kept, and comes back kept', () => {
    const tabs = manager()
    tabs.create('https://front.test/')
    const kept = tabs.create('https://kept.test/', { activate: false })
    tabs.setKept(kept.id, true)
    const saved = tabs.serialize()
    expect(saved.map((t) => t.kept)).toEqual([undefined, true])
    const next = manager()
    next.restore(saved, { lazy: true, activeIndex: 0 })
    expect(next.all().map((t) => t.kept)).toEqual([false, true])
  })

  it('stays kept through Undo, ⇧⌘T and a move to another window', () => {
    const tabs = manager()
    tabs.create('https://front.test/')
    const kept = tabs.create('https://kept.test/', { activate: false })
    tabs.setKept(kept.id, true)
    const done = tabs.closeWithUndo([kept.id])
    expect(done?.closed).toBe(1)
    expect(tabs.undoClear(done?.id ?? '')).toBe(1)
    const back = urlOf(tabs, 'https://kept.test/')
    expect(back?.kept).toBe(true)
    tabs.close(back!.id)
    expect(tabs.reopenClosed()).toBe(true)
    const reopened = urlOf(tabs, 'https://kept.test/')
    expect(reopened?.kept).toBe(true)
    const other = manager()
    other.create('https://other.test/')
    other.adopt(tabs.release(reopened!.id))
    expect(other.info(other.get(reopened!.id)).kept).toBe(true)
  })
})

describe('an update from 1.8.0, with auto-close on by default (SH-70, SH-71)', () => {
  it('closes nothing in the first week: tabs saved without an age start as just used', () => {
    expect(SETTINGS.autoCloseTabs.default).toBe('week')
    const tabs = manager()
    // session.json from 1.8.0: no lastActiveAt on any tab.
    tabs.restore([saved('https://a.test/'), saved('https://b.test/'), saved('https://c.test/')], { lazy: true, activeIndex: 0 })
    const limit = closeAfterMs(SETTINGS.autoCloseTabs.default)
    const tidy = (t: Tab): TidyTab => ({ id: t.id, url: tabs.urlOf(t), pinned: t.pinned, kept: t.kept, groupId: tabs.groupOf(t.id), lastActiveAt: t.lastActiveAt, keep: t.id === tabs.activeId() })
    const all = tabs.all().map(tidy)
    expect(staleTabs(all, T0 + 7 * DAY - 1, limit!)).toEqual([])
    for (const t of all.filter((x) => !x.keep)) expect(closesAt(t, limit)).toBeGreaterThanOrEqual(T0 + 7 * DAY - 1000)
    // A week on, the ones you never went back to may go.
    expect(staleTabs(all, T0 + 7 * DAY + 1000, limit!)).toHaveLength(2)
  })
})

describe('where new tabs go, and which group they join (SH-23, SH-23a)', () => {
  /** a, b, c, d with b and c in a group, b in front. */
  function grouped(): { tabs: TabManager; ids: string[]; group: string } {
    const tabs = manager()
    const ids = ['a', 'b', 'c', 'd'].map((x) => tabs.create(`https://${x}.test/`, { activate: false }).id)
    const group = tabs.createGroup([ids[1]!, ids[2]!], 'Trip').id
    tabs.activate(ids[1]!)
    return { tabs, ids, group }
  }
  const order = (tabs: TabManager, names: Map<string, string>): string[] => tabs.all().map((t) => names.get(t.id) ?? '?')

  it('puts a tab opened next to a grouped tab without joining after the group, not inside it', () => {
    const { tabs, ids, group } = grouped()
    const names = new Map(ids.map((id, i) => [id, 'abcd'[i]!]))
    // Open with, a pack's app or an artifact: placed after the tab in front.
    const own = tabs.create('https://own.test/', { activate: false, afterId: ids[1] })
    names.set(own.id, 'own')
    // An Atelier page that opens in a tab (Settings) goes there too.
    tabs.openInternal('atelier://settings', { background: true })
    const settings = tabs.all().find((t) => t.internalUrl?.startsWith('atelier://settings'))
    names.set(settings?.id ?? '', 'settings')
    expect(order(tabs, names)).toEqual(['a', 'b', 'c', 'settings', 'own', 'd'])
    expect(tabs.groupOf(own.id)).toBeNull()
    expect(tabs.groups().find((g) => g.id === group)).toBeDefined()
  })

  it('lets a link from a grouped tab join its group next to it, but not one from a tab an agent drives', () => {
    const { tabs, ids, group } = grouped()
    const names = new Map(ids.map((id, i) => [id, 'abcd'[i]!]))
    const link = tabs.create('https://link.test/', { activate: false, afterId: ids[1], inheritGroup: true })
    names.set(link.id, 'link')
    expect(tabs.groupOf(link.id)).toBe(group)
    tabs.setAgentControlled(ids[1]!, true, 'chat-1')
    const agents = tabs.create('https://agent.test/', { activate: false, afterId: ids[1], inheritGroup: true })
    names.set(agents.id, 'agent')
    expect(tabs.groupOf(agents.id)).toBeNull()
    expect(order(tabs, names)).toEqual(['a', 'b', 'link', 'c', 'agent', 'd'])
    // A copy you make joins, an agent's tab or not.
    const copy = tabs.duplicate(ids[1]!)
    expect(tabs.groupOf(copy.id)).toBe(group)
  })

  it('keeps a pack’s or artifact’s tab (its own sandbox) out of the group', () => {
    const { tabs, ids } = grouped()
    const boxed = tabs.create('https://pack.test/', { activate: false, afterId: ids[1], inheritGroup: true, sandbox: { session: {} as never } })
    expect(tabs.groupOf(boxed.id)).toBeNull()
    expect(tabs.all().map((t) => t.id).indexOf(boxed.id)).toBe(3)
  })
})

describe('an app window’s Atelier pages (WA-02)', () => {
  it('hands destinations and pages to the browser instead of hiding its page behind them', () => {
    const tabs = manager()
    tabs.create('https://mail.test/')
    const handed: Array<[string, { newTab: boolean; background: boolean }]> = []
    tabs.handOffPages((url, options) => void handed.push([url, options]))
    tabs.openInternal('atelier://routines')
    tabs.openInternal('atelier://settings', { newTab: true })
    // The address as asked: the browser's own openInternal resolves it (⌘, keeps the Settings page in view).
    expect(handed).toEqual([
      ['atelier://routines', { newTab: false, background: false }],
      ['atelier://settings', { newTab: true, background: false }],
    ])
    expect(tabs.rail()).toBeNull()
    expect(tabs.all()).toHaveLength(1)
    // A browser window shows the destination on its own surface.
    tabs.handOffPages(null)
    tabs.openInternal('atelier://routines')
    expect(tabs.rail()).toBe('atelier://routines')
  })
})
