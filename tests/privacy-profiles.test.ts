/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  app: new Map<string, Array<(...args: unknown[]) => void>>(),
  ipc: new Map<string, (event: unknown) => void>(),
  all: [] as unknown[],
}))
vi.mock('electron', () => ({
  app: {
    on: (name: string, fn: (...args: unknown[]) => void) => void electron.app.set(name, [...(electron.app.get(name) ?? []), fn]),
    off: () => undefined,
    getPath: () => tmpdir(),
  },
  ipcMain: { on: (channel: string, fn: (event: unknown) => void) => void electron.ipc.set(channel, fn), off: () => undefined },
  net: { isOnline: () => true, fetch: () => Promise.reject(new Error('No network in tests.')) },
  webContents: { getAllWebContents: () => electron.all },
  safeStorage: { isEncryptionAvailable: () => false },
  BrowserWindow: { fromWebContents: () => null, getFocusedWindow: () => null, getAllWindows: () => [] },
  session: { fromPartition: () => ({}) },
}))

import { DEFAULT_PROFILE_ID } from '@shared/profiles'
import { PAGE, type PageConfig } from '@shared/ipc'
import { SETTINGS } from '@shared/settingsRegistry'
import { profileOfPartition, profilePrivacy, withSafety } from '../src/main/features/sitesSafety'
import type { AppContext, Feature, WindowContext } from '../src/main/features/types'
import { createPrivacyPackFeature } from '../src/main/privacy/feature'
import { privacyExceptions } from '../src/main/privacy/exceptions'
import { setWindowProfile } from '../src/main/profiles/windowProfiles'
import { SettingsStore } from '../src/main/settings'
import type { Tab } from '../src/main/tabs'

// Privacy switches are saved per profile, so each profile's pages follow
// their own (ST-06): clean links, Global Privacy Control and third-party
// cookies (PV-03, PV-06), HTTPS-First (PV-01) and cookie banners (PV-02),
// a private window following its own profile's. Also forget-on-close with
// Undo (PV-18) and the WebRTC policy (PV-17), through the features' hooks
// against fake sessions and pages.

const WORK = 'work1234'
const dirs: string[] = []
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'atelier-privacy-profiles-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  vi.useRealTimers()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

type Listener = (details: unknown, callback: (response: unknown) => void) => void

function fakeSession() {
  const listeners: Record<string, Listener> = {}
  const session = Object.assign(new EventEmitter(), {
    webRequest: {
      onBeforeRequest: (fn: Listener) => void (listeners.request = fn),
      onBeforeSendHeaders: (fn: Listener) => void (listeners.headers = fn),
      onHeadersReceived: (fn: Listener) => void (listeners.received = fn),
    },
    setCertificateVerifyProc: () => undefined,
    setProxy: async () => undefined,
    closeAllConnections: async () => undefined,
    clearStorageData: vi.fn(async () => undefined),
    cookies: { get: vi.fn(async () => []), remove: vi.fn(async () => undefined) },
  })
  const call = (kind: string, details: unknown): Record<string, unknown> => {
    let out: unknown = {}
    listeners[kind]?.(details, (r) => (out = r))
    return out as Record<string, unknown>
  }
  return {
    session,
    /** A subresource request's headers after every layer. */
    headers: (extra: Record<string, unknown> = {}): Record<string, string> => (call('headers', { id: 1, url: 'https://cdn.example/a.js', method: 'GET', resourceType: 'script', requestHeaders: {}, ...extra }).requestHeaders ?? {}) as Record<string, string>,
    /** Where a tab's top-level navigation goes, if a layer sends it elsewhere. */
    navigate: (webContentsId: number, url: string): string | null => (call('request', { id: 2, url, method: 'GET', resourceType: 'mainFrame', webContentsId }).redirectURL as string | undefined) ?? null,
  }
}

