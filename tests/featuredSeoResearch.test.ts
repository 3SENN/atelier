/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error: a plain browser module from a first-party pack, without type declarations.
import * as K from '../src/firstParty/featured/seo/app/features/keywords/logic.js'
// @ts-expect-error: as above.
import * as D from '../src/firstParty/featured/seo/app/features/domain/logic.js'
// @ts-expect-error: as above.
import * as B from '../src/firstParty/featured/seo/app/features/backlinks/logic.js'

// The SEO pack's research area (keywords, SERPs, domains, backlinks): the pure rules ported from OpenSEO, tested
// without a browser, IndexedDB or a paid call; and the service's method list.

const SEO = join(__dirname, '..', 'src', 'firstParty', 'featured', 'seo')

describe('DataForSEO filters', () => {
  const a = ['x', '=', 1]
  const b = ['y', '>', 2]

  it('joins clauses, skipping empty ones', () => {
    expect(K.joinFilters([])).toBeNull()
    expect(K.joinFilters([null, a, false])).toEqual(a)
    expect(K.joinFilters([a, b])).toEqual([a, 'and', b])
    expect(K.joinFilters([a, b], 'or')).toEqual([a, 'or', b])
  })

  it('counts conditions in nested groups, and refuses more than 8', () => {
    expect(K.countConditions(null)).toBe(0)
    expect(K.countConditions(a)).toBe(1)
    expect(K.countConditions([a, 'and', [a, 'or', b]])).toBe(3)
    const nine = K.joinFilters(Array.from({ length: 9 }, () => a))
    expect(() => K.assertBudget(nine)).toThrow(/9 of 8/)
    expect(K.assertBudget(K.joinFilters([a, b]))).toEqual([a, 'and', b])
  })

  it('reads ranges and escapes LIKE wildcards', () => {
    expect(K.rangeClauses('v', 1, '')).toEqual([['v', '>=', 1]])
    expect(K.rangeClauses('v', null, '5')).toEqual([['v', '<=', 5]])
    expect(K.rangeClauses('v', 'x', undefined)).toEqual([])
    expect(K.likeEscape('50%_off\\')).toBe('50\\%\\_off\\\\')
    expect(K.filterTerms(' Shoe, boot +sock,, ')).toEqual(['shoe', 'boot', 'sock'])
  })

  it('turns a wildcard seed into four word-boundary matches', () => {
    expect(K.hasWildcard('best * for dogs')).toBe(true)
    expect(K.wildcardAnchor('best * for dogs')).toBe('for dogs')
    const f = K.wildcardFilters('best  ** for dogs')
    expect(f).toEqual([
      ['keyword', 'like', 'best % for dogs'], 'or',
      ['keyword', 'like', 'best % for dogs %'], 'or',
      ['keyword', 'like', '% best % for dogs'], 'or',
      ['keyword', 'like', '% best % for dogs %'],
    ])
    expect(K.wildcardError('*', 2840)).toMatch(/at least one word/)
    expect(K.wildcardError('best * shoes', 2004)).toMatch(/isn’t available/)
    expect(K.wildcardError('best * shoes', 2840)).toBeNull()
  })
})

describe('prices', () => {
  it('prices a Google read by depth, priority and operators', () => {
    expect(K.serpUsd(10, 'shoes')).toBeCloseTo(0.0024, 6)
    expect(K.serpUsd(20, 'shoes')).toBeCloseTo(0.0033, 6)
    expect(K.serpUsd(10, 'shoes', true)).toBeCloseTo(0.0012, 6)
    expect(K.serpUsd(10, 'site:example.com shoes')).toBeCloseTo(0.012, 6)
  })

  it('prices research: auto blends three Labs calls, Ads-only countries pay a flat price, a place adds Ads', () => {
    expect(K.researchUsd({ locationCode: 2840 })).toBeCloseTo(0.072, 6)
    expect(K.researchUsd({ locationCode: 2840, mode: 'suggestions' })).toBeCloseTo(0.03, 6)
    expect(K.researchUsd({ locationCode: 2840, clickstream: true })).toBeCloseTo(0.144, 6)
    expect(K.researchUsd({ locationCode: 2840, local: true, clickstream: true })).toBeCloseTo(0.162, 6)
    expect(K.researchUsd({ locationCode: 2004 })).toBeCloseTo(0.09, 6)
    expect(K.metricsUsd(700, 2840)).toBeCloseTo(0.096, 6)
    expect(K.metricsUsd(701, 2840)).toBeGreaterThan(0.1)
  })
})

