/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { request as httpsRequest } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TLSSocket } from 'node:tls'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { certificateFingerprint, makeLinkCertificate, type LinkCertificate } from '../src/main/phoneLink/cert'
import { PhoneLink, type LinkFamilies } from '../src/main/phoneLink/link'
import { authMessage, b64, codeBits, commitment, secretProof, transcript, unb64 } from '../src/main/phoneLink/protocol'
import type { SecretBox } from '../src/main/phoneLink/registry'

// The phone link end to end over real sockets: a phone played here pairs with
// the typed code or the QR secret, signs in, and is checked on everything the
// protocol says the computer must check.

let cert: LinkCertificate
beforeAll(async () => {
  const made = await makeLinkCertificate()
  cert = { ...made, fingerprint: certificateFingerprint(made.cert) }
})

const plainBox: SecretBox = { available: () => true, encrypt: (text) => Buffer.from(text, 'utf8').reverse(), decrypt: (data) => Buffer.from(data).reverse().toString('utf8') }

interface Rig {
  link: PhoneLink
  heard: Array<{ t: string; b: Record<string, unknown> }>
  connected: string[]
}

const rigs: Array<{ link: PhoneLink; dir: string }> = []
afterEach(async () => {
  for (const { link, dir } of rigs.splice(0)) {
    await link.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

async function rig(): Promise<Rig> {
  const dir = mkdtempSync(join(tmpdir(), 'phone-link-'))
  const heard: Rig['heard'] = []
  const connected: string[] = []
  const families: LinkFamilies = {
    answer: async (_s, t, b) => {
      heard.push({ t, b })
      if (t === 'tabs.list') return { tabs: [{ id: 't1', title: 'Example', url: 'https://example.com/', active: true }] }
      throw Object.assign(new Error('nope'), {})
    },
    heard: (_s, t, b) => heard.push({ t: `event:${t}`, b }),
    connected: (s) => connected.push(s.device?.id ?? ''),
    disconnected: () => undefined,
    engines: async (_req, res, route, phone) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ route, phone: phone.id }))
    },
    enginesOn: () => true,
    tasks: () => [],
    askedOnPhone: () => [],
  }
  const link = new PhoneLink({
    dir,
    box: plainBox,
    computerName: () => 'Test Mac',
    platform: 'macos',
    appVersion: '1.8.0',
    families,
    changed: () => undefined,
    log: () => undefined,
    lanAddresses: () => ['127.0.0.1'],
    bonjour: false,
    port: 0,
    certificate: async () => cert,
  })
  rigs.push({ link, dir })
  return { link, heard, connected }
}

interface Phone {
  ws: WebSocket
  fingerprint: Buffer
  ask(t: string, b?: Record<string, unknown>): Promise<{ ok: boolean; b: Record<string, unknown> }>
  send(raw: string): void
  closed: Promise<number>
  incoming: Array<Record<string, unknown>>
}

function connect(port: number, headers: Record<string, string> = {}): Promise<Phone> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`wss://127.0.0.1:${port}/link`, { rejectUnauthorized: false, headers, perMessageDeflate: false })
    let fingerprint = Buffer.alloc(0)
    let counter = 0
    const waiting = new Map<string, (m: { ok: boolean; b: Record<string, unknown> }) => void>()
    const incoming: Phone['incoming'] = []
    const closed = new Promise<number>((done) => ws.on('close', (code) => done(code)))
    ws.on('upgrade', (res) => {
      fingerprint = createHash('sha256')
        .update((res.socket as TLSSocket).getPeerCertificate(true).raw)
        .digest()
    })
    ws.on('message', (data) => {
      const m = JSON.parse(String(data)) as Record<string, unknown>
      if ((m.t === 'ok' || m.t === 'error') && typeof m.re === 'string') {
        waiting.get(m.re)?.({ ok: m.t === 'ok', b: (m.b ?? {}) as Record<string, unknown> })
        waiting.delete(m.re)
        return
      }
      incoming.push(m)
      // The phone answers the computer's requests (unpair, ping) with ok.
      if (typeof m.id === 'string') ws.send(JSON.stringify({ v: 1, t: 'ok', re: m.id, b: {} }))
    })
    ws.on('error', reject)
    ws.on('open', () =>
      resolve({
        ws,
        fingerprint,
        incoming,
        closed,
        send: (raw) => ws.send(raw),
        ask: (t, b = {}) =>
          new Promise((done) => {
            const id = `p${++counter}`
            waiting.set(id, done)
            ws.send(JSON.stringify({ v: 1, id, t, b }))
          }),
      }),
    )
  })
}

