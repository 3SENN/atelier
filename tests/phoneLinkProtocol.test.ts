/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createPrivateKey, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { CLOSE, LINK_LIMITS, LinkBucket, authMessage, b64, codeBits, commitment, decodeFrame, fingerprintOf, frame, pairingLink, secretProof, transcript, unb64, verifyEd25519, webAddress } from '../src/main/phoneLink/protocol'

// The phone link's maths and envelope (the link protocol document). The
// vectors were computed with the protocol's working example of the computer's
// side, from the fixed inputs below; the certificate is the phone's own test
// certificate, with the fingerprint the phone's tests expect.

const fill = (n: number, v: number): Buffer => Buffer.alloc(n, v)
const FINGERPRINT = fill(32, 0x11)
const SEED = fill(32, 0x42)
const PHONE_ID = '9f2c41d07ab3e655'
const COMPUTER_ID = '311246028ee39142'
const PHONE_KEY = 'IVL40Zt5HSRFMkLhXy6rbLfP-ntqXtMAl5YOBpiB2xI'
const privateKey = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), SEED]), format: 'der', type: 'pkcs8' })

const PHONE_TEST_CERT = Buffer.from(
  'MIIBYzCCAQigAwIBAgIUGCJ3I1uCePlP/XK+38G12aLii9UwCgYIKoZIzj0EAwIwFzEVMBMGA1UEAwwMQXRlbGllciBsaW5rMB4XDTI2MTEyNzE0MDkwM1oXDTI5MDMwMTE0MDkwM1owFzEVMBMGA1UEAwwMQXRlbGllciBsaW5rMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEurY1JiVa4VrBvRTm8IRdHejmjKoyq/kQx51bsK5mBP3kHf0Uol9U+67amCRsr7ic+dnra9Fqvv1drMVTZBvkiqMyMDAwHQYDVR0OBBYEFP7MhaYt2l6Bv5PtPXKS0HncrXlsMA8GA1UdEwEB/wQFMAMBAf8wCgYIKoZIzj0EAwIDSQAwRgIhALUtPgnGXmQLgnCIFOF39Wafcebp9+6lJzMMuObfTA+sAiEA+E/x+lok4d25rzVppJ85WqOfPy8hsBPj3pIE7goT4p8=',
  'base64',
)

function t(method: 'secret' | 'code'): Buffer {
  return transcript({ fingerprint: FINGERPRINT, phoneKey: unb64(PHONE_KEY) as Buffer, phoneId: PHONE_ID, computerId: COMPUTER_ID, phoneNonce: fill(16, 0x01), computerNonce: fill(16, 0x02), method })
}

describe('the phone link’s maths', () => {
  it('frames a label and length-prefixed parts', () => {
    expect(frame('x', [Buffer.from('ab'), Buffer.alloc(0)]).toString('hex')).toBe('780000000002616200000000')
  })

  it('makes the same transcripts as the protocol’s example computer', () => {
    expect(b64(t('secret'))).toBe('6R8KowOUtfbigwIf_URJQljDa4fvXdddcscqiUdeS4I')
    expect(b64(t('code'))).toBe('unmm9bcUqM4P2kBQedX57pu89q5dGw67MC718wLvhic')
  })

  it('proves the QR secret for each role', () => {
    const secret = fill(16, 0x33)
    expect(b64(secretProof(secret, 'phone', t('secret')))).toBe('8fxa802NvFHnbLmUmXOKePLMAy9QocHwCYioH1IfVaM')
    expect(b64(secretProof(secret, 'computer', t('secret')))).toBe('ToYFVUNybIPj7DNtZ7mKYEq2MqB39rf2yOrq4WxOvBU')
  })

  it('reads the six digits as twenty bits, most significant first', () => {
    expect(codeBits('042135')?.join('')).toBe('00001010010010010111')
    expect(codeBits('999999')?.join('')).toBe('11110100001000111111')
    expect(codeBits('000000')?.every((b) => b === 0)).toBe(true)
    expect(codeBits('12345')).toBeNull()
    expect(codeBits('12345a')).toBeNull()
  })

  it('makes the same promises for a bit', () => {
    const bits = codeBits('042135') as number[]
    expect(b64(commitment(t('code'), 'phone', 0, bits[0] as number, fill(16, 0x05)))).toBe('IQsa-E_wA_-eoihbh8l4LWFmbQiAIHAKpdybyPUcJMo')
    expect(b64(commitment(t('code'), 'computer', 19, bits[19] as number, fill(16, 0x06)))).toBe('CzT0gjD7faPoc0VKp_NEa61yMj-Y0uqmpxHEIIkFG8w')
  })

  it('checks the phone’s sign-in signature over a fresh nonce', () => {
    const message = authMessage(FINGERPRINT, PHONE_ID, COMPUTER_ID, fill(32, 0x07))
    expect(b64(message)).toBe('GPXgOlzFUaW29LqOrZvfqVBuCRWLLdB75vi_BBR6JAo')
    const sig = unb64('-fhnH1vg2Tvd-fzuhJRaBuVxO2nzZciBfDao1xJViTdkxSi0QvLd25aIty_7OtaNYs29GzTCXP4pYyXksQUMDg') as Buffer
    expect(b64(sign(null, message, privateKey))).toBe(b64(sig))
    expect(verifyEd25519(unb64(PHONE_KEY) as Buffer, message, sig)).toBe(true)
    // Another nonce, another phone id, another key: no.
    expect(verifyEd25519(unb64(PHONE_KEY) as Buffer, authMessage(FINGERPRINT, PHONE_ID, COMPUTER_ID, fill(32, 0x08)), sig)).toBe(false)
    expect(verifyEd25519(unb64(PHONE_KEY) as Buffer, authMessage(FINGERPRINT, 'aaaaaaaaaaaaaaaa', COMPUTER_ID, fill(32, 0x07)), sig)).toBe(false)
    expect(verifyEd25519(fill(32, 9), message, sig)).toBe(false)
    expect(verifyEd25519(unb64(PHONE_KEY) as Buffer, message, sig.subarray(1))).toBe(false)
  })

  it('takes the certificate’s fingerprint as the phone does', () => {
    expect(b64(fingerprintOf(PHONE_TEST_CERT))).toBe('suZjMb5Z09QG1FQZymmW3POHSJHyPaWJjp9TTjEqyNU')
  })

  it('reads base64url without padding only', () => {
    expect(unb64('AQID')?.toString('hex')).toBe('010203')
    expect(unb64('AQ')?.toString('hex')).toBe('01')
    expect(unb64('AQ==')).toBeNull()
    expect(unb64('a+b/')).toBeNull()
    expect(unb64('A')).toBeNull()
    expect(unb64(12)).toBeNull()
  })

  it('writes the pairing QR text the phone reads', () => {
    const link = pairingLink({ host: '192.168.1.20', port: 47800, fingerprint: FINGERPRINT, secret: fill(16, 0x33), computerId: COMPUTER_ID, name: 'Robin’s Mac' })
    const url = new URL(link)
    expect(url.protocol).toBe('atelier-link:')
    expect(url.host).toBe('pair')
    expect(Object.fromEntries(url.searchParams)).toEqual({ v: '1', h: '192.168.1.20', p: '47800', fp: b64(FINGERPRINT), s: b64(fill(16, 0x33)), id: COMPUTER_ID, n: 'Robin’s Mac' })
  })
})

