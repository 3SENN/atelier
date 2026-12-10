/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Types for oxcBinding.mjs, for the tests.

export function archName(arch: number | string): string
export function oxcBindingPackages(platform: string, arch: number | string): string[]
export function packedArches(config: unknown, platform: string): string[]
export function oxcVersion(nodeModules?: string): string
export function lockedIntegrity(lock: unknown, name: string, version: string): string | null
export function integrityOf(file: string): string
export function bindingInstalled(dir: string, version: string): boolean
export function npmPack(spec: string, dir: string): string
export function ensureOxcBindings(options: {
  platform: string
  arch: number | string
  repo?: string
  nodeModules?: string
  cache?: string
  lock?: unknown
  pack?: (spec: string, dir: string) => string
  log?: (message: string) => void
}): Array<{ name: string; version: string; status: 'present' | 'extracted' }>
export function oxcBindingProblems(resources: string, platform: string, arch: string): string[]
