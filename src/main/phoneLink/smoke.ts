/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The phone link in the real app (ATELIER_SMOKE_ONLY=PHONE): Settings › Your
// phone opens pairing and shows the code big; a stand-in phone (a Node
// WebSocket client on this machine, playing the phone's side of the
// protocol) types that code, signs in, sees the smoke server's tab, talks
// to the companion (the offline Messages stand-in answers) and watches the
// answer arrive, and unpairs; the page follows each step. Nothing leaves the
// machine: the phone connects to 127.0.0.1 and Bonjour is off in a smoke run.
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import type { TLSSocket } from 'node:tls'
import WebSocket from 'ws'
import type { SmokeCheck, SmokeContext, SmokeGroup, ShotSpec } from '../smokeBrowser/types'
import { assert, sleep, waitFor } from '../smokeKit'
import { phoneLinkRuntime } from './feature'
import { authMessage, b64, codeBits, commitment, transcript, unb64 } from './protocol'

const PHONE_ID = 'smokephone0001'

/** The phone's side, just enough of it: requests, replies, and the events the computer sends. */
class StandInPhone {
  readonly ws: WebSocket
  readonly events: Array<{ t: string; b: Record<string, unknown> }> = []
  fingerprint = Buffer.alloc(0)
  #n = 0
  readonly #waiting = new Map<string, (m: { ok: boolean; b: Record<string, unknown> }) => void>()

  constructor(port: number) {
    this.ws = new WebSocket(`wss://127.0.0.1:${port}/link`, { rejectUnauthorized: false, perMessageDeflate: false })
    this.ws.on(
      'upgrade',
      (res) =>
        (this.fingerprint = createHash('sha256')
          .update((res.socket as TLSSocket).getPeerCertificate(true).raw)
          .digest()),
    )
    this.ws.on('message', (data) => {
      const m = JSON.parse(String(data)) as { t: string; id?: string; re?: string; b?: Record<string, unknown> }
      if ((m.t === 'ok' || m.t === 'error') && m.re) {
        this.#waiting.get(m.re)?.({ ok: m.t === 'ok', b: m.b ?? {} })
        this.#waiting.delete(m.re)
        return
      }
      this.events.push({ t: m.t, b: m.b ?? {} })
      if (m.id) this.ws.send(JSON.stringify({ v: 1, t: 'ok', re: m.id, b: {} }))
    })
    this.ws.on('error', () => undefined)
  }

  opened(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws.once('open', () => resolve())
      this.ws.once('error', reject)
    })
  }

  ask(t: string, b: Record<string, unknown> = {}): Promise<{ ok: boolean; b: Record<string, unknown> }> {
    return new Promise((resolve) => {
      const id = `p${++this.#n}`
      this.#waiting.set(id, resolve)
      this.ws.send(JSON.stringify({ v: 1, id, t, b }))
    })
  }

  /** hello, the typed code's twenty rounds, and the signed sign-in. */
  async pairAndSignIn(code: string): Promise<void> {
    const hello = await this.ask('hello', { device: { id: PHONE_ID, name: 'Smoke iPhone', kind: 'phone', platform: 'ios', app: '1.0.0' }, caps: ['tabs', 'tasks', 'sense', 'approvals', 'apps'] })
    assert(hello.ok, 'hello was refused')
    const computerId = (hello.b.device as { id: string }).id
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const key = publicKey.export({ format: 'der', type: 'spki' }).subarray(12)
    const nonce = randomBytes(16)
    const start = await this.ask('pair.start', { method: 'code', key: b64(key), nonce: b64(nonce) })
    assert(start.ok, `pair.start: ${JSON.stringify(start.b)}`)
    const t = transcript({ fingerprint: this.fingerprint, phoneKey: key, phoneId: PHONE_ID, computerId, phoneNonce: nonce, computerNonce: unb64(start.b.nonce) as Buffer, method: 'code' })
    const bits = codeBits(code) as number[]
    const nonces = bits.map(() => randomBytes(16))
    const commit = await this.ask('pair.commit', { c: bits.map((bit, i) => b64(commitment(t, 'phone', i, bit, nonces[i] as Buffer))) })
    assert(commit.ok, `pair.commit: ${JSON.stringify(commit.b)}`)
    const theirs = (commit.b.c as string[]).map((c) => unb64(c) as Buffer)
    for (let i = 0; i < bits.length; i++) {
      const reveal = await this.ask('pair.reveal', { i, n: b64(nonces[i] as Buffer) })
      assert(reveal.ok, `pair.reveal ${i}: ${JSON.stringify(reveal.b)}`)
      assert(commitment(t, 'computer', i, bits[i] as number, unb64(reveal.b.n) as Buffer).equals(theirs[i] as Buffer), `the computer's round ${i} didn't open its promise`)
    }
    const auth = await this.ask('auth', { sig: b64(sign(null, authMessage(this.fingerprint, PHONE_ID, computerId, unb64(hello.b.nonce) as Buffer), privateKey)) })
    assert(auth.ok, `auth: ${JSON.stringify(auth.b)}`)
  }
}

