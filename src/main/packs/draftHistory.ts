/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// A draft's history in the Studio (docs/studio.md › Changes): every companion
// turn and every edit by hand is one change, which can be undone by going back
// to before it. Only the files a change touched are kept, each version once
// (by its hash), in <packs>/studio/<id>/; the last STUDIO_LIMITS.changes stay.
// A companion turn is one change however many files it writes: the first
// write of a turn opens it, and it closes when another change begins.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { looksLikeText } from '@shared/lineDiff'
import { PACK_MANIFEST_FILE } from '@shared/packs'
import { STUDIO_LIMITS, type StudioChangeAuthor, type StudioChangeSummary, type StudioFileChange, type StudioFileDiff } from '@shared/studio'
import { writeAtomic } from '../settings'
import { readJson } from '../stores'

/** How the history reaches a draft's files. */
export interface DraftFilesAccess {
  read(id: string, path: string): Buffer | null
  write(id: string, path: string, data: Buffer): void
  remove(id: string, path: string): void
}

const blobId = z.string().regex(/^[0-9a-f]{64}$/)
const fileRecord = z.object({ path: z.string().min(1).max(400), before: blobId.nullable(), after: blobId.nullable().optional() })
const changeRecord = z.object({
  seq: z.number().int().min(1),
  at: z.number(),
  author: z.object({ kind: z.enum(['companion', 'you']), name: z.string().max(80).nullable(), chatId: z.string().max(64).nullable() }),
  /** What groups writes into this change: a companion's chat and turn, or a one-off for edits by hand. */
  key: z.string().max(200),
  open: z.boolean(),
  files: z.array(fileRecord),
  wentBackTo: z.number().int().nullable().default(null),
})
const historyFile = z.object({ version: z.literal(1), next: z.number().int().min(1), changes: z.array(changeRecord) })

type ChangeRecord = z.infer<typeof changeRecord>
type HistoryFile = z.infer<typeof historyFile>

const hashOf = (data: Buffer): string => createHash('sha256').update(data).digest('hex')

export class DraftHistory {
  readonly #root: string
  readonly #files: DraftFilesAccess
  readonly #now: () => number
  /** Each draft's history once read. */
  readonly #kept = new Map<string, HistoryFile>()

  constructor(root: string, files: DraftFilesAccess, now: () => number = Date.now) {
    this.#root = root
    this.#files = files
    this.#now = now
  }

  #dir(id: string): string {
    return join(this.#root, id)
  }

