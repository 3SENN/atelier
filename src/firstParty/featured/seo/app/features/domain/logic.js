/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Domain research without a DOM (DataForSEO Labs, so Labs countries only): a site's, folder's or page's traffic,
// keywords and pages, and who ranks across keywords. Follows OpenSEO (MIT) src/server/features/domain and shared/researchScope.ts.
import { live } from '../../core/dfs.js'
import { t, wordsFor } from '../../core/i18n.js'
import { CACHE, assertBudget, clamp, filterTerms, joinFilters, likeEscape, rangeClauses } from '../keywords/logic.js'

await wordsFor(import.meta.url)

export const SCOPES = ['subdomains', 'domain', 'subfolder', 'exact_url']
export const SCOPE_LABELS = { subdomains: 'Subdomains', domain: 'Domain', subfolder: 'Subfolder', exact_url: 'Exact URL' }

/** → { scope, hostname (no www), urlHostname, path ('' or '/a/B'), display }; a path means subfolder. */
export function parseTarget(input, scope) {
  const text = String(input ?? '').trim()
  let url
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`)
  } catch {
    url = null
  }
  if (url?.username || url?.password) throw new Error(t('Addresses with a name and password in them aren’t supported.'))
  const urlHostname = url?.hostname.toLowerCase() ?? ''
  const hostname = urlHostname.replace(/^www\./, '')
  // DataForSEO bills and then fails hosts like my_site.com or an IP: refuse them first.
  if (!/^[a-z\d-]+(\.[a-z\d-]+)*\.([a-z]{2,63}|xn--[a-z\d-]+)$/.test(hostname)) throw new Error(t('Enter a valid domain like example.com.'))
  const path = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '')
  if (scope && !SCOPES.includes(scope)) throw new Error(`Unknown scope ${scope}: use ${SCOPES.join(', ')}.`)
  if (scope === 'subfolder' && !path) throw new Error(t('Add a path to use Subfolder (e.g. example.com/blog).'))
  const s = scope ?? (path ? 'subfolder' : 'subdomains')
  return { scope: s, hostname, urlHostname, path, display: s === 'exact_url' || s === 'subfolder' ? hostname + path : hostname }
}

const hosts = (target) => [target.hostname, `www.${target.hostname}`]
export const subfolderClauses = (field, hostname, path) => joinFilters([hostname, `www.${hostname}`].flatMap((h) => [[field, 'like', `%://${likeEscape(h)}${likeEscape(path)}`], [field, 'like', `%://${likeEscape(h)}${likeEscape(path)}/%`]]), 'or')
export function keywordScope(target) {
  const rel = 'ranked_serp_element.serp_item.relative_url'
  const path = target.path || '/'
  const p = likeEscape(path)
  const pin = ['ranked_serp_element.serp_item.domain', 'in', hosts(target)]
  if (target.scope === 'domain') return [pin]
  if (target.scope === 'subfolder') return [pin, joinFilters([[rel, '=', path], [rel, 'like', `${p}/%`], [rel, 'like', `${p}?%`]], 'or')]
  if (target.scope === 'exact_url') return [pin, joinFilters([[rel, 'in', [path, `${path}/`]], [rel, 'like', `${p}?%`], [rel, 'like', `${p}/?%`]], 'or')]
  return []
}
export function pageScope(target) {
  const like = (suffixes) => [joinFilters(hosts(target).flatMap((h) => suffixes.map((s) => ['page_address', 'like', `%://${likeEscape(h)}${s}`])), 'or')]
  if (target.scope === 'domain') return like(['/%'])
  if (target.scope === 'subfolder') return [subfolderClauses('page_address', target.hostname, target.path)]
  if (target.scope === 'exact_url') return like([likeEscape(target.path || '/'), `${likeEscape(target.path || '/')}/`])
  return []
}
/** One page of a Labs list for a.target, sorted by sorts[a.sort] → { rows, total, hasMore, costUsd, cached }. */
async function labsList(path, a, sorts, expr, map, extra = {}) {
  const lim = clamp(a.limit ?? 100, 1, 1000)
  const off = Math.max(0, Number(a.offset) || 0)
  const r = await live(path, { target: a.target.hostname, location_code: a.locationCode, language_code: a.languageCode, limit: lim, offset: off, order_by: [`${sorts[a.sort] ?? sorts.traffic},${a.order === 'asc' ? 'asc' : 'desc'}`], ...extra, ...(expr ? { filters: expr } : {}) }, { feature: a.feature ?? 'domain', projectId: a.projectId ?? null, cacheMs: CACHE.domain })
  const rows = (r.result?.items ?? []).map(map).filter((x) => x.keyword ?? x.page)
  const total = r.result?.total_count ?? null
  return { rows, total, hasMore: total != null ? off + rows.length < total : rows.length === lim, costUsd: r.cost, cached: r.cached }
}
const relative = (url) => {
  try {
    const u = new URL(url)
    return `${u.pathname}${u.search}` || '/'
  } catch {
    return null
  }
}

const BUCKETS = [['1', 'pos_1'], ['2–3', 'pos_2_3'], ['4–10', 'pos_4_10'], ['11–20', 'pos_11_20'], ['21–50', 'pos_21_30 pos_31_40 pos_41_50'], ['51–100', 'pos_51_60 pos_61_70 pos_71_80 pos_81_90 pos_91_100']]
export const distribution = (m) => BUCKETS.map(([label, keys]) => ({ label, value: keys.split(' ').reduce((n, k) => n + (m?.[k] ?? 0), 0) }))
// Always the host with its subdomains: a narrower scope is only noted.
export async function domainOverview({ target, locationCode, languageCode, projectId = null, feature = 'domain' }) {
  const r = await live('dataforseo_labs/google/domain_rank_overview/live', { target: target.hostname, location_code: locationCode, language_code: languageCode, limit: 1 }, { feature, projectId, cacheMs: CACHE.domain })
  const m = r.result?.items?.[0]?.metrics ?? {}
  const o = m.organic ?? {}
  const round = (n) => (n != null ? Math.round(n) : null)
  return {
    domain: target.hostname, scope: target.scope, displayTarget: target.display,
    organicTraffic: round(o.etv), organicKeywords: round(o.count), trafficValue: o.estimated_paid_traffic_cost ?? null,
    distribution: distribution(o), hasData: (o.count ?? 0) > 0, costUsd: r.cost, cached: r.cached,
  }
}

const KEYWORD_SORT = { rank: 'ranked_serp_element.serp_item.rank_absolute', traffic: 'ranked_serp_element.serp_item.etv', volume: 'keyword_data.keyword_info.search_volume', score: 'keyword_data.keyword_properties.keyword_difficulty', cpc: 'keyword_data.keyword_info.cpc' }
/** f: { include, exclude, min/maxVol, min/maxTraffic, min/maxCpc, min/maxKd, min/maxRank }; search matches keyword or URL. */
export function keywordFilter(target, f = {}, search = '') {
  const kw = 'keyword_data.keyword'
  const s = String(search ?? '').trim()
  return assertBudget(joinFilters([
    ...keywordScope(target),
    ...filterTerms(f.include).map((w) => [kw, 'ilike', `%${likeEscape(w)}%`]),
    ...filterTerms(f.exclude).map((w) => [kw, 'not_ilike', `%${likeEscape(w)}%`]),
    ...rangeClauses('keyword_data.keyword_info.search_volume', f.minVol, f.maxVol),
    ...rangeClauses(KEYWORD_SORT.traffic, f.minTraffic, f.maxTraffic),
    ...rangeClauses(KEYWORD_SORT.cpc, f.minCpc, f.maxCpc),
    ...rangeClauses(KEYWORD_SORT.score, f.minKd, f.maxKd),
    ...rangeClauses(KEYWORD_SORT.rank, f.minRank, f.maxRank),
    s && [[kw, 'ilike', `%${likeEscape(s)}%`], 'or', ['ranked_serp_element.serp_item.url', 'ilike', `%${likeEscape(s)}%`]],
  ], 'and'))
}
export function keywordRow(item) {
  const data = item.keyword_data ?? {}
  const info = data.keyword_info ?? {}
  const el = item.ranked_serp_element ?? {}
  const serp = el.serp_item ?? {}
  const url = serp.url ?? el.url ?? null
  const position = serp.rank_absolute ?? el.rank_absolute
  const kd = data.keyword_properties?.keyword_difficulty ?? info.keyword_difficulty
  return { keyword: data.keyword ?? item.keyword, position: position != null ? Math.round(position) : null, type: serp.type ?? null, searchVolume: info.search_volume ?? null, traffic: serp.etv ?? el.etv ?? null, cpc: info.cpc ?? null, url, relativeUrl: serp.relative_url ?? el.relative_url ?? (url ? relative(url) : null), keywordDifficulty: kd != null ? Math.round(kd) : null, intent: data.search_intent_info?.main_intent ?? null }
}
export const rankedKeywords = (a) => labsList('dataforseo_labs/google/ranked_keywords/live', a, KEYWORD_SORT, keywordFilter(a.target, a.filters, a.search), keywordRow, a.itemTypes?.length ? { item_types: a.itemTypes } : {})

const PAGE_SORT = { traffic: 'metrics.organic.etv', keywords: 'metrics.organic.count' }
/** f: { include, exclude, min/maxTraffic, min/maxKeywords } */
export function pageFilter(target, f = {}, search = '') {
  const s = String(search ?? '').trim()
  return assertBudget(joinFilters([
    ...pageScope(target),
    ...filterTerms(f.include).map((w) => ['page_address', 'ilike', `%${likeEscape(w)}%`]),
    ...filterTerms(f.exclude).map((w) => ['page_address', 'not_ilike', `%${likeEscape(w)}%`]),
    ...rangeClauses(PAGE_SORT.traffic, f.minTraffic, f.maxTraffic),
    ...rangeClauses(PAGE_SORT.keywords, f.minKeywords, f.maxKeywords),
    s && ['page_address', 'ilike', `%${likeEscape(s)}%`],
  ], 'and'))
}
export const topPages = (a) => labsList('dataforseo_labs/google/relevant_pages/live', a, PAGE_SORT, pageFilter(a.target, a.filters, a.search), (i) => {
  const o = i.metrics?.organic ?? {}
  return { page: i.page_address ?? '', relativePath: relative(i.page_address), organicTraffic: o.etv ?? null, keywords: o.count ?? null, top3: (o.pos_1 ?? 0) + (o.pos_2_3 ?? 0), trafficValue: o.estimated_paid_traffic_cost ?? null }
})


export function sameSite(host, domain) {
  const [h, d] = [host, domain].map((x) => String(x ?? '').toLowerCase().replace(/^www\./, ''))
  return Boolean(d) && (h === d || h.endsWith(`.${d}`))
}
const COMPETITOR_SORT = { visibility: (a, b) => b.visibility - a.visibility, etv: (a, b) => b.etv - a.etv, avg_position: (a, b) => a.avgPosition - b.avgPosition, keywords_count: (a, b) => b.keywordsCount - a.keywordsCount }
// excludeDomains drops a site with its subdomains.
export async function serpCompetitors({ keywords, locationCode, languageCode, itemTypes = ['organic', 'local_pack'], includeSubdomains = true, limit = 50, offset = 0, excludeDomains = [], sort = 'visibility', projectId = null, feature = 'domain' }) {
  const list = [...new Set((keywords ?? []).map((k) => String(k).trim().toLowerCase()).filter(Boolean))].slice(0, 200)
  if (!list.length) throw new Error('Give at least one keyword.')
  const r = await live('dataforseo_labs/google/serp_competitors/live', { keywords: list, location_code: locationCode, language_code: languageCode, item_types: itemTypes, include_subdomains: includeSubdomains, limit: clamp(limit, 1, 1000), offset: Math.max(0, Number(offset) || 0) }, { feature, projectId, cacheMs: CACHE.domain })
  const rows = (r.result?.items ?? []).filter((i) => i.domain && !excludeDomains.some((d) => sameSite(i.domain, d))).map((i) => ({ domain: i.domain, avgPosition: i.avg_position ?? null, medianPosition: i.median_position ?? null, visibility: i.visibility ?? 0, etv: i.etv ?? 0, keywordsCount: i.keywords_count ?? 0 }))
  return { rows: rows.sort(COMPETITOR_SORT[sort] ?? COMPETITOR_SORT.visibility), total: r.result?.total_count ?? null, costUsd: r.cost, cached: r.cached }
}
