#!/usr/bin/env node
/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */
// Signs a release's Windows update feeds (UP-01).
//
//   node scripts/release/updateSignature.mjs [dir]   default dist/; signs every Windows feed
//                                                    in dir (latest.yml, beta.yml) with the
//                                                    key at ATELIER_UPDATE_SIGNING_KEY
//
// electron-updater checks a Windows download only against latest.yml's
// SHA-512, which anyone who can change the release can change too. So each
// installer the feed names is signed with Atelier's Ed25519 update key, over
// the update's version and the installer's SHA-512, and the base64 signature
// goes into the feed as `atelierSignature` beside the file's sha512. The app
// checks it with the public key it carries (src/main/updates/signature.ts) and
// refuses an update without a good one. The private key is a PEM file outside
// the repo; this refuses a key that isn't the one the app checks with.
// release.mjs runs it for a Windows build; a Windows build made by hand runs
// it before checksums.mjs, which refuses a Windows feed without signatures.

import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { createReadStream, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { DIST, REPO } from './paths.mjs'

const require = createRequire(import.meta.url)

/** The field the signature goes into, per file (src/main/updates/signature.ts SIGNATURE_FIELD). */
export const SIGNATURE_FIELD = 'atelierSignature'

/** Windows' update feeds: latest.yml and the channel feeds beside it (macOS and Linux have their own suffixes). */
export const WINDOWS_FEED = /^(latest|beta|alpha)\.yml$/

/** Where the app's public update key lives. */
export const APP_KEY_SOURCE = join(REPO, 'src', 'main', 'updates', 'signature.ts')

/** What is signed (src/main/updates/signature.ts updateMessage): the context, the version and the installer's SHA-512. */
export function updateMessage(version, sha512) {
  return Buffer.from(`atelier-windows-update-v1\n${version}\n${sha512}`, 'utf8')
}

/** The public key PEM in signature.ts's source. */
export function appPublicKey(source = readFileSync(APP_KEY_SOURCE, 'utf8')) {
  const m = /-----BEGIN PUBLIC KEY-----[\s\S]+?-----END PUBLIC KEY-----/.exec(source)
  if (!m) throw new Error('src/main/updates/signature.ts has no public update key')
  return m[0]
}

/** A file's SHA-512 in base64, as electron-builder writes it into the feeds. */
export function fileSha512(file) {
  return new Promise((resolvePromise, reject) => {
    const hash = createHash('sha512')
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolvePromise(hash.digest('base64')))
  })
}

const spki = (key) => createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64')

/**
 * The signing key from `path` (ATELIER_UPDATE_SIGNING_KEY): an Ed25519 private
 * key whose public half is `publicKeyPem`. Anything else is an error naming
 * what is wrong, never the key.
 */
