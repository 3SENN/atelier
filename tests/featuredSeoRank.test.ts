/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error: a plain browser module from a first-party pack, without type declarations.
import * as R from '../src/firstParty/featured/seo/app/features/rank/logic.js'
// @ts-expect-error: as above.
import * as K from '../src/firstParty/featured/seo/app/features/keywords/logic.js'
// @ts-expect-error: as above.
import * as C from '../src/firstParty/featured/seo/app/features/rank/checks.js'
// @ts-expect-error: as above (the in-memory stand-in below).
import * as DB from '../src/firstParty/featured/seo/app/core/db.js'

// The SEO pack's rank tracking: OpenSEO's schedule, prices, keyword rules and messages, and the read models the
// pages and seo-rank-tracking share, tested without a browser or a paid call. Where a test needs records, an
// in-memory stand-in replaces IndexedDB.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Rec = Record<string, any>
const mem = vi.hoisted(() => ({ records: new Map<string, Record<string, unknown>>(), n: 0 }))
vi.mock('../src/firstParty/featured/seo/app/core/db.js', () => {
  const k = (kind: string, id: string) => `${kind}|${id}`
  const save = (kind: string, r: Rec) => {
    const v = structuredClone({ ...r, kind, id: r.id ?? `id${++mem.n}` })
    mem.records.set(k(kind, v.id), v)
    return structuredClone(v)
  }
  const where = (kind: string, { projectId, parentId }: Rec = {}) => [...mem.records.values()].filter((r) => r.kind === kind && (projectId === undefined || r.projectId === projectId) && (parentId === undefined || r.parentId === parentId))
  return {
    newId: () => `id${++mem.n}`,
    get: async (kind: string, id: string) => structuredClone(mem.records.get(k(kind, id)) ?? null),
    put: async (kind: string, r: Rec) => save(kind, r),
    putMany: async (kind: string, rs: Rec[]) => rs.map((r) => save(kind, r)),
    update: async (kind: string, id: string, fn: (r: Rec) => Rec) => {
      const cur = mem.records.get(k(kind, id))
      return cur ? save(kind, { ...fn(structuredClone(cur)), id }) : null
    },
    list: async (kind: string, { projectId, parentId, filter }: Rec = {}) => structuredClone(where(kind, { projectId, parentId }).filter(filter ?? (() => true))),
    count: async (kind: string, scope: Rec) => where(kind, scope).length,
    cacheGet: async () => null,
    cachePut: async () => undefined,
    ledgerAdd: async () => undefined,
  }
})
beforeEach(() => mem.records.clear())

const ROOT = join(__dirname, '../src/firstParty/featured/seo')
const read = (...parts: string[]) => readFileSync(join(ROOT, ...parts), 'utf8')
const DAY = 86_400_000
const T = Date.UTC(2026, 5, 10, 12)

