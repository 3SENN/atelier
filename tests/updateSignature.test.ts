/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createHash, generateKeyPairSync } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { UpdateInfo } from 'electron-updater'
import { describe, expect, it } from 'vitest'
import { ElectronUpdaterBackend } from '../src/main/updates/backend'
import { classifyError } from '../src/main/updates/machine'
import { SIGNATURE_FIELD, UPDATE_PUBLIC_KEY, guardWindowsUpdates, updateConfigProblem, updateMessage, updateSignatureProblem, type SignatureCheckedUpdater } from '../src/main/updates/signature'
import {
  appPublicKey,
  feedEntries,
  feedSignatureProblems,
  readSigningKey,
  SIGNATURE_FIELD as RELEASE_FIELD,
  signedFeed,
  signUpdate,
  signWindowsFeeds,
  updateMessage as releaseMessage,
} from '../scripts/release/updateSignature.mjs'
import { windowsUpdateCheckProblem } from '../scripts/release/afterPack.mjs'

// Windows update signatures (UP-01): the release signs each installer in latest.yml with the
// Ed25519 update key, and the app refuses a download whose signature is missing or wrong. A
// throwaway key pair stands in for Atelier's; nothing here touches the real key.

const pair = (): { publicPem: string; privatePem: string } => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return { publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(), privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() }
}
const KEYS = pair()
const OTHER = pair()

const sha512 = (data: Buffer | string): string => createHash('sha512').update(data).digest('base64')

/** A release folder: an "installer", latest.yml and beta.yml as electron-builder writes them, and the key outside it. */
function release(version = '1.10.0', bytes = 'installer bytes'): { dir: string; exe: string; keyPath: string; otherKeyPath: string } {
  const dir = mkdtempSync(join(tmpdir(), 'atelier-feed-'))
  const exe = `Atelier-Setup-${version}.exe`
  writeFileSync(join(dir, exe), bytes)
  const hash = sha512(bytes)
  const yml = `version: ${version}\nfiles:\n  - url: ${exe}\n    sha512: ${hash}\n    size: ${bytes.length}\npath: ${exe}\nsha512: ${hash}\nreleaseDate: '2026-12-09T10:00:00.000Z'\n`
  writeFileSync(join(dir, 'latest.yml'), yml)
  writeFileSync(join(dir, 'beta.yml'), yml)
  const keys = mkdtempSync(join(tmpdir(), 'atelier-key-'))
  writeFileSync(join(keys, 'update.pem'), KEYS.privatePem)
  writeFileSync(join(keys, 'other.pem'), OTHER.privatePem)
  return { dir, exe, keyPath: join(keys, 'update.pem'), otherKeyPath: join(keys, 'other.pem') }
}

/** The update info electron-updater hands the app, read from a feed. */
function infoOf(yml: string): UpdateInfo {
  const { version, files } = feedEntries(yml)
  return { version, files: files.map((f) => ({ url: f.url, sha512: f.sha512 as string, ...(f.signature ? { [SIGNATURE_FIELD]: f.signature } : {}) })), path: '', sha512: '', releaseDate: '' } as unknown as UpdateInfo
}

describe('the update key', () => {
  it('is the one Atelier was given, and the release reads the same one', () => {
    expect(UPDATE_PUBLIC_KEY).toContain('MCowBQYDK2VwAyEAzvhA829D2vSz7WfUZyFjhPxx2Hh4IlAVTnG9mxYJ9SM=')
    expect(appPublicKey()).toBe(UPDATE_PUBLIC_KEY)
  })

  it('signs the same message on both sides, in the same field', () => {
    expect(RELEASE_FIELD).toBe(SIGNATURE_FIELD)
    expect(releaseMessage('1.10.0', 'abc').equals(updateMessage('1.10.0', 'abc'))).toBe(true)
  })
})

