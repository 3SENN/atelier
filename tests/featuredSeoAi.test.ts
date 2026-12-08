/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error: a plain browser module from a first-party pack, without type declarations.
import * as M from '../src/firstParty/featured/seo/app/features/ai/match.js'
// @ts-expect-error: as above.
import * as R from '../src/firstParty/featured/seo/app/features/ai/results.js'
// @ts-expect-error: as above.
import * as L from '../src/firstParty/featured/seo/app/features/ai/logic.js'
// @ts-expect-error: as above.
import * as K from '../src/firstParty/featured/seo/app/features/ai/lookups.js'
// @ts-expect-error: as above (the in-memory stand-in below).
import * as DB from '../src/firstParty/featured/seo/app/core/db.js'

// The SEO pack's AI visibility area: the pure rules ported from OpenSEO (brand matching, answer parsing, results,
// trends, prompt patches, schedules, costs, brand lookups), tested without a browser or a paid call. Where a test
// needs the pack's records, an in-memory stand-in replaces IndexedDB, and DataForSEO answers through a stubbed
// atelier.fetch, as it does in the hidden tool host where the background job runs.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Rec = Record<string, any>
const mem = vi.hoisted(() => ({ records: new Map<string, Record<string, unknown>>(), cache: new Map<string, { value: unknown; at: number }>(), n: 0 }))
vi.mock('../src/firstParty/featured/seo/app/core/db.js', () => {
  const k = (kind: string, id: string) => `${kind}|${id}`
  const newId = () => `id${++mem.n}`
  const save = (kind: string, r: Rec) => {
    const v = structuredClone({ createdAt: Date.now(), ...r, kind, id: r.id ?? newId(), updatedAt: Date.now() })
    mem.records.set(k(kind, v.id), v)
    return structuredClone(v)
  }
  const where = (kind: string, { projectId, parentId }: Rec = {}) => [...mem.records.values()].filter((r) => r.kind === kind && (projectId === undefined || r.projectId === projectId) && (parentId === undefined || r.parentId === parentId))
  const get = async (kind: string, id: string) => structuredClone(mem.records.get(k(kind, id)) ?? null)
  const put = async (kind: string, r: Rec) => save(kind, r)
  return {
    newId,
    get,
    put,
    putMany: async (kind: string, rs: Rec[]) => rs.map((r) => save(kind, r)),
    // Read and write with no await between, as one IndexedDB transaction.
    update: async (kind: string, id: string, fn: (r: Rec) => Rec) => {
      const cur = mem.records.get(k(kind, id))
      return cur ? save(kind, { ...fn(structuredClone(cur)), id }) : null
    },
    list: async (kind: string, { byTime = false, limit = Infinity, filter, ...scope }: Rec = {}) => {
      let rows = where(kind, scope)
      if (filter) rows = rows.filter(filter)
      if (byTime) rows.sort((a, b) => Number(b.at ?? 0) - Number(a.at ?? 0))
      return structuredClone(rows.slice(0, limit))
    },
    count: async (kind: string, scope: Rec) => where(kind, scope).length,
    remove: async (kind: string, id: string) => void mem.records.delete(k(kind, id)),
    removeWhere: async (kind: string, scope: Rec) => where(kind, scope).map((r) => mem.records.delete(k(kind, String(r.id)))).length,
    setting: async (name: string, fallback: unknown = null) => (await get('setting', name))?.value ?? fallback,
    setSetting: async (name: string, value: unknown) => void (await put('setting', { id: name, value })),
    cacheGet: async (key: string, maxAgeMs: number) => {
      const hit = mem.cache.get(key)
      return hit && Date.now() - hit.at <= maxAgeMs ? structuredClone(hit) : null
    },
    cachePut: async (key: string, value: unknown) => void mem.cache.set(key, { value: structuredClone(value), at: Date.now() }),
    ledgerAdd: async () => undefined,
  }
})

type Call = { url: string; method: string; body: Rec[] | undefined; timeout: number | undefined }
const calls: Call[] = []
let reply: (url: string, body: Rec[] | undefined) => unknown | Promise<unknown> = () => ({})
const envelope = (tasks: Rec[]) => ({ status_code: 20000, cost: tasks.reduce((n, x) => n + (x.cost ?? 0), 0), tasks })

