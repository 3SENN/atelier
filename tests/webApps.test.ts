/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { WEB_APP_LIMITS, hostOutsideApp, nameFromTitle, pageOfApp, suggestWebApps, webAppKey, webAppLaunchArg, webAppOfLaunchArg, type WebApp, type WebAppsServices } from '@shared/webApps'
import type { AppContext, WindowContext } from '../src/main/features/types'
import { createWebAppsFeature } from '../src/main/features/webApps'
import { WEB_APPS_FILE, WebAppStore, browserWindowFor, findAppTab, pngToIco } from '../src/main/webApps'

vi.mock('electron', () => ({ nativeImage: {}, app: { isPackaged: false }, session: { defaultSession: {} }, BrowserWindow: class {} }))

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 10, 5)

const app = (url: string, patch: Partial<WebApp> = {}): WebApp => ({ id: url, name: 'App', url, icon: null, addedAt: 0, lastOpenedAt: null, opens: 'window', bounds: null, ...patch })

describe('web app addresses (WA-01)', () => {
  it('keys websites without their fragment and refuses anything else', () => {
    expect(webAppKey('https://mail.google.com/mail/u/0/#inbox')).toBe('https://mail.google.com/mail/u/0/')
    expect(webAppKey('atelier://workspace')).toBeNull()
    expect(webAppKey('file:///tmp/a.html')).toBeNull()
    expect(webAppKey('not a url')).toBeNull()
  })

  it('tells which pages belong to an app', () => {
    expect(pageOfApp('https://mail.google.com/mail/u/0/#inbox', 'https://mail.google.com/mail/u/0/', false)).toBe(true)
    expect(pageOfApp('https://mail.google.com/mail/u/1/', 'https://mail.google.com/mail/u/0/', false)).toBe(false)
    expect(pageOfApp('https://www.figma.com/files/recent', 'https://www.figma.com/', true)).toBe(true)
    expect(pageOfApp('https://figma.com/files', 'https://www.figma.com/', true)).toBe(false)
    expect(pageOfApp('https://linear.app/team/issue-1', 'https://linear.app/team', false)).toBe(true)
    expect(pageOfApp('https://linear.app/teams', 'https://linear.app/team', false)).toBe(false)
  })

  it('names an app from its page title', () => {
    expect(nameFromTitle('Inbox (3) - Gmail', 'mail.google.com')).toBe('Gmail')
    expect(nameFromTitle('(2) Feed | LinkedIn', 'www.linkedin.com')).toBe('LinkedIn')
    expect(nameFromTitle('Figma', 'www.figma.com')).toBe('Figma')
    expect(nameFromTitle('', 'www.notion.so')).toBe('Notion')
    expect(nameFromTitle('x'.repeat(200), 'app.example.com')).toBe('App')
  })
})

describe('suggesting sites to save', () => {
  const recent = (n: number): number[] => Array.from({ length: n }, (_, i) => NOW - i * DAY)

  it('suggests the sites visited most in 30 days, not saved yet and not search engines', () => {
    const history = [
      { url: 'https://linear.app/team/a', title: 'Issue A · Linear', visits: 3, visitTimes: recent(3) },
      { url: 'https://linear.app/team/b', title: 'Issue B · Linear', visits: 4, visitTimes: recent(4) },
      { url: 'https://www.figma.com/files', title: 'Recent - Figma', visits: 9, visitTimes: recent(9) },
      { url: 'https://www.google.com/search?q=a', title: 'a - Google Search', visits: 40, visitTimes: recent(30) },
      { url: 'https://mail.google.com/mail/u/0/', title: 'Inbox - Gmail', visits: 20, visitTimes: recent(20) },
      { url: 'https://old.example.com/', title: 'Old', visits: 50, visitTimes: [NOW - 60 * DAY] },
      { url: 'https://rare.example.com/', title: 'Rare', visits: 2, visitTimes: recent(2) },
      { url: 'atelier://workspace', title: 'Workspace', visits: 90 },
    ]
    const saved = [app('https://mail.google.com/mail/u/0/')]
    const out = suggestWebApps(history, saved, NOW, ['www.google.com'])
    expect(out.map((s) => s.host)).toEqual(['www.figma.com', 'linear.app'])
    expect(out[0]).toEqual({ url: 'https://www.figma.com/', host: 'www.figma.com', title: 'Figma', visits: 9 })
    expect(out[1]).toMatchObject({ url: 'https://linear.app/', title: 'Linear', visits: 7 })
  })

  it('caps the list', () => {
    const history = Array.from({ length: 10 }, (_, i) => ({ url: `https://site${i}.com/`, title: `Site ${i}`, visits: 10 + i }))
    expect(suggestWebApps(history, [], NOW, [], 3).map((s) => s.host)).toEqual(['site9.com', 'site8.com', 'site7.com'])
  })
})

