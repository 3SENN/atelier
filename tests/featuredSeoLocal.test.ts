/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error: a plain browser module from a first-party pack, without type declarations.
import * as L from '../src/firstParty/featured/seo/app/features/local/logic.js'
// @ts-expect-error: as above.
import * as M from '../src/firstParty/featured/seo/app/features/local/map.js'

// The SEO pack's local SEO area: the pure rules ported from OpenSEO (grids, zoom, coordinates, ranks, Maps rows,
// profiles, reviews), tested without a browser, IndexedDB or a paid call; and the service's method list.

const LOCAL = join(__dirname, '..', 'src', 'firstParty', 'featured', 'seo')
type Point = { row: number; col: number; latitude: number; longitude: number; status?: string; rank?: number | null; results?: unknown[] }

describe('the grid', () => {
  it('lays points out north to south and west to east around the centre, spacing apart', () => {
    const pts: Point[] = L.buildGrid({ latitude: 52, longitude: 5 }, 3, 2)
    expect(pts).toHaveLength(9)
    expect(pts[4]).toMatchObject({ row: 1, col: 1, latitude: 52, longitude: 5 })
    expect(pts[0]?.latitude).toBeGreaterThan(52)
    expect(pts[0]?.longitude).toBeLessThan(5)
    expect(L.distanceKm(pts[3], pts[4])).toBeCloseTo(2, 1)
    expect(L.distanceKm(pts[1], pts[4])).toBeCloseTo(2, 1)
  })

  it('refuses grids it cannot search', () => {
    expect(() => L.checkGrid({ latitude: 52, longitude: 5 }, 4, 2)).toThrow()
    expect(() => L.checkGrid({ latitude: 52, longitude: 5 }, 3, 20)).toThrow()
    expect(() => L.checkGrid({ latitude: 84.99, longitude: 5 }, 7, 10)).toThrow()
    expect(() => L.checkGrid({ latitude: 52, longitude: 5 }, 7, 10)).not.toThrow()
  })

  it('names OpenSEO’s areas, and searches each point at a zoom that fits the spacing', () => {
    expect(L.areaOf({ gridSize: 5, spacingKm: 2 })).toBe('city')
    expect(L.areaOf({ gridSize: 5, spacingKm: 3 })).toBeNull()
    expect(L.gridZoom(2, 52)).toBeGreaterThan(L.gridZoom(5, 52))
    expect(L.gridZoom(0.25, 0)).toBeLessThanOrEqual(18)
    expect(L.serpCoordinate({ latitude: 52.123456789, longitude: 5.1, zoom: 30 })).toBe('52.1234568,5.1,18z')
    expect(L.businessCoordinate({ latitude: 52, longitude: 5, radiusKm: 0.01 })).toBe('52,5,200')
  })

  it('writes distances in miles for the US and the UK, kilometres elsewhere', () => {
    expect(L.defaultUnit({ locationCode: 2840 })).toBe('mi')
    expect(L.defaultUnit({ locationCode: 2528 })).toBe('km')
    expect(L.formatDistance(1.609344, 'mi')).toMatch(/^1 mi$/)
    expect(L.directionFrom({ latitude: 52, longitude: 5 }, { latitude: 52, longitude: 5 }, 'km')).toBe('At the centre')
  })
})

describe('ranks', () => {
  const p = (row: number, col: number, rank: number | null, status = 'completed'): Point => ({ row, col, latitude: 0, longitude: 0, rank, status })

  it('counts not found as 21 in the average position, and failed points nowhere', () => {
    const s = L.summarize([p(0, 0, 1), p(0, 1, null), p(0, 2, 3), p(1, 0, null, 'failed'), p(1, 1, null, 'pending')])
    expect(s).toMatchObject({ total: 5, completed: 3, failed: 1, pending: 1, found: 2, top3: 2, averageRank: 2, averageTotalRank: 8.3, top3Percent: 67 })
  })

  it('compares two scans of one grid point by point, better is positive', () => {
    const out = L.compareScans([p(0, 0, 2), p(0, 1, null)], [p(0, 0, 5), p(0, 1, 4)])
    expect(out[0]).toMatchObject({ before: 5, change: 3 })
    expect(out[1]).toMatchObject({ before: 4, change: -17 })
  })

  it('colours ranks on OpenSEO’s scale', () => {
    expect(L.heat(1).fill).toBe('#3F9D4E')
    expect(L.heat(20).fill).toBe('#A31515')
    expect(L.heat(null)).toBe(L.NOT_FOUND)
  })
})

