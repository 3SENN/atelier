/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
// @ts-expect-error: a plain browser module from a first-party pack, without type declarations.
import * as DB from '../src/firstParty/featured/seo/app/core/db.js'
// @ts-expect-error: as above.
import * as PC from '../src/firstParty/featured/seo/app/core/projects.js'
// @ts-expect-error: as above.
import { runAiJobs } from '../src/firstParty/featured/seo/app/features/ai/logic.js'
// @ts-expect-error: as above.
import { runRankJobs } from '../src/firstParty/featured/seo/app/features/rank/checks.js'
// @ts-expect-error: a plain browser module from a first-party pack, without type declarations.
import * as C from '../src/firstParty/featured/seo/app/features/context/logic.js'
// @ts-expect-error: as above.
import * as P from '../src/firstParty/featured/seo/app/features/projects/logic.js'
// @ts-expect-error: as above.
import * as R from '../src/firstParty/featured/seo/app/features/reports/logic.js'
// @ts-expect-error: as above.
import * as D from '../src/firstParty/featured/seo/app/features/reports/render.js'

// The SEO pack's projects, context and reports: OpenSEO's context patch ops and caps, the website setup's
// draft, and report Markdown's checks and parsing, tested without a browser, IndexedDB or a paid call.

const NOW = Date.UTC(2026, 5, 1)

// A small IndexedDB, enough to run the real core/db.js: array key paths, indexes, key ranges, cursors, and
// transactions that finish once their requests have. Archiving filters in the store, so it is tested there.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
type FakeStore = { keyPath: string | string[]; auto: boolean; seq: number; rows: Map<string, Any>; indexes: Map<string, string[]> }
const stores = new Map<string, FakeStore>()
const order = (x: unknown) => (Array.isArray(x) ? 3 : typeof x === 'string' ? 2 : 1)
function cmp(a: Any, b: Any): number {
  if (order(a) !== order(b)) return order(a) - order(b)
  if (!Array.isArray(a)) return a < b ? -1 : a > b ? 1 : 0
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const c = cmp(a[i], b[i])
    if (c) return c
  }
  return a.length - b.length
}
class Range {
  constructor(readonly lower?: unknown, readonly upper?: unknown, readonly lowerOpen = false, readonly upperOpen = false) {}
  has(k: unknown) {
    const lo = this.lower === undefined ? 1 : cmp(k, this.lower)
    const hi = this.upper === undefined ? -1 : cmp(k, this.upper)
    return (lo > 0 || (lo === 0 && !this.lowerOpen)) && (hi < 0 || (hi === 0 && !this.upperOpen))
  }
}
const keyOf = (v: Any, path: string | string[]) => {
  const k = Array.isArray(path) ? path.map((p) => v[p]) : v[path]
  return [k].flat().some((x) => x === undefined) ? undefined : k
}
function storeApi(tx: Any, s: FakeStore) {
  const rows = (range?: Range, path?: string[]) =>
    [...s.rows.values()]
      .map((value) => ({ value, key: keyOf(value, s.keyPath), k: keyOf(value, path ?? s.keyPath) }))
      .filter((r) => r.k !== undefined && (!range || range.has(r.k)))
      .sort((a, b) => cmp(a.k, b.k) || cmp(a.key, b.key))
  const reads = (path?: string[]) => ({
    getAll: (range?: Range, count = Infinity) => tx.ask(() => rows(range, path).slice(0, count).map((r) => structuredClone(r.value))),
    getAllKeys: (range?: Range) => tx.ask(() => rows(range, path).map((r) => r.key)),
    count: (range?: Range) => tx.ask(() => rows(range, path).length),
    openCursor: (range?: Range, dir = 'next') => {
      const list = rows(range, path)
      if (dir === 'prev') list.reverse()
      const req: Any = {}
      let i = 0
      const step = () => tx.ask(() => (i < list.length ? { value: structuredClone(list[i++]!.value), continue: step } : null), req)
      step()
      return req
    },
  })
  const write = (v: Any) =>
    tx.ask(() => {
      const value = structuredClone(v)
      if (s.auto && value[s.keyPath as string] === undefined) value[s.keyPath as string] = ++s.seq
      s.rows.set(JSON.stringify(keyOf(value, s.keyPath)), value)
      return keyOf(value, s.keyPath)
    })
  return { ...reads(), get: (key: unknown) => tx.ask(() => structuredClone(s.rows.get(JSON.stringify(key)))), put: write, add: write, delete: (key: unknown) => tx.ask(() => s.rows.delete(JSON.stringify(key))), index: (name: string) => reads(s.indexes.get(name)) }
}
function transaction() {
  let pending = 0
  let over = false
  const tx: Any = {
    abort: () => {
      over = true
      setImmediate(() => tx.onabort?.())
    },
    objectStore: (name: string) => storeApi(tx, stores.get(name)!),
  }
  const settle = () => setImmediate(() => {
    if (pending || over) return
    over = true
    tx.oncomplete?.()
  })
  tx.ask = (fn: () => unknown, req: Any = {}) => {
    pending++
    setImmediate(() => {
      req.result = fn()
      pending--
      req.onsuccess?.()
      settle()
    })
    return req
  }
  settle()
  return tx
}
const fakeDb = {
  objectStoreNames: { contains: (name: string) => stores.has(name) },
  createObjectStore: (name: string, { keyPath, autoIncrement = false }: Any) => {
    const s: FakeStore = { keyPath, auto: autoIncrement, seq: 0, rows: new Map(), indexes: new Map() }
    stores.set(name, s)
    return { createIndex: (index: string, path: string[]) => s.indexes.set(index, path) }
  },
  transaction,
  close: () => undefined,
}
Object.assign(globalThis, {
  IDBKeyRange: { only: (k: unknown) => new Range(k, k), bound: (l: unknown, u: unknown, lo?: boolean, uo?: boolean) => new Range(l, u, lo, uo), lowerBound: (l: unknown, o?: boolean) => new Range(l, undefined, o), upperBound: (u: unknown, o?: boolean) => new Range(undefined, u, false, o) },
  indexedDB: {
    open: () => {
      const req: Any = { result: fakeDb }
      setImmediate(() => {
        if (!stores.size) req.onupgradeneeded?.()
        req.onsuccess?.()
      })
      return req
    },
  },
})

