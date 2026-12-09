/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Capabilities any pack can ask for, added for packs that work on the web
// (docs/packs.md): websites the person names (optionalPermissions.anyHost),
// atelier.fetch's timeout and manual redirects, background jobs, service
// methods in a file of their own with a longer timeout, sign-ins with the
// person's own client, and rendering pages. Each is checked here for what it
// lets a pack do and, above all, what it doesn't.

import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn(), off: vi.fn(), removeHandler: vi.fn() },
}))

import { NO_PACK_PERMISSIONS, PACK_API, PACK_JOB_LIMITS, PACK_LIMITS, PACK_MANIFEST_FILE, describeOptional, describePackPermissions, permissionDiff, publicHostProblem, type PackManifest } from '@shared/packs'
import { authorizeUrl } from '../src/main/connectors/oauth'
import { WebsiteAsks, createBridge, packFetch, siteAllowed, type BridgeDeps, type PackContext, type PackFetchInit } from '../src/main/packs/bridge'
import { requestRefusal } from '../src/main/packs/connections'
import type { WebContents } from 'electron'
import { PackJobs, readAnswer } from '../src/main/packs/jobs'
import { validatePack, type PackFiles } from '../src/main/packs/manifest'
import { effectiveAuth } from '../src/main/packs/signIns'
import { isPublicAddress, siteFetch, toResponse } from '../src/main/packs/siteFetch'
import { createServer, get as httpGet, type IncomingMessage } from 'node:http'
import { gzipSync } from 'node:zlib'
import type { AddressInfo } from 'node:net'

const APP = { id: 'main', name: 'Main', root: 'app', entry: 'index.html', build: 'kit', kit: 1, kind: 'tool' }

const manifest = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  format: 'atelier-pack',
  manifestVersion: 2,
  id: 'web-pack',
  name: 'Web pack',
  version: '1.0.0',
  description: 'A pack for tests.',
  contributes: { apps: [APP] },
  permissions: { network: ['api.example.com'] },
  ...over,
})

const pack = (m: Record<string, unknown>, files: Record<string, string> = {}): PackFiles =>
  new Map([[PACK_MANIFEST_FILE, Buffer.from(JSON.stringify(m))], ['app/index.html', Buffer.from('<!doctype html><title>x</title>')], ...Object.entries(files).map(([p, text]) => [p, Buffer.from(text)] as [string, Buffer])])

const problems = (files: PackFiles): string[] => {
  const check = validatePack(files)
  return check.ok ? [] : check.problems
}

