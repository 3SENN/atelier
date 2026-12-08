/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false },
  session: { fromPartition: () => ({}) },
}))

import {
  addressClass,
  connectionOrigins,
  entryHost,
  literalHostClass,
  narrowerReach,
  originListed,
  originOf,
  parseConnectionUrl,
  reachAllows,
  widestClass,
  type PackAddressClass,
  type PackConnectionSpec,
} from '@shared/packConnections'
import { NO_PACK_PERMISSIONS, PACK_MANIFEST_FILE, describeGrants, packDirectAllowed, packFetchAllowed, packGrants, type PackApp, type PackManifest } from '@shared/packs'
import { packFetch } from '../src/main/packs/bridge'
import { PackConnectionStore, ReachResolver, addressBlock, connectionAllowance, connectionStates, connectionValues, hostsWithinReach, requestAllowed, requestRefusal, type ConnectionChoice } from '../src/main/packs/connections'
import { validatePack, type PackFiles } from '../src/main/packs/manifest'
import { NO_POLICY, parsePolicy, policyReach } from '../src/main/packs/policy'
import { hostSources, proxyBypass } from '../src/main/packs/sandbox'

// Connections (docs/studio.md › Connections): a pack names the servers it
// needs, the person (or their organisation) says where each one is, and a
// reach keeps the pack on this computer, their network, or lets it go anywhere
// it asks. Everything here runs without Electron.

const dirs: string[] = []
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'atelier-pack-connections-test-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('where an address is', () => {
  it('sorts addresses into this computer, a private network and the internet', () => {
    expect(addressClass('127.0.0.1')).toBe('local')
    expect(addressClass('127.8.9.10')).toBe('local')
    expect(addressClass('0.0.0.0')).toBe('local')
    expect(addressClass('::1')).toBe('local')
    expect(addressClass('[::1]')).toBe('local')
    for (const ip of ['10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.20', '169.254.10.10', '100.64.0.1', '100.127.255.1', 'fd12:3456::1', 'fc00::1', 'fe80::1%eth0', '::ffff:192.168.0.4']) expect(addressClass(ip), ip).toBe('private')
    for (const ip of ['8.8.8.8', '172.32.0.1', '172.15.0.1', '192.169.0.1', '100.128.0.1', '100.63.0.1', '2001:4860:4860::8888', '::ffff:8.8.4.4']) expect(addressClass(ip), ip).toBe('internet')
    expect(addressClass('orders.corp.example')).toBeNull()
    expect(addressClass('300.1.1.1')).toBeNull()
  })

  it('knows localhost and addresses without a lookup, but not names', () => {
    expect(literalHostClass('localhost')).toBe('local')
    expect(literalHostClass('app.localhost')).toBe('local')
    expect(literalHostClass('LOCALHOST.')).toBe('local')
    expect(literalHostClass('10.0.0.8')).toBe('private')
    expect(literalHostClass('intranet')).toBeNull()
  })

  it('counts a name by the widest of its addresses', () => {
    expect(widestClass([])).toBeNull()
    expect(widestClass(['local', 'private'])).toBe('private')
    expect(widestClass(['private', 'internet', 'local'])).toBe('internet')
  })

  it('lets a reach through only to the places it covers', () => {
    const where: PackAddressClass[] = ['local', 'private', 'internet']
    expect(where.map((w) => reachAllows('local', w))).toEqual([true, false, false])
    expect(where.map((w) => reachAllows('private', w))).toEqual([true, true, false])
    expect(where.map((w) => reachAllows('any', w))).toEqual([true, true, true])
    expect(narrowerReach('any', 'private')).toBe('private')
    expect(narrowerReach('local', 'any')).toBe('local')
    expect(narrowerReach('private', null)).toBe('private')
  })
})

