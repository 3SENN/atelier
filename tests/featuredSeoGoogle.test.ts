/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error: a plain browser module from a first-party pack, without type declarations.
import * as G from '../src/firstParty/featured/seo/app/features/google/logic.js'
// @ts-expect-error: as above.
import * as A from '../src/firstParty/featured/seo/app/features/google/ga4.js'

// The SEO pack's Google area (Search Console, Analytics, IndexNow): the
// pure rules ported from OpenSEO, tested without a browser. The few that read
// a project's binding get it from a Map in place of IndexedDB.
const records = vi.hoisted(() => new Map<string, Record<string, unknown>>())
vi.mock('../src/firstParty/featured/seo/app/core/db.js', () => ({
  get: async (kind: string, id: string) => structuredClone(records.get(`${kind}|${id}`) ?? null),
  put: async (kind: string, r: Record<string, unknown>) => (records.set(`${kind}|${String(r.id)}`, structuredClone(r)), r),
  update: async (kind: string, id: string, make: (r: Record<string, unknown>) => Record<string, unknown>) => {
    const old = records.get(`${kind}|${id}`)
    if (!old) return null
    const next = make(structuredClone(old))
    records.set(`${kind}|${id}`, next)
    return next
  },
  list: async (kind: string) => [...records.entries()].filter(([k]) => k.startsWith(`${kind}|`)).map(([, r]) => r),
  cacheGet: async (key: string) => records.get(`cache|${key}`) ?? null,
  cachePut: async (key: string, value: unknown) => void records.set(`cache|${key}`, { key, at: Date.now(), value }),
}))

type Row = { keys: string[]; clicks: number; impressions: number; ctr: number; position: number }
const row = (keys: string[], clicks: number, impressions: number, position: number): Row => ({ keys, clicks, impressions, ctr: impressions ? clicks / impressions : 0, position })
// Midday in Europe: 05:00 on the 28th in California, so the same day there.
const TODAY = new Date('2026-05-28T12:00:00Z')

describe('Search Console dates', () => {
  it('counts days in Pacific time, as Search Console does', () => {
    const end = (at: string): string => G.resolveDateRange({ dateRange: 'last_7_days' }, new Date(at)).endDate
    // Just past midnight UTC it is still yesterday in California.
    expect(G.gscToday(new Date('2026-05-28T00:30:00Z'))).toBe('2026-05-27')
    expect(end('2026-05-28T00:30:00Z')).toBe('2026-05-24')
    // Summer (PDT, UTC−7): the day turns at 07:00 UTC.
    expect(end('2026-05-28T06:59:59Z')).toBe('2026-05-24')
    expect(end('2026-05-28T07:00:00Z')).toBe('2026-05-25')
    // Winter (PST, UTC−8): at 08:00 UTC.
    expect(end('2026-01-15T07:59:59Z')).toBe('2026-01-11')
    expect(end('2026-01-15T08:00:00Z')).toBe('2026-01-12')
    // Clocks go forward on 8 March 2026: that day starts at 08:00 UTC, the next at 07:00.
    expect(end('2026-03-08T07:59:59Z')).toBe('2026-03-04')
    expect(end('2026-03-08T08:00:00Z')).toBe('2026-03-05')
    expect(end('2026-03-09T06:59:59Z')).toBe('2026-03-05')
    expect(end('2026-03-09T07:00:00Z')).toBe('2026-03-06')
    // And back on 1 November 2026: that day starts at 07:00 UTC, the next at 08:00.
    expect(end('2026-11-01T06:59:59Z')).toBe('2026-10-28')
    expect(end('2026-11-01T07:00:00Z')).toBe('2026-10-29')
    expect(end('2026-11-02T07:59:59Z')).toBe('2026-10-29')
    expect(end('2026-11-02T08:00:00Z')).toBe('2026-10-30')
    // Windows and the 16-month floor follow the Pacific day too.
    expect(G.resolveDateRange({ dateRange: 'last_28_days' }, new Date('2026-05-28T03:00:00Z'))).toEqual({ startDate: '2026-04-27', endDate: '2026-05-24' })
    expect(G.resolveDateRange({ startDate: '2020-01-01', endDate: '2026-01-01' }, new Date('2026-05-28T03:00:00Z')).startDate).toBe('2025-01-27')
  })

  it('ends three days back with inclusive windows and a 16-month floor', () => {
    expect(G.resolveDateRange({ dateRange: 'last_7_days' }, TODAY)).toEqual({ startDate: '2026-05-19', endDate: '2026-05-25' })
    expect(G.resolveDateRange({ dateRange: 'last_28_days' }, TODAY)).toEqual({ startDate: '2026-04-28', endDate: '2026-05-25' })
    expect(G.resolveDateRange({ dateRange: 'last_16_months' }, TODAY).startDate).toBe('2025-01-28')
    expect(G.resolveDateRange({ startDate: '2020-01-01', endDate: '2026-01-01' }, TODAY)).toEqual({ startDate: '2025-01-28', endDate: '2026-01-01' })
  })

  it('gives the same-length previous period', () => {
    expect(G.previousPeriod('2026-04-28', '2026-05-25')).toEqual({ startDate: '2026-03-31', endDate: '2026-04-27' })
  })
})