describe('websites the person names (anyHost)', () => {
  it('grants only exact public site names', () => {
    for (const ok of ['example.com', 'www.shop.example.nl', 'xn--bcher-kva.de']) expect(publicHostProblem(ok)).toBeNull()
    for (const bad of ['localhost', 'printer.local', 'nas.lan', 'intranet', '127.0.0.1', '10.0.0.8', '[::1]', '*.example.com', 'Example.com', 'router.home.arpa', 'app.internal', 'a.test', 'example.com:8080', '']) {
      expect(publicHostProblem(bad), bad).not.toBeNull()
    }
  })

  it('tells public addresses from this computer, private networks and reserved ranges', () => {
    for (const pub of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) expect(isPublicAddress(pub), pub).toBe(true)
    for (const priv of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::1', 'fc00::5', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::a00:1', '2002:c0a8:0101::1', '2001:db8::1', 'not-an-ip']) {
      expect(isPublicAddress(priv), priv).toBe(false)
    }
  })

  it('refuses a name that points at this computer when the connection opens', async () => {
    const server = createServer((_req, res) => res.end('secret')).listen(0, '127.0.0.1')
    await new Promise((r) => server.once('listening', r))
    const { port } = server.address() as AddressInfo
    try {
      await expect(siteFetch(`http://localhost:${port}/`, {})).rejects.toThrow(/this computer or a private network/)
      await expect(siteFetch(`http://127.0.0.1:${port}/`, {})).rejects.toThrow(/by name/)
    } finally {
      server.close()
    }
  })

  it('errors when a compressed answer is cut short, instead of waiting forever', async () => {
    const page = gzipSync(Buffer.from(Array.from({ length: 400_000 }, (_, i) => String.fromCharCode(33 + ((i * 7919) % 90))).join('')))
    const server = createServer((req, res) => {
      res.writeHead(200, { 'content-encoding': 'gzip', 'set-cookie': 'id=1' })
      if (req.url === '/whole') return void res.end(page)
      res.write(page.subarray(0, 20_000))
      setTimeout(() => res.socket?.destroy(), 50)
    }).listen(0, '127.0.0.1')
    await new Promise((r) => server.once('listening', r))
    const { port } = server.address() as AddressInfo
    const answer = (path: string): Promise<IncomingMessage> => new Promise((resolve, reject) => httpGet(`http://127.0.0.1:${port}${path}`, resolve).on('error', reject))
    try {
      const whole = toResponse(await answer('/whole'), 'GET')
      expect(whole.headers.get('set-cookie')).toBeNull()
      expect(whole.headers.get('content-encoding')).toBeNull()
      expect((await whole.text()).length).toBe(400_000)
      const cut = toResponse(await answer('/cut'), 'GET')
      const outcome = await Promise.race([cut.text().then(() => 'finished', () => 'errored'), new Promise((r) => setTimeout(() => r('still waiting'), 3_000))])
      expect(outcome).toBe('errored')
    } finally {
      server.close()
    }
  })

  it('reaches a granted site by its exact name only: http or https, usual port, no credentials', () => {
    expect(siteAllowed(['shop.example.nl'], 'https://shop.example.nl/a?b=1')).toBe(true)
    expect(siteAllowed(['shop.example.nl'], 'http://shop.example.nl/')).toBe(true)
    expect(siteAllowed(['shop.example.nl'], 'https://www.shop.example.nl/')).toBe(false)
    expect(siteAllowed(['shop.example.nl'], 'https://shop.example.nl:8443/')).toBe(false)
    expect(siteAllowed(['shop.example.nl'], 'https://user:pw@shop.example.nl/')).toBe(false)
    expect(siteAllowed(['shop.example.nl'], 'ftp://shop.example.nl/')).toBe(false)
    expect(siteAllowed([], 'https://shop.example.nl/')).toBe(false)
  })

  it('is refused to a pack that reads the pages you browse', () => {
    expect(problems(pack(manifest({ optionalPermissions: { anyHost: true } })))).toEqual([])
    const reads = problems(pack(manifest({ optionalPermissions: { anyHost: true }, permissions: { network: ['api.example.com'], sites: ['example.org'] } })))
    expect(reads.join(' ')).toMatch(/anyHost/)
  })

  it('reads as a warning on the review card, and what was granted as its own line', () => {
    const m = validatePack(pack(manifest({ optionalPermissions: { anyHost: true } })))
    expect(m.ok).toBe(true)
    if (!m.ok) return
    const lines = describePackPermissions(m.pack.manifest)
    expect(lines.find((l) => l.kind === 'anyHost')).toMatchObject({ level: 'warning', key: 'packs.perm.anyHost' })
    const granted = describeOptional(m.pack.manifest, { hosts: ['shop.example.nl'] })
    expect(granted[0]).toMatchObject({ kind: 'anyHost', key: 'packs.perm.hostsGranted', vars: { sites: 'shop.example.nl', count: 1 } })
  })

  it('goes to a granted site through the guarded fetch, without the pack’s keys', async () => {
    const siteFetch = vi.fn(async (_url: string, _init: { headers?: Record<string, string> }) => new Response('hello', { status: 200 }))
    const doFetch = vi.fn(async () => new Response('api', { status: 200 }))
    const headersFor = vi.fn((_url: string, h: Record<string, string>) => ({ ...h, Authorization: 'Basic key' }))
    const refuse = (why: string): never => {
      throw new Error(why)
    }
    const res = await packFetch({ url: 'https://shop.example.nl/', init: { headers: { 'X-A': '1' } }, network: ['api.example.com'], sites: ['shop.example.nl'], siteFetch, doFetch: doFetch as unknown as typeof fetch, refuse, headersFor })
    expect(res.body).toBe('hello')
    expect(typeof res.ms).toBe('number')
    expect(doFetch).not.toHaveBeenCalled()
    expect(headersFor).not.toHaveBeenCalled()
    expect(siteFetch.mock.calls[0]?.[1]).toMatchObject({ headers: { 'X-A': '1' } })
    await expect(packFetch({ url: 'https://other.example.nl/', init: {}, network: ['api.example.com'], sites: ['shop.example.nl'], siteFetch, doFetch: doFetch as unknown as typeof fetch, refuse })).rejects.toThrow(/not in this pack/)
  })

  it('asks about websites one question at a time, and stops after a few refusals until the pack is opened again', () => {
    const asks = new WebsiteAsks(3)
    expect(asks.start('seo')).toBe(true)
    expect(asks.start('seo')).toBe(false)
    expect(asks.start('other')).toBe(true)
    asks.end('other', true)
    asks.end('seo', false)
    for (let i = 0; i < 2; i++) {
      expect(asks.start('seo')).toBe(true)
      asks.end('seo', false)
    }
    // Three times no: a pack naming one new site after another gets no more questions.
    expect(asks.start('seo')).toBe(false)
    expect(asks.start('other')).toBe(true)
    asks.end('other', true)
    asks.reset('seo')
    expect(asks.start('seo')).toBe(true)
  })

  it('lets no background job ask the person anything', async () => {
    const check = validatePack(pack(manifest({ optionalPermissions: { anyHost: true } })))
    if (!check.ok) throw new Error(check.problems.join('; '))
    const ctx: PackContext = { packId: 'web-pack', mode: 'installed', manifest: check.pack.manifest }
    const request = vi.fn(async () => ({ granted: true }))
    const job = {} as WebContents
    const page = {} as WebContents
    const deps = {
      contextOf: () => ctx,
      targetFor: () => null,
      isToolHost: (s: WebContents) => s === job,
      inJob: (s: WebContents) => s === job,
      storage: { read: () => ({}), write: vi.fn() },
      log: vi.fn(),
      installedGrants: () => null,
      plugin: { request },
    } as unknown as BridgeDeps
    const bridge = createBridge(deps)
    await expect(bridge.run(job, ctx, 'permissions.request', [{ network: ['shop.example.nl'] }])).rejects.toThrow(/background job can’t ask/)
    expect(request).not.toHaveBeenCalled()
    await expect(bridge.run(page, ctx, 'permissions.request', [{ network: ['shop.example.nl'] }])).resolves.toEqual({ granted: true })
  })

  it('reaches a granted site over plain http too, while a host from the list stays https', async () => {
    const internet = async (): Promise<'internet'> => 'internet'
    expect(await requestRefusal('http://shop.example.nl/', 'any', internet, true)).toBeNull()
    expect(await requestRefusal('http://shop.example.nl/', 'any', internet)).toBe('insecure')
    expect(await requestRefusal('http://shop.example.nl/', 'private', internet, true)).toBe('reach')
    const siteFetch = vi.fn(async (url: string) => (url.startsWith('http://') ? new Response(null, { status: 301, headers: { location: 'https://shop.example.nl/' } }) : new Response('shop', { status: 200 })))
    const refuse = (why: string): never => {
      throw new Error(why)
    }
    // As the runtime checks it: the reach, with plain http allowed for a website the person named.
    const refusal = async (url: string, site: boolean): Promise<string | null> => ((await requestRefusal(url, 'any', internet, site)) ? 'plain http only reaches this computer or a private network' : null)
    const res = await packFetch({ url: 'http://shop.example.nl/', init: {}, network: ['api.example.com'], sites: ['shop.example.nl'], siteFetch, doFetch: vi.fn() as unknown as typeof fetch, refuse, refusal })
    expect(res).toMatchObject({ status: 200, body: 'shop', url: 'https://shop.example.nl/' })
    expect(siteFetch.mock.calls.map((c) => c[0])).toEqual(['http://shop.example.nl/', 'https://shop.example.nl/'])
  })
})

