/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { randomBytes } from 'node:crypto'
import { PACK_OPENED_DIR, PACK_OPEN_LIMITS, PACK_SCHEME, type PackOpenedFile } from '@shared/packs'
import type { OpenWithFile } from '../openWith'

// Files the person sent to an app (Open with, PK-19). Nothing is copied: a
// file on this computer is read where it is, an image from a page stays in
// memory. Each file gets an unguessable token, served read-only inside the
// app's own origin only (__atelier/opened/<token>/<name>), so one pack can never
// reach what was sent to another. A batch waits until the app's page asks for
// it (atelier.files.onOpen); pages already listening get it at once.

interface Grant {
  packId: string
  appId: string
  name: string
  type: string
  size: number
  path?: string
  bytes?: Uint8Array
  at: number
}

/** A grant lives this long; an app that wants a file for longer saves its own copy. */
const GRANT_MS = 12 * 60 * 60 * 1000
/** And no pack holds more than this many at once (the oldest go first). */
const MAX_GRANTS_PER_PACK = 500

export class OpenedFiles {
  readonly #grants = new Map<string, Grant>()
  /** Batches an app hasn't taken yet, by `<packId>/<appId>`. */
  readonly #pending = new Map<string, PackOpenedFile[][]>()
  /** The pages listening (onOpen), by webContents id: which app they show. */
  readonly #listening = new Map<number, string>()
  readonly #now: () => number

  constructor(now: () => number = Date.now) {
    this.#now = now
  }

  /** Grants an app the files and answers what its page gets; refuses more than PACK_OPEN_LIMITS allows. */
  grant(packId: string, appId: string, files: readonly OpenWithFile[]): PackOpenedFile[] {
    if (files.length > PACK_OPEN_LIMITS.files) throw new Error(`An app can be sent at most ${PACK_OPEN_LIMITS.files} files at once.`)
    this.#sweep(packId)
    return files.map((f) => {
      if (f.size > PACK_OPEN_LIMITS.fileBytes) throw new Error(`${f.name} is too big to send to an app.`)
      const token = randomBytes(16).toString('hex')
      this.#grants.set(token, { packId, appId, name: f.name, type: f.type, size: f.size, ...(f.path ? { path: f.path } : {}), ...(f.bytes ? { bytes: f.bytes } : {}), at: this.#now() })
      return { name: f.name, type: f.type, size: f.size, url: `${PACK_SCHEME}://${packId}/${PACK_OPENED_DIR}/${token}/${encodeURIComponent(f.name)}` }
    })
  }

  /** Keeps a batch until the app's page asks for it. */
  queue(packId: string, appId: string, batch: PackOpenedFile[]): void {
    const key = `${packId}/${appId}`
    this.#pending.set(key, [...(this.#pending.get(key) ?? []), batch])
  }

  /** What a page that starts listening gets: every batch waiting for its app, in order. Marks the page as listening. */
  take(packId: string, appId: string, contentsId: number): PackOpenedFile[] {
    const key = `${packId}/${appId}`
    this.#listening.set(contentsId, key)
    const batches = this.#pending.get(key) ?? []
    this.#pending.delete(key)
    return batches.flat()
  }

  /** Whether a page listens for this app's files now. */
  listens(contentsId: number, packId: string, appId: string): boolean {
    return this.#listening.get(contentsId) === `${packId}/${appId}`
  }

  /** A page went away or navigated: it listens no more. */
  forgetPage(contentsId: number): void {
    this.#listening.delete(contentsId)
  }

  /** What a token serves, only inside the pack it was given to; null when it's unknown, another pack's or expired. */
  resolve(packId: string, token: string): { path?: string; bytes?: Uint8Array; type: string; size: number } | null {
    const g = this.#grants.get(token)
    if (!g || g.packId !== packId) return null
    if (this.#now() - g.at > GRANT_MS) {
      this.#grants.delete(token)
      return null
    }
    return { ...(g.path ? { path: g.path } : {}), ...(g.bytes ? { bytes: g.bytes } : {}), type: g.type, size: g.size }
  }

  /** Takes back everything a pack was given (it was turned off, removed or updated). */
  forgetPack(packId: string): void {
    for (const [token, g] of this.#grants) if (g.packId === packId) this.#grants.delete(token)
    for (const key of [...this.#pending.keys()]) if (key.startsWith(`${packId}/`)) this.#pending.delete(key)
    for (const [id, key] of this.#listening) if (key.startsWith(`${packId}/`)) this.#listening.delete(id)
  }

  /** Expired grants go, and a pack past its cap loses its oldest. */
  #sweep(packId: string): void {
    const now = this.#now()
    const mine: Array<[string, Grant]> = []
    for (const [token, g] of this.#grants) {
      if (now - g.at > GRANT_MS) this.#grants.delete(token)
      else if (g.packId === packId) mine.push([token, g])
    }
    const over = mine.length - (MAX_GRANTS_PER_PACK - PACK_OPEN_LIMITS.files)
    if (over > 0) for (const [token] of mine.sort((a, b) => a[1].at - b[1].at).slice(0, over)) this.#grants.delete(token)
  }
}