describe('Search Console requests', () => {
  it('wraps filters in a dimension filter group and clamps the row limit', () => {
    const req = G.buildSearchAnalyticsRequest({ dimensions: ['page'], rowLimit: 99_999, filters: [{ dimension: 'country', operator: 'equals', expression: 'nld' }] }, TODAY)
    expect(req.rowLimit).toBe(25_000)
    expect(req.dimensionFilterGroups).toEqual([{ groupType: 'and', filters: [{ dimension: 'country', operator: 'equals', expression: 'nld' }] }])
    expect(req).not.toHaveProperty('filters')
  })

  it('drops filters Google refuses: device on Discover, brand with a query filter', () => {
    expect(G.buildGscFilters({ searchType: 'discover', device: 'MOBILE' })).toEqual([])
    expect(G.buildGscFilters({ brand: 'BRANDED', queryFilter: { operator: 'contains', expression: 'shoe' } }).map((f: { dimension: string }) => f.dimension)).toEqual(['query'])
    expect(G.buildGscFilters({ country: 'nld', device: 'MOBILE' }, 'country').map((f: { dimension: string }) => f.dimension)).toEqual(['device'])
  })

  it('round-trips filters through the address and drops invalid values', () => {
    const f = G.filtersFromQuery({ range: 'last_3_months', type: 'image', device: 'PHONE', country: 'NL', page: '/blog', pageMatch: 'equals', brand: 'BRANDED' })
    expect(f).toMatchObject({ searchType: 'image', dateRange: 'last_3_months', device: undefined, country: undefined, brand: undefined, pageFilter: { operator: 'equals', expression: '/blog' } })
    expect(G.queryFromFilters(f)).toEqual({ range: 'last_3_months', type: 'image', page: '/blog', pageMatch: 'equals' })
    expect(G.isDefaultView(G.filtersFromQuery({}))).toBe(true)
  })
})

