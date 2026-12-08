/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Connections (docs/studio.md › Connections): a pack is a frontend, and its
// manifest names the servers it needs without saying where they are. The
// person, or their organisation, fills each one with an address on this
// computer, their network, the internet, or another pack's server, and sets
// how far the pack may reach at all. This module holds what main and the
// chrome share: the shapes, where an address is, and the reach rules.

/** 1 to 32 lowercase letters, digits and dashes. */
export const PACK_CONNECTION_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/
/** What a server speaks, such as `orders-api` or `ollama`: lowercase, digits, dots and dashes. */
export const PACK_CONNECTION_KIND_PATTERN = /^[a-z0-9][a-z0-9.-]{0,63}$/

export const PACK_CONNECTION_LIMITS = {
  connections: 10,
  nameChars: 80,
  descriptionChars: 300,
  urlChars: 2_048,
  /** Kinds one pack's server may serve. */
  serves: 10,
  /** A test waits this long for an answer. */
  testMs: 5_000,
  /** A name is looked up again after this long. */
  resolveTtlMs: 60_000,
  /** A name that didn't resolve is tried again sooner. */
  failedTtlMs: 15_000,
} as const

/** A server a pack needs, as its manifest names it. */
export interface PackConnectionSpec {
  id: string
  name: string
  description?: string
  /** What the server speaks, so a pack that serves that kind can fill it. */
  kind?: string
  /** The app may open WebSockets to it too. */
  sockets?: boolean
  /** The app can't work without it: it opens behind the Connect sheet until it is set. */
  required?: boolean
  /** An address the author proposes; shown as a suggestion, never used until the person picks it. */
  suggest?: string
}

/** How far a pack may reach: only this computer, this computer and private networks, or anywhere it asks for. */
export type PackReach = 'local' | 'private' | 'any'
export const PACK_REACHES: readonly PackReach[] = ['local', 'private', 'any']

/** Where an address is. */
export type PackAddressClass = 'local' | 'private' | 'internet'

/** What fills a connection: an address on this computer, a private network, the internet, or another pack's server. */
export type PackConnectionVia = PackAddressClass | 'pack'

/** What `atelier.connections.get` gives a page. */
export interface PackConnectionValue {
  id: string
  url: string
  via: PackConnectionVia
  /** Set by the organisation; the person can't change it. */
  managed: boolean
}

/** Why a filled connection isn't used now. */
export type PackConnectionBlock =
  /** Its address is outside the pack's reach. */
  | 'reach'
  /** Plain http or ws to an address on the internet. */
  | 'insecure'
  /** The pack that serves it isn't running a server now. */
  | 'waiting'
  /** Its name hasn't been looked up yet. */
  | 'resolving'

/** A connection as the pack's page and the Studio show it. */
export interface PackConnectionState {
  id: string
  name: string
  description: string | null
  kind: string | null
  sockets: boolean
  required: boolean
  suggest: string | null
  /** The address that fills it, or null when nothing does. */
  url: string | null
  via: PackConnectionVia | null
  managed: boolean
  /** The pack whose server fills it (`via: 'pack'`), and its name. */
  servedBy: string | null
  servedName: string | null
  blocked: PackConnectionBlock | null
}

/** A pack's connections and reach, for its page and the Studio's Connect section. */
export interface PackConnectionsView {
  packId: string
  name: string
  draft: boolean
  connections: PackConnectionState[]
  /** What the person chose (`any` until they choose). */
  reach: PackReach
  /** The organisation's limit for this pack, or null. */
  policyReach: PackReach | null
  /** The narrower of the two: what holds. */
  effective: PackReach
  /** The hosts in its network permission (and what the person granted of its optional ones). */
  listed: string[]
  /** Those the reach leaves out, with where each is. */
  notReached: Array<{ host: string; where: PackAddressClass | null }>
}

/** A running pack server that could fill a connection of some kind. */
export interface PackServerOption {
  packId: string
  name: string
  kinds: string[]
  running: boolean
}

