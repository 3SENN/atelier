/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Research rules without a DOM, shared by the pages, seo-research and the domain and backlinks areas (OpenSEO keywords).
// Kinds: 'saved-keyword' (sk_ + hash of project, market, keyword) and 'research' (r_ + hash of project, tool, key: a kept lookup).
import * as db from '../../core/db.js'
import { IN_PROGRESS, get, live, post } from '../../core/dfs.js'
import { formatMoney, t, wordsFor } from '../../core/i18n.js'
import { DEFAULT_LOCATION_CODE, country, isLabs, isoFor, languageLabel, placeList } from '../../core/markets.js'

await wordsFor(import.meta.url)

const HOUR = 3_600_000
export const CACHE = { research: 24 * HOUR, metrics: 24 * HOUR, serp: 12 * HOUR, domain: 12 * HOUR, backlinks: 6 * HOUR }
export const LIMITS = [150, 300, 500]

// DataForSEO list prices in USD (OpenSEO pricing.ts).
export const PRICE = { labsTask: 0.012, labsRow: 0.00012, ads: 0.09, blTask: 0.024, blRow: 0.000036 }
export const labsUsd = (rows = 0, clickstream = false) => (PRICE.labsTask + rows * PRICE.labsRow) * (clickstream ? 2 : 1)
export const backlinksUsd = (rows = 0) => PRICE.blTask + rows * PRICE.blRow
const OPERATOR = /(allinanchor|allintext|allintitle|allinurl|cache|define|definition|filetype|id|inanchor|info|intext|intitle|inurl|link|site):/i
/** A Google read: pages of 10, high priority doubles it, search operators cost five times as much. */
export const serpUsd = (depth = 10, keyword = '', finalUrls = false) => (0.0012 + (Math.ceil(clamp(depth, 10, 100) / 10) - 1) * 0.00045) * (finalUrls ? 1 : 2) * (OPERATOR.test(keyword) ? 5 : 1)
export function researchUsd({ locationCode, mode = 'auto', limit = 150, clickstream = false, local = false, keyword = '' }) {
  if (!isLabs(locationCode)) return PRICE.ads
  const cs = clickstream && !local
  return (hasWildcard(keyword) || mode !== 'auto' ? labsUsd(limit, cs) : 2 * labsUsd(Math.ceil(limit / 2), cs) + labsUsd(limit, cs)) + (local ? PRICE.ads : 0)
}
export function metricsUsd(n, locationCode, { local = false, clickstream = false } = {}) {
  const batches = Math.max(1, Math.ceil(n / BATCH))
  return batches * (isLabs(locationCode) ? labsUsd(Math.min(n, BATCH), clickstream && !local) + (local ? PRICE.ads : 0) : PRICE.ads)
}