describe('a business’s checks', () => {
  type Scan = { id: string; keyword: string; checkId: string | null; status: string; summary: { completed: number; failed?: number } | null; at: number }
  const scan = (id: string, keyword: string, checkId: string, status: string, completed: number, at: number, failed = 0): Scan => ({ id, keyword, checkId, status, summary: { completed, failed }, at })
  // Newest first, as the page lists them: check c2 failed for pizza, so pizza's map shows c1.
  const pizzaOld = scan('a1', 'pizza', 'c1', 'completed', 9, 1000)
  const pizzaFailed = scan('a2', 'pizza', 'c2', 'failed', 0, 3000, 9)
  const scans = [
    scan('w1', 'fries', 'c3', 'running', 0, 4000),
    scan('r1', 'wraps', 'c3', 'running', 2, 4000),
    pizzaFailed,
    scan('b2', 'pasta', 'c2', 'completed', 9, 3000),
    scan('s2', 'salad', 'c2', 'partial', 5, 3000, 4),
    scan('f2', 'soup', 'c2', 'failed', 0, 3000, 9),
    pizzaOld,
  ]

  it('estimates how long a check takes: a minute in DataForSEO’s queue, then waves of six', () => {
    const e = L.checkEstimate({ gridSize: 3 }, 3)
    expect(e).toMatchObject({ keywords: 3, points: 9, searches: 27, seconds: 75 })
    expect(L.takes(e)).toBe('Usually takes about 2 minutes.')
    expect(L.takes(L.checkEstimate({ gridSize: 7 }, 20))).toBe('Usually takes about 10 minutes.')
  })

  it('notes by each keyword what the map’s date doesn’t say, as OpenSEO does', () => {
    const note = (k: string) => L.keywordNote(scans, k)
    expect(note('fries')).toMatchObject({ text: 'Waiting', bad: false })
    expect(note('wraps')).toMatchObject({ text: 'Checking' })
    expect(note('salad')).toMatchObject({ text: 'Partial' })
    expect(note('soup')).toMatchObject({ text: 'Failed', bad: true })
    expect(note('kebab')).toEqual({ text: 'Not checked' })
    // The newest results are check c3's (wraps); pasta's come from c2, pizza's from c1.
    expect(note('pizza')?.title).toMatch(/^Latest results for this keyword: /)
    expect(L.keywordNote(scans.slice(2), 'pasta')).toBeNull()
    expect(L.keywordNote([], 'pizza')).toBeNull()
  })

  it('says when the newest check failed and the map shows an older one', () => {
    expect(L.failedNewest([pizzaFailed, pizzaOld], pizzaOld)).toBe(pizzaFailed)
    expect(L.failedNewest([pizzaFailed], pizzaFailed)).toBeNull()
    expect(L.failedNewest([pizzaOld], pizzaOld)).toBeNull()
  })

  it('names the area of a grid that matches one, for the business list', () => {
    expect(L.AREAS[L.areaOf({ gridSize: 3, spacingKm: 2 })]?.name).toBe('Town')
    expect(L.AREAS[L.areaOf({ gridSize: 5, spacingKm: 2 })]?.name).toBe('City')
  })
})