describe('atelier.fetch options', () => {
  const refuse = (why: string): never => {
    throw new Error(why)
  }

  it('hands a redirect back with redirect: manual, and follows it otherwise', async () => {
    const doFetch = vi.fn(async (url: string) => (url.endsWith('/old') ? new Response(null, { status: 301, headers: { location: '/new' } }) : new Response('new page', { status: 200 })))
    const manual = await packFetch({ url: 'https://api.example.com/old', init: { redirect: 'manual' }, network: ['api.example.com'], doFetch: doFetch as unknown as typeof fetch, refuse })
    expect(manual.status).toBe(301)
    expect(manual.headers.location).toBe('/new')
    const followed = await packFetch({ url: 'https://api.example.com/old', init: {}, network: ['api.example.com'], doFetch: doFetch as unknown as typeof fetch, refuse })
    expect(followed).toMatchObject({ status: 200, body: 'new page', url: 'https://api.example.com/new' })
  })

  it('gives every hop the one deadline the pack asked for', async () => {
    const signals: AbortSignal[] = []
    const doFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      signals.push(init?.signal as AbortSignal)
      return new Response('ok')
    })
    await packFetch({ url: 'https://api.example.com/', init: { timeout: 90_000 }, network: ['api.example.com'], doFetch: doFetch as unknown as typeof fetch, refuse })
    expect(signals[0]).toBeInstanceOf(AbortSignal)
    expect(signals[0]?.aborted).toBe(false)
  })

  it('reads 5 MB unless the pack asks for more, and never more than the ceiling', async () => {
    const big = 'x'.repeat(PACK_LIMITS.fetchBytes + 1)
    const doFetch = vi.fn(async () => new Response(big))
    const at = (init: PackFetchInit): Promise<unknown> => packFetch({ url: 'https://api.example.com/list', init, network: ['api.example.com'], doFetch: doFetch as unknown as typeof fetch, refuse })
    await expect(at({})).rejects.toThrow(/larger than 5 MB/)
    await expect(at({ maxBytes: PACK_LIMITS.fetchBytesMax })).resolves.toMatchObject({ status: 200 })
    await expect(at({ maxBytes: PACK_LIMITS.fetchBytesMax * 4 })).resolves.toMatchObject({ status: 200 })
    expect(PACK_API.find((a) => a.op === 'fetch')?.call).toContain('maxBytes')
  })
})