describe('addresses a person types', () => {
  it('fills in the scheme: http on this computer and a private network, https elsewhere', () => {
    expect(parseConnectionUrl('localhost:8080')).toMatchObject({ ok: true, url: 'http://localhost:8080', scheme: 'http', literal: 'local' })
    expect(parseConnectionUrl('192.168.1.20:3000/api/')).toMatchObject({ ok: true, url: 'http://192.168.1.20:3000/api', literal: 'private' })
    expect(parseConnectionUrl('orders.corp.example')).toMatchObject({ ok: true, url: 'https://orders.corp.example', scheme: 'https', literal: null })
    expect(parseConnectionUrl('  https://API.Example.com/v2/  ')).toMatchObject({ ok: true, url: 'https://api.example.com/v2', host: 'api.example.com' })
    expect(parseConnectionUrl('wss://feed.example.com')).toMatchObject({ ok: true, scheme: 'wss' })
    expect(parseConnectionUrl('https://api.example.com:443/')).toMatchObject({ ok: true, url: 'https://api.example.com', port: '' })
  })

  it('refuses what a connection can’t be', () => {
    expect(parseConnectionUrl('')).toEqual({ ok: false, problem: 'invalid' })
    expect(parseConnectionUrl('ftp://files.example.com')).toEqual({ ok: false, problem: 'scheme' })
    expect(parseConnectionUrl('file:///etc/passwd')).toEqual({ ok: false, problem: 'scheme' })
    expect(parseConnectionUrl('https://me:pw@api.example.com')).toEqual({ ok: false, problem: 'credentials' })
    expect(parseConnectionUrl('https://api.example.com/?key=1')).toEqual({ ok: false, problem: 'query' })
    expect(parseConnectionUrl('https://api.example.com/#x')).toEqual({ ok: false, problem: 'query' })
    expect(parseConnectionUrl('http://[::1]:8080')).toEqual({ ok: false, problem: 'ipv6' })
    // Plain http goes no further than a private network.
    expect(parseConnectionUrl('http://8.8.8.8')).toEqual({ ok: false, problem: 'insecure' })
    expect(parseConnectionUrl('ws://8.8.8.8')).toEqual({ ok: false, problem: 'insecure' })
    expect(parseConnectionUrl(`https://a.example/${'x'.repeat(2100)}`)).toEqual({ ok: false, problem: 'invalid' })
    // A name with plain http is fine here; it is checked once it is looked up.
    expect(parseConnectionUrl('http://intranet:8080')).toMatchObject({ ok: true, literal: null })
  })

  it('turns an address into the origins an app may reach', () => {
    expect(originOf('https://API.example.com:8443/v1')).toBe('https://api.example.com:8443')
    expect(originOf('nonsense')).toBeNull()
    expect(connectionOrigins('http://localhost:11434', false)).toEqual(['http://localhost:11434'])
    expect(connectionOrigins('http://localhost:11434/api', true)).toEqual(['http://localhost:11434', 'ws://localhost:11434'])
    expect(connectionOrigins('https://feed.example.com', true)).toEqual(['https://feed.example.com', 'wss://feed.example.com'])
    expect(connectionOrigins('wss://feed.example.com', true)).toEqual(['wss://feed.example.com', 'https://feed.example.com'])
    expect(entryHost('http://10.0.0.5:8080')).toBe('10.0.0.5')
    expect(entryHost('*.example.com')).toBe('*.example.com')
  })

  it('lets an app reach an exact origin it is connected to, and nothing beside it', () => {
    const network = ['api.example.com', 'http://192.168.1.20:3000', 'ws://192.168.1.20:3000']
    expect(originListed(network, 'http://192.168.1.20:3000/orders')).toBe(true)
    expect(originListed(network, 'http://192.168.1.20:3001/orders')).toBe(false)
    expect(originListed(network, 'https://api.example.com/')).toBe(false)
    expect(packFetchAllowed(network, 'http://192.168.1.20:3000/orders')).toBe(true)
    expect(packFetchAllowed(network, 'http://192.168.1.21:3000/orders')).toBe(false)
    expect(packFetchAllowed(network, 'https://api.example.com/x')).toBe(true)
    expect(packFetchAllowed(network, 'http://api.example.com/x')).toBe(false)
    expect(packFetchAllowed(network, 'http://me:pw@192.168.1.20:3000/')).toBe(false)
    expect(packDirectAllowed(network, 'ws://192.168.1.20:3000/live')).toBe(true)
    expect(packDirectAllowed(network, 'wss://192.168.1.20:3000/live')).toBe(false)
    // An origin entry is never a host pattern.
    expect(packFetchAllowed(['http://192.168.1.20:3000'], 'https://192.168.1.20:3000/')).toBe(false)
  })

  it('names connection origins in the app’s CSP and lets them past the proxy', () => {
    expect(hostSources(['http://192.168.1.20:3000', 'ws://192.168.1.20:3000', 'api.example.com'], false)).toEqual(['http://192.168.1.20:3000', 'https://api.example.com:*'])
    expect(hostSources(['http://192.168.1.20:3000', 'ws://192.168.1.20:3000'], true)).toEqual(['http://192.168.1.20:3000', 'ws://192.168.1.20:3000'])
    expect(proxyBypass(['http://192.168.1.20:3000', 'ws://192.168.1.20:3000', '*.corp.example'])).toBe('<-loopback>,192.168.1.20,*.corp.example,corp.example')
  })
})