describe('markets and places', () => {
  it('reads location codes and languages', () => {
    expect(K.readLocationCode(2528)).toEqual({ locationCode: 2528 })
    expect(K.readLocationCode(840)).toMatchObject({ locationCode: 2840 })
    expect(() => K.readLocationCode(5)).toThrow(/Unsupported location code/)
    expect(K.dataLanguage(2840, 'es')).toBe('es')
    expect(K.dataLanguage(2840, 'fr')).toBe('en')
    expect(K.resolveMarket({}, { locationCode: 2528, languageCode: 'nl' })).toEqual({ locationCode: 2528, languageCode: 'nl' })
    expect(K.resolveMarket({ locationCode: 2840 }, { locationCode: 2528, languageCode: 'nl' })).toEqual({ locationCode: 2840, languageCode: 'en' })
    expect(K.adsLanguage('nb')).toBe('no')
    expect(K.adsLanguage('he')).toBe('iw')
    expect(K.adsLanguage('xx')).toBeUndefined()
    expect(K.isAdsKeyword('best running shoes')).toBe(true)
    expect(K.isAdsKeyword('shoes!')).toBe(false)
    expect(K.isAdsKeyword('a b c d e f g h i j k')).toBe(false)
  })

  const places = [
    ['Portland,Oregon,United States', 'City'],
    ['Portland,Maine,United States', 'City'],
    ['Portland Metro,Oregon,United States', 'DMA Region'],
    ['South Portland,Maine,United States', 'City'],
    ['La Crosse,Wisconsin,United States', 'City'],
    ['São Paulo,Sao Paulo,Brazil', 'City'],
  ]

  it('ranks places like OpenSEO: exact name first, then by type and name', () => {
    expect(K.rankPlaces('portland', places).map((p: string[]) => p[0])).toEqual([
      'Portland,Maine,United States',
      'Portland,Oregon,United States',
      'Portland Metro,Oregon,United States',
      'South Portland,Maine,United States',
    ])
    expect(K.rankPlaces('Portland or', places, { or: 'Oregon' })[0][0]).toBe('Portland,Oregon,United States')
    expect(K.rankPlaces('portland', places, {}, 1)).toHaveLength(1)
    expect(K.rankPlaces('  ', places)).toEqual([])
  })

  it('never expands the first word, and ignores accents', () => {
    expect(K.rankPlaces('la crosse', places, { la: 'Louisiana' })[0][0]).toBe('La Crosse,Wisconsin,United States')
    expect(K.rankPlaces('sao paulo', places)[0][0]).toBe('São Paulo,Sao Paulo,Brazil')
  })

  it('labels a place without its country, and a kept lookup by keyword, country and place', () => {
    expect(K.placeLabel('Portland,Oregon,United States')).toBe('Portland, Oregon')
    expect(K.placeLabel('Netherlands')).toBe('Netherlands')
    expect(K.lookupLabel('shoes', 2840, 'Portland,Oregon,United States')).toBe('shoes · US · Portland')
    expect(K.lookupLabel('shoes', 2528)).toBe('shoes · NL')
  })
})