let ids = 100
class FakePage extends EventEmitter {
  readonly id = ++ids
  constructor(
    public url: string,
    readonly session: object,
  ) {
    super()
  }
  isDestroyed = (): boolean => false
  getURL = (): string => this.url
  setWebRTCIPHandlingPolicy = vi.fn()
  insertCSS = vi.fn(async () => `css-${this.id}`)
  removeInsertedCSS = vi.fn(async () => undefined)
  executeJavaScriptInIsolatedWorld = vi.fn(async () => ({ found: false, rejected: false }))
}

function setup() {
  const dir = tmp()
  const settings = new SettingsStore(dir)
  settings.createProfile(WORK)
  const tabs: Tab[] = []
  const windows: WindowContext[] = []
  const app = {
    dataDir: dir,
    smoke: true,
    settings,
    tabsRegistry: { all: () => tabs, byWebContents: (id: number) => tabs.find((t) => t.view.webContents.id === id) ?? null, get: (id: string) => tabs.find((t) => t.id === id) ?? null },
    windows: { all: () => windows, fromWebContents: () => null },
  } as unknown as AppContext
  const sites: Feature = withSafety({ name: 'sites' })
  const privacy = createPrivacyPackFeature()
  sites.app?.(app)
  privacy.app?.(app)
  /** Asleep tabs and the address each keeps, as the window's TabManager answers. */
  const sleeping = new Map<string, string>()
  const addSession = (partition: string, isPrivate: boolean) => {
    const s = fakeSession()
    sites.session?.(s.session as never, { private: isPrivate, partition })
    privacy.session?.(s.session as never, { private: isPrivate, partition })
    return s
  }
  const addWindow = (id: number, session: object, profileId: string, kind: 'normal' | 'private' = 'normal'): WindowContext => {
    setWindowProfile(id, profileId)
    const win = {
      id,
      kind,
      session,
      window: { isDestroyed: () => false },
      tabs: { on: () => undefined, decorate: () => undefined, cover: () => undefined, refresh: () => undefined, recover: () => undefined, isAsleep: (tabId: string) => sleeping.has(tabId), info: (tab: Tab) => ({ url: sleeping.get(tab.id) ?? tab.view.webContents.getURL() }) },
    } as unknown as WindowContext
    windows.push(win)
    sites.window?.(win)
    privacy.window?.(win)
    return win
  }
  const addTab = (id: string, page: FakePage, win: WindowContext): { tab: Tab; close: () => void } => {
    const tab = { id, view: { webContents: page }, internalUrl: null } as unknown as Tab
    tabs.push(tab)
    const a = sites.tab?.(tab, win)
    const b = privacy.tab?.(tab, win)
    return {
      tab,
      close: () => {
        tabs.splice(tabs.indexOf(tab), 1)
        if (typeof b === 'function') b()
        if (typeof a === 'function') a()
      },
    }
  }
  return { settings, sites, privacy, sleeping, addSession, addWindow, addTab, dispose: () => privacy.dispose?.() }
}