describe('the person’s choices', () => {
  it('keeps each pack’s connections and reach, and writes them to disk', () => {
    const file = join(tmp(), 'connections.json')
    const store = new PackConnectionStore(file)
    const heard: string[] = []
    store.on('changed', (id) => heard.push(id))
    expect(store.reach('orders')).toBe('any')
    expect(store.choice('orders', 'api')).toBeNull()
    store.set('orders', 'api', { url: 'http://192.168.1.20:3000' })
    store.set('orders', 'models', { pack: 'local-models' })
    store.setReach('orders', 'private')
    expect(heard).toEqual(['orders', 'orders', 'orders'])
    const again = new PackConnectionStore(file)
    expect(again.reach('orders')).toBe('private')
    expect(again.choice('orders', 'api')).toEqual({ url: 'http://192.168.1.20:3000' })
    expect(again.choice('orders', 'models')).toEqual({ pack: 'local-models' })
    // A pack's server knows which packs it fills a connection of (they may call it).
    again.set('notes', 'models', { pack: 'local-models' })
    expect(again.usersOf('local-models')).toEqual(['orders', 'notes'])
    expect(again.usersOf('orders')).toEqual([])
    again.set('notes', 'models', null)
    // Back to the defaults leaves nothing behind.
    again.set('orders', 'api', null)
    again.set('orders', 'models', null)
    again.setReach('orders', 'any')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 1, packs: {} })
  })

  it('forgets a removed pack, and starts over from a file it can’t read', () => {
    const dir = tmp()
    const file = join(dir, 'connections.json')
    const store = new PackConnectionStore(file)
    store.set('orders', 'api', { url: 'https://orders.example.com' })
    store.forget('orders')
    expect(new PackConnectionStore(file).choice('orders', 'api')).toBeNull()
    writeFileSync(file, '{"version":1,"packs":{"Bad Id":{"values":{}}}}')
    expect(new PackConnectionStore(file).reach('Bad Id')).toBe('any')
    writeFileSync(file, 'not json')
    expect(new PackConnectionStore(file).choice('orders', 'api')).toBeNull()
  })
})

describe('looking names up', () => {
  const resolver = (answers: Record<string, string[] | Error>) => {
    let clock = 1_000
    const lookups: string[] = []
    const changed: string[] = []
    const r = new ReachResolver({
      lookup: async (host) => {
        lookups.push(host)
        const a = answers[host]
        if (!a || a instanceof Error) throw a ?? new Error('ENOTFOUND')
        return a
      },
      now: () => clock,
      changed: (h) => changed.push(h),
    })
    return { r, lookups, changed, tick: (ms: number) => (clock += ms) }
  }

  it('answers addresses itself and looks names up once a minute', async () => {
    const answers: Record<string, string[] | Error> = { 'orders.corp': ['10.0.0.4'], 'mixed.corp': ['10.0.0.5', '52.1.2.3'] }
    const { r, lookups, changed, tick } = resolver(answers)
    expect(r.peek('127.0.0.1')).toBe('local')
    expect(r.peek('orders.corp')).toBeUndefined()
    expect(await r.where('orders.corp')).toBe('private')
    expect(r.peek('orders.corp')).toBe('private')
    expect(await r.where('mixed.corp')).toBe('internet')
    expect(lookups).toEqual(['orders.corp', 'mixed.corp'])
    expect(changed).toEqual(['orders.corp', 'mixed.corp'])
    // Within the minute nothing is looked up again.
    await r.where('orders.corp')
    expect(lookups).toHaveLength(2)
    // After it, the name is looked up again, and a move is heard.
    answers['orders.corp'] = ['34.1.1.1']
    tick(61_000)
    expect(r.peek('orders.corp')).toBe('private')
    expect(await r.where('orders.corp')).toBe('internet')
    expect(changed).toEqual(['orders.corp', 'mixed.corp', 'orders.corp'])
  })

  it('tries a name that didn’t resolve again sooner, and shares a lookup that is running', async () => {
    const { r, lookups, tick } = resolver({})
    const [a, b] = await Promise.all([r.where('gone.example'), r.where('gone.example')])
    expect([a, b]).toEqual([null, null])
    expect(lookups).toEqual(['gone.example'])
    expect(r.peek('gone.example')).toBeNull()
    tick(16_000)
    await r.where('gone.example')
    expect(lookups).toEqual(['gone.example', 'gone.example'])
  })
})

