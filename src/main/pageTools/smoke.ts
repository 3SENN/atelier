/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The page tools and Open with end to end in the real app
// (ATELIER_SMOKE_ONLY=PAGE-TOOLS): a picture converts to WebP in the sandboxed
// renderer with its metadata gone (PT-01); the whole of a long page is captured
// beyond what shows (PT-02); a pack app that declares openWith is offered for a
// CSV next to the browser's viewer, gets the file through atelier.files.onOpen,
// in its tab, and more while it's open, with the browser's accent and mode on
// its page (PK-19, PK-21); the featured packs add with one click, load from
// their folder and go back to Featured when removed (PK-20).
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { nativeImage, type WebContents } from 'electron'
import { FEATURED_PACKS, NO_PACK_PERMISSIONS, PACK_MANIFEST_FILE, packUrl, type PackManifest } from '@shared/packs'
import { sniffImageType } from '@shared/pageTools'
import { hasExif, hasGps } from '../intake/exif'
import { sharedPreprocessor } from '../intake/preprocess'
import { openWithTargetId, openWithTargets } from '../openWith'
import { packsRuntime } from '../packs/feature'
import { encodeArchive } from '../packs/files'
import type { PackFiles } from '../packs/manifest'
import type { FileHandoff } from '../packs/runtime'
import type { SmokeContext, SmokeGroup } from '../smokeBrowser/types'
import { assert, waitFor } from '../smokeKit'
import { waitForPage } from '../smokeLoad'
import type { Tab } from '../tabs'
import { captureFullPage } from './capture'

const OPENER_ID = 'smoke-opener'
const js = <T>(wc: WebContents, code: string): Promise<T> => wc.executeJavaScript(code, true) as Promise<T>

function need(): NonNullable<ReturnType<typeof packsRuntime>> {
  const running = packsRuntime()
  assert(running, 'the packs runtime is not running')
  return running
}

/** An app that opens CSV files and keeps what it was sent on window.__opened. */
function openerFixture(): PackFiles {
  const manifest: PackManifest = {
    format: 'atelier-pack',
    manifestVersion: 2,
    id: OPENER_ID,
    name: 'Smoke opener',
    version: '1.0.0',
    description: 'Opens CSV files for the smoke test.',
    contributes: { apps: [{ id: 'main', name: 'Smoke opener', root: 'app', entry: 'index.html', build: 'kit', kind: 'tool' }], openWith: [{ id: 'csv', app: 'main', accept: ['.csv', 'text/csv'] }] },
    permissions: { ...NO_PACK_PERMISSIONS },
  }
  return new Map([
    [PACK_MANIFEST_FILE, Buffer.from(JSON.stringify(manifest, null, 2))],
    ['app/index.html', Buffer.from('<!doctype html><html><head><meta charset="utf-8"><title>Opener</title></head><body><p>Opener</p><script type="module" src="./main.js"></script></body></html>')],
    [
      'app/main.js',
      Buffer.from(
        "window.__opened = []\natelier.files.onOpen(async (files) => { for (const f of files) window.__opened.push({ name: f.name, type: f.type, size: f.size, url: f.url, text: await (await fetch(f.url)).text() }) })\ndocument.title = 'ready'\n",
      ),
    ],
  ])
}

async function convertsPictures(): Promise<void> {
  const processor = sharedPreprocessor()
  assert(processor, 'the shared preprocessing renderer is not bound')
  // A JPEG with a GPS position in its EXIF, as a phone camera writes it.
  const { exifSegment, insertSegment } = await import('../intake/exif')
  const plain = nativeImage.createFromBitmap(Buffer.alloc(64 * 48 * 4, 0x80), { width: 64, height: 48 }).toJPEG(90)
  const tagged = insertSegment(new Uint8Array(plain), exifSegment({ orientation: 1, gps: true }))
  assert(hasGps(tagged), 'the fixture JPEG has no GPS to remove')
  const webp = await processor.encode(tagged, 'image/jpeg', 'image/webp')
  assert(sniffImageType(webp.bytes) === 'image/webp' && webp.width === 64 && webp.height === 48, `not a 64×48 WebP: ${sniffImageType(webp.bytes)} ${webp.width}×${webp.height}`)
  const png = await processor.encode(tagged, 'image/jpeg', 'image/png')
  assert(sniffImageType(png.bytes) === 'image/png', 'PNG conversion failed')
  const jpeg = await processor.encode(webp.bytes, 'image/webp', 'image/jpeg')
  assert(!hasExif(jpeg.bytes) && !hasGps(jpeg.bytes), 'a converted picture kept its metadata')
}