describe('privacy switches per profile', () => {
  it('ships Global Privacy Control on in new profiles, and keeps a saved profile’s own choice (PV-03)', () => {
    expect(SETTINGS.globalPrivacyControl.default).toBe(true)
    expect(SETTINGS.globalPrivacyControl.scope).toBe('profile')
    const dir = tmp()
    const store = new SettingsStore(dir)
    expect(store.get().globalPrivacyControl).toBe(true)
    expect(store.createProfile(WORK).globalPrivacyControl).toBe(true)
    store.updateFor(WORK, { globalPrivacyControl: false })
    // A profile set up before keeps its switch: the saved value is read back, not the new default.
    expect(new SettingsStore(dir).getFor(WORK).globalPrivacyControl).toBe(false)
    expect(new SettingsStore(dir).get().globalPrivacyControl).toBe(true)
  })

  it('knows a session’s profile from its partition', () => {
    expect(profileOfPartition('persist:atelier-web')).toBe(DEFAULT_PROFILE_ID)
    expect(profileOfPartition(`persist:atelier-profile-${WORK}`)).toBe(WORK)
    expect(profileOfPartition('atelier-private-1-abc')).toBe(DEFAULT_PROFILE_ID)
  })

  it('keeps each profile’s switches and follows a change in any profile', () => {
    const store = new SettingsStore(tmp())
    store.createProfile(WORK)
    const profiles = profilePrivacy(store)
    expect(profiles.of(WORK)).toMatchObject({ cleanLinks: true, globalPrivacyControl: true, blockThirdPartyCookies: false, popupBlocking: true })
    store.updateFor(WORK, { cleanLinks: false, blockThirdPartyCookies: true })
    expect(profiles.of(WORK)).toMatchObject({ cleanLinks: false, blockThirdPartyCookies: true })
    expect(profiles.of(DEFAULT_PROFILE_ID)).toMatchObject({ cleanLinks: true, blockThirdPartyCookies: false })
    store.update({ globalPrivacyControl: false })
    expect(profiles.of(DEFAULT_PROFILE_ID).globalPrivacyControl).toBe(false)
    expect(profiles.of(WORK).globalPrivacyControl).toBe(true)
    profiles.stop()
    store.updateFor(WORK, { cleanLinks: true })
    expect(profiles.of(WORK).cleanLinks).toBe(false)
  })

  it('sends GPC, cleans links and blocks third-party cookies as each session’s own profile says (PV-03, PV-06, SH-32b)', () => {
    const t = setup()
    const personal = t.addSession('persist:atelier-web', false)
    const work = t.addSession(`persist:atelier-profile-${WORK}`, false)
    const workPrivate = t.addSession('atelier-private-1-abc', true)
    t.addWindow(1, personal.session, DEFAULT_PROFILE_ID)
    t.addWindow(2, work.session, WORK)
    // A private window's in-memory session belongs to its window's profile.
    t.addWindow(3, workPrivate.session, WORK, 'private')
    const personalPage = new FakePage('https://news.example/', personal.session)
    const workPage = new FakePage('https://news.example/', work.session)
    t.addTab('t1', personalPage, t.addWindow(4, personal.session, DEFAULT_PROFILE_ID))
    t.addTab('t2', workPage, t.addWindow(5, work.session, WORK))
    const tracked = 'https://shop.example/item?fbclid=abc&id=1'

    // Read once before the change, so the change has to reach a kept value.
    expect(work.headers()['Sec-GPC']).toBe('1')
    expect(work.navigate(workPage.id, tracked)).toBe('https://shop.example/item?id=1')
    t.settings.updateFor(WORK, { globalPrivacyControl: false, cleanLinks: false, blockThirdPartyCookies: true })

    expect(personal.headers()['Sec-GPC']).toBe('1')
    expect(work.headers()['Sec-GPC']).toBeUndefined()
    expect(workPrivate.headers()['Sec-GPC']).toBeUndefined()
    expect(personal.navigate(personalPage.id, tracked)).toBe('https://shop.example/item?id=1')
    expect(work.navigate(workPage.id, tracked)).toBeNull()
    const thirdParty = { url: 'https://tracker.example/p.gif', resourceType: 'image', requestHeaders: { Cookie: 'id=1' }, webContents: { isDestroyed: () => false, getURL: () => 'https://news.example/' } }
    expect(personal.headers(thirdParty).Cookie).toBe('id=1')
    expect(work.headers(thirdParty).Cookie).toBeUndefined()

    // The page's own navigator.globalPrivacyControl follows the same switch.
    const config = (session: object): PageConfig => {
      const event = { sender: { session, getURL: () => 'https://news.example/' }, senderFrame: { top: { url: 'https://news.example/' } }, returnValue: null as PageConfig | null }
      electron.ipc.get(PAGE.config)?.(event)
      return event.returnValue as PageConfig
    }
    expect(config(personal.session).gpc).toBe(true)
    expect(config(work.session).gpc).toBe(false)
    expect(config(workPrivate.session).gpc).toBe(false)
    t.settings.updateFor(WORK, { globalPrivacyControl: true })
    expect(config(work.session).gpc).toBe(true)
    expect(work.headers()['Sec-GPC']).toBe('1')
    t.dispose()
  })

  it('upgrades to HTTPS and hides cookie banners as each page’s own profile says (PV-01, PV-02)', () => {
    const t = setup()
    const personal = t.addSession('persist:atelier-web', false)
    const work = t.addSession(`persist:atelier-profile-${WORK}`, false)
    t.settings.updateFor(WORK, { httpsFirst: false, hideCookieBanners: false })
    const personalPage = new FakePage('https://news.example/', personal.session)
    const workPage = new FakePage('https://news.example/', work.session)
    t.addTab('t1', personalPage, t.addWindow(1, personal.session, DEFAULT_PROFILE_ID))
    t.addTab('t2', workPage, t.addWindow(2, work.session, WORK))
    expect(personal.navigate(personalPage.id, 'http://plain.org/')).toBe('https://plain.org/')
    expect(work.navigate(workPage.id, 'http://plain.org/')).toBeNull()
    personalPage.emit('dom-ready')
    workPage.emit('dom-ready')
    expect(personalPage.insertCSS).toHaveBeenCalled()
    expect(workPage.insertCSS).not.toHaveBeenCalled()
    // Turning it back on in Work reaches Work's open page at once.
    t.settings.updateFor(WORK, { hideCookieBanners: true })
    expect(workPage.insertCSS).toHaveBeenCalled()
    t.dispose()
  })
})