describe('project context', () => {
  it('applies patch ops in order and stamps who changed what', () => {
    const next = C.resolveUpdates(C.emptyContext('p1'), [
      { brandName: '  Acme  ' },
      { section: 'business_overview', content: 'We sell anvils.' },
      { addCompetitors: [{ domain: 'https://www.Rival.io/pricing', name: 'Rival' }] },
      { addKeyPages: [{ url: 'acme.com/pricing#plans', role: 'money' }] },
      { customSection: 'launch-plan', title: 'Launch plan', content: 'June.' },
    ], 'companion', NOW)
    expect(next.brandName).toBe('Acme')
    expect(next.sections.business_overview).toMatchObject({ content: 'We sell anvils.', updatedBy: 'companion', updatedAt: NOW })
    expect(next.competitors).toEqual([expect.objectContaining({ domain: 'rival.io', name: 'Rival' })])
    expect(next.keyPages[0]).toMatchObject({ url: 'https://acme.com/pricing', role: 'money' })
    expect(next.sections['custom:launch-plan']).toMatchObject({ title: 'Launch plan', content: 'June.' })
  })

  it('keeps fields an update leaves out, and defaults a key page role to other', () => {
    const first = C.resolveUpdates(C.emptyContext('p1'), [{ addCompetitors: [{ domain: 'rival.io', name: 'Rival', notes: 'Direct' }] }, { addKeyPages: [{ url: 'acme.com', topic: 'home' }] }], 'user', NOW)
    const next = C.resolveUpdates(first, [{ addCompetitors: [{ domain: 'rival.io', notes: 'Owns comparisons' }] }], 'user', NOW)
    expect(next.competitors[0]).toMatchObject({ name: 'Rival', notes: 'Owns comparisons' })
    expect(first.keyPages[0]).toMatchObject({ url: 'https://acme.com', role: 'other', topic: 'home' })
  })

  it('clears a field written blank and keeps one left out, as OpenSEO does', () => {
    const first = C.resolveUpdates(C.emptyContext('p1'), [{ addCompetitors: [{ domain: 'rival.io', name: 'Rival', notes: 'Direct' }] }, { addKeyPages: [{ url: 'acme.com/pricing', role: 'money', topic: 'plans', notes: 'Converts' }] }], 'user', NOW)
    const next = C.resolveUpdates(first, [{ addCompetitors: [{ domain: 'rival.io', name: '', notes: 'Owns comparisons' }] }, { addKeyPages: [{ url: 'acme.com/pricing', notes: '' }] }], 'user', NOW)
    expect(next.competitors[0]).toMatchObject({ domain: 'rival.io', name: null, notes: 'Owns comparisons' })
    expect(next.keyPages[0]).toMatchObject({ role: 'money', topic: 'plans', notes: null })
    // A new row has every field, empty ones as null; editing a row under a new address replaces it.
    expect(C.resolveUpdates(C.emptyContext('p1'), [{ addCompetitors: [{ domain: 'b.com' }] }], 'user', NOW).competitors[0]).toEqual({ domain: 'b.com', name: null, notes: null, updatedAt: NOW, updatedBy: 'user' })
    const moved = C.resolveUpdates(first, [{ removeKeyPages: ['https://acme.com/pricing'] }, { addKeyPages: [{ url: 'acme.com/plans', role: 'money', topic: 'plans', notes: '' }] }], 'user', NOW)
    expect(moved.keyPages).toEqual([expect.objectContaining({ url: 'https://acme.com/plans', role: 'money', notes: null })])
  })

  it('refuses the whole batch when one op is wrong, and says which', () => {
    const before = C.emptyContext('p1')
    expect(() => C.resolveUpdates(before, [{ brandName: 'Acme' }, { section: 'nonsense', content: 'x' }])).toThrow(/updates\[1\]/)
    expect(() => C.resolveUpdates(before, [{ section: 'positioning', content: 'x'.repeat(C.PROSE_MAX + 1) }])).toThrow(/capped/)
    expect(() => C.resolveUpdates(before, [{ brandName: 'a', section: 'positioning' }])).toThrow(/exactly one/)
    expect(() => C.resolveUpdates(before, [])).toThrow(/at least one/)
    expect(before.brandName).toBeNull()
  })

  it('clears a section when it is written empty, and removes listed rows', () => {
    const full = C.resolveUpdates(C.emptyContext('p1'), [{ section: 'current_goal', content: 'Leads' }, { addCompetitors: [{ domain: 'a.com' }, { domain: 'b.com' }] }], 'user', NOW)
    const next = C.resolveUpdates(full, [{ section: 'current_goal', content: '  ' }, { removeCompetitors: ['www.a.com'] }], 'user', NOW)
    expect(next.sections.current_goal).toBeUndefined()
    expect(next.competitors.map((c: { domain: string }) => c.domain)).toEqual(['b.com'])
  })

  it('keeps 90 days of research log, each line at most 1,000 characters', () => {
    const old = { ...C.emptyContext('p1'), researchLog: [{ id: 'x', entryDate: '2026-01-01', summary: 'old', at: 0 }] }
    const next = C.resolveUpdates(old, [{ appendResearchLog: { summary: 'y'.repeat(1200) } }], 'companion', NOW)
    expect(next.researchLog).toHaveLength(1)
    expect(next.researchLog[0]).toMatchObject({ entryDate: '2026-06-01', createdBy: 'companion' })
    expect(next.researchLog[0].summary).toHaveLength(1000)
    expect(C.shortenSummary(`${'a'.repeat(998)}😀😀`)).toBe(`${'a'.repeat(998)}…`)
  })

  it('normalizes addresses and domains the way the project keeps them', () => {
    expect(C.normalizeKeyPageUrl('http://www.acme.com/')).toBe('https://acme.com')
    expect(C.normalizeKeyPageUrl('acme.com/a?b=1#c')).toBe('https://acme.com/a?b=1')
    expect(() => C.normalizeKeyPageUrl('ftp://acme.com')).toThrow()
    expect(C.competitorDomain('HTTPS://Rival.io/x')).toBe('rival.io')
    expect(() => C.competitorDomain('not a domain')).toThrow()
  })

  it('reads back in OpenSEO’s shape, newest log line first', () => {
    const r = C.resolveUpdates(C.emptyContext('p1'), [{ section: 'positioning', content: 'For freelancers' }, { customSection: 'notes', content: 'x' }], 'user', NOW)
    r.researchLog = [{ id: 'a', at: 1, summary: 'first' }, { id: 'b', at: 2, summary: 'second' }]
    const view = C.contextView(r, { templates: [{ id: 't', name: 'Monthly', description: 'For the client', instructions: 'long' }], logLimit: 1 })
    expect(view.sections.map((s: { key: string }) => s.key)).toEqual(['positioning'])
    expect(view.missingSections).toContain('business_overview')
    expect(view.customSections[0]).toMatchObject({ slug: 'notes', title: null })
    expect(view.researchLog.map((e: { id: string }) => e.id)).toEqual(['b'])
    expect(view.researchLogTotal).toBe(2)
    expect(view.reportTemplates).toEqual([{ id: 't', name: 'Monthly', description: 'For the client' }])
    expect(C.brandOf({ name: 'acme.com' }, { brandName: 'Acme' })).toBe('Acme')
  })
})