describe('which tab is an app’s tab', () => {
  const windows = [
    { id: 'front', tabs: [{ id: 't1', url: 'https://news.example.com/' }, { id: 't2', url: 'https://www.figma.com/files/recent' }] },
    { id: 'back', tabs: [{ id: 't3', url: 'https://www.figma.com/design/abc' }, { id: 't4', url: 'https://mail.google.com/mail/u/1/' }] },
  ]
  const where = { windows: () => windows, tabs: (w: (typeof windows)[number]) => w.tabs }
  const figma = app('https://www.figma.com/')

  it('goes back to the tab it last opened while that tab is still on the app', () => {
    expect(findAppTab(figma, [figma], 't3', where)).toEqual({ win: windows[1], tabId: 't3' })
  })

  it('else takes the asking window’s tab on the app first', () => {
    expect(findAppTab(figma, [figma], 't1', where)).toEqual({ win: windows[0], tabId: 't2' })
    expect(findAppTab(figma, [figma], null, where)).toEqual({ win: windows[0], tabId: 't2' })
  })

  it('keeps to its own address when another app shares the site', () => {
    const inbox0 = app('https://mail.google.com/mail/u/0/')
    const inbox1 = app('https://mail.google.com/mail/u/1/')
    expect(findAppTab(inbox0, [inbox0, inbox1], null, where)).toBeNull()
    expect(findAppTab(inbox1, [inbox0, inbox1], null, where)).toEqual({ win: windows[1], tabId: 't4' })
  })
})

describe('WebAppStore', () => {
  const dir = (): string => mkdtempSync(join(tmpdir(), 'atelier-web-apps-'))

  it('saves, renames, opens and removes apps, and keeps them across launches', () => {
    const d = dir()
    const changes = vi.fn()
    const store = new WebAppStore(d, changes, () => NOW)
    const added = store.add({ name: ' Linear ', url: 'https://linear.app/team#top', icon: 'data:image/png;base64,AA==' })
    expect(added).toMatchObject({ name: 'Linear', url: 'https://linear.app/team', icon: 'data:image/png;base64,AA==', addedAt: NOW, lastOpenedAt: null })
    expect(store.add({ name: 'Again', url: 'https://linear.app/team', icon: null })).toBe(added)
    expect(store.byUrl('https://linear.app/team#other')?.id).toBe(added.id)
    expect(store.rename(added.id, '  ').name).toBe('Linear')
    expect(store.rename(added.id, 'Issues').name).toBe('Issues')
    store.touch(added.id)
    expect(new WebAppStore(d).list()).toEqual([{ ...added, name: 'Issues', lastOpenedAt: NOW }])
    store.remove(added.id)
    expect(store.list()).toEqual([])
    expect(changes).toHaveBeenCalledTimes(4)
  })

  it('opens apps in their own window, also those saved before app windows (WA-02), and remembers where that window was', () => {
    const d = dir()
    writeFileSync(join(d, WEB_APPS_FILE), JSON.stringify({ version: 1, apps: [{ id: 'old', name: 'Old', url: 'https://old.example.com/', icon: null, addedAt: 1, lastOpenedAt: null }] }))
    const changes = vi.fn()
    const store = new WebAppStore(d, changes)
    expect(store.get('old')).toMatchObject({ opens: 'window', bounds: null })
    expect(store.add({ name: 'New', url: 'https://new.example.com/', icon: null }).opens).toBe('window')
    expect(store.setOpens('old', 'tab').opens).toBe('tab')
    store.setBounds('old', { x: 10, y: 20, width: 900, height: 700 })
    // Where a window was is saved quietly: nothing the windows show changed.
    expect(changes).toHaveBeenCalledTimes(2)
    expect(new WebAppStore(d).get('old')).toMatchObject({ opens: 'tab', bounds: { x: 10, y: 20, width: 900, height: 700 } })
    expect(() => store.setOpens('gone', 'tab')).toThrow()
  })

  it('refuses addresses that aren’t websites and drops oversized icons', () => {
    const store = new WebAppStore(dir())
    expect(() => store.add({ name: 'Workspace', url: 'atelier://workspace', icon: null })).toThrow()
    expect(store.add({ name: 'Big', url: 'https://big.example.com/', icon: 'x'.repeat(WEB_APP_LIMITS.icon * 2 + 1) }).icon).toBeNull()
  })

  it('starts empty from an unreadable file and leaves it until the next save', () => {
    const d = dir()
    writeFileSync(join(d, WEB_APPS_FILE), '{"version":1,"apps":[{"id":1}]}')
    const store = new WebAppStore(d)
    expect(store.list()).toEqual([])
    expect(readFileSync(join(d, WEB_APPS_FILE), 'utf8')).toContain('"id":1')
  })
})

