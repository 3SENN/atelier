/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// A website saved as an app, in a window of its own (WA-02): the chrome is
// one slim app bar (back, reload, the app's icon and name, and a menu with
// Open in Atelier and Copy link) over the page. No sidebar, tabs or address
// field: the app is the window. When the page leaves the app's site (a
// sign-in, a payment) the bar says where it is. Main keeps the window to one
// page; whatever else it would open goes to the browser.
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { ArrowLeft, ArrowRight, Lock, MoreHorizontal, RotateCw, X } from 'lucide-react'
import type { SettingsView, TabsSnapshot } from '@shared/ipc'
import { hostOutsideApp, type WebApp } from '@shared/webApps'
import { atelier, call } from '../api'
import { WebAppIcon } from '../apps/WebAppIcon'
import { copyText } from '../components/sidebar/util'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { PageErrorView, showsPageError } from '../pages/errors/PageErrorView'
import { t } from '../i18n/useT'
import { IconButton, UiHost, applyMotionSetting, applyProfileHue, cx, showMenu, toast } from '../ui'
import '../system/system.css'
import './webapp.css'

/** Windows and Linux draw their window controls over the bar (titleBarOverlay), as in the browser. */
const CONTROLS_OVERLAY = atelier.platform === 'win32' || atelier.platform === 'linux'

export function WebAppWindow(): ReactElement {
  const [snapshot, setSnapshot] = useState<TabsSnapshot>(atelier.initial.tabs)
  const [settings, setSettings] = useState<SettingsView>(atelier.initial.settings)
  const [fullScreen, setFullScreen] = useState(atelier.initial.window.fullScreen || atelier.initial.window.pageFullScreen)
  const [app, setApp] = useState<WebApp | null>(null)
  const slot = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const load = (): void => void Promise.resolve(call('webApps', 'current')).then(setApp, () => undefined)
    load()
    const offs = [
      atelier.tabs.onChanged(setSnapshot),
      atelier.onAppEvent((event) => {
        if (event.type === 'settings') setSettings(event.view)
        else if (event.type === 'window') setFullScreen(event.state.fullScreen || event.state.pageFullScreen)
        else if (event.type === 'web-apps') load()
      }),
    ]
    return () => offs.forEach((off) => off())
  }, [])

  useLayoutEffect(() => {
    applyMotionSetting(settings.reduceMotion)
    applyProfileHue(settings.profileHue)
  }, [settings.reduceMotion, settings.profileHue])

  // The bar leaves room for the window controls drawn over it.
  useLayoutEffect(() => {
    if (!CONTROLS_OVERLAY) return
    document.documentElement.dataset.windowControls = 'overlay'
    return () => {
      delete document.documentElement.dataset.windowControls
    }
  }, [])

  // Main puts the page where the slot is.
  useLayoutEffect(() => {
    const report = (): void => {
      const r = slot.current?.getBoundingClientRect()
      if (r) atelier.layout.setLayout({ primary: { x: Math.max(0, r.left), y: Math.max(0, r.top), width: r.width, height: r.height }, secondary: null, peek: null, radius: 0 })
    }
    report()
    const observer = new ResizeObserver(report)
    if (slot.current) observer.observe(slot.current)
    window.addEventListener('resize', report)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', report)
    }
  }, [fullScreen])

  const tab = snapshot.tabs.find((x) => x.id === snapshot.activeId) ?? null
  const name = app?.name ?? tab?.title ?? ''
  const outside = app && tab ? hostOutsideApp(tab.url, app.url) : null

  const more = async (anchor: HTMLElement): Promise<void> => {
    const id = await showMenu(
      [
        { id: 'browser', label: t('platform.webApps.window.openInBrowser') },
        { id: 'copy', label: t('platform.webApps.window.copyLink'), enabled: Boolean(tab?.url) },
      ],
      anchor,
    )
    if (id === 'browser') void Promise.resolve(call('webApps', 'openInBrowser')).catch(() => undefined)
    else if (id === 'copy' && tab && (await copyText(tab.url))) toast.show({ message: t('tabs.toast.linkCopied') })
  }

  return (
    <div className={cx('webapp', `webapp--${settings.layout}`, fullScreen && 'webapp--full', atelier.platform === 'darwin' && 'webapp--mac')}>
      {!fullScreen && (
        <header className="webapp-bar" data-loading={tab?.loading || undefined}>
          <div className="webapp-bar__nav">
            <IconButton label={t('core.toolbar.back')} shortcut="CmdOrCtrl+[" icon={<ArrowLeft />} disabled={!tab?.canGoBack} onClick={() => tab && void atelier.nav.back(tab.id)} />
            {tab?.canGoForward && <IconButton label={t('core.toolbar.forward')} shortcut="CmdOrCtrl+]" icon={<ArrowRight />} onClick={() => void atelier.nav.forward(tab.id)} />}
            {tab?.loading ? (
              <IconButton label={t('core.toolbar.stopLoading')} shortcut="Escape" icon={<X />} onClick={() => void atelier.nav.stop(tab.id)} />
            ) : (
              <IconButton label={t('core.toolbar.reload')} shortcut="CmdOrCtrl+R" icon={<RotateCw />} disabled={!tab} onClick={(e) => tab && void atelier.nav.reload(tab.id, e.shiftKey)} />
            )}
          </div>
          <div className="webapp-bar__app">
            <span className="webapp-bar__icon" aria-hidden="true">
              <WebAppIcon name={name || '·'} icon={app?.icon ?? tab?.favicon ?? null} />
            </span>
            <span className="webapp-bar__name">{name}</span>
            {outside && (
              <span className="webapp-bar__host" title={t('platform.webApps.window.offSite', { host: outside, name })}>
                {tab?.url.startsWith('https:') && <Lock aria-hidden />}
                <span>{outside}</span>
              </span>
            )}
          </div>
          <div className="webapp-bar__end">
            <IconButton label={t('platform.webApps.window.more', { name })} icon={<MoreHorizontal />} aria-haspopup="menu" onClick={(e) => void more(e.currentTarget)} />
          </div>
        </header>
      )}
      <main className="webapp-page">
        <div className="webapp-page__slot" ref={slot}>
          {tab && showsPageError(tab) && (
            <ErrorBoundary key={tab.id} what={t('core.app.thisErrorPage')} compact>
              <PageErrorView tab={tab} searchEngine={settings.searchEngine} />
            </ErrorBoundary>
          )}
        </div>
      </main>
      <UiHost toastPlacement="bottom-left" toastsCoverPage />
    </div>
  )
}
