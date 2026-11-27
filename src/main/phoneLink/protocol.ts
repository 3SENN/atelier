/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The phone link's wire format and maths (the link protocol document, version
// 1): the envelope, the limits, the hashing every pairing and sign-in check
// uses, and the small checks on ids and addresses. Pure, so the tests run it
// against the same vectors as the phone.
import { createHash, createHmac, createPublicKey, timingSafeEqual, verify } from 'node:crypto'

export const LINK_VERSION = 1
export const LINK_SERVICE = '_atelier-link._tcp'
export const LINK_PATH = '/link'
export const LINK_DEFAULT_PORT = 47800
/** The engines' OpenAI-compatible address under the link's own server. */
export const ENGINES_PATH = '/engines/v1'

export const LINK_LIMITS = {
  /** One frame, either way. */
  frameBytes: 8 * 1024 * 1024,
  /** Messages a peer may send: a steady rate and a burst. */
  perSecond: 120,
  burst: 240,
  /** A connection that hasn't signed in or started pairing by then is closed (4001). */
  authMs: 10_000,
  /** A newly stored key is kept only if the phone signs in this soon. */
  pairSignInMs: 30_000,
  /** The pairing window stays open this long at most. */
  pairWindowMs: 5 * 60_000,
  /** Failed tries before the window closes. */
  pairFailures: 5,
  /** Rounds of the typed-code check: the code as 20 bits. */
  codeRounds: 20,
  /** A reply is expected this soon, or this soon when a person has to answer first. */
  replyMs: 30_000,
  personMs: 120_000,
  /** Heard nothing this long: send a ping. Heard nothing this long: close. */
  pingMs: 20_000,
  silenceMs: 45_000,
  /** companion.send's text, a tab's address. */
  textChars: 16_000,
  urlChars: 4_096,
  /** An engines request body. */
  bodyBytes: 256 * 1024,
  /** Signed-in phones at once, and sockets at once (signed in or not). */
  sockets: 16,
} as const

export const CLOSE = {
  done: 1000,
  away: 1001,
  badMessage: 4000,
  noSignIn: 4001,
  unpaired: 4002,
  replaced: 4003,
  tooFast: 4008,
} as const

export type LinkErrorCode =
  | 'bad_message'
  | 'unknown_type'
  | 'unsupported_version'
  | 'not_authenticated'
  | 'not_paired'
  | 'pair_closed'
  | 'pair_failed'
  | 'pair_used'
  | 'denied'
  | 'private'
  | 'not_found'
  | 'busy'
  | 'unavailable'
  | 'timeout'
  | 'too_large'
  | 'rate_limited'
  | 'internal'

/** A failure with the protocol's own code; its message is for the person on the phone. */
export class LinkError extends Error {
  readonly code: string

  constructor(code: LinkErrorCode | string, message: string) {
    super(message)
    this.name = 'LinkError'
    this.code = code
  }
}

// ---- encodings ----

export const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url')

/** Base64url without padding, or null for anything else (a padded or standard base64 value too). */
export function unb64(text: unknown): Buffer | null {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null
  return Buffer.from(text, 'base64url')
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && timingSafeEqual(a, b)
}

export const isMessageId = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(s)
export const isDeviceId = (s: unknown): s is string => typeof s === 'string' && /^[a-z0-9]{8,32}$/.test(s)
const TYPE = /^[a-z0-9._]{1,64}$/

// ---- hashing ----

/** label ‖ 0x00 ‖ each part as uint32_be(length) ‖ part. */
export function frame(label: string, parts: readonly Uint8Array[]): Buffer {
  const out: Buffer[] = [Buffer.from(label, 'utf8'), Buffer.from([0])]
  for (const part of parts) {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(part.length)
    out.push(len, Buffer.from(part))
  }
  return Buffer.concat(out)
}

export const H = (label: string, parts: readonly Uint8Array[]): Buffer => createHash('sha256').update(frame(label, parts)).digest()
export const M = (key: Uint8Array, label: string, parts: readonly Uint8Array[]): Buffer => createHmac('sha256', key).update(frame(label, parts)).digest()
const utf8 = (s: string): Buffer => Buffer.from(s, 'utf8')

/** The SHA-256 of a certificate in DER form. */
export function fingerprintOf(der: Uint8Array): Buffer {
  return createHash('sha256').update(der).digest()
}

export type PairMethod = 'secret' | 'code'
export type LinkRole = 'phone' | 'computer'

/** What both sides must agree they saw: the certificate, the phone's key, who they are, a fresh number from each, the method. */
export function transcript(input: { fingerprint: Uint8Array; phoneKey: Uint8Array; phoneId: string; computerId: string; phoneNonce: Uint8Array; computerNonce: Uint8Array; method: PairMethod }): Buffer {
  return H('atelier-link/1 pair', [input.fingerprint, input.phoneKey, utf8(input.phoneId), utf8(input.computerId), input.phoneNonce, input.computerNonce, utf8(input.method)])
}

/** Pairing with the QR code's secret: each side's proof that it holds it. */
export function secretProof(secret: Uint8Array, role: LinkRole, t: Uint8Array): Buffer {
  return M(secret, `atelier-link/1 pair-secret ${role}`, [t])
}