beforeAll(() => {
  // The tool host's address: the DataForSEO client then connects through atelier.fetch, with its key added by Atelier.
  vi.stubGlobal('location', { pathname: '/__atelier/tools.html' })
  vi.stubGlobal('atelier', {
    secrets: { status: async () => ({ DATAFORSEO_KEY: true }) },
    fetch: async (url: string, init: { method: string; body?: string; timeout?: number }) => {
      const body = init.body ? JSON.parse(init.body) : undefined
      calls.push({ url, method: init.method, body, timeout: init.timeout })
      const models = envelope([{ status_code: 20000, result: [{ model_name: 'sonar-reasoning-pro' }, { model_name: 'gpt-5.6-luna' }] }])
      return { status: 200, body: JSON.stringify(url.endsWith('/models') ? models : await reply(url, body)), headers: {} }
    },
  })
})

beforeEach(() => {
  mem.records.clear()
  mem.cache.clear()
  calls.length = 0
})

/** A project (Dutch market) with one tracked prompt and tracking on the given engines. */
async function seed(engines: string[], tracker: Rec = {}) {
  await DB.put('project', { id: 'p1', name: 'Acme', domain: 'acme.com', locationCode: 2528, languageCode: 'nl' })
  await DB.put('prompt', { id: 'q1', projectId: 'p1', text: 'best crm for startups', topic: 'CRM', paused: false, archived: false, at: 1 })
  await DB.put('ai-tracker', { id: 'p1', projectId: 'p1', engines, locationCode: 2528, languageCode: 'nl', enabled: false, scheduleInterval: 'weekly', scheduleTime: null, nextCheckAt: Date.now() + 86_400_000, aliases: [], ...tracker })
}

const ACME = { name: 'Acme', domain: 'acme.com', own: true }
const RIVAL = { name: 'Rival', domain: 'rival.io', own: false }
type Brand = { name: string; domain: string; own: boolean; mentioned?: boolean; cited?: boolean; firstMention?: number | null }
const answer = (over: Record<string, unknown>) => ({ id: 'x', parentId: 'run', promptId: 'p1', prompt: 'best crm', topic: 'CRM', branded: false, engine: 'chatgpt', status: 'completed', markdown: 'text', citations: [], brands: [] as Brand[], ...over })

describe('brand matching', () => {
  it('finds whole-word names, ignoring case and accents, but not inside URLs or e-mail addresses', () => {
    expect(M.mentionSpans('We like ACME and Café Noir.', ['acme', 'cafe noir'])).toHaveLength(2)
    expect(M.mentionSpans('Acmeville is elsewhere; see https://acme.com or mail sales@acme.com', ['acme'])).toHaveLength(0)
  })

  it('names a brand by its domain stem and aliases, and cites it by its domain or subdomains', () => {
    const text = M.parseScraperAnswer({ markdown: 'Try acme, or Rivalry.', sources: [{ url: 'https://blog.acme.com/post?utm_source=x' }] }, 'chatgpt')
    const brand = { name: 'acme.com', domain: 'acme.com', own: true }
    expect(M.matchBrand(text, brand)).toMatchObject({ mentioned: true, cited: true })
    expect(M.matchBrand(text, RIVAL)).toMatchObject({ mentioned: false, cited: false })
    expect(M.matchBrand(M.parseScraperAnswer({ markdown: 'Ask Roadrunner Co.' }, 'chatgpt'), { ...ACME, aliases: ['Roadrunner Co'] }).mentioned).toBe(true)
  })

  it('treats a prompt naming the brand or its exact domain as branded', () => {
    expect(M.promptIsBranded('Is Acme any good?', ACME)).toBe(true)
    expect(M.promptIsBranded('reviews of acme.com', ACME)).toBe(true)
    expect(M.promptIsBranded('is acme.com.evil.example safe', { ...ACME, name: 'Zeta' })).toBe(false)
    expect(M.promptIsBranded('best crm for startups', ACME)).toBe(false)
  })
})

