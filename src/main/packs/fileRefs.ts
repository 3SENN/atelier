/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { randomBytes } from 'node:crypto'

// Files through services and tools (PK-22). JSON carries no bytes, so a file
// travels as a placeholder, `{ "$file": "<ref>" }`, that main swaps on the way:
// - in an input, for an opened file in the provider's own origin
//   ({ name, type, size, url }, read-only, PK-19's grants);
// - in an answer, a provider's `atelier.files.output(name, bytes, type)` (a
//   short-lived entry in its outbox, `out:<token>`) becomes a file the caller
//   has: one in the chat for a companion, an opened file for another pack.

/** A placeholder: an object whose only key is $file, with a string ref. */
export function isFileRef(value: unknown): value is { $file: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const keys = Object.keys(value)
  return keys.length === 1 && keys[0] === '$file' && typeof (value as { $file: unknown }).$file === 'string'
}

/** Every placeholder in a JSON value, in document order (at most `max`, deeper than 32 levels is left alone). */
export function findFileRefs(value: unknown, max = 200): string[] {
  const out: string[] = []
  const walk = (v: unknown, depth: number): void => {
    if (out.length >= max || depth > 32) return
    if (isFileRef(v)) {
      out.push(v.$file)
      return
    }
    if (Array.isArray(v)) for (const x of v) walk(x, depth + 1)
    else if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x, depth + 1)
  }
  walk(value, 0)
  return out
}

type SchemaNode = Record<string, unknown>
const isNode = (v: unknown): v is SchemaNode => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Where a placeholder sits in a field its schema doesn't mark
 * `"x-atelier-file": true` (PK-22), as a path such as "options" or
 * "files[0]"; null when each one is in a file field. A field is followed
 * through properties, additionalProperties, items, prefixItems, allOf, anyOf,
 * oneOf and local $refs; a mark on any of them counts.
 */