describe('the schedule', () => {
  it('moves whole intervals on from an anchor, so a late run does not drift', () => {
    expect(R.computeNextCheckAt('daily', Date.UTC(2026, 5, 1, 6), null, Date.UTC(2026, 5, 3, 7))).toBe(Date.UTC(2026, 5, 4, 6))
    expect(R.computeNextCheckAt('weekly', Date.UTC(2026, 5, 1, 6), null, Date.UTC(2026, 5, 1, 7))).toBe(Date.UTC(2026, 5, 8, 6))
  })

  it('takes the chosen time and weekday, and the next week when it has passed', () => {
    expect(R.computeNextCheckAt('weekly', null, { hour: 9, minute: 30, weekday: 1 }, Date.UTC(2026, 5, 1, 12))).toBe(Date.UTC(2026, 5, 8, 9, 30))
    expect(R.computeNextCheckAt('daily', null, { hour: 1, minute: 0, timeZone: 'Europe/Amsterdam' }, Date.UTC(2026, 5, 1, 12))).toBe(Date.UTC(2026, 5, 1, 23))
  })

  it('runs monthly checks on the last day of the month', () => {
    const first = R.computeNextCheckAt('monthly', null, { hour: 10, minute: 0 }, Date.UTC(2026, 5, 10))
    expect(first).toBe(Date.UTC(2026, 5, 30, 10))
    expect(R.computeNextCheckAt('monthly', first, null, first + 3_600_000)).toBe(Date.UTC(2026, 6, 31, 10))
  })

  it('spreads unscheduled times over 04–09 UTC the next day', () => {
    expect(R.computeNextCheckAt('daily', null, null, Date.UTC(2026, 5, 1, 12), () => 0)).toBe(Date.UTC(2026, 5, 2, 4))
  })

  it('refuses a time without a schedule, a weekly time without a weekday and a bad time', () => {
    expect(() => R.resolveNextCheckAt('manual', { hour: 9 })).toThrow()
    expect(() => R.resolveNextCheckAt('weekly', { hour: 9, minute: 0 })).toThrow()
    expect(() => R.normalizeScheduleTime({ hour: 24 })).toThrow()
    expect(R.resolveNextCheckAt('manual', null)).toBeNull()
  })
})

describe('costs and keywords', () => {
  it('prices a check as two reads of each keyword and device, operators five times', () => {
    expect(R.estimateCost({ keywords: ['a'], devices: 'mobile', depth: 40, schedule: 'weekly' })).toEqual({ costUsd: 0.0051, keywordCount: 1, checksPerMonth: 4, monthlyCostUsd: 0.0204 })
    expect(R.estimateCost({ keywords: ['a'], devices: 'both', depth: 40 }).costUsd).toBe(0.0102)
    expect(R.estimateCost({ keywords: ['site:example.com shoes'], devices: 'desktop', depth: 40 }).costUsd).toBe(0.0255)
    expect(R.estimateCost({ keywords: ['a'], devices: 'mobile', depth: 10, schedule: 'daily' }).monthlyCostUsd).toBe(0.072)
  })

  it('lowercases, trims and skips keywords it has, too long or repeated', () => {
    expect(R.prepareKeywords(['  Shoes  ', 'shoes', 'Boots', 'x'.repeat(201), '', 'TRAINERS'], { existing: ['boots'] })).toEqual({ add: ['shoes', 'trainers'], skipped: 3 })
    expect(R.prepareKeywords(['Nike Air'], { matchCase: true, existing: ['nike air'] }).add).toEqual(['Nike Air'])
  })
})

describe('results pages', () => {
  it('finds the first organic result on the domain or a subdomain, by its place among organic results', () => {
    const items = [{ type: 'featured_snippet' }, { type: 'organic', domain: 'www.other.com', rank_group: 1, url: 'https://other.com/' }, { type: 'organic', domain: 'blog.example.com', rank_group: 2, rank_absolute: 3, url: 'https://blog.example.com/a' }]
    expect(R.readSerp(items, 'example.com')).toEqual({ position: 2, url: 'https://blog.example.com/a', features: ['featured_snippet', 'organic'] })
    expect(R.readSerp(items, 'nowhere.com').position).toBeNull()
    expect(R.readSerp(null, 'example.com')).toEqual({ position: null, url: null, features: [] })
  })

  it('reads the site behind a google.com/goto link from its breadcrumb', () => {
    const items = [{ type: 'organic', domain: 'www.google.com', url: 'https://www.google.com/goto?url=x', breadcrumb: 'https://shop.example.com › shoes', rank_group: 4 }]
    expect(R.readSerp(items, 'example.com').position).toBe(4)
  })

  it('links to a Google search in the market, with the city as uule', () => {
    expect(R.googleSerpUrl('shoes', { locationCode: 2840, languageCode: 'en' })).toBe('https://www.google.com/search?q=shoes&hl=en&gl=us&pws=0')
    expect(R.googleSerpUrl('shoes', { locationCode: 2840, languageCode: 'en', locationName: 'Austin,Texas,United States' })).toContain('&uule=w+')
  })
})