export const clamp = (n, min, max) => Math.min(max, Math.max(min, Number(n) || 0))
export const normKeyword = (k) => String(k ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export function meter() {
  const m = { costUsd: 0, cached: true, add: (r) => ((m.costUsd += r.cost), (m.cached &&= r.cached), r) }
  return m
}
/** cyrb53: the same input always gets the same id. */
export function hashText(text) {
  let a = 0xdeadbeef
  let b = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 2654435761)
    b = Math.imul(b ^ text.charCodeAt(i), 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return (b >>> 0).toString(36).padStart(7, '0') + (a >>> 0).toString(36).padStart(7, '0')
}

// DataForSEO filters: [field, op, value] joined by 'and' / 'or', 8 conditions at most (OpenSEO filters.ts).
export const likeEscape = (s) => String(s).replace(/[\\%_]/g, (m) => `\\${m}`)
export const filterTerms = (v) => String(v ?? '').toLowerCase().split(/[,+]/).map((s) => s.trim()).filter(Boolean)
export function joinFilters(clauses, op = 'and') {
  const list = clauses.filter(Boolean)
  return list.length === 0 ? null : list.length === 1 ? list[0] : list.flatMap((c, i) => (i ? [op, c] : [c]))
}
export const countConditions = (e) => (!Array.isArray(e) ? 0 : typeof e[0] === 'string' ? 1 : e.reduce((n, p) => n + countConditions(p), 0))
export function rangeClauses(field, min, max) {
  const ok = (v) => v !== '' && v !== null && v !== undefined && Number.isFinite(Number(v))
  return [ok(min) && [field, '>=', Number(min)], ok(max) && [field, '<=', Number(max)]].filter(Boolean)
}
export function assertBudget(expr) {
  const n = countConditions(expr)
  if (n > 8) throw new Error(t('Too many filters ({n} of {max}). Remove some and try again.', { n, max: 8 }))
  return expr
}

// Countries where Labs serves more than one language (OpenSEO MULTI_LANGUAGE_LOCATIONS); others only their own.
const MULTI = { 2012: ['ar', 'fr'], 2056: ['de', 'fr', 'nl'], 2124: ['en', 'fr'], 2196: ['el', 'en'], 2300: ['el', 'en'], 2344: ['en', 'zh-TW'], 2356: ['en', 'hi'], 2360: ['en', 'id'], 2376: ['ar', 'he'], 2458: ['en', 'ms'], 2504: ['ar', 'fr'], 2586: ['en', 'ur'], 2608: ['en', 'tl'], 2702: ['en', 'zh-CN'], 2756: ['de', 'fr', 'it'], 2784: ['ar', 'en'], 2804: ['ru', 'uk'], 2818: ['ar', 'en'], 2840: ['en', 'es'], 2704: ['en', 'vi'] }
const homeLanguage = (loc) => country(loc)?.languageCode ?? 'en'
export const languageOptions = (loc) => (MULTI[loc] ?? [homeLanguage(loc)]).map((code) => ({ code, label: languageLabel(code) }))
/** Keyword data takes only a country's own languages (a wrong pair is a charged failure), so others fall back. */
export const dataLanguage = (loc, lang) => (languageOptions(loc).some((o) => o.code === lang) ? lang : homeLanguage(loc))
// A new country brings its own language.
export function resolveMarket(args, project) {
  const base = { locationCode: project?.locationCode ?? DEFAULT_LOCATION_CODE, languageCode: project?.languageCode ?? 'en' }
  const locationCode = Number(args?.locationCode) || base.locationCode
  return { locationCode, languageCode: args?.languageCode || (locationCode === base.locationCode ? base.languageCode : homeLanguage(locationCode)) }
}
// For Labs-only tools a project market Labs can't serve becomes the United States.
export function resolveLabsMarket(args, project) {
  const served = project && isLabs(project.locationCode) && languageOptions(project.locationCode).some((o) => o.code === project.languageCode)
  return resolveMarket(args, served ? project : null)
}
export function assertLabs(loc) {
  if (!isLabs(loc)) throw new Error(t('Domain data isn’t available for this country: DataForSEO Labs doesn’t cover it. Keyword research and rank tracking work.'))
}
export function assertLanguage(loc, lang) {
  if (lang && isLabs(loc) && !languageOptions(loc).some((o) => o.code === lang)) throw new Error(`Language '${lang}' is not available for this location. Available: ${languageOptions(loc).map((o) => o.code).join(', ')}.`)
}
// An ISO 3166 number (840) is read as DataForSEO's (2840), with a note.
export function readLocationCode(code) {
  if (code === undefined || code === null || code === '') return {}
  const n = Number(code)
  if (country(n)) return { locationCode: n }
  if (n > 0 && n < 1000 && country(2000 + n)) return { locationCode: 2000 + n, note: `locationCode ${n} read as ${2000 + n} (${country(2000 + n).label})` }
  throw new Error(`Unsupported location code ${code}. Use a country code such as 2840 (United States) or 2826 (United Kingdom); for a city or region pass locationName from search_serp_locations.`)
}
// Google Ads takes fewer languages, some under other names; an unknown one fails the task, none means English.
const ADS_LANGUAGES = new Set('ar bn bg ca zh_CN zh_TW hr cs da nl en et fa fi fr de el iw hi hu is id it ja ko lv lt ms no pl pt ro ru sr sk sl es sv tl ta te th tr uk ur vi'.split(' '))
const ADS_ALIASES = { nb: 'no', he: 'iw', 'zh-CN': 'zh_CN', 'zh-TW': 'zh_TW' }
export const adsLanguage = (lang) => (ADS_LANGUAGES.has(ADS_ALIASES[lang] ?? lang) ? (ADS_ALIASES[lang] ?? lang) : undefined)
export const isAdsKeyword = (k) => k.length <= 80 && k.split(/\s+/).length <= 10 && !/[!@%,*(){}<>|^~;=?`]|\p{Extended_Pictographic}/u.test(k)

// Places inside a country live in core (markets.js), shared with rank and local.
export { foldText, placeList, rankPlaces, searchPlaces } from '../../core/markets.js'
// A place outside the list is refused before anything is paid.
export async function assertPlace(loc, name) {
  if (!(await placeList(loc)).some((p) => p[0] === name)) throw new Error(t('“{place}” isn’t a city, county or region we can find in {country}.', { place: placeLabel(name), country: country(loc)?.label ?? '?' }))
}
export const placeLabel = (name) => String(name ?? '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, -1).join(', ') || String(name ?? '')

export function normalizeIntent(raw) {
  const v = String(raw ?? '').toLowerCase()
  return ['informational', 'commercial', 'transactional', 'navigational'].find((x) => v.includes(x.slice(0, 5))) ?? null
}
// DataForSEO sends months newest first.
const toTrend = (list) => (list ?? []).map((m) => ({ year: m.year ?? 0, month: m.month ?? 0, searchVolume: m.search_volume ?? 0 })).sort((a, b) => a.year - b.year || a.month - b.month)
// Clickstream volumes win when they were bought.
export function labsRow(item) {
  const cs = item.keyword_info_normalized_with_clickstream
  const info = cs?.search_volume != null ? cs : item.keyword_info
  return { keyword: normKeyword(item.keyword), searchVolume: info?.search_volume ?? null, trend: toTrend(info?.monthly_searches), cpc: item.keyword_info?.cpc ?? null, competition: item.keyword_info?.competition ?? null, keywordDifficulty: item.keyword_properties?.keyword_difficulty ?? null, intent: normalizeIntent(item.search_intent_info?.main_intent), serpFeatures: item.serp_info?.serp_item_types ?? [], results: item.serp_info?.se_results_count ?? null }
}
// Ads has no difficulty or intent; its competition 0–100 becomes 0–1.
export function adsRow(item) {
  return { ...emptyRow(normKeyword(item.keyword)), searchVolume: item.search_volume ?? null, trend: toTrend(item.monthly_searches), cpc: item.cpc ?? null, competition: item.competition_index != null ? item.competition_index / 100 : null }
}
const emptyRow = (keyword) => ({ keyword, searchVolume: null, trend: [], cpc: null, competition: null, keywordDifficulty: null, intent: null, serpFeatures: [], results: null })
const uniqueRows = (items, map) => interleave((items ?? []).filter((i) => i?.keyword).map(map), [], Infinity)
// Alternated, so one source can't crowd out the other.
export function interleave(first, second, limit) {
  const out = []
  const seen = new Set()
  for (let i = 0; i < Math.max(first.length, second.length) && out.length < limit; i++) {
    for (const row of [first[i], second[i]]) if (row && !seen.has(row.keyword) && out.length < limit) seen.add(row.keyword) && out.push(row)
  }
  return out
}

// "best * for dogs": suggestions for the longest literal stretch, kept to full matches at word boundaries.
export const hasWildcard = (seed) => String(seed ?? '').includes('*')
export const wildcardAnchor = (seed) => String(seed).split('*').map((p) => p.trim().replace(/\s+/g, ' ')).reduce((a, b) => (b.length > a.length ? b : a), '')
export function wildcardError(seed, loc) {
  if (!hasWildcard(seed)) return null
  if (!wildcardAnchor(seed)) return t('Add at least one word besides *, like best * for dogs.')
  return isLabs(loc) ? null : t('Wildcard search isn’t available for this country.')
}
export function wildcardFilters(seed) {
  const p = String(seed).replace(/\s+/g, ' ').replace(/\*+/g, '*').split('*').map(likeEscape).join('%')
  return joinFilters([p, `${p} %`, `% ${p}`, `% ${p} %`].map((v) => ['keyword', 'like', v]), 'or')
}

// Auto blends phrase matches and category ideas (related when thin); Ads outside Labs; a place swaps in local volumes.
export async function researchKeywords(input) {
  const seed = normKeyword(input.keyword)
  if (!seed) throw new Error(t('Type a keyword to research.'))
  const locationCode = Number(input.locationCode) || DEFAULT_LOCATION_CODE
  const languageCode = dataLanguage(locationCode, input.languageCode)
  const locationName = input.locationName || null
  const labs = isLabs(locationCode)
  const limit = clamp(input.limit || 150, 1, 1000)
  const problem = wildcardError(seed, locationCode)
  if (problem) throw new Error(problem)
  const wildcard = hasWildcard(seed)
  const mode = wildcard ? 'suggestions' : ['related', 'suggestions', 'ideas'].includes(input.mode) ? input.mode : 'auto'
  if (locationName) await assertPlace(locationCode, locationName)
  const m = meter()
  const opts = { feature: input.feature ?? 'keywords', projectId: input.projectId ?? null, cacheMs: CACHE.research }
  // Clickstream doubles the price, and a place replaces volumes anyway.
  const base = { location_code: locationCode, language_code: languageCode, include_clickstream_data: labs && !locationName && Boolean(input.clickstream), include_serp_info: true, ignore_synonyms: !input.group }
  const call = async (path, task) => m.add(await live(`dataforseo_labs/google/${path}/live`, { ...base, ...task }, opts)).result
  const fetch = async (source, max, filters) => {
    if (source === 'related') return uniqueRows((await call('related_keywords', { keyword: seed, limit: max, depth: 3 }))?.items?.map((i) => i.keyword_data), labsRow)
    if (source === 'ideas') return uniqueRows((await call('keyword_ideas', { keywords: [seed], limit: max, closely_variants: false }))?.items, labsRow)
    const r = await call('keyword_suggestions', { keyword: wildcard ? wildcardAnchor(seed) : seed, limit: max, include_seed_keyword: !filters, exact_match: false, ...(filters ? { filters } : {}) })
    // The searched keyword goes first, so it is always a row.
    return uniqueRows(r?.seed_keyword_data ? [r.seed_keyword_data, ...(r.items ?? [])].slice(0, max) : r?.items, labsRow)
  }
  let rows
  let source = mode
  let usedFallback = false
  if (!labs) {
    // Ads ideas have no limit parameter (one flat fee): cut here.
    const { tasks } = m.add(await post('keywords_data/google_ads/keywords_for_keywords/live', [{ keywords: [seed], location_code: locationCode, language_code: adsLanguage(languageCode), sort_by: 'search_volume' }], opts))
    rows = uniqueRows(tasks[0]?.result, adsRow).slice(0, limit)
    source = 'google_ads'
  } else if (mode !== 'auto') rows = await fetch(mode, limit, wildcard ? wildcardFilters(seed) : undefined)
  else {
    // Settled, so a failed half doesn't hide what the other half spent.
    const [a, b] = await Promise.allSettled([fetch('suggestions', Math.ceil(limit / 2)), fetch('ideas', Math.ceil(limit / 2))])
    if (a.status === 'rejected' || b.status === 'rejected') throw a.reason ?? b.reason
    rows = interleave(a.value, b.value, limit)
    source = 'blended'
    if (rows.filter((r) => r.keyword !== seed).length < 5) {
      rows = interleave(rows, await fetch('related', limit), limit)
      usedFallback = true
    }
  }
  if (locationName && rows.length) {
    const local = await adsVolumes(rows.map((r) => r.keyword), { locationCode, locationName, languageCode, opts, m })
    // Never the national numbers under a city's name: missing stays empty.
    rows = rows.map((row) => ({ ...row, searchVolume: null, trend: [], cpc: null, competition: null, ...pick(local.get(row.keyword), ['searchVolume', 'trend', 'cpc', 'competition']) }))
  }
  return { seed, rows, source, usedFallback, costUsd: m.costUsd, cached: m.cached, locationCode, languageCode, locationName }
}
const pick = (o, keys) => (o ? Object.fromEntries(keys.map((k) => [k, o[k]])) : {})

async function adsVolumes(keywords, { locationCode, locationName, languageCode, opts, m }) {
  const ok = keywords.filter(isAdsKeyword)
  const out = new Map()
  for (let i = 0; i < ok.length; i += 1000) {
    const { tasks } = m.add(await post('keywords_data/google_ads/search_volume/live', [{ keywords: ok.slice(i, i + 1000), ...(locationName ? { location_name: locationName } : { location_code: locationCode }), language_code: adsLanguage(languageCode) }], opts))
    for (const row of uniqueRows(tasks[0]?.result, adsRow)) out.set(row.keyword, row)
  }
  return out
}

const BATCH = 700
// Every keyword gets a row, so a refresh leaves nothing stale.
export async function keywordMetrics({ keywords, locationCode, languageCode, locationName = null, clickstream = false, projectId = null, feature = 'keywords' }) {
  const list = [...new Set((keywords ?? []).map(normKeyword).filter(Boolean))]
  const loc = Number(locationCode) || DEFAULT_LOCATION_CODE
  const lang = dataLanguage(loc, languageCode)
  if (locationName && list.length) await assertPlace(loc, locationName)
  const opts = { feature, projectId, cacheMs: CACHE.metrics }
  const m = meter()
  const rows = []
  for (let i = 0; i < list.length; i += BATCH) {
    const batch = list.slice(i, i + BATCH)
    const ads = !isLabs(loc) || locationName ? await adsVolumes(batch, { locationCode: loc, locationName, languageCode: lang, opts, m }) : null
    const labs = isLabs(loc) ? new Map(uniqueRows(m.add(await live('dataforseo_labs/google/keyword_overview/live', { keywords: batch, location_code: loc, language_code: lang, include_clickstream_data: Boolean(clickstream) && !locationName, include_serp_info: true }, opts)).result?.items, labsRow).map((r) => [r.keyword, r])) : null
    for (const k of batch) {
      const l = labs?.get(k)
      const a = ads?.get(k)
      // Ads folds close variants together; nationally a folded keyword keeps what it had.
      if (ads && !a && !locationName && !labs && isAdsKeyword(k)) continue
      rows.push(ads ? { ...emptyRow(k), ...a, keyword: k, ...pick(l, ['keywordDifficulty', 'intent', 'serpFeatures', 'results']) } : (l ?? emptyRow(k)))
    }
  }
  return { rows, costUsd: m.costUsd, cached: m.cached, missing: rows.filter((r) => r.searchVolume === null).length }
}

// High-priority reads answer google.com/goto redirects; their site is in the breadcrumb.
export function isGoogleRedirect(url) {
  try {
    const u = new URL(url)
    return /^(www\.)?google(\.com?)?\.[a-z]{2,3}$/.test(u.hostname) && u.pathname === '/goto'
  } catch {
    return false
  }
}
export function resultDomain(item) {
  const plain = String(item?.domain ?? '').replace(/^www\./, '')
  if (!isGoogleRedirect(item?.url)) return plain
  const first = String(item.breadcrumb ?? '').split('›')[0].trim()
  try {
    return new URL(/^https?:\/\//i.test(first) ? first : `https://${first}`).hostname.replace(/^www\./, '')
  } catch {
    return plain
  }
}
const FEATURE_NAMES = { ai_overview: 'AI overview', paid: 'Ads', knowledge_graph: 'Knowledge panel', twitter: 'X posts' }
export const featureName = (type) => t(FEATURE_NAMES[type] ?? String(type ?? '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()))

export function parseSerp(result) {
  const out = { keyword: result?.keyword ?? '', total: result?.se_results_count ?? null, checkUrl: result?.check_url ?? null, features: [], organic: [], snippet: null, paa: [], related: [], ai: null, local: [] }
  const counts = new Map()
  const site = (i) => ({ title: i.title ?? '', url: i.url ?? '', domain: resultDomain(i) })
  for (const item of result?.items ?? []) {
    const type = item.type
    counts.set(type, (counts.get(type) ?? 0) + 1)
    if (type === 'organic') out.organic.push({ rank: item.rank_group ?? out.organic.length + 1, ...site(item), description: item.description ?? '', breadcrumb: item.breadcrumb ?? '', redirect: isGoogleRedirect(item.url) })
    else if (type === 'featured_snippet') out.snippet = { ...site(item), description: item.description ?? '' }
    else if (type === 'people_also_ask') out.paa.push(...(item.items ?? []).map((q) => ({ question: q.title ?? '', url: q.expanded_element?.[0]?.url ?? null, domain: q.expanded_element?.[0]?.domain ?? null, answer: q.expanded_element?.[0]?.description ?? null })))
    else if (type === 'related_searches') out.related.push(...(item.items ?? []).filter((s) => typeof s === 'string'))
    else if (type === 'ai_overview') out.ai = { text: (item.items ?? []).map((x) => x.text ?? '').filter(Boolean).join('\n\n').slice(0, 4000), references: (item.references ?? []).map(site) }
    else if (type === 'local_pack') out.local.push({ ...site(item), rating: item.rating?.value ?? null, votes: item.rating?.votes_count ?? null, phone: item.phone ?? null })
  }
  out.features = [...counts].filter(([type]) => type !== 'organic').map(([type, count]) => ({ type, name: featureName(type), count }))
  return out
}

// A queued task whose receipt is kept 12 hours, so asking again (even mid-run) never pays twice.
export async function serpLookup({ keyword, locationCode, languageCode, locationName = null, device = 'desktop', depth = 10, finalUrls = false, projectId = null, feature = 'serp', waitMs = 40_000 }) {
  const kw = normKeyword(keyword)
  if (!kw) throw new Error(t('Type a keyword.'))
  const loc = Number(locationCode) || DEFAULT_LOCATION_CODE
  const d = Math.ceil(clamp(depth, 10, 100) / 10) * 10
  if (locationName) await assertPlace(loc, locationName)
  const mobile = device === 'mobile'
  const task = { keyword: kw, ...(locationName ? { location_name: locationName } : { location_code: loc }), language_code: languageCode || homeLanguage(loc), device: mobile ? 'mobile' : 'desktop', os: mobile ? 'android' : 'windows', depth: d, resolve_poisoned_results: true, ...(finalUrls ? {} : { priority: 2 }) }
  const keyFor = (x) => `seo-serp:${hashText(JSON.stringify({ ...task, depth: x }))}`
  // A deeper read answers a shallower question too.
  for (let x = d; x <= 100; x += 10) {
    const hit = await db.cacheGet(keyFor(x), CACHE.serp).catch(() => null)
    if (hit?.value?.serp) return { status: 'done', serp: hit.value.serp, depth: x, costUsd: 0, cached: true }
  }
  let taskId = (await db.cacheGet(keyFor(d), CACHE.serp).catch(() => null))?.value?.taskId
  let costUsd = 0
  if (!taskId) {
    const { tasks, cost } = await post('serp/google/organic/task_post', [task], { feature, projectId })
    costUsd = cost
    taskId = tasks[0]?.id
    if (!taskId) throw new Error(t('DataForSEO didn’t start the search. Try again.'))
    await db.cachePut(keyFor(d), { taskId }).catch(() => undefined)
  }
  for (const until = Date.now() + waitMs; ; await sleep(3000)) {
    const done = (await get(`serp/google/organic/task_get/advanced/${taskId}`, { feature, projectId })).tasks[0]
    if (done && !IN_PROGRESS.has(done.status_code)) {
      const serp = parseSerp(done.result?.[0])
      // An empty page is often Google hiccuping: forget the receipt so the next try reads again.
      await db.cachePut(keyFor(d), serp.organic.length || serp.features.length ? { taskId, serp } : null).catch(() => undefined)
      return { status: 'done', serp, depth: d, costUsd, cached: false }
    }
    if (Date.now() + 3000 > until) return { status: 'processing', taskId, depth: d, costUsd }
  }
}

export const lookupId = (projectId, tool, key) => `r_${hashText(`${projectId}\n${tool}\n${key}`)}`
export const lookupLabel = (first, loc, place) => `${first} · ${country(loc)?.iso ?? ''}${place ? ` · ${placeLabel(place).split(',')[0]}` : ''}`
// Keeps 30 lookups per tool, each with 12 parts (a tab, a page of rows): reopening one is free.
export async function openLookup(projectId, tool, key, { label, input } = {}) {
  const id = lookupId(projectId, tool, key)
  const had = await db.update('research', id, (r) => ({ ...r, at: Date.now(), label: label ?? r.label, input: input ?? r.input }))
  if (had) return had
  const made = await db.put('research', { id, projectId, tool, key, label: label ?? key, input: input ?? null, at: Date.now(), costUsd: 0, parts: {} })
  for (const old of (await listLookups(projectId, tool, Infinity)).slice(30)) await db.remove('research', old.id)
  return made
}
export async function lookupPart(entryId, part, fetch, { fresh = false } = {}) {
  const kept = entryId && !fresh ? (await db.get('research', entryId))?.parts?.[part] : null
  if (kept) return { ...kept.data, savedAt: kept.at }
  const data = await fetch()
  if (entryId) {
    await db.update('research', entryId, (r) => {
      const parts = { ...r.parts, [part]: { at: Date.now(), data } }
      for (const k of Object.keys(parts).sort((a, b) => parts[b].at - parts[a].at).slice(12)) delete parts[k]
      return { ...r, parts, costUsd: (r.costUsd ?? 0) + (data?.costUsd ?? 0) }
    })
  }
  return data
}
export const hasPart = async (projectId, tool, key, part) => Boolean((await db.get('research', lookupId(projectId, tool, key)))?.parts?.[part])
export const listLookups = (projectId, tool, limit = 30) => db.list('research', { projectId, byTime: true, limit, filter: tool ? (r) => r.tool === tool : undefined })

export const savedId = (projectId, keyword, loc, lang) => `sk_${hashText(`${projectId}\n${loc}\n${lang}\n${normKeyword(keyword)}`)}`
export function normalizeTags(tags) {
  const seen = new Set()
  return (Array.isArray(tags) ? tags : String(tags ?? '').split(',')).map((x) => String(x ?? '').trim().replace(/\s+/g, ' ').slice(0, 40)).filter((x) => x && !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase()))
}
const TONES = ['slate', 'rose', 'amber', 'lime', 'emerald', 'sky', 'violet', 'fuchsia']
export const tagTone = (tag) => TONES[parseInt(hashText(String(tag).toLowerCase()).slice(-4), 36) % TONES.length]
const METRICS = ['searchVolume', 'cpc', 'competition', 'keywordDifficulty', 'intent', 'trend', 'serpFeatures']

// A keyword saved before keeps its record and gains the tags.
export async function saveKeywords(projectId, rows, { locationCode, languageCode, tags = [], tagsMode = 'append', note, source = 'research' } = {}) {
  const loc = Number(locationCode) || DEFAULT_LOCATION_CODE
  const lang = languageCode || homeLanguage(loc)
  const byId = new Map()
  for (const row of rows ?? []) {
    const keyword = normKeyword(typeof row === 'string' ? row : row?.keyword)
    if (keyword && keyword.length <= 200) byId.set(savedId(projectId, keyword, loc, lang), typeof row === 'string' ? { keyword } : { ...row, keyword })
  }
  const now = Date.now()
  const saved = []
  let added = 0
  for (const [id, row] of byId) {
    const old = await db.get('saved-keyword', id)
    if (!old) added++
    const metrics = pick(row, METRICS.filter((k) => row[k] !== undefined))
    saved.push({ ...(old ?? { id, projectId, keyword: row.keyword, locationCode: loc, languageCode: lang, ...pick(emptyRow(), METRICS), note: '', source, at: now, metricsAt: null }), ...metrics, ...(Object.keys(metrics).length ? { metricsAt: now } : {}), tags: normalizeTags(tagsMode === 'replace' ? tags : [...(old?.tags ?? []), ...normalizeTags(tags)]), ...(note !== undefined ? { note: String(note).slice(0, 2000) } : {}) })
  }
  await db.putMany('saved-keyword', saved)
  return { added, updated: saved.length - added, saved }
}
export async function listSaved(projectId, { search = '', tags = [], locationCode } = {}) {
  const q = normKeyword(search)
  const want = normalizeTags(tags).map((x) => x.toLowerCase())
  return (await db.list('saved-keyword', { projectId, byTime: true })).filter((r) => (!q || r.keyword.includes(q)) && (!want.length || (r.tags ?? []).some((x) => want.includes(x.toLowerCase()))) && (!locationCode || r.locationCode === Number(locationCode)))
}
export function tagSummary(rows) {
  const counts = new Map()
  for (const r of rows) for (const tag of r.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  return [...counts].map(([tag, count]) => ({ tag, count, tone: tagTone(tag) })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
}
export async function removeSaved(ids) {
  for (const id of ids) await db.remove('saved-keyword', id)
  return ids.length
}
// change: { note?, tags?, addTags?, removeTags?, renameTag?: [from, to ('' removes)] }
export async function updateSaved(ids, change) {
  const drop = normalizeTags(change.removeTags ?? []).map((x) => x.toLowerCase())
  const [from, to] = change.renameTag ?? []
  const out = []
  for (const id of ids) {
    const next = await db.update('saved-keyword', id, (r) => {
      let tags = normalizeTags([...(change.tags ?? r.tags ?? []), ...(change.addTags ?? [])]).filter((x) => !drop.includes(x.toLowerCase()))
      if (from) tags = normalizeTags(tags.map((x) => (x.toLowerCase() === from.toLowerCase() ? to : x)))
      return { ...r, tags, ...(change.note !== undefined ? { note: String(change.note).slice(0, 2000) } : {}) }
    })
    if (next) out.push(next)
  }
  return out
}
export async function renameTag(projectId, from, to) {
  const rows = (await db.list('saved-keyword', { projectId })).filter((r) => (r.tags ?? []).some((x) => x.toLowerCase() === from.toLowerCase()))
  return (await updateSaved(rows.map((r) => r.id), { renameTag: [from, to] })).length
}
export async function refreshSaved(records, { projectId = null, clickstream = false, feature = 'keywords' } = {}) {
  const groups = Map.groupBy(records, (r) => `${r.locationCode}|${r.languageCode}`)
  const out = []
  let costUsd = 0
  let missing = 0
  for (const list of groups.values()) {
    const res = await keywordMetrics({ keywords: list.map((r) => r.keyword), locationCode: list[0].locationCode, languageCode: list[0].languageCode, clickstream, projectId, feature })
    costUsd += res.costUsd
    missing += res.missing
    const by = new Map(res.rows.map((r) => [r.keyword, r]))
    for (const r of list) if (by.has(r.keyword)) out.push({ ...r, ...pick(by.get(r.keyword), METRICS), metricsAt: Date.now() })
  }
  await db.putMany('saved-keyword', out)
  return { updated: out.length, costUsd, missing }
}
// One per line or a CSV's first column, a "keyword(s)" header skipped.
export function parseImport(text, max = 2000) {
  const seen = new Set()
  return String(text ?? '').split(/\r?\n/).map((line) => {
    const m = /[,;\t]/.test(line) ? line.match(/^\s*"((?:[^"]|"")*)"|^([^,;\t]*)/) : null
    return normKeyword(m ? (m[1] ?? m[2] ?? '').replace(/""/g, '"') : line)
  }).filter((k) => k && !/^keywords?$/.test(k) && !seen.has(k) && seen.add(k)).slice(0, max)
}
// The Rank page reads ?track=, one keyword per line, so commas stay inside a keyword.
export const trackHref = (projectId, keywords) => `#/p/${encodeURIComponent(projectId)}/rank?${new URLSearchParams({ track: keywords.map(normKeyword).join('\n') })}`

const gscSeeds = new Map()
// Free seeds: Search Console queries ranking 4–6 or 11–20, then the project's topics.
export async function suggestedSeeds(projectId) {
  const out = []
  const add = (keyword, reason) => {
    const k = normKeyword(keyword)
    if (k && k.split(' ').length <= 3 && out.length < 10 && !out.some((s) => s.keyword === k)) out.push({ keyword: k, reason })
  }
  let connected = false
  try {
    const google = await import('../google/logic.js')
    connected = Boolean((await google.googleSummary(projectId))?.searchConsole)
    if (connected) {
      const hit = gscSeeds.get(projectId)
      const rows = hit && Date.now() - hit.at < HOUR ? hit.rows : google.bestPagePerQuery((await google.gscQuery(projectId, { dimensions: ['query', 'page'], dateRange: 'last_28_days', rowLimit: 25_000 })).rows).sort((a, b) => b.impressions - a.impressions)
      if (rows !== hit?.rows) gscSeeds.set(projectId, { at: Date.now(), rows })
      rows.filter((r) => r.position >= 3.5 && r.position < 6.5).slice(0, 3).forEach((r) => add(r.query, 'close_to_top_three'))
      rows.filter((r) => r.position >= 10.5 && r.position < 20.5).slice(0, 3).forEach((r) => add(r.query, 'close_to_page_one'))
    }
  } catch {
    // No Search Console suggestions; the topics still come.
  }
  const context = await db.get('context', projectId).catch(() => null)
  const topics = await db.list('topic', { projectId }).catch(() => [])
  for (const name of [...(context?.researchKeywords ?? []), ...(context?.suggestedTopics ?? []).map((x) => x?.name), ...topics.map((x) => x?.name ?? x?.topic)]) add(name, 'from_your_site')
  return { suggestions: out, searchConsoleConnected: connected }
}

// The dashboard's Research card (IndexedDB only).
export async function overview(projectId) {
  const [saved, lookups] = await Promise.all([db.count('saved-keyword', { projectId }), listLookups(projectId, null, Infinity)])
  if (!saved && !lookups.length) return null
  return {
    title: t('Research'),
    href: 'saved',
    stats: [{ label: t('Saved keywords'), value: saved }, { label: t('Lookups'), value: lookups.length }, { label: t('Spent on research'), value: formatMoney(lookups.reduce((n, r) => n + (r.costUsd ?? 0), 0)) }],
    note: lookups[0] ? t('Last: {what}', { what: lookups[0].label }) : null,
    updatedAt: lookups[0]?.at ?? null,
  }
}
