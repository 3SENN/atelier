/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { join } from 'node:path'
import type { Session } from 'electron'
import type { PrivacyExceptionKind, PrivacyExceptions } from '@shared/privacyPack'
import { writeAtomic } from '../settings'
import { readJson } from '../stores'
import { hostKey } from './httpsFirst'

// The privacy pack's per-site exceptions (Settings › Privacy): sites the
// person let load without HTTPS (Continue to site on the HTTPS-First page),
// sites where cookie banners are left alone, and sites forgotten when their
// last tab closes (PV-18, by registrable domain; privacy/forget.ts). One file per profile,
// privacy-exceptions.json beside sites.json; a private window keeps its own
// in memory and forgets them when it closes.

const FILE = 'privacy-exceptions.json'
const KINDS: readonly PrivacyExceptionKind[] = ['https', 'cookieBanners', 'forget']
/** Enough for anyone's real list; a runaway caller can't grow the file without bound. */
export const MAX_EXCEPTIONS = 2000
/** Origins kept per forgotten site (PV-18): a site rarely uses more, and the cap keeps the file small. */
export const MAX_FORGET_ORIGINS = 64

/** An origin as Chromium keys site storage: http(s), with its port when it has one. */
function validOrigin(origin: string): string | null {
  try {
    const u = new URL(origin)
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin === origin ? origin : null
  } catch {
    return null
  }
}

/** A host the lists accept: a hostname or IP literal, nothing with a path or a scheme. */
export function validHost(host: string): string | null {
  const h = hostKey(host.trim())
  if (!h || h.length > 253 || !/^[a-z0-9.:_-]+$/.test(h)) return null
  return h
}

export class PrivacyExceptionStore {
  /** Null keeps everything in memory (private windows). */
  readonly file: string | null
  readonly #lists: Record<PrivacyExceptionKind, Set<string>> = { https: new Set(), cookieBanners: new Set(), forget: new Set() }
  /** PV-18: the origins each forgotten site used, so a clear after a restart reaches its subdomains' storage too. */
  readonly #forgetOrigins = new Map<string, Set<string>>()

  constructor(file: string | null) {
    this.file = file
    if (!file) return
    const raw = readJson(file) as (Partial<Record<PrivacyExceptionKind, unknown>> & { forgetOrigins?: unknown }) | undefined
    for (const kind of KINDS) {
      const list = raw?.[kind]
      if (!Array.isArray(list)) continue
      for (const item of list.slice(0, MAX_EXCEPTIONS)) {
        const host = typeof item === 'string' ? validHost(item) : null
        if (host) this.#lists[kind].add(host)
      }
    }
    const origins = raw?.forgetOrigins
    if (origins && typeof origins === 'object' && !Array.isArray(origins)) {
      for (const [site, list] of Object.entries(origins as Record<string, unknown>)) {
        const key = validHost(site)
        if (!key || !this.#lists.forget.has(key) || !Array.isArray(list)) continue
        const kept = list.map((o) => (typeof o === 'string' ? validOrigin(o) : null)).filter((o): o is string => o !== null).slice(0, MAX_FORGET_ORIGINS)
        if (kept.length) this.#forgetOrigins.set(key, new Set(kept))
      }
    }
  }

  /** PV-18: notes an origin a forgotten site used (once; only for a site that is forgotten). */
  noteForgetOrigin(site: string, origin: string): void {
    const key = validHost(site)
    const o = validOrigin(origin)
    if (!key || !o || !this.#lists.forget.has(key)) return
    const set = this.#forgetOrigins.get(key) ?? new Set<string>()
    if (set.has(o) || set.size >= MAX_FORGET_ORIGINS) return
    set.add(o)
    this.#forgetOrigins.set(key, set)
    this.#save()
  }

  /** The origins a forgotten site used since it was last cleared. */
  forgetOriginsOf(site: string): string[] {
    const key = validHost(site)
    return key ? [...(this.#forgetOrigins.get(key) ?? [])] : []
  }

  /** After a clear: the site has no storage left to remember. */
  clearForgetOrigins(site: string): void {
    const key = validHost(site)
    if (key && this.#forgetOrigins.delete(key)) this.#save()
  }

  has(kind: PrivacyExceptionKind, host: string): boolean {
    const h = validHost(host)
    return h !== null && this.#lists[kind].has(h)
  }

  /** Adds or removes a host; returns whether anything changed. */
  set(kind: PrivacyExceptionKind, host: string, on: boolean): boolean {
    const h = validHost(host)
    if (!h) return false
    const list = this.#lists[kind]
    if (on === list.has(h)) return false
    if (on) {
      if (list.size >= MAX_EXCEPTIONS) return false
      list.add(h)
    } else {
      list.delete(h)
      if (kind === 'forget') this.#forgetOrigins.delete(h)
    }
    this.#save()
    return true
  }

  list(): PrivacyExceptions {
    return { https: [...this.#lists.https].sort(), cookieBanners: [...this.#lists.cookieBanners].sort(), forget: [...this.#lists.forget].sort() }
  }

  #save(): void {
    if (!this.file) return
    const forgetOrigins = Object.fromEntries([...this.#forgetOrigins].map(([site, set]) => [site, [...set]]))
    writeAtomic(this.file, JSON.stringify({ version: 1, ...this.list(), forgetOrigins }, null, 2))
  }
}

const stores = new WeakMap<Session, PrivacyExceptionStore>()
let fallback: PrivacyExceptionStore | null = null

export const privacyExceptions = {
  /** Binds a session to its profile's file, or to memory for a private window. */
  attach(session: Session, opts: { private: boolean; dataDir: string }): PrivacyExceptionStore {
    const existing = stores.get(session)
    if (existing) return existing
    const store = new PrivacyExceptionStore(opts.private ? null : join(opts.dataDir, FILE))
    stores.set(session, store)
    if (!opts.private && !fallback) fallback = store
    return store
  },
  /** The session's store (the default profile's when it was never attached). */
  storeFor(session: Session | null | undefined): PrivacyExceptionStore | null {
    return (session && stores.get(session)) || fallback
  },
}
