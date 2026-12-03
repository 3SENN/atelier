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

describe('the second review’s fixes', () => {
  it('takes the newest ready Library file by name, and never a folder', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'new.pdf'), 'new')
    writeFileSync(join(dir, 'old.pdf'), 'old')
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(dir, 'a-folder'))
    // Newest first, as the store lists them; the newest one is still being written.
    const files = [
      { id: 'writing', name: 'report.pdf', mediaType: 'application/pdf', size: 1, state: 'writing' },
      { id: 'newer', name: 'report.pdf', mediaType: 'application/pdf', size: 3, state: 'ready' },
      { id: 'older', name: 'report.pdf', mediaType: 'application/pdf', size: 3, state: 'ready' },
      { id: 'dir', name: 'a-folder', mediaType: '', size: 0, state: 'ready' },
    ]
    const paths: Record<string, string> = { writing: join(dir, 'new.pdf'), newer: join(dir, 'new.pdf'), older: join(dir, 'old.pdf'), dir: join(dir, 'a-folder') }
    const app = { content: { libraryFiles: { get: (id: string) => files.find((f) => f.id === id) ?? null, listByChat: () => files, pathOf: (id: string) => paths[id] } } } as unknown as AppContext
    expect(companionFile(app, ctx, 'library:report.pdf').path).toBe(join(dir, 'new.pdf'))
    expect(() => companionFile(app, ctx, 'library:writing')).toThrow(/ready/)
    expect(() => companionFile(app, ctx, 'library:dir')).toThrow(/folder, not a file/)
  })

  it('puts the file card in the reply that made it', async () => {
    const { app } = appWith(tmp())
    const emit = vi.fn()
    await companionHandoff(app, { chatId: 'c1', companionId: 'pip', emit, turnId: 'turn-7' }).deliver({ name: 'a.txt', type: 'text/plain', bytes: new Uint8Array([1]) })
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'file-produced', turnId: 'turn-7' }))
  })

  it('opens in a normal window when the focused one is private, and says so when there is none', async () => {
    const { openForCompanion } = await import('../src/main/packs/companionFiles')
    const { registerOpenWith } = await import('../src/main/openWith')
    const { app } = appWith(tmp())
    const opened: unknown[] = []
    const off = registerOpenWith({ id: 'pack:pdf-tools/pdfs', title: 'PDF tools', owner: 'PDF tools', icon: null, accept: ['application/pdf'], open: (_files, win) => void opened.push(win) })
    try {
      const priv = { kind: 'private' }
      const normal = { kind: 'normal' }
      const withWindows = (focused: unknown, all: unknown[]): AppContext => ({ ...app, windows: { focused: () => focused, all: () => all } }) as unknown as AppContext
      await openForCompanion(withWindows(priv, [priv, normal]), ctx, 'library:lib1', undefined)
      expect(opened).toEqual([normal])
      await expect(openForCompanion(withWindows(priv, [priv]), ctx, 'library:lib1', undefined)).rejects.toThrow(/not private/)
    } finally {
      off()
    }
  })

  it('reads a broken escape in an address as it is', async () => {
    const { lastSegment } = await import('../src/main/packs/runtime')
    expect(lastSegment('/files/report%E0%A4.pdf')).toBe('report%E0%A4.pdf')
    expect(lastSegment('/files/My%20report.pdf')).toBe('My report.pdf')
    expect(lastSegment('/')).toBe('')
  })

  it('peeks outputs until a call goes through, and revokes grants made for one that didn’t', async () => {
    const { Outbox } = await import('../src/main/packs/fileRefs')
    const { OpenedFiles } = await import('../src/main/packs/opened')
    const box = new Outbox()
    const ref = box.put('caller', { name: 'a.txt', type: 'text/plain', bytes: new Uint8Array([1]) })
    expect(box.peek('caller', ref.$file)?.name).toBe('a.txt')
    expect(box.peek('caller', ref.$file)?.name).toBe('a.txt')
    expect(box.peek('other', ref.$file)).toBeNull()
    box.drop('other', [ref.$file])
    expect(box.peek('caller', ref.$file)).not.toBeNull()
    box.drop('caller', [ref.$file])
    expect(box.peek('caller', ref.$file)).toBeNull()
    const opened = new OpenedFiles()
    const [grant] = opened.grant('provider', '', [{ name: 'a.txt', type: 'text/plain', size: 1, bytes: new Uint8Array([1]) }])
    const token = /opened\/([0-9a-f]{32})\//.exec(grant?.url ?? '')?.[1] as string
    opened.revoke('someone-else', [grant?.url as string])
    expect(opened.resolve('provider', token)).not.toBeNull()
    opened.revoke('provider', [grant?.url as string])
    expect(opened.resolve('provider', token)).toBeNull()
    expect(() => opened.check([{ name: 'huge', type: '', size: 600 * 1024 * 1024 }])).toThrow(/too big/)
  })
})

describe('a private window’s downloads (SH-32b)', () => {
  it('are no file of the companion’s, by id or by name', async () => {
    const { EventEmitter } = await import('node:events')
    const { DownloadManager } = await import('../src/main/downloads')
    const root = tmp()
    const folder = join(root, 'Downloads')
    const { mkdirSync } = await import('node:fs')
    mkdirSync(folder)
    class FakeItem extends EventEmitter {
      savePath = ''
      constructor(readonly name: string) {
        super()
      }
      getFilename = (): string => this.name
      getURL = (): string => `https://files.example.com/${this.name}`
      getMimeType = (): string => 'application/pdf'
      getTotalBytes = (): number => 4
      getReceivedBytes = (): number => 4
      setSavePath = (path: string): void => void (this.savePath = path)
      finish(): void {
        writeFileSync(this.savePath, 'pdf!')
        this.emit('done', {}, 'completed')
      }
    }
    const normal = new EventEmitter()
    const privateSession = new EventEmitter()
    const manager = new DownloadManager(normal as never, join(root, 'data'), folder, {
      prefs: () => ({ downloadDir: null, askWhereToSave: false }),
      origin: () => ({ tabId: null, byAgent: false, windowId: null }),
      classify: () => 'none',
      broadcast: () => undefined,
      notify: () => undefined,
      appFocused: () => true,
    })
    manager.attach(privateSession as never, true)
    const secret = new FakeItem('secret.pdf')
    privateSession.emit('will-download', {}, secret, null)
    const open = new FakeItem('open.pdf')
    normal.emit('will-download', {}, open, null)
    secret.finish()
    open.finish()
    await new Promise((resolve) => setTimeout(resolve, 20))
    const secretId = manager.list().find((d) => d.filename === 'secret.pdf')!.id
    const { app } = appWith(tmp())
    expect(companionFile(app, ctx, 'download:open.pdf')).toMatchObject({ name: 'open.pdf', type: 'application/pdf' })
    expect(() => companionFile(app, ctx, `download:${secretId}`)).toThrow(/no download/)
    expect(() => companionFile(app, ctx, 'download:secret.pdf')).toThrow(/no download/)
  })
})
