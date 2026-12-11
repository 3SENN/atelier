/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false },
  session: { fromPartition: () => ({}) },
}))

import { PACK_MANIFEST_FILE, acceptLabel, acceptsFile, describePackPermissions, packAppAt, type PackApp, type PackManifest } from '@shared/packs'
import { validatePack, type PackFiles } from '../src/main/packs/manifest'
import { OpenedFiles } from '../src/main/packs/opened'
import { servePack, type PackFileSource } from '../src/main/packs/sandbox'
import { PackStore } from '../src/main/packs/store'
import { openWithTargets, registerOpenWith } from '../src/main/openWith'

// Open with (PK-19) and Atelier's own packs (PK-20): which files an app takes,
// how they reach only that app's origin, and the packs earlier versions
// carried, which now come from the community index.

const dirs: string[] = []
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'atelier-open-with-test-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const app = (over: Partial<PackApp> = {}): PackApp => ({ id: 'main', name: 'Image tools', root: 'app', entry: 'index.html', build: 'kit', kind: 'tool', kit: 1, ...over })

const manifest = (over: Partial<PackManifest> = {}): PackManifest => ({
  format: 'atelier-pack',
  manifestVersion: 2,
  id: 'image-tools',
  name: 'Image tools',
  version: '1.0.0',
  description: 'Converts pictures.',
  contributes: { apps: [app()], openWith: [{ id: 'images', app: 'main', accept: ['image/*', '.heic'] }] },
  permissions: { sites: [], network: [], pageScripts: false, notifications: false, model: false, clipboard: false },
  ...over,
})

const PAGE = '<!doctype html><html><head><title>x</title></head><body></body></html>'
const files = (m: PackManifest): PackFiles =>
  new Map([
    [PACK_MANIFEST_FILE, Buffer.from(JSON.stringify(m))],
    ['app/index.html', Buffer.from(PAGE)],
  ])

describe('which files an Open with entry takes (PK-19)', () => {
  it('matches exact types, families and extensions', () => {
    expect(acceptsFile(['image/*'], 'a.png', 'image/png')).toBe(true)
    expect(acceptsFile(['image/png'], 'a.png', 'image/png; charset=binary')).toBe(true)
    expect(acceptsFile(['image/png'], 'a.jpg', 'image/jpeg')).toBe(false)
    expect(acceptsFile(['.csv'], 'Report.CSV', '')).toBe(true)
    expect(acceptsFile(['text/csv'], 'report.csv', '')).toBe(false)
    expect(acceptsFile(['image/*'], 'notes.txt', 'text/plain')).toBe(false)
  })

  it('words accept entries for the review', () => {
    expect(acceptLabel('.csv')).toBe('CSV')
    expect(acceptLabel('image/png')).toBe('PNG')
    expect(acceptLabel('image/*')).toBe('image/*')
    expect(acceptLabel('image/svg+xml')).toBe('SVG')
    expect(acceptLabel('application/json')).toBe('JSON')
  })

  it('accepts openWith and image menus in a version 2 manifest, and names what it opens in the review', () => {
    const m = manifest({ contributes: { apps: [app()], openWith: [{ id: 'images', app: 'main', accept: ['image/*', '.heic'] }], menus: [{ id: 'edit', title: 'Edit image', context: 'image', run: 'app:main' }] } })
    const check = validatePack(files(m))
    expect(check.ok).toBe(true)
    const line = describePackPermissions(m).find((l) => l.kind === 'openWith')
    expect(line?.level).toBe('info')
    expect(String(line?.vars.types)).toMatch(/image\/\*/)
    expect(String(line?.vars.types)).toMatch(/HEIC/)
  })

  it('refuses an openWith for an app it doesn’t have, a version 1 manifest, and accept entries that aren’t types', () => {
    const noApp = validatePack(files(manifest({ contributes: { apps: [app()], openWith: [{ id: 'x', app: 'other', accept: ['image/*'] }] } })))
    expect(noApp.ok).toBe(false)
    expect(noApp.ok ? '' : noApp.problems.join(' ')).toMatch(/no app "other"/)
    const v1 = validatePack(files(manifest({ manifestVersion: 1 })))
    expect(v1.ok).toBe(false)
    for (const bad of ['*', '*/*', 'image', '../x', 'image/png;x']) {
      expect(validatePack(files(manifest({ contributes: { apps: [app()], openWith: [{ id: 'x', app: 'main', accept: [bad] }] } }))).ok, bad).toBe(false)
    }
  })
})