describe('keyword rows', () => {
  it('prefers clickstream volumes and sorts trends oldest first', () => {
    const item = {
      keyword: 'Best  Shoes',
      keyword_info: { search_volume: 100, cpc: 1, competition: 0.5, monthly_searches: [{ year: 2026, month: 2, search_volume: 90 }, { year: 2026, month: 1, search_volume: 80 }] },
      keyword_properties: { keyword_difficulty: 20 },
      search_intent_info: { main_intent: 'transactional' },
    }
    const plain = K.labsRow(item)
    expect(plain).toMatchObject({ keyword: 'best shoes', searchVolume: 100, cpc: 1, keywordDifficulty: 20, intent: 'transactional' })
    expect(plain.trend.map((m: { month: number }) => m.month)).toEqual([1, 2])
    expect(K.labsRow({ ...item, keyword_info_normalized_with_clickstream: { search_volume: 70, monthly_searches: [] } })).toMatchObject({ searchVolume: 70, trend: [], cpc: 1 })
  })

  it('reads Google Ads rows, whose competition is 0–100', () => {
    expect(K.adsRow({ keyword: 'X', search_volume: 10, competition_index: 45, cpc: 2 })).toMatchObject({ keyword: 'x', searchVolume: 10, competition: 0.45, cpc: 2, keywordDifficulty: null, intent: null })
  })

  it('normalises intent and alternates two sources without repeats', () => {
    expect(K.normalizeIntent('Commercial')).toBe('commercial')
    expect(K.normalizeIntent(null)).toBeNull()
    const rows = (...k: string[]) => k.map((keyword) => ({ keyword }))
    expect(K.interleave(rows('a', 'b'), rows('b', 'c'), 10).map((r: { keyword: string }) => r.keyword)).toEqual(['a', 'b', 'c'])
    expect(K.interleave(rows('a', 'b'), rows('c'), 2).map((r: { keyword: string }) => r.keyword)).toEqual(['a', 'c'])
  })

  it('imports keywords from text or the first column of a CSV', () => {
    expect(K.parseImport('Keyword,Volume\n"best, shoes",10\nRunning  Shoes\nrunning shoes\nseo tools\t1200\n\n')).toEqual(['best, shoes', 'running shoes', 'seo tools'])
    expect(K.parseImport('a\nb\nc', 2)).toEqual(['a', 'b'])
  })

  it('cleans tags and hashes text the same way every time', () => {
    expect(K.normalizeTags(' a , B,b,  c  d ,')).toEqual(['a', 'B', 'c d'])
    expect(K.normalizeTags(['x'.repeat(50)])[0]).toHaveLength(40)
    expect(K.hashText('shoes')).toBe(K.hashText('shoes'))
    expect(K.hashText('shoes')).not.toBe(K.hashText('shoe'))
    expect(K.hashText('shoes')).toMatch(/^[0-9a-z]{14}$/)
  })
})

describe('reading a SERP', () => {
  const result = {
    keyword: 'shoes',
    se_results_count: 1000,
    items: [
      { type: 'featured_snippet', title: 'Snip', url: 'https://snip.com/a', domain: 'snip.com', description: 'Answer' },
      { type: 'organic', rank_group: 1, title: 'One', url: 'https://www.one.com/', domain: 'www.one.com' },
      { type: 'organic', rank_group: 2, title: 'Two', url: 'https://www.google.com/goto?url=x', domain: 'www.google.com', breadcrumb: 'https://two.org › shoes' },
      { type: 'people_also_ask', items: [{ title: 'Why?', expanded_element: [{ url: 'https://q.com', domain: 'q.com', description: 'Because' }] }] },
      { type: 'related_searches', items: ['red shoes', { not: 'a string' }] },
      { type: 'ai_overview', items: [{ text: 'Part one' }, { text: 'Part two' }], references: [{ title: 'Ref', url: 'https://ref.com', domain: 'ref.com' }] },
      { type: 'local_pack', title: 'Shop', url: null, domain: null, rating: { value: 4.5, votes_count: 12 } },
    ],
  }

  it('keeps organic results, snippet, questions, AI overview and local pack', () => {
    const s = K.parseSerp(result)
    expect(s.total).toBe(1000)
    expect(s.organic.map((o: { domain: string }) => o.domain)).toEqual(['one.com', 'two.org'])
    expect(s.organic[1].redirect).toBe(true)
    expect(s.snippet).toMatchObject({ domain: 'snip.com', description: 'Answer' })
    expect(s.paa).toEqual([{ question: 'Why?', url: 'https://q.com', domain: 'q.com', answer: 'Because' }])
    expect(s.related).toEqual(['red shoes'])
    expect(s.ai.text).toBe('Part one\n\nPart two')
    expect(s.ai.references[0].domain).toBe('ref.com')
    expect(s.local[0]).toMatchObject({ title: 'Shop', rating: 4.5, votes: 12 })
    expect(s.features.map((f: { type: string }) => f.type)).toEqual(['featured_snippet', 'people_also_ask', 'related_searches', 'ai_overview', 'local_pack'])
    expect(s.features.find((f: { type: string }) => f.type === 'ai_overview').name).toBe('AI overview')
  })

  it('recognises only Google’s own redirect', () => {
    expect(K.isGoogleRedirect('https://www.google.co.uk/goto?x')).toBe(true)
    expect(K.isGoogleRedirect('https://google.evil.com/goto')).toBe(false)
    expect(K.isGoogleRedirect('not a url')).toBe(false)
  })
})