  #load(id: string): HistoryFile {
    const kept = this.#kept.get(id)
    if (kept) return kept
    const parsed = historyFile.safeParse(readJson(join(this.#dir(id), 'history.json')))
    const h: HistoryFile = parsed.success ? parsed.data : { version: 1, next: 1, changes: [] }
    this.#kept.set(id, h)
    // Read from disk, an open change is one an earlier run left (Atelier quit or crashed mid-reply): no reply
    // goes on now, so it closes with the files as they are, and can be gone back over like any other.
    if (h.changes.some((c) => c.open)) {
      this.#settle(id, h)
      this.#save(id, h)
    }
    return h
  }

  #save(id: string, h: HistoryFile): void {
    writeAtomic(join(this.#dir(id), 'history.json'), `${JSON.stringify(h)}\n`)
  }

  /** Keeps one version of a file by its hash; null for a file that isn't there. */
  #keep(id: string, data: Buffer | null): string | null {
    if (!data) return null
    const hash = hashOf(data)
    const file = join(this.#dir(id), 'blobs', hash)
    if (!existsSync(file)) {
      mkdirSync(join(this.#dir(id), 'blobs'), { recursive: true })
      writeFileSync(file, data)
    }
    return hash
  }

  #blob(id: string, hash: string | null | undefined): Buffer | null {
    if (!hash) return null
    try {
      return readFileSync(join(this.#dir(id), 'blobs', hash))
    } catch {
      return null
    }
  }

  /** Closes a change: each file's version after it, and what it didn't really change dropped. */
  #close(id: string, change: ChangeRecord): void {
    change.open = false
    change.files = change.files
      .map((f) => ({ ...f, after: this.#keep(id, this.#files.read(id, f.path)) }))
      .filter((f) => f.before !== f.after)
  }

  /** Closes the open change and drops changes that turned out empty, and the oldest past the limit. */
  #settle(id: string, h: HistoryFile): void {
    for (const c of h.changes) if (c.open) this.#close(id, c)
    h.changes = h.changes.filter((c) => c.files.length > 0)
    if (h.changes.length > STUDIO_LIMITS.changes) {
      h.changes = h.changes.slice(-STUDIO_LIMITS.changes)
      this.#prune(id, h)
    }
  }

  /** Removes kept versions no change refers to. */
  #prune(id: string, h: HistoryFile): void {
    const used = new Set(h.changes.flatMap((c) => c.files.flatMap((f) => [f.before, f.after ?? null]).filter((x): x is string => Boolean(x))))
    const dir = join(this.#dir(id), 'blobs')
    if (!existsSync(dir)) return
    for (const name of readdirSync(dir)) if (!used.has(name)) rmSync(join(dir, name), { force: true })
  }

  /**
   * Opens (or goes on with) the change that writes are about to land in.
   * Writes with the same key (one companion turn) share one change; any
   * other key closes the open change first. Returns the change's number.
   */
  begin(id: string, author: StudioChangeAuthor, key: string): number {
    const h = this.#load(id)
    const last = h.changes[h.changes.length - 1]
    if (last?.open && last.key === key) return last.seq
    this.#settle(id, h)
    const seq = h.next++
    h.changes.push({ seq, at: this.#now(), author, key, open: true, files: [], wentBackTo: null })
    this.#save(id, h)
    return seq
  }

  /** Keeps a file as it is now, before change `seq` writes it (once per change). */
  before(id: string, seq: number, path: string): void {
    const h = this.#load(id)
    const change = h.changes.find((c) => c.seq === seq)
    if (!change || !change.open || change.files.some((f) => f.path === path)) return
    change.files.push({ path, before: this.#keep(id, this.#files.read(id, path)) })
    this.#save(id, h)
  }

  /** Closes the open change (a turn ended, or the person looks at the history). */
  finish(id: string): void {
    const h = this.#load(id)
    if (!h.changes.some((c) => c.open)) return
    this.#settle(id, h)
    this.#save(id, h)
  }

  /** Closes the open change when it is `chatId`'s (its reply ended); a change by anyone else stays open. */
  finishChat(id: string, chatId: string): boolean {
    const h = this.#load(id)
    const open = h.changes.find((c) => c.open)
    if (!open || open.author.chatId !== chatId) return false
    this.#settle(id, h)
    this.#save(id, h)
    return true
  }

  /** What changed a file: added, changed or removed, from its versions. */
  #kind(before: string | null, after: string | null): StudioFileChange {
    return before === null ? 'added' : after === null ? 'removed' : 'changed'
  }

  /** The changes, newest first. An open change shows what it changed so far. */
  list(id: string): StudioChangeSummary[] {
    const h = this.#load(id)
    return h.changes
      .map((c) => {
        const files = c.files
          .map((f) => {
            const after = c.open ? this.#keep(id, this.#files.read(id, f.path)) : (f.after ?? null)
            return { path: f.path, before: f.before, after }
          })
          .filter((f) => f.before !== f.after)
          .map((f) => ({ path: f.path, change: this.#kind(f.before, f.after) }))
        return { seq: c.seq, at: c.at, author: c.author, open: c.open, files, wentBackTo: c.wentBackTo }
      })
      .filter((c) => c.files.length > 0 || c.open)
      .reverse()
  }

  /** How many changes there are. */
  count(id: string): number {
    return this.#load(id).changes.filter((c) => c.files.length > 0).length
  }

  /** Each file's two versions in one change. */
  diff(id: string, seq: number): StudioFileDiff[] {
    const change = this.#load(id).changes.find((c) => c.seq === seq)
    if (!change) return []
    const out: StudioFileDiff[] = []
    for (const f of change.files) {
      const before = this.#blob(id, f.before)
      const after = change.open ? this.#files.read(id, f.path) : this.#blob(id, f.after)
      const afterHash = change.open ? (after ? hashOf(after) : null) : (f.after ?? null)
      if (f.before === afterHash) continue
      const text = (!before || looksLikeText(before)) && (!after || looksLikeText(after))
      const show = (data: Buffer | null): string | null => (data && text && data.length <= STUDIO_LIMITS.diffBytes ? data.toString('utf8') : null)
      out.push({ path: f.path, change: this.#kind(f.before, afterHash), text, before: show(before), after: show(after), beforeBytes: before?.length ?? 0, afterBytes: after?.length ?? 0 })
    }
    return out
  }

  /**
   * Restores a draft to how it was before change `seq`: every file that
   * change or a later one touched goes back to its version before the first
   * of them that did. That is a change of its own, so it can be undone too.
   */
  goBack(id: string, seq: number, author: StudioChangeAuthor): number | null {
    const h = this.#load(id)
    this.#settle(id, h)
    const from = h.changes.filter((c) => c.seq >= seq)
    if (from.length === 0) return null
    const target = new Map<string, string | null>()
    for (const c of from) for (const f of c.files) if (!target.has(f.path)) target.set(f.path, f.before)
    const back = this.begin(id, author, `back:${seq}:${this.#now()}`)
    const change = h.changes.find((c) => c.seq === back) as ChangeRecord
    change.wentBackTo = seq
    const restore = (path: string, hash: string | null): void => {
      const data = this.#blob(id, hash)
      if (hash && !data) return
      if (data) this.#files.write(id, path, data)
      else this.#files.remove(id, path)
    }
    // The manifest last: the paths an app's folder allows come from it, so an app's files go (or come back)
    // while the manifest that names them is still there. A file the current manifest doesn't allow (an app
    // folder only the older one has) is restored again once the older manifest is back.
    const later: Array<[string, string | null]> = []
    for (const [path, hash] of target) {
      this.before(id, back, path)
      if (path === PACK_MANIFEST_FILE) continue
      try {
        restore(path, hash)
      } catch {
        later.push([path, hash])
      }
    }
    if (target.has(PACK_MANIFEST_FILE)) restore(PACK_MANIFEST_FILE, target.get(PACK_MANIFEST_FILE) ?? null)
    for (const [path, hash] of later) restore(path, hash)
    this.#settle(id, h)
    this.#save(id, h)
    return back
  }

  /** Forgets a draft's history (the draft was deleted or installed and gone). */
  remove(id: string): void {
    this.#kept.delete(id)
    rmSync(this.#dir(id), { recursive: true, force: true })
  }
}