function keyPair(): { privateKey: KeyObject; raw: Buffer } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return { privateKey, raw: publicKey.export({ format: 'der', type: 'spki' }).subarray(12) }
}

const PHONE = { id: 'phone0000aaaa1111', name: 'Test iPhone', kind: 'phone', platform: 'ios', app: '1.0.0' }

async function hello(phone: Phone, id = PHONE.id): Promise<Record<string, unknown>> {
  const reply = await phone.ask('hello', { device: { ...PHONE, id }, caps: ['tabs', 'tasks', 'sense', 'approvals', 'apps'] })
  expect(reply.ok).toBe(true)
  return reply.b
}

async function pairWithCode(phone: Phone, code: string, computerId: string, key: { raw: Buffer }, id = PHONE.id): Promise<{ ok: boolean; error?: string }> {
  const nonce = randomBytes(16)
  const start = await phone.ask('pair.start', { method: 'code', key: b64(key.raw), nonce: b64(nonce) })
  if (!start.ok) return { ok: false, error: String(start.b.code) }
  const t = transcript({ fingerprint: phone.fingerprint, phoneKey: key.raw, phoneId: id, computerId, phoneNonce: nonce, computerNonce: unb64(start.b.nonce) as Buffer, method: 'code' })
  const bits = codeBits(code) as number[]
  const nonces = bits.map(() => randomBytes(16))
  const commit = await phone.ask('pair.commit', { c: bits.map((bit, i) => b64(commitment(t, 'phone', i, bit, nonces[i] as Buffer))) })
  if (!commit.ok) return { ok: false, error: String(commit.b.code) }
  const theirs = (commit.b.c as string[]).map((c) => unb64(c) as Buffer)
  for (let i = 0; i < 20; i++) {
    const reveal = await phone.ask('pair.reveal', { i, n: b64(nonces[i] as Buffer) })
    if (!reveal.ok) return { ok: false, error: String(reveal.b.code) }
    if (!commitment(t, 'computer', i, bits[i] as number, unb64(reveal.b.n) as Buffer).equals(theirs[i] as Buffer)) return { ok: false, error: 'computer_lied' }
  }
  return { ok: true }
}

async function signIn(phone: Phone, helloReply: Record<string, unknown>, key: { privateKey: KeyObject }, id = PHONE.id): Promise<{ ok: boolean; b: Record<string, unknown> }> {
  const computerId = (helloReply.device as { id: string }).id
  const message = authMessage(phone.fingerprint, id, computerId, unb64(helloReply.nonce) as Buffer)
  return phone.ask('auth', { sig: b64(sign(null, message, key.privateKey)) })
}

async function pairedPhone(r: Rig, key = keyPair()): Promise<{ phone: Phone; key: ReturnType<typeof keyPair> }> {
  await r.link.openPairing()
  const status = r.link.status()
  const phone = await connect(status.port as number)
  const h = await hello(phone)
  expect(await pairWithCode(phone, r.link.status().pairing?.code ?? '', r.link.computerId, key)).toEqual({ ok: true })
  expect((await signIn(phone, h, key)).ok).toBe(true)
  return { phone, key }
}