describe('read models', () => {
  const kw = (id: string, p: number | null, hist: [number, number | null][], sv: number | null = 100) => ({ id, keyword: id, sv, last: { mobile: { p, url: null, f: [], at: T } }, best: { mobile: { p: 1, at: 0 } }, hist: { mobile: hist } })

  it('compares with the latest point at or before the period, else the earliest', () => {
    const k = kw('a', 3, [[T - 8 * DAY, 7], [T - 2 * DAY, 5], [T, 3]])
    expect(R.keywordRow(k, 'mobile', 7, T)).toMatchObject({ pos: 3, prev: 7, move: 'up', change: 4, checked: true, spark: [7, 5, 3] })
    expect(R.keywordRow(k, 'mobile', 1, T)).toMatchObject({ prev: 5, change: 2 })
    expect(R.keywordRow(kw('b', null, [[T - 3 * DAY, 4], [T, null]]), 'mobile', 1, T)).toMatchObject({ move: 'lost', change: null })
    expect(R.keywordRow({ id: 'c', keyword: 'c' }, 'mobile', 7, T)).toMatchObject({ checked: false, move: 'none' })
  })

  it('counts bands, moves, the average and visibility', () => {
    const rows = [kw('a', 1, [[T - 8 * DAY, 4], [T, 1]]), kw('b', 12, [[T, 12]]), kw('c', null, [[T - 8 * DAY, 9], [T, null]]), { id: 'd', keyword: 'd' }].map((k) => R.keywordRow(k, 'mobile', 7, T))
    const s = R.summarize(rows)
    expect(s).toMatchObject({ total: 4, checked: 3, b3: 1, b10: 0, b20: 1, bx: 1, top3: 1, top10: 1, avg: 6.5, prevTop3: 0, prevTop10: 2, up: 1, same: 1, lost: 1 })
    expect(s.vis).toBeCloseTo(((0.28 + 0.01) / (3 * 0.28)) * 100, 0)
    expect(R.deviceStats([kw('a', 2, [[T, 2]])], 'mobile')).toEqual({ b3: 1, b10: 0, b20: 0, bx: 0, unchecked: 0, avg: 2, vis: 56.1 })
  })

  it('applies a result once, keeping the best and the history', () => {
    const k = { id: 'a', keyword: 'a', last: {}, best: { mobile: { p: 2, at: 1 } }, hist: { mobile: [[1, 2]] } }
    const once = R.applyResult(k, 'mobile', 5, { position: 4, url: 'https://example.com/', serpFeatures: ['organic'] })
    expect(R.applyResult(once, 'mobile', 5, { position: 4, url: 'https://example.com/', serpFeatures: ['organic'] })).toEqual(once)
    expect(once).toMatchObject({ last: { mobile: { p: 4, at: 5 } }, best: { mobile: { p: 2 } }, hist: { mobile: [[1, 2], [5, 4]] } })
  })

  it('words partial checks and move notices as OpenSEO does', () => {
    const keywords = [{ id: 'a', keyword: 'x' }, { id: 'b', keyword: 'y' }]
    expect(R.partialMessage(keywords, ['desktop', 'mobile'], new Set(['a:desktop', 'a:mobile', 'b:desktop']))).toBe('Checked 2 of 2 desktop and 1 of 2 mobile keyword(s). Not checked: “y” (mobile).')
    const before = new Map([['a', { last: { mobile: { p: 10, at: 1 } } }]])
    const tracker = { domain: 'example.com', notifyThreshold: 3 }
    expect(R.movesNotice(tracker, before, [{ id: 'a', keyword: 'x', last: { mobile: { p: 4, at: 2 } } }], ['mobile'])?.body).toBe('1 up, 0 down. Biggest: “x” 10 → 4 (mobile).')
    expect(R.movesNotice(tracker, before, [{ id: 'a', keyword: 'x', last: { mobile: { p: 9, at: 2 } } }], ['mobile'])).toBeNull()
  })

  it('ranks the biggest moves, new and lost keywords by the whole depth', () => {
    const rows = [{ keyword: 'a', move: 'up', change: 3 }, { keyword: 'b', move: 'new', change: null }, { keyword: 'c', move: 'lost', change: null }, { keyword: 'd', move: 'down', change: -2 }]
    const { up, down } = R.biggestMoves(rows, 40)
    expect(up.map((r: { keyword: string }) => r.keyword)).toEqual(['b', 'a'])
    expect(down.map((r: { keyword: string }) => r.keyword)).toEqual(['c', 'd'])
  })
})