describe('an app’s own window (WA-02)', () => {
  it('relaunches as its app from a pinned taskbar button, and takes only app ids from the command line', () => {
    expect(webAppOfLaunchArg(webAppLaunchArg('3f2a9c1e-77b0-4c55-9d1a-0c6f1b2e4d10'))).toBe('3f2a9c1e-77b0-4c55-9d1a-0c6f1b2e4d10')
    expect(webAppOfLaunchArg('--atelier-web-app=a/b')).toBeNull()
    expect(webAppOfLaunchArg('--atelier-web-app=')).toBeNull()
    expect(webAppOfLaunchArg('--other=1')).toBeNull()
  })

  it('says where the page is when it left the app’s site, and nothing on the site', () => {
    expect(hostOutsideApp('https://mail.google.com/mail/u/0/#inbox', 'https://mail.google.com/mail/u/0/')).toBeNull()
    expect(hostOutsideApp('https://mail.google.com/settings', 'https://mail.google.com/mail/u/0/')).toBeNull()
    expect(hostOutsideApp('https://accounts.google.com/signin', 'https://mail.google.com/mail/u/0/')).toBe('accounts.google.com')
    expect(hostOutsideApp('about:blank', 'https://mail.google.com/')).toBeNull()
    expect(hostOutsideApp('not a url', 'https://mail.google.com/')).toBeNull()
  })

  it('sends its links to a browser window on the same session, the front one first', () => {
    const session = {}
    const app = { kind: 'app', session }
    const privateWin = { kind: 'private', session: {} }
    const otherProfile = { kind: 'normal', session: {} }
    const front = { kind: 'normal', session }
    const back = { kind: 'normal', session }
    expect(browserWindowFor(app, [app, privateWin, otherProfile, front, back])).toBe(front)
    expect(browserWindowFor(app, [app, { kind: 'app', session }, privateWin])).toBeNull()
  })

  it('wraps a PNG as a Windows icon for its taskbar button', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
    const ico = pngToIco(png, 256, 192)
    expect(ico.readUInt16LE(2)).toBe(1)
    expect(ico.readUInt16LE(4)).toBe(1)
    expect(ico[6]).toBe(0) // 256 is written as 0
    expect(ico[7]).toBe(192)
    expect(ico.readUInt32LE(14)).toBe(png.length)
    expect(ico.readUInt32LE(18)).toBe(22)
    expect(ico.subarray(22).equals(png)).toBe(true)
  })
})

// ---- the feature, with fake windows: what a private window can't do, and an app window's Atelier pages ----

