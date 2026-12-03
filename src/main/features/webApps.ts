/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { app as electronApp, session as electronSession } from 'electron'
import { OMNIBOX_GROUPS, type OmniboxRow } from '@shared/omnibox'
import { APP_USER_MODEL_ID } from '@shared/system'
import { suggestWebApps, webAppLaunchArg, webAppOfLaunchArg, type WebApp, type WebAppsServices } from '@shared/webApps'
import { mainT } from '../i18n/mainT'
import { log } from '../log'
import { omnibox } from '../omnibox'
import { profileOfWindowId } from '../profiles/windowProfiles'
import type { Tab } from '../tabs'
import { WebAppStore, appWindowIcon, browserWindowFor, findAppTab, iconData, openWebApp, removeAppWindowIcon, setWebAppOpener, siteAsApp } from '../webApps'
import type { AppContext, Feature, WindowContext } from './types'

// Websites saved as apps (WA-01, WA-02): the webApps service, the command
// bar's app rows, and opening an app. An app opens in a window of its own
// (kind 'app': one page, its icon and name on the window and its own
// taskbar button); anything else that window would open as a tab goes to the
// browser. An app set to open in a tab goes back to its tab, else opens one.
// Workspace › Apps lists them; a tab's menu opens a site as an app.

/** Search engines aren't apps you'd save, however often they're visited. */
const NOT_APPS = ['www.google.com', 'google.com', 'www.bing.com', 'bing.com', 'duckduckgo.com', 'search.brave.com', 'www.ecosia.org', 'search.yahoo.com', 'kagi.com']