describe('the Open with registry', () => {
  it('lists the browser’s own targets first, then by title, and only those taking every file', () => {
    const offs = [
      registerOpenWith({ id: 'pack:z/a', title: 'Zebra', owner: 'Z', icon: null, accept: ['image/*'], open: () => undefined }),
      registerOpenWith({ id: 'pack:a/a', title: 'Alpaca', owner: 'A', icon: null, accept: ['image/png'], open: () => undefined }),
      registerOpenWith({ id: 'files:viewer', title: 'Viewer', owner: null, icon: null, accept: ['image/*', 'text/*'], open: () => undefined }),
    ]
    try {
      expect(openWithTargets([{ name: 'a.png', type: 'image/png' }]).map((t) => t.id)).toEqual(['files:viewer', 'pack:a/a', 'pack:z/a'])
      expect(openWithTargets([{ name: 'a.png', type: 'image/png' }, { name: 'b.jpg', type: 'image/jpeg' }]).map((t) => t.id)).toEqual(['files:viewer', 'pack:z/a'])
      expect(openWithTargets([])).toEqual([])
    } finally {
      for (const off of offs) off()
    }
    expect(openWithTargets([{ name: 'a.png', type: 'image/png' }])).toEqual([])
  })
})

describe('files handed to an app', () => {
  const file = (name = 'cat.png', over: Record<string, unknown> = {}) => ({ name, type: 'image/png', size: 3, bytes: new Uint8Array([1, 2, 3]), ...over })

  it('grants unguessable, read-only addresses in the app’s own origin only', () => {
    const opened = new OpenedFiles()
    const [granted] = opened.grant('image-tools', 'main', [file()])
    expect(granted?.url).toMatch(/^atelier-pack:\/\/image-tools\/__atelier\/opened\/[0-9a-f]{32}\/cat\.png$/)
    const token = /opened\/([0-9a-f]{32})\//.exec(granted?.url ?? '')?.[1] as string
    expect(opened.resolve('image-tools', token)?.bytes).toEqual(new Uint8Array([1, 2, 3]))
    expect(opened.resolve('other-pack', token)).toBeNull()
    opened.forgetPack('image-tools')
    expect(opened.resolve('image-tools', token)).toBeNull()
  })

  it('keeps batches until the app’s page asks, and knows which pages listen', () => {
    const opened = new OpenedFiles()
    opened.queue('image-tools', 'main', opened.grant('image-tools', 'main', [file('a.png')]))
    opened.queue('image-tools', 'main', opened.grant('image-tools', 'main', [file('b.png')]))
    expect(opened.listens(7, 'image-tools', 'main')).toBe(false)
    expect(opened.take('image-tools', 'main', 7).map((f) => f.name)).toEqual(['a.png', 'b.png'])
    expect(opened.listens(7, 'image-tools', 'main')).toBe(true)
    expect(opened.take('image-tools', 'main', 7)).toEqual([])
    opened.forgetPage(7)
    expect(opened.listens(7, 'image-tools', 'main')).toBe(false)
  })

  it('lets grants expire and refuses too many or too big', () => {
    let now = 0
    const opened = new OpenedFiles(() => now)
    const [granted] = opened.grant('image-tools', 'main', [file()])
    const token = /opened\/([0-9a-f]{32})\//.exec(granted?.url ?? '')?.[1] as string
    now = 13 * 60 * 60 * 1000
    expect(opened.resolve('image-tools', token)).toBeNull()
    expect(() => opened.grant('image-tools', 'main', Array.from({ length: 51 }, (_, i) => file(`${i}.png`)))).toThrow()
    expect(() => opened.grant('image-tools', 'main', [file('huge.png', { size: 600 * 1024 * 1024 })])).toThrow()
  })

  it('serves a granted file as data with its own type, never as a page that runs, and nothing else under opened/', async () => {
    const opened = new OpenedFiles()
    const dir = tmp()
    const path = join(dir, 'report.csv')
    writeFileSync(path, 'a,b\n1,2\n')
    const [onDisk] = opened.grant('data-tools', 'main', [{ name: 'report.csv', type: 'text/csv', size: 8, path }])
    const [inMemory] = opened.grant('data-tools', 'main', [file('cat.png')])
    const apps = [app()]
    const source: PackFileSource = { file: () => null, appAt: (_id, p) => packAppAt(apps, p), toolHost: () => null, opened: (packId, token) => opened.resolve(packId, token) }
    const csv = await servePack(source, 'data-tools', onDisk?.url as string)
    expect(csv.status).toBe(200)
    expect(csv.headers.get('content-type')).toBe('text/csv')
    expect(csv.headers.get('content-security-policy')).toMatch(/sandbox/)
    expect(await csv.text()).toBe('a,b\n1,2\n')
    const ranged = await servePack(source, 'data-tools', onDisk?.url as string, 'installed', 'bytes=0-2')
    expect(ranged.status).toBe(206)
    expect(await ranged.text()).toBe('a,b')
    const png = await servePack(source, 'data-tools', inMemory?.url as string)
    expect(new Uint8Array(await png.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
    // Another pack's origin, a test run, or a made-up token: nothing.
    expect((await servePack(source, 'image-tools', (onDisk?.url as string).replace('data-tools', 'image-tools'))).status).toBe(404)
    expect((await servePack(source, 'data-tools', onDisk?.url as string, 'test')).status).toBe(404)
    expect((await servePack(source, 'data-tools', `atelier-pack://data-tools/__atelier/opened/${'0'.repeat(32)}/x`)).status).toBe(404)
  })
})

describe('Atelier’s own packs (PK-20)', () => {
  it('come from the community index: the browser carries none, and FEATURED_PACKS says what their sources do', async () => {
    const { readdirSync, existsSync } = await import('node:fs')
    const { readPackFolder } = await import('../src/main/packs/files')
    const { FEATURED_PACKS } = await import('@shared/packs')
    const { firstPartyPacks } = await import('../src/main/packs/firstParty')
    // Only the built-in skills' switch comes with the browser.
    expect(firstPartyPacks().map((p) => JSON.parse(String(p.files.get(PACK_MANIFEST_FILE))).id)).toEqual(['atelier-builtin-skills'])
    const root = join(__dirname, '..', 'packs')
    const folders = readdirSync(root).filter((d) => existsSync(join(root, d, PACK_MANIFEST_FILE))).sort()
    expect(folders).toEqual(['atelier-example-reading-time', 'atelier-worlds', 'data-tools', 'image-tools', 'pdf-tools'])
    for (const id of folders) {
      const check = validatePack(readPackFolder(join(root, id)))
      expect(check.ok ? [] : check.problems, id).toEqual([])
      if (!check.ok) continue
      const m = check.pack.manifest
      expect(m.id).toBe(id)
      expect(m.author?.name, `${id} names its maker`).toBe('Atelier')
      expect(JSON.stringify(m), `${id} is published as it is`).not.toContain('{brand}')
      expect((m.contributes.apps ?? []).every((a) => a.build === 'kit'), `${id}’s apps are readable kit apps`).toBe(true)
      const info = FEATURED_PACKS.find((f) => f.id === id)
      if (!info) continue
      // What the browser shows before Add is what the pack does.
      expect(info.apps, id).toEqual((m.contributes.apps ?? []).map((a) => ({ id: a.id, name: a.name })))
      expect(info.accept, id).toEqual((m.contributes.openWith ?? []).flatMap((o) => o.accept))
    }
    // SEO is made in its own repository (github.com/3SENN/atelier-seo).
    expect(FEATURED_PACKS.map((f) => f.id).sort()).toEqual(['atelier-worlds', 'data-tools', 'image-tools', 'pdf-tools', 'seo'])
  })

  it('offers one an earlier version carried and that was on to add again, keeping its data, until it is added or dismissed', async () => {
    const dataDir = tmp()
    const carried = (id: string, enabledByDefault: boolean) => ({ files: files(manifest({ id, name: id })), enabledByDefault })
    const before = new PackStore(dataDir, { firstParty: [carried('seo', true), carried('image-tools', false)] })
    before.setEnabled('seo', true)
    before.writeStorage('seo', { projects: [1] })
    before.setFolder('seo', '/Users/someone/Reports')
    before.flush()
    const after = new PackStore(dataDir)
    expect(after.get('seo')).toBeUndefined()
    // Only the one that was on; the other was never used here.
    expect(after.moved()).toEqual(['seo'])
    expect(new PackStore(dataDir).moved()).toEqual(['seo'])
    // Added again from the index: everything it kept is there.
    after.install(files(manifest({ id: 'seo', name: 'SEO' })), { source: { kind: 'index', url: 'https://index.test/index.json' }, signature: 'unsigned', keyId: null, enable: true })
    expect(after.storage('seo')).toEqual({ projects: [1] })
    // And what it was given here, such as its folder, comes back with it.
    expect(after.get('seo')?.entry.folder).toBe('/Users/someone/Reports')
    expect(after.moved()).toEqual([])
    const other = new PackStore(tmp(), { firstParty: [carried('pdf-tools', true)] })
    expect(other.get('pdf-tools')).toBeDefined()
  })

  it('forgets one dismissed', () => {
    const dataDir = tmp()
    new PackStore(dataDir, { firstParty: [{ files: files(manifest({ id: 'pdf-tools', name: 'PDF tools' })), enabledByDefault: true }] }).setEnabled('pdf-tools', true)
    const store = new PackStore(dataDir)
    expect(store.moved()).toEqual(['pdf-tools'])
    store.dismissMoved('pdf-tools')
    expect(new PackStore(dataDir).moved()).toEqual([])
  })

  it('installs under a featured id like any pack: the service checks its key (packIndex.test.ts)', () => {
    const store = new PackStore(tmp())
    expect(store.install(files(manifest()), { source: { kind: 'index', url: 'https://index.test/index.json' }, signature: 'unsigned', keyId: null, enable: true }).firstParty).toBe(false)
  })

  it('keeps one off Featured only where the policy says so, by id or by closing the community index', async () => {
    const { parsePolicy, featuredOffered, featuredRefusal } = await import('../src/main/packs/policy')
    const { DEFAULT_PACK_INDEXES } = await import('@shared/packs')
    expect(featuredRefusal(parsePolicy({ Unrelated: 1 }, 't').policy, 'image-tools')).toBeNull()
    expect(featuredOffered(parsePolicy({ PackBlocklist: ['image-tools'] }, 't').policy, 'image-tools')).toBe(false)
    expect(featuredOffered(parsePolicy({ PackAllowlist: ['something-else'] }, 't').policy, 'image-tools')).toBe(false)
    expect(featuredOffered(parsePolicy({ PackIndexes: JSON.stringify([{ url: 'https://apps.contoso.test/index.json', name: 'Contoso' }]) }, 't').policy, 'image-tools')).toBe(false)
    expect(featuredOffered(parsePolicy({ PackIndexes: JSON.stringify([{ url: DEFAULT_PACK_INDEXES[0]?.url, name: 'Community' }]) }, 't').policy, 'image-tools')).toBe(true)
  })
})

describe('the review’s fixes: drafts and grants', () => {
  it('sees a draft edited in its folder by hand', () => {
    const store = new PackStore(tmp())
    store.createDraft({ id: 'scratch', name: 'Scratch', description: 'Draft.' })
    const before = store.draftLook('scratch')
    expect(store.draftLook('scratch')).toBe(before)
    const m = JSON.parse(String(store.draft('scratch').files?.get(PACK_MANIFEST_FILE))) as PackManifest
    writeFileSync(join(store.draftDir('scratch'), PACK_MANIFEST_FILE), JSON.stringify({ ...m, name: 'Renamed by hand', description: 'Edited in an editor, a little longer.' }))
    expect(store.draftLook('scratch').manifest?.name).toBe('Renamed by hand')
  })

  it('checks every size before granting any, and lets go of in-memory files when their app’s last page closes', () => {
    const opened = new OpenedFiles()
    const ok = { name: 'a.png', type: 'image/png', size: 3, bytes: new Uint8Array([1, 2, 3]) }
    expect(() => opened.grant('image-tools', 'main', [ok, { ...ok, name: 'huge.png', size: 600 * 1024 * 1024 }])).toThrow(/huge\.png/)
    // Shown to a page, then the page closes: the in-memory copy goes; a file on disk stays granted.
    const [shown] = opened.grant('image-tools', 'main', [ok])
    const [onDisk] = opened.grant('image-tools', 'main', [{ name: 'b.png', type: 'image/png', size: 3, path: join(tmp(), 'b.png') }])
    const tokenOf = (url: string | undefined): string => /opened\/([0-9a-f]{32})\//.exec(url ?? '')?.[1] as string
    opened.take('image-tools', 'main', 1)
    opened.queue('image-tools', 'main', opened.grant('image-tools', 'main', [{ ...ok, name: 'waiting.png' }]))
    opened.forgetPage(1)
    expect(opened.resolve('image-tools', tokenOf(shown?.url))).toBeNull()
    expect(opened.resolve('image-tools', tokenOf(onDisk?.url))).not.toBeNull()
    // The batch still waiting for a page stays.
    const later = opened.take('image-tools', 'main', 2)
    expect(later.map((f) => f.name)).toEqual(['waiting.png'])
    expect(opened.resolve('image-tools', tokenOf(later[0]?.url))).not.toBeNull()
  })
})

describe('files through services (PK-22)', () => {
  it('finds and swaps $file placeholders, and keeps outputs for their own pack once', async () => {
    const { Outbox, findFileRefs, isFileRef, outputName, swapFileRefs } = await import('../src/main/packs/fileRefs')
    const input = { files: [{ $file: 'library:1' }, { $file: 'download:2' }], options: { $file: 'x', extra: 1 }, note: 'a' }
    expect(findFileRefs(input)).toEqual(['library:1', 'download:2'])
    expect(isFileRef({ $file: 'a' })).toBe(true)
    expect(isFileRef({ $file: 1 })).toBe(false)
    const swapped = await swapFileRefs(input, async (ref) => ({ got: ref }))
    expect(swapped).toEqual({ files: [{ got: 'library:1' }, { got: 'download:2' }], options: { $file: 'x', extra: 1 }, note: 'a' })
    const box = new Outbox()
    const ref = box.put('pdf-tools', { name: 'merged.pdf', type: 'application/pdf', bytes: new Uint8Array([1]) })
    expect(ref.$file).toMatch(/^out:[0-9a-f]{32}$/)
    expect(box.take('image-tools', ref.$file)).toBeNull()
    expect(box.take('pdf-tools', ref.$file)?.name).toBe('merged.pdf')
    expect(box.take('pdf-tools', ref.$file)).toBeNull()
    expect(outputName('../../etc/passwd')).toBe('passwd')
    expect(outputName('..hidden')).toBe('hidden')
    expect(outputName('')).toBe('file')
  })

  it('takes a file only in a field its schema marks x-atelier-file, and names any other', async () => {
    const { unmarkedFileRef } = await import('../src/main/packs/fileRefs')
    const schema = {
      type: 'object',
      properties: {
        file: { type: 'object', 'x-atelier-file': true },
        files: { type: 'array', items: { type: 'object', 'x-atelier-file': true } },
        pair: { type: 'array', prefixItems: [{ $ref: '#/$defs/file' }, { type: 'string' }] },
        either: { anyOf: [{ type: 'string' }, { type: 'object', 'x-atelier-file': true }] },
        options: { type: 'object' },
      },
      $defs: { file: { type: 'object', 'x-atelier-file': true } },
    }
    expect(unmarkedFileRef({ file: { $file: 'a' }, files: [{ $file: 'b' }, { $file: 'c' }], pair: [{ $file: 'd' }, 'x'], either: { $file: 'e' }, options: { size: 2 } }, schema)).toBeNull()
    expect(unmarkedFileRef({ options: { $file: 'x' } }, schema)).toBe('options')
    expect(unmarkedFileRef({ pair: ['x', { $file: 'y' }] }, schema)).toBe('pair[1]')
    expect(unmarkedFileRef({ extra: { inner: [{ $file: 'z' }] } }, schema)).toBe('extra.inner[0]')
    expect(unmarkedFileRef({ $file: 'top' }, schema)).toBe('input')
    expect(unmarkedFileRef({ file: { $file: 'a' } }, { type: 'object' })).toBe('file')
    expect(unmarkedFileRef({ note: 'no files' }, { type: 'object' })).toBeNull()
  })

  it('lets every file field of the featured packs take files, as they mark them (PK-20)', async () => {
    const { readFileSync } = await import('node:fs')
    const { unmarkedFileRef } = await import('../src/main/packs/fileRefs')
    type Field = { 'x-atelier-file'?: boolean; items?: { 'x-atelier-file'?: boolean } }
    for (const id of ['pdf-tools', 'data-tools', 'image-tools']) {
      const manifest = JSON.parse(readFileSync(join(__dirname, '..', 'packs', id, 'atelier-pack.json'), 'utf8')) as PackManifest
      let fields = 0
      for (const svc of manifest.provides ?? []) {
        for (const [method, spec] of Object.entries(svc.methods)) {
          const input: Record<string, unknown> = {}
          for (const [key, field] of Object.entries((spec.input.properties ?? {}) as Record<string, Field>)) {
            if (field['x-atelier-file'] === true) input[key] = { $file: 'library:1' }
            else if (field.items?.['x-atelier-file'] === true) input[key] = [{ $file: 'library:1' }, { $file: 'library:2' }]
            else continue
            fields++
          }
          expect(unmarkedFileRef(input, spec.input), `${id} ${svc.service}.${method}`).toBeNull()
        }
      }
      expect(fields, id).toBeGreaterThan(0)
    }
  })
})
