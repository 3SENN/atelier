/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The SEO pack's DataForSEO client sends a call again only when that can't
// bill the person twice: a paid call that ran out of time or met a server
// error may already have been charged.

type Answer = { status?: number; body?: unknown; fail?: string }
let answers: Answer[] = []
const sent: string[] = []

beforeAll(() => {
  vi.stubGlobal('atelier', { secrets: { status: async () => ({ DATAFORSEO_KEY: true }) } })
  vi.stubGlobal('fetch', async (url: string, init: { method: string }) => {
    sent.push(`${init.method} ${url}`)
    const next = answers.shift() ?? { status: 200, body: { status_code: 20000, cost: 0, tasks: [] } }
    if (next.fail) throw new DOMException('gave up', next.fail)
    return new Response(JSON.stringify(next.body ?? {}), { status: next.status ?? 200 })
  })
})

afterEach(() => {
  answers = []
  sent.length = 0
})

// @ts-expect-error: a plain browser module from a first-party pack, without type declarations.
const dfs = () => import('../src/firstParty/featured/seo/app/core/dfs.js')
const ok = (cost = 0) => ({ status: 200, body: { status_code: 20000, cost, tasks: [{ status_code: 20000, cost, result: [{ ok: true }] }] } })

describe('the DataForSEO client', () => {
  it('never sends a paid call again after it ran out of time', async () => {
    const { post } = await dfs()
    answers = [{ fail: 'TimeoutError' }, ok()]
    await expect(post('serp/google/organic/live/advanced', [{ keyword: 'x' }])).rejects.toThrow()
    expect(sent).toHaveLength(1)
  })

  it('never sends a paid call again after a server error', async () => {
    const { post } = await dfs()
    answers = [{ status: 502, body: {} }, ok()]
    await expect(post('ai_optimization/perplexity/llm_responses/live', [{ user_prompt: 'x' }])).rejects.toThrow()
    expect(sent).toHaveLength(1)
  })

  it('sends a call again that DataForSEO refused as too many', async () => {
    const { post } = await dfs()
    answers = [{ status: 429, body: {} }, ok()]
    const res = await post('dataforseo_labs/google/keyword_ideas/live', [{ keywords: ['x'] }])
    expect(res.tasks[0].result[0]).toEqual({ ok: true })
    expect(sent).toHaveLength(2)
  })

  it('sends a call again after a passing failure only when the answer says it cost nothing', async () => {
    const { post } = await dfs()
    answers = [{ status: 200, body: { status_code: 50000, cost: 0, tasks: [] } }, ok()]
    await post('dataforseo_labs/google/keyword_ideas/live', [{ keywords: ['x'] }])
    expect(sent).toHaveLength(2)
    sent.length = 0
    answers = [{ status: 200, body: { status_code: 50000, cost: 0.01, tasks: [] } }, ok()]
    await expect(post('dataforseo_labs/google/keyword_ideas/live', [{ keywords: ['y'] }])).rejects.toThrow()
    expect(sent).toHaveLength(1)
  })

  it('reads again freely (a GET is never billed twice)', async () => {
    const { get } = await dfs()
    answers = [{ status: 503, body: {} }, ok()]
    await get('serp/google/organic/task_get/advanced/abc')
    expect(sent).toHaveLength(2)
    expect(sent.every((s) => s.startsWith('GET '))).toBe(true)
  })
})

describe('the line chart', () => {
  it('puts each scale group on a hidden scale of its own when asked, as Search Console overlays its numbers', async () => {
    const { parseHTML } = await import('linkedom')
    const dom = parseHTML('<!doctype html><html><body></body></html>')
    for (const name of ['document', 'Node', 'Element', 'HTMLElement']) vi.stubGlobal(name, dom[name as keyof typeof dom])
    // @ts-expect-error: a plain browser module from a first-party pack, without type declarations.
    const { lineChart } = await import('../src/firstParty/featured/seo/app/core/chart.js')
    const points = (ys: number[]) => ys.map((y, i) => ({ x: i, y }))
    const cy = (chart: Element) => [...chart.querySelectorAll('circle')].map((c) => Math.round(Number(c.getAttribute('cy'))))
    const series = [{ name: 'Impressions', points: points([1000, 2000]) }, { name: 'Clicks', points: points([1, 2]) }, { name: 'Position', scale: 'position', invert: true, points: points([3, 9]) }]
    // One scale: the clicks hug the bottom, under the impressions.
    const shared = lineChart({ x: 'index', series: series.slice(0, 2) })
    expect(cy(shared).slice(2)).toEqual([194, 194])
    // Their own: each fills the height (12 to 194), position upside down, and the axis has no numbers.
    const own = lineChart({ x: 'index', own: true, series: [...series, { name: 'Before', scale: 'position', invert: true, dashed: true, points: points([5, 5]) }] })
    expect(cy(own)).toEqual([103, 12, 103, 12, 12, 194, 73, 73])
    expect([shared.querySelectorAll('text').length, own.querySelectorAll('text').length]).toEqual([7, 2])
    expect(own.querySelectorAll('path[stroke-dasharray]').length).toBe(1)
    vi.unstubAllGlobals()
  })
})