describe('background jobs', () => {
  const jobPack = (jobs: unknown[], files: Record<string, string> = { 'jobs/check.js': 'export async function run() { return "ok" }' }): PackFiles => pack(manifest({ contributes: { apps: [APP], jobs } }), files)

  it('checks each job: a module outside the app, a sensible interval, a unique id', () => {
    expect(problems(jobPack([{ id: 'check', name: 'Check', module: 'jobs/check.js', every: 15 }]))).toEqual([])
    expect(problems(jobPack([{ id: 'check', name: 'Check', module: 'jobs/missing.js', every: 15 }])).join(' ')).toMatch(/not in the pack/)
    expect(problems(jobPack([{ id: 'check', name: 'Check', module: 'jobs/check.js', every: 5 }])).length).toBeGreaterThan(0)
    expect(problems(jobPack([{ id: 'a', name: 'A', module: 'app/job.js', every: 15 }], { 'app/job.js': 'export function run() {}' })).join(' ')).toMatch(/inside the app/)
    expect(problems(jobPack([
      { id: 'a', name: 'A', module: 'jobs/check.js', every: 15 },
      { id: 'a', name: 'B', module: 'jobs/check.js', every: 30 },
    ])).join(' ')).toMatch(/used twice/)
  })

  it('reads as a notice that names it, and an update that adds one asks again', () => {
    const check = validatePack(jobPack([{ id: 'check', name: 'Scheduled checks', module: 'jobs/check.js', every: 30 }]))
    expect(check.ok).toBe(true)
    if (!check.ok) return
    const line = describePackPermissions(check.pack.manifest).find((l) => l.kind === 'jobs')
    expect(line).toMatchObject({ level: 'notice', vars: { names: 'Scheduled checks', minutes: 30 } })
    const before = { ...check.pack.manifest, contributes: { ...check.pack.manifest.contributes, jobs: [] } } as PackManifest
    expect(permissionDiff(before, check.pack.manifest).some((l) => l.kind === 'jobs')).toBe(true)
  })

  it('reads a job’s answer: text, or a summary and whether (and when) work is left', () => {
    const soon = PACK_JOB_LIMITS.soonMs
    expect(readAnswer('3 checks done')).toEqual({ summary: '3 checks done', again: false, afterMs: soon })
    expect(readAnswer({ summary: 'crawled 40 pages', again: true })).toEqual({ summary: 'crawled 40 pages', again: true, afterMs: soon })
    expect(readAnswer({ summary: 'waiting for results', again: 120 })).toEqual({ summary: 'waiting for results', again: true, afterMs: 120_000 })
    expect(readAnswer({ again: -3 })).toMatchObject({ again: false })
    expect(readAnswer({ again: Number.NaN })).toMatchObject({ again: false })
    expect(readAnswer(undefined)).toEqual({ summary: null, again: false, afterMs: soon })
  })

  it('waits as long as a job asks before it runs again, never longer than its interval', async () => {
    let now = 1_000_000
    const outcomes = [{ ok: true, value: { summary: 'posted', again: 120 } }, { ok: true, value: { summary: 'still waiting', again: 86_400 } }]
    const run = vi.fn(async () => outcomes.shift() ?? { ok: true, value: 'idle' })
    const job = { id: 'check', name: 'Check', module: 'j.js', every: 15 }
    const jobs = new PackJobs({ packs: () => [{ packId: 'p', jobs: [job] }], run, log: () => undefined, now: () => now })
    now += PACK_JOB_LIMITS.startDelayMs
    jobs.tick()
    await vi.waitFor(() => expect(jobs.states('p', [job])[0]).toMatchObject({ running: false, lastSummary: 'posted' }))
    now += 60_000
    jobs.tick()
    expect(run).toHaveBeenCalledTimes(1)
    now += 60_000
    jobs.tick()
    await vi.waitFor(() => expect(jobs.states('p', [job])[0]).toMatchObject({ running: false, lastSummary: 'still waiting' }))
    // A day asked for: capped at the job's own 15 minutes.
    now += 14 * 60_000
    jobs.tick()
    expect(run).toHaveBeenCalledTimes(2)
    now += 60_000
    jobs.tick()
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3))
    jobs.dispose()
  })

  it('runs a while after start, again soon when work is left, and when asked', async () => {
    let now = 1_000_000
    const outcomes = [{ ok: true, value: { summary: 'half', again: true } }, { ok: true, value: 'done' }, { ok: false, error: 'boom' }]
    const run = vi.fn(async () => outcomes.shift() ?? { ok: true, value: 'idle' })
    const jobs = new PackJobs({ packs: () => [{ packId: 'p', jobs: [{ id: 'check', name: 'Check', module: 'j.js', every: 15 }] }], run, log: () => undefined, now: () => now })
    jobs.tick()
    expect(run).not.toHaveBeenCalled()
    now += PACK_JOB_LIMITS.startDelayMs
    jobs.tick()
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(jobs.states('p', [{ id: 'check', name: 'Check', module: 'j.js', every: 15 }])[0]?.running).toBe(false))
    // Work left: due again within seconds, not in a quarter of an hour.
    now += PACK_JOB_LIMITS.soonMs
    jobs.tick()
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(jobs.states('p', [{ id: 'check', name: 'Check', module: 'j.js', every: 15 }])[0]).toMatchObject({ running: false, lastSummary: 'done' }))
    now += PACK_JOB_LIMITS.soonMs
    jobs.tick()
    expect(run).toHaveBeenCalledTimes(2)
    jobs.runSoon('p', 'check')
    now += PACK_JOB_LIMITS.soonMs
    jobs.tick()
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3))
    await vi.waitFor(() => expect(jobs.states('p', [{ id: 'check', name: 'Check', module: 'j.js', every: 15 }])[0]).toMatchObject({ lastError: 'boom' }))
    jobs.dispose()
  })
})