describe('competitors, tags and history', () => {
  const items = [
    { type: 'organic', domain: 'www.rival.com', rank_group: 1, url: 'https://rival.com/' },
    { type: 'organic', domain: 'example.com', rank_group: 2, url: 'https://example.com/a' },
    { type: 'organic', domain: 'shop.other.org', rank_group: 3, url: 'https://shop.other.org/' },
  ]

  it('reads competitors from the same results page, at no extra cost', () => {
    expect(R.readSerp(items, 'example.com', ['rival.com', 'other.org', 'absent.net'])).toMatchObject({ position: 2, rivals: { 'rival.com': 1, 'other.org': 3, 'absent.net': null } })
    expect(R.readSerp(items, 'example.com')).not.toHaveProperty('rivals')
  })

  it('keeps competitors on the latest result and shows them per keyword', () => {
    const k = R.applyResult({ id: 'a', keyword: 'a', tags: ['blog'] }, 'mobile', T, { position: 2, rivals: { 'rival.com': 1 } })
    expect(k.last.mobile.c).toEqual({ 'rival.com': 1 })
    expect(R.keywordRow(k, 'mobile', 7, T)).toMatchObject({ pos: 2, at: T, tags: ['blog'], rivals: { 'rival.com': 1 } })
    expect(R.keywordRow({ id: 'b', keyword: 'b' }, 'mobile', 7, T)).toMatchObject({ tags: [], rivals: null })
  })

  it('compares you with each competitor: places, average and where they are ahead', () => {
    const rows = [
      { pos: 2, sv: 100, rivals: { 'rival.com': 1 } },
      { pos: null, sv: 100, rivals: { 'rival.com': 8 } },
      { pos: 5, sv: 100, rivals: { 'rival.com': null } },
      { pos: 4, sv: 100, rivals: null },
    ].map((r) => ({ ...r, checked: true, move: 'none', prev: null }))
    expect(R.rivalSummary(rows, ['rival.com', 'new.com'])).toEqual([
      expect.objectContaining({ domain: 'rival.com', seen: 3, top3: 1, top10: 2, avg: 4.5, ahead: 2 }),
      expect.objectContaining({ domain: 'new.com', seen: 0, top3: 0, avg: null, ahead: 0 }),
    ])
  })

  it('cleans competitor domains: bare, not your own, no repeats, at most ten', () => {
    expect(R.cleanCompetitors(['https://www.Rival.com/page', 'rival.com', 'example.com', ' ', 'other.org'], 'example.com')).toEqual(['rival.com', 'other.org'])
    expect(() => R.cleanCompetitors(['not a domain'], 'example.com')).toThrow()
    expect(() => R.cleanCompetitors(Array.from({ length: 11 }, (_, i) => `d${i}.com`), 'example.com')).toThrow()
    expect(R.cleanCompetitors(undefined, 'example.com')).toEqual([])
  })

  it('keeps the notification threshold between 1 and 50, 3 by default', () => {
    expect([R.clampThreshold(undefined), R.clampThreshold(0), R.clampThreshold(7.4), R.clampThreshold(99)]).toEqual([3, 3, 7, 50])
  })

  it('lays history out as keywords by checks, with the change across them', () => {
    const keywords = [
      { id: 'a', keyword: 'a', hist: { mobile: [[1, 9], [2, 5], [3, 3]] } },
      { id: 'b', keyword: 'b', pinnedAt: 1, hist: { mobile: [[2, null], [3, 4]] } },
      { id: 'c', keyword: 'c' },
    ]
    const m = R.historyMatrix(keywords, 'mobile', 2)
    expect(m.ats).toEqual([2, 3])
    expect(m.rows.map((r: { keyword: string }) => r.keyword)).toEqual(['b', 'a', 'c'])
    expect(m.rows[0]).toMatchObject({ cells: [null, 4], move: 'new', change: null })
    expect(m.rows[1]).toMatchObject({ cells: [5, 3], move: 'up', change: 2 })
    expect(m.rows[2]).toMatchObject({ cells: [undefined, undefined], move: 'none' })
  })

  it('words the unsupported-location stop as OpenSEO does, naming the place', () => {
    expect(R.placeError({ locationCode: 2999 })).toContain('(2999)')
    expect(R.placeError({ locationCode: 2840, locationName: 'Austin,Texas,United States' })).toContain('Austin,Texas')
  })
})

