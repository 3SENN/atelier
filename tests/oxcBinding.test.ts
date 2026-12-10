/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

import beforePack from '../scripts/release/beforePack.mjs'
import { baseConfig } from '../scripts/release/builderConfig.mjs'
import { archName, ensureOxcBindings, integrityOf, oxcBindingPackages, oxcBindingProblems, oxcVersion, packedArches } from '../scripts/release/oxcBinding.mjs'

// The Rust compiler's native binding in each build (scripts/release/oxcBinding.mjs): which package
// each platform and arch needs, fetching and checking it, the files each build keeps, and verify's check.

const REPO = join(__dirname, '..')
const require = createRequire(join(REPO, 'package.json'))
const work = mkdtempSync(join(tmpdir(), 'atelier-oxc-binding-'))
afterAll(() => rmSync(work, { recursive: true, force: true }))

const VERSION = oxcVersion()
const SHIPPED: Array<[string, string, string]> = [
  ['darwin', 'arm64', '@oxc-transform/binding-darwin-arm64'],
  ['darwin', 'x64', '@oxc-transform/binding-darwin-x64'],
  ['win32', 'x64', '@oxc-transform/binding-win32-x64-msvc'],
  ['win32', 'arm64', '@oxc-transform/binding-win32-arm64-msvc'],
  ['linux', 'x64', '@oxc-transform/binding-linux-x64-gnu'],
]

describe('which binding a build needs', () => {
  it('names the package for each platform and arch Atelier ships, by name or electron-builder’s number', () => {
    for (const [platform, arch, name] of SHIPPED) expect(oxcBindingPackages(platform, arch)).toEqual([name])
    expect(oxcBindingPackages('win32', 1)).toEqual(['@oxc-transform/binding-win32-x64-msvc'])
    expect(oxcBindingPackages('darwin', 3)).toEqual(['@oxc-transform/binding-darwin-arm64'])
    expect(oxcBindingPackages('darwin', 'universal')).toHaveLength(2)
    expect(oxcBindingPackages('freebsd', 'x64')).toEqual([])
    expect(archName(4)).toBe('universal')
  })

  it('names only packages oxc-transform publishes', () => {
    const optional = Object.keys(JSON.parse(readFileSync(join(REPO, 'node_modules', 'oxc-transform', 'package.json'), 'utf8')).optionalDependencies)
    for (const platform of ['darwin', 'win32', 'linux']) for (const arch of ['x64', 'arm64', 'ia32', 'armv7l', 'universal']) for (const name of oxcBindingPackages(platform, arch)) expect(optional).toContain(name)
  })

  it('covers every arch electron-builder.yml packs, and the hook is set', () => {
    const config = baseConfig(REPO) as { beforePack?: string }
    expect(config.beforePack).toBe('./scripts/release/beforePack.mjs')
    expect(packedArches(config, 'darwin').sort()).toEqual(['arm64', 'x64'])
    expect(packedArches(config, 'win32').sort()).toEqual(['arm64', 'x64'])
    expect(packedArches(config, 'linux')).toEqual(['x64'])
  })
})

describe('the files each build keeps', () => {
  // electron-builder's own matching: every file, then the platform's list in order (util/filter.js).
  const { Minimatch } = require(require.resolve('minimatch', { paths: [require.resolve('app-builder-lib')] })) as typeof import('minimatch')
  const kept = (platform: string, arch: string, files: string[]): string[] => {
    const key = { darwin: 'mac', win32: 'win', linux: 'linux' }[platform] as string
    const list = ((baseConfig(REPO) as Record<string, { files: string[] }>)[key] as { files: string[] }).files
    const patterns = ['**/*', ...list].map((p) => new Minimatch(p.replaceAll('${arch}', arch), { dot: true }))
    return files.filter((file) => {
      let match = false
      for (const p of patterns) if (match === p.negate) match = p.match(file, false)
      return match
    })
  }
  const all = ['darwin-arm64', 'darwin-x64', 'win32-x64-msvc', 'win32-arm64-msvc', 'linux-x64-gnu', 'linux-arm64-gnu'].map((t) => `node_modules/@oxc-transform/binding-${t}/transform.${t}.node`)
  const own = ['node_modules/oxc-transform/index.js', 'node_modules/oxc-transform/package.json', 'node_modules/oxc-transform/transform.wasm32-wasip1.wasm']

  it('ships only its own binding, and oxc-transform without its browser .wasm', () => {
    for (const [platform, arch, name] of SHIPPED) {
      const target = name.slice('@oxc-transform/binding-'.length)
      expect(kept(platform, arch, [...all, ...own]), `${platform}-${arch}`).toEqual([`node_modules/${name}/transform.${target}.node`, 'node_modules/oxc-transform/index.js', 'node_modules/oxc-transform/package.json'])
    }
  })
})