describe('reading DataForSEO', () => {
  const rows = L.parseLocalRows([
    { type: 'maps_paid_item', title: 'Ad Co', cid: '1' },
    { type: 'maps_search', title: 'Joe’s Pizza', cid: '22', place_id: 'ChIJjoe', rating: { value: 4.6, votes_count: 120 }, latitude: 52.1, longitude: 5.1, is_claimed: true },
    { type: 'maps_search', title: 'Pizza Hub', cid: '33' },
    { title: '' },
  ])

  it('ranks unpaid listings only', () => {
    expect(rows.map((r: { rank: number | null }) => r.rank)).toEqual([null, 1, 2])
    expect(rows[1]).toMatchObject({ cid: '22', placeId: 'ChIJjoe', rating: 4.6, reviews: 120, claimed: true })
  })

  it('finds the target by cid or place ID, and by name only without either', () => {
    expect(L.matchTarget(rows, { cid: 33 })?.title).toBe('Pizza Hub')
    expect(L.matchTarget(rows, { placeId: 'ChIJjoe' })?.rank).toBe(1)
    expect(L.matchTarget(rows, { name: 'hub' })?.rank).toBe(2)
    expect(L.matchTarget(rows, { cid: '99', name: 'hub' })).toBeNull()
  })

  it('reads a Maps link, a CID, a place ID or a coordinate', () => {
    expect(L.parseBusinessRef('https://maps.google.com/?cid=1234567890123')).toEqual({ cid: '1234567890123' })
    expect(L.parseBusinessRef('ChIJN1t_tDeuEmsRUsoyG83frY4')).toEqual({ placeId: 'ChIJN1t_tDeuEmsRUsoyG83frY4' })
    expect(L.parseBusinessRef('https://www.google.com/maps/@52.0907,5.1214,15z')).toEqual({ latitude: 52.0907, longitude: 5.1214 })
    expect(L.parseBusinessRef('Joe’s Pizza')).toBeNull()
    expect(L.identifierKeyword({ placeId: 'abc' })).toBe('place_id:abc')
  })

  it('reads a profile and says what it lacks, claim and category weighing most', () => {
    const profile = L.parseProfile({ title: 'Joe', category: 'Pizza', is_claimed: false, rating: { value: 4.2, votes_count: 30 }, total_photos: 3, work_time: { work_hours: { timetable: { monday: [{ open: { hour: 9, minute: 0 }, close: { hour: 17, minute: 30 } }] } } } })
    expect(profile.hours.monday).toEqual(['09:00–17:30'])
    expect(profile.hours.sunday).toEqual([])
    const checks = L.profileChecks(profile, { domain: 'joe.com' })
    expect(checks.find((c: { id: string }) => c.id === 'claimed')).toMatchObject({ ok: false, weight: 3 })
    expect(L.completeness(checks)).toBeGreaterThan(0)
    expect(L.completeness(checks)).toBeLessThan(100)
  })

  it('reads review times and counts replies, and finds the words customers repeat', () => {
    expect(L.parseTime('2024-05-01 10:20:30 +00:00')).toBe(Date.UTC(2024, 4, 1, 10, 20, 30))
    const now = Date.UTC(2024, 5, 1)
    const reviews = [
      L.parseReview({ review_id: 'a', rating: { value: 5 }, review_text: 'Great crispy crust, friendly staff', timestamp: '2024-05-25 10:00:00 +00:00', owner_answer: 'Thanks!', owner_timestamp: '2024-05-27 10:00:00 +00:00' }, 'b1'),
      L.parseReview({ review_id: 'b', rating: { value: 2 }, review_text: 'Crispy crust but slow delivery', timestamp: '2024-03-01 10:00:00 +00:00' }, 'b1'),
    ]
    const s = L.reviewStats(reviews, now)
    expect(s).toMatchObject({ count: 2, average: 3.5, last30: 1, responseRate: 0.5, medianReplyDays: 2, unansweredLow: 1 })
    expect(L.reviewKeywords(reviews)[0]).toEqual({ term: 'crispy crust', count: 2 })
  })
})

describe('head to head', () => {
  // Joe (cid 1) against Rival (cid 2), #1 at two points; Other (cid 3) is in the top 3 more often but never first.
  const row = (rank: number, cid: string, title: string, extra = {}) => ({ rank, cid, title, ...extra })
  const rival = row(1, '2', 'Rival', { rating: 4.2, reviews: 100, category: 'Pizza', latitude: 52.01, longitude: 5 })
  const [a, b, c, d] = L.buildGrid({ latitude: 52, longitude: 5 }, 3, 1)
  const points = [
    { ...a, status: 'completed', results: [rival, row(2, '3', 'Other'), row(3, '1', 'Joe', { rating: 4.5, reviews: 30, category: 'Pizza' })] },
    { ...b, status: 'completed', results: [row(1, '1', 'Joe'), row(2, '3', 'Other')] },
    { ...c, status: 'completed', results: [{ ...rival }, row(2, '3', 'Other')] },
    { ...d, status: 'failed', results: [] },
  ]
  const us = { cid: '1', name: 'Joe' }

  it('compares with the business taking the most points first, never with the business itself', () => {
    const rivals = L.rivalsOf(points, us)
    expect(rivals.map((r: { title: string }) => r.title)).toEqual(['Rival', 'Other'])
    expect(rivals[0]).toMatchObject({ wins: 2, latitude: 52.01, longitude: 5 })
    expect(L.matchTarget([{ title: 'Pizza Hub', cid: null }], { title: 'pizza hub' })?.title).toBe('Pizza Hub')
  })

  it('says point by point who is higher, counting not found as 21, and how far each storefront is', () => {
    const hh = L.headToHead(points, us, L.rivalsOf(points, us)[0], { latitude: 52, longitude: 5 })
    expect(hh.rows.map((r: { mine: number | null; theirs: number | null; ahead: number }) => [r.mine, r.theirs, r.ahead])).toEqual([[3, 1, -1], [1, null, 1], [null, 1, -1]])
    expect(hh).toMatchObject({ ahead: 1, behind: 2, mine: { found: 2, averageTotalRank: 8.3 }, theirs: { found: 2, averageTotalRank: 7.7 } })
    expect(hh.rows[0]?.toMe).toBeCloseTo(1.41, 1)
    // The point north of the storefront is nearer the rival's, yet Joe is higher there.
    expect(hh.rows[1]?.toThem).toBeLessThan(hh.rows[1]?.toMe)
    expect(L.headToHead(points, us, rival).rows[0]?.toMe).toBeNull()
  })

  it('marks the better value side by side, the saved profile before the Maps row', () => {
    const hh = L.headToHead(points, us, rival)
    const profile = { category: 'Pizza', rating: 4.8, reviews: 40, photos: 12, categories: ['Delivery'], attributes: { service: ['dine_in', 'takeout'] }, claimed: true }
    const rows = Object.fromEntries(L.sideBySide(points, hh, [us, { profile }], [rival, null]).map((s: { label: string }) => [s.label, s]))
    expect(rows['Ranks higher at']).toMatchObject({ mine: 1, theirs: 2, better: 2 })
    expect(rows['Average position']).toMatchObject({ mine: 8.3, theirs: 7.7, better: 2 })
    expect(rows.Rating).toMatchObject({ mine: 4.8, theirs: 4.2, better: 1 })
    expect(rows.Reviews).toMatchObject({ mine: 40, theirs: 100, better: 2 })
    expect(rows.Category).toMatchObject({ mine: 'Pizza', theirs: 'Pizza', better: 0 })
    expect(rows['Claimed by the owner']).toMatchObject({ mine: true, theirs: null, better: 0 })
    expect(rows.Attributes?.mine).toBe(2)
    expect(rows['Profile complete']?.suffix).toBe('%')
    expect(rows['Profile complete']?.theirs).toBeNull()
  })
})

