/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { PairingAttempt, PairingWindow } from '../src/main/phoneLink/pairing'
import { LINK_LIMITS, LinkError, b64, codeBits, commitment, secretProof, transcript, unb64 } from '../src/main/phoneLink/protocol'

// Pairing per the link protocol: each secret and code is good for one try,
// five failures close the window, it closes after five minutes, and the typed
// code is checked one promised bit at a time. The phone's side is played here
// with the same maths.

const FP = Buffer.alloc(32, 0xab)
const WHO = { fingerprint: FP, phoneId: 'phone0000aaaa', computerId: 'desk0000bbbb' }

function windowAt(start = 1_000, codes = ['123456', '654321', '000001', '999999', '424242', '111111', '222222', '333333']) {
  let now = start
  const queue = [...codes]
  const w = new PairingWindow({ now: () => now, code: () => queue.shift() ?? '777777' })
  return { w, advance: (ms: number) => (now += ms) }
}

/** The phone's pair.start, and the transcript it then holds. */
function phoneStart(w: PairingWindow, method: 'secret' | 'code') {
  const key = randomBytes(32)
  const nonce = randomBytes(16)
  const { attempt, nonce: theirs } = PairingAttempt.start(w, { method, key: b64(key), nonce: b64(nonce) }, WHO)
  const t = transcript({ fingerprint: FP, phoneKey: key, phoneId: WHO.phoneId, computerId: WHO.computerId, phoneNonce: nonce, computerNonce: unb64(theirs) as Buffer, method })
  return { attempt, t, key }
}

const codeOf = (err: unknown): string => (err instanceof LinkError ? err.code : String(err))

/** Plays the phone through the typed-code rounds; returns how many rounds the computer accepted, or the error. */
function typeCode(w: PairingWindow, typed: string): { rounds: number; error: string | null; paired: boolean; t: Buffer } {
  const { attempt, t } = phoneStart(w, 'code')
  const bits = codeBits(typed) as number[]
  const nonces = bits.map(() => randomBytes(16))
  const reply = attempt.commit({ c: bits.map((bit, i) => b64(commitment(t, 'phone', i, bit, nonces[i] as Buffer))) })
  const theirs = reply.c.map((c) => unb64(c) as Buffer)
  let rounds = 0
  for (let i = 0; i < LINK_LIMITS.codeRounds; i++) {
    try {
      const { n, paired } = attempt.reveal({ i, n: b64(nonces[i] as Buffer) })
      // The phone checks the computer's number against its promise, with its own bit.
      expect(commitment(t, 'computer', i, bits[i] as number, unb64(n) as Buffer).equals(theirs[i] as Buffer)).toBe(true)
      rounds++
      if (paired) return { rounds, error: null, paired: true, t }
    } catch (err) {
      return { rounds, error: codeOf(err), paired: false, t }
    }
  }
  return { rounds, error: null, paired: false, t }
}

describe('the pairing window', () => {
  it('opens for five minutes with a 16-byte secret and a six-digit code', () => {
    const { w, advance } = windowAt()
    expect(w.open).toBe(false)
    const shown = w.openWindow()
    expect(shown.secret).toHaveLength(16)
    expect(shown.code).toMatch(/^\d{6}$/)
    advance(LINK_LIMITS.pairWindowMs - 1)
    expect(w.open).toBe(true)
    advance(1)
    expect(w.open).toBe(false)
  })

  it('makes a new secret and code after every try, and closes after five failures', () => {
    const { w } = windowAt()
    const first = w.openWindow()
    w.tried(true)
    const second = w.shown
    expect(second?.code).not.toBe(first.code)
    expect(second?.secret.equals(first.secret)).toBe(false)
    for (let i = 0; i < LINK_LIMITS.pairFailures - 1; i++) w.tried(false)
    expect(w.shown?.failures).toBe(4)
    w.tried(false)
    expect(w.open).toBe(false)
  })

  it('refuses to start when it is closed', () => {
    const { w } = windowAt()
    expect(() => phoneStart(w, 'code')).toThrow(expect.objectContaining({ code: 'pair_closed' }))
  })

  it('refuses a start with a bad key or nonce', () => {
    const { w } = windowAt()
    w.openWindow()
    for (const body of [
      { method: 'code', key: b64(randomBytes(31)), nonce: b64(randomBytes(16)) },
      { method: 'code', key: b64(randomBytes(32)), nonce: b64(randomBytes(8)) },
      { method: 'magic', key: b64(randomBytes(32)), nonce: b64(randomBytes(16)) },
    ]) {
      expect(() => PairingAttempt.start(w, body, WHO)).toThrow(expect.objectContaining({ code: 'bad_message' }))
    }
  })
})