/** What testing an address found. */
export interface PackConnectionTest {
  ok: boolean
  /** The HTTP status when it answered. */
  status: number | null
  /** Where the address is (after looking its name up), or null when it couldn't be looked up. */
  where: PackAddressClass | null
  /** Why it didn't answer, in words. */
  error: string | null
  ms: number
}

/** The app event the chrome gets: a pack's connections changed, or a page asked the person to set one. */
export type PackConnectEvent =
  | { type: 'packConnections'; packId: string }
  | { type: 'packConnect'; packId: string; draft: boolean; connectionId: string | null; required: boolean }

// ---- where an address is ----

const RANK: Record<PackAddressClass, number> = { local: 0, private: 1, internet: 2 }

function ipv4Parts(text: string): [number, number, number, number] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text)
  if (!m) return null
  const parts = m.slice(1).map(Number) as [number, number, number, number]
  return parts.every((p) => p <= 255) ? parts : null
}

function ipv4Class([a, b]: [number, number, number, number]): PackAddressClass {
  if (a === 127 || a === 0) return 'local'
  // Private ranges, link-local, and the shared space company VPNs and overlay networks use (100.64/10).
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)) return 'private'
  return 'internet'
}

/** Where an IP address is; null for text that isn't one. */
export function addressClass(ip: string): PackAddressClass | null {
  const text = ip.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0] ?? ''
  const v4 = ipv4Parts(text)
  if (v4) return ipv4Class(v4)
  if (!text.includes(':') || !/^[0-9a-f:.]+$/.test(text)) return null
  if (text === '::1' || text === '::') return 'local'
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(text)
  if (mapped) {
    const parts = ipv4Parts(mapped[1] as string)
    return parts ? ipv4Class(parts) : null
  }
  // Unique-local (fc00::/7) and link-local (fe80::/10).
  if (/^f[cd][0-9a-f]{0,2}:/.test(text) || /^fe[89ab][0-9a-f]?:/.test(text)) return 'private'
  return 'internet'
}

/** Where a host is without looking it up: localhost and IP addresses decide by themselves; null for a name. */
export function literalHostClass(host: string): PackAddressClass | null {
  const h = host.trim().toLowerCase().replace(/\.$/, '')
  if (h === 'localhost' || h.endsWith('.localhost')) return 'local'
  return addressClass(h)
}

/** The widest of several addresses' places: a name counts as on the internet when any of its addresses is. */
export function widestClass(classes: readonly PackAddressClass[]): PackAddressClass | null {
  let out: PackAddressClass | null = null
  for (const c of classes) if (out === null || RANK[c] > RANK[out]) out = c
  return out
}

/** Whether a reach lets a pack connect to an address there. */
export function reachAllows(reach: PackReach, where: PackAddressClass): boolean {
  if (reach === 'any') return true
  if (reach === 'private') return where !== 'internet'
  return where === 'local'
}

/** The narrower of two reaches (null leaves the other). */
export function narrowerReach(a: PackReach, b: PackReach | null): PackReach {
  if (b === null) return a
  const order: Record<PackReach, number> = { local: 0, private: 1, any: 2 }
  return order[a] <= order[b] ? a : b
}

// ---- addresses ----

export type ParsedConnectionUrl =
  | { ok: true; url: string; scheme: 'http' | 'https' | 'ws' | 'wss'; host: string; port: string; literal: PackAddressClass | null }
  | { ok: false; problem: 'invalid' | 'scheme' | 'credentials' | 'ipv6' | 'query' | 'insecure' }

/**
 * An address the person typed (or the organisation set) as a connection's
 * base: http, https, ws or wss, no user name or password, no query or
 * fragment, without its trailing slash. Without a scheme it gets http on this
 * computer or a private address, https anywhere else. Plain http and ws only
 * reach this computer or a private network; for a name that is checked when it
 * is looked up.
 */