describe('Search Console rows', () => {
  it('weights position by impressions and fills missing days', () => {
    expect(G.sumTotals([row(['a'], 10, 100, 2), row(['b'], 0, 300, 10)])).toEqual({ clicks: 10, impressions: 400, ctr: 0.025, position: 8 })
    expect(G.sumTotals([])).toEqual({ clicks: 0, impressions: 0, ctr: 0, position: 0 })
    const days = G.buildDailyTrend([row(['2026-05-02'], 3, 30, 4)], '2026-05-01', '2026-05-03')
    expect(days.map((d: { clicks: number; position: number | null }) => [d.clicks, d.position])).toEqual([[0, null], [3, 4], [0, null]])
  })

  it('finds striking distance by each query’s best page', () => {
    const rows = [row(['shoes', '/a'], 1, 500, 3), row(['shoes', '/b'], 0, 900, 12), row(['boots', '/c'], 0, 200, 8), row(['socks', '/d'], 0, 900, 25)]
    expect(G.buildStrikingDistanceRows(rows).map((r: { query: string }) => r.query)).toEqual(['boots'])
  })

  it('compares clicks only where the previous period is known', () => {
    const cur = [row(['a'], 50, 500, 3), row(['b'], 5, 100, 9)]
    const prev = [row(['a'], 20, 400, 4), row(['c'], 30, 300, 5)]
    const moved = G.buildClickChanges(cur, prev, 1000)
    expect(moved.gained.map((r: { key: string }) => r.key)).toEqual(['a', 'b'])
    expect(moved.lost.map((r: { key: string }) => r.key)).toEqual(['c'])
    // A full page of rows that all had clicks: a missing key's clicks are unknown, so it is left out.
    expect(G.previousClicksLookup([row(['x'], 3, 10, 1)], 1)('y')).toBeNull()
    expect(G.previousClicksLookup([row(['x'], 3, 10, 1)], 10)('y')).toBe(0)
  })

  it('reads a lower position as better', () => {
    expect(G.change(6.1, 8.4, { lowerIsBetter: true })).toMatchObject({ better: true, text: '▲ 2.3' })
    expect(G.change(120, 100)).toMatchObject({ better: true, text: '+20%' })
    expect(G.change(5, 0)).toBeNull()
  })

  it('names countries and matches properties', () => {
    expect(G.countryName('nld')).toBe('Netherlands')
    expect(G.countryName('aut')).toBe('Austria')
    expect(G.siteMatches('sc-domain:example.com', 'shop.example.com')).toBe(true)
    expect(G.siteMatches('https://www.example.com/', 'example.org')).toBe(false)
    expect(G.urlInProperty('https://blog.example.com/x', 'sc-domain:example.com')).toBe(true)
    expect(G.urlInProperty('https://example.com/x', 'https://www.example.com/')).toBe(false)
  })
})

describe('Search Console performance, as OpenSEO shows it', () => {
  it('shows each position before and after in What moved, lower being better', () => {
    const moved = G.buildClickChanges([row(['a'], 50, 500, 3.04), row(['n'], 9, 90, 7)], [row(['a'], 20, 400, 8.4), row(['g'], 30, 300, 5)], 1000)
    expect(moved.gained.map((r: { key: string; prevPosition: number | null; position: number | null }) => G.positionMove(r.prevPosition, r.position))).toEqual([{ better: true, text: '8.4 → 3' }, { better: null, text: 'new → 7' }])
    expect(G.positionMove(moved.lost[0].prevPosition, moved.lost[0].position)).toEqual({ better: null, text: '5 → –' })
    expect(G.positionMove(3, 7.46)).toEqual({ better: false, text: '3 → 7.5' })
    // Under a twentieth of a place is no move.
    expect(G.positionMove(4, 4.04)?.better).toBeNull()
    expect(G.positionMove(null, null)).toBeNull()
  })

  it('copies queries a spreadsheet won’t run as formulas', () => {
    expect(G.sheetSafe('=HYPERLINK("https://evil.example","shoes")')).toBe('\'=HYPERLINK("https://evil.example","shoes")')
    for (const q of ['+31 shoes', '-site:x.com shoes', '@home', '\tshoes', '\rshoes']) expect(G.sheetSafe(q)).toBe(`'${q}`)
    expect(G.sheetSafe('shoes = boots')).toBe('shoes = boots')
    expect(G.sheetSafe('')).toBe('')
    expect(G.sheetSafe(null)).toBe('')
  })

  it('keeps the numbers on screen when a refresh fails, and says why', async () => {
    const shown = { totals: { clicks: 10 } }
    const down = new G.GoogleError('Google isn’t answering right now.', { code: 'unavailable' })
    const failing = async () => {
      throw down
    }
    expect(await G.refreshOrKeep(shown, failing)).toEqual({ value: shown, error: down })
    expect(await G.refreshOrKeep(shown, async () => ({ totals: { clicks: 12 } }))).toEqual({ value: { totals: { clicks: 12 } }, error: null })
    // Nothing on screen yet: the failure is the page's to show.
    await expect(G.refreshOrKeep(null, failing)).rejects.toBe(down)
  })

  it('finds searches new this week as OpenSEO does', () => {
    const recent = [row(['new shoes'], 1, 40, 9), row(['boots'], 3, 200, 4), row(['rare'], 0, 9, 30), row(['site:example.com'], 0, 50, 1), row(['red shoes'], 2, 120, 6)]
    expect(G.newQueries(recent, [row(['boots'], 9, 900, 3)])).toEqual([{ query: 'red shoes', clicks: 2, impressions: 120 }, { query: 'new shoes', clicks: 1, impressions: 40 }])
  })
})

