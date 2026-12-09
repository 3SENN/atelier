/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Types for updateSignature.mjs, for the tests and release.mjs's readers.

import type { KeyObject } from 'node:crypto'

export const SIGNATURE_FIELD: string
export const WINDOWS_FEED: RegExp
export const APP_KEY_SOURCE: string
export function updateMessage(version: string, sha512: string): Buffer
export function appPublicKey(source?: string): string
export function fileSha512(file: string): Promise<string>
export function readSigningKey(path: string | undefined, publicKeyPem?: string, options?: { read?: (path: string, encoding: 'utf8') => string }): KeyObject
export function feedEntries(yml: string): { version: string; files: Array<{ url: string; sha512: unknown; signature: string | null }> }
export function signedFeed(yml: string, signatures: Map<string, string>): string
export function signUpdate(key: KeyObject, version: string, sha512: string): string
export function signatureHolds(publicKeyPem: string, version: string, sha512: string, signature: string): boolean
export function windowsFeeds(dir: string): string[]
export function signWindowsFeeds(
  dir?: string,
  options?: { keyPath?: string; publicKeyPem?: string; read?: (path: string, encoding: 'utf8') => string },
): Promise<Array<{ feed: string; version: string; files: string[] }>>
export function feedSignatureProblems(dir?: string, publicKeyPem?: string): Promise<string[]>