describe('the phone link over a real socket', () => {
  it('pairs with the typed code, signs in and answers a family request', async () => {
    const r = await rig()
    await r.link.openPairing()
    const port = r.link.status().port as number
    const phone = await connect(port)
    // The phone sees the computer's own certificate.
    expect(phone.fingerprint.equals(cert.fingerprint)).toBe(true)
    expect(r.link.status().fingerprint).toBe(b64(cert.fingerprint))
    const h = await hello(phone)
    expect(h).toMatchObject({ device: { kind: 'computer', name: 'Test Mac', platform: 'macos' }, paired: false, pairing: { open: true, methods: ['secret', 'code'] } })
    expect(h.caps).toEqual(['tabs', 'companion', 'approvals', 'engines', 'tasks', 'apps', 'details'])
    expect(unb64(h.nonce)).toHaveLength(32)
    // Families wait for sign-in.
    expect((await phone.ask('tabs.list')).b.code).toBe('not_authenticated')
    const key = keyPair()
    const code = r.link.status().pairing?.code as string
    expect(await pairWithCode(phone, code, r.link.computerId, key)).toEqual({ ok: true })
    expect(r.link.status().pairing?.code).not.toBe(code)
    expect((await signIn(phone, h, key)).ok).toBe(true)
    expect(r.connected).toEqual([PHONE.id])
    expect(r.link.status().phones).toMatchObject([{ id: PHONE.id, name: 'Test iPhone', connected: true }])
    const tabs = await phone.ask('tabs.list')
    expect(tabs).toEqual({ ok: true, b: { tabs: [{ id: 't1', title: 'Example', url: 'https://example.com/', active: true }] } })
    // A request type nobody answers gets an error, not silence.
    expect((await phone.ask('ping')).ok).toBe(true)
  })

  it('pairs with the QR secret, then signs in again on a new connection', async () => {
    const r = await rig()
    await r.link.openPairing()
    const qr = new URL(r.link.status().pairing?.qrText ?? 'x:')
    expect(qr.searchParams.get('fp')).toBe(b64(cert.fingerprint))
    const secret = unb64(qr.searchParams.get('s')) as Buffer
    const phone = await connect(r.link.status().port as number)
    const h = await hello(phone)
    expect((h.device as { id: string }).id).toBe(qr.searchParams.get('id'))
    const key = keyPair()
    const nonce = randomBytes(16)
    const start = await phone.ask('pair.start', { method: 'secret', key: b64(key.raw), nonce: b64(nonce) })
    const t = transcript({ fingerprint: phone.fingerprint, phoneKey: key.raw, phoneId: PHONE.id, computerId: r.link.computerId, phoneNonce: nonce, computerNonce: unb64(start.b.nonce) as Buffer, method: 'secret' })
    const proof = await phone.ask('pair.secret', { proof: b64(secretProof(secret, 'phone', t)) })
    expect(proof).toEqual({ ok: true, b: { proof: b64(secretProof(secret, 'computer', t)) } })
    expect((await signIn(phone, h, key)).ok).toBe(true)
    phone.ws.close(1000)
    await phone.closed

    const again = await connect(r.link.status().port as number)
    const h2 = await hello(again)
    expect(h2.paired).toBe(true)
    expect(h2.nonce).not.toBe(h.nonce)
    expect((await signIn(again, h2, key)).ok).toBe(true)
  })

  it('refuses a wrong signature, and a nonce signs in only once', async () => {
    const r = await rig()
    const { key } = await pairedPhone(r)
    const phone = await connect(r.link.status().port as number)
    const h = await hello(phone)
    expect((await signIn(phone, h, keyPair())).b.code).toBe('not_paired')
    // The right key over the spent nonce: still no.
    expect((await signIn(phone, h, key)).b.code).toBe('not_paired')
    // An unknown phone.
    const stranger = await connect(r.link.status().port as number)
    const sh = await hello(stranger, 'strangerphone01')
    expect(sh.paired).toBe(false)
    expect((await signIn(stranger, sh, keyPair(), 'strangerphone01')).b.code).toBe('not_paired')
  })

  it('a wrong code fails, burns the code, and five failures close pairing', async () => {
    const r = await rig()
    await r.link.openPairing()
    const port = r.link.status().port as number
    for (let i = 0; i < 5; i++) {
      const phone = await connect(port)
      await hello(phone)
      const shown = r.link.status().pairing?.code as string
      const wrong = shown === '000000' ? '000001' : '000000'
      expect((await pairWithCode(phone, wrong, r.link.computerId, keyPair())).error).toBe('pair_failed')
      phone.ws.close()
    }
    expect(r.link.status().pairing).toBeNull()
    // No phone is paired and pairing closed: the server stops waiting.
    await new Promise((done) => setTimeout(done, 50))
    expect(r.link.status().running).toBe(false)
    await expect(connect(port)).rejects.toThrow()
  })

  it('a newer connection from the same phone replaces the older (4003)', async () => {
    const r = await rig()
    const { phone, key } = await pairedPhone(r)
    const second = await connect(r.link.status().port as number)
    expect((await signIn(second, await hello(second), key)).ok).toBe(true)
    expect(await phone.closed).toBe(4003)
    // The phone can see its close before this side has dropped the older session.
    await vi.waitFor(() => expect(r.link.sessions()).toHaveLength(1), { timeout: 5000 })
  })

  it('unpairing from the computer tells the phone, forgets it and closes with 4002', async () => {
    const r = await rig()
    const { phone } = await pairedPhone(r)
    await r.link.unpair(PHONE.id)
    expect(await phone.closed).toBe(4002)
    expect(phone.incoming.some((m) => m.t === 'unpair')).toBe(true)
    expect(r.link.status().phones).toEqual([])
    // Nothing to wait for once pairing closes too: the server stops.
    r.link.closePairing()
    await new Promise((done) => setTimeout(done, 50))
    expect(r.link.status().running).toBe(false)
  })

  it('unpairing from the phone forgets it too', async () => {
    const r = await rig()
    const { phone } = await pairedPhone(r)
    expect((await phone.ask('unpair')).ok).toBe(true)
    expect(await phone.closed).toBe(4002)
    expect(r.link.registry.get(PHONE.id)).toBeUndefined()
  })

  it('closes with 4000 on a broken frame, and answers another version first', async () => {
    const r = await rig()
    await r.link.openPairing()
    const port = r.link.status().port as number
    const one = await connect(port)
    one.send('{not json')
    expect(await one.closed).toBe(4000)
    const two = await connect(port)
    const answered = new Promise<Record<string, unknown>>((done) => two.ws.once('message', (d) => done(JSON.parse(String(d)) as Record<string, unknown>)))
    two.send(JSON.stringify({ v: 2, id: 'p1', t: 'hello', b: {} }))
    expect(await answered).toMatchObject({ v: 1, t: 'error', re: 'p1', b: { code: 'unsupported_version' } })
    expect(await two.closed).toBe(4000)
  })

  it('closes with 4008 beyond the burst', async () => {
    const r = await rig()
    await r.link.openPairing()
    const phone = await connect(r.link.status().port as number)
    for (let i = 0; i < 300; i++) phone.send(JSON.stringify({ v: 1, id: `p${i}`, t: 'ping' }))
    expect(await phone.closed).toBe(4008)
  })

  it('refuses a page in a browser (Origin) and another Host', async () => {
    const r = await rig()
    await r.link.openPairing()
    const port = r.link.status().port as number
    await expect(connect(port, { Origin: 'https://evil.example' })).rejects.toThrow(/403/)
    await expect(connect(port, { Host: `evil.example:${port}` })).rejects.toThrow(/403/)
  })

  it('serves the borrowed engines only with the phone’s own token', async () => {
    const r = await rig()
    await pairedPhone(r)
    const port = r.link.status().port as number
    const token = r.link.registry.get(PHONE.id)?.token as string
    const get = (headers: Record<string, string>, at = port): Promise<{ status: number; body: string; cors: string | undefined }> =>
      new Promise((done, fail) => {
        const req = httpsRequest({ host: '127.0.0.1', port: at, path: '/engines/v1/models', method: 'GET', rejectUnauthorized: false, headers }, (res) => {
          let body = ''
          res.on('data', (c) => (body += String(c)))
          res.on('end', () => done({ status: res.statusCode ?? 0, body, cors: res.headers['access-control-allow-origin'] as string | undefined }))
        })
        req.on('error', fail)
        req.end()
      })
    expect((await get({})).status).toBe(401)
    expect((await get({ authorization: 'Bearer wrong-token-wrong-token' })).status).toBe(401)
    const ok = await get({ authorization: `Bearer ${token}` })
    expect(ok.status).toBe(200)
    expect(JSON.parse(ok.body)).toEqual({ route: '/models', phone: PHONE.id })
    expect(ok.cors).toBeUndefined()
    expect((await get({ authorization: `Bearer ${token}`, origin: 'https://evil.example' })).status).toBe(403)
    // Unpaired: the token stops working.
    await r.link.unpair(PHONE.id)
    await r.link.openPairing()
    expect((await get({ authorization: `Bearer ${token}` }, r.link.status().port as number)).status).toBe(401)
  })
})
