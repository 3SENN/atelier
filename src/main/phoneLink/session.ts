/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// One phone's connection (the link protocol › Messages, Saying hello,
// Pairing, Signing in). It reads and checks every frame, keeps to the rate,
// closes a connection that hasn't signed in or started pairing within ten
// seconds, pings after twenty quiet seconds and gives up after forty-five,
// matches replies to the requests this computer sent, and before sign-in
// answers only hello, ping, pair.* and auth. What a signed-in phone asks goes
// to the link (link.ts), which hands it to the families.
import { randomBytes } from 'node:crypto'
import type { WebSocket } from 'ws'
import { CLOSE, LINK_LIMITS, LinkBucket, LinkError, authMessage, b64, decodeFrame, encode, isDeviceId, unb64, verifyEd25519, type Incoming } from './protocol'
import { PairingAttempt, type PairingWindow } from './pairing'
import type { PairedPhone, PhoneRegistry } from './registry'

export interface SessionDeps {
  computer(): { id: string; name: string; platform: string; app: string }
  fingerprint: Buffer
  window: PairingWindow
  registry: PhoneRegistry
  /** The families this computer takes part in, for this phone (its switches decide). */
  caps(phoneId: string): string[]
  /** A signed-in phone's request; throws a LinkError. */
  answer(session: LinkSession, t: string, b: Record<string, unknown>): Promise<Record<string, unknown> | void>
  /** An event from a signed-in phone. */
  heard(session: LinkSession, t: string, b: Record<string, unknown>): void
  signedIn(session: LinkSession): void
  paired(session: LinkSession, phone: PairedPhone): void
  closed(session: LinkSession, code: number): void
  log(message: string): void
  now?(): number
}

type Phase = 'new' | 'hello' | 'authed'

interface Waiting {
  resolve(body: Record<string, unknown>): void
  reject(err: LinkError): void
  timer: ReturnType<typeof setTimeout>
}

export class LinkSession {
  readonly ws: WebSocket
  readonly remote: string
  /** The address of this computer the phone reached (the engines offer goes to the same one). */
  readonly local: string
  readonly #deps: SessionDeps
  readonly #bucket: LinkBucket
  readonly #pending = new Map<string, Waiting>()
  #phase: Phase = 'new'
  #hello: { id: string; name: string; app: string; caps: string[] } | null = null
  #nonce = randomBytes(32)
  #pair: PairingAttempt | null = null
  #counter = 0
  #authTimer: ReturnType<typeof setTimeout> | null
  #beat: ReturnType<typeof setInterval> | null = null
  #lastHeard: number
  #lastSent: number
  #closed = false