type PageHandOff = (url: string, options: { newTab: boolean; background: boolean }) => void

function fakeWin(id: number, kind: WindowContext['kind'], urls: string[] = []) {
  const tabs = urls.map((url, i) => ({ id: `${id}-${i}`, agentControlled: false, favicon: null, view: { webContents: { isDestroyed: () => false, getURL: () => url } } }))
  const state = { handOff: null as PageHandOff | null, opened: [] as Array<[string, unknown]>, focused: 0 }
  const win = {
    id,
    kind,
    session: 'normal',
    window: { isDestroyed: () => false, isMinimized: () => false, restore: () => undefined, focus: () => void state.focused++, on: () => undefined },
    tabs: {
      all: () => tabs,
      find: (tabId: string) => tabs.find((t) => t.id === tabId),
      active: () => tabs[0] ?? null,
      activeId: () => tabs[0]?.id ?? null,
      on: () => undefined,
      handOffPages: (fn: PageHandOff | null) => void (state.handOff = fn),
      openInternal: (url: string, options: unknown) => void state.opened.push([url, options]),
    },
  }
  return { win: win as unknown as WindowContext, state }
}

function feature(windows: WindowContext[]) {
  const commands = new Map<string, { enabled?: (win: WindowContext | null) => boolean }>()
  const opened: unknown[] = []
  const ctx = {
    dataDir: mkdtempSync(join(tmpdir(), 'atelier-web-apps-')),
    broadcast: () => undefined,
    windows: { all: () => windows, byRecent: () => windows, get: (id: number) => windows.find((w) => w.id === id), focused: () => windows[0] ?? null, onChange: () => () => undefined, open: (...args: unknown[]) => (opened.push(args), 99) },
    commands: { register: (id: string, _run: unknown, opts?: { enabled?: (win: WindowContext | null) => boolean }) => (commands.set(id, opts ?? {}), () => undefined) },
  } as unknown as AppContext
  const f = createWebAppsFeature()
  const services = (f.app?.(ctx) as { webApps: WebAppsServices['webApps'] }).webApps
  return { f, services, commands, opened }
}

describe('Open as app in a private window (WA-01, WA-02, SH-32b)', () => {
  it('isn’t offered or done: nothing is saved and the page stays private', async () => {
    const priv = fakeWin(1, 'private', ['https://secret.test/'])
    const normal = fakeWin(2, 'normal', ['https://mail.test/'])
    const { f, services, commands } = feature([priv.win, normal.win])
    try {
      expect(commands.get('open-as-app')?.enabled?.(priv.win)).toBe(false)
      expect(commands.get('open-as-app')?.enabled?.(normal.win)).toBe(true)
      await expect(services.openTabAsApp('1-0')).rejects.toThrow(/private window/)
      await expect(services.saveTab('1-0')).rejects.toThrow(/private window/)
      expect(services.list()).toEqual([])
    } finally {
      f.dispose?.()
    }
  })
})

describe('an app window’s Atelier pages (WA-02)', () => {
  it('go to the browser window behind it, or a new one when none is open', () => {
    const app = fakeWin(1, 'app', ['https://mail.test/'])
    const browser = fakeWin(2, 'normal', ['https://news.test/'])
    const { f, opened } = feature([app.win, browser.win])
    try {
      f.window?.(app.win)
      expect(app.state.handOff).not.toBeNull()
      app.state.handOff?.('atelier://routines', { newTab: false, background: false })
      expect(browser.state.opened).toEqual([['atelier://routines', { newTab: false, background: false }]])
      expect(browser.state.focused).toBe(1)
      expect(opened).toEqual([])
    } finally {
      f.dispose?.()
    }
    const alone = fakeWin(3, 'app', ['https://mail.test/'])
    const solo = feature([alone.win])
    try {
      solo.f.window?.(alone.win)
      alone.state.handOff?.('atelier://packs', { newTab: false, background: false })
      expect(solo.opened).toEqual([['normal', { url: 'atelier://packs', profileId: 'default' }]])
    } finally {
      solo.f.dispose?.()
    }
  })
})
