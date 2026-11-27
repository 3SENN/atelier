/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The phone link's own certificate (the link protocol › The connection): made
// once per install and kept in userData/phone-link/, separate from the one
// apps' servers use. A paired phone accepts only this certificate's
// fingerprint, so it is never replaced on its own, not when the computer
// moves to another network and not near its end: a new one means pairing
// again. Phones don't check names or dates against it (they pin it), so it
// names no addresses. RSA 2048 with SHA-256, 825 days, the shape phones
// accept for a self-signed certificate.
import { X509Certificate, generateKeyPair } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import forge from 'node-forge'
import { BRAND_NAME } from '@shared/branding'
import { fingerprintOf } from './protocol'

export interface LinkCertificate {
  key: string
  cert: string
  /** SHA-256 of the certificate in DER form. */
  fingerprint: Buffer
}

const DAYS = 825

function rsaPair(): Promise<{ publicKey: string; privateKey: string }> {
  return new Promise((resolve, reject) => {
    generateKeyPair('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs1', format: 'pem' } }, (err, publicKey, privateKey) => (err ? reject(err) : resolve({ publicKey, privateKey })))
  })
}

export async function makeLinkCertificate(now = new Date()): Promise<{ key: string; cert: string }> {
  const pair = await rsaPair()
  const cert = forge.pki.createCertificate()
  cert.publicKey = forge.pki.publicKeyFromPem(pair.publicKey)
  cert.serialNumber = `01${forge.util.bytesToHex(forge.random.getBytesSync(15))}`
  cert.validity.notBefore = new Date(now.getTime() - 60_000)
  cert.validity.notAfter = new Date(now.getTime() + DAYS * 24 * 60 * 60_000)
  const attrs = [
    { name: 'commonName', value: `${BRAND_NAME} phone link` },
    { name: 'organizationName', value: BRAND_NAME },
  ]
  cert.setSubject(attrs)
  cert.setIssuer(attrs)
  cert.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
    { name: 'extKeyUsage', serverAuth: true },
    {
      name: 'subjectAltName',
      altNames: [
        { type: 2, value: 'localhost' },
        { type: 7, ip: '127.0.0.1' },
      ],
    },
  ])
  cert.sign(forge.pki.privateKeyFromPem(pair.privateKey), forge.md.sha256.create())
  return { key: pair.privateKey, cert: forge.pki.certificateToPem(cert) }
}

export function certificateFingerprint(pem: string): Buffer {
  return fingerprintOf(new X509Certificate(pem).raw)
}

let making: Promise<LinkCertificate> | null = null

/** The kept certificate in `dir`, or a new one that is then kept. */
export async function linkCertificate(dir: string): Promise<LinkCertificate> {
  const keyFile = join(dir, 'link-key.pem')
  const certFile = join(dir, 'link-cert.pem')
  if (existsSync(keyFile) && existsSync(certFile)) {
    try {
      const kept = { key: readFileSync(keyFile, 'utf8'), cert: readFileSync(certFile, 'utf8') }
      return { ...kept, fingerprint: certificateFingerprint(kept.cert) }
    } catch {
      // A damaged pair is made again (phones pair again).
    }
  }
  if (making) return making
  making = (async () => {
    const made = await makeLinkCertificate()
    mkdirSync(dir, { recursive: true })
    writeFileSync(keyFile, made.key, { mode: 0o600 })
    writeFileSync(certFile, made.cert)
    return { ...made, fingerprint: certificateFingerprint(made.cert) }
  })()
  try {
    return await making
  } finally {
    making = null
  }
}
