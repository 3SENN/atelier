/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false },
}))

import { DIFF_LIMITS, lineDiff, looksLikeText } from '@shared/lineDiff'
import { STUDIO_LIMITS, type StudioChangeAuthor } from '@shared/studio'
import { DraftHistory, type DraftFilesAccess } from '../src/main/packs/draftHistory'

// The Studio's line diff and a draft's history (docs/studio.md › Changes):
// one change per companion turn or edit by hand, and going back to before
// a change, which is a change too.

const dirs: string[] = []
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'atelier-studio-test-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('lineDiff', () => {
  it('finds nothing between equal texts', () => {
    const d = lineDiff('a\nb\nc\n', 'a\nb\nc\n')
    expect(d).toMatchObject({ added: 0, removed: 0, tooLarge: false })
    expect(d.hunks).toEqual([])
  })

  it('marks added, removed and same lines with their numbers, and keeps three lines around', () => {
    const before = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'].join('\n')
    const after = ['1', '2', '3', '4', '5', 'six', '7', '8', '9', '10'].join('\n')
    const d = lineDiff(before, after)
    expect(d.added).toBe(1)
    expect(d.removed).toBe(1)
    expect(d.hunks).toHaveLength(1)
    const lines = d.hunks[0]?.lines ?? []
    expect(lines.map((l) => l.kind)).toEqual(['same', 'same', 'same', 'removed', 'added', 'same', 'same', 'same'])
    expect(lines.find((l) => l.kind === 'removed')).toMatchObject({ text: '6', old: 6 })
    expect(lines.find((l) => l.kind === 'added')).toMatchObject({ text: 'six', new: 6 })
    expect(lines[0]).toMatchObject({ text: '3', old: 3, new: 3 })
  })

  it('splits far-apart edits into hunks, and treats a new file as all added', () => {
    const before = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n')
    const after = before.replace('line 2\n', 'two\n').replace('line 35', 'thirty-five')
    expect(lineDiff(before, after).hunks).toHaveLength(2)
    expect(lineDiff('', 'a\nb\n')).toMatchObject({ added: 2, removed: 0 })
    expect(lineDiff('a\nb', '')).toMatchObject({ added: 0, removed: 2 })
  })

  it('ignores a final newline and Windows line ends', () => {
    expect(lineDiff('a\nb', 'a\nb\n').hunks).toEqual([])
    expect(lineDiff('a\r\nb\r\n', 'a\nb\n').hunks).toEqual([])
  })

  it('gives up on texts too long to compare', () => {
    const long = Array.from({ length: DIFF_LIMITS.lines + 1 }, (_, i) => String(i)).join('\n')
    expect(lineDiff(long, 'x').tooLarge).toBe(true)
  })

  it('tells text from binary', () => {
    expect(looksLikeText(Buffer.from('héllo, wörld'))).toBe(true)
    expect(looksLikeText(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]))).toBe(false)
    expect(looksLikeText(Buffer.from([0xff, 0xfe, 0xfd]))).toBe(false)
    expect(looksLikeText(Buffer.alloc(0))).toBe(true)
  })
})

/** A draft's files in memory, as the history reaches them. */
function memoryFiles(): DraftFilesAccess & { map: Map<string, Buffer>; set(path: string, text: string | null): void; text(path: string): string | null } {
  const map = new Map<string, Buffer>()
  return {
    map,
    read: (_id, path) => map.get(path) ?? null,
    write: (_id, path, data) => void map.set(path, Buffer.from(data)),
    remove: (_id, path) => void map.delete(path),
    set(path, text) {
      if (text === null) map.delete(path)
      else map.set(path, Buffer.from(text))
    },
    text: (path) => map.get(path)?.toString('utf8') ?? null,
  }
}

const nova: StudioChangeAuthor = { kind: 'companion', name: 'Nova', chatId: 'c1' }
const you: StudioChangeAuthor = { kind: 'you', name: null, chatId: null }

