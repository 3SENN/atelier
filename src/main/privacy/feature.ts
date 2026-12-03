/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { join } from 'node:path'
import { app as electronApp, net, webContents as allWebContents, type OnHeadersReceivedListenerDetails, type Session, type WebContents } from 'electron'
import type { Settings } from '@shared/ipc'
import type { CookieBannerState, CookieListId, PrivacyExceptionKind, PrivacyExceptions, PrivacySummary, TabShield } from '@shared/privacyPack'
import { isSignInUrl } from '@shared/signInHosts'
import type { SiteToggle } from '@shared/sites'
import { siteOfHost } from '@shared/domains'
import { ENGINE_FILE, adBlocker, onRequestBlocked } from '../adblock'
import { isWebPartition, profileOfSession } from '../features/sitesSafety'
import type { AppContext, Feature, WindowContext } from '../features/types'
import { log } from '../log'
import { profileDataDir } from '../profiles/paths'
import { profileOfContents } from '../profiles/windowProfiles'
import { sites } from '../sites'
import type { Tab } from '../tabs'
import { webRequestHooks, type WebRequestHooks } from '../webRequest'
import { bannerScript, bundledCss, buildCss, isBannerResult } from './cookieBanners'
import { setThreatLists } from '../safety'
import { cleanLinkForCopy } from './cleanLinks'
import { FORGET_SWEEP_MS, SiteForgetter, originsToClear } from './forget'
import { FilterLists, workerBuild } from './filterLists'
import { ThreatLists } from './threatLists'
import { CookieLists, LIST_MAX_BYTES } from './cookieLists'
import { privacyExceptions } from './exceptions'
import { hostKey, httpsUpgrades } from './httpsFirst'

// The privacy pack's wiring (Settings › Privacy, the site info popover):
// - HTTPS-First as a registered layer of the webRequest mux on every web
//   session: top-level http requests of tabs go to https first; sitesSafety's
//   did-fail-load asks httpsUpgrades whether a failure was a failed upgrade
//   and shows the https-unavailable page at the http address.
// - Cookie banners on each tab's page at dom-ready: Atelier's own stylesheet plus
//   the enabled downloaded lists' rules as injected stylesheets, and the reject
//   script in its own isolated world.
// - PV-12, PV-13: the blocker's lists fetched again daily (filterLists.ts),
//   with the extra lists and your own filters; PV-14: the dangerous-site
//   lists, every 12 hours (threatLists.ts, read by safety.ts).
// - The per-page counts and states the site info summary reads, and the
//   address pill's shield (SH-37b): the blocked count, or blocking off on
//   this site, refreshed at most every SHIELD_REFRESH_MS while a page loads.

/** The reject script's isolated world (others: 999 preload, 1004 pip, 1005 media, 1006 forms, 1051 read, 1077 probe). */
export const COOKIE_WORLD = 1033
const PROFILE_PARTITION = /^persist:atelier-profile-(.+)$/
const DAY = 24 * 60 * 60 * 1000
/** A page's blocked count reaches the pill at most this often (a page can block hundreds of requests as it loads). */
export const SHIELD_REFRESH_MS = 500

interface PageState {
  /** Bumped on every commit, so a late script answer for an older page is dropped. */
  generation: number
  /** Bumped on every apply, so a stylesheet that lands after a newer apply is taken out again. */
  apply: number
  trackers: number
  banner: CookieBannerState
  cssKeys: string[]
}

type PackSettings = Pick<Settings, 'httpsFirst' | 'hideCookieBanners' | 'cookieBannerLists' | 'adblock'>

function headerValue(headers: Record<string, string[]> | undefined, name: string): string | null {
  if (!headers) return null
  for (const [key, value] of Object.entries(headers)) if (key.toLowerCase() === name) return value[0] ?? null
  return null
}

function webHost(url: string): string | null {
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:' ? hostKey(u.hostname) : null
  } catch {
    return null
  }
}

/**
 * SH-37b: what the address pill shows for a page. While the blocker runs
 * there, the count once it has stopped something; on a site set to allow ads
 * and trackers while blocking is on elsewhere, that it is off there (the
 * state people forget, like Shields down in Brave). Nothing for pages that
 * aren't websites, before the blocker has loaded, or with blocking off
 * everywhere (the person's own choice, shown in Settings and the main menu).
 */