describe('website setup', () => {
  it('reads the pages that say most about the business, not the login or legal ones', () => {
    const links = ['/', '/login', '/about-us', '/pricing', '/blog/2024/05/post', '/privacy', '/services/', '/a.pdf'].map((p) => ({ url: `https://acme.com${p}`, anchor: '' }))
    expect(P.pickPages(links, 3)).toEqual(['https://acme.com/about-us', 'https://acme.com/pricing', 'https://acme.com/services'])
    expect(P.pickPages([{ url: 'https://acme.com/x/y', anchor: 'Our pricing' }, { url: 'https://acme.com/x/y/z', anchor: '' }])).toEqual(['https://acme.com/x/y'])
  })

  it('makes a model’s draft safe: no own domain, no duplicates, capped lists', () => {
    const project = { id: 'p1', name: 'acme.com', domain: 'acme.com' }
    const out = {
      name: ' Acme ',
      overview: 'Anvils.',
      competitors: [{ name: 'Rival', domain: 'www.rival.io', notes: 'x' }, { domain: 'acme.com' }, { domain: 'rival.io' }, { domain: '???' }],
      topics: [{ name: 'anvils', prompts: ['best anvil', 'best anvil', ''] }, { name: 'Anvils', prompts: ['x'] }, { name: 'hammers', prompts: [] }],
      keywords: ['Steel Anvil', 'anvils', 'a b c d e f'],
    }
    const draft = P.draftFrom(out, { project, candidates: [{ domain: 'rival.io' }], costUsd: 0.015 })
    expect(draft).toMatchObject({ name: 'Acme', overview: 'Anvils.', keepOverview: false, costUsd: 0.015 })
    expect(draft.competitors).toEqual([{ name: 'Rival', domain: 'rival.io', notes: 'x', source: 'google' }])
    expect(draft.suggestedTopics).toEqual([{ name: 'anvils', prompts: ['best anvil'] }])
    expect(draft.suggestedKeywords).toEqual(['steel anvil'])
  })

  it('keeps what the project already has', () => {
    const record = { brandName: 'Acme Inc', sections: { business_overview: { content: 'Saved.' } }, competitors: [{ domain: 'x.com' }], suggestedTopics: [{ name: 't' }] }
    const draft = P.draftFrom({ name: 'Other', overview: 'New', competitors: [{ domain: 'y.com' }], topics: [{ name: 'n', prompts: ['p'] }] }, { project: { domain: 'acme.com' }, record })
    expect(draft).toMatchObject({ name: 'Acme Inc', overview: 'Saved.', keepOverview: true, competitors: [], keepCompetitors: true, suggestedTopics: [] })
  })
})