describe('trackers in the store', () => {
  const project = { id: 'p1', domain: 'example.com', locationCode: 2840, languageCode: 'en' }

  it('tags keywords, bringing a saved keyword’s tags along, and removes tags in any case', async () => {
    await DB.put('saved-keyword', { projectId: 'p1', keyword: 'red shoes', locationCode: 2840, languageCode: 'en', tags: ['Shop'], at: 1 })
    const { tracker } = await R.createTracker(project, { schedule: 'manual' })
    const { added } = await R.addKeywords(tracker, ['Red Shoes', 'boots'], { metrics: false, tags: ['launch'] })
    expect(added.map((k: Rec) => [k.keyword, k.tags])).toEqual([['red shoes', ['Shop', 'launch']], ['boots', ['launch']]])
    await R.tagKeywords(tracker.id, added.map((k: Rec) => k.id), { add: ['blog'], remove: ['SHOP'] })
    expect((await R.listKeywords(tracker.id)).map((k: Rec) => k.tags)).toEqual([['launch', 'blog'], ['launch', 'blog']])
  })

  it('copies keywords to another market with their pins, tags and exact case, without paying for metrics', async () => {
    const { tracker: from } = await R.createTracker(project, { schedule: 'manual', competitors: ['rival.com'] })
    await R.addKeywords(from, ['shoes'], { metrics: false, tags: ['shop'] })
    await R.addKeywords(from, ['Nike Air'], { metrics: false, matchCase: true })
    const [shoes] = await R.listKeywords(from.id)
    await R.pinKeywords(from.id, [shoes.id], true)
    const made = await R.createTracker(project, { locationCode: 2528, schedule: 'manual', copyFrom: from.id, competitors: from.competitors })
    expect(made).toMatchObject({ copied: 2, costUsd: 0, tracker: { locationCode: 2528, languageCode: 'nl', competitors: ['rival.com'], keywordCount: 2 } })
    const copied = await R.listKeywords(made.tracker.id)
    expect(copied.map((k: Rec) => [k.keyword, Boolean(k.pinnedAt), k.tags, k.matchCase])).toEqual([['shoes', true, ['shop'], false], ['Nike Air', false, [], true]])
  })

  it('keeps competitors and the notification threshold in bounds', async () => {
    const { tracker } = await R.createTracker(project, { schedule: 'manual', competitors: ['www.rival.com', 'example.com'], notifyThreshold: 80 })
    expect(tracker).toMatchObject({ competitors: ['rival.com'], notifyThreshold: 50 })
    expect(await R.updateTracker(tracker.id, { competitors: ['other.org'], notifyThreshold: 2 })).toMatchObject({ competitors: ['other.org'], notifyThreshold: 2 })
    await expect(R.updateTracker(tracker.id, { competitors: ['nope'] })).rejects.toThrow()
  })

  it('notes the biggest move on the dashboard card', async () => {
    const { tracker } = await R.createTracker(project, { schedule: 'manual' })
    const now = Date.now()
    await DB.update('tracker', tracker.id, (x: Rec) => ({ ...x, lastCheckedAt: now }))
    await DB.putMany('tracker-keyword', [
      { parentId: tracker.id, keyword: 'up a bit', last: { mobile: { p: 4, at: now } }, hist: { mobile: [[now - 8 * DAY, 6], [now, 4]] } },
      { parentId: tracker.id, keyword: 'big drop', last: { mobile: { p: 30, at: now } }, hist: { mobile: [[now - 8 * DAY, 3], [now, 30]] } },
    ])
    expect((await R.overview('p1'))?.note).toBe('example.com, compared with 7 days ago. Biggest move: “big drop” 3 → 30.')
  })

  it('won’t start a check where Google rankings aren’t available', async () => {
    const tr = await DB.put('tracker', { projectId: 'p1', domain: 'example.com', locationCode: 9999, languageCode: 'en', locationName: null, devices: 'mobile', depth: 40 })
    await DB.put('tracker-keyword', { parentId: tr.id, keyword: 'shoes' })
    await expect(C.startCheck(tr.id)).rejects.toMatchObject({ code: 'BAD_PLACE' })
  })
})