async function capturesWholePage(ctx: SmokeContext): Promise<void> {
  ctx.server.page('/page-tools/long', '<!doctype html><html><head><meta charset="utf-8"><title>Long</title></head><body style="margin:0"><div style="height:4000px;background:linear-gradient(#e33,#33e)">long</div></body></html>')
  const tab = ctx.tabs.create(`${ctx.server.http}/page-tools/long`, { activate: true })
  try {
    await waitForPage(tab.view.webContents, 'the long page', 10_000, (at) => at.includes('/page-tools/long'))
    await waitFor(() => js<boolean>(tab.view.webContents, 'document.readyState === "complete"').catch(() => false), 8000, 'the long page to load')
    const viewport = await js<number>(tab.view.webContents, 'innerHeight')
    const { png, trimmed } = await captureFullPage(tab.view.webContents, 1)
    assert(sniffImageType(png) === 'image/png', 'the full page is not a PNG')
    const height = png.readUInt32BE(20)
    assert(height >= 4000 && height > viewport, `the capture is ${height} px tall for a 4000 px page (viewport ${viewport})`)
    assert(trimmed === null, 'a 4000 px page was trimmed')
  } finally {
    ctx.tabs.close(tab.id)
  }
}

async function opensWith(ctx: SmokeContext): Promise<void> {
  const { service, runtime } = need()
  if (service.stateNow().packs.some((p) => p.id === OPENER_ID)) service.remove(OPENER_ID)
  const review = service.reviewArchive(encodeArchive(openerFixture(), null), { kind: 'file' })
  assert(review.problems.length === 0, `the opener fixture has problems: ${review.problems.join('; ')}`)
  assert(review.permissions.some((l) => l.kind === 'openWith'), 'the review does not say what the app opens')
  service.confirmInstall(review.token)
  let tab: Tab | undefined
  try {
    await waitFor(() => runtime.isRunning(OPENER_ID), 5000, 'the opener to run')
    const dir = mkdtempSync(join(tmpdir(), 'atelier-smoke-open-with-'))
    const first = join(dir, 'scores.csv')
    const second = join(dir, 'more.csv')
    writeFileSync(first, 'name,points\nPip,7\n')
    writeFileSync(second, 'name,points\nMo,3\n')
    const targets = openWithTargets([{ name: 'scores.csv', type: 'text/csv' }])
    assert(targets[0]?.id === 'files:viewer', `the browser’s viewer is not offered first: ${targets.map((t) => t.id).join(', ')}`)
    assert(targets.some((t) => t.id === `pack:${OPENER_ID}/csv`), 'the pack’s app is not offered for a CSV')
    assert(!openWithTargets([{ name: 'cat.png', type: 'image/png' }]).some((t) => t.id.startsWith(`pack:${OPENER_ID}/`)), 'the CSV app is offered for a picture')

    assert(await openWithTargetId(`pack:${OPENER_ID}/csv`, [{ name: 'scores.csv', type: 'text/csv', size: 18, path: first }], null), 'Open with did not reach the app')
    const url = packUrl(OPENER_ID, 'app/index.html')
    await waitFor(() => {
      tab = ctx.tabs.all().find((t) => t.requestedUrl === url)
      return Boolean(tab)
    }, 5000, 'the opener’s tab')
    const wc = (tab as Tab).view.webContents
    await waitFor(() => js<number>(wc, 'window.__opened ? window.__opened.length : 0').then((n) => n === 1).catch(() => false), 10_000, 'the app to get the file')
    const got = await js<Array<{ name: string; type: string; text: string; url: string }>>(wc, 'window.__opened')
    assert(got[0]?.name === 'scores.csv' && got[0].text === 'name,points\nPip,7\n' && got[0].type === 'text/csv', `the app got ${JSON.stringify(got)}`)
    // The browser's look is on the page before its scripts ran (PK-21).
    const look = await js<{ accent: string; theme: string | undefined }>(wc, "({ accent: getComputedStyle(document.documentElement).getPropertyValue('--companion-accent-light').trim(), theme: document.documentElement.dataset.atelierTheme })")
    assert(/^#[0-9a-f]{6}$/i.test(look.accent) && (look.theme === 'light' || look.theme === 'dark'), `the page doesn’t have the browser’s look: ${JSON.stringify(look)}`)

    // More while it's open: the same page gets it, no second tab.
    assert(await openWithTargetId(`pack:${OPENER_ID}/csv`, [{ name: 'more.csv', type: 'text/csv', size: 16, path: second }], null), 'the second Open with did not reach the app')
    await waitFor(() => js<number>(wc, 'window.__opened.length').then((n) => n === 2).catch(() => false), 10_000, 'the open app to get the second file')
    assert(ctx.tabs.all().filter((t) => t.requestedUrl === url).length === 1, 'a second tab opened for the second file')
    // Nothing else under opened/ answers.
    const stranger = await js<number>(wc, `fetch(location.origin + '/__atelier/opened/${'0'.repeat(32)}/x.csv').then((r) => r.status)`)
    assert(stranger === 404, `a made-up token answered ${stranger}`)
  } finally {
    if (tab) ctx.tabs.close(tab.id)
    service.remove(OPENER_ID)
  }
  // The packs sync after the change (in a microtask, before any menu can ask over IPC).
  await waitFor(() => !openWithTargets([{ name: 'scores.csv', type: 'text/csv' }]).some((t) => t.id.startsWith(`pack:${OPENER_ID}/`)), 2000, 'a removed pack to stop being offered')
}

/** A featured pack's app gets a file through Open with and shows it: a picture converted in its worker, a CSV as a table. */
async function opensItsFile(ctx: SmokeContext, id: string): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), `atelier-smoke-${id}-`))
  const isData = id === 'data-tools'
  if (id === 'pdf-tools') {
    // A two-page PDF, made here; the app draws its pages as thumbnails (pdf.js, in the app's own origin).
    const { PDFDocument } = await import('pdf-lib')
    const doc = await PDFDocument.create()
    doc.addPage([300, 400])
    doc.addPage([300, 400])
    const pdf = join(dir, 'two-pages.pdf')
    writeFileSync(pdf, await doc.save())
    const { statSync } = await import('node:fs')
    assert(await openWithTargetId(`pack:${id}/pdfs`, [{ name: 'two-pages.pdf', type: 'application/pdf', size: statSync(pdf).size, path: pdf }], null), 'Open with did not reach PDF tools')
    let tab: Tab | undefined
    await waitFor(() => {
      tab = ctx.tabs.all().find((t) => t.requestedUrl.startsWith(`atelier-pack://${id}/app/`))
      return Boolean(tab)
    }, 5000, 'PDF tools’ tab')
    const wc = (tab as Tab).view.webContents
    await waitFor(() => js<number>(wc, "document.querySelectorAll('#pages .tile__img:not([hidden])').length").then((n) => n >= 2).catch(() => false), 20_000, 'PDF tools to draw both pages')
    return
  }
  const path = join(dir, isData ? 'scores.csv' : 'gradient.png')
  if (isData) writeFileSync(path, ['name,points', 'Pipsqueak,7', 'Mo,3', ''].join('\n'))
  else {
    const pixels = Buffer.alloc(120 * 80 * 4)
    for (let i = 0; i < pixels.length; i += 4) pixels.set([i % 255, (i / 4) % 255, 128, 255], i)
    writeFileSync(path, nativeImage.createFromBitmap(pixels, { width: 120, height: 80 }).toPNG())
  }
  const target = openWithTargets([{ name: isData ? 'scores.csv' : 'gradient.png', type: isData ? 'text/csv' : 'image/png' }]).find((t) => t.id.startsWith(`pack:${id}/`))
  assert(target, `${id} isn’t offered for its file`)
  const { statSync } = await import('node:fs')
  assert(await openWithTargetId(target.id, [{ name: basename(path), type: isData ? 'text/csv' : 'image/png', size: statSync(path).size, path }], null), `Open with did not reach ${id}`)
  let tab: Tab | undefined
  await waitFor(() => {
    tab = ctx.tabs.all().find((t) => t.requestedUrl.startsWith(`atelier-pack://${id}/app/`))
    return Boolean(tab)
  }, 5000, `${id}’s tab`)
  const wc = (tab as Tab).view.webContents
  if (isData) {
    await waitFor(() => js<boolean>(wc, "document.body.innerText.includes('Pipsqueak')").catch(() => false), 15_000, 'Data tools to show the CSV as a table')
    return
  }
  // The picture is converted (in a module worker in the app's own origin) and its new size shown.
  await waitFor(() => js<boolean>(wc, "!!document.querySelector('.it-row .ax-badge')").catch(() => false), 15_000, 'Image tools to convert the picture')
  const worker = await js<string>(wc, "new Promise((done) => { const w = new Worker(new URL('./worker.js', location.href), { type: 'module' }); w.onerror = () => done('error'); setTimeout(() => { w.terminate(); done('ok') }, 1500) })")
  assert(worker === 'ok', 'a module worker does not load in a pack app’s origin')
}

