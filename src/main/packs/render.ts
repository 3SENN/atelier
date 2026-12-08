/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// atelier.render (permissions.render, docs/packs.md › Rendering pages): a page
// a pack may reach, loaded in a hidden window so its scripts run, and its HTML
// handed back as it then stands, for tools that must see a page the way a
// browser does (an SEO audit checking what JavaScript adds). The window lives
// in a throwaway in-memory session of the pack's own: none of the person's
// cookies, sign-ins, storage or permissions; no pop-ups, downloads, dialogs or
// sound; and none of its requests may reach this computer or the local
// network, whatever a name resolves to. Two pages load at a time.

import { BrowserWindow, session, type Session } from 'electron'
import { PACK_RENDER_LIMITS, publicHostProblem } from '@shared/packs'
import type { PackRenderResult } from './bridge'
import { isPublicAddress } from './siteFetch'

/** The world the HTML is read from, out of the page's reach. */
const RENDER_WORLD = 1264

const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36'

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export class PackRenderer {
  #active = 0
  readonly #queue: Array<() => void> = []
  readonly #sessions = new Map<string, Session>()
  readonly #users = new Map<string, number>()

  /** The pack's render session, set up once: everything refused but loading public pages. */
  #session(packId: string): Session {
    let ses = this.#sessions.get(packId)
    if (ses) return ses
    ses = session.fromPartition(`pack-render:${packId}`, { cache: false })
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    ses.setPermissionCheckHandler(() => false)
    ses.setDevicePermissionHandler(() => false)
    ses.on('will-download', (event) => event.preventDefault())
    // A browser's own user agent, without the app's name in it.
    ses.setUserAgent(ses.getUserAgent().replace(/\s+Electron\/\S+/i, '').replace(/\s+atelier\/\S+/i, ''))
    const known = new Map<string, boolean>()
    const allowed = async (raw: string): Promise<boolean> => {
      let url: URL
      try {
        url = new URL(raw)
      } catch {
        return false
      }
      if (url.protocol === 'data:' || url.protocol === 'blob:' || raw === 'about:blank') return true
      if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) || url.username || url.password) return false
      const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
      const cached = known.get(host)
      if (cached !== undefined) return cached
      let ok: boolean
      if (/^[\d.]+$/.test(host) || host.includes(':')) ok = isPublicAddress(host)
      else if (publicHostProblem(host) !== null) ok = false
      else {
        const resolved = await ses.resolveHost(host).catch(() => null)
        ok = resolved !== null && resolved.endpoints.length > 0 && resolved.endpoints.every((e) => isPublicAddress(e.address))
      }
      if (known.size > 2_000) known.clear()
      known.set(host, ok)
      return ok
    }
    ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
      void allowed(details.url).then((ok) => callback({ cancel: !ok }))
    })
    this.#sessions.set(packId, ses)
    return ses
  }

  async #slot(): Promise<() => void> {
    if (this.#active >= PACK_RENDER_LIMITS.concurrent) {
      if (this.#queue.length >= PACK_RENDER_LIMITS.queue) throw new Error('Too many pages are being rendered. Try again in a moment.')
      await new Promise<void>((resolve) => this.#queue.push(resolve))
    }
    this.#active++
    return () => {
      this.#active--
      this.#queue.shift()?.()
    }
  }

  /** Loads one page and reads it; refuses addresses that aren't public web pages. */
  async render(packId: string, url: string, options: { timeout?: number; device?: 'desktop' | 'mobile' }): Promise<PackRenderResult> {
    const release = await this.#slot()
    const ses = this.#session(packId)
    this.#users.set(packId, (this.#users.get(packId) ?? 0) + 1)
    const started = Date.now()
    const mobile = options.device === 'mobile'
    const win = new BrowserWindow({
      show: false,
      width: mobile ? 412 : 1366,
      height: mobile ? 915 : 900,
      webPreferences: { session: ses, offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, javascript: true, images: false, spellcheck: false, disableDialogs: true, backgroundThrottling: false, autoplayPolicy: 'document-user-activation-required' },
    })
    const wc = win.webContents
    wc.setAudioMuted(true)
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    if (mobile) wc.setUserAgent(MOBILE_UA)
    let status = 0
    wc.on('did-navigate', (_event, _url, code) => {
      status = code
    })
    try {
      const timeout = Math.min(options.timeout ?? PACK_RENDER_LIMITS.timeoutMs, PACK_RENDER_LIMITS.maxTimeoutMs)
      const loaded = win.loadURL(url).then(
        () => null,
        (err: unknown) => (err instanceof Error ? err.message : String(err)),
      )
      const failed = await Promise.race([loaded, wait(timeout).then(() => 'timeout' as const)])
      if (failed === 'timeout') {
        // A page that never finishes (a stream, a slow ad) is read as it stands, if anything came.
        if (!wc.getURL() || wc.getURL() === 'about:blank') throw new Error('The page didn’t load in time.')
        wc.stop()
      } else if (failed && status === 0) throw new Error(`The page couldn’t be loaded (${failed.replace(/^.*(ERR_[A-Z_]+).*$/s, '$1')}).`)
      else await wait(PACK_RENDER_LIMITS.settleMs)
      const result = await wc.executeJavaScriptInIsolatedWorld(RENDER_WORLD, [{ code: 'document.documentElement ? document.documentElement.outerHTML : ""' }])
      let html = typeof result === 'string' ? result : ''
      if (Buffer.byteLength(html) > PACK_RENDER_LIMITS.htmlBytes) html = Buffer.from(html).subarray(0, PACK_RENDER_LIMITS.htmlBytes).toString('utf8')
      return { url: wc.getURL(), status, title: wc.getTitle().slice(0, 500), html, ms: Date.now() - started }
    } finally {
      if (!win.isDestroyed()) win.destroy()
      const left = (this.#users.get(packId) ?? 1) - 1
      this.#users.set(packId, left)
      // Nothing one page left behind (cookies, storage, cache) is there for the next.
      if (left === 0) await ses.clearStorageData().catch(() => undefined)
      release()
    }
  }

  dispose(): void {
    for (const ses of this.#sessions.values()) void ses.clearStorageData().catch(() => undefined)
    this.#sessions.clear()
  }
}