describe('reports', () => {
  const report = ':::verdict\nGood.\n:::\n\n:::move Fix titles\nworth: 200 visits\n:::\n'

  it('refuses Markdown that is empty, an HTML page, too large or cut off', () => {
    expect(R.markdownProblem('')).toMatch(/empty/)
    expect(R.markdownProblem('<!doctype html><html>')).toMatch(/not as an HTML page/)
    expect(R.markdownProblem('x'.repeat(R.BYTES_MAX + 1))).toMatch(/limit/)
    expect(R.markdownProblem(':::move A\ntext')).toMatch(/never closed/)
    expect(R.markdownProblem('```\n:::note\n```')).toBeNull()
    expect(R.markdownProblem(report)).toBeNull()
  })

  it('checks templates as the person types', () => {
    expect(R.templateProblem({ name: '', description: 'd', instructions: 'i' })).toMatch(/name/)
    expect(R.templateProblem({ name: 'Monthly', description: 'd', instructions: 'i' }, [{ name: 'monthly' }])).toMatch(/Another template/)
    expect(R.templateProblem({ name: 'Monthly', description: 'd'.repeat(201), instructions: 'i' })).toMatch(/200/)
    expect(R.templateProblem({ name: 'Monthly', description: 'd', instructions: 'i' })).toBeNull()
  })

  it('names reports and files plainly', () => {
    expect(R.skillLabel('seo-audit')).toBe('SEO audit')
    expect(R.skillLabel('ai-visibility-audit')).toBe('AI visibility audit')
    expect(R.reportKind({ templateId: 't' }, [{ id: 't', name: 'Monthly' }])).toEqual({ label: 'Monthly', template: true })
    expect(R.reportKind({ skill: 'keyword-research' })).toEqual({ label: 'Keyword research', template: false })
    expect(R.templateAccent('Tone: plain\nAccent: #1C4ED8')).toBe('#1C4ED8')
    expect(R.templateAccent('Accent: red')).toBeNull()
    expect(R.fileName('Q2: a/b report?')).toBe('Q2 a b report.html')
    expect(R.reportPath('p 1', 'r/2')).toBe('/p/p%201/reports/r%2F2')
  })

  it('parses report Markdown into blocks', () => {
    const blocks = D.parseBlocks('# Title\n\nSome *text*\nmore.\n\n- one\n  - nested\n- two\n\n| A | B |\n|---|--:|\n| ! x | 1 |\n\n:::move Do it\nfacts:\n- **12** pages\n:::\n\n```rank-grid\n{}\n```')
    expect(blocks.map((b: { type: string }) => b.type)).toEqual(['h', 'p', 'list', 'table', 'box', 'widget'])
    expect(blocks[1].text).toBe('Some *text* more.')
    expect(blocks[2].items[0].children[0].items[0].text).toBe('nested')
    expect(blocks[3]).toMatchObject({ align: [false, true], rows: [{ cells: ['x', '1'], pick: true }] })
    expect(blocks[4]).toMatchObject({ name: 'move', arg: 'Do it' })
    expect(blocks[4].blocks.map((b: { type: string }) => b.type)).toEqual(['label', 'list'])
  })

  it('lets links go only to anchors, web and mail addresses, and the project’s own paths', () => {
    expect(D.linkTarget('#move-1')).toEqual({ anchor: 'move-1' })
    expect(D.linkTarget('/pricing', 'https://acme.com')).toEqual({ url: 'https://acme.com/pricing' })
    expect(D.linkTarget('https://rival.io/x')).toEqual({ url: 'https://rival.io/x' })
    expect(D.linkTarget('javascript:alert(1)')).toBeNull()
    expect(D.linkTarget('//evil.com')).toBeNull()
    expect(D.linkTarget('data:text/html,x')).toBeNull()
  })

  it('reads numbers and rank grids defensively', () => {
    expect(D.numberIn('1,300 visits')).toBe(1300)
    expect(D.numberIn('12.5%')).toBe(12.5)
    expect(D.numberIn('none')).toBeNaN()
    expect(D.gridData('not json')).toBeNull()
    expect(D.gridData('{"keywords":[{"keyword":"bakery","points":[{"row":0,"col":0,"rank":3},{"row":99,"col":0,"rank":1}]}]}')).toEqual({ keywords: [{ keyword: 'bakery', points: [{ row: 0, col: 0, rank: 3, top: null }] }] })
  })
})