export function createWebAppsFeature(): Feature {
  let store: WebAppStore | null = null
  let appCtx: AppContext | null = null
  /** The tab each app last opened or went back to (apps that open in a tab). */
  const lastTab = new Map<string, string>()
  /** WA-02: the app each app window shows, by window id. */
  const appOfWindow = new Map<number, string>()
  let offs: Array<() => void> = []

  const need = (): WebAppStore => {
    if (!store) throw new Error(mainT('platform.webApps.error.notReady'))
    return store
  }
  const live = (w: WindowContext | null | undefined): w is WindowContext => Boolean(w && !w.window.isDestroyed())


  const windowOfApp = (ctx: AppContext, id: string): WindowContext | null => ctx.windows.all().find((w) => live(w) && w.kind === 'app' && appOfWindow.get(w.id) === id) ?? null

  /** WA-02: a tab leaves an app window for the browser: the window browserWindowFor picks, else a new one. */
  const moveToBrowser = (ctx: AppContext, from: WindowContext, tabId: string): void => {
    const into = browserWindowFor(from, ctx.windows.byRecent().filter(live))
    const tab = from.tabs.release(tabId)
    if (into) {
      into.tabs.adopt(tab)
      if (into.window.isMinimized()) into.window.restore()
      into.window.focus()
      return
    }
    try {
      ctx.windows.open('normal', { adopt: tab, profileId: profileOfWindowId(from.id) })
    } catch (err) {
      // No new window: the page stays where it was rather than being lost.
      from.tabs.adopt(tab)
      throw err
    }
  }

  /** WA-02: an Atelier page asked of an app window (a notification, a pack, a chat) opens in the browser instead: the window browserWindowFor picks, else a new one. */
  const pageToBrowser = (ctx: AppContext, from: WindowContext, url: string, options: { newTab: boolean; background: boolean }): void => {
    const into = browserWindowFor(from, ctx.windows.byRecent().filter(live))
    if (!into) {
      ctx.windows.open('normal', { url, profileId: profileOfWindowId(from.id) })
      return
    }
    into.tabs.openInternal(url, options)
    if (options.background) return
    if (into.window.isMinimized()) into.window.restore()
    into.window.focus()
  }

  /** The app's icon on its window, and on Windows its own taskbar button (pinned, it opens the app again). */
  const dress = (ctx: AppContext, win: WindowContext, app: WebApp): void => {
    const { image, icoPath } = appWindowIcon(ctx.dataDir, app)
    if (image) win.window.setIcon(image)
    if (process.platform !== 'win32') return
    try {
      win.window.setAppDetails({
        appId: `${APP_USER_MODEL_ID}.app.${app.id}`,
        ...(icoPath ? { appIconPath: icoPath, appIconIndex: 0 } : {}),
        // Only a packaged Atelier can be started again by its path alone.
        ...(electronApp.isPackaged ? { relaunchCommand: `"${process.execPath}" ${webAppLaunchArg(app.id)}`, relaunchDisplayName: app.name } : {}),
      })
    } catch (err) {
      log.warn('web-apps', 'An app window couldn’t get its own taskbar button', { error: err instanceof Error ? err.message : String(err) })
    }
  }

  /**
   * WA-02: the app in its own window: the open one comes forward, else a new
   * one opens where it last was, at its start page, or (`from`) with a tab's
   * page moved in as it is.
   */
  const openWindow = (ctx: AppContext, app: WebApp, from?: { win: WindowContext; tab: Tab }): void => {
    // Closed windows leave their entry (ids aren't reused); it goes here, without one more listener on every window.
    for (const id of [...appOfWindow.keys()]) if (!live(ctx.windows.get(id))) appOfWindow.delete(id)
    const open = windowOfApp(ctx, app.id)
    if (open) {
      if (open.window.isMinimized()) open.window.restore()
      open.window.focus()
      return
    }
    const bounds = app.bounds ?? undefined
    let id: number
    if (from) {
      const adopt = from.win.tabs.release(from.tab.id)
      try {
        id = ctx.windows.open('app', { adopt, profileId: profileOfWindowId(from.win.id), ...(bounds ? { bounds } : {}) })
      } catch (err) {
        // No app window: the page stays in its tab rather than being lost.
        from.win.tabs.adopt(adopt)
        throw err
      }
    } else id = ctx.windows.open('app', { url: app.url, ...(bounds ? { bounds } : {}) })
    const win = ctx.windows.get(id)
    if (!win) return
    appOfWindow.set(id, app.id)
    dress(ctx, win, app)
    // It opens where it was, at the size it was.
    win.window.on('close', () => {
      if (!win.window.isDestroyed() && !win.window.isFullScreen() && !win.window.isMaximized()) store?.setBounds(app.id, win.window.getNormalBounds())
    })
  }

  /** Opens an app from `asking`: its own window, or (set to open in a tab) back to its tab in any window, else a new tab there. */
  const open = (ctx: AppContext, asking: WindowContext | null, id: string): void => {
    const s = need()
    const app = s.get(id)
    if (!app) throw new Error(mainT('platform.webApps.error.gone'))
    if (app.opens === 'window') {
      openWindow(ctx, app)
      s.touch(id)
      return
    }
    const usable = (w: WindowContext | null | undefined): w is WindowContext => Boolean(live(w) && (w.kind === 'normal' || w.kind === 'private'))
    const here = usable(asking) ? asking : (ctx.windows.all().find((w) => usable(w) && w.kind === 'normal') ?? null)
    // An app's tab is looked for in normal windows: a private window's tabs aren't yours to reuse.
    const wins = [here, ...ctx.windows.all().filter((w) => w !== here)].filter((w): w is WindowContext => usable(w) && w.kind === 'normal')
    const found = findAppTab(app, s.list(), lastTab.get(id) ?? null, { windows: () => wins, tabs: (w) => w.tabs.all().map((t) => ({ id: t.id, url: w.tabs.info(t).url })) })
    if (found) {
      found.win.window.focus()
      found.win.tabs.activate(found.tabId)
      lastTab.set(id, found.tabId)
    } else {
      if (!here) throw new Error(mainT('platform.webApps.error.noWindow'))
      lastTab.set(id, here.tabs.create(app.url).id)
    }
    s.touch(id)
  }

  /** A tab and its window, by tab id. */
  const findTab = (ctx: AppContext, tabId: string): { win: WindowContext; tab: Tab } => {
    for (const win of ctx.windows.all()) {
      const tab = win.tabs.find(tabId)
      if (tab) return { win, tab }
    }
    throw new Error(mainT('platform.webApps.error.tabGone'))
  }

  /** Saves the site a tab shows as an app, or finds the one saved for it. Never from a private window: an app is kept on disk and opens outside it. */
  const saveTab = async (win: WindowContext, tab: Tab): Promise<WebApp> => {
    if (win.kind === 'private') throw new Error(mainT('platform.webApps.error.private'))
    const wc = tab.view.webContents
    if (wc.isDestroyed() || !/^https?:/i.test(wc.getURL())) throw new Error(mainT('platform.webApps.error.notWeb'))
    return need().byUrl(wc.getURL()) ?? need().add(await siteAsApp(wc, tab.favicon))
  }

  /**
   * WA-02: an app window holds its one page. Any other tab it gets (a link, ⌘T, a reopened tab) goes to the
   * browser, an Atelier page it is asked to open goes there too, and the window closes with its page.
   */
  const keepOnePage = (win: WindowContext): void => {
    // A destination would hide the page behind a surface an app window doesn't draw.
    win.tabs.handOffPages((url, options) => {
      if (!appCtx) throw new Error(mainT('platform.webApps.error.notReady'))
      pageToBrowser(appCtx, win, url, options)
    })
    // Any second page goes to the browser, a tab dragged in too: the window's own page is the one it opened with.
    win.tabs.on('created', (tab: Tab) => {
      if (win.tabs.all().length <= 1) return
      setImmediate(() => {
        if (appCtx && live(win) && win.tabs.find(tab.id) && win.tabs.all().length > 1) moveToBrowser(appCtx, win, tab.id)
      })
    })
    win.tabs.on('closed', () => {
      if (win.tabs.all().length > 0) return
      setImmediate(() => {
        if (live(win)) win.window.close()
      })
    })
  }

  /** Windows: a pinned app's taskbar button started Atelier; its window opens once windows can. */
  const openFromLaunch = (ctx: AppContext): void => {
    if (!electronApp.isPackaged) return
    const id = process.argv.map(webAppOfLaunchArg).find((a): a is string => a !== null)
    if (!id) return
    let done = false
    const tryOpen = (): void => {
      if (done || !ctx.windows.all().some((w) => live(w) && w.kind === 'normal')) return
      // Opening a window is itself a change: this must not run again meanwhile.
      done = true
      try {
        open(ctx, null, id)
        off()
      } catch (err) {
        // The app is gone, or the windows can't open yet (the next change tries again).
        if (store && !store.get(id)) {
          off()
          log.warn('web-apps', 'Atelier was opened for an app that is gone', { error: err instanceof Error ? err.message : String(err) })
        } else done = false
      }
    }
    const off = ctx.windows.onChange(tryOpen)
    offs.push(off)
  }

  return {
    name: 'web-apps',
    app(ctx) {
      appCtx = ctx
      store = new WebAppStore(ctx.dataDir, (items) => ctx.broadcast({ type: 'web-apps', items }))
      setWebAppOpener((win, id) => open(ctx, win, id))
      offs = [
        omnibox.registerProvider({
          id: 'web-apps',
          group: OMNIBOX_GROUPS.apps,
          order: 74,
          maxRows: 4,
          query: async (text) => {
            const q = text.trim().toLowerCase()
            if (q.length < 1 || !store) return []
            return store.list().flatMap((a): OmniboxRow[] => {
              const host = new URL(a.url).host.replace(/^www\./, '')
              const at = a.name.toLowerCase().indexOf(q)
              if (at < 0 && !host.includes(q)) return []
              return [{ id: `web-app:${a.id}`, group: OMNIBOX_GROUPS.apps, title: a.name, subtitle: host, icon: 'globe', url: a.url, ...(at >= 0 ? { match: [[at, at + q.length]] as [number, number][] } : {}), action: { kind: 'web-app', appId: a.id } }]
            })
          },
        }),
        () => setWebAppOpener(null),
      ]
      openFromLaunch(ctx)
      const services: WebAppsServices['webApps'] = {
        list: () => need().list(),
        async saveTab(tabId) {
          const { win, tab } = findTab(ctx, tabId)
          const app = await saveTab(win, tab)
          // The tab it was saved from is its tab: opening it goes back there, not to another page on the site.
          lastTab.set(app.id, tabId)
          return app
        },
        async saveUrl(url, name) {
          const known = need().byUrl(url)
          if (known) return known
          const origin = new URL(url).origin
          const icon = await iconData(electronSession.defaultSession, `${origin}/favicon.ico`)
          return need().add({ name, url, icon })
        },
        rename: (id, name) => {
          const app = need().rename(id, name)
          const win = windowOfApp(ctx, id)
          if (win) dress(ctx, win, app)
          return app
        },
        remove: (id) => {
          need().remove(id)
          lastTab.delete(id)
          removeAppWindowIcon(ctx.dataDir, id)
        },
        setOpens: (id, opens) => need().setOpens(id, opens),
        open: (id) => open(ctx, ctx.windows.focused(), id),
        async openTabAsApp(tabId) {
          const { win, tab } = findTab(ctx, tabId)
          let app = await saveTab(win, tab)
          app = need().setOpens(app.id, 'window')
          if (win.kind === 'app') return app
          // An agent's page stays with its agent: the app opens at its start page instead. (A private window can't save one, saveTab.)
          const movable = win.kind === 'normal' && !tab.agentControlled && live(win) && win.tabs.find(tab.id) !== undefined
          openWindow(ctx, app, movable ? { win, tab } : undefined)
          need().touch(app.id)
          return app
        },
        openInBrowser: () => {
          throw new Error(mainT('platform.webApps.error.noWindow'))
        },
        current: () => null,
        suggestions: () => suggestWebApps(ctx.workspaceStores?.history.search('', 5000) ?? [], need().list(), Date.now(), NOT_APPS),
      }
      // The menus' Open as app: the front page's site, in its own window. Not in a private window, as in Chrome.
      if (typeof ctx.commands?.register === 'function') {
        const webPage = (win: WindowContext | null): Tab | null => {
          const tab = win?.kind === 'normal' ? win.tabs.active() : null
          return tab && !tab.view.webContents.isDestroyed() && /^https?:/i.test(tab.view.webContents.getURL()) ? tab : null
        }
        offs.push(
          ctx.commands.register(
            'open-as-app',
            async (win) => {
              const tab = webPage(win)
              if (tab) await services.openTabAsApp(tab.id)
            },
            { enabled: (win) => webPage(win) !== null },
          ),
        )
      }
      return { webApps: services }
    },
    // The asking window opens the app; an app window also knows its app and hands its page to the browser.
    window: (win) => {
      if (win.kind === 'app') keepOnePage(win)
      return {
        webApps: {
          open: (id: string) => void openWebApp(win, id),
          current: () => (win.kind === 'app' ? (store?.get(appOfWindow.get(win.id) ?? '') ?? null) : null),
          openInBrowser: () => {
            const tabId = win.tabs.activeId()
            if (win.kind !== 'app' || !tabId || !appCtx) return
            moveToBrowser(appCtx, win, tabId)
          },
        },
      }
    },
    dispose() {
      for (const off of offs) off()
      offs = []
      store = null
      appCtx = null
    },
  }
}