describe('DraftHistory', () => {
  it('makes one change of a turn’s writes, however many files they touch', () => {
    const files = memoryFiles()
    const h = new DraftHistory(tmp(), files, () => 1000)
    files.set('a.js', 'one')
    const seq = h.begin('p', nova, 'chat:c1:t1')
    h.before('p', seq, 'a.js')
    files.set('a.js', 'two')
    expect(h.begin('p', nova, 'chat:c1:t1')).toBe(seq)
    h.before('p', seq, 'b.js')
    files.set('b.js', 'new')
    // While open it shows what it changed so far.
    expect(h.list('p')).toEqual([{ seq, at: 1000, author: nova, open: true, files: [{ path: 'a.js', change: 'changed' }, { path: 'b.js', change: 'added' }], wentBackTo: null }])
    h.finish('p')
    expect(h.list('p')[0]).toMatchObject({ open: false, files: [{ path: 'a.js', change: 'changed' }, { path: 'b.js', change: 'added' }] })
    expect(h.count('p')).toBe(1)
  })

  it('closes a change an earlier run left open, so it can be gone back over', () => {
    const files = memoryFiles()
    const root = tmp()
    const before = new DraftHistory(root, files, () => 1000)
    files.set('a.js', 'one')
    const seq = before.begin('p', nova, 'chat:c1')
    before.before('p', seq, 'a.js')
    files.set('a.js', 'two')
    // Atelier quits mid-reply: the next run reads the history from disk.
    const after = new DraftHistory(root, files, () => 2000)
    expect(after.list('p')).toEqual([{ seq, at: 1000, author: nova, open: false, files: [{ path: 'a.js', change: 'changed' }], wentBackTo: null }])
    expect(after.goBack('p', seq, { kind: 'you', name: null, chatId: null })).not.toBeNull()
    expect(files.text('a.js')).toBe('one')
  })

  it('keeps a file’s first version of a change, and drops a change that changed nothing', () => {
    const files = memoryFiles()
    const h = new DraftHistory(tmp(), files)
    files.set('a.js', 'one')
    const seq = h.begin('p', nova, 'k1')
    h.before('p', seq, 'a.js')
    files.set('a.js', 'two')
    h.before('p', seq, 'a.js')
    files.set('a.js', 'one')
    h.finish('p')
    expect(h.list('p')).toEqual([])
    expect(h.count('p')).toBe(0)
  })

  it('closes the open change when another begins, and lists newest first', () => {
    const files = memoryFiles()
    let now = 1
    const h = new DraftHistory(tmp(), files, () => now++)
    const first = h.begin('p', nova, 'chat:c1:t1')
    h.before('p', first, 'a.js')
    files.set('a.js', 'A')
    const second = h.begin('p', you, 'you:1')
    expect(second).toBeGreaterThan(first)
    h.before('p', second, 'a.js')
    files.set('a.js', 'B')
    h.finish('p')
    const list = h.list('p')
    expect(list.map((c) => c.seq)).toEqual([second, first])
    expect(list.map((c) => c.author.kind)).toEqual(['you', 'companion'])
  })

  it('shows a change’s files line by line, and binary files by size', () => {
    const files = memoryFiles()
    const h = new DraftHistory(tmp(), files)
    files.set('a.js', 'let x = 1\n')
    files.map.set('pic.png', Buffer.from([0x89, 0x50, 0, 1]))
    const seq = h.begin('p', nova, 'k')
    h.before('p', seq, 'a.js')
    h.before('p', seq, 'pic.png')
    files.set('a.js', 'let x = 2\n')
    files.map.set('pic.png', Buffer.from([0x89, 0x50, 0, 1, 2, 3]))
    h.finish('p')
    const diff = h.diff('p', seq)
    expect(diff).toEqual([
      { path: 'a.js', change: 'changed', text: true, before: 'let x = 1\n', after: 'let x = 2\n', beforeBytes: 10, afterBytes: 10 },
      { path: 'pic.png', change: 'changed', text: false, before: null, after: null, beforeBytes: 4, afterBytes: 6 },
    ])
    expect(h.diff('p', 999)).toEqual([])
  })

  it('goes back to before a change, undoing it and every later one, as a change of its own', () => {
    const files = memoryFiles()
    const h = new DraftHistory(tmp(), files)
    files.set('a.js', 'v1')
    const one = h.begin('p', nova, 't1')
    h.before('p', one, 'a.js')
    files.set('a.js', 'v2')
    const two = h.begin('p', nova, 't2')
    h.before('p', two, 'a.js')
    h.before('p', two, 'b.js')
    files.set('a.js', 'v3')
    files.set('b.js', 'added later')
    h.finish('p')

    const back = h.goBack('p', two, you)
    expect(back).not.toBeNull()
    expect(files.text('a.js')).toBe('v2')
    expect(files.text('b.js')).toBeNull()
    expect(h.list('p')[0]).toMatchObject({ seq: back, wentBackTo: two, author: you, open: false })

    // Going back is a change too: going back to before it brings v3 again.
    h.goBack('p', back as number, you)
    expect(files.text('a.js')).toBe('v3')
    expect(files.text('b.js')).toBe('added later')

    h.goBack('p', one, you)
    expect(files.text('a.js')).toBe('v1')
    expect(h.goBack('p', 9999, you)).toBeNull()
  })

  it('restores the manifest last, and a file only the older manifest allows once that manifest is back', () => {
    const files = memoryFiles()
    // Like the store: a name with a space is allowed only inside an app's folder, which the manifest names.
    const allowed = (path: string): boolean => !path.includes(' ') || (files.text('atelier-pack.json') ?? '').includes('"app"')
    const order: string[] = []
    const guarded: DraftFilesAccess = {
      read: files.read,
      write: (id, path, data) => {
        if (!allowed(path)) throw new Error(`${path} is not allowed`)
        order.push(`write ${path}`)
        files.write(id, path, data)
      },
      remove: (id, path) => {
        if (!allowed(path)) throw new Error(`${path} can't be deleted`)
        order.push(`remove ${path}`)
        files.remove(id, path)
      },
    }
    const h = new DraftHistory(tmp(), guarded)
    files.set('atelier-pack.json', '{}')
    // One turn adds an app (its manifest first) and an asset with a space in its name.
    const add = h.begin('p', nova, 't1')
    h.before('p', add, 'atelier-pack.json')
    h.before('p', add, 'app/my art.png')
    files.set('atelier-pack.json', '{"apps":["app"]}')
    files.set('app/my art.png', 'png')
    h.finish('p')

    // Going back removes the asset while the manifest still names its folder.
    const back = h.goBack('p', add, you) as number
    expect(order).toEqual(['remove app/my art.png', 'write atelier-pack.json'])
    expect(files.text('app/my art.png')).toBeNull()
    expect(files.text('atelier-pack.json')).toBe('{}')

    // And forward again: the asset's folder comes back with the manifest, so the asset follows it.
    order.length = 0
    h.goBack('p', back, you)
    expect(order).toEqual(['write atelier-pack.json', 'write app/my art.png'])
    expect(files.text('app/my art.png')).toBe('png')
  })

  it('reads its history again from disk', () => {
    const root = tmp()
    const files = memoryFiles()
    const h = new DraftHistory(root, files)
    files.set('a.js', 'one')
    const seq = h.begin('p', nova, 'k')
    h.before('p', seq, 'a.js')
    files.set('a.js', 'two')
    h.finish('p')
    const again = new DraftHistory(root, files)
    expect(again.list('p')).toHaveLength(1)
    expect(again.diff('p', seq)[0]).toMatchObject({ before: 'one', after: 'two' })
  })

  it(`keeps the last ${STUDIO_LIMITS.changes} changes and forgets a removed draft`, () => {
    const root = tmp()
    const files = memoryFiles()
    const h = new DraftHistory(root, files)
    for (let i = 0; i < STUDIO_LIMITS.changes + 5; i++) {
      const seq = h.begin('p', you, `you:${i}`)
      h.before('p', seq, 'a.js')
      files.set('a.js', `v${i}`)
    }
    h.finish('p')
    const list = h.list('p')
    expect(list).toHaveLength(STUDIO_LIMITS.changes)
    expect(list.at(-1)?.seq).toBe(6)
    h.remove('p')
    expect(h.list('p')).toEqual([])
    expect(new DraftHistory(root, files).list('p')).toEqual([])
  })
})