describe('archived projects (OpenSEO’s Archive, Restore and Delete)', () => {
  beforeEach(() => stores.forEach((s) => s.rows.clear()))
  const two = async () => [await PC.createProject({ domain: 'acme.com' }), await PC.createProject({ domain: 'rival.io' })]

  it('leave the picker, the list and the tools, and come back when restored', async () => {
    const [a, b] = await two()
    await PC.setArchived(a.id)
    expect((await PC.listProjects()).map((p: Any) => p.id)).toEqual([b.id])
    expect((await PC.listProjects({ archived: true })).map((p: Any) => p.id)).toEqual([a.id])
    expect(await PC.findProject(a.id)).toBeNull()
    expect(await PC.findProject('acme.com')).toBeNull()
    await expect(P.resolveProject('acme.com')).rejects.toThrow(/No project matches/)
    // A page opened from an old link still reads it, to say it is archived.
    expect((await PC.getProject(a.id)).archivedAt).toBeGreaterThan(0)
    await PC.setArchived(a.id, false)
    expect((await PC.listProjects()).map((p: Any) => p.id).sort()).toEqual([a.id, b.id].sort())
    expect(await PC.findProject('acme.com')).toMatchObject({ id: a.id, archivedAt: null })
  })

  it('keep their records out of lists across projects, but not out of their own', async () => {
    const [a, b] = await two()
    await DB.putMany('tracker', [{ projectId: a.id, domain: 'acme.com' }, { projectId: b.id, domain: 'rival.io' }])
    await DB.put('setting', { id: 'x', value: 1 })
    await PC.setArchived(a.id)
    expect((await DB.list('tracker')).map((t: Any) => t.domain)).toEqual(['rival.io'])
    expect((await DB.list('tracker', { filter: () => true, limit: 5 })).map((t: Any) => t.domain)).toEqual(['rival.io'])
    expect(await DB.list('tracker', { projectId: a.id })).toHaveLength(1)
    expect(await DB.list('setting')).toHaveLength(1)
  })

  it('stop their scheduled rank and AI checks; the others still start', async () => {
    const [a, b] = await two()
    const due = Date.now() - 60_000
    for (const p of [a, b]) {
      await DB.put('tracker', { id: `t-${p.id}`, projectId: p.id, domain: p.domain, schedule: 'daily', nextCheckAt: due })
      await DB.put('ai-tracker', { id: p.id, projectId: p.id, enabled: true, scheduleInterval: 'weekly', nextCheckAt: due, engines: [] })
    }
    await PC.setArchived(a.id)
    await runRankJobs({ deadline: Date.now() + 20_000 })
    await runAiJobs({ deadline: Date.now() + 20_000 })
    // Neither has keywords or prompts, so the active project's checks are claimed and skipped; the archived one's aren't touched.
    expect(await DB.get('tracker', `t-${b.id}`)).toMatchObject({ lastSkipReason: 'no_keywords', nextCheckAt: expect.any(Number) })
    expect((await DB.get('tracker', `t-${b.id}`)).nextCheckAt).toBeGreaterThan(Date.now())
    expect(await DB.get('ai-tracker', b.id)).toMatchObject({ lastSkipReason: 'NO_ACTIVE_PROMPTS' })
    expect(await DB.get('tracker', `t-${a.id}`)).toMatchObject({ nextCheckAt: due })
    expect(await DB.get('tracker', `t-${a.id}`)).not.toHaveProperty('lastSkipReason')
    expect(await DB.get('ai-tracker', a.id)).toMatchObject({ nextCheckAt: due })
    expect(await DB.get('ai-tracker', a.id)).not.toHaveProperty('lastSkipReason')
  })

  it('are deleted for good with everything in them', async () => {
    const [a, b] = await two()
    const tracker = await DB.put('tracker', { projectId: a.id, domain: 'acme.com' })
    await DB.put('tracker-keyword', { parentId: tracker.id, keyword: 'anvils' })
    await DB.put('report', { projectId: b.id, title: 'Kept' })
    await PC.setArchived(a.id)
    await PC.deleteProject(a.id)
    expect(await PC.listProjects({ archived: true })).toEqual([])
    expect(await DB.list('tracker', { projectId: a.id })).toEqual([])
    expect(await DB.list('tracker-keyword', { parentId: tracker.id })).toEqual([])
    expect(await DB.list('report', { projectId: b.id })).toHaveLength(1)
  })
})