  constructor(ws: WebSocket, addresses: { remote: string; local: string }, deps: SessionDeps) {
    this.ws = ws
    this.remote = addresses.remote.replace(/^::ffff:/i, '')
    this.local = addresses.local.replace(/^::ffff:/i, '')
    this.#deps = deps
    const now = deps.now ?? Date.now
    this.#bucket = new LinkBucket(now)
    this.#lastHeard = now()
    this.#lastSent = now()
    this.#authTimer = setTimeout(() => {
      if (this.#phase !== 'authed' && !this.#pair?.active) this.close(CLOSE.noSignIn, 'Sign in first.')
    }, LINK_LIMITS.authMs)
    this.#authTimer.unref?.()
    ws.on('message', (data: Buffer | ArrayBuffer | Buffer[], binary: boolean) => this.#onFrame(data, binary))
    ws.on('close', (code: number) => this.#onClose(code))
    ws.on('error', () => undefined)
  }

  get signedIn(): boolean {
    return this.#phase === 'authed'
  }

  /** The phone as it said hello (id and name), once it has. */
  get device(): { id: string; name: string; app: string; caps: string[] } | null {
    return this.#hello
  }

  /** Whether the phone takes part in a family (its hello's caps): this computer sends it no requests of another. */
  has(cap: string): boolean {
    return this.#hello?.caps.includes(cap) ?? false
  }

  /** The paired phone behind a signed-in connection, as the registry has it now. */
  get phone(): PairedPhone | null {
    return this.#phase === 'authed' && this.#hello ? (this.#deps.registry.get(this.#hello.id) ?? null) : null
  }

  // ---- sending ----

  #send(text: string): void {
    if (this.#closed || this.ws.readyState !== 1) return
    this.#lastSent = (this.#deps.now ?? Date.now)()
    this.ws.send(text)
  }

  event(t: string, b: Record<string, unknown> = {}, re?: string): void {
    if (this.#phase === 'authed') this.#send(encode(re ? { t, re, b } : { t, b }))
  }

  /** A request to the phone; rejects with its error, `timeout`, or `unavailable` once the connection is gone. */
  request(t: string, b: Record<string, unknown> = {}, timeoutMs: number = LINK_LIMITS.replyMs): Promise<Record<string, unknown>> {
    if (this.#phase !== 'authed' || this.#closed) return Promise.reject(new LinkError('unavailable', 'The phone isn’t connected.'))
    const id = `c${++this.#counter}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.#pending.delete(id)) reject(new LinkError('timeout', 'The phone didn’t answer in time.'))
      }, timeoutMs)
      timer.unref?.()
      this.#pending.set(id, { resolve, reject, timer })
      this.#send(encode({ id, t, b }))
    })
  }

  close(code: number, reason = ''): void {
    if (this.#closed) return
    try {
      this.ws.close(code, reason.slice(0, 120))
    } catch {
      this.ws.terminate()
    }
    // A peer that never answers the close frame is let go.
    setTimeout(() => this.ws.terminate(), 2_000).unref?.()
  }

  // ---- receiving ----

  #onFrame(data: Buffer | ArrayBuffer | Buffer[], binary: boolean): void {
    if (binary) return this.close(CLOSE.badMessage, 'Text frames only.')
    if (!this.#bucket.take()) return this.close(CLOSE.tooFast, 'Too many messages.')
    this.#lastHeard = (this.#deps.now ?? Date.now)()
    const text = Buffer.isBuffer(data) ? data.toString('utf8') : Array.isArray(data) ? Buffer.concat(data).toString('utf8') : Buffer.from(data).toString('utf8')
    const read = decodeFrame(text)
    if ('close' in read) {
      if (read.answer) this.#send(JSON.stringify(read.answer))
      return this.close(read.close, 'That message broke the format.')
    }
    void this.#handle(read.message)
  }

  async #handle(m: Incoming): Promise<void> {
    if (m.kind === 'reply') {
      const waiting = this.#pending.get(m.re)
      if (!waiting) return
      this.#pending.delete(m.re)
      clearTimeout(waiting.timer)
      if (m.ok) waiting.resolve(m.b)
      else waiting.reject(new LinkError(typeof m.b.code === 'string' ? m.b.code : 'internal', typeof m.b.message === 'string' ? m.b.message.slice(0, 500) : 'The phone couldn’t do that.'))
      return
    }
    if (m.kind === 'event') {
      if (this.#phase === 'authed') this.#deps.heard(this, m.t, m.b)
      return
    }
    try {
      const result = await this.#answer(m.t, m.b)
      this.#send(encode({ t: 'ok', re: m.id, b: result ?? {} }))
    } catch (err) {
      const code = err instanceof LinkError ? err.code : 'internal'
      const message = err instanceof LinkError ? err.message : 'Something went wrong on this computer.'
      if (!(err instanceof LinkError)) this.#deps.log(`A request failed (${m.t}): ${err instanceof Error ? err.message : String(err)}`)
      this.#send(encode({ t: 'error', re: m.id, b: { code, message } }))
      if (code.startsWith('pair_')) this.#deps.log(`Pairing failed (${code})`)
    }
  }

  async #answer(t: string, b: Record<string, unknown>): Promise<Record<string, unknown> | void> {
    if (t === 'ping') return {}
    if (t === 'hello') return this.#helloReply(b)
    if (this.#phase === 'new') throw new LinkError('not_authenticated', 'Say hello first.')
    switch (t) {
      case 'pair.start':
        return this.#pairStart(b)
      case 'pair.secret': {
        const attempt = this.#attempt('secret')
        const reply = attempt.secret(b)
        this.#paired(attempt)
        return reply
      }
      case 'pair.commit':
        return this.#attempt('code').commit(b)
      case 'pair.reveal': {
        const attempt = this.#attempt('code')
        const { n, paired } = attempt.reveal(b)
        if (paired) this.#paired(attempt)
        return { n }
      }
      case 'auth':
        return this.#auth(b)
    }
    if (this.#phase !== 'authed') throw new LinkError('not_authenticated', 'Sign in first.')
    return this.#deps.answer(this, t, b)
  }

  #helloReply(b: Record<string, unknown>): Record<string, unknown> {
    if (this.#phase === 'authed') throw new LinkError('bad_message', 'Already signed in.')
    const d = (b.device ?? {}) as Record<string, unknown>
    if (!isDeviceId(d.id) || d.kind !== 'phone') throw new LinkError('bad_message', 'A phone says who it is.')
    const name = typeof d.name === 'string' && d.name.trim() ? d.name.trim().slice(0, 60) : 'iPhone'
    const caps = Array.isArray(b.caps) ? b.caps.filter((c): c is string => typeof c === 'string').slice(0, 32) : []
    this.#hello = { id: d.id, name, app: typeof d.app === 'string' ? d.app.slice(0, 40) : '', caps }
    this.#phase = 'hello'
    const computer = this.#deps.computer()
    return {
      device: { id: computer.id, name: computer.name, kind: 'computer', platform: computer.platform, app: computer.app },
      caps: this.#deps.caps(d.id),
      paired: this.#deps.registry.get(d.id) !== undefined,
      nonce: b64(this.#nonce),
      pairing: { open: this.#deps.window.open, methods: ['secret', 'code'] },
    }
  }

  #pairStart(b: Record<string, unknown>): Record<string, unknown> {
    if (this.#phase === 'authed') throw new LinkError('bad_message', 'This phone is already signed in.')
    const hello = this.#hello as { id: string }
    const { attempt, nonce } = PairingAttempt.start(this.#deps.window, b, { fingerprint: this.#deps.fingerprint, phoneId: hello.id, computerId: this.#deps.computer().id })
    this.#pair = attempt
    return { nonce }
  }

  #attempt(method: 'secret' | 'code'): PairingAttempt {
    const attempt = this.#pair
    if (!attempt || attempt.method !== method || !attempt.active) throw new LinkError('bad_message', method === 'secret' ? 'No pairing with the QR code was started.' : 'No pairing with a code was started.')
    return attempt
  }

  /** The phone proved it holds the secret or the code: hold its key until it signs in (30 seconds). */
  #paired(attempt: PairingAttempt): void {
    const hello = this.#hello as { id: string; name: string }
    this.#pair = null
    const held = this.#deps.registry.hold({ id: hello.id, name: hello.name, key: b64(attempt.key) }, LINK_LIMITS.pairSignInMs, () => this.#deps.log(`${hello.name} paired but didn’t sign in; its key was forgotten.`))
    this.#deps.log(`Paired with ${hello.name}`)
    this.#deps.paired(this, held)
    // Pairing counts as starting to sign in: the 10-second timer gives way to the 30-second one.
    if (this.#authTimer) clearTimeout(this.#authTimer)
    this.#authTimer = setTimeout(() => {
      if (this.#phase !== 'authed') this.close(CLOSE.noSignIn, 'Sign in first.')
    }, LINK_LIMITS.pairSignInMs)
    this.#authTimer.unref?.()
  }

  #auth(b: Record<string, unknown>): Record<string, unknown> {
    if (this.#phase === 'authed') return {}
    const hello = this.#hello as { id: string; name: string }
    const known = this.#deps.registry.find(hello.id)
    const nonce = this.#nonce
    // A nonce signs in once, whatever the outcome.
    this.#nonce = randomBytes(32)
    if (!known) throw new LinkError('not_paired', 'This computer doesn’t know this phone. Pair it again.')
    const key = unb64(known.key) ?? Buffer.alloc(0)
    const sig = unb64(b.sig) ?? Buffer.alloc(0)
    const message = authMessage(this.#deps.fingerprint, hello.id, this.#deps.computer().id, nonce)
    if (!verifyEd25519(key, message, sig)) throw new LinkError('not_paired', 'That signature isn’t from the phone this computer paired.')
    this.#phase = 'authed'
    if (this.#authTimer) clearTimeout(this.#authTimer)
    this.#authTimer = null
    this.#deps.registry.signedIn(hello.id, { name: hello.name, address: this.remote, at: (this.#deps.now ?? Date.now)() })
    this.#startBeat()
    this.#deps.signedIn(this)
    return {}
  }

  /** Either side pings after 20 quiet seconds; 45 seconds without a word ends it. */
  #startBeat(): void {
    const now = this.#deps.now ?? Date.now
    this.#beat = setInterval(() => {
      const t = now()
      if (t - this.#lastHeard >= LINK_LIMITS.silenceMs) {
        this.ws.terminate()
        return
      }
      if (t - this.#lastHeard >= LINK_LIMITS.pingMs && t - this.#lastSent >= LINK_LIMITS.pingMs / 2) void this.request('ping', {}, 10_000).catch(() => undefined)
    }, 5_000)
    this.#beat.unref?.()
  }

  #onClose(code: number): void {
    if (this.#closed) return
    this.#closed = true
    this.#pair?.abandon()
    this.#pair = null
    if (this.#authTimer) clearTimeout(this.#authTimer)
    if (this.#beat) clearInterval(this.#beat)
    for (const waiting of this.#pending.values()) {
      clearTimeout(waiting.timer)
      waiting.reject(new LinkError('unavailable', 'The phone went away.'))
    }
    this.#pending.clear()
    this.#deps.closed(this, code)
  }
}