/** A featured pack's service, as the companion calls it (PK-22): a file in through a ref, files and answers back. */
async function servesTheCompanion(id: string): Promise<void> {
  const { runtime } = need()
  const delivered: Array<{ name: string; type: string; bytes: Uint8Array }> = []
  const files: Record<string, { name: string; type: string; bytes: Uint8Array }> = {}
  const handoff = {
    resolve: async (ref: string) => {
      const f = files[ref]
      if (!f) throw new Error(`no fixture ${ref}`)
      return { name: f.name, type: f.type, size: f.bytes.length, bytes: f.bytes }
    },
    deliver: async (file: { name: string; type: string; bytes: Uint8Array }) => {
      delivered.push(file)
      return { saved: file.name }
    },
  }
  if (id === 'image-tools') {
    const pixels = Buffer.alloc(200 * 100 * 4)
    for (let i = 0; i < pixels.length; i += 4) pixels.set([200, (i / 4) % 255, 40, 255], i)
    files.pic = { name: 'banner.png', type: 'image/png', bytes: new Uint8Array(nativeImage.createFromBitmap(pixels, { width: 200, height: 100 }).toPNG()) }
    const info = (await runtime.callService('companion', 'image-tools', 'info', { files: [{ $file: 'pic' }] }, handoff)) as { results: Array<{ width?: number; height?: number }> }
    assert(info.results[0]?.width === 200 && info.results[0].height === 100, `image-tools.info: ${JSON.stringify(info)}`)
    const done = (await runtime.callService('companion', 'image-tools', 'convert', { files: [{ $file: 'pic' }], format: 'webp', percent: 50 }, handoff)) as { results: Array<{ width: number; height: number }> }
    assert(done.results[0]?.width === 100 && done.results[0].height === 50, `image-tools.convert: ${JSON.stringify(done).slice(0, 300)}`)
    assert(delivered.length === 1 && sniffImageType(delivered[0]?.bytes ?? new Uint8Array()) === 'image/webp', `image-tools.convert handed back ${delivered.map((d) => d.name).join(', ')}`)
    return
  }
  if (id === 'data-tools') {
    files.csv = { name: 'scores.csv', type: 'text/csv', bytes: new TextEncoder().encode(['name,points', 'Pip,7', 'Mo,3', 'Ada,12', ''].join('\n')) }
    const described = (await runtime.callService('companion', 'data-tools', 'describe', { file: { $file: 'csv' } }, handoff)) as { rows: number; columns: Array<{ name: string; type: string; max?: unknown }> }
    assert(described.rows === 3 && described.columns.some((c) => c.name === 'points' && c.type === 'number'), `data-tools.describe: ${JSON.stringify(described).slice(0, 300)}`)
    const top = (await runtime.callService('companion', 'data-tools', 'query', { file: { $file: 'csv' }, sort: { column: 'points', desc: true }, limit: 1 }, handoff)) as { rows: Array<Record<string, unknown>> }
    assert(JSON.stringify(top.rows[0] ?? {}).includes('Ada'), `data-tools.query: ${JSON.stringify(top).slice(0, 300)}`)
    await runtime.callService('companion', 'data-tools', 'convert', { file: { $file: 'csv' }, to: 'json' }, handoff)
    const json = JSON.parse(new TextDecoder().decode(delivered[0]?.bytes ?? new Uint8Array())) as Array<Record<string, unknown>>
    assert(Array.isArray(json) && json.length === 3, `data-tools.convert handed back ${delivered[0]?.name}: ${JSON.stringify(json).slice(0, 200)}`)
    return
  }
  if (id === 'pdf-tools') {
    const { PDFDocument } = await import('pdf-lib')
    const make = async (pages: number): Promise<Uint8Array> => {
      const doc = await PDFDocument.create()
      for (let i = 0; i < pages; i++) doc.addPage([200, 200])
      return doc.save()
    }
    files.a = { name: 'a.pdf', type: 'application/pdf', bytes: await make(2) }
    files.b = { name: 'b.pdf', type: 'application/pdf', bytes: await make(3) }
    const merged = (await runtime.callService('companion', 'pdf-tools', 'merge', { files: [{ $file: 'a' }, { $file: 'b' }] }, handoff)) as { pages: number }
    assert(merged.pages === 5 && delivered.length === 1, `pdf-tools.merge: ${JSON.stringify(merged)}`)
    const out = await PDFDocument.load(delivered[0]?.bytes ?? new Uint8Array())
    assert(out.getPageCount() === 5, `the merged PDF has ${out.getPageCount()} pages`)
    const info = (await runtime.callService('companion', 'pdf-tools', 'info', { file: { $file: 'b' } }, handoff)) as { pages: number }
    assert(info.pages === 3, `pdf-tools.info: ${JSON.stringify(info)}`)
  }
}