describe('fetching a binding', () => {
  /** A tarball the way npm packs one: package/ with package.json and the .node file. */
  const tarball = (name: string, version: string): string => {
    const dir = mkdtempSync(join(work, 'pkg-'))
    const target = name.slice('@oxc-transform/binding-'.length)
    mkdirSync(join(dir, 'package'))
    writeFileSync(join(dir, 'package', 'package.json'), JSON.stringify({ name, version, main: `transform.${target}.node` }))
    writeFileSync(join(dir, 'package', `transform.${target}.node`), `native ${target}`)
    const file = join(dir, `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`)
    execFileSync('tar', ['-czf', file, '-C', dir, 'package'])
    return file
  }
  const project = (): { repo: string; nodeModules: string; cache: string } => {
    const repo = mkdtempSync(join(work, 'repo-'))
    mkdirSync(join(repo, 'node_modules', 'oxc-transform'), { recursive: true })
    writeFileSync(join(repo, 'node_modules', 'oxc-transform', 'package.json'), JSON.stringify({ name: 'oxc-transform', version: VERSION }))
    return { repo, nodeModules: join(repo, 'node_modules'), cache: join(repo, 'native', 'oxc-transform', 'build') }
  }
  const NAME = '@oxc-transform/binding-win32-x64-msvc'

  it('packs it into the cache, checks it against the lock, and puts it in node_modules once', () => {
    const p = project()
    const source = tarball(NAME, VERSION)
    const lock = { packages: { [`node_modules/${NAME}`]: { version: VERSION, integrity: integrityOf(source) } } }
    const pack = vi.fn((spec: string, dir: string) => {
      const out = join(dir, source.split('/').pop() as string)
      writeFileSync(out, readFileSync(source))
      return out
    })
    const log = vi.fn()
    expect(ensureOxcBindings({ platform: 'win32', arch: 'x64', ...p, lock, pack, log })).toEqual([{ name: NAME, version: VERSION, status: 'extracted' }])
    expect(pack).toHaveBeenCalledWith(`${NAME}@${VERSION}`, p.cache)
    const dest = join(p.nodeModules, '@oxc-transform', 'binding-win32-x64-msvc')
    expect(readFileSync(join(dest, 'transform.win32-x64-msvc.node'), 'utf8')).toBe('native win32-x64-msvc')
    expect(log).toHaveBeenCalledWith(expect.stringContaining('integrity checked'))
    // Already there: nothing to do.
    expect(ensureOxcBindings({ platform: 'win32', arch: 1, ...p, lock, pack, log })[0]?.status).toBe('present')
    // Gone from node_modules: the cached tarball is used, npm isn't asked again.
    rmSync(dest, { recursive: true })
    expect(ensureOxcBindings({ platform: 'win32', arch: 'x64', ...p, lock, pack, log })[0]?.status).toBe('extracted')
    expect(pack).toHaveBeenCalledTimes(1)
  })

  it('refuses a tarball that doesn’t match the lock, and forgets it', () => {
    const p = project()
    const source = tarball(NAME, VERSION)
    const lock = { packages: { [`node_modules/${NAME}`]: { version: VERSION, integrity: 'sha512-bm90IHRoaXM=' } } }
    const pack = (_spec: string, dir: string): string => {
      const out = join(dir, 'x.tgz')
      writeFileSync(out, readFileSync(source))
      return out
    }
    expect(() => ensureOxcBindings({ platform: 'win32', arch: 'x64', ...p, lock, pack, log: () => undefined })).toThrow(/doesn't match package-lock\.json's integrity/)
    expect(existsSync(join(p.cache, 'x.tgz'))).toBe(false)
    expect(existsSync(join(p.nodeModules, '@oxc-transform', 'binding-win32-x64-msvc'))).toBe(false)
  })

  it('replaces a binding of another version', () => {
    const p = project()
    const dest = join(p.nodeModules, '@oxc-transform', 'binding-linux-x64-gnu')
    mkdirSync(dest, { recursive: true })
    writeFileSync(join(dest, 'package.json'), JSON.stringify({ version: '0.0.1' }))
    writeFileSync(join(dest, 'transform.linux-x64-gnu.node'), 'old')
    const source = tarball('@oxc-transform/binding-linux-x64-gnu', VERSION)
    const done = ensureOxcBindings({ platform: 'linux', arch: 'x64', ...p, lock: null, pack: () => source, log: () => undefined })
    expect(done[0]?.status).toBe('extracted')
    expect(readFileSync(join(dest, 'transform.linux-x64-gnu.node'), 'utf8')).toBe('native linux-x64-gnu')
  })

  it('runs as electron-builder’s beforePack hook, with the arch as a number', async () => {
    const p = project()
    const dest = join(p.nodeModules, '@oxc-transform', 'binding-linux-x64-gnu')
    mkdirSync(dest, { recursive: true })
    writeFileSync(join(dest, 'package.json'), JSON.stringify({ version: VERSION }))
    writeFileSync(join(dest, 'transform.linux-x64-gnu.node'), 'present')
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    await expect(beforePack({ electronPlatformName: 'linux', arch: 1, packager: { projectDir: p.repo } })).resolves.toBeUndefined()
    await expect(beforePack({ electronPlatformName: 'freebsd', arch: 1, packager: { projectDir: p.repo } })).resolves.toBeUndefined()
    log.mockRestore()
  })
})

describe('checking a packaged app', () => {
  const resources = (...targets: string[]): string => {
    const dir = mkdtempSync(join(work, 'res-'))
    for (const t of targets) {
      const file = join(dir, 'app.asar.unpacked', 'node_modules', '@oxc-transform', `binding-${t}`, `transform.${t}.node`)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, 'x')
    }
    return dir
  }

  it('wants its own binding unpacked, and no other', () => {
    expect(oxcBindingProblems(resources('darwin-arm64'), 'darwin', 'arm64')).toEqual([])
    expect(oxcBindingProblems(resources(), 'win32', 'x64')).toEqual([expect.stringContaining('has no @oxc-transform/binding-win32-x64-msvc')])
    expect(oxcBindingProblems(resources('darwin-arm64', 'darwin-x64'), 'darwin', 'arm64')).toEqual([expect.stringContaining('also ships @oxc-transform/binding-darwin-x64')])
    expect(oxcBindingProblems(resources(), 'freebsd', 'x64')).toEqual([])
  })
})