describe('what fills each connection', () => {
  const specs: PackConnectionSpec[] = [
    { id: 'api', name: 'Orders API', required: true, sockets: true },
    { id: 'models', name: 'Models', kind: 'ollama' },
    { id: 'docs', name: 'Docs', suggest: 'https://docs.example.com' },
  ]
  const places: Record<string, PackAddressClass | null | undefined> = { 'orders.corp': 'private', 'api.example.com': 'internet', 'gone.example': null }
  const peek = (h: string): PackAddressClass | null | undefined => literalHostClass(h) ?? places[h]
  const states = (choices: Record<string, ConnectionChoice>, over: { reach?: 'local' | 'private' | 'any'; managed?: Record<string, string>; served?: Record<string, string> } = {}) =>
    connectionStates({ specs, reach: over.reach ?? 'any', managed: over.managed ?? {}, choice: (id) => choices[id] ?? null, served: (id) => over.served?.[id] ?? null, peek })

  it('takes the person’s address, a pack’s server, or nothing', () => {
    const out = states({ api: { url: 'http://192.168.1.20:3000' }, models: { pack: 'local-models' } }, { served: { 'local-models': 'http://127.0.0.1:41234' } })
    expect(out.map((s) => [s.id, s.url, s.via, s.servedBy, s.blocked])).toEqual([
      ['api', 'http://192.168.1.20:3000', 'private', null, null],
      ['models', 'http://127.0.0.1:41234', 'pack', 'local-models', null],
      ['docs', null, null, null, null],
    ])
    expect(out[0]).toMatchObject({ required: true, sockets: true, managed: false })
    expect(out[2]).toMatchObject({ suggest: 'https://docs.example.com' })
    expect(connectionValues(out)).toEqual([
      { id: 'api', url: 'http://192.168.1.20:3000', via: 'private', managed: false },
      { id: 'models', url: 'http://127.0.0.1:41234', via: 'pack', managed: false },
    ])
    expect(connectionAllowance(out)).toEqual(['http://192.168.1.20:3000', 'ws://192.168.1.20:3000', 'http://127.0.0.1:41234'])
  })

  it('waits for a pack that isn’t serving', () => {
    const [, models] = states({ models: { pack: 'local-models' } })
    expect(models).toMatchObject({ url: null, via: 'pack', servedBy: 'local-models', blocked: 'waiting' })
  })

  it('puts the organisation’s address first, locked', () => {
    const [api] = states({ api: { url: 'http://localhost:3000' } }, { managed: { api: 'https://orders.corp/api' } })
    expect(api).toMatchObject({ url: 'https://orders.corp/api', via: 'private', managed: true, blocked: null })
  })

  it('holds back an address outside the reach, or plain http to the internet', () => {
    const out = states({ api: { url: 'https://api.example.com' }, docs: { url: 'http://localhost:4000' } }, { reach: 'private' })
    expect(out[0]).toMatchObject({ via: 'internet', blocked: 'reach' })
    expect(out[2]).toMatchObject({ via: 'local', blocked: null })
    expect(connectionValues(out).map((v) => v.id)).toEqual(['docs'])
    expect(connectionAllowance(out)).toEqual(['http://localhost:4000'])
    expect(addressBlock('http://orders.corp:8080', 'any', peek)).toBeNull()
    expect(addressBlock('http://api.example.com', 'any', peek)).toBe('insecure')
    expect(addressBlock('http://new.corp', 'any', peek)).toBe('resolving')
    expect(addressBlock('https://new.corp', 'any', peek)).toBeNull()
    expect(addressBlock('https://new.corp', 'local', peek)).toBe('resolving')
    expect(addressBlock('https://gone.example', 'private', peek)).toBe('reach')
    expect(addressBlock('https://orders.corp', 'local', peek)).toBe('reach')
  })

  it('leaves a pack’s hosts out when its reach doesn’t cover them', () => {
    const hosts = ['api.example.com', 'orders.corp', '*.corp', 'localhost', 'new.corp', 'gone.example']
    const places2: Record<string, PackAddressClass | null | undefined> = { ...places, corp: 'private' }
    const peek2 = (h: string): PackAddressClass | null | undefined => literalHostClass(h) ?? places2[h]
    expect(hostsWithinReach(hosts, 'any', peek2)).toEqual({ now: hosts, left: [], pending: [] })
    expect(hostsWithinReach(hosts, 'private', peek2)).toEqual({
      now: ['orders.corp', '*.corp', 'localhost'],
      left: [
        { host: 'api.example.com', where: 'internet' },
        { host: 'gone.example', where: null },
      ],
      pending: ['new.corp'],
    })
    expect(hostsWithinReach(hosts, 'local', peek2).now).toEqual(['localhost'])
  })

  it('checks each request against the reach, at once or after a lookup', async () => {
    expect(requestAllowed('https://api.example.com/x', 'any', peek)).toBe(true)
    expect(requestAllowed('http://api.example.com/x', 'any', peek)).toBe(false)
    expect(requestAllowed('http://orders.corp:8080/x', 'any', peek)).toBe(true)
    expect(requestAllowed('http://new.corp/x', 'any', peek)).toBe(false)
    expect(requestAllowed('https://api.example.com/x', 'private', peek)).toBe(false)
    expect(requestAllowed('https://orders.corp/x', 'private', peek)).toBe(true)
    expect(requestAllowed('https://orders.corp/x', 'local', peek)).toBe(false)
    expect(requestAllowed('ws://127.0.0.1:9000/', 'local', peek)).toBe(true)
    expect(requestAllowed('not a url', 'any', peek)).toBe(false)
    const where = async (h: string): Promise<PackAddressClass | null> => peek(h) ?? null
    expect(await requestRefusal('https://api.example.com/', 'any', where)).toBeNull()
    expect(await requestRefusal('https://api.example.com/', 'private', where)).toBe('reach')
    expect(await requestRefusal('http://api.example.com/', 'any', where)).toBe('insecure')
    expect(await requestRefusal('https://gone.example/', 'local', where)).toBe('unknown')
    expect(await requestRefusal('https://orders.corp/', 'private', where)).toBeNull()
  })

  it('refuses a fetch hop that leaves the reach, after its redirect', async () => {
    const doFetch = vi.fn(async (url: string) => (url.endsWith('/start') ? new Response(null, { status: 302, headers: { location: 'https://api.example.com/end' } }) : new Response('ok'))) as unknown as typeof fetch
    const refuse = (why: string): never => {
      throw new Error(why)
    }
    const network = ['orders.corp', 'api.example.com']
    const refusal = async (url: string): Promise<string | null> => ((await requestRefusal(url, 'private', async (h) => peek(h) ?? null)) ? `${new URL(url).host} is outside this pack’s reach.` : null)
    await expect(packFetch({ url: 'https://orders.corp/start', init: {}, network, doFetch, refuse, refusal })).rejects.toThrow(/api\.example\.com is outside this pack’s reach/)
    expect(doFetch).toHaveBeenCalledTimes(1)
  })
})