async function featuredAdd(ctx: SmokeContext): Promise<void> {
  const { service, runtime, store } = need()
  // The file tools; the SEO pack goes online and has its own check (packs/smoke.ts).
  const tools = new Set(FEATURED_PACKS.filter((p) => p.category === 'tools').map((p) => p.id))
  const featured = service.featured().filter((f) => tools.has(f.id))
  assert(featured.length === tools.size, `the featured file tools are missing (out/featured): ${featured.map((f) => f.id).join(', ')}`)
  for (const f of featured) {
    assert(!f.added && !store.get(f.id), `${f.id} was added before anyone asked`)
    const summary = service.addFeatured(f.id)
    try {
      assert(summary.featured && summary.enabled && summary.problems.length === 0, `${f.id} didn’t load cleanly: ${summary.problems.join('; ')}`)
      await waitFor(() => runtime.isRunning(f.id), 5000, `${f.id} to run`)
      assert(service.featured().find((x) => x.id === f.id)?.added === true, `${f.id} doesn’t read as added`)
      assert(store.file(f.id, 'app/index.html') === null && store.diskPath(f.id, 'app/index.html') !== null, `${f.id}’s app files are held in memory`)
      const sample = f.id === 'data-tools' ? { name: 'a.csv', type: 'text/csv' } : f.id === 'pdf-tools' ? { name: 'a.pdf', type: 'application/pdf' } : { name: 'a.png', type: 'image/png' }
      assert(f.opens.length > 0 && openWithTargets([sample]).some((t) => t.id.startsWith(`pack:${f.id}/`)), `${f.id} isn’t offered for its files`)
      await opensItsFile(ctx, f.id)
      await servesTheCompanion(f.id)
    } finally {
      for (const t of ctx.tabs.all()) if (t.requestedUrl.startsWith(`atelier-pack://${f.id}/`)) ctx.tabs.close(t.id)
      service.remove(f.id)
    }
    assert(service.featured().find((x) => x.id === f.id)?.added === false, `${f.id} didn’t go back to Featured`)
  }
}