describe('the phone link’s envelope', () => {
  const read = (value: unknown): ReturnType<typeof decodeFrame> => decodeFrame(typeof value === 'string' ? value : JSON.stringify(value))

  it('reads requests, replies and events', () => {
    expect(read({ v: 1, id: 'p12', t: 'tabs.open', b: { url: 'https://example.com/' } })).toEqual({ message: { kind: 'request', t: 'tabs.open', id: 'p12', b: { url: 'https://example.com/' } } })
    expect(read({ v: 1, t: 'ok', re: 'p12' })).toEqual({ message: { kind: 'reply', ok: true, re: 'p12', b: {} } })
    expect(read({ v: 1, t: 'error', re: 'p12', b: { code: 'denied', message: 'No.' } })).toEqual({ message: { kind: 'reply', ok: false, re: 'p12', b: { code: 'denied', message: 'No.' } } })
    expect(read({ v: 1, t: 'tasks.progress', b: { id: 'x', note: 'Step' } })).toEqual({ message: { kind: 'event', t: 'tasks.progress', b: { id: 'x', note: 'Step' } } })
    // Unknown fields are ignored.
    expect(read({ v: 1, id: 'p1', t: 'ping', extra: true })).toEqual({ message: { kind: 'request', t: 'ping', id: 'p1', b: {} } })
  })

  it('closes with 4000 on anything that breaks the format', () => {
    for (const bad of ['not json', '[1]', '"x"', { v: 1 }, { v: 1, t: 'Tabs.List' }, { v: 1, t: 'x'.repeat(65) }, { v: 1, t: 'ping', id: 'has space' }, { v: 1, t: 'ping', id: 'x'.repeat(41) }, { v: 1, t: 'ping', b: [] }, { v: 1, t: 'ok' }]) {
      expect(read(bad), JSON.stringify(bad)).toEqual({ close: CLOSE.badMessage })
    }
    expect(decodeFrame('x'.repeat(LINK_LIMITS.frameBytes + 1))).toEqual({ close: CLOSE.badMessage })
  })

  it('answers another version with unsupported_version, then closes', () => {
    expect(read({ v: 2, id: 'p1', t: 'hello' })).toEqual({ close: CLOSE.badMessage, answer: { v: 1, t: 'error', re: 'p1', b: { code: 'unsupported_version', message: expect.any(String) } } })
    expect(read({ v: 2, t: 'hello' })).toEqual({ close: CLOSE.badMessage })
  })

  it('takes only web addresses', () => {
    expect(webAddress('https://example.com')).toBe('https://example.com/')
    for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'atelier://settings', 'not a url', `https://example.com/${'a'.repeat(4100)}`]) expect(() => webAddress(bad)).toThrow()
  })

  it('keeps to 120 messages a second with a burst of 240', () => {
    let now = 0
    const bucket = new LinkBucket(() => now)
    let taken = 0
    while (bucket.take()) taken++
    expect(taken).toBe(240)
    now += 500
    let more = 0
    while (bucket.take()) more++
    expect(more).toBe(60)
  })
})