export function unmarkedFileRef(value: unknown, schema: unknown): string | null {
  const root = isNode(schema) ? schema : {}
  const resolve = (node: SchemaNode, seen: Set<SchemaNode>): SchemaNode[] => {
    if (seen.has(node)) return []
    seen.add(node)
    const out = [node]
    const ref = node.$ref
    if (typeof ref === 'string' && ref.startsWith('#')) {
      let target: unknown = root
      for (const part of ref.slice(1).split('/').filter(Boolean)) target = isNode(target) ? target[part.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined
      if (isNode(target)) out.push(...resolve(target, seen))
    }
    for (const key of ['allOf', 'anyOf', 'oneOf']) {
      const list = node[key]
      if (Array.isArray(list)) for (const sub of list) if (isNode(sub)) out.push(...resolve(sub, seen))
    }
    return out
  }
  const expand = (nodes: SchemaNode[]): SchemaNode[] => nodes.flatMap((n) => resolve(n, new Set()))
  const child = (nodes: SchemaNode[], key: string | number): SchemaNode[] =>
    expand(nodes).flatMap((n) => {
      if (typeof key === 'number') {
        const prefix = Array.isArray(n.prefixItems) ? n.prefixItems[key] : undefined
        return isNode(prefix) ? [prefix] : isNode(n.items) ? [n.items] : []
      }
      const prop = isNode(n.properties) ? n.properties[key] : undefined
      return isNode(prop) ? [prop] : isNode(n.additionalProperties) ? [n.additionalProperties] : []
    })
  const walk = (v: unknown, nodes: SchemaNode[], path: string, depth: number): string | null => {
    // Deeper than findFileRefs looks is left alone, as it leaves it.
    if (depth > 32) return null
    if (isFileRef(v)) return expand(nodes).some((n) => n['x-atelier-file'] === true) ? null : path || 'input'
    if (Array.isArray(v)) {
      for (const [i, x] of v.entries()) {
        const found = walk(x, child(nodes, i), `${path}[${i}]`, depth + 1)
        if (found) return found
      }
    } else if (isNode(v)) {
      for (const [k, x] of Object.entries(v)) {
        const found = walk(x, child(nodes, k), path ? `${path}.${k}` : k, depth + 1)
        if (found) return found
      }
    }
    return null
  }
  return walk(value, [root], '', 0)
}

/** The value with each placeholder replaced by what `swap` gives for its ref (async, in order). */
export async function swapFileRefs(value: unknown, swap: (ref: string) => Promise<unknown>): Promise<unknown> {
  const walk = async (v: unknown, depth: number): Promise<unknown> => {
    if (depth > 32) return v
    if (isFileRef(v)) return swap(v.$file)
    if (Array.isArray(v)) {
      const items: unknown[] = []
      for (const x of v) items.push(await walk(x, depth + 1))
      return items
    }
    if (v && typeof v === 'object') {
      const obj: Record<string, unknown> = {}
      for (const [k, x] of Object.entries(v)) obj[k] = await walk(x, depth + 1)
      return obj
    }
    return v
  }
  return walk(value, 0)
}

export interface OutboxFile {
  name: string
  type: string
  bytes: Uint8Array
}

/** What one pack may keep in its outbox at once, and for how long an entry waits to be taken. */
export const OUTBOX_LIMITS = { files: 50, bytes: 256 * 1024 * 1024, ttlMs: 5 * 60 * 1000 } as const

/**
 * The files packs put out (atelier.files.output) until the answer that names
 * them is delivered: kept in main's memory, per pack, briefly. A token taken
 * once is gone; one never taken expires.
 */
export class Outbox {
  readonly #entries = new Map<string, OutboxFile & { packId: string; at: number }>()
  readonly #now: () => number

  constructor(now: () => number = Date.now) {
    this.#now = now
  }

  /** Keeps a file for a pack; the placeholder to put in its answer. */
  put(packId: string, file: OutboxFile): { $file: string } {
    this.#sweep()
    const mine = [...this.#entries.values()].filter((e) => e.packId === packId)
    if (mine.length >= OUTBOX_LIMITS.files) throw new Error(`A pack can put out at most ${OUTBOX_LIMITS.files} files at a time.`)
    if (mine.reduce((n, e) => n + e.bytes.length, 0) + file.bytes.length > OUTBOX_LIMITS.bytes) throw new Error('Too many files are waiting to be delivered.')
    const token = randomBytes(16).toString('hex')
    this.#entries.set(token, { ...file, packId, at: this.#now() })
    return { $file: `out:${token}` }
  }

  /** The file behind `out:<token>` without taking it (a call that uses it may still fail); null as for take. */
  peek(packId: string, ref: string): OutboxFile | null {
    const token = /^out:([0-9a-f]{32})$/.exec(ref)?.[1]
    const entry = token ? this.#entries.get(token) : undefined
    if (!entry || entry.packId !== packId || this.#now() - entry.at > OUTBOX_LIMITS.ttlMs) return null
    return { name: entry.name, type: entry.type, bytes: entry.bytes }
  }

  /** Lets go of outputs a call used, once it went through. */
  drop(packId: string, refs: Iterable<string>): void {
    for (const ref of refs) {
      const token = /^out:([0-9a-f]{32})$/.exec(ref)?.[1]
      if (token && this.#entries.get(token)?.packId === packId) this.#entries.delete(token)
    }
  }

  /** The file behind `out:<token>`, only for the pack that put it out; taken once. */
  take(packId: string, ref: string): OutboxFile | null {
    const token = /^out:([0-9a-f]{32})$/.exec(ref)?.[1]
    if (!token) return null
    const entry = this.#entries.get(token)
    if (!entry || entry.packId !== packId || this.#now() - entry.at > OUTBOX_LIMITS.ttlMs) return null
    this.#entries.delete(token)
    return { name: entry.name, type: entry.type, bytes: entry.bytes }
  }

  forgetPack(packId: string): void {
    for (const [token, e] of this.#entries) if (e.packId === packId) this.#entries.delete(token)
  }

  #sweep(): void {
    const now = this.#now()
    for (const [token, e] of this.#entries) if (now - e.at > OUTBOX_LIMITS.ttlMs) this.#entries.delete(token)
  }
}

/** A file name a pack may give: no path parts, nothing hidden, not too long. */
export function outputName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? ''
  const clean = base.replace(/[\u0000-\u001f<>:"|?*]+/g, ' ').replace(/^\.+/, '').trim().slice(0, 120)
  return clean || 'file'
}