const SERVICE_ID = 'smoke-files'
const CALLER_ID = 'smoke-caller'

/** A service that takes a file and hands back a new one (PK-22), and a pack that uses it. */
function fileServiceFixtures(): { provider: PackFiles; caller: PackFiles } {
  const provider: PackManifest = {
    format: 'atelier-pack',
    manifestVersion: 2,
    id: SERVICE_ID,
    name: 'Smoke files',
    version: '1.0.0',
    description: 'Doubles a text file for the smoke test.',
    contributes: {},
    permissions: { ...NO_PACK_PERMISSIONS },
    provides: [{ service: 'smoke-files', description: 'Doubles text files.', module: 'svc/files.js', agent: true, methods: { double: { description: 'Doubles a text file.', input: { type: 'object', properties: { file: { type: 'object', 'x-atelier-file': true } }, required: ['file'] } }, boom: { description: 'Always fails.', input: { type: 'object', properties: { file: { type: 'object', 'x-atelier-file': true } } } }, pair: { description: 'Joins two text files.', input: { type: 'object', properties: { a: { type: 'object', 'x-atelier-file': true }, b: { type: 'object', 'x-atelier-file': true } }, required: ['a', 'b'] } } } }],
  }
  const caller: PackManifest = {
    format: 'atelier-pack',
    manifestVersion: 2,
    id: CALLER_ID,
    name: 'Smoke caller',
    version: '1.0.0',
    description: 'Uses smoke-files with a file of its own.',
    contributes: { tools: [{ name: 'relay', description: 'Doubles a file through smoke-files.', inputSchema: { type: 'object' }, module: 'tools/relay.js' }] },
    permissions: { ...NO_PACK_PERMISSIONS },
    uses: ['smoke-files'],
  }
  return {
    provider: new Map([
      [PACK_MANIFEST_FILE, Buffer.from(JSON.stringify(provider, null, 2))],
      [
        'svc/files.js',
        Buffer.from(
          [
            'export async function double(input) {',
            '  const text = await (await fetch(input.file.url)).text()',
            "  const out = await atelier.files.output('doubled-' + input.file.name, new TextEncoder().encode(text + text), 'text/plain')",
            '  return { file: out, from: input.file.name, size: input.file.size }',
            '}',
            "export async function boom() { throw new Error('boom') }",
            'export async function pair(input) {',
            "  const read = async (f) => (await fetch(f.url)).text()",
            "  return { joined: (await read(input.a)) + '+' + (await read(input.b)) }",
            '}',
            '',
          ].join('\n'),
        ),
      ],
    ]),
    caller: new Map([
      [PACK_MANIFEST_FILE, Buffer.from(JSON.stringify(caller, null, 2))],
      [
        'tools/relay.js',
        Buffer.from(
          [
            '// Makes a file of its own, sends it on, and reads what comes back in its own origin.',
            'export async function run() {',
            "  const mine = await atelier.files.output('mine.txt', new TextEncoder().encode('ab'), 'text/plain')",
            '  // A call that fails leaves the output to use again; one call may name it twice.',
            "  const failed = await atelier.services.call('smoke-files', 'boom', { file: mine }).then(() => 'went', (err) => err.message)",
            "  const pair = await atelier.services.call('smoke-files', 'pair', { a: mine, b: mine })",
            "  const again = await atelier.services.call('smoke-files', 'pair', { a: mine, b: mine }).then(() => 'went', () => 'used up')",
            "  const fresh = await atelier.files.output('mine.txt', new TextEncoder().encode('ab'), 'text/plain')",
            "  const answer = await atelier.services.call('smoke-files', 'double', { file: fresh })",
            '  const back = await (await fetch(answer.file.url)).text()',
            '  return { back, url: answer.file.url, failed, joined: pair.joined, again }',
            '}',
            '',
          ].join('\n'),
        ),
      ],
    ]),
  }
}

