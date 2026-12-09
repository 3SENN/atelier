/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createHash, createPublicKey, verify } from 'node:crypto'
import { createReadStream } from 'node:fs'
import type { UpdateInfo } from 'electron-updater'
import { log } from '../log'

// Windows update signatures (UP-01). electron-updater checks a Windows
// download against latest.yml's SHA-512, which only says the file arrived
// whole: anyone who can change the release can change both. So every release
// signs each Windows installer with Atelier's Ed25519 update key
// (scripts/release/updateSignature.mjs), and latest.yml carries the signature
// as `atelierSignature` beside the file's sha512. Before an update installs,
// the app hashes the downloaded file itself and checks that signature with
// the public key below; a missing or wrong one refuses the update, which
// shows as "couldn't be verified" (the update machine's signature error).
//
// The signature covers the update's version and the installer's SHA-512, so
// an older genuine installer can't be passed off as a newer version either.
// A fork that publishes its own Windows updates replaces this key with its own.

/** Atelier's update key; the release refuses a signing key that doesn't match it (updateSignature.mjs reads it from here). */
export const UPDATE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAzvhA829D2vSz7WfUZyFjhPxx2Hh4IlAVTnG9mxYJ9SM=
-----END PUBLIC KEY-----`

/** The field in latest.yml's file entries that holds the base64 Ed25519 signature. */
export const SIGNATURE_FIELD = 'atelierSignature'

/** What is signed: the context, the version and the installer's SHA-512 (base64, as latest.yml writes it). Same as updateSignature.mjs. */
export function updateMessage(version: string, sha512: string): Buffer {
  return Buffer.from(`atelier-windows-update-v1\n${version}\n${sha512}`, 'utf8')
}

/** A file's SHA-512 in base64, read in chunks (installers are hundreds of MB). */
export function fileSha512(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha512')
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('base64')))
  })
}

/** The update as electron-updater read latest.yml; each file entry may carry SIGNATURE_FIELD. */
type SignedInfo = Pick<UpdateInfo, 'version'> & { files: ReadonlyArray<{ sha512?: string }> }

/**
 * Why the downloaded installer at `file` must not install, or null when the
 * release's signature for it checks out with `publicKey`. `info` is the update
 * being downloaded (latest.yml as electron-updater read it).
 */
export async function updateSignatureProblem(file: string, info: SignedInfo | null, publicKey: string = UPDATE_PUBLIC_KEY): Promise<string | null> {
  if (!info) return 'there is no update information to check the download against'
  let sha512: string
  try {
    sha512 = await fileSha512(file)
  } catch (err) {
    return `the download couldn't be read (${err instanceof Error ? err.message : String(err)})`
  }
  const entry = info.files.find((f) => f.sha512 === sha512)
  if (!entry) return 'the download matches none of the release’s files'
  const signature = (entry as Record<string, unknown>)[SIGNATURE_FIELD]
  if (typeof signature !== 'string' || signature.trim() === '') return 'the release has no update signature for it'
  let ok = false
  try {
    ok = verify(null, updateMessage(info.version, sha512), createPublicKey(publicKey), Buffer.from(signature, 'base64'))
  } catch {
    ok = false
  }
  return ok ? null : 'its update signature is wrong'
}

/** electron-updater's NsisUpdater, as far as the check needs it. */
export interface SignatureCheckedUpdater {
  on(event: 'update-available', listener: (info: UpdateInfo) => void): unknown
  verifyUpdateCodeSignature: (publisherNames: string[], path: string) => Promise<string | null>
}

/**
 * Why electron-updater would skip the signature check, from the packaged
 * app-update.yml (null when it runs). It calls verifyUpdateCodeSignature only
 * when the file names a publisherName, which the release config writes for
 * every Windows build with an update feed (config.mjs builderOverrides).
 */
export function updateConfigProblem(appUpdateYml: string | null): string | null {
  if (appUpdateYml === null) return 'the app has no app-update.yml'
  if (!/^publisherName:/m.test(appUpdateYml)) return 'app-update.yml names no publisherName, so electron-updater would skip the signature check'
  return null
}

/**
 * Windows: every download is checked against the release's update signature
 * before it can install. Returns why updates must stay off instead (the
 * check couldn't run), or null.
 */
export function guardWindowsUpdates(updater: SignatureCheckedUpdater, appUpdateYml: string | null, publicKey: string = UPDATE_PUBLIC_KEY): string | null {
  let info: UpdateInfo | null = null
  updater.on('update-available', (next) => {
    info = next
  })
  updater.verifyUpdateCodeSignature = async (_publisherNames, path) => {
    const problem = await updateSignatureProblem(path, info, publicKey)
    if (problem) log.error('updater', 'Refused an update whose signature did not check out', { version: info?.version ?? null, problem })
    return problem
  }
  const blocked = updateConfigProblem(appUpdateYml)
  if (blocked) log.error('updater', 'Windows updates stay off: the signature check could not run', { problem: blocked })
  return blocked
}
