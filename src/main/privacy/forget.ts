/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { siteOfHost } from '@shared/domains'

// PV-18: "Forget me when I close this site", as in Brave. For a site the
// person marked (site info, or the list in Settings › Privacy), the cookies
// and site storage of that whole site go once no tab in that window's
// session shows it any more: closed, navigated away, or its window closed.
// FORGET_DELAY_MS waits first (Brave keeps a closed site's storage 30 s), so
// a reload, a quick return or a tab moving to another window loses nothing;
// the check is made again when the time is up. A sleeping tab still counts
// as showing its site, one that starts asleep too (Undo, a restored window).
// Sites left open at quit that no restored tab shows are cleared shortly
// after the next start (sweep), as Brave does. Private windows forget
// everything anyway.

export const FORGET_DELAY_MS = 30_000
/** The sweep after start waits until restored tabs have shown their sites. */
export const FORGET_SWEEP_MS = 15_000

export interface ForgetDeps {
  /** Whether the site is marked in this session's profile. */
  forgets(session: object, site: string): boolean
  /** Told of each origin a marked site uses, so a clear after a restart still reaches it (kept with the profile). */
  remember?(session: object, site: string, origin: string): void
  /** Clears the site's cookies and storage; `origins` are the ones seen while it was open. */
  clear(session: object, site: string, origins: string[]): Promise<void>
  delayMs?: number
}

interface SessionState {
  /** Tab id → the site it shows. */
  tabs: Map<string, string>
  /** Site → the origins seen on it while open (www., subdomains, http and https). */
  origins: Map<string, Set<string>>
  timers: Map<string, ReturnType<typeof setTimeout>>
}

/** The site and origin of a web address; null for anything else (atelier:// pages, about:blank, files). */
export function siteAndOrigin(url: string): { site: string; origin: string } | null {
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    const site = siteOfHost(u.hostname)
    return site ? { site, origin: u.origin } : null
  } catch {
    return null
  }
}

export class SiteForgetter {
  readonly #deps: ForgetDeps
  readonly #sessions = new WeakMap<object, SessionState>()

  constructor(deps: ForgetDeps) {
    this.#deps = deps
  }

  #state(session: object): SessionState {
    let s = this.#sessions.get(session)
    if (!s) {
      s = { tabs: new Map(), origins: new Map(), timers: new Map() }
      this.#sessions.set(session, s)
    }
    return s
  }

  /** A tab now shows `url` (a navigation, or a tab arriving from another window). `keep`: a blank page that isn't a navigation away (a waking tab's new view). */
  shown(session: object, tabId: string, url: string, opts: { keep?: boolean } = {}): void {
    const s = this.#state(session)
    const at = siteAndOrigin(url)
    if (!at && opts.keep) return
    const before = s.tabs.get(tabId)
    if (at) {
      s.tabs.set(tabId, at.site)
      let seen = s.origins.get(at.site)
      if (!seen) s.origins.set(at.site, (seen = new Set()))
      if (!seen.has(at.origin)) {
        seen.add(at.origin)
        if (this.#deps.forgets(session, at.site)) this.#deps.remember?.(session, at.site, at.origin)
      }
      this.#cancel(s, at.site)
    } else {
      s.tabs.delete(tabId)
    }
    if (before && before !== at?.site) this.#check(session, before)
  }

  /** A tab closed (or left for another window, which shows it again at once). */
  closed(session: object, tabId: string): void {
    const s = this.#state(session)
    const site = s.tabs.get(tabId)
    s.tabs.delete(tabId)
    if (site) this.#check(session, site)
  }

  /** The origins seen on a site in this session while it was open (to record when it is marked mid-visit). */
  seenOrigins(session: object, site: string): string[] {
    return [...(this.#state(session).origins.get(site) ?? [])]
  }

  /** Whether a clear is waiting for the site (tests and site info). */
  pending(session: object, site: string): boolean {
    return this.#state(session).timers.has(site)
  }

  #open(s: SessionState, site: string): boolean {
    for (const shown of s.tabs.values()) if (shown === site) return true
    return false
  }

  #cancel(s: SessionState, site: string): void {
    const timer = s.timers.get(site)
    if (timer) clearTimeout(timer)
    s.timers.delete(site)
  }

  #check(session: object, site: string): void {
    const s = this.#state(session)
    if (this.#open(s, site) || s.timers.has(site) || !this.#deps.forgets(session, site)) return
    const timer = setTimeout(() => {
      s.timers.delete(site)
      if (this.#open(s, site) || !this.#deps.forgets(session, site)) return
      const origins = [...(s.origins.get(site) ?? [])]
      s.origins.delete(site)
      void this.#deps.clear(session, site, origins).catch(() => undefined)
    }, this.#deps.delayMs ?? FORGET_DELAY_MS)
    timer.unref?.()
    s.timers.set(site, timer)
  }

  /** After a start: clears the marked sites no tab shows (left open at the last quit). */
  async sweep(session: object, sites: readonly string[]): Promise<void> {
    const s = this.#state(session)
    for (const site of sites) if (!this.#open(s, site)) await this.#deps.clear(session, site, []).catch(() => undefined)
  }
}

/** Every origin worth clearing for a site: those seen, and the site's own and its www. host over https and http. */
export function originsToClear(site: string, seen: readonly string[]): string[] {
  return [...new Set([...seen, `https://${site}`, `https://www.${site}`, `http://${site}`, `http://www.${site}`])]
}
