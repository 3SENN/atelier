#!/usr/bin/env node
/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The Rust compiler for React apps (oxc-transform, src/main/packs/compile.ts) runs through a native
// binding, one npm package per platform and arch, and npm installs only this machine's. A build for
// another one (the Mac's other arch, Windows cross-built on a Mac) needs that one's: electron-builder's
// beforePack hook (beforePack.mjs) calls ensureOxcBindings for each platform and arch it packs, and
// electron-builder.yml's `files` keeps only that binding in each build. smartUnpack takes the .node file
// out of the asar, where macOS signing reaches it. Without a binding the app still works: it compiles
// with sucrase instead.
//
// Each binding comes from `npm pack <name>@<oxc-transform's version>` into native/oxc-transform/build
// (gitignored, kept between builds), is checked against package-lock.json's integrity, and is
// extracted into node_modules/@oxc-transform/.
//
//   node scripts/release/oxcBinding.mjs <platform> <arch>    fetch one by hand (darwin|win32|linux, x64|arm64)
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { REPO } from './paths.mjs'

/** electron-builder's Arch numbers (builder-util), by name. */
const ARCH_NAMES = ['ia32', 'x64', 'armv7l', 'arm64', 'universal']

/** An arch as electron-builder passes it (a number) or by name, as a name. */
export const archName = (arch) => (typeof arch === 'number' ? (ARCH_NAMES[arch] ?? String(arch)) : String(arch))

/** The napi-rs target names oxc-transform publishes a binding for, by platform and arch. */
const TARGETS = {
  darwin: { x64: ['darwin-x64'], arm64: ['darwin-arm64'], universal: ['darwin-x64', 'darwin-arm64'] },
  win32: { x64: ['win32-x64-msvc'], arm64: ['win32-arm64-msvc'], ia32: ['win32-ia32-msvc'] },
  linux: { x64: ['linux-x64-gnu'], arm64: ['linux-arm64-gnu'], armv7l: ['linux-arm-gnueabihf'] },
}

/** The binding packages a build for this platform and arch needs ([] when oxc has none: that build uses sucrase). */
export function oxcBindingPackages(platform, arch) {
  return (TARGETS[platform]?.[archName(arch)] ?? []).map((target) => `@oxc-transform/binding-${target}`)
}

/** The arches electron-builder.yml packs for a platform: the union of its targets' arch lists. */
export function packedArches(config, platform) {
  const key = { darwin: 'mac', win32: 'win', linux: 'linux' }[platform]
  const targets = [config?.[key]?.target ?? []].flat()
  return [...new Set(targets.flatMap((t) => (t && typeof t === 'object' ? [t.arch ?? []].flat() : [])))]
}

/** The oxc-transform version installed, from its own package.json: the bindings must match it. */
export function oxcVersion(nodeModules = join(REPO, 'node_modules')) {
  return JSON.parse(readFileSync(join(nodeModules, 'oxc-transform', 'package.json'), 'utf8')).version
}

/** A package's integrity in package-lock.json for this version, or null when the lock has none. */
export function lockedIntegrity(lock, name, version) {
  const entry = lock?.packages?.[`node_modules/${name}`]
  return entry && entry.version === version && typeof entry.integrity === 'string' ? entry.integrity : null
}

/** A file's integrity in the lock's form (sha512-<base64>). */
export const integrityOf = (file) => `sha512-${createHash('sha512').update(readFileSync(file)).digest('base64')}`

const hasNodeFile = (dir) => existsSync(dir) && readdirSync(dir).some((f) => f.endsWith('.node'))

/** Whether node_modules holds this binding at this version, with its .node file. */
export function bindingInstalled(dir, version) {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version === version && hasNodeFile(dir)
  } catch {
    return false
  }
}

/** `npm pack name@version` into `dir`; returns the tarball's path. */
export function npmPack(spec, dir) {
  const windows = process.platform === 'win32'
  const out = execFileSync(windows ? 'npm.cmd' : 'npm', ['pack', spec, '--pack-destination', dir, '--json', '--silent'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], shell: windows })
  const name = JSON.parse(out.slice(out.indexOf('[')))[0]?.filename
  if (!name) throw new Error(`npm pack ${spec} wrote no tarball`)
  return join(dir, name)
}