describe('the map', () => {
  it('shows OpenStreetMap tiles only when the server sends real, cached ones', () => {
    expect(M.realTile(new Response('', { headers: { 'cache-control': 'max-age=87877, stale-while-revalidate=604800' } }))).toBe(true)
    // What tile.openstreetmap.org answers a browser that sends no Referer: an "Access blocked" picture, 200 but uncached.
    expect(M.realTile(new Response('', { headers: { 'cache-control': 'no-cache' } }))).toBe(false)
    expect(M.realTile(new Response('', { status: 403, headers: { 'cache-control': 'max-age=60' } }))).toBe(false)
  })

  it('projects and unprojects Web Mercator, and fits points in a box', () => {
    const at = M.project(52.37, 4.9, 12)
    const back = M.unproject(at.x, at.y, 12)
    expect(back.lat).toBeCloseTo(52.37, 6)
    expect(back.lng).toBeCloseTo(4.9, 6)
    const v = M.fitView([{ lat: 52, lng: 5 }, { lat: 52.1, lng: 5.1 }], 600, 400)
    expect(v.lat).toBeCloseTo(52.05, 1)
    expect(v.zoom).toBeGreaterThan(8)
    expect(v.zoom).toBeLessThanOrEqual(16)
  })
})

describe('the seo-local service', () => {
  const methods = JSON.parse(readFileSync(join(LOCAL, 'svc', 'local.methods.json'), 'utf8'))
  const code = readFileSync(join(LOCAL, 'svc', 'local.js'), 'utf8')

  it('keeps OpenSEO’s tool names, and exports every method it lists', () => {
    for (const name of ['get_local_serp_results', 'search_local_businesses', 'list_business_categories', 'get_business_profile', 'get_business_reviews', 'get_business_updates', 'get_google_business_questions', 'get_local_rank_grid']) expect(methods[name]).toBeDefined()
    for (const name of Object.keys(methods)) expect(code).toContain(`export async function ${name}(`)
  })

  it('stays inside the limits for methods', () => {
    expect(Object.keys(methods).length).toBeLessThanOrEqual(30)
    for (const [name, m] of Object.entries(methods) as [string, { description: string; input: { additionalProperties: boolean }; timeout?: number }][]) {
      expect(name.length).toBeLessThanOrEqual(32)
      expect(m.description.length).toBeLessThanOrEqual(500)
      expect(m.input.additionalProperties).toBe(false)
      expect(JSON.stringify(m.input).length).toBeLessThanOrEqual(8000)
      expect(m.timeout ?? 30).toBeLessThanOrEqual(300)
    }
  })

  it('keeps the page’s Dutch words as data, none of them empty', () => {
    const nl = JSON.parse(readFileSync(join(LOCAL, 'app', 'features', 'local', 'nl.json'), 'utf8'))
    expect(Object.keys(nl).length).toBeGreaterThan(150)
    for (const [en, text] of Object.entries(nl)) expect(text, en).not.toBe('')
  })
})