describe('the dashboard’s Search Console card', () => {
  type Body = { startDate: string; endDate: string; dimensions: string[]; rowLimit: number; dataState: string; dimensionFilterGroups?: Array<{ filters: Array<{ expression: string }> }> }
  /** Atelier answering Search Console from rows(body); the calls it got. */
  function answer(rows: (body: Body) => Row[]) {
    const calls: Body[] = []
    ;(globalThis as { atelier?: unknown }).atelier = {
      fetch: async (_url: string, init: { body: string }) => {
        const body = JSON.parse(init.body) as Body
        calls.push(body)
        return { status: 200, body: JSON.stringify({ rows: rows(body) }), headers: {} }
      },
    }
    return calls
  }
  afterEach(() => {
    delete (globalThis as { atelier?: unknown }).atelier
    records.clear()
  })
  const bind = () => records.set('google-binding|p1', { id: 'p1', projectId: 'p1', gsc: { siteUrl: 'sc-domain:example.com', account: 'aaaaaaaaaaaaaaaa' }, ga4: null, snapshot: null, ga4Snapshot: null })

  it('compares the range picked with the same-length period before', async () => {
    bind()
    const range = G.resolveDateRange({ dateRange: 'last_7_days' })
    const prev = G.previousPeriod(range.startDate, range.endDate)
    const calls = answer((b) => (b.startDate === range.startDate ? [row([range.endDate], 4, 100, 3)] : [row([prev.endDate], 2, 100, 5)]))
    const s = await G.periodTotals('p1', 'last_7_days')
    expect(calls.map((b) => [b.startDate, b.endDate])).toEqual([[range.startDate, range.endDate], [prev.startDate, prev.endDate]])
    expect(s).toMatchObject({ siteUrl: 'sc-domain:example.com', ...range, prevStartDate: prev.startDate, prevEndDate: prev.endDate, totals: { clicks: 4, ctr: 0.04, position: 3 }, prevTotals: { clicks: 2, position: 5 } })
    expect(s.daily).toEqual([0, 0, 0, 0, 0, 0, 4])
    // 28 days is the dashboard's snapshot, kept on the binding.
    await G.refreshSnapshot('p1')
    const month = G.resolveDateRange({ dateRange: 'last_28_days' })
    expect((await G.getBinding('p1')).snapshot).toMatchObject({ ...month, prevStartDate: G.previousPeriod(month.startDate, month.endDate).startDate, daily: expect.any(Array) })
  })

  it('checks each new query alone when the four weeks before fill a page', async () => {
    bind()
    const week = G.resolveDateRange({ dateRange: 'last_7_days' })
    const full = Array.from({ length: 25_000 }, (_, i) => row([`old ${i}`], 1, 20, 9))
    const calls = answer((b) => {
      if (b.startDate === week.startDate) return [row(['fresh'], 2, 80, 6), row(['quiet'], 0, 30, 15)]
      // Past the page, "quiet" had impressions in the four weeks after all.
      if (b.dimensionFilterGroups) return b.dimensionFilterGroups[0]?.filters[0]?.expression === 'quiet' ? [row(['quiet'], 0, 3, 40)] : []
      return full
    })
    expect(await G.emergingQueries('p1')).toEqual({ rows: [{ query: 'fresh', clicks: 2, impressions: 80 }], hasData: true })
    const baseline = calls.find((b) => b.startDate !== week.startDate)
    expect(baseline).toMatchObject({ startDate: G.shiftDate(week.startDate, -28), endDate: G.shiftDate(week.startDate, -1), rowLimit: 25_000, dataState: 'final' })
    // Kept for a day, as OpenSEO keeps it: asking again doesn't ask Google.
    const asked = calls.length
    expect((await G.emergingQueries('p1')).rows).toHaveLength(1)
    expect(calls).toHaveLength(asked)
  })
})