describe('manifests and policy', () => {
  const app: PackApp = { id: 'main', name: 'Orders', root: 'app', entry: 'index.html', build: 'kit', kind: 'tool' }
  const manifest = (over: Partial<PackManifest> = {}): PackManifest => ({
    format: 'atelier-pack',
    manifestVersion: 2,
    id: 'orders',
    name: 'Orders',
    version: '1.0.0',
    description: 'Orders for the shop.',
    contributes: { apps: [app] },
    permissions: { ...NO_PACK_PERMISSIONS },
    ...over,
  })
  const pack = (m: PackManifest): PackFiles =>
    new Map([
      [PACK_MANIFEST_FILE, Buffer.from(JSON.stringify(m))],
      ['app/index.html', Buffer.from('<!doctype html><script type="module" src="./main.js"></script>')],
      ['app/main.js', Buffer.from('export {}\n')],
    ])
  const problems = (m: PackManifest): string => {
    const check = validatePack(pack(m))
    return check.ok ? '' : check.problems.join('\n')
  }

  it('reads a pack’s connections and the kinds its server fills', () => {
    const check = validatePack(pack(manifest({ connections: [{ id: 'api', name: 'Orders API', kind: 'orders-api', sockets: true, required: true, suggest: 'localhost:3000' }] })))
    expect(check.ok).toBe(true)
    if (check.ok) expect(check.pack.manifest.connections).toEqual([{ id: 'api', name: 'Orders API', kind: 'orders-api', sockets: true, required: true, suggest: 'http://localhost:3000' }])
    expect(problems(manifest({ contributes: { apps: [app], serves: ['orders-api'] }, permissions: { ...NO_PACK_PERMISSIONS, server: {} } }))).toBe('')
  })

  it('refuses connections it can’t use', () => {
    expect(problems(manifest({ connections: [{ id: 'api', name: 'A' }, { id: 'api', name: 'B' }] }))).toMatch(/connections\.1\.id: api is used twice/)
    expect(problems(manifest({ connections: [{ id: 'api', name: 'A', suggest: 'http://8.8.8.8' }] }))).toMatch(/connections\.0\.suggest/)
    expect(problems(manifest({ connections: [{ id: 'Bad Id', name: 'A' }] }))).toMatch(/connections/)
    expect(problems(manifest({ manifestVersion: 1, connections: [{ id: 'api', name: 'A' }] }))).toMatch(/connections needs "manifestVersion": 2/)
    expect(problems(manifest({ contributes: { skills: [] } as unknown as PackManifest['contributes'], connections: [{ id: 'api', name: 'A' }] }))).toMatch(/only panels, apps, tools, cards and service modules reach a server/)
    expect(problems(manifest({ contributes: { apps: [app], serves: ['orders-api'] } }))).toMatch(/contributes\.serves: a pack fills other packs’ connections/)
  })

  it('lists connections among what a pack may do', () => {
    const m = manifest({ connections: [{ id: 'api', name: 'Orders API' }, { id: 'models', name: 'Models' }] })
    const grants = packGrants(m)
    expect(grants.filter((g) => g.kind === 'connections').map((g) => g.subject)).toEqual(['api', 'models'])
    expect(describeGrants(grants, m).find((d) => d.kind === 'connections')).toMatchObject({ key: 'packs.perm.connections', vars: { count: 2 } })
  })

  it('reads the organisation’s reach and locked addresses', () => {
    expect(policyReach(NO_POLICY, 'orders')).toBeNull()
    const one = parsePolicy({ PackNetworkReach: 'private' }, 't')
    expect(one.problems).toEqual([])
    expect(policyReach(one.policy, 'orders')).toBe('private')
    const per = parsePolicy({ PackNetworkReach: '{"*":"private","orders":"local"}', AppConfig: { orders: { connections: { api: 'https://orders.corp/api' } } } }, 't')
    expect(per.problems).toEqual([])
    expect(policyReach(per.policy, 'orders')).toBe('local')
    expect(policyReach(per.policy, 'notes')).toBe('private')
    expect(per.policy.appConfig.orders?.connections).toEqual({ api: 'https://orders.corp/api' })
    expect(parsePolicy({ PackNetworkReach: 'everywhere' }, 't').problems[0]).toMatch(/^PackNetworkReach/)
    expect(parsePolicy({ AppConfig: { orders: { connections: { api: 'http://8.8.8.8' } } } }, 't').problems[0]).toMatch(/^AppConfig/)
  })
})
