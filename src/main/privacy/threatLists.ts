/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { THREAT_LISTS, type ThreatListId, type ThreatListStatus } from '@shared/privacyPack'
import { hostListed } from '@shared/safety'
import { log } from '../log'

// PV-14: dangerous sites, from lists kept on this computer. Brave asks Google
// Safe Browsing through its own proxy; Atelier has no server of its own, so it
// keeps malware-filter's two hosts lists (the ones uBlock Origin offers:
// URLhaus's malware hosts, and phishing hosts from OpenPhish, PhishTank and
// IPThreat), downloaded from the project and its mirrors every 12 hours, as
// often as they are made. Every check happens here, so no site you visit is
// sent anywhere. A listed page gets the dangerous-site interstitial
// (safety.ts) and a listed download is marked dangerous. A download that
// isn't a hosts list, or would empty a list, never replaces the copy in use.

export const THREAT_MAX_AGE_MS = 12 * 60 * 60 * 1000
export const THREAT_CHECK_MS = 60 * 60 * 1000
export const THREAT_FIRST_CHECK_MS = 15_000
export const THREAT_LIST_MAX_BYTES = 8 * 1024 * 1024

/** The hosts in a hosts file (`0.0.0.0 host`, `127.0.0.1 host` or a bare host per line); comments and the null hosts themselves are skipped. */
export function parseHostsFile(text: string): Set<string> {
  const hosts = new Set<string>()
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim().toLowerCase()
    if (!line) continue
    const parts = line.split(/\s+/)
    const host = (parts.length > 1 ? parts[1] : parts[0])?.replace(/\.$/, '') ?? ''
    if (/^[a-z0-9.-]+$/.test(host) && host.includes('.') && host !== '0.0.0.0' && host !== '127.0.0.1') hosts.add(host)
  }
  return hosts
}

/** A download that can stand in for a list: a hosts file, not a web page, within the size limit. */
export function looksLikeHostsList(text: string): boolean {
  return text.length > 0 && text.length <= THREAT_LIST_MAX_BYTES && !/^\s*</.test(text) && /^(0\.0\.0\.0|127\.0\.0\.1)\s+\S+/m.test(text)
}

export interface ThreatListsDeps {
  dir: string
  fetchText(url: string): Promise<string>
  /** The switch (Settings › Privacy › Warn about dangerous sites): off, nothing is fetched or checked. */
  enabled(): boolean
  now?(): number
  offline?: boolean
}

interface Entry {
  hosts: Set<string>
  updatedAt: number | null
  state: ThreatListStatus['state']
}

export class ThreatLists {
  readonly #deps: ThreatListsDeps
  readonly #now: () => number
  readonly #entries = new Map<ThreatListId, Entry>()
  #read: Promise<void> | null = null
  #running: Promise<ThreatListStatus[]> | null = null
  #timers: ReturnType<typeof setTimeout>[] = []

  constructor(deps: ThreatListsDeps) {
    this.#deps = deps
    this.#now = deps.now ?? Date.now
    for (const l of THREAT_LISTS) this.#entries.set(l.id, { hosts: new Set(), updatedAt: null, state: 'idle' })
  }

  /** Reads the copies on disk now (so the lists work offline from the first page), then checks for new ones. */
  start(): void {
    void this.load()
    const first = setTimeout(() => void this.ensure(), THREAT_FIRST_CHECK_MS)
    const every = setInterval(() => void this.ensure(), THREAT_CHECK_MS)
    first.unref?.()
    every.unref?.()
    this.#timers.push(first, every)
  }

  stop(): void {
    for (const t of this.#timers.splice(0)) clearTimeout(t)
  }

  #file(id: ThreatListId): string {
    return join(this.#deps.dir, `${id}.txt`)
  }

  load(): Promise<void> {
    this.#read ??= Promise.all(
      THREAT_LISTS.map(async (l) => {
        try {
          const [text, info] = await Promise.all([readFile(this.#file(l.id), 'utf8'), stat(this.#file(l.id))])
          if (!looksLikeHostsList(text)) return
          const e = this.#entries.get(l.id)
          if (e && e.updatedAt === null) {
            e.hosts = parseHostsFile(text)
            e.updatedAt = info.mtimeMs
          }
        } catch {
          // Not downloaded yet.
        }
      }),
    ).then(() => undefined)
    return this.#read
  }

  /** Downloads the lists that are 12 hours old (or missing), while the switch is on. */
  async ensure(): Promise<ThreatListStatus[]> {
    await this.load()
    if (this.#deps.offline || !this.#deps.enabled()) return this.status()
    const stale = THREAT_LISTS.filter((l) => {
      const at = this.#entries.get(l.id)?.updatedAt ?? null
      return at === null || this.#now() - at >= THREAT_MAX_AGE_MS
    })
    if (stale.length === 0) return this.status()
    return this.#download(stale.map((l) => l.id))
  }

  /** Downloads every list again now. */
  update(): Promise<ThreatListStatus[]> {
    return this.#download(THREAT_LISTS.map((l) => l.id))
  }

  #download(ids: ThreatListId[]): Promise<ThreatListStatus[]> {
    if (this.#deps.offline) return Promise.resolve(this.status())
    this.#running ??= Promise.all(ids.map((id) => this.#downloadOne(id)))
      .then(() => this.status())
      .finally(() => {
        this.#running = null
      })
    return this.#running
  }

  async #downloadOne(id: ThreatListId): Promise<void> {
    const info = THREAT_LISTS.find((l) => l.id === id)
    const e = this.#entries.get(id)
    if (!info || !e) return
    e.state = 'updating'
    for (const url of info.urls) {
      try {
        const text = await this.#deps.fetchText(url)
        if (!looksLikeHostsList(text)) throw new Error('not a hosts list')
        const hosts = parseHostsFile(text)
        // A list that suddenly lost almost everything was cut short somewhere: keep the copy in use.
        if (hosts.size === 0 || (e.hosts.size > 100 && hosts.size < e.hosts.size / 4)) throw new Error(`only ${hosts.size} hosts`)
        await mkdir(this.#deps.dir, { recursive: true })
        await writeFile(this.#file(id), text)
        e.hosts = hosts
        e.updatedAt = this.#now()
        e.state = 'idle'
        return
      } catch (err) {
        log.debug('safety', 'A dangerous-site list mirror failed', { list: id, url, error: err instanceof Error ? err.message : String(err) })
      }
    }
    e.state = 'failed'
    log.warn('safety', 'The dangerous-site list could not be updated; the copy in use stays', { list: id })
  }

  /** Whether a host, or a domain it belongs to, is on a list (always false with the switch off). */
  has(host: string): boolean {
    if (!this.#deps.enabled()) return false
    for (const e of this.#entries.values()) if (e.hosts.size > 0 && hostListed(e.hosts, host)) return true
    return false
  }

  status(): ThreatListStatus[] {
    return THREAT_LISTS.map((l) => {
      const e = this.#entries.get(l.id)
      return { id: l.id, hosts: e?.hosts.size ?? 0, updatedAt: e?.updatedAt ?? null, state: e?.state ?? 'idle' }
    })
  }
}