describe('the companion in the app (OpenSEO’s Sam)', () => {
  const SEO = join(__dirname, '..', 'src', 'firstParty', 'featured', 'seo')
  const FEATURES = join(SEO, 'app', 'features')
  const json = (...p: string[]) => JSON.parse(readFileSync(join(FEATURES, ...p), 'utf8'))
  const skills = new Set(readdirSync(join(SEO, 'skills')))
  const dutch = new Set(readdirSync(FEATURES).flatMap((f) => {
    try {
      return Object.keys(json(f, 'nl.json'))
    } catch {
      return []
    }
  }))
  // The words every part of the pack shares (core/nl.json, which core/i18n.js reads).
  for (const k of Object.keys(JSON.parse(readFileSync(join(SEO, 'app', 'core', 'nl.json'), 'utf8')))) dutch.add(k)

  it('hands over questions that name the project and start a skill it has', () => {
    const { prompts, ask } = json('reports', 'prompts.json')
    for (const text of [...prompts.map((p: string[]) => p[0]), ask.coach, ask.setup, ask.report]) {
      expect(text, text).toContain('{site}')
      expect(skills.has(text.match(/^\/([a-z-]+) /)?.[1] ?? ''), text).toBe(true)
    }
    expect(ask.projects).toMatch(/country and language/)
  })

  it('says every word of projects, context, reports, the dashboard and settings in Dutch too', () => {
    const missing: string[] = []
    for (const area of ['projects', 'context', 'reports', 'dashboard', 'settings']) {
      for (const file of readdirSync(join(FEATURES, area)).filter((f) => f.endsWith('.js'))) {
        const source = readFileSync(join(FEATURES, area, file), 'utf8')
        for (const m of source.matchAll(/\b(?:t|plural)\(\s*(?:[\w.]+,\s*)?'((?:[^'\\]|\\.)*)'(?:,\s*'((?:[^'\\]|\\.)*)')?/g)) for (const s of [m[1], m[2]]) if (s && !dutch.has(s.replace(/\\'/g, "'"))) missing.push(`${area}/${file}: ${s}`)
      }
    }
    const { prompts, ask } = json('reports', 'prompts.json')
    for (const s of [...prompts.flat(), ...Object.values(ask), ...json('dashboard', 'steps.json').flatMap((s: string[]) => s.slice(1, 3))]) if (!dutch.has(s as string)) missing.push(s as string)
    expect(missing).toEqual([])
  })
})