describe('domain targets and filters', () => {
  it('parses a domain, folder or page', () => {
    expect(D.parseTarget('www.Example.com')).toEqual({ scope: 'subdomains', hostname: 'example.com', urlHostname: 'www.example.com', path: '', display: 'example.com' })
    expect(D.parseTarget('https://example.com/blog/')).toMatchObject({ scope: 'subfolder', path: '/blog', display: 'example.com/blog' })
    expect(D.parseTarget('example.com/a', 'exact_url')).toMatchObject({ scope: 'exact_url', display: 'example.com/a' })
  })

  it('refuses what DataForSEO would bill and then fail', () => {
    expect(() => D.parseTarget('my_site.com')).toThrow()
    expect(() => D.parseTarget('127.0.0.1')).toThrow()
    expect(() => D.parseTarget('https://user:pw@example.com')).toThrow(/name and password/)
    expect(() => D.parseTarget('example.com', 'subfolder')).toThrow(/Add a path/)
    expect(() => D.parseTarget('example.com', 'nope')).toThrow(/Unknown scope/)
  })

  it('narrows ranked keywords to the scope and the filters', () => {
    expect(D.keywordFilter(D.parseTarget('example.com'))).toBeNull()
    const pin = ['ranked_serp_element.serp_item.domain', 'in', ['example.com', 'www.example.com']]
    expect(D.keywordFilter(D.parseTarget('example.com', 'domain'), { include: 'shoe', minVol: 100 })).toEqual([
      pin, 'and', ['keyword_data.keyword', 'ilike', '%shoe%'], 'and', ['keyword_data.keyword_info.search_volume', '>=', 100],
    ])
    const folder = D.keywordFilter(D.parseTarget('example.com/blog'))
    expect(folder[0]).toEqual(pin)
    expect(K.countConditions(folder)).toBe(4)
    expect(() => D.keywordFilter(D.parseTarget('example.com/blog'), { include: 'a,b,c,d,e' })).toThrow(/9 of 8/)
  })

  it('reads a ranked keyword row', () => {
    const row = D.keywordRow({
      keyword_data: { keyword: 'x', keyword_info: { search_volume: 100, cpc: 1.2 }, keyword_properties: { keyword_difficulty: 33.6 }, search_intent_info: { main_intent: 'commercial' } },
      ranked_serp_element: { serp_item: { type: 'organic', rank_absolute: 3, etv: 12.5, url: 'https://example.com/a?b=1' } },
    })
    expect(row).toEqual({ keyword: 'x', position: 3, type: 'organic', searchVolume: 100, traffic: 12.5, cpc: 1.2, url: 'https://example.com/a?b=1', relativeUrl: '/a?b=1', keywordDifficulty: 34, intent: 'commercial' })
  })

  it('groups positions into bands and matches a site with its subdomains', () => {
    expect(D.distribution({ pos_1: 2, pos_2_3: 3, pos_21_30: 1, pos_41_50: 2, pos_91_100: 5 }).map((b: { value: number }) => b.value)).toEqual([2, 3, 0, 0, 3, 5])
    expect(D.sameSite('blog.example.com', 'example.com')).toBe(true)
    expect(D.sameSite('www.example.com', 'example.com')).toBe(true)
    expect(D.sameSite('notexample.com', 'example.com')).toBe(false)
    expect(D.sameSite('example.com', '')).toBe(false)
  })
})