export function parseConnectionUrl(text: string): ParsedConnectionUrl {
  let raw = text.trim()
  if (raw.length === 0 || raw.length > PACK_CONNECTION_LIMITS.urlChars) return { ok: false, problem: 'invalid' }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    const host = (/^([^/:?#]+)/.exec(raw)?.[1] ?? '').toLowerCase()
    raw = `${literalHostClass(host) && literalHostClass(host) !== 'internet' ? 'http' : 'https'}://${raw}`
  }
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return { ok: false, problem: 'invalid' }
  }
  const scheme = u.protocol.slice(0, -1)
  if (scheme !== 'http' && scheme !== 'https' && scheme !== 'ws' && scheme !== 'wss') return { ok: false, problem: 'scheme' }
  if (u.username || u.password) return { ok: false, problem: 'credentials' }
  if (u.search || u.hash) return { ok: false, problem: 'query' }
  if (u.hostname.startsWith('[')) return { ok: false, problem: 'ipv6' }
  if (!u.hostname) return { ok: false, problem: 'invalid' }
  const literal = literalHostClass(u.hostname)
  if ((scheme === 'http' || scheme === 'ws') && literal === 'internet') return { ok: false, problem: 'insecure' }
  const path = u.pathname.replace(/\/+$/, '')
  return { ok: true, url: `${scheme}://${u.host}${path}`, scheme, host: u.hostname.toLowerCase(), port: u.port, literal }
}

/** An address's origin as `scheme://host[:port]` (the default port left out), or null. */
export function originOf(url: string): string | null {
  try {
    const u = new URL(url)
    if (!u.host) return null
    return `${u.protocol}//${u.host}`.toLowerCase()
  } catch {
    return null
  }
}

/**
 * The origins a connection lets an app reach: its address's own, and with
 * `sockets` the WebSocket twin (ws for http, wss for https) or the HTTP one
 * (a ws address's handshake page). These sit in a pack's network lists next to
 * its hosts; an entry with `://` is an exact origin.
 */
export function connectionOrigins(url: string, sockets: boolean): string[] {
  const origin = originOf(url)
  if (!origin) return []
  const twin: Record<string, string> = { 'http:': 'ws:', 'https:': 'wss:', 'ws:': 'http:', 'wss:': 'https:' }
  const scheme = origin.slice(0, origin.indexOf('//'))
  const other = `${twin[scheme] ?? scheme}${origin.slice(origin.indexOf('//'))}`
  return [origin, ...(sockets ? [other] : [])]
}

/** Whether a network list entry is an exact origin (a connection's) rather than a host pattern. */
export function isOriginEntry(entry: string): boolean {
  return entry.includes('://')
}

/** Whether an address is on one of a list's exact origins. */
export function originListed(entries: readonly string[], url: string): boolean {
  const origin = originOf(url)
  return origin !== null && entries.some((e) => isOriginEntry(e) && e === origin)
}

/** The host of a network list entry: the host pattern itself, or an origin's host name. */
export function entryHost(entry: string): string {
  if (!isOriginEntry(entry)) return entry
  try {
    return new URL(entry).hostname.toLowerCase()
  } catch {
    return entry
  }
}

/** What the chrome may ask about connections (the pack's page, the Studio's Connect section, the Connect sheet). */
export interface PackConnectionServices {
  packConnections: {
    /** A pack's connections and reach: its draft's (`draft`) or its installed version's. */
    view(packId: string, draft: boolean): PackConnectionsView
    /** Points a connection at an address, or at a pack's server; null clears it. */
    set(packId: string, draft: boolean, connectionId: string, choice: { url: string } | { pack: string } | null): PackConnectionsView
    setReach(packId: string, draft: boolean, reach: PackReach): PackConnectionsView
    /** Sends one request to an address: whether it answered, and how. */
    test(url: string): Promise<PackConnectionTest>
    /** Installed packs whose server fills connections of a kind. */
    servers(kind: string | null): PackServerOption[]
    /** The Connect sheet closed (an app waiting in setUp hears). */
    closed(packId: string): void
  }
}