describe('background jobs, held to their turn', () => {
  const job = { id: 'check', name: 'Check', module: 'j.js', every: 15 }

  it('can’t keep itself running by asking for itself with atelier.jobs.run', async () => {
    let now = 1_000_000
    let jobs: PackJobs | null = null
    // Every run asks for another one at once, and says it has nothing left.
    const run = vi.fn(async () => {
      jobs?.runSoon('p', 'check')
      return { ok: true, value: 'idle' }
    })
    jobs = new PackJobs({ packs: () => [{ packId: 'p', jobs: [job] }], run, log: () => undefined, now: () => now })
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 20 && jobs?.states('p', [job])[0]?.running; i++) await Promise.resolve()
      expect(jobs?.states('p', [job])[0]?.running).toBe(false)
    }
    now += PACK_JOB_LIMITS.startDelayMs
    jobs.tick()
    await settle()
    for (let i = 0; i < PACK_JOB_LIMITS.againMax + 30; i++) {
      now += PACK_JOB_LIMITS.soonMs
      jobs.tick()
      await settle()
    }
    // Its normal run, then as many in a row as `again` may have; then it waits for its next turn.
    expect(run).toHaveBeenCalledTimes(PACK_JOB_LIMITS.againMax + 1)
    expect(jobs.runSoon('p', 'check')).toEqual({ queued: false })
    // The person's Run now still works, and starts the count over.
    expect(jobs.runSoon('p', 'check', 'person')).toEqual({ queued: true })
    now += PACK_JOB_LIMITS.soonMs
    jobs.tick()
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(PACK_JOB_LIMITS.againMax + 2))
    jobs.dispose()
  })

  it('remembers when each job last ran, so a new start runs only what is due', async () => {
    let kept: Record<string, { lastRunAt: number; lastSummary: string | null; lastError: string | null }> = {}
    const saved = { read: () => kept, write: (data: typeof kept) => void (kept = data) }
    let now = 1_000_000
    const run = vi.fn(async () => ({ ok: true, value: 'checked' }))
    const first = new PackJobs({ packs: () => [{ packId: 'p', jobs: [job] }], run, log: () => undefined, now: () => now, saved })
    now += PACK_JOB_LIMITS.startDelayMs
    first.tick()
    await vi.waitFor(() => expect(kept['p\u0000check']).toMatchObject({ lastRunAt: now, lastSummary: 'checked' }))
    first.dispose()
    // Atelier starts again five minutes later: nothing is due for ten more.
    now += 5 * 60_000
    const second = new PackJobs({ packs: () => [{ packId: 'p', jobs: [job] }], run, log: () => undefined, now: () => now, saved })
    expect(second.states('p', [job])[0]).toMatchObject({ lastSummary: 'checked' })
    now += PACK_JOB_LIMITS.startDelayMs
    second.tick()
    expect(run).toHaveBeenCalledTimes(1)
    now += 9 * 60_000
    second.tick()
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    second.dispose()
    // Hours later: the missed run happens once, a while after start.
    now += 3 * 60 * 60_000
    const third = new PackJobs({ packs: () => [{ packId: 'p', jobs: [job] }], run, log: () => undefined, now: () => now, saved })
    third.tick()
    expect(run).toHaveBeenCalledTimes(2)
    now += PACK_JOB_LIMITS.startDelayMs
    third.tick()
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3))
    // A pack that was removed is forgotten.
    await vi.waitFor(() => expect(third.states('p', [job])[0]?.running).toBe(false))
    third.keepOnly(new Set(['other']))
    expect(kept).toEqual({})
    third.dispose()
  })
})