describe('pairing with the QR secret', () => {
  it('accepts the secret on screen and proves it back', () => {
    const { w } = windowAt()
    const shown = w.openWindow()
    const { attempt, t } = phoneStart(w, 'secret')
    const reply = attempt.secret({ proof: b64(secretProof(shown.secret, 'phone', t)) })
    expect(reply.proof).toBe(b64(secretProof(shown.secret, 'computer', t)))
    // Used once: the next phone needs the new secret.
    expect(w.shown?.secret.equals(shown.secret)).toBe(false)
  })

  it('answers pair_failed for a wrong secret and pair_used for a spent one', () => {
    const { w } = windowAt()
    const first = w.openWindow()
    const one = phoneStart(w, 'secret')
    one.attempt.secret({ proof: b64(secretProof(first.secret, 'phone', one.t)) })
    const two = phoneStart(w, 'secret')
    expect(() => two.attempt.secret({ proof: b64(secretProof(first.secret, 'phone', two.t)) })).toThrow(expect.objectContaining({ code: 'pair_used' }))
    const three = phoneStart(w, 'secret')
    expect(() => three.attempt.secret({ proof: b64(secretProof(randomBytes(16), 'phone', three.t)) })).toThrow(expect.objectContaining({ code: 'pair_failed' }))
    expect(w.shown?.failures).toBe(1)
  })

  it('fails when the phone saw another certificate (someone in between)', () => {
    const { w } = windowAt()
    const shown = w.openWindow()
    const key = randomBytes(32)
    const nonce = randomBytes(16)
    const { attempt, nonce: theirs } = PairingAttempt.start(w, { method: 'secret', key: b64(key), nonce: b64(nonce) }, WHO)
    const seen = transcript({ fingerprint: Buffer.alloc(32, 1), phoneKey: key, phoneId: WHO.phoneId, computerId: WHO.computerId, phoneNonce: nonce, computerNonce: unb64(theirs) as Buffer, method: 'secret' })
    expect(() => attempt.secret({ proof: b64(secretProof(shown.secret, 'phone', seen)) })).toThrow(expect.objectContaining({ code: 'pair_failed' }))
  })
})

describe('pairing with the typed code', () => {
  it('pairs after twenty rounds with the right code', () => {
    const { w } = windowAt()
    w.openWindow()
    const result = typeCode(w, '123456')
    expect(result).toMatchObject({ rounds: 20, paired: true, error: null })
    // Tried once: a new code is on screen.
    expect(w.shown?.code).toBe('654321')
  })

  it('stops at the first wrong bit, reveals nothing more, and burns the code', () => {
    const { w } = windowAt()
    w.openWindow()
    // 123456 and 123457 differ only in the last bit: nineteen rounds pass, the twentieth fails.
    expect(typeCode(w, '123457')).toMatchObject({ rounds: 19, error: 'pair_failed', paired: false })
    expect(w.shown?.code).toBe('654321')
    expect(w.shown?.failures).toBe(1)
    // 000000 against 654321 (1001 1111 1011 1111 0001) fails in the first round.
    expect(typeCode(w, '000000')).toMatchObject({ rounds: 0, error: 'pair_failed' })
  })

  it('counts a typed-code try that is dropped after its promises as a failed try', () => {
    const { w } = windowAt()
    w.openWindow()
    const { attempt, t } = phoneStart(w, 'code')
    const bits = codeBits('123456') as number[]
    attempt.commit({ c: bits.map((bit, i) => b64(commitment(t, 'phone', i, bit, randomBytes(16)))) })
    attempt.abandon()
    expect(w.shown?.code).toBe('654321')
    expect(w.shown?.failures).toBe(1)
    // Dropped before any promise: nothing was tried, the code stays.
    const second = phoneStart(w, 'code')
    second.attempt.abandon()
    expect(w.shown?.code).toBe('654321')
  })

  it('wants the rounds in order and twenty promises', () => {
    const { w } = windowAt()
    w.openWindow()
    const { attempt } = phoneStart(w, 'code')
    expect(() => attempt.reveal({ i: 0, n: b64(randomBytes(16)) })).toThrow(expect.objectContaining({ code: 'bad_message' }))
    expect(() => attempt.commit({ c: [b64(randomBytes(32))] })).toThrow(expect.objectContaining({ code: 'bad_message' }))
    const two = phoneStart(w, 'code')
    const bits = codeBits('123456') as number[]
    const nonces = bits.map(() => randomBytes(16))
    two.attempt.commit({ c: bits.map((bit, i) => b64(commitment(two.t, 'phone', i, bit, nonces[i] as Buffer))) })
    expect(() => two.attempt.reveal({ i: 1, n: b64(nonces[1] as Buffer) })).toThrow(expect.objectContaining({ code: 'pair_failed' }))
  })

  it('a promise made against a code that has since been replaced fails without counting again', () => {
    const { w } = windowAt()
    w.openWindow()
    const { attempt, t } = phoneStart(w, 'code')
    const bits = codeBits('123456') as number[]
    const nonces = bits.map(() => randomBytes(16))
    attempt.commit({ c: bits.map((bit, i) => b64(commitment(t, 'phone', i, bit, nonces[i] as Buffer))) })
    // Another phone's try replaced the code in the meantime.
    w.tried(false)
    expect(() => attempt.reveal({ i: 0, n: b64(nonces[0] as Buffer) })).toThrow(expect.objectContaining({ code: 'pair_failed' }))
    expect(w.shown?.failures).toBe(1)
  })
})