describe('backlink targets and filters', () => {
  it('sends a host, a folder’s host, or a page as typed', () => {
    expect(B.backlinksTarget('www.example.com')).toEqual({ apiTarget: 'example.com', displayTarget: 'example.com', scope: 'subdomains', includeSubdomains: true, path: '' })
    expect(B.backlinksTarget('example.com', 'domain')).toMatchObject({ includeSubdomains: false })
    expect(B.backlinksTarget('example.com/blog')).toMatchObject({ apiTarget: 'example.com', displayTarget: 'example.com/blog', scope: 'subfolder', path: '/blog' })
    expect(B.backlinksTarget('http://www.example.com/post/', 'exact_url')).toMatchObject({ apiTarget: 'http://www.example.com/post/', scope: 'exact_url' })
    expect(B.backlinksTarget('example.com/post', 'exact_url').apiTarget).toBe('https://example.com/post')
    expect(() => B.backlinksTarget('example.com/post?x=1', 'exact_url')).toThrow(/query string/)
  })

  it('hides spam but keeps unscored links, and ORs include words', () => {
    const spam = [['backlink_spam_score', '<', 40], 'or', ['backlink_spam_score', '=', null]]
    expect(B.linkFilter(B.backlinksTarget('example.com'))).toEqual(spam)
    const f = B.linkFilter(B.backlinksTarget('example.com'), { include: 'blog, news', linkType: 'dofollow' }, false)
    expect(f).toEqual([[['url_from', 'ilike', '%blog%'], 'or', ['url_from', 'ilike', '%news%']], 'and', ['dofollow', '=', true]])
    expect(B.domainFilter({}, true)).toEqual(['backlinks_spam_score', '<=', 40])
  })

  it('asks for a year of history up to yesterday', () => {
    expect(B.historyRange(new Date('2026-03-01T12:00:00Z'))).toEqual({ dateFrom: '2025-02-28', dateTo: '2026-02-28' })
  })

  it('refuses lists the API can’t give for the scope, before paying', async () => {
    await expect(B.referringDomains({ target: B.backlinksTarget('example.com/blog') })).rejects.toThrow(/folder/)
    await expect(B.topPages({ target: B.backlinksTarget('example.com/a', 'exact_url') })).rejects.toThrow(/not one page/)
  })
})

describe('the research service', () => {
  const methods = JSON.parse(readFileSync(join(SEO, 'svc', 'research.methods.json'), 'utf8'))
  const code = readFileSync(join(SEO, 'svc', 'research.js'), 'utf8')

  it('keeps OpenSEO’s tool names, and exports every method it lists', () => {
    for (const name of ['research_keywords', 'get_keyword_metrics', 'search_serp_locations', 'get_serp_results', 'get_domain_overview', 'get_ranked_keywords', 'find_serp_competitors', 'get_backlinks_overview', 'save_keywords', 'list_saved_keywords']) expect(methods[name]).toBeDefined()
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

  it('ships the words and region names the pages fetch', () => {
    for (const area of ['keywords', 'domain', 'backlinks']) expect(Object.keys(JSON.parse(readFileSync(join(SEO, 'app', 'features', area, 'nl.json'), 'utf8'))).length).toBeGreaterThan(10)
    const regions = JSON.parse(readFileSync(join(SEO, 'app', 'core', 'regions.json'), 'utf8'))
    expect(regions.us.or).toBe('Oregon')
  })
})