describe('service methods', () => {
  const svcPack = (methods: unknown, files: Record<string, string> = {}): PackFiles =>
    pack(manifest({ provides: [{ service: 'web-tools', description: 'Tools.', module: 'svc/tools.js', methods }] }), { 'svc/tools.js': 'export async function check() {}', ...files })

  it('may keep their methods in a JSON file of their own', () => {
    const methods = { check: { description: 'Checks.', input: { type: 'object', properties: {}, additionalProperties: false }, timeout: 120 } }
    const check = validatePack(svcPack('svc/tools.methods.json', { 'svc/tools.methods.json': JSON.stringify(methods) }))
    expect(check.ok).toBe(true)
    if (check.ok) expect(check.pack.manifest.provides?.[0]?.methods.check?.timeout).toBe(120)
    expect(problems(svcPack('svc/none.methods.json')).join(' ')).toMatch(/not a \.json file in the pack/)
    expect(problems(svcPack('svc/tools.methods.json', { 'svc/tools.methods.json': '{ nope' })).join(' ')).toMatch(/isn't valid JSON/)
  })

  it('may take up to five minutes a call, and no longer', () => {
    const at = (timeout: number): string[] => problems(svcPack({ check: { input: { type: 'object' }, timeout } }))
    expect(at(300)).toEqual([])
    expect(at(301).length).toBeGreaterThan(0)
  })
})

describe('sign-ins with the person’s own client', () => {
  const auth = (a: Record<string, unknown>): PackFiles => pack(manifest({ permissions: { network: ['api.example.com', 'www.googleapis.com'] }, auth: [{ id: 'google', name: 'Google', issuer: 'https://accounts.google.com', hosts: ['www.googleapis.com'], ...a }] }))

  it('takes a client of the app’s or the person’s, never both', () => {
    expect(problems(auth({ client: 'person', params: { access_type: 'offline', prompt: 'consent' } }))).toEqual([])
    expect(problems(auth({ clientId: 'abc' }))).toEqual([])
    expect(problems(auth({})).join(' ')).toMatch(/clientId/)
    expect(problems(auth({ clientId: 'abc', client: 'person' })).join(' ')).toMatch(/not both/)
  })

  it('never lets params change what the sign-in sets itself', () => {
    for (const name of ['redirect_uri', 'client_id', 'state', 'scope', 'code_challenge']) {
      expect(problems(auth({ client: 'person', params: { [name]: 'x' } })).join(' '), name).toMatch(/sets this one itself/)
    }
  })

  it('uses the client the person entered, and has none until they do', () => {
    const list = [{ id: 'google', name: 'Google', issuer: 'https://accounts.google.com', client: 'person' as const, hosts: ['www.googleapis.com'] }]
    expect(effectiveAuth(list, undefined, () => null)[0]?.clientId).toBeUndefined()
    expect(effectiveAuth(list, undefined, () => ({ clientId: 'mine.apps.googleusercontent.com', clientSecret: 's3cret' }))[0]).toMatchObject({ clientId: 'mine.apps.googleusercontent.com', clientSecret: 's3cret' })
  })

  it('puts a provider’s parameters in the authorization request, under the ones it needs', () => {
    const url = new URL(authorizeUrl({ resource: '', metadata: { issuer: 'https://accounts.google.com', authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth', token_endpoint: 'https://oauth2.googleapis.com/token' } } as never, { clientId: 'c', clientSecret: 's', authMethod: 'client_secret_post' }, 'http://127.0.0.1:5000/callback', 'st', 'ch', 'openid', { access_type: 'offline', prompt: 'consent' }))
    expect(url.searchParams.get('access_type')).toBe('offline')
    expect(url.searchParams.get('prompt')).toBe('consent')
    expect(url.searchParams.get('client_id')).toBe('c')
    expect(url.searchParams.get('state')).toBe('st')
  })
})

describe('rendering pages', () => {
  it('is a permission of code that reads as a notice', () => {
    const check = validatePack(pack(manifest({ permissions: { network: ['api.example.com'], render: true } })))
    expect(check.ok).toBe(true)
    if (check.ok) expect(describePackPermissions(check.pack.manifest).find((l) => l.kind === 'render')).toMatchObject({ level: 'notice' })
    const noCode = { ...manifest({ permissions: { render: true } }), contributes: {} }
    expect(problems(new Map([[PACK_MANIFEST_FILE, Buffer.from(JSON.stringify(noCode))]])).join(' ')).toMatch(/render/)
  })

  it('is not on by default', () => {
    expect(NO_PACK_PERMISSIONS.render).toBeUndefined()
  })

  it('stays within the pack’s reach, like every other way out', async () => {
    const check = validatePack(pack(manifest({ permissions: { network: ['api.example.com'], render: true }, optionalPermissions: { anyHost: true } })))
    if (!check.ok) throw new Error(check.problems.join('; '))
    const ctx: PackContext = { packId: 'web-pack', mode: 'installed', manifest: check.pack.manifest, hosts: ['shop.example.nl'] }
    const render = vi.fn(async () => ({ url: '', status: 200, title: '', html: '', ms: 1 }))
    let reason: string | null = null
    const refusal = vi.fn(async () => reason)
    const deps = {
      contextOf: () => ctx,
      targetFor: () => null,
      isToolHost: () => false,
      storage: { read: () => ({}), write: vi.fn() },
      log: vi.fn(),
      notify: vi.fn(),
      ask: vi.fn(async () => ''),
      copy: vi.fn(),
      open: vi.fn(),
      installedGrants: () => null,
      connections: { values: () => [], origins: () => [], refusal, setUp: vi.fn() },
      plugin: { render },
    } as unknown as BridgeDeps
    const bridge = createBridge(deps)
    const sender = {} as WebContents
    await bridge.run(sender, ctx, 'render', ['http://shop.example.nl/', {}])
    expect(refusal).toHaveBeenLastCalledWith(ctx, 'http://shop.example.nl/', { site: true, render: true })
    expect(render).toHaveBeenCalledTimes(1)
    reason = 'shop.example.nl is on the internet, and this pack may reach only this computer.'
    await expect(bridge.run(sender, ctx, 'render', ['https://api.example.com/', {}])).rejects.toThrow(/may reach only this computer/)
    expect(refusal).toHaveBeenLastCalledWith(ctx, 'https://api.example.com/', { site: false, render: true })
    expect(render).toHaveBeenCalledTimes(1)
  })
})