/** The tarball's name in the cache, as npm pack names it (@scope/name → scope-name-version.tgz). */
const tarballName = (name, version) => `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`

/**
 * Puts the oxc-transform bindings a build for `platform` and `arch` needs in
 * node_modules/@oxc-transform/: from the cache when it has them, else from
 * npm. Each tarball must match package-lock.json's integrity when the lock
 * has one. Returns what each package needed ('present' or 'extracted').
 */
export function ensureOxcBindings({ platform, arch, repo = REPO, nodeModules = join(repo, 'node_modules'), cache = join(repo, 'native', 'oxc-transform', 'build'), lock, pack = npmPack, log = console.log }) {
  const packages = oxcBindingPackages(platform, arch)
  if (packages.length === 0) {
    log(`no oxc-transform binding for ${platform}-${archName(arch)}: that build compiles React apps with sucrase`)
    return []
  }
  const version = oxcVersion(nodeModules)
  const locked = lock !== undefined ? lock : existsSync(join(repo, 'package-lock.json')) ? JSON.parse(readFileSync(join(repo, 'package-lock.json'), 'utf8')) : null
  const done = []
  for (const name of packages) {
    const dest = join(nodeModules, ...name.split('/'))
    if (bindingInstalled(dest, version)) {
      done.push({ name, version, status: 'present' })
      continue
    }
    mkdirSync(cache, { recursive: true })
    let tarball = join(cache, tarballName(name, version))
    if (!existsSync(tarball)) tarball = pack(`${name}@${version}`, cache)
    const want = lockedIntegrity(locked, name, version)
    if (want && integrityOf(tarball) !== want) {
      rmSync(tarball, { force: true })
      throw new Error(`${name}@${version} doesn't match package-lock.json's integrity; the cached copy is removed, so try again`)
    }
    const work = mkdtempSync(join(cache, 'extract-'))
    try {
      execFileSync('tar', ['-xzf', tarball, '-C', work], { stdio: ['ignore', 'ignore', 'inherit'] })
      const extracted = join(work, 'package')
      if (!hasNodeFile(extracted)) throw new Error(`${name}@${version} has no .node file`)
      rmSync(dest, { recursive: true, force: true })
      mkdirSync(join(dest, '..'), { recursive: true })
      cpSync(extracted, dest, { recursive: true })
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
    log(`${name}@${version} put in node_modules${want ? ' (integrity checked)' : ''}`)
    done.push({ name, version, status: 'extracted' })
  }
  return done
}

/**
 * Why a packaged app's oxc-transform binding is wrong (verify.mjs): missing
 * from app.asar.unpacked, or another platform's shipped beside it. [] when
 * fine, or when oxc has no binding for the build.
 */
export function oxcBindingProblems(resources, platform, arch) {
  const want = oxcBindingPackages(platform, arch)
  if (want.length === 0) return []
  const dir = join(resources, 'app.asar.unpacked', 'node_modules', '@oxc-transform')
  const problems = want.filter((name) => !hasNodeFile(join(dir, name.split('/')[1]))).map((name) => `app.asar.unpacked has no ${name} (React apps would compile with sucrase): see scripts/release/oxcBinding.mjs`)
  const shipped = existsSync(dir) ? readdirSync(dir).map((d) => `@oxc-transform/${d}`) : []
  for (const name of shipped) if (!want.includes(name)) problems.push(`app.asar.unpacked also ships ${name}, another platform's binding`)
  return problems
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [platform = process.platform, arch = process.arch] = process.argv.slice(2)
  try {
    const done = ensureOxcBindings({ platform, arch })
    for (const d of done) console.log(`${d.name}@${d.version}: ${d.status}`)
  } catch (err) {
    console.error(`oxcBinding: ${err instanceof Error ? err.message : String(err)}`)
    process.exitCode = 1
  }
}
