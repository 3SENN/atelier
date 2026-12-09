/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Connections (docs/studio.md › Connections): where each pack's servers are,
// and how far each pack may reach. Three parts, none of them Electron, so all
// of it is unit-tested:
//   PackConnectionStore  the person's choices, in <packs>/connections.json
//   ReachResolver        where a name is, looked up and kept for a minute
//   connectionStates…    what fills each connection now, and what the reach lets through
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { PACK_ID_PATTERN } from '@shared/packs'
import {
  PACK_CONNECTION_ID_PATTERN,
  PACK_CONNECTION_LIMITS,
  PACK_REACHES,
  addressClass,
  connectionOrigins,
  entryHost,
  literalHostClass,
  parseConnectionUrl,
  reachAllows,
  widestClass,
  type PackAddressClass,
  type PackConnectionSpec,
  type PackConnectionState,
  type PackConnectionValue,
  type PackReach,
} from '@shared/packConnections'

// ---- the person's choices ----

/** What the person set for one connection: an address, or another pack's server (its address comes from that pack while it runs). */
export type ConnectionChoice = { url: string } | { pack: string }

interface StoredPack {
  reach?: PackReach
  values: Record<string, ConnectionChoice>
}

const choiceSchema = z.union([z.object({ url: z.string().max(PACK_CONNECTION_LIMITS.urlChars) }).strict(), z.object({ pack: z.string().regex(PACK_ID_PATTERN) }).strict()])
const fileSchema = z.object({
  version: z.literal(1),
  packs: z.record(
    z.string().regex(PACK_ID_PATTERN),
    z.object({ reach: z.enum(PACK_REACHES as [PackReach, ...PackReach[]]).optional(), values: z.record(z.string().regex(PACK_CONNECTION_ID_PATTERN), choiceSchema).default({}) }),
  ),
})

/**
 * The person's connections and reach for each pack, by pack id: a draft and
 * its installed version share them, so what was set while building it holds
 * once it is installed. A pack's go when it is removed.
 */
export class PackConnectionStore extends EventEmitter<{ changed: [string] }> {
  readonly #file: string
  #packs: Record<string, StoredPack> = {}

  constructor(file: string) {
    super()
    this.#file = file
    try {
      if (existsSync(file)) {
        const parsed = fileSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')))
        if (parsed.success) this.#packs = parsed.data.packs
      }
    } catch {
      // A file that can't be read starts over: nothing is reached that the person didn't set again.
    }
  }

  reach(packId: string): PackReach {
    return this.#packs[packId]?.reach ?? 'any'
  }

  choice(packId: string, connectionId: string): ConnectionChoice | null {
    return this.#packs[packId]?.values[connectionId] ?? null
  }

