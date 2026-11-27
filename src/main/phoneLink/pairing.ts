/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Pairing a phone (the link protocol › Pairing). The window the person opens
// shows one QR secret and one six-digit code at a time, each good for one
// try: after any try, pass or fail, both are replaced; five failures close the
// window, and it closes by itself after five minutes. A connection's pairing
// is a small state machine over that window: start, then the secret's proof,
// or the twenty promises and their reveals for the typed code. Pure (the
// randomness and the clock are passed in), so every rule is unit-tested.
import { randomBytes, randomInt } from 'node:crypto'
import { LINK_LIMITS, LinkError, bytesEqual, codeBits, commitment, secretProof, transcript, unb64, b64, type PairMethod } from './protocol'

export interface PairingDeps {
  now?(): number
  random?(n: number): Buffer
  /** A uniformly random six-digit code. */
  code?(): string
}

export interface PairingShown {
  secret: Buffer
  code: string
  until: number
  failures: number
}

/** The window on the computer's screen: what it shows now, and the secrets already spent. */
export class PairingWindow {
  readonly #now: () => number
  readonly #random: (n: number) => Buffer
  readonly #code: () => string
  #shown: PairingShown | null = null
  /** Secrets shown and spent since the window opened, to answer pair_used. */
  #used: Buffer[] = []
  #onChange: () => void = () => undefined

  constructor(deps: PairingDeps = {}) {
    this.#now = deps.now ?? Date.now
    this.#random = deps.random ?? ((n) => randomBytes(n))
    this.#code = deps.code ?? (() => String(randomInt(0, 1_000_000)).padStart(6, '0'))
  }

  onChange(fn: () => void): void {
    this.#onChange = fn
  }

