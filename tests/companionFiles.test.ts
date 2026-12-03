/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false, on: () => undefined },
  safeStorage: { isEncryptionAvailable: () => false },
  session: { fromPartition: () => ({}) },
  shell: {},
  dialog: {},
  BrowserWindow: { getFocusedWindow: () => null },
}))

import { companionFile, companionHandoff } from '../src/main/packs/companionFiles'
import type { AppContext } from '../src/main/features/types'

// The companion's file refs (PK-22): only files it can already reach, named the
// way its tools name them, and what an app hands back saved to the Library.

const dirs: string[] = []
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'atelier-companion-files-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function appWith(dir: string): { app: AppContext; added: Array<{ name: string; mediaType: string; bytes: Buffer }> } {
  writeFileSync(join(dir, 'report.pdf'), '%PDF-1.7 x')
  writeFileSync(join(dir, 'photo.jpg'), 'jpeg')
  const added: Array<{ name: string; mediaType: string; bytes: Buffer }> = []
  const library = {
    get: (id: string) => (id === 'lib1' ? { id: 'lib1', name: 'report.pdf', mediaType: 'application/pdf', size: 10, state: 'ready' } : null),
    listByChat: () => [{ id: 'lib1', name: 'report.pdf', mediaType: 'application/pdf', size: 10, state: 'ready' }],
    pathOf: () => join(dir, 'report.pdf'),
    addGenerated: (input: { name: string; mediaType: string; bytes: Buffer }) => {
      added.push(input)
      return { id: 'lib2', name: input.name, mediaType: input.mediaType, size: input.bytes.length, state: 'ready' }
    },
  }
  const chatFiles = {
    list: () => [{ path: 'attachments/a1', name: 'photo.jpg', folder: 'attachments', kind: 'file', size: 4, chars: null, mediaType: 'image/jpeg', previewable: 'image' }],
    physicalPath: () => join(dir, 'photo.jpg'),
  }
  const app = { content: { libraryFiles: library, chatFiles, attachments: { file: () => null } }, windows: { focused: () => null, all: () => [] } } as unknown as AppContext
  return { app, added }
}

const ctx = { chatId: 'c1', companionId: 'pip', emit: vi.fn() }

describe('the companion’s file refs (PK-22)', () => {
  it('finds Library files by id or name, and attachments by name', () => {
    const { app } = appWith(tmp())
    expect(companionFile(app, ctx, 'library:lib1')).toMatchObject({ name: 'report.pdf', type: 'application/pdf', size: 10 })
    expect(companionFile(app, ctx, 'library:Report.PDF')).toMatchObject({ name: 'report.pdf' })
    expect(companionFile(app, ctx, 'attachment:photo.jpg')).toMatchObject({ name: 'photo.jpg', type: 'image/jpeg', size: 4 })
  })

  it('refuses anything else in words the model can act on', () => {
    const { app } = appWith(tmp())
    expect(() => companionFile(app, ctx, 'library:missing')).toThrow(/no Library file/)
    expect(() => companionFile(app, ctx, 'attachment:other.png')).toThrow(/attached to this chat/)
    expect(() => companionFile(app, ctx, 'download:nothing')).toThrow(/no download/)
    expect(() => companionFile(app, ctx, 'folder:Docs/a.txt')).toThrow(/No folders are shared/)
    expect(() => companionFile(app, ctx, 'folder:nopath')).toThrow(/folder:<folder id or name>\/<path/)
    expect(() => companionFile(app, ctx, '/etc/passwd')).toThrow(/isn’t a file ref/)
    expect(() => companionFile(app, ctx, 'file:///etc/passwd')).toThrow(/isn’t a file ref/)
  })

  it('saves what an app hands back to the Library, with a card in the chat, as a ref to pass on', async () => {
    const { app, added } = appWith(tmp())
    const emit = vi.fn()
    const handoff = companionHandoff(app, { chatId: 'c1', companionId: 'pip', emit })
    const out = (await handoff.deliver({ name: 'merged.pdf', type: 'application/pdf', bytes: new Uint8Array([1, 2]) })) as { ref: string; file: string }
    expect(added[0]).toMatchObject({ name: 'merged.pdf', mediaType: 'application/pdf' })
    expect(out).toMatchObject({ file: 'merged.pdf', ref: 'library:lib2' })
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'file-produced', file: expect.objectContaining({ id: 'lib2' }) }))
    expect(await handoff.resolve('library:lib1')).toMatchObject({ name: 'report.pdf' })
  })
})