  setReach(packId: string, reach: PackReach): void {
    const pack = (this.#packs[packId] ??= { values: {} })
    if (reach === 'any') delete pack.reach
    else pack.reach = reach
    this.#save(packId)
  }

  set(packId: string, connectionId: string, choice: ConnectionChoice | null): void {
    const pack = (this.#packs[packId] ??= { values: {} })
    if (choice) pack.values[connectionId] = choice
    else delete pack.values[connectionId]
    this.#save(packId)
  }

  /** The packs with a connection pointed at a pack's server. */
  usersOf(servingPackId: string): string[] {
    return Object.entries(this.#packs).flatMap(([id, pack]) => (Object.values(pack.values).some((c) => 'pack' in c && c.pack === servingPackId) ? [id] : []))
  }

  /** Everything set for a pack (it was removed). */
  forget(packId: string): void {
    if (!this.#packs[packId]) return
    delete this.#packs[packId]
    this.#save(packId)
  }

  #save(packId: string): void {
    const pack = this.#packs[packId]
    if (pack && !pack.reach && Object.keys(pack.values).length === 0) delete this.#packs[packId]
    try {
      mkdirSync(dirname(this.#file), { recursive: true })
      const tmp = `${this.#file}.tmp`
      writeFileSync(tmp, JSON.stringify({ version: 1, packs: this.#packs }, null, 2))
      renameSync(tmp, this.#file)
    } catch {
      // Kept in memory; written again with the next change.
    }
    this.emit('changed', packId)
  }
}

// ---- where a name is ----

interface Known {
  where: PackAddressClass | null
  at: number
  pending: Promise<PackAddressClass | null> | null
}

/**
 * Where a host is: an IP address or localhost says so itself; a name is
 * looked up and the answer kept for a minute (a name that doesn't resolve, for
 * 15 seconds). A name counts as on the internet when any of its addresses is,
 * so "only my company network" means that. `peek` answers at once from what is
 * known (starting a lookup when it knows nothing, or when what it knows is
 * old), for the session's lockdown, which can't wait; `where` waits for the
 * lookup. `changed` hears of a name whose place changed, so what an app may
 * reach follows.
 */
export class ReachResolver {
  readonly #lookup: (host: string) => Promise<string[]>
  readonly #now: () => number
  readonly #changed: (host: string) => void
  readonly #known = new Map<string, Known>()

  constructor(opts: { lookup(host: string): Promise<string[]>; now?(): number; changed?(host: string): void }) {
    this.#lookup = opts.lookup
    this.#now = opts.now ?? Date.now
    this.#changed = opts.changed ?? (() => undefined)
  }

  /** Where a host is now: its place, null when it doesn't resolve, undefined while it is being looked up for the first time. */
  peek(host: string): PackAddressClass | null | undefined {
    const h = host.toLowerCase()
    const literal = literalHostClass(h)
    if (literal) return literal
    const known = this.#known.get(h)
    if (!known) {
      void this.where(h)
      return undefined
    }
    if (this.#stale(known)) void this.where(h)
    return known.where
  }

  /** Where a host is, looking it up when what is known is old. */
  async where(host: string): Promise<PackAddressClass | null> {
    const h = host.toLowerCase()
    const literal = literalHostClass(h)
    if (literal) return literal
    const known = this.#known.get(h)
    if (known?.pending) return known.pending
    if (known && !this.#stale(known)) return known.where
    const pending = this.#lookup(h)
      .then((addresses) => widestClass(addresses.map((a) => addressClass(a)).filter((c): c is PackAddressClass => c !== null)))
      .catch(() => null)
      .then((where) => {
        const before = this.#known.get(h)
        this.#known.set(h, { where, at: this.#now(), pending: null })
        // Its first answer, or a different one: what may be reached changes with it.
        if (!before || before.at === 0 || before.where !== where) this.#changed(h)
        return where
      })
    this.#known.set(h, { where: known?.where ?? null, at: known?.at ?? 0, pending })
    return pending
  }

  #stale(known: Known): boolean {
    if (known.at === 0) return false
    return this.#now() - known.at > (known.where === null ? PACK_CONNECTION_LIMITS.failedTtlMs : PACK_CONNECTION_LIMITS.resolveTtlMs)
  }
}

/** Where a host is for a check that can't wait: undefined while a first lookup runs. */
export type PeekWhere = (host: string) => PackAddressClass | null | undefined

// ---- what fills each connection, and what the reach lets through ----

export interface ConnectionInputs {
  specs: readonly PackConnectionSpec[]
  reach: PackReach
  /** What the organisation set (AppConfig › connections), locked. */
  managed: Record<string, string>
  choice(connectionId: string): ConnectionChoice | null
  /** A running pack server's address, or null when that pack isn't serving now. */
  served(packId: string): string | null
  /** An installed pack's name, for a connection another pack serves. */
  nameOf?(packId: string): string | null
  peek: PeekWhere
}

const isPlain = (url: string): boolean => /^(http|ws):/i.test(url)

/** Why an address can't be used now under a reach, or null when it can. */
export function addressBlock(url: string, reach: PackReach, peek: PeekWhere): PackConnectionState['blocked'] {
  const parsed = parseConnectionUrl(url)
  if (!parsed.ok) return 'insecure'
  const where = parsed.literal ?? peek(parsed.host)
  // Plain http and ws only to this computer or a private network: a name must be looked up first.
  if (isPlain(url)) {
    if (where === undefined) return 'resolving'
    if (where === null || where === 'internet') return 'insecure'
  }
  if (reach === 'any') return null
  if (where === undefined) return 'resolving'
  if (where === null || !reachAllows(reach, where)) return 'reach'
  return null
}

/** Each connection as it stands: what fills it, from where, and whether it is used now. */
export function connectionStates(input: ConnectionInputs): PackConnectionState[] {
  return input.specs.map((spec) => {
    const base = { id: spec.id, name: spec.name, description: spec.description ?? null, kind: spec.kind ?? null, sockets: spec.sockets === true, required: spec.required === true, suggest: spec.suggest ?? null }
    const managedUrl = input.managed[spec.id]
    const managed = managedUrl ? parseConnectionUrl(managedUrl) : null
    if (managed?.ok) return { ...base, url: managed.url, via: placeOf(managed.url, input.peek), managed: true, servedBy: null, servedName: null, blocked: addressBlock(managed.url, input.reach, input.peek) }
    const choice = input.choice(spec.id)
    if (choice && 'pack' in choice) {
      const url = input.served(choice.pack)
      const servedName = input.nameOf?.(choice.pack) ?? choice.pack
      if (!url) return { ...base, url: null, via: 'pack', managed: false, servedBy: choice.pack, servedName, blocked: 'waiting' }
      // A pack's server is on this computer: every reach allows it.
      return { ...base, url, via: 'pack', managed: false, servedBy: choice.pack, servedName, blocked: null }
    }
    if (choice && 'url' in choice) {
      const parsed = parseConnectionUrl(choice.url)
      if (parsed.ok) return { ...base, url: parsed.url, via: placeOf(parsed.url, input.peek), managed: false, servedBy: null, servedName: null, blocked: addressBlock(parsed.url, input.reach, input.peek) }
    }
    return { ...base, url: null, via: null, managed: false, servedBy: null, servedName: null, blocked: null }
  })
}

function placeOf(url: string, peek: PeekWhere): PackAddressClass | null {
  const parsed = parseConnectionUrl(url)
  if (!parsed.ok) return null
  return parsed.literal ?? peek(parsed.host) ?? null
}

/** What a page gets: the connections that are filled and usable now. */
export function connectionValues(states: readonly PackConnectionState[]): PackConnectionValue[] {
  return states.flatMap((s) => (s.url && !s.blocked && s.via ? [{ id: s.id, url: s.url, via: s.via, managed: s.managed }] : []))
}

/** The exact origins the usable connections open to an app (and atelier.fetch). */
export function connectionAllowance(states: readonly PackConnectionState[]): string[] {
  return [...new Set(states.flatMap((s) => (s.url && !s.blocked ? connectionOrigins(s.url, s.sockets) : [])))]
}

/**
 * A pack's network hosts under its reach: those it may reach now, and those
 * it leaves out with where each is (null when it didn't resolve). With
 * `any`, all of them; a name still being looked up waits outside until it is
 * known. A wildcard counts by its base name; each request under it is checked
 * again (requestAllowed).
 */
export function hostsWithinReach(hosts: readonly string[], reach: PackReach, peek: PeekWhere): { now: string[]; left: Array<{ host: string; where: PackAddressClass | null }>; pending: string[] } {
  if (reach === 'any') return { now: [...hosts], left: [], pending: [] }
  const now: string[] = []
  const left: Array<{ host: string; where: PackAddressClass | null }> = []
  const pending: string[] = []
  for (const h of hosts) {
    const name = entryHost(h).replace(/^\*\./, '')
    const where = peek(name)
    if (where === undefined) pending.push(h)
    else if (where !== null && reachAllows(reach, where)) now.push(h)
    else left.push({ host: h, where })
  }
  return { now, left, pending }
}

/**
 * Whether one request may go, for the session's lockdown (which can't wait):
 * plain http or ws to a name only once it is known to be on this computer or
 * a private network, and under a narrower reach only to a place it allows. A
 * name not known yet is refused while it is looked up.
 */
export function requestAllowed(url: string, reach: PackReach, peek: PeekWhere): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  const plain = u.protocol === 'http:' || u.protocol === 'ws:'
  if (!plain && reach === 'any') return true
  const where = peek(u.hostname)
  if (where === undefined || where === null) return false
  if (plain && where === 'internet') return false
  return reachAllows(reach, where)
}

/**
 * The same check for a request that can wait (atelier.fetch, atelier.open): why it can't go, or
 * null. `plainOk`: a website the person named (anyHost), reached through Atelier with no keys,
 * sign-ins or cookies, may be plain http on the internet too.
 */
export async function requestRefusal(url: string, reach: PackReach, where: (host: string) => Promise<PackAddressClass | null>, plainOk = false): Promise<'reach' | 'insecure' | 'unknown' | null> {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return 'unknown'
  }
  const plain = (u.protocol === 'http:' || u.protocol === 'ws:') && !plainOk
  if (!plain && reach === 'any') return null
  const at = await where(u.hostname)
  if (at === null) return 'unknown'
  if (plain && at === 'internet') return 'insecure'
  return reachAllows(reach, at) ? null : 'reach'
}