export function tabShield(o: { web: boolean; blockerLoaded: boolean; enabled: boolean; rule: SiteToggle; blocked: number }): TabShield | null {
  if (!o.web || !o.blockerLoaded) return null
  const blocking = o.rule === 'block' || (o.rule === 'default' && o.enabled)
  if (blocking) return o.blocked > 0 ? { blocked: o.blocked, off: false } : null
  return o.enabled && o.rule === 'allow' ? { blocked: 0, off: true } : null
}

async function fetchList(url: string): Promise<string> {
  const res = await net.fetch(url, { cache: 'no-store' })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const length = Number(res.headers.get('content-length') ?? 0)
  if (length > LIST_MAX_BYTES) throw new Error('The list is too large.')
  return res.text()
}

export function createPrivacyPackFeature(): Feature {
  let ctx: AppContext | null = null
  let lists: CookieLists | null = null
  let filters: FilterLists | null = null
  let threats: ThreatLists | null = null
  /** Browsing sessions (default, profiles, private windows): the WebRTC policy applies there, never to packs' sandboxes. */
  const webSessions = new WeakSet<Session>()
  /** PV-17: Chromium's WebRTC IP handling policy, as Brave offers it, on every page of a browsing session. */
  const applyWebrtc = (wc: WebContents): void => {
    if (wc.isDestroyed() || !webSessions.has(wc.session)) return
    try {
      wc.setWebRTCIPHandlingPolicy(ctx?.settings.get().webrtcPolicy ?? 'default')
    } catch {
      // A webContents being torn down.
    }
  }
  const pages = new Map<number, PageState>()
  const stops: (() => void)[] = []
  const BUNDLED_CSS = bundledCss()
  const SCRIPT = bannerScript()

  /** A session's own profile's switches, as Settings › Privacy shows them there (saved per profile, ST-06); the default profile's without one. */
  const settings = (session?: Session | null): PackSettings => {
    const s = ctx?.settings.getFor(profileOfSession(session))
    return { httpsFirst: s?.httpsFirst ?? true, hideCookieBanners: s?.hideCookieBanners ?? true, cookieBannerLists: s?.cookieBannerLists ?? [], adblock: s?.adblock ?? true }
  }
  /** Every list a profile with an open window has turned on, so each one's pages find theirs. */
  const listsInUse = (): CookieListId[] => [...new Set([...settings().cookieBannerLists, ...(ctx?.windows.all() ?? []).flatMap((w) => settings(w.session).cookieBannerLists)])]
  /** Reads the lists' copies on disk, and downloads those missing or a week old (never in smoke runs). */
  const ensure = (ids: readonly CookieListId[]): void => {
    void lists?.ensure(ids, { download: !ctx?.smoke }).catch((err: unknown) => log.warn('privacy', 'Loading cookie lists failed', { error: err instanceof Error ? err.message : String(err) }))
  }
  const page = (wc: WebContents): PageState => {
    let p = pages.get(wc.id)
    if (!p) {
      p = { generation: 0, apply: 0, trackers: 0, banner: 'none', cssKeys: [] }
      pages.set(wc.id, p)
    }
    return p
  }
  const tabWebContents = (): WebContents[] => (ctx?.tabsRegistry.all() ?? []).map((t) => t.view.webContents).filter((wc) => !wc.isDestroyed())

  // ---- HTTPS-First ----

  const httpsLayer = (session: Session): WebRequestHooks => ({
    onBeforeRequest(d) {
      if (d.resourceType !== 'mainFrame' || d.webContentsId === undefined) return null
      if (!ctx?.tabsRegistry.byWebContents(d.webContentsId)) return null
      const store = privacyExceptions.storeFor(session)
      return httpsUpgrades.beforeRequest(d.webContentsId, d.url, { enabled: settings(session).httpsFirst, isAllowed: (h) => store?.has('https', h) ?? false })
    },
    onHeadersReceived(d: OnHeadersReceivedListenerDetails) {
      if (d.resourceType !== 'mainFrame' || d.webContentsId === undefined) return null
      httpsUpgrades.headersReceived(d.webContentsId, d.url, d.statusCode, headerValue(d.responseHeaders, 'location'))
      return null
    },
  })

  // ---- cookie banners ----

  const removeCss = (wc: WebContents, p: PageState): void => {
    for (const key of p.cssKeys.splice(0)) void wc.removeInsertedCSS(key).catch(() => undefined)
  }

  const applyBanners = (wc: WebContents): void => {
    if (wc.isDestroyed()) return
    const p = page(wc)
    const url = wc.getURL()
    const host = webHost(url)
    const applyId = ++p.apply
    removeCss(wc, p)
    const own = settings(wc.session)
    if (!own.hideCookieBanners) {
      p.banner = 'off'
      return
    }
    if (!host || isSignInUrl(url)) {
      p.banner = 'none'
      return
    }
    if (privacyExceptions.storeFor(wc.session)?.has('cookieBanners', host)) {
      p.banner = 'allowed'
      return
    }
    const generation = p.generation
    const sheets = [BUNDLED_CSS, buildCss(lists?.selectors(own.cookieBannerLists, host) ?? [])].filter(Boolean)
    for (const css of sheets) {
      void wc
        // Author origin: Electron can take an injected sheet out again only at that origin, and the per-site switch does so live.
        .insertCSS(css, { cssOrigin: 'author' })
        .then((key) => {
          if (wc.isDestroyed()) return
          const now = page(wc)
          if (now.generation === generation && now.apply === applyId) now.cssKeys.push(key)
          else void wc.removeInsertedCSS(key).catch(() => undefined)
        })
        .catch(() => undefined)
    }
    p.banner = 'checking'
    void wc
      .executeJavaScriptInIsolatedWorld(COOKIE_WORLD, [{ code: SCRIPT }])
      .then((result: unknown) => {
        if (wc.isDestroyed()) return
        const now = page(wc)
        if (now.generation !== generation || now.banner !== 'checking') return
        now.banner = isBannerResult(result) ? (result.rejected ? 'rejected' : result.found ? 'hidden' : 'none') : 'none'
      })
      .catch(() => {
        if (!wc.isDestroyed() && page(wc).generation === generation && page(wc).banner === 'checking') page(wc).banner = 'none'
      })
  }

  /** Every open page of a host in a session (or all pages) follows a change at once. */
  const reapply = (filter: (wc: WebContents) => boolean = () => true): void => {
    for (const wc of tabWebContents()) if (filter(wc)) applyBanners(wc)
  }

  // ---- each tab's page: HTTPS-First, cookie banners, the blocked count and forget-on-close ----

  /** Tab id → wires its current page again (after tab sleep replaced it). */
  const rewire = new Map<string, () => void>()
  let forgetter: SiteForgetter | null = null

  /**
   * Follows one page of a tab. The page it starts on (a tab moved here from
   * another window, or a sleeping tab's blank replacement) is no navigation
   * away, so a blank one keeps the tab's site for forget-on-close. A tab that
   * starts asleep (Undo after Clear or closing by age, a restored window) has
   * a blank page until it wakes: it shows the site of the address it keeps,
   * as any sleeping tab does (PV-18).
   */
  const wirePage = (tab: Tab, win: WindowContext): (() => void) => {
    const wc = tab.view.webContents
    const id = wc.id
    if (wc.isDestroyed()) return () => undefined
    page(wc)
    forgetter?.shown(wc.session, tab.id, wc.getURL() || (win.tabs.isAsleep(tab.id) ? win.tabs.info(tab).url : ''), { keep: true })
    const onStart = (details: { isMainFrame: boolean; isSameDocument?: boolean }): void => {
      if (details.isMainFrame && !details.isSameDocument) httpsUpgrades.started(id)
    }
    const onNavigate = (_event: unknown, url: string): void => {
      httpsUpgrades.committed(id, url)
      const p = page(wc)
      p.generation++
      p.trackers = 0
      p.banner = 'none'
      p.cssKeys = []
      forgetter?.shown(wc.session, tab.id, url)
    }
    const onDomReady = (): void => applyBanners(wc)
    wc.on('did-start-navigation', onStart)
    wc.on('did-navigate', onNavigate)
    wc.on('dom-ready', onDomReady)
    return () => {
      httpsUpgrades.forget(id)
      pages.delete(id)
      if (wc.isDestroyed()) return
      wc.off('did-start-navigation', onStart)
      wc.off('did-navigate', onNavigate)
      wc.off('dom-ready', onDomReady)
    }
  }

  /** PV-18: a site's cookies and storage, for every origin it had (and the whole site's cookies, subdomains included). */
  const clearSite = async (session: Session, site: string, seen: string[]): Promise<void> => {
    // The origins seen now, and those recorded with the profile (subdomains used before the last quit).
    const store = privacyExceptions.storeFor(session)
    const recorded = store?.forgetOriginsOf(site) ?? []
    for (const origin of originsToClear(site, [...seen, ...recorded])) {
      await session.clearStorageData({ origin, storages: ['cookies', 'filesystem', 'indexdb', 'localstorage', 'shadercache', 'serviceworkers', 'cachestorage'] }).catch(() => undefined)
    }
    const cookies = await session.cookies.get({ domain: site }).catch(() => [])
    await Promise.all(cookies.map((c) => session.cookies.remove(`http${c.secure ? 's' : ''}://${(c.domain ?? site).replace(/^\./, '')}${c.path ?? '/'}`, c.name).catch(() => undefined)))
    store?.clearForgetOrigins(site)
    log.info('privacy', 'Forgot a closed site', { cookies: cookies.length })
  }

  // ---- the pill's shield (SH-37b) ----

  const shieldOf = (tab: Tab): TabShield | null => {
    const wc = tab.view.webContents
    if (wc.isDestroyed() || tab.internalUrl) return null
    const url = wc.getURL()
    const origin = webHost(url) ? new URL(url).origin : null
    const blocker = adBlocker()
    return tabShield({
      web: origin !== null,
      blockerLoaded: blocker !== null,
      enabled: blocker?.enabled ?? false,
      rule: origin ? sites.settingsFor(wc.session, origin).adblock : 'default',
      blocked: pages.get(wc.id)?.trackers ?? 0,
    })
  }
  const refreshing = new Set<number>()
  /** The window showing this page redraws its tabs soon, once however many requests are blocked meanwhile. */
  const refreshSoon = (webContentsId: number): void => {
    const win = ctx?.windows.fromWebContents(webContentsId)
    if (!win || refreshing.has(win.id)) return
    refreshing.add(win.id)
    const timer = setTimeout(() => {
      refreshing.delete(win.id)
      if (!win.window.isDestroyed()) win.tabs.refresh()
    }, SHIELD_REFRESH_MS)
    timer.unref?.()
  }
  const refreshAll = (): void => {
    for (const win of ctx?.windows.all() ?? []) if (!win.window.isDestroyed()) win.tabs.refresh()
  }
  /** Site stores already followed: one listener each, however many windows share it. */
  const followedStores = new WeakSet<object>()

  // ---- the summary ----

  const summary = (tabId: string): PrivacySummary | null => {
    const tab = ctx?.tabsRegistry.get(tabId)
    const wc = tab?.view.webContents
    if (!tab || !wc || wc.isDestroyed() || tab.internalUrl) return null
    const url = wc.getURL()
    const host = webHost(url)
    if (!host) return null
    const https = /^https:/i.test(url)
    const allowed = privacyExceptions.storeFor(wc.session)?.has('https', host) ?? false
    const origin = new URL(url).origin
    const rule = sites.settingsFor(wc.session, origin).adblock
    const blocker = adBlocker()
    const blocking = blocker !== null && (rule === 'block' || (rule === 'default' && blocker.enabled))
    const p = pages.get(wc.id)
    return {
      host,
      connection: https ? (httpsUpgrades.wasUpgraded(wc.id, url) ? 'upgraded' : 'https') : allowed ? 'http-allowed' : 'http',
      trackersBlocked: p?.trackers ?? 0,
      blocking,
      cookieBanner: settings(wc.session).hideCookieBanners ? (p?.banner ?? 'none') : 'off',
      // As the page config decides it (sitesSafety.ts): the tab's own profile's switch, never on sign-in pages, and off
      // where protections are down (ads and trackers allowed here), as Shields down does.
      fingerprinting: (ctx?.settings.getFor(profileOfContents(wc)).fingerprintProtection ?? true) && rule !== 'allow' && !isSignInUrl(url),
      forget: privacyExceptions.storeFor(wc.session)?.has('forget', siteOfHost(host) ?? host) ?? false,
    }
  }

  const exceptionsOf = (session: Session): PrivacyExceptions => privacyExceptions.storeFor(session)?.list() ?? { https: [], cookieBanners: [], forget: [] }

  return {
    name: 'privacyPack',
    app(app) {
      ctx = app
      lists = new CookieLists({
        dir: join(app.dataDir, 'cookie-lists'),
        // Smoke runs never leave the machine.
        fetchText: app.smoke ? () => Promise.reject(new Error('No downloads in smoke runs.')) : fetchList,
        onChange: () => reapply(),
      })
      ensure(settings().cookieBannerLists)
      // ---- PV-18: forget a marked site once its last tab closes ----
      forgetter = new SiteForgetter({
        forgets: (session, site) => privacyExceptions.storeFor(session as Session)?.has('forget', site) ?? false,
        remember: (session, site, origin) => privacyExceptions.storeFor(session as Session)?.noteForgetOrigin(site, origin),
        clear: (session, site, origins) => clearSite(session as Session, site, origins),
        // The smoke test checks the clearing itself without waiting half a minute.
        ...(app.smoke ? { delayMs: 300 } : {}),
      })
      // ---- PV-12 to PV-14: the blocker's lists and the dangerous-site lists, kept current on this computer ----
      filters = new FilterLists({
        dir: app.dataDir,
        enginePath: join(app.dataDir, ENGINE_FILE),
        fetchText: fetchList,
        build: workerBuild(),
        swap: (bytes) => adBlocker()?.replace(bytes),
        active: () => adBlocker()?.enabled ?? false,
        extraLists: () => app.settings.get().adblockLists,
        custom: () => app.settings.get().adblockCustomFilters,
        offline: app.smoke,
      })
      filters.start()
      stops.push(() => filters?.stop())
      threats = new ThreatLists({ dir: join(app.dataDir, 'threat-lists'), fetchText: fetchList, enabled: () => app.settings.get().dangerousSiteLists, offline: app.smoke })
      threats.start()
      setThreatLists(threats)
      stops.push(() => {
        threats?.stop()
        setThreatLists(null)
      })
      // PV-17: every page a browsing session opens (tabs, popups, peeks) gets the policy as it is created.
      const onCreated = (_event: unknown, wc: WebContents): void => applyWebrtc(wc)
      electronApp.on('web-contents-created', onCreated)
      stops.push(() => electronApp.off('web-contents-created', onCreated))
      // A change to the extra lists or your own filters rebuilds the blocker, once typing has settled.
      let rebuild: ReturnType<typeof setTimeout> | null = null
      stops.push(() => {
        if (rebuild) clearTimeout(rebuild)
      })
      const timer = setInterval(() => ensure(listsInUse()), DAY)
      timer.unref?.()
      stops.push(() => clearInterval(timer))
      const onSettings = (next: Settings, previous: Settings): void => {
        if (next.adblock !== previous.adblock) refreshAll() // SH-37b
        if (JSON.stringify(next.adblockLists) !== JSON.stringify(previous.adblockLists) || next.adblockCustomFilters !== previous.adblockCustomFilters || (next.adblock && !previous.adblock)) {
          if (rebuild) clearTimeout(rebuild)
          // Settings shows the rebuild from the moment it is scheduled, so its row follows it (PV-13).
          filters?.pending()
          rebuild = setTimeout(() => void filters?.ensure(), 1500)
          rebuild.unref?.()
        }
        if (next.dangerousSiteLists && !previous.dangerousSiteLists) void threats?.ensure()
        if (next.webrtcPolicy !== previous.webrtcPolicy) for (const wc of allWebContents.getAllWebContents()) applyWebrtc(wc)
      }
      app.settings.on('changed', onSettings)
      stops.push(() => app.settings.off('changed', onSettings))
      // PV-02: a profile's banner switch and lists reach that profile's open pages at once.
      const onProfile = (profileId: string, next: Settings, previous: Settings): void => {
        const listsChanged = JSON.stringify(next.cookieBannerLists) !== JSON.stringify(previous.cookieBannerLists)
        if (listsChanged) ensure(next.cookieBannerLists)
        if (listsChanged || next.hideCookieBanners !== previous.hideCookieBanners) reapply((wc) => profileOfSession(wc.session) === profileId)
      }
      app.settings.on('profileChanged', onProfile)
      stops.push(() => app.settings.off('profileChanged', onProfile))
      stops.push(
        onRequestBlocked((webContentsId) => {
          if (webContentsId === undefined) return
          const p = pages.get(webContentsId)
          if (!p) return
          p.trackers++
          refreshSoon(webContentsId)
        }),
      )
    },
    session(session, info) {
      if (!isWebPartition(info.partition)) return
      webSessions.add(session)
      const profileId = PROFILE_PARTITION.exec(info.partition)?.[1]
      const dataDir = ctx ? (profileId ? profileDataDir(ctx.dataDir, profileId) : ctx.dataDir) : ''
      privacyExceptions.attach(session, { private: info.private || !ctx, dataDir })
      // PV-18: marked sites left open at the last quit are forgotten shortly after start, once restored tabs have shown theirs.
      if (!info.private && ctx && !ctx.smoke) {
        const sweep = setTimeout(() => void forgetter?.sweep(session, privacyExceptions.storeFor(session)?.list().forget ?? []), FORGET_SWEEP_MS)
        sweep.unref?.()
        stops.push(() => clearTimeout(sweep))
      }
      stops.push(webRequestHooks.add(httpsLayer(session), { sessions: [session] }))
    },
    window(win) {
      // A window of another profile brings its own banner lists (the sites feature, before this one, has said whose session it is).
      ensure(settings(win.session).cookieBannerLists)
      // A sleeping tab's page is replaced (tabs.ts sleep and wake): the new page is wired the same way.
      win.tabs.on('view-replaced', (tab) => rewire.get(tab.id)?.())
      win.tabs.decorate((tab) => ({ shield: shieldOf(tab) }))
      // A site's ad-blocking switch changes the pill at once: site info doesn't reload the page.
      const store = sites.storeFor(win.session)
      if (store && !followedStores.has(store)) {
        followedStores.add(store)
        store.on('changed', () => {
          for (const w of ctx?.windows.all() ?? []) if (!w.window.isDestroyed() && sites.storeFor(w.session) === store) w.tabs.refresh()
        })
      }
      return {
        privacy: {
          summary: async (tabId: string) => summary(tabId),
          exceptions: async () => exceptionsOf(win.session),
          setException: async (kind: PrivacyExceptionKind, host: string, on: boolean) => {
            const store = privacyExceptions.storeFor(win.session)
            if (!store) throw new Error('This window has no profile to save that in.')
            // PV-18: a site is forgotten as a whole (its registrable domain), whichever of its hosts asked; marked mid-visit,
            // the origins it already used are recorded, so a clear after a restart reaches them too.
            const stored = kind === 'forget' ? (siteOfHost(host) ?? host) : host
            store.set(kind, stored, on)
            if (kind === 'forget' && on) for (const origin of forgetter?.seenOrigins(win.session, stored) ?? []) store.noteForgetOrigin(stored, origin)
            const key = hostKey(host)
            if (kind === 'cookieBanners') reapply((wc) => wc.session === win.session && webHost(wc.getURL()) === key)
            return exceptionsOf(win.session)
          },
          cookieLists: async () => lists?.status(settings(win.session).cookieBannerLists) ?? [],
          cleanLink: async (url: string) => cleanLinkForCopy(url),
          filterLists: async () => (filters ? filters.statusNow() : { updatedAt: null, rules: 0, customRules: 0, state: 'idle' as const }),
          updateFilterLists: async () => (filters ? filters.update() : { updatedAt: null, rules: 0, customRules: 0, state: 'idle' as const }),
          threatLists: async () => (threats ? (await threats.load(), threats.status()) : []),
          updateThreatLists: async () => (threats ? threats.update() : []),
          updateCookieLists: async () => {
            const enabled = settings(win.session).cookieBannerLists
            if (lists && !ctx?.smoke) await lists.update(enabled)
            return lists?.status(enabled) ?? []
          },
        },
      }
    },
    tab(tab: Tab, win: WindowContext) {
      // A tab keeps its session for life; taken now, it is still known when the window's pages are already gone.
      const session = tab.view.webContents.session
      let unwire = wirePage(tab, win)
      rewire.set(tab.id, () => {
        unwire()
        unwire = wirePage(tab, win)
      })
      return () => {
        rewire.delete(tab.id)
        unwire()
        forgetter?.closed(session, tab.id)
      }
    },
    dispose() {
      for (const stop of stops.splice(0)) stop()
    },
  }
}