export function readSigningKey(path, publicKeyPem = appPublicKey(), { read = readFileSync } = {}) {
  if (typeof path !== 'string' || path.trim() === '') throw new Error('signing a Windows update feed needs ATELIER_UPDATE_SIGNING_KEY: the path of the Ed25519 private key (docs/release.md, Windows updates)')
  let key
  try {
    key = createPrivateKey(read(path.trim(), 'utf8'))
  } catch (err) {
    throw new Error(`ATELIER_UPDATE_SIGNING_KEY doesn't point at a readable private key (${err instanceof Error ? err.code ?? 'unreadable' : 'unreadable'})`)
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new Error(`ATELIER_UPDATE_SIGNING_KEY is a ${key.asymmetricKeyType} key; Windows updates are signed with Ed25519`)
  if (spki(key) !== spki(publicKeyPem)) throw new Error("ATELIER_UPDATE_SIGNING_KEY isn't the key Atelier checks updates with (src/main/updates/signature.ts): every Windows copy would refuse the update")
  return key
}

/** The version and file entries of an update feed. */
export function feedEntries(yml) {
  const doc = require('js-yaml').load(yml)
  const version = typeof doc?.version === 'string' ? doc.version : String(doc?.version ?? '')
  const files = Array.isArray(doc?.files) ? doc.files.filter((f) => f && typeof f.url === 'string').map((f) => ({ url: f.url, sha512: f.sha512, signature: typeof f[SIGNATURE_FIELD] === 'string' ? f[SIGNATURE_FIELD] : null })) : []
  return { version, files }
}

/**
 * The feed with `signatures` (url → base64) written into its file entries,
 * as `atelierSignature` right after each file's sha512. A signature already
 * there is replaced; every other line stays exactly as it was.
 */
export function signedFeed(yml, signatures) {
  const unquote = (v) => v.trim().replace(/^(['"])(.*)\1$/, '$2')
  const out = []
  let current = null
  for (const line of yml.split('\n')) {
    const item = /^\s*- url: (.+)$/.exec(line)
    if (item) {
      current = signatures.get(unquote(item[1])) ?? null
      out.push(line)
      continue
    }
    if (/^\S/.test(line)) current = null
    if (current && new RegExp(`^\\s*${SIGNATURE_FIELD}: `).test(line)) continue
    out.push(line)
    const sha = /^(\s*)sha512: /.exec(line)
    if (current && sha) out.push(`${sha[1]}${SIGNATURE_FIELD}: '${current}'`)
  }
  return out.join('\n')
}

/** Signs `version`'s installer whose SHA-512 is `sha512`. */
export function signUpdate(key, version, sha512) {
  return sign(null, updateMessage(version, sha512), key).toString('base64')
}

/** Whether `signature` is the update key's signature for this version and SHA-512. */
export function signatureHolds(publicKeyPem, version, sha512, signature) {
  try {
    return verify(null, updateMessage(version, sha512), createPublicKey(publicKeyPem), Buffer.from(signature, 'base64'))
  } catch {
    return false
  }
}

/** The Windows feeds in `dir`. */
export function windowsFeeds(dir) {
  return existsSync(dir) ? readdirSync(dir).filter((n) => WINDOWS_FEED.test(n)).sort() : []
}

/** Each installer a feed names, checked against the file in `dir`: its SHA-512 must be the feed's. */
async function hashedEntries(dir, feed) {
  const { version, files } = feedEntries(readFileSync(join(dir, feed), 'utf8'))
  if (!version) throw new Error(`${feed} names no version`)
  const exes = files.filter((f) => /\.exe$/i.test(f.url))
  if (!exes.length) throw new Error(`${feed} names no Windows installer`)
  const out = []
  for (const f of exes) {
    const path = join(dir, f.url)
    if (!existsSync(path)) throw new Error(`${feed} names ${f.url}, which isn't in ${dir}`)
    const sha512 = await fileSha512(path)
    if (sha512 !== f.sha512) throw new Error(`${f.url} isn't the file ${feed} describes (its SHA-512 differs)`)
    out.push({ ...f, sha512 })
  }
  return { version, files: out }
}

/**
 * Signs every Windows feed in `dir` with the key at `keyPath`; returns what it
 * signed. Throws, changing nothing, when the key is missing or wrong or a feed
 * doesn't match its installer.
 */
export async function signWindowsFeeds(dir = DIST, { keyPath = process.env.ATELIER_UPDATE_SIGNING_KEY, publicKeyPem = appPublicKey(), read } = {}) {
  const feeds = windowsFeeds(dir)
  if (!feeds.length) return []
  const key = readSigningKey(keyPath, publicKeyPem, read ? { read } : {})
  const planned = []
  for (const feed of feeds) {
    const { version, files } = await hashedEntries(dir, feed)
    const signatures = new Map(files.map((f) => [f.url, signUpdate(key, version, f.sha512)]))
    planned.push({ feed, version, signatures })
  }
  for (const { feed, signatures } of planned) {
    const path = join(dir, feed)
    writeFileSync(path, signedFeed(readFileSync(path, 'utf8'), signatures))
  }
  return planned.map(({ feed, version, signatures }) => ({ feed, version, files: [...signatures.keys()] }))
}

/**
 * What is wrong with the Windows feeds in `dir`, for the checks before an
 * upload: an installer without a signature, or one the app's key doesn't
 * accept for that file and version. Empty when there are no Windows feeds.
 */
export async function feedSignatureProblems(dir = DIST, publicKeyPem = appPublicKey()) {
  const problems = []
  for (const feed of windowsFeeds(dir)) {
    let entries
    try {
      entries = await hashedEntries(dir, feed)
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err))
      continue
    }
    for (const f of entries.files) {
      if (!f.signature) problems.push(`${feed}: ${f.url} has no ${SIGNATURE_FIELD}; sign it with node scripts/release/updateSignature.mjs (docs/release.md, Windows updates)`)
      else if (!signatureHolds(publicKeyPem, entries.version, f.sha512, f.signature)) problems.push(`${feed}: ${f.url}'s ${SIGNATURE_FIELD} doesn't hold for ${entries.version} with Atelier's update key`)
    }
  }
  return problems
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const dir = resolve(process.argv[2] ?? DIST)
    const signed = await signWindowsFeeds(dir)
    if (!signed.length) throw new Error(`no Windows update feed (latest.yml) in ${dir}`)
    for (const s of signed) console.log(`update signature: ${s.feed} ${s.version}, ${s.files.join(', ')}`)
  } catch (err) {
    console.error(`update signature: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
