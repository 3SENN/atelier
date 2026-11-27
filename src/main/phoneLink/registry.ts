/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The phones this computer paired (the link protocol › What each side keeps):
// each one's id, name, public key and engines token, plus the person's
// switches for it and when it was last seen. Nothing else about the phone is
// kept. The file is encrypted with the system's secret store (safeStorage,
// like the API key and connector tokens) and written 0600; without a secret
// store nothing is kept on disk, and pairings last until Atelier quits.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DEFAULT_PHONE_SWITCHES, type PhoneSwitches } from '@shared/phoneLink'
import { isDeviceId } from './protocol'

export interface SecretBox {
  available(): boolean
  encrypt(text: string): Buffer
  decrypt(data: Buffer): string
}

export interface PairedPhone {
  id: string
  name: string
  /** The phone's Ed25519 public key, base64url. */
  key: string
  /** The bearer token for its borrowed engines. */
  token: string
  pairedAt: number
  lastSeen: number | null
  /** The address it last connected from. */
  address: string | null
  switches: PhoneSwitches
}

interface FileShape {
  version: 1
  phones: PairedPhone[]
}

function cleanSwitches(raw: unknown): PhoneSwitches {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const out = { ...DEFAULT_PHONE_SWITCHES }
  for (const key of Object.keys(out) as Array<keyof PhoneSwitches>) {
    if (key === 'details') {
      if (o.details === 'ask' || o.details === 'always' || o.details === 'never') out.details = o.details
    } else if (typeof o[key] === 'boolean') {
      out[key] = o[key]
    }
  }
  return out
}

/** A phone from the file, or null when something about it is off. */
function cleanPhone(raw: unknown): PairedPhone | null {
  if (!raw || typeof raw !== 'object') return null
  const p = raw as Record<string, unknown>
  if (!isDeviceId(p.id) || typeof p.key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(p.key) || typeof p.token !== 'string' || p.token.length < 16) return null
  return {
    id: p.id,
    name: typeof p.name === 'string' && p.name.trim() ? p.name.slice(0, 60) : 'iPhone',
    key: p.key,
    token: p.token,
    pairedAt: typeof p.pairedAt === 'number' ? p.pairedAt : Date.now(),
    lastSeen: typeof p.lastSeen === 'number' ? p.lastSeen : null,
    address: typeof p.address === 'string' ? p.address.slice(0, 64) : null,
    switches: cleanSwitches(p.switches),
  }
}

export function newEnginesToken(): string {
  return randomBytes(24).toString('base64url')
}

export class PhoneRegistry {
  readonly #file: string
  readonly #box: SecretBox
  #phones = new Map<string, PairedPhone>()
  /** Stored by a pairing but not signed in yet: kept in memory only, forgotten after 30 seconds. */
  readonly #pending = new Map<string, { phone: PairedPhone; timer: ReturnType<typeof setTimeout> }>()

  constructor(file: string, box: SecretBox) {
    this.#file = file
    this.#box = box
    this.#load()
  }

  /** Whether pairings outlive a restart (a secret store is there). */
  get persistent(): boolean {
    return this.#box.available()
  }

  list(): PairedPhone[] {
    return [...this.#phones.values()].sort((a, b) => a.pairedAt - b.pairedAt)
  }

  get(id: string): PairedPhone | undefined {
    return this.#phones.get(id)
  }

  /** The key a sign-in is checked against: one that just paired (and replaces an older pairing), else the kept one. */
  find(id: string): PairedPhone | undefined {
    return this.#pending.get(id)?.phone ?? this.#phones.get(id)
  }

  get size(): number {
    return this.#phones.size
  }

  /** Whether a pairing waits for its phone to sign in. */
  get holding(): boolean {
    return this.#pending.size > 0
  }

  /** A pairing succeeded: the key is held until the phone signs in, then kept. */
  hold(phone: Omit<PairedPhone, 'token' | 'pairedAt' | 'lastSeen' | 'address' | 'switches'>, ms: number, onForget: () => void): PairedPhone {
    this.#dropPending(phone.id)
    const earlier = this.#phones.get(phone.id)
    const held: PairedPhone = { ...phone, token: newEnginesToken(), pairedAt: Date.now(), lastSeen: null, address: null, switches: earlier?.switches ?? { ...DEFAULT_PHONE_SWITCHES } }
    const timer = setTimeout(() => {
      if (this.#pending.get(phone.id)?.phone === held) {
        this.#pending.delete(phone.id)
        onForget()
      }
    }, ms)
    timer.unref?.()
    this.#pending.set(phone.id, { phone: held, timer })
    return held
  }

  /** The phone signed in: a held key becomes its pairing (replacing an older one), and it was seen now. */
  signedIn(id: string, seen: { name: string; address: string | null; at: number }): PairedPhone | undefined {
    const pending = this.#pending.get(id)
    if (pending) {
      clearTimeout(pending.timer)
      this.#pending.delete(id)
      this.#phones.set(id, pending.phone)
    }
    const phone = this.#phones.get(id)
    if (!phone) return undefined
    phone.name = seen.name.slice(0, 60) || phone.name
    phone.lastSeen = seen.at
    phone.address = seen.address
    this.#save()
    return phone
  }

  update(id: string, patch: Partial<Pick<PairedPhone, 'name' | 'lastSeen' | 'switches'>>): PairedPhone | undefined {
    const phone = this.#phones.get(id)
    if (!phone) return undefined
    Object.assign(phone, patch)
    this.#save()
    return phone
  }

  remove(id: string): boolean {
    this.#dropPending(id)
    const had = this.#phones.delete(id)
    if (had) this.#save()
    return had
  }

  /** The phone whose engines token this is, if it is paired and signed in at least once. */
  byToken(token: string): PairedPhone | undefined {
    const given = Buffer.from(token)
    for (const phone of this.#phones.values()) {
      const mine = Buffer.from(phone.token)
      if (mine.length === given.length && mine.equals(given)) return phone
    }
    return undefined
  }

  #dropPending(id: string): void {
    const pending = this.#pending.get(id)
    if (!pending) return
    clearTimeout(pending.timer)
    this.#pending.delete(id)
  }

  #load(): void {
    if (!this.#box.available() || !existsSync(this.#file)) return
    try {
      const parsed = JSON.parse(this.#box.decrypt(readFileSync(this.#file))) as Partial<FileShape>
      for (const raw of Array.isArray(parsed.phones) ? parsed.phones : []) {
        const phone = cleanPhone(raw)
        if (phone) this.#phones.set(phone.id, phone)
      }
    } catch {
      // A file that can't be read (another computer's keychain, damage) pairs again from scratch.
    }
  }

  #save(): void {
    if (!this.#box.available()) return
    const data: FileShape = { version: 1, phones: this.list() }
    mkdirSync(dirname(this.#file), { recursive: true })
    const temp = `${this.#file}.tmp`
    writeFileSync(temp, this.#box.encrypt(JSON.stringify(data)), { mode: 0o600 })
    renameSync(temp, this.#file)
  }
}
