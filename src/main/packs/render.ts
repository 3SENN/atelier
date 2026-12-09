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
// sound. Every connection it makes goes through a proxy of Atelier's own
// (publicProxy.ts) that looks each name up as the connection opens and refuses
// this computer and the local network, so no name that changes its answer gets
// a page (or the pack) in. Two pages load at a time.

import { isIP } from 'node:net'
import { BrowserWindow, session, type Session } from 'electron'
import { PACK_RENDER_LIMITS, publicHostProblem } from '@shared/packs'
import type { PackRenderResult } from './bridge'
import { startPublicProxy, type PublicProxy } from './publicProxy'
import { isPublicAddress, PrivateAddressError } from './siteFetch'

/** The world the HTML is read from, out of the page's reach. */
const RENDER_WORLD = 1264

const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36'

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * Whether a render page may ask for an address at all: http(s) or ws(s) to a
 * public name or address, data:, blob: and about:blank. Where a name points is
 * the proxy's to check, as each connection opens.
 */
export function renderRequestAllowed(raw: string): boolean {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.protocol === 'data:' || url.protocol === 'blob:' || raw === 'about:blank') return true
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) || url.username || url.password) return false
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (isIP(host)) return isPublicAddress(host)
  return publicHostProblem(host) === null
}

export class PackRenderer {
  #active = 0
  readonly #queue: Array<() => void> = []
  readonly #sessions = new Map<string, Promise<Session>>()
  readonly #users = new Map<string, number>()
  #proxy: Promise<PublicProxy> | null = null
  /** Names and addresses the proxy refused lately, so a page that couldn't load says why. */
  readonly #refused = new Map<string, number>()

  #publicProxy(): Promise<PublicProxy> {
    this.#proxy ??= startPublicProxy({
      onRefused: (host) => {
        if (this.#refused.size > 500) this.#refused.clear()
        this.#refused.set(host, Date.now())
      },
    }).catch((err: unknown) => {
      this.#proxy = null
      throw err
    })
    return this.#proxy
  }

  /** The pack's render session, set up once: everything refused but loading public pages, every connection through the proxy. */
  #session(packId: string): Promise<Session> {
    let ready = this.#sessions.get(packId)
    if (ready) return ready
    ready = this.#setUp(packId).catch((err: unknown) => {
      this.#sessions.delete(packId)
      throw err
    })
    this.#sessions.set(packId, ready)
    return ready
  }

  async #setUp(packId: string): Promise<Session> {
    const proxy = await this.#publicProxy()
    const ses = session.fromPartition(`pack-render:${packId}`, { cache: false })
    // SOCKS5 hands the name to the proxy, which looks it up as it connects; nothing skips it, this computer included.
    await ses.setProxy({ proxyRules: `socks5://127.0.0.1:${proxy.port}`, proxyBypassRules: '<-loopback>' })
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    ses.setPermissionCheckHandler(() => false)
    ses.setDevicePermissionHandler(() => false)
    ses.on('will-download', (event) => event.preventDefault())
    // A browser's own user agent, without the app's name in it.
    ses.setUserAgent(ses.getUserAgent().replace(/\s+Electron\/\S+/i, '').replace(/\s+atelier\/\S+/i, ''))
    ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => callback({ cancel: !renderRequestAllowed(details.url) }))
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
    if (!renderRequestAllowed(url) || !/^https?:/i.test(url)) throw new Error('A pack renders public web pages only.')
    const release = await this.#slot()
    this.#users.set(packId, (this.#users.get(packId) ?? 0) + 1)
    let ses: Session | null = null
    let win: BrowserWindow | null = null
    try {
      ses = await this.#session(packId)
      const started = Date.now()
      const mobile = options.device === 'mobile'
      win = new BrowserWindow({
        show: false,
        width: mobile ? 412 : 1366,
        height: mobile ? 915 : 900,
        webPreferences: { session: ses, offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, javascript: true, images: false, spellcheck: false, disableDialogs: true, backgroundThrottling: false, autoplayPolicy: 'document-user-activation-required' },
      })
      const wc = win.webContents
      wc.setAudioMuted(true)
      wc.setWindowOpenHandler(() => ({ action: 'deny' }))
      // WebRTC's own way out (UDP to any address) would skip the proxy: only what goes through it.
      wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
      if (mobile) wc.setUserAgent(MOBILE_UA)
      let status = 0
      wc.on('did-navigate', (_event, _url, code) => {
        status = code
      })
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
      } else if (failed && status === 0) {
        const host = new URL(url).hostname.replace(/^\[|\]$/g, '')
        if ((this.#refused.get(host) ?? 0) >= started) throw new PrivateAddressError(host)
        throw new Error(`The page couldn’t be loaded (${failed.replace(/^.*(ERR_[A-Z_]+).*$/s, '$1')}).`)
      } else await wait(PACK_RENDER_LIMITS.settleMs)
      const result = await wc.executeJavaScriptInIsolatedWorld(RENDER_WORLD, [{ code: 'document.documentElement ? document.documentElement.outerHTML : ""' }])
      let html = typeof result === 'string' ? result : ''
      if (Buffer.byteLength(html) > PACK_RENDER_LIMITS.htmlBytes) html = Buffer.from(html).subarray(0, PACK_RENDER_LIMITS.htmlBytes).toString('utf8')
      return { url: wc.getURL(), status, title: wc.getTitle().slice(0, 500), html, ms: Date.now() - started }
    } finally {
      if (win && !win.isDestroyed()) win.destroy()
      const left = (this.#users.get(packId) ?? 1) - 1
      this.#users.set(packId, left)
      // Nothing one page left behind (cookies, storage, cache) is there for the next.
      if (left === 0 && ses) await ses.clearStorageData().catch(() => undefined)
      release()
    }
  }

  dispose(): void {
    for (const ready of this.#sessions.values()) void ready.then((ses) => ses.clearStorageData()).catch(() => undefined)
    this.#sessions.clear()
    void this.#proxy?.then((p) => p.close()).catch(() => undefined)
    this.#proxy = null
  }
}