describe('keywords handed to rank tracking', () => {
  it('keeps commas inside keywords sent one per line as track=', () => {
    expect(R.handedKeywords({ track: 'shoes, red\n  boots \n\nshoes, red' })).toEqual(['shoes, red', 'boots'])
  })

  it('still reads the older add=: one per line, else comma-separated', () => {
    expect(R.handedKeywords({ add: 'shoes, red\nboots' })).toEqual(['shoes, red', 'boots'])
    expect(R.handedKeywords({ add: 'shoes,boots' })).toEqual(['shoes', 'boots'])
    expect(R.handedKeywords({})).toEqual([])
  })

  it('is what research and Search Console send', () => {
    const href = K.trackHref('p1', ['Shoes, red', 'boots'])
    expect(R.handedKeywords(Object.fromEntries(new URLSearchParams(href.split('?')[1])))).toEqual(['shoes, red', 'boots'])
    expect(read('app', 'features', 'google', 'search-console.js')).not.toMatch(/rank\?add=/)
  })
})

describe('seo-rank-tracking and the code', () => {
  it('keeps method files within the limits, each with its function', () => {
    const methods = JSON.parse(read('svc', 'rank.methods.json'))
    const source = read('svc', 'rank.js')
    expect(Object.keys(methods).length).toBeLessThanOrEqual(30)
    for (const [name, m] of Object.entries(methods) as [string, { description: string; input: Record<string, unknown>; timeout?: number }][]) {
      expect(source, name).toMatch(new RegExp(`export async function ${name}\\(`))
      expect(m.description.length, name).toBeLessThanOrEqual(500)
      expect(m.input.type).toBe('object')
      expect(m.input.additionalProperties, name).toBe(false)
      expect(JSON.stringify(m.input).length, name).toBeLessThanOrEqual(8000)
      if (m.timeout !== undefined) expect(m.timeout).toBeLessThanOrEqual(300)
    }
  })

  it('builds no HTML from strings and keeps lines readable', () => {
    for (const file of [['app', 'features', 'rank', 'logic.js'], ['app', 'features', 'rank', 'checks.js'], ['app', 'features', 'rank', 'page.js'], ['svc', 'rank.js']]) {
      const text = read(...file)
      expect(text, file.join('/')).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/)
      expect(Math.max(...text.split('\n').map((l) => l.length)), file.join('/')).toBeLessThan(2000)
    }
  })
})