describe('reading answers', () => {
  it('keeps safe citations once, without tracking parameters', () => {
    const cites = M.citationsFrom([{ url: 'https://a.com/x?utm_medium=y#top', title: 'A' }, { url: 'https://a.com/x' }, { url: 'javascript:alert(1)' }, { url: 'ftp://b.com' }])
    expect(cites).toEqual([{ url: 'https://a.com/x', domain: 'a.com', title: 'A', position: 1 }])
  })

  it('reads an AI Overview with its references and linked pages, but not Google’s own links', () => {
    const raw = { datetime: '2026-05-01 10:00:00 +00:00', items: [{ type: 'organic' }, { type: 'ai_overview', markdown: 'See [Acme](https://acme.com/a) and [more](https://www.google.com/search?q=x).', references: [{ url: 'https://rival.io/r' }] }] }
    const a = M.parseScraperAnswer(raw, 'google_ai_overview')
    expect(a.citations.map((c: { domain: string }) => c.domain)).toEqual(['rival.io', 'acme.com'])
    expect(a.collectedAt).toBe(Date.parse('2026-05-01T10:00:00Z'))
    expect(M.parseScraperAnswer({ items: [{ type: 'organic' }] }, 'google_ai_overview').markdown).toBeNull()
  })

  it('reads model answers, their searches, and keeps reasoning apart', () => {
    const a = M.parseLlmResponse({ web_search: true, model_name: 'm1', fan_out_queries: ['crm'], items: [{ type: 'message', sections: [{ text: '<think>hmm</think>Acme [1](https://acme.com)', annotations: [{ url: 'https://acme.com' }] }] }] })
    expect(a).toMatchObject({ webSearch: true, modelName: 'm1', fanOut: ['crm'] })
    expect(a.text).toBe('Acme')
    expect(M.splitThink('<think>a</think>b')).toEqual({ thinking: 'a', answer: 'b' })
    expect(M.isPill('[2]', 'https://x.com')).toBe(true)
    expect(M.isPill('Read this', 'https://x.com')).toBe(false)
  })

  it('knows where engines collect and what a model is called', () => {
    expect(M.engineMissesCountry('chatgpt', 2840)).toBe(false)
    expect(M.engineMissesCountry('claude', 2528)).toBe(false)
    expect(M.pickModel('chat_gpt', ['gpt-4o', 'gpt-9.1', 'gpt-9'])).toBe('gpt-9.1')
    expect(M.pickModel('gemini', [])).toBe('gemini-3.5-flash')
  })
})