  /** What is shown, or null when the window is closed (or ran out of time). */
  get shown(): PairingShown | null {
    if (this.#shown && this.#now() >= this.#shown.until) this.close()
    return this.#shown
  }

  get open(): boolean {
    return this.shown !== null
  }

  /** Opens the window (or keeps it open) for five minutes with a fresh secret and code. */
  openWindow(): PairingShown {
    this.#used = []
    this.#shown = { secret: this.#random(16), code: this.#code(), until: this.#now() + LINK_LIMITS.pairWindowMs, failures: 0 }
    this.#onChange()
    return this.#shown
  }

  close(): void {
    if (!this.#shown) return
    this.#shown = null
    this.#used = []
    this.#onChange()
  }

  /** A try happened: the secret and code are spent and replaced; a failure counts toward closing. */
  tried(passed: boolean): void {
    const shown = this.#shown
    if (!shown) return
    this.#used.push(shown.secret)
    const failures = passed ? 0 : shown.failures + 1
    if (failures >= LINK_LIMITS.pairFailures) {
      this.close()
      return
    }
    this.#shown = { secret: this.#random(16), code: this.#code(), until: shown.until, failures }
    this.#onChange()
  }

  wasUsed(test: (secret: Buffer) => boolean): boolean {
    return this.#used.some(test)
  }

  random(n: number): Buffer {
    return this.#random(n)
  }
}

/** One connection's pairing, from pair.start to the stored key. */
export class PairingAttempt {
  readonly method: PairMethod
  readonly key: Buffer
  readonly transcript: Buffer
  readonly #window: PairingWindow
  /** The typed code this attempt promised against; a newer code on screen makes it stale. */
  #code: string | null = null
  #bits: number[] | null = null
  #theirs: Buffer[] | null = null
  #mine: Buffer[] | null = null
  #round = 0
  #over = false

  private constructor(window: PairingWindow, method: PairMethod, key: Buffer, t: Buffer) {
    this.#window = window
    this.method = method
    this.key = key
    this.transcript = t
  }

  /** pair.start: checks the body and works out the transcript. Returns the attempt and the computer's nonce. */
  static start(window: PairingWindow, body: Record<string, unknown>, who: { fingerprint: Buffer; phoneId: string; computerId: string }): { attempt: PairingAttempt; nonce: string } {
    if (!window.open) throw new LinkError('pair_closed', 'This computer isn’t showing a pairing code. Open pairing there first.')
    const key = unb64(body.key)
    const phoneNonce = unb64(body.nonce)
    if ((body.method !== 'secret' && body.method !== 'code') || key?.length !== 32 || phoneNonce?.length !== 16) throw new LinkError('bad_message', 'That pairing start is missing something.')
    const nonce = window.random(16)
    const t = transcript({ fingerprint: who.fingerprint, phoneKey: key, phoneId: who.phoneId, computerId: who.computerId, phoneNonce, computerNonce: nonce, method: body.method })
    return { attempt: new PairingAttempt(window, body.method, key, t), nonce: b64(nonce) }
  }

  /** pair.secret: the phone's proof against the secret on screen. Returns the computer's proof; the caller stores the key. */
  secret(body: Record<string, unknown>): { proof: string } {
    if (this.method !== 'secret' || this.#over) throw new LinkError('bad_message', 'No pairing with the QR code was started.')
    this.#over = true
    const shown = this.#window.shown
    if (!shown) throw new LinkError('pair_closed', 'Pairing closed on this computer.')
    const proof = unb64(body.proof) ?? Buffer.alloc(0)
    const expected = secretProof(shown.secret, 'phone', this.transcript)
    if (!bytesEqual(proof, expected)) {
      const used = this.#window.wasUsed((old) => bytesEqual(proof, secretProof(old, 'phone', this.transcript)))
      if (used) throw new LinkError('pair_used', 'That pairing code was already used. Scan the new one.')
      this.#window.tried(false)
      throw new LinkError('pair_failed', 'That pairing code isn’t the one this computer shows.')
    }
    const answer = b64(secretProof(shown.secret, 'computer', this.transcript))
    this.#window.tried(true)
    return { proof: answer }
  }

  /** pair.commit: the phone's twenty promises; the reply is the computer's. From here the code counts as tried. */
  commit(body: Record<string, unknown>): { c: string[] } {
    if (this.method !== 'code' || this.#theirs || this.#over) throw new LinkError('bad_message', 'No pairing with a code was started.')
    const shown = this.#window.shown
    if (!shown) throw new LinkError('pair_closed', 'Pairing closed on this computer.')
    const theirs = Array.isArray(body.c) ? body.c.map(unb64) : []
    if (theirs.length !== LINK_LIMITS.codeRounds || theirs.some((c) => c?.length !== 32)) throw new LinkError('bad_message', 'Twenty promises, please.')
    this.#theirs = theirs as Buffer[]
    this.#code = shown.code
    this.#bits = codeBits(shown.code)
    if (!this.#bits) throw new LinkError('internal', 'The code on screen is not six digits.')
    this.#mine = this.#bits.map(() => this.#window.random(16))
    return { c: this.#bits.map((bit, i) => b64(commitment(this.transcript, 'computer', i, bit, (this.#mine as Buffer[])[i] as Buffer))) }
  }

  /**
   * pair.reveal: round i's number. A mismatch burns the code and reveals
   * nothing more; a match answers with the computer's number. `paired` is
   * true once round 19 was accepted: the caller stores the key then.
   */
  reveal(body: Record<string, unknown>): { n: string; paired: boolean } {
    if (this.method !== 'code' || !this.#theirs || !this.#bits || !this.#mine || this.#over) throw new LinkError('bad_message', 'Promise first.')
    const i = this.#round
    const nonce = unb64(body.n)
    const stale = this.#window.shown?.code !== this.#code
    const good = !stale && body.i === i && nonce?.length === 16 && bytesEqual(this.#theirs[i] as Buffer, commitment(this.transcript, 'phone', i, this.#bits[i] as number, nonce))
    if (!good) {
      this.#over = true
      if (!stale) this.#window.tried(false)
      throw new LinkError('pair_failed', 'That code isn’t the one this computer shows.')
    }
    this.#round += 1
    const mine = b64(this.#mine[i] as Buffer)
    const paired = this.#round === LINK_LIMITS.codeRounds
    if (paired) {
      this.#over = true
      this.#window.tried(true)
    }
    return { n: mine, paired }
  }

  /** The connection closed. A typed-code try that started (pair.commit) and didn't finish counts as a failed try. */
  abandon(): void {
    if (this.#over) return
    this.#over = true
    if (this.method === 'code' && this.#theirs && this.#window.shown?.code === this.#code) this.#window.tried(false)
  }

  /** Whether it is between pair.start and its last step (the sign-in timer waits for it). */
  get active(): boolean {
    return !this.#over
  }
}