describe('Google errors', () => {
  const body = (reason: string, message = '') => JSON.stringify({ error: { message, details: [{ reason, metadata: { activationUrl: 'https://console.developers.google.com/apis/api/searchconsole.googleapis.com/overview?project=1' } }] } })
  it('tells an ended sign-in, an API turned off and a missing permission apart', () => {
    expect(G.googleError(401, '', 'gsc').code).toBe('signed_out')
    const off = G.googleError(403, body('SERVICE_DISABLED'), 'gsc')
    expect(off.code).toBe('api_disabled')
    expect(off.link).toMatch(/^https:\/\/console\.developers\.google\.com\//)
    expect(G.googleError(403, body('ACCESS_TOKEN_SCOPE_INSUFFICIENT'), 'ga4data').code).toBe('scope')
    expect(G.googleError(403, body('PERMISSION_DENIED'), 'gsc').code).toBe('no_access')
    expect(G.googleError(429, '', 'ga4data', '30')).toMatchObject({ code: 'rate_limited', retryAfter: 30 })
  })
})

describe('Inspection and IndexNow', () => {
  it('flags a canonical Google chose over the declared one', () => {
    const r = G.inspectionRow({ url: 'https://a.com/x', result: { indexStatusResult: { verdict: 'NEUTRAL', googleCanonical: 'https://a.com/y', userCanonical: 'https://a.com/x' }, inspectionResultLink: 'https://evil.example/' } })
    expect(r).toMatchObject({ verdict: 'NEUTRAL', canonicalMismatch: true, link: null })
  })

  it('explains key-file problems and IndexNow answers', () => {
    expect(G.keyFileProblem('found', 'a.com')).toBeNull()
    expect(G.keyFileProblem('missing', 'a.com')).toMatch(/a\.com/)
    expect(G.describeIndexNow(202, 3, 'a.com').status).toBe('submitted')
    expect(G.describeIndexNow(422, 3, 'a.com').status).toBe('failed')
    expect(G.describeIndexNow(undefined, 3, 'a.com').status).toBe('failed')
  })
})

describe('Google Analytics reports', () => {
  it('builds OpenSEO’s report requests', () => {
    const base = { startDate: '2026-04-01', endDate: '2026-04-28' }
    const landing = A.buildReportRequest({ ...base, kind: 'landing_pages', channel: 'organic_search' })
    expect(landing.dimensions.map((d: { name: string }) => d.name)).toEqual(['hostName', 'landingPage'])
    expect(landing.dimensionFilter.filter.stringFilter.value).toBe('Organic Search')
    const search = A.buildReportRequest({ ...base, kind: 'site_search', channel: 'organic_search' })
    expect(search.dimensionFilter.andGroup.expressions).toHaveLength(2)
    expect(A.buildReportRequest({ ...base, kind: 'key_events' }).metricFilter.filter.fieldName).toBe('keyEvents')
    expect(A.buildReportRequest({ ...base, kind: 'traffic_acquisition', acquisitionBreakdown: 'source_medium' }).dimensions[0].name).toBe('sessionSourceMedium')
    expect(A.buildReportRequest({ ...base, kind: 'ecommerce_performance', ecommerceBreakdown: 'landing_page', ecommerceOnlyWithTransactions: true }).metricFilter.filter.fieldName).toBe('transactions')
    expect(() => A.buildReportRequest({ ...base, kind: 'nope' })).toThrow()
  })

  it('offers comparison only where rows line up', () => {
    expect(A.supportsComparison({ kind: 'key_events' })).toBe(true)
    expect(A.supportsComparison({ kind: 'key_events', breakdown: 'event_and_landing_page' })).toBe(false)
    expect(A.supportsComparison({ kind: 'audience_breakdown', audienceBreakdown: 'country' })).toBe(false)
    expect(A.supportsComparison({ kind: 'traffic_acquisition' })).toBe(true)
  })

  it('reads restricted metrics as null and a headerless answer as empty', () => {
    const req = A.buildReportRequest({ kind: 'key_events', startDate: '2026-04-01', endDate: '2026-04-02' })
    expect(A.normalizeReport({}, req).rows).toEqual([])
    const res = { dimensionHeaders: [{ name: 'eventName' }], metricHeaders: [{ name: 'keyEvents' }, { name: 'totalUsers' }], rows: [{ dimensionValues: [{ value: 'purchase' }], metricValues: [{ value: '4' }, { value: '' }] }], rowCount: 1, metadata: { schemaRestrictionResponse: { activeMetricRestrictions: [{ metricName: 'totalUsers' }] } } }
    const out = A.normalizeReport(res, req)
    expect(out.rows).toEqual([{ eventName: 'purchase', keyEvents: 4, totalUsers: null }])
    expect(out.reportMetadata.hasLimitedData).toBe(true)
    expect(() => A.normalizeReport({ ...res, metricHeaders: [{ name: 'other' }, { name: 'totalUsers' }] }, req)).toThrow()
  })

  it('clamps an end past the last complete day in the property’s time zone', () => {
    const now = new Date('2026-05-28T12:00:00Z')
    expect(A.resolveGa4DateRange({}, 'Europe/Amsterdam', now)).toEqual({ startDate: '2026-04-30', endDate: '2026-05-27', warnings: [] })
    expect(A.resolveGa4DateRange({ startDate: '2026-05-01', endDate: '2026-06-30' }, 'UTC', now)).toEqual({ startDate: '2026-05-01', endDate: '2026-05-27', warnings: ['end_date_clamped'] })
    expect(() => A.resolveGa4DateRange({ startDate: '2026-05-01' }, 'UTC', now)).toThrow()
  })

  it('checks attribution only on complete data', () => {
    const rows = [{ sessionSourceMedium: '(not set)', sessions: 10 }, { sessionSourceMedium: 'google / organic', sessions: 80 }, { sessionSourceMedium: 'Google / organic', sessions: 5 }, { sessionSourceMedium: 'localhost:3000 / referral', sessions: 5 }]
    const meta = { hasLimitedData: false }
    const codes = A.attributionDiagnostics({ rows, totalRowCount: 4, reportMetadata: meta }).map((d: { code: string }) => d.code)
    expect(codes).toEqual(['attribution_not_set_share_high', 'internal_referral_traffic_detected', 'source_medium_case_variants_detected'])
    expect(A.attributionDiagnostics({ rows, totalRowCount: 5, reportMetadata: meta })).toEqual([])
    expect(A.isInternalHost('192.168.1.4 / referral')).toBe(true)
    expect(A.isInternalHost('example.com / referral')).toBe(false)
  })

  it('warns on a sharp fall in key events', () => {
    expect(A.keyEventDiagnostics({ keyEvents: 4 }, { keyEvents: 10 }, false)).toHaveLength(1)
    expect(A.keyEventDiagnostics({ keyEvents: 1 }, { keyEvents: 4 }, false)).toHaveLength(0)
    expect(A.keyEventDiagnostics({ keyEvents: 1 }, { keyEvents: 10 }, true)).toHaveLength(0)
  })
})

describe('Search opportunities', () => {
  // Page a beats b on demand, value and reach, so it scores 100 and b 0; c has no Analytics row and /top ranks too high to count.
  it('joins Search Console pages with landing pages and scores the matched ones', () => {
    const gsc = [row(['https://ex.com/a'], 5, 1000, 8), row(['https://ex.com/b/'], 1, 50, 15), row(['https://ex.com/c'], 0, 30, 12), row(['https://ex.com/top'], 50, 900, 2)]
    const ga4 = [{ hostName: 'ex.com', landingPage: '/a', sessions: 10, keyEvents: 2, sessionKeyEventRate: 0.2, engagementRate: 0.5 }, { hostName: 'ex.com', landingPage: '/b', sessions: 4, keyEvents: 0, sessionKeyEventRate: 0, engagementRate: 0.4 }, { hostName: 'ex.com', landingPage: '(not set)' }]
    const out = A.scoreOpportunities(gsc, ga4)
    expect(out.candidates.map((c: { page: string; score: number | null }) => [c.page, c.score])).toEqual([['https://ex.com/a', 100], ['https://ex.com/b/', 0], ['https://ex.com/c', null]])
    expect(out.matched).toBe(2)
    expect(out.unmatchedGa4Rows).toBe(1)
    expect(A.normalizePageKey('https://Ex.com:443/a/')).toBe('ex.com/a')
    expect(A.percentileRanks([3])).toEqual([1])
  })
})

describe('the seo-google service', () => {
  const methods = JSON.parse(readFileSync(join(__dirname, '..', 'src', 'firstParty', 'featured', 'seo', 'svc', 'google.methods.json'), 'utf8')) as Record<string, { description: string; input: object; timeout?: number }>
  it('stays within the limits Atelier sets for a service', () => {
    expect(Object.keys(methods).length).toBeLessThanOrEqual(30)
    for (const [name, m] of Object.entries(methods)) {
      expect(name).toMatch(/^[a-z][A-Za-z0-9_]{0,31}$/)
      expect(m.description.length).toBeLessThanOrEqual(500)
      expect(JSON.stringify(m.input).length).toBeLessThanOrEqual(8000)
      expect(m.timeout ?? 30).toBeLessThanOrEqual(300)
    }
  })
})

describe('several Google accounts', () => {
  type Account = { id: string; user: string | null; signedIn: boolean }
  const ANA: Account = { id: 'aaaaaaaaaaaaaaaa', user: 'ana@agency.example', signedIn: true }
  const BO: Account = { id: 'bbbbbbbbbbbbbbbb', user: 'bo@client.example', signedIn: true }
  /** Atelier's bridge as the pack sees it: the accounts, and atelier.fetch answering per account. */
  function bridge(accounts: Account[] | null, answer: (url: string, account?: string) => { status: number; body: string }) {
    const calls: Array<{ url: string; account?: string }> = []
    const google = accounts ? { signedIn: accounts.some((a) => a.signedIn), user: accounts[0]?.user ?? null, accounts } : { signedIn: true, user: 'ana@agency.example' }
    ;(globalThis as { atelier?: unknown }).atelier = {
      auth: { status: async () => ({ google }) },
      fetch: async (url: string, init: { account?: string }) => {
        calls.push({ url, account: init.account })
        return { ...answer(url, init.account), headers: {} }
      },
    }
    return calls
  }
  afterEach(() => {
    delete (globalThis as { atelier?: unknown }).atelier
  })
  const sites = (...urls: string[]) => ({ status: 200, body: JSON.stringify({ siteEntry: urls.map((siteUrl) => ({ siteUrl, permissionLevel: 'siteOwner' })) }) })

  it('lists every account, and one account from an Atelier that keeps only one', async () => {
    bridge([ANA, { ...BO, signedIn: false }], () => sites())
    expect((await G.googleStatus()).accounts).toEqual([ANA, { ...BO, signedIn: false }])
    bridge(null, () => sites())
    expect((await G.googleStatus()).accounts).toEqual([{ id: '', user: 'ana@agency.example', signedIn: true }])
    expect(G.accountName({ user: null }, 1)).toBe('Google account 2')
  })

  it('asks Google as the account named, through Atelier, which sends that account’s token', async () => {
    const calls = bridge([ANA, BO], (_url, account) => (account === BO.id ? sites('sc-domain:client.example') : sites('sc-domain:agency.example')))
    expect((await G.listSites(BO.id)).map((s: { siteUrl: string }) => s.siteUrl)).toEqual(['sc-domain:client.example'])
    expect(calls.at(-1)).toEqual({ url: 'https://www.googleapis.com/webmasters/v3/sites', account: BO.id })
    await A.listProperties(BO.id).catch(() => null)
    expect(calls.at(-1)?.account).toBe(BO.id)
  })

  it('finds which account has a site, skipping ones whose sign-in ended or that fail', async () => {
    bridge([{ ...ANA, signedIn: false }, { ...BO, id: 'cccccccccccccccc' }, BO], (_url, account) => (account === BO.id ? sites('sc-domain:client.example') : { status: 403, body: '{}' }))
    const found = await G.findIn(undefined, G.listSites, (s: { siteUrl: string }) => s.siteUrl === 'sc-domain:client.example')
    expect(found?.account.id).toBe(BO.id)
    // An account named but failing says why, instead of moving on to another.
    await expect(G.findIn('cccccccccccccccc', G.listSites, () => true)).rejects.toMatchObject({ code: 'no_access' })
    expect(await G.findIn('dddddddddddddddd', G.listSites, () => true)).toBeNull()
  })

  it('says when the account a project used is signed out, apart from an ended sign-in', async () => {
    bridge([ANA], () => ({ status: 401, body: '{}' }))
    await expect(G.google('https://www.googleapis.com/webmasters/v3/sites', { account: BO.id })).rejects.toMatchObject({ code: 'gone' })
    await expect(G.google('https://www.googleapis.com/webmasters/v3/sites', { account: ANA.id })).rejects.toMatchObject({ code: 'signed_out' })
  })
})

describe('the Google pages in Dutch', () => {
  const GOOGLE = join(__dirname, '..', 'src', 'firstParty', 'featured', 'seo', 'app', 'features', 'google')
  it('has Dutch for every literal t() text', () => {
    const nl = JSON.parse(readFileSync(join(GOOGLE, 'nl.json'), 'utf8')) as Record<string, string>
    const shared = JSON.parse(readFileSync(join(GOOGLE, '..', '..', 'core', 'nl.json'), 'utf8')) as Record<string, string>
    const missing: string[] = []
    const names = ['Analytics', 'Search Console'] // product names, the same in Dutch
    for (const file of ['analytics.js', 'connect.js', 'ga4.js', 'indexnow-ui.js', 'inspect.js', 'logic.js', 'search-console.js']) {
      for (const m of readFileSync(join(GOOGLE, file), 'utf8').matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)) {
        const text = (m[1] ?? '').replace(/\\'/g, "'")
        if (typeof nl[text] !== 'string' && !names.includes(text) && typeof shared[text] !== 'string') missing.push(`${file}: ${text}`)
      }
    }
    expect(missing).toEqual([])
  })
})