async function filesThroughServices(): Promise<void> {
  const { service, runtime } = need()
  const install = (files: PackFiles): void => {
    const review = service.reviewArchive(encodeArchive(files, null), { kind: 'file' })
    assert(review.problems.length === 0, `a fixture has problems: ${review.problems.join('; ')}`)
    service.confirmInstall(review.token)
  }
  const fixtures = fileServiceFixtures()
  install(fixtures.provider)
  install(fixtures.caller)
  try {
    await waitFor(() => runtime.isRunning(SERVICE_ID) && runtime.isRunning(CALLER_ID), 5000, 'both fixtures to run')
    // As the companion: a ref in, a file out, through a handoff (the companion's saves to the Library).
    const delivered: Array<{ name: string; text: string }> = []
    const handoff: FileHandoff = {
      resolve: async (ref) => ({ name: `${ref}.txt`, type: 'text/plain', size: 3, bytes: new TextEncoder().encode('hi!') }),
      deliver: async (file) => {
        delivered.push({ name: file.name, text: new TextDecoder().decode(file.bytes) })
        return { saved: file.name }
      },
    }
    const answer = (await runtime.callService('companion', 'smoke-files', 'double', { file: { $file: 'note' } }, handoff)) as { file: unknown; from: string; size: number }
    assert(answer.from === 'note.txt' && answer.size === 3, `the service didn’t get the file: ${JSON.stringify(answer)}`)
    assert(delivered.length === 1 && delivered[0]?.name === 'doubled-note.txt' && delivered[0].text === 'hi!hi!', `the output didn’t come back: ${JSON.stringify(delivered)}`)
    assert(JSON.stringify(answer.file) === JSON.stringify({ saved: 'doubled-note.txt' }), `the placeholder wasn’t swapped: ${JSON.stringify(answer.file)}`)
    // Only a field the schema marks "x-atelier-file" takes a file.
    const unmarked = await runtime.callService('companion', 'smoke-files', 'double', { file: { $file: 'note' }, extra: { $file: 'note' } }, handoff).then(() => 'sent', (err: Error) => err.message)
    assert(/^extra isn’t a file field/.test(unmarked), `a file went into a field not marked as one: ${unmarked}`)
    // From another pack: its own output goes in, the answer's file comes back as an opened file in its origin.
    const relayed = (await runtime.callTool(CALLER_ID, 'installed', 'relay', {}, { chatId: null, companionId: null, target: null })) as { ok: boolean; value?: { back: string; url: string; failed: string; joined: string; again: string }; error?: string }
    assert(relayed.ok && relayed.value?.back === 'abab' && relayed.value.url.startsWith(`atelier-pack://${CALLER_ID}/__atelier/opened/`), `pack to pack: ${JSON.stringify(relayed)}`)
    assert(/boom/.test(relayed.value?.failed ?? '') && relayed.value?.joined === 'ab+ab' && relayed.value.again === 'used up', `a failed call should keep the output, a good one use it up: ${JSON.stringify(relayed.value)}`)
    // A caller that can't take files gets null in their place, and can't send them.
    const refused = await runtime.callService('companion', 'smoke-files', 'double', { file: { $file: 'note' } }).then(() => 'sent', (err: Error) => err.message)
    assert(/can’t send files/.test(refused), `a caller without a handoff sent a file: ${refused}`)
  } finally {
    service.remove(CALLER_ID)
    service.remove(SERVICE_ID)
  }
}

export const pageToolsSmoke: SmokeGroup = {
  group: 'PAGE-TOOLS',
  checks: [
    { name: 'Save image as converts in the sandboxed renderer to WebP, PNG and JPEG, without the picture’s metadata', run: () => convertsPictures() },
    { name: 'a full-page screenshot reaches past what the tab shows', run: (ctx) => capturesWholePage(ctx) },
    { name: 'Open with: a pack app is offered after the viewer, gets the file in its tab and more while open, with the browser’s look', run: (ctx) => opensWith(ctx) },
    { name: 'featured packs add with one click, load from their folder, open their files (a picture converted in a worker, a CSV as a table, a PDF’s pages drawn), serve the companion (convert pictures, describe and convert a CSV, merge PDFs) and go back to Featured when removed', run: (ctx) => featuredAdd(ctx) },
    { name: 'files through services: a service takes a file and hands one back, to the companion and to another pack, and a caller that can’t take files can’t send them', run: () => filesThroughServices() },
  ],
  shots: [],
}