describe('signing a release (updateSignature.mjs)', () => {
  it('signs every installer in latest.yml and beta.yml, leaving every other line as it was', async () => {
    const r = release()
    const before = readFileSync(join(r.dir, 'latest.yml'), 'utf8')
    const signed = await signWindowsFeeds(r.dir, { keyPath: r.keyPath, publicKeyPem: KEYS.publicPem })
    expect(signed.map((s) => s.feed)).toEqual(['beta.yml', 'latest.yml'])
    const after = readFileSync(join(r.dir, 'latest.yml'), 'utf8')
    expect(after.split('\n').filter((l) => !l.includes(SIGNATURE_FIELD))).toEqual(before.split('\n'))
    expect(feedEntries(after).files[0]?.signature).toMatch(/^[A-Za-z0-9+/]{86}==$/)
    expect(await feedSignatureProblems(r.dir, KEYS.publicPem)).toEqual([])
    // Signing again replaces the signature rather than adding a second one.
    await signWindowsFeeds(r.dir, { keyPath: r.keyPath, publicKeyPem: KEYS.publicPem })
    expect(readFileSync(join(r.dir, 'latest.yml'), 'utf8').split(SIGNATURE_FIELD).length).toBe(2)
  })

  it('refuses without the key, with a key that is not the app’s, and with a non-Ed25519 key', async () => {
    const r = release()
    await expect(signWindowsFeeds(r.dir, { keyPath: undefined, publicKeyPem: KEYS.publicPem })).rejects.toThrow(/ATELIER_UPDATE_SIGNING_KEY/)
    await expect(signWindowsFeeds(r.dir, { keyPath: r.otherKeyPath, publicKeyPem: KEYS.publicPem })).rejects.toThrow(/isn't the key Atelier checks updates with/)
    const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    expect(() => readSigningKey('rsa.pem', KEYS.publicPem, { read: () => rsa })).toThrow(/rsa key/)
    expect(() => readSigningKey('missing.pem', KEYS.publicPem)).toThrow(/doesn't point at a readable private key/)
    // Nothing was written.
    expect(readFileSync(join(r.dir, 'latest.yml'), 'utf8')).not.toContain(SIGNATURE_FIELD)
  })

  it('refuses a feed whose installer is not the file it describes', async () => {
    const r = release()
    writeFileSync(join(r.dir, r.exe), 'something else')
    await expect(signWindowsFeeds(r.dir, { keyPath: r.keyPath, publicKeyPem: KEYS.publicPem })).rejects.toThrow(/SHA-512 differs/)
  })

  it('has checksums refuse a Windows feed without good signatures', async () => {
    const r = release()
    expect((await feedSignatureProblems(r.dir, KEYS.publicPem)).join('\n')).toMatch(/has no atelierSignature/)
    const yml = readFileSync(join(r.dir, 'latest.yml'), 'utf8')
    const forged = signUpdate(readSigningKey(r.otherKeyPath, OTHER.publicPem), '1.10.0', sha512('installer bytes'))
    writeFileSync(join(r.dir, 'latest.yml'), signedFeed(yml, new Map([[r.exe, forged]])))
    writeFileSync(join(r.dir, 'beta.yml'), signedFeed(yml, new Map([[r.exe, forged]])))
    expect((await feedSignatureProblems(r.dir, KEYS.publicPem)).join('\n')).toMatch(/doesn't hold for 1\.10\.0/)
  })
})

describe('checking a download (signature.ts)', () => {
  it('lets a correctly signed installer through', async () => {
    const r = release()
    await signWindowsFeeds(r.dir, { keyPath: r.keyPath, publicKeyPem: KEYS.publicPem })
    const info = infoOf(readFileSync(join(r.dir, 'latest.yml'), 'utf8'))
    expect(await updateSignatureProblem(join(r.dir, r.exe), info, KEYS.publicPem)).toBeNull()
  })

  it('refuses a missing signature, a wrong key, a changed file and an old installer passed off as new', async () => {
    const r = release()
    const unsigned = infoOf(readFileSync(join(r.dir, 'latest.yml'), 'utf8'))
    expect(await updateSignatureProblem(join(r.dir, r.exe), unsigned, KEYS.publicPem)).toMatch(/no update signature/)
    expect(await updateSignatureProblem(join(r.dir, r.exe), null, KEYS.publicPem)).toMatch(/no update information/)

    await signWindowsFeeds(r.dir, { keyPath: r.keyPath, publicKeyPem: KEYS.publicPem })
    const info = infoOf(readFileSync(join(r.dir, 'latest.yml'), 'utf8'))
    // Atelier's real key never signed this throwaway release.
    expect(await updateSignatureProblem(join(r.dir, r.exe), info)).toMatch(/signature is wrong/)
    // The same signature under a newer version number: a downgrade dressed up as an update.
    expect(await updateSignatureProblem(join(r.dir, r.exe), { ...info, version: '1.11.0' }, KEYS.publicPem)).toMatch(/signature is wrong/)
    // A file that isn't the one the feed names.
    writeFileSync(join(r.dir, 'tampered.exe'), 'tampered bytes')
    expect(await updateSignatureProblem(join(r.dir, 'tampered.exe'), info, KEYS.publicPem)).toMatch(/matches none/)
    // A signature that isn't base64 of anything sensible.
    const garbled = { ...info, files: info.files.map((f) => ({ ...f, [SIGNATURE_FIELD]: 'not a signature' })) } as unknown as UpdateInfo
    expect(await updateSignatureProblem(join(r.dir, r.exe), garbled, KEYS.publicPem)).toMatch(/signature is wrong/)
  })

  it('sets electron-updater’s check, which uses the update being downloaded', async () => {
    const r = release()
    await signWindowsFeeds(r.dir, { keyPath: r.keyPath, publicKeyPem: KEYS.publicPem })
    const updater = Object.assign(new EventEmitter(), { verifyUpdateCodeSignature: async () => 'untouched' as string | null }) as unknown as SignatureCheckedUpdater & EventEmitter
    expect(guardWindowsUpdates(updater, 'provider: github\npublisherName:\n  - Atelier update key (Ed25519)\n', KEYS.publicPem)).toBeNull()
    // Before any update was found there is nothing to check against: refused.
    expect(await updater.verifyUpdateCodeSignature(['x'], join(r.dir, r.exe))).toMatch(/no update information/)
    updater.emit('update-available', infoOf(readFileSync(join(r.dir, 'latest.yml'), 'utf8')))
    expect(await updater.verifyUpdateCodeSignature(['x'], join(r.dir, r.exe))).toBeNull()
    writeFileSync(join(r.dir, r.exe), 'swapped after the feed was signed')
    expect(await updater.verifyUpdateCodeSignature(['x'], join(r.dir, r.exe))).toMatch(/matches none/)
  })

  it('keeps Windows downloads off when electron-updater would skip the check, as a signature error', async () => {
    expect(updateConfigProblem(null)).toMatch(/no app-update.yml/)
    expect(updateConfigProblem('provider: github\nowner: someone\n')).toMatch(/publisherName/)
    expect(updateConfigProblem('provider: github\npublisherName:\n  - x\n')).toBeNull()
    const updater = Object.assign(new EventEmitter(), { verifyUpdateCodeSignature: async () => null as string | null, downloadUpdate: async () => [] })
    const blocked = guardWindowsUpdates(updater as unknown as SignatureCheckedUpdater, 'provider: github\n', KEYS.publicPem)
    expect(blocked).toMatch(/publisherName/)
    const backend = new ElectronUpdaterBackend(updater as never, blocked)
    const errors: Error[] = []
    backend.on('error', (e) => errors.push(e))
    await backend.download()
    expect(errors).toHaveLength(1)
    expect(classifyError(errors[0])).toBe('signature')
    // electron-updater's own refusal reads as a signature error too.
    expect(classifyError(new Error('New version 1.10.0 is not signed by the application owner: its update signature is wrong'))).toBe('signature')
  })

  it('has packaging stop when app-update.yml would skip the check', () => {
    expect(windowsUpdateCheckProblem(null)).toBeNull()
    expect(windowsUpdateCheckProblem('provider: github\npublisherName:\n  - x\n')).toBeNull()
    expect(windowsUpdateCheckProblem('provider: github\n')).toMatch(/publisherName/)
  })
})
