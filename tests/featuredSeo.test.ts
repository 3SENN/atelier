/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// SEO (src/firstParty/featured/seo): the featured pack adapted from OpenSEO.
// Here, the pack as a whole: it passes the same checks as any pack, stays
// under the review's code limit, asks for what it uses and nothing that reads
// your browsing, and every page, service method, job and skill it names is
// there. Each area's rules have tests of their own (featuredSeo<Area>.test.ts).

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { describePackPermissions, featuredNeedsReview, FEATURED_PACKS } from '@shared/packs'
import { readPackFolder } from '../src/main/packs/files'
import { isReviewedCode, REVIEWED_CODE_MAX, validatePack } from '../src/main/packs/manifest'

const PACK = join(__dirname, '..', 'src', 'firstParty', 'featured', 'seo')
const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? files(join(dir, name)).map((f) => `${name}/${f}`) : [name]))

describe('the SEO pack', () => {
  const check = validatePack(readPackFolder(PACK))

  it('passes every check a pack must pass', () => {
    expect(check.ok ? [] : check.problems).toEqual([])
  })

  it('keeps its scripts and pages under the review’s limit', () => {
    const bytes = files(PACK)
      .filter(isReviewedCode)
      .reduce((n, f) => n + statSync(join(PACK, f)).size, 0)
    expect(bytes).toBeLessThan(REVIEWED_CODE_MAX)
  })

  it('is featured, and says what it may do before it is added', () => {
    expect(FEATURED_PACKS.some((f) => f.id === 'seo')).toBe(true)
    if (!check.ok) return
    const m = check.pack.manifest
    expect(m.permissions.sites).toEqual([])
    expect(m.permissions.pageScripts).toBeFalsy()
    const lines = describePackPermissions(m)
    expect(featuredNeedsReview(lines)).toBe(true)
    for (const kind of ['network', 'anyHost', 'model', 'secrets', 'signIn', 'jobs', 'render', 'agentService']) expect(lines.some((l) => l.kind === kind), kind).toBe(true)
    // It may put a question in the companion's composer, never send it: said as a notice.
    expect(m.permissions.companion).toBe(true)
    expect(lines.find((l) => l.kind === 'companionDraft')?.level).toBe('notice')
  })

  it('has every page the sidebar lists', () => {
    const registry = readFileSync(join(PACK, 'app', 'features', 'index.js'), 'utf8')
    const pages = [...registry.matchAll(/import\('\.\/([^']+)'\)/g)].map((m) => m[1] as string)
    expect(pages.length).toBeGreaterThan(15)
    for (const page of pages) expect(existsSync(join(PACK, 'app', 'features', page)), page).toBe(true)
  })

  it('answers every service method with a function of that name', () => {
    if (!check.ok) return
    for (const svc of check.pack.manifest.provides ?? []) {
      const source = readFileSync(join(PACK, svc.module as string), 'utf8')
      const exported = new Set([...source.matchAll(/^export (?:(?:async )?function (\w+)\(|const (\w+) = )/gm)].map((m) => m[1] ?? m[2]))
      for (const method of Object.keys(svc.methods)) expect(exported.has(method), `${svc.service}.${method}`).toBe(true)
    }
  })

  it('runs its background job from a module that exports run', () => {
    if (!check.ok) return
    for (const job of check.pack.manifest.contributes.jobs ?? []) expect(readFileSync(join(PACK, job.module), 'utf8')).toMatch(/^export async function run\(/m)
  })

  it('names in each skill only services and methods it has', () => {
    if (!check.ok) return
    const methods = new Map((check.pack.manifest.provides ?? []).map((s) => [s.service, new Set(Object.keys(s.methods))]))
    for (const skill of check.pack.skills) {
      const text = readFileSync(join(PACK, skill.dir, 'SKILL.md'), 'utf8')
      for (const m of text.matchAll(/service `(seo-[a-z-]+)`, method `(\w+)`/g)) {
        expect(methods.get(m[1] as string)?.has(m[2] as string), `${skill.dir}: ${m[1]}.${m[2]}`).toBe(true)
      }
    }
  })

  it('credits OpenSEO under its licence', () => {
    expect(readFileSync(join(PACK, 'licenses', 'open-seo.txt'), 'utf8')).toMatch(/MIT License/)
  })
})