describe('forget a site when it closes, with Undo (PV-18)', () => {
  it('keeps a marked site whose tab comes back asleep, and forgets it once that tab closes', async () => {
    const t = setup()
    const browsing = t.addSession('atelier-private-9-forget', true)
    const win = t.addWindow(1, browsing.session, DEFAULT_PROFILE_ID, 'private')
    privacyExceptions.storeFor(browsing.session as never)?.set('forget', 'shop.example', true)
    const first = t.addTab('t1', new FakePage('https://shop.example/cart', browsing.session), win)
    vi.useFakeTimers()
    // Closed by age: the wait before forgetting starts (300 ms in smoke runs, as here).
    first.close()
    // Undo within the wait: the tab is back asleep, its page blank until it wakes.
    t.sleeping.set('t2', 'https://shop.example/cart')
    const back = t.addTab('t2', new FakePage('', browsing.session), win)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(browsing.session.clearStorageData).not.toHaveBeenCalled()
    back.close()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(browsing.session.clearStorageData).toHaveBeenCalled()
    t.dispose()
  })
})

describe('WebRTC IP handling (PV-17)', () => {
  it('applies the policy to browsing sessions’ pages as they open and at once on a change, never to a pack’s', () => {
    const t = setup()
    const browsing = t.addSession('persist:atelier-web', false)
    const pack = t.addSession('persist:atelier-pack-notes', true)
    const page = new FakePage('https://a.example/', browsing.session)
    const packPage = new FakePage('https://notes.pack/', pack.session)
    // The pack's sandbox hardens its pages with the strictest policy (sandbox.ts).
    packPage.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    for (const created of electron.app.get('web-contents-created') ?? []) {
      created({}, page)
      created({}, packPage)
    }
    expect(page.setWebRTCIPHandlingPolicy).toHaveBeenLastCalledWith('default')
    electron.all = [page, packPage]
    t.settings.update({ webrtcPolicy: 'default_public_interface_only' })
    expect(page.setWebRTCIPHandlingPolicy).toHaveBeenLastCalledWith('default_public_interface_only')
    expect(packPage.setWebRTCIPHandlingPolicy).toHaveBeenCalledTimes(1)
    expect(packPage.setWebRTCIPHandlingPolicy).toHaveBeenLastCalledWith('disable_non_proxied_udp')
    electron.all = []
    t.dispose()
  })
})