describe('results', () => {
  const rows = [
    answer({ id: 'a1', brands: [{ ...ACME, mentioned: true, cited: false, firstMention: 9 }, { ...RIVAL, mentioned: true, cited: true, firstMention: 2 }], citations: [{ url: 'https://rival.io/x', domain: 'rival.io' }] }),
    answer({ id: 'a2', engine: 'gemini', brands: [{ ...ACME, mentioned: false, cited: false }, { ...RIVAL, mentioned: true, cited: false, firstMention: 0 }], citations: [{ url: 'https://acme.com/p', domain: 'acme.com' }] }),
    answer({ id: 'a3', engine: 'claude', status: 'failed', error: 'boom', markdown: null }),
    answer({ id: 'a4', promptId: 'p2', branded: true, brands: [{ ...ACME, mentioned: true, cited: true }] }),
  ]
  const all = rows.map(R.rowOf)

  it('marks each answer for your brand and counts coverage', () => {
    expect(all.map(R.markOf)).toEqual(['mentioned', 'absent', 'failed', 'mentioned-cited'])
    expect(R.coverage(all)).toMatchObject({ expected: 4, completed: 3, failed: 1 })
  })

  it('leaves branded prompts out by default and finds competitor gaps', () => {
    expect(R.filterRows(all).map((r: { id: string }) => r.id)).toEqual(['a1', 'a2', 'a3'])
    expect(R.filterRows(all, { competitorGap: true }).map((r: { id: string }) => r.id)).toEqual(['a2'])
  })

  it('counts share of voice and positions on neutral prompts', () => {
    expect(R.shareOfVoice(all)).toEqual({ share: 33, rank: 2, brands: 2 })
    const acme = R.summarizeBrands(R.filterRows(all)).find((b: { own: boolean }) => b.own)
    expect(acme).toMatchObject({ answers: 2, mentions: 1, positionTotal: 2, positionCount: 1 })
  })

  it('groups cited sources by owner', () => {
    const cites = new Map(rows.map((a) => [a.id, a.citations]))
    const sources = R.sourceRows(R.filterRows(all), cites, { groupBy: 'domain' })
    expect(sources.map((s: { key: string; ownership: string }) => [s.key, s.ownership])).toEqual([['acme.com', 'own'], ['rival.io', 'competitor']])
  })

  it('shows a trend change only when both periods are comparable', () => {
    const now = Date.parse('2026-06-30T00:00:00Z')
    const run = (daysAgo: number, cells: number[][]) => ({ id: `r${daysAgo}`, at: now - daysAgo * 86_400_000, locationCode: 2840, languageCode: 'en', brands: [ACME], cells: cells.map(([state, m]) => ['p1', 'chatgpt', state, m, 0, 0]) })
    const up = R.trend([run(40, [[1, 0]]), run(5, [[1, 1]])], { days: 28, now })
    expect(up.comparison).toBe('comparable')
    expect(up.mentions).toMatchObject({ current: 100, previous: 0, change: 100 })
    const gaps = R.trend([run(40, [[1, 0], [-1, 0]]), run(5, [[1, 1]])], { days: 28, now })
    expect(gaps.comparison).toBe('incomplete')
    expect(gaps.mentions.change).toBeNull()
    expect(R.trend([run(5, [[1, 1]])], { days: 28, now }).comparison).toBe('no_previous')
  })

  it('exports answers as CSV that a spreadsheet can’t run', () => {
    const csv = R.exportCsv([answer({ prompt: '=HYPERLINK("x")', brands: [{ ...ACME, mentioned: true, cited: false }] })])
    expect(csv.split('\n')[0]).toContain('brand_mentioned')
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`)
  })
})

describe('prompt patches', () => {
  const base = () => [{ id: 'a', projectId: 'p', text: 'Best CRM', topic: 'CRM', paused: false, archived: false }]

  it('doesn’t add a tracked prompt twice', () => {
    expect(L.applyPatch('p', base(), { prompts: [{ text: '  best   crm ' }] })).toEqual({ changed: [], created: [] })
  })

  it('archives a reworded prompt and adds its new text in the same topic', () => {
    const { changed, created } = L.applyPatch('p', base(), { prompts: [{ id: 'a', text: 'Best CRM tools' }] })
    expect(changed).toMatchObject([{ id: 'a', archived: true }])
    expect(created).toMatchObject([{ text: 'Best CRM tools', topic: 'CRM', archived: false }])
  })

  it('restores an archived prompt by its text and archives by id', () => {
    const archived = [{ ...base()[0], archived: true }]
    expect(L.applyPatch('p', archived, { prompts: [{ text: 'best crm' }] }).changed).toMatchObject([{ id: 'a', archived: false }])
    expect(L.applyPatch('p', base(), { archivePromptIds: ['a'] }).changed).toMatchObject([{ id: 'a', archived: true }])
  })

  it('keeps to the prompt limit', () => {
    const many = Array.from({ length: L.PROMPT_LIMIT }, (_, i) => ({ id: `p${i}`, projectId: 'p', text: `q ${i}`, topic: 'T', paused: false, archived: false }))
    expect(() => L.applyPatch('p', many, { prompts: [{ text: 'one more' }] })).toThrow(/up to 300 prompts/)
  })
})

describe('schedules and costs', () => {
  it('steps to the next local slot, once for missed ones, and monthly on the last day', () => {
    const wed = new Date(2026, 11, 9, 12, 0).getTime()
    expect(L.nextCheckAt('weekly', { time: { hour: 9, minute: 0, weekday: 1 }, now: wed })).toBe(new Date(2026, 11, 14, 9, 0).getTime())
    const prev = new Date(2026, 0, 31, 10, 0).getTime()
    expect(L.nextCheckAt('monthly', { previous: prev, now: prev + 1000 })).toBe(new Date(2026, 1, 28, 10, 0).getTime())
    expect(L.nextCheckAt('daily', { previous: prev, now: prev + 3.5 * 86_400_000 })).toBe(prev + 4 * 86_400_000)
  })

  it('prices a check and a month, leaving out prompts too long for model APIs', () => {
    const prompts = [{ text: 'short' }, { text: 'x'.repeat(600) }]
    const e = L.estimate(prompts, ['chatgpt', 'claude'], 'weekly')
    expect(e).toMatchObject({ answers: 3, costUsd: 0.1824, monthlyCostUsd: 0.7296 })
    expect(K.exploreUsd(['chat_gpt'], true)).toBeCloseTo(0.18)
    expect(K.lookupUsd(0)).toBe(0.85)
  })
})

describe('brand lookups', () => {
  it('tells a domain from a brand keyword', () => {
    expect(K.detectTarget('https://www.Acme.com/pricing')).toEqual({ type: 'domain', value: 'acme.com' })
    expect(K.detectTarget('Acme shoes')).toEqual({ type: 'keyword', value: 'Acme shoes' })
  })

  it('catches a domain typed without a real ending, but not brand names or real endings', () => {
    const slips = ['acme.c', 'acme.123', 'acme.c0m', 'acme.com1', '1.2.3.4', 'https://acme', 'www.acme', 'acme.']
    expect(slips.map((q) => K.domainSlip([q]))).toEqual(slips.map((q) => `${q} needs an ending such as .com.`))
    expect(K.domainSlip(['https://www.acme.co.uk/blog', 'münchen.de', 'пример.рф', 'example.xn--p1ai', 'Node.js', 'Acme', 'Acme Inc.', ''])).toBe('')
    expect(K.domainSlip(['acme.com', 'rival.x'])).toMatch(/^rival\.x /)
  })

  it('names a saved lookup by more than its prompt or brand', () => {
    expect(K.lookupLabel({ type: 'explore', label: 'best crm?', params: { models: ['chat_gpt', 'perplexity'], webSearch: true, country: null } })).toBe('best crm? · ChatGPT, Perplexity')
    expect(K.lookupLabel({ type: 'brand', label: 'acme.com', params: { competitors: ['rival.io', 'Nike'], scope: 'domain' } })).toBe('acme.com · against rival.io, Nike · Domain only')
    expect(K.lookupLabel({ type: 'brand', label: 'Acme', params: { competitors: [], scope: null } })).toBe('Acme')
  })

  it('leaves ChatGPT out of the totals outside US English and shares voice among the targets', () => {
    const bundle = (platform: string, mentions: number) => ({ platform, ok: true, aggregated: { platform: [{ key: platform, mentions, ai_search_volume: 10 }] }, topPages: [{ key: 'javascript:alert(1)' }, { key: 'https://acme.com/a', platform: [{ key: platform, mentions: 3, ai_search_volume: 7 }] }], mentions: [] })
    const cross = [{ platform: 'google', ok: true, items: [{ key: 'acme.com', platform: [{ key: 'google', mentions: 30 }] }, { key: 'rival.io', platform: [{ key: 'google', mentions: 10 }] }] }]
    const r = K.shapeLookup({ query: 'acme.com', target: 'acme.com', bundles: [bundle('chat_gpt', 100), bundle('google', 40)], cross, competitors: ['rival.io'], locationCode: 2528, languageCode: 'nl' })
    expect(r).toMatchObject({ chatGptCounted: false, totalMentions: 40, hasData: true })
    expect(r.topPages.map((p: { url: string }) => p.url)).toEqual(['https://acme.com/a', 'https://acme.com/a'])
    expect(r.shareOfVoice).toEqual([{ key: 'acme.com', isTarget: true, mentions: 30, sharePct: 75 }, { key: 'rival.io', isTarget: false, mentions: 10, sharePct: 25 }])
  })
})

describe('what the gaps with OpenSEO added', () => {
  it('puts AI Mode’s product cards back into the answer as product and store', () => {
    const cards = '[![Trail 5](https://img/a.png)](https://shop/a) [![Road &amp; 2](https://img/b.png)](https://shop/b) '
    const raw = { items: [{ type: 'ai_overview', markdown: 'Good shoes:\n\nPick one.', items: [{ type: 'ai_overview_shopping', markdown: `Good shoes:\n\n${cards}Pick one.`, items: [{ title: 'Trail 5', seller: 'Acme' }, { title: 'Road & 2' }] }] }] }
    const a = M.parseScraperAnswer(raw, 'google_ai_mode')
    expect(a.markdown).toContain('**Trail 5** · Acme')
    expect(a.markdown).toContain('**Road & 2**')
    expect(M.matchBrand(a, ACME).mentioned).toBe(true)
  })

  it('takes Perplexity’s sources from search_results when its annotations are empty', () => {
    const a = M.parseLlmResponse({ items: [{ type: 'message', sections: [{ text: 'Acme [1]', annotations: [] }] }], search_results: [{ url: 'https://acme.com/x', title: 'X' }] })
    expect(a.citations.map((c: { domain: string }) => c.domain)).toEqual(['acme.com'])
  })

  it('prices a check queued and live; model answers cost the same either way', () => {
    const e = L.estimate([{ text: 'short' }, { text: 'x'.repeat(600) }], ['chatgpt', 'claude'], 'weekly')
    expect(e).toMatchObject({ costUsd: 0.1824, liveCostUsd: 0.188 })
    expect(K.volumeUsd(100)).toBeCloseTo(0.02)
  })

  it('scopes a brand lookup like OpenSEO: subdomains, the domain, a folder or a page', () => {
    expect(K.lookupScope('acme.com')).toMatchObject({ scope: 'subdomains', host: 'acme.com', path: '', display: 'acme.com' })
    expect(K.lookupScope('https://www.acme.com/blog/')).toMatchObject({ scope: 'subfolder', path: '/blog', display: 'acme.com/blog' })
    expect(() => K.lookupScope('acme.com', 'subfolder')).toThrow(/path/)
    const blog = K.lookupScope('acme.com/blog')
    expect(['https://acme.com/blog', 'https://www.acme.com/blog/post', 'https://acme.com/blogging', 'https://shop.acme.com/blog'].map((u) => K.inScope(u, blog))).toEqual([true, true, false, false])
    expect(K.inScope('https://shop.acme.com/x', K.lookupScope('acme.com'))).toBe(true)
    expect(K.inScope('https://shop.acme.com/x', K.lookupScope('acme.com', 'domain'))).toBe(false)
    expect(K.inScope('https://acme.com/blog/post', K.lookupScope('acme.com/blog', 'exact_url'))).toBe(false)
  })

  it('narrows pages and questions to a folder, while mentions stay per domain', () => {
    const at = (key: string) => ({ key, platform: [{ key: 'google', mentions: 2, ai_search_volume: 5 }] })
    const mentions = [{ question: 'blog q', sources: [{ url: 'https://acme.com/blog/a' }] }, { question: 'home q', sources: [{ url: 'https://acme.com/' }] }]
    const bundles = [{ platform: 'google', ok: true, aggregated: { platform: [{ key: 'google', mentions: 9 }] }, topPages: [at('https://acme.com/blog/a'), at('https://acme.com/pricing')], mentions }]
    const r = K.shapeLookup({ query: 'acme.com/blog', target: 'acme.com', bundles, cross: [], competitors: [], locationCode: 2840, languageCode: 'en', scope: K.lookupScope('acme.com/blog') })
    expect(r).toMatchObject({ resolvedTarget: 'acme.com/blog', scope: 'subfolder', domainLevel: true, totalMentions: 9 })
    expect(r.topPages.map((p: { url: string }) => p.url)).toEqual(['https://acme.com/blog/a'])
    expect(r.topQueries.map((q: { question: string }) => q.question)).toEqual(['blog q'])
  })

  it('suggests the other sites cited most, not platforms or tracked brands', () => {
    const rows = [R.rowOf(answer({ id: 'a1', brands: [{ ...ACME }, { ...RIVAL }] })), R.rowOf(answer({ id: 'a2', brands: [{ ...ACME }, { ...RIVAL }] }))]
    const cite = (...urls: string[]) => urls.map((url) => ({ url, domain: new URL(url).hostname }))
    const citations = new Map([['a1', cite('https://www.reddit.com/r', 'https://www.shoes.io/a', 'https://rival.io/x', 'https://new.dev/')], ['a2', cite('https://shoes.io/b')]])
    expect(R.suggestedCompetitors(rows, citations, [ACME, RIVAL]).map((s: { domain: string; answerCount: number }) => [s.domain, s.answerCount])).toEqual([['www.shoes.io', 2], ['new.dev', 1]])
    expect(R.suggestedCompetitors(rows, citations, [ACME, RIVAL, { domain: 'shoes.io' }]).map((s: { domain: string }) => s.domain)).toEqual(['new.dev'])
  })

  it('exports a check’s answers as JSON with the answer text and sources', () => {
    const [row] = R.answersJson([answer({ markdown: 'Hi', citations: [{ url: 'https://a.com' }] })])
    expect(row).toMatchObject({ id: 'x', engine: 'chatgpt', answerStatus: 'answered', answerMarkdown: 'Hi', sources: [{ url: 'https://a.com' }] })
  })
})

const perplexity = (text: string, extra: Rec = {}) => envelope([{ id: 't1', status_code: 20000, cost: 0.03, result: [{ model_name: 'sonar-reasoning-pro', web_search: true, datetime: '2026-12-08 10:00:00 +00:00', items: [{ type: 'message', sections: [{ type: 'text', text, annotations: [] }] }], search_results: [{ url: 'https://acme.com/crm' }, { url: 'https://rival.io/x' }], ...extra }] }])

describe('the background job', () => {
  it('asks Perplexity for a scheduled check and records its answer, ending before Atelier stops the job', async () => {
    await seed(['perplexity'], { enabled: true, nextCheckAt: Date.now() - 1000 })
    reply = () => perplexity('<think>hmm</think>Try **Acme** or Rival [1].')
    const deadline = Date.now() + 20_000
    const out = await L.runAiJobs({ deadline })
    const asked = calls.filter((c) => c.method === 'POST')
    expect(asked).toHaveLength(1)
    expect(asked[0]?.url).toBe('https://api.dataforseo.com/v3/ai_optimization/perplexity/llm_responses/live')
    expect(asked[0]?.body?.[0]).toMatchObject({ user_prompt: 'best crm for startups', model_name: 'sonar-reasoning-pro', web_search: true, max_output_tokens: 4096, web_search_country_iso_code: 'NL' })
    // Atelier stops a job run at 60 seconds, 40 after the deadline the job gives: the call must end before then.
    expect(asked[0]?.timeout).toBeGreaterThanOrEqual(30_000)
    expect(asked[0]?.timeout).toBeLessThanOrEqual(deadline + 35_000 - Date.now() + 1000)
    expect(out.summary).toMatch(/started a scheduled check.*finished a check \(1\/1 answers\)/)
    const [run] = await L.checkRuns('p1')
    expect(run).toMatchObject({ trigger: 'scheduled', live: false, status: 'completed', costUsd: 0.03 })
    const [a] = await L.runAnswers(run.id)
    expect(a).toMatchObject({ engine: 'perplexity', status: 'completed', attempts: 1, costUsd: 0.03, modelName: 'sonar-reasoning-pro', claimBy: null })
    expect(a.citations.map((c: { domain: string }) => c.domain)).toEqual(['acme.com', 'rival.io'])
    expect(a.brands.find((b: { own: boolean }) => b.own)).toMatchObject({ mentioned: true, cited: true })
    expect(await DB.setting('ai:active', [])).toEqual([])
    expect((await L.getTracker('p1')).nextCheckAt).toBeGreaterThan(Date.now())
  })

  it('leaves a live answer unasked when the job hasn’t the time for it', async () => {
    await seed(['perplexity'])
    const run = await L.startRun('p1', { maxCostUsd: 1 })
    const res = await L.advanceRun(run.id, { deadline: Date.now() + 20_000, liveUntil: Date.now() + 10_000 })
    expect(res.left).toBe(true)
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0)
    expect((await L.runAnswers(run.id))[0]).toMatchObject({ status: 'pending', attempts: 0 })
  })
})

describe('live checks', () => {
  const scraped = envelope([{ id: 't2', status_code: 20000, cost: 0.004, result: [{ markdown: 'Acme is a fine CRM.', sources: [{ url: 'https://acme.com/' }], datetime: '2026-12-08 10:00:00 +00:00' }] }])

  it('refuses a live check above what the person approved', async () => {
    await seed(['chatgpt'])
    await expect(L.startRun('p1', { live: true, maxCostUsd: 0.0012 })).rejects.toThrow(/above/)
  })

  it('asks every answer live, once, when the page and the job move it on together', async () => {
    await seed(['chatgpt'])
    const run = await L.startRun('p1', { live: true, maxCostUsd: 0.004 })
    expect(run).toMatchObject({ live: true, estimateUsd: 0.004 })
    reply = async () => (await new Promise((r) => setTimeout(r, 20)), scraped)
    await Promise.all([L.advanceRun(run.id), L.advanceRun(run.id)])
    const asked = calls.filter((c) => c.method === 'POST')
    expect(asked.map((c) => c.url)).toEqual(['https://api.dataforseo.com/v3/ai_optimization/chat_gpt/llm_scraper/live/advanced'])
    expect(asked[0]?.body?.[0]).toMatchObject({ keyword: 'best crm for startups', location_code: 2528, language_code: 'nl' })
    expect((await L.checkRuns('p1'))[0]).toMatchObject({ status: 'completed', costUsd: 0.004 })
  })
})

describe('saved lookups and AI keyword volume', () => {
  const llm = envelope([{ status_code: 20000, cost: 0.05, result: [{ model_name: 'gpt-5.6-luna', web_search: true, items: [{ type: 'message', sections: [{ text: 'Acme', annotations: [{ url: 'https://acme.com' }] }] }] }] }])

  it('keeps an explorer question to reopen for free, once per question, until deleted', async () => {
    await seed(['chatgpt'])
    reply = () => llm
    await K.explorePrompt('p1', { prompt: 'best crm?', models: ['chat_gpt'] })
    await K.explorePrompt('p1', { prompt: 'best crm?', models: ['chat_gpt'] })
    const saved = await K.savedLookups('p1', 'explore')
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ type: 'explore', label: 'best crm?', params: { prompt: 'best crm?', models: ['chat_gpt'] } })
    expect(saved[0]?.result.results[0]).toMatchObject({ status: 'ok', answer: 'Acme' })
    await K.forgetLookup(saved[0]?.id)
    expect(await K.savedLookups('p1')).toEqual([])
  })

  it('looks a domain up without its subdomains in the domain scope, and keeps the lookup', async () => {
    await seed(['chatgpt'])
    reply = () => envelope([{ status_code: 20000, cost: 0.101, result: [{ total: {}, items: [] }] }])
    const r = await K.brandLookup('p1', { query: 'acme.com', scope: 'domain' })
    const posts = calls.filter((c) => c.method === 'POST')
    expect(posts).toHaveLength(6)
    expect(posts.every((c) => c.body?.[0]?.target?.[0]?.include_subdomains === false)).toBe(true)
    expect(r).toMatchObject({ scope: 'domain', domainLevel: false })
    expect((await K.savedLookups('p1', 'brand'))[0]).toMatchObject({ label: 'acme.com', params: { query: 'acme.com', competitors: [], scope: 'domain' } })
  })

  it('keeps every choice of an explorer question, so reopening it sets them back', async () => {
    await seed(['chatgpt'])
    reply = () => llm
    await K.explorePrompt('p1', { prompt: 'best crm?', models: ['perplexity', 'chat_gpt'], webSearch: false, country: 'nl', highlightBrand: 'Rival' })
    const [r] = await K.savedLookups('p1', 'explore')
    expect(r.params).toEqual({ prompt: 'best crm?', models: ['chat_gpt', 'perplexity'], webSearch: false, country: 'NL', highlightBrand: 'Rival' })
    expect(K.lookupLabel(r)).toBe('best crm? · ChatGPT, Perplexity · NL · without web search')
  })

  it('keeps a brand lookup’s competitors and scope, and refuses a domain without a real ending before paying', async () => {
    await seed(['chatgpt'])
    reply = () => envelope([{ status_code: 20000, cost: 0.101, result: [{ total: {}, items: [] }] }])
    await K.brandLookup('p1', { query: 'acme.com/blog', competitors: ['rival.io', 'Nike'] })
    const [r] = await K.savedLookups('p1', 'brand')
    expect(r.params).toEqual({ query: 'acme.com/blog', competitors: ['rival.io', 'Nike'], scope: 'subfolder' })
    expect(K.lookupLabel(r)).toBe('acme.com/blog · against rival.io, Nike · Folder')
    calls.length = 0
    await expect(K.brandLookup('p1', { query: 'acme.c' })).rejects.toMatchObject({ reason: 'VALIDATION_ERROR', message: 'acme.c needs an ending such as .com.' })
    await expect(K.brandLookup('p1', { query: 'acme.com', competitors: ['rival.123'] })).rejects.toThrow(/^rival\.123 needs/)
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0)
  })

  it('reads AI search volume per keyword in the project’s market', async () => {
    await seed(['chatgpt'])
    reply = () => envelope([{ status_code: 20000, cost: 0.0102, result: [{ items: [{ keyword: 'crm', ai_search_volume: 1200, ai_monthly_searches: [{ year: 2026, month: 11, ai_search_volume: 1300 }, { year: 2026, month: 10, ai_search_volume: 1100 }] }] }] }])
    const r = await K.aiKeywordVolume('p1', ['CRM ', 'crm', 'helpdesk'])
    expect(calls[0]?.url).toBe('https://api.dataforseo.com/v3/ai_optimization/ai_keyword_data/keywords_search_volume/live')
    expect(calls[0]?.body).toEqual([{ keywords: ['crm', 'helpdesk'], location_code: 2528, language_code: 'nl' }])
    expect(r.keywords).toEqual([{ keyword: 'crm', aiSearchVolume: 1200, monthly: [{ year: 2026, month: 10, volume: 1100 }, { year: 2026, month: 11, volume: 1300 }] }, { keyword: 'helpdesk', aiSearchVolume: null, monthly: [] }])
  })
})