/** The six-digit code as 20 bits, most significant first; null for anything but six digits. */
export function codeBits(code: string): number[] | null {
  if (!/^\d{6}$/.test(code)) return null
  const n = Number(code)
  return Array.from({ length: LINK_LIMITS.codeRounds }, (_, i) => (n >> (LINK_LIMITS.codeRounds - 1 - i)) & 1)
}

/** One round's promise about one bit of the code: hidden until its number is shown, and fixed from then on. */
export function commitment(t: Uint8Array, role: LinkRole, round: number, bit: number, nonce: Uint8Array): Buffer {
  return H('atelier-link/1 pair-code', [t, utf8(role), Buffer.from([round]), Buffer.from([bit]), nonce])
}

/** What the phone signs to sign in. */
export function authMessage(fingerprint: Uint8Array, phoneId: string, computerId: string, nonce: Uint8Array): Buffer {
  return H('atelier-link/1 auth', [fingerprint, utf8(phoneId), utf8(computerId), nonce])
}

const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex')

/** Whether `signature` is the phone key's Ed25519 signature of `message`. */
export function verifyEd25519(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  if (publicKey.length !== 32 || signature.length !== 64) return false
  try {
    const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI, publicKey]), format: 'der', type: 'spki' })
    return verify(null, message, key, signature)
  } catch {
    return false
  }
}

/** The pairing QR code's text. */
export function pairingLink(input: { host: string; port: number; fingerprint: Uint8Array; secret: Uint8Array; computerId: string; name: string }): string {
  return `atelier-link://pair?v=${LINK_VERSION}&h=${input.host}&p=${input.port}&fp=${b64(input.fingerprint)}&s=${b64(input.secret)}&id=${input.computerId}&n=${encodeURIComponent(input.name)}`
}

// ---- envelopes ----

export interface Envelope {
  v: number
  t: string
  id?: string
  re?: string
  b?: Record<string, unknown>
}

export type Incoming = { kind: 'request'; t: string; id: string; b: Record<string, unknown> } | { kind: 'reply'; ok: boolean; re: string; b: Record<string, unknown> } | { kind: 'event'; t: string; re?: string; b: Record<string, unknown> }

/**
 * Reads one text frame. `{ close: 4000 }` for anything that breaks the format;
 * another version is answered (when it has an id) and then closed.
 */
export function decodeFrame(text: string): { message: Incoming } | { close: number; answer?: Envelope } {
  if (Buffer.byteLength(text, 'utf8') > LINK_LIMITS.frameBytes) return { close: CLOSE.badMessage }
  let m: unknown
  try {
    m = JSON.parse(text)
  } catch {
    return { close: CLOSE.badMessage }
  }
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { close: CLOSE.badMessage }
  const o = m as Record<string, unknown>
  const bodyOk = o.b == null || (typeof o.b === 'object' && !Array.isArray(o.b))
  if (typeof o.t !== 'string' || !TYPE.test(o.t) || (o.id != null && !isMessageId(o.id)) || (o.re != null && !isMessageId(o.re)) || !bodyOk) return { close: CLOSE.badMessage }
  if (o.v !== LINK_VERSION) {
    const answer = isMessageId(o.id) ? { v: LINK_VERSION, t: 'error', re: o.id, b: { code: 'unsupported_version', message: `This computer speaks version ${LINK_VERSION} of the link.` } } : undefined
    return answer ? { close: CLOSE.badMessage, answer } : { close: CLOSE.badMessage }
  }
  const b = (o.b ?? {}) as Record<string, unknown>
  if (o.t === 'ok' || o.t === 'error') {
    if (!isMessageId(o.re)) return { close: CLOSE.badMessage }
    return { message: { kind: 'reply', ok: o.t === 'ok', re: o.re, b } }
  }
  if (isMessageId(o.id)) return { message: { kind: 'request', t: o.t, id: o.id, b } }
  return { message: { kind: 'event', t: o.t, ...(isMessageId(o.re) ? { re: o.re } : {}), b } }
}

export function encode(envelope: Omit<Envelope, 'v'>): string {
  return JSON.stringify({ v: LINK_VERSION, ...envelope })
}

// ---- values in bodies ----

/** An http or https address, at most 4096 characters, or a bad_message. */
export function webAddress(text: unknown): string {
  let url: URL
  try {
    url = new URL(String(text))
  } catch {
    throw new LinkError('bad_message', 'That is not a web address.')
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.href.length > LINK_LIMITS.urlChars) throw new LinkError('bad_message', 'Only web pages can be opened.')
  return url.href
}

export function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

/** A token bucket: false once the burst is spent faster than the rate refills it. */
export class LinkBucket {
  #tokens: number
  #at: number
  readonly #now: () => number

  constructor(now: () => number = Date.now) {
    this.#now = now
    this.#tokens = LINK_LIMITS.burst
    this.#at = now()
  }

  take(): boolean {
    const at = this.#now()
    this.#tokens = Math.min(LINK_LIMITS.burst, this.#tokens + (Math.max(0, at - this.#at) / 1000) * LINK_LIMITS.perSecond)
    this.#at = at
    if (this.#tokens < 1) return false
    this.#tokens -= 1
    return true
  }
}