const pageText = (ctx: SmokeContext, selector: string): Promise<string | null> => ctx.chrome.ui.executeJavaScript(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`) as Promise<string | null>

const checks: SmokeCheck[] = [
  {
    name: 'phone link: Settings pairs a phone by its code, which then sees tabs, talks to the companion and unpairs',
    async run(ctx) {
      const runtime = phoneLinkRuntime()
      assert(runtime, 'the phone link feature is not running')
      const { link } = runtime
      ctx.server.page('/phone/start', '<!doctype html><title>Phone link smoke</title><p>Hello phone</p>')
      const tab = ctx.tabs.create(`${ctx.server.http}/phone/start`)
      ctx.tabs.openInternal('atelier://settings/phone')
      await waitFor(() => ctx.tabs.snapshot().tabs.some((t) => t.url.startsWith('atelier://settings/phone')), 5000, 'Settings › Your phone')
      await link.openPairing()
      const status = link.status()
      assert(status.pairing && status.port, 'pairing did not open')
      // The code is shown big on the page, the one main holds.
      await waitFor(async () => (await pageText(ctx, '[data-phone-code]'))?.replace(/\s/g, '') === status.pairing?.code, 5000, 'the pairing code on the page')

      const phone = new StandInPhone(status.port)
      await phone.opened()
      assert(phone.fingerprint.toString('base64url') === status.fingerprint, 'the phone saw another certificate')
      await phone.pairAndSignIn(status.pairing.code)
      await waitFor(async () => (await ctx.chrome.ui.executeJavaScript(`document.querySelector('[data-phone-id="${PHONE_ID}"][data-connected]') !== null`)) === true, 5000, 'the page shows the phone connected')

      const tabs = await phone.ask('tabs.list')
      const listed = (tabs.b.tabs as Array<{ id: string; url: string }> | undefined) ?? []
      assert(
        listed.some((t) => t.id === tab.id && t.url.startsWith(ctx.server.http)),
        `tabs.list misses the smoke tab: ${JSON.stringify(tabs.b)}`,
      )

      // Short, so the chat's title fits its sidebar row in the layout audit that runs later.
      const sent = await phone.ask('companion.send', { text: 'Hello from the phone' })
      assert(sent.ok, `companion.send: ${JSON.stringify(sent.b)}`)
      await waitFor(() => phone.events.some((e) => e.t === 'companion.done' && e.b.run === sent.b.run), 15_000, 'the companion’s answer on the phone')
      const done = phone.events.find((e) => e.t === 'companion.done' && e.b.run === sent.b.run)
      assert(done?.b.status === 'done' && typeof done.b.text === 'string' && done.b.text.length > 0, `the answer: ${JSON.stringify(done?.b)}`)
      assert(
        phone.events.some((e) => e.t === 'companion.delta' && e.b.run === sent.b.run),
        'no part of the answer streamed',
      )
      const chats = await phone.ask('companion.chats')
      assert(
        ((chats.b.chats as Array<{ id: string }>) ?? []).some((c) => c.id === sent.b.chat),
        'the new chat is not listed',
      )

      const closed = new Promise<number>((resolve) => phone.ws.once('close', (code) => resolve(code)))
      await phone.ask('unpair')
      assert((await closed) === 4002, 'the computer did not close with 4002 after unpairing')
      await waitFor(async () => (await ctx.chrome.ui.executeJavaScript(`document.querySelector('[data-phone-id="${PHONE_ID}"]') === null`)) === true, 5000, 'the page drops the phone')
      link.closePairing()
      ctx.tabs.close(tab.id)
      await sleep(100)
    },
  },
]

const shots: ShotSpec[] = [
  {
    name: 'settings-phone-pairing',
    async run(ctx) {
      ctx.tabs.openInternal('atelier://settings/phone')
      await phoneLinkRuntime()?.link.openPairing()
      await sleep(400)
      await ctx.shot('settings-phone-pairing')
      phoneLinkRuntime()?.link.closePairing()
    },
  },
]

export const phoneLinkSmoke: SmokeGroup = {
  group: 'PHONE',
  checks,
  shots,
}
