/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PHONE_SWITCHES } from '@shared/phoneLink'
import { PhoneRegistry, type SecretBox } from '../src/main/phoneLink/registry'

// The paired phones: kept encrypted (as safeStorage would), 0600, read back
// after a restart; a key from a pairing is only kept once the phone signs in.

/** A stand-in for safeStorage: AES-256-GCM under a key of its own. */
function box(key = randomBytes(32), available = true): SecretBox {
  return {
    available: () => available,
    encrypt: (text) => {
      const iv = randomBytes(12)
      const c = createCipheriv('aes-256-gcm', key, iv)
      const data = Buffer.concat([c.update(text, 'utf8'), c.final()])
      return Buffer.concat([iv, c.getAuthTag(), data])
    },
    decrypt: (data) => {
      const d = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
      d.setAuthTag(data.subarray(12, 28))
      return Buffer.concat([d.update(data.subarray(28)), d.final()]).toString('utf8')
    },
  }
}

const dirs: string[] = []
function file(): string {
  const dir = mkdtempSync(join(tmpdir(), 'phone-registry-'))
  dirs.push(dir)
  return join(dir, 'phones.bin')
}

afterEach(() => {
  vi.useRealTimers()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const KEY = 'IVL40Zt5HSRFMkLhXy6rbLfP-ntqXtMAl5YOBpiB2xI'

describe('the paired phones', () => {
  it('keeps a phone once it signs in, encrypted, and reads it back after a restart', () => {
    const path = file()
    const secret = randomBytes(32)
    const one = new PhoneRegistry(path, box(secret))
    const held = one.hold({ id: 'phone1234abcd', name: 'Robin’s iPhone', key: KEY }, 30_000, () => undefined)
    expect(one.find('phone1234abcd')?.key).toBe(KEY)
    expect(one.get('phone1234abcd')).toBeUndefined()
    one.signedIn('phone1234abcd', { name: 'Robin’s iPhone', address: '192.168.1.5', at: 5 })
    expect(one.get('phone1234abcd')).toMatchObject({ name: 'Robin’s iPhone', key: KEY, token: held.token, lastSeen: 5, address: '192.168.1.5' })

    const raw = readFileSync(path)
    expect(raw.toString('utf8')).not.toContain(KEY)
    expect(raw.toString('utf8')).not.toContain(held.token)
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600)

    const two = new PhoneRegistry(path, box(secret))
    expect(two.list()).toHaveLength(1)
    expect(two.get('phone1234abcd')).toMatchObject({ key: KEY, token: held.token, switches: { tabs: true, details: 'ask' } })
    expect(two.byToken(held.token)?.id).toBe('phone1234abcd')
    expect(two.byToken(`${held.token}x`)).toBeUndefined()
  })

  it('forgets a key whose phone didn’t sign in within the time', () => {
    vi.useFakeTimers()
    const registry = new PhoneRegistry(file(), box())
    const forgot = vi.fn()
    registry.hold({ id: 'phone1234abcd', name: 'iPhone', key: KEY }, 30_000, forgot)
    vi.advanceTimersByTime(30_001)
    expect(forgot).toHaveBeenCalledOnce()
    expect(registry.find('phone1234abcd')).toBeUndefined()
    expect(registry.signedIn('phone1234abcd', { name: 'iPhone', address: null, at: 1 })).toBeUndefined()
  })

  it('a new pairing replaces the old key, keeping the switches', () => {
    const registry = new PhoneRegistry(file(), box())
    registry.hold({ id: 'phone1234abcd', name: 'iPhone', key: KEY }, 30_000, () => undefined)
    registry.signedIn('phone1234abcd', { name: 'iPhone', address: null, at: 1 })
    registry.update('phone1234abcd', { switches: { ...DEFAULT_PHONE_SWITCHES, engines: false } })
    const other = 'A'.repeat(43)
    registry.hold({ id: 'phone1234abcd', name: 'iPhone', key: other }, 30_000, () => undefined)
    // Sign-in is checked against the new key, the old one still stands until then.
    expect(registry.find('phone1234abcd')?.key).toBe(other)
    expect(registry.get('phone1234abcd')?.key).toBe(KEY)
    registry.signedIn('phone1234abcd', { name: 'iPhone', address: null, at: 2 })
    expect(registry.get('phone1234abcd')).toMatchObject({ key: other, switches: { engines: false } })
  })

  it('unpairing forgets the key and the token', () => {
    const path = file()
    const secret = randomBytes(32)
    const registry = new PhoneRegistry(path, box(secret))
    const held = registry.hold({ id: 'phone1234abcd', name: 'iPhone', key: KEY }, 30_000, () => undefined)
    registry.signedIn('phone1234abcd', { name: 'iPhone', address: null, at: 1 })
    expect(registry.remove('phone1234abcd')).toBe(true)
    expect(registry.byToken(held.token)).toBeUndefined()
    expect(new PhoneRegistry(path, box(secret)).list()).toEqual([])
  })

  it('without a secret store, keeps pairings in memory only', () => {
    const path = file()
    const registry = new PhoneRegistry(path, box(randomBytes(32), false))
    expect(registry.persistent).toBe(false)
    registry.hold({ id: 'phone1234abcd', name: 'iPhone', key: KEY }, 30_000, () => undefined)
    registry.signedIn('phone1234abcd', { name: 'iPhone', address: null, at: 1 })
    expect(registry.list()).toHaveLength(1)
    expect(() => statSync(path)).toThrow()
  })

  it('a file from another key (another computer) starts empty', () => {
    const path = file()
    const registry = new PhoneRegistry(path, box())
    registry.hold({ id: 'phone1234abcd', name: 'iPhone', key: KEY }, 30_000, () => undefined)
    registry.signedIn('phone1234abcd', { name: 'iPhone', address: null, at: 1 })
    expect(new PhoneRegistry(path, box()).list()).toEqual([])
  })
})
