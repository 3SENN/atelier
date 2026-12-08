/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// seo-research: OpenSEO's keyword, SERP, domain and backlink tools on the app's own logic. Nothing here asks the person:
// paid calls report costUsd, and lookups land in the app's history (same keys as the pages), so the app reopens them free.
import { countryByIso } from '/app/core/markets.js'
import { resolveProject } from '/app/features/projects/logic.js'
import * as B from '/app/features/backlinks/logic.js'
import * as D from '/app/features/domain/logic.js'
import * as K from '/app/features/keywords/logic.js'

const r2 = (n) => (n == null ? null : Math.round(n * 100) / 100)
const kwRow = (r, trend) => ({ keyword: r.keyword, searchVolume: r.searchVolume, keywordDifficulty: r.keywordDifficulty, cpc: r2(r.cpc), competition: r2(r.competition), intent: r.intent, ...(trend && { trend: r.trend?.map((m) => m.searchVolume) }) })
const spent = (d) => (d.savedAt ? { costUsd: 0, fromHistory: new Date(d.savedAt).toISOString() } : { costUsd: r2(d.costUsd ?? 0) })
const total = (list) => r2(list.reduce((n, r) => n + (r.costUsd ?? 0), 0))
const label = K.lookupLabel
const kept = async (projectId, tool, key, info, part, fetch, fresh) => K.lookupPart((await K.openLookup(projectId, tool, key, info)).id, part, fetch, { fresh })

/** The project and its market; labs refuses countries Labs lacks; Google results take any language. */
async function market(input, labs = false, anyLanguage = false) {
  const project = await resolveProject(input.project)
  const read = K.readLocationCode(input.locationCode)
  const m = (labs ? K.resolveLabsMarket : K.resolveMarket)({ locationCode: read.locationCode, languageCode: input.languageCode }, project)
  if (labs) K.assertLabs(m.locationCode)
  if (!anyLanguage) K.assertLanguage(m.locationCode, m.languageCode)
  if (input.locationName) await K.assertPlace(m.locationCode, input.locationName)
  return { project, locationCode: m.locationCode, languageCode: K.dataLanguage(m.locationCode, m.languageCode), locationName: input.locationName || undefined, note: read.note }
}

export async function research_keywords(input) {
  const { project, ...m } = await market(input)
  const results = []
  for (const seed of (input.seeds ?? []).map(K.normKeyword)) {
    const q = { keyword: seed, locationCode: m.locationCode, languageCode: m.languageCode, locationName: m.locationName, mode: input.mode ?? 'auto', limit: input.resultLimit ?? 150, clickstream: Boolean(input.includeClickstreamData), group: Boolean(input.groupKeywords) }
    try {
      const d = await kept(project.id, 'keywords', JSON.stringify(q), { label: label(seed, m.locationCode, m.locationName), input: q }, 'rows', () => K.researchKeywords({ ...q, projectId: project.id }), input.fresh)
      results.push({ seed, ok: true, source: d.source, usedFallback: d.usedFallback, rows: d.rows.map((r) => kwRow(r)), ...spent(d) })
    } catch (err) {
      results.push({ seed, ok: false, error: err.message })
    }
  }
  return { ...m, results, costUsd: total(results) }
}

const METRIC_SORT = { keyword_difficulty: 'keywordDifficulty', cpc: 'cpc', competition: 'competition' }
export async function get_keyword_metrics(input) {
  const { project, ...m } = await market(input)
  const keywords = [...new Set((input.keywords ?? []).map(K.normKeyword).filter(Boolean))]
  const q = { keywords, locationCode: m.locationCode, languageCode: m.languageCode, locationName: m.locationName, clickstream: Boolean(input.includeClickstreamData) }
  const d = await kept(project.id, 'metrics', JSON.stringify({ ...q, keywords: [...keywords].sort() }), { label: label(`${keywords[0]}${keywords.length > 1 ? ` +${keywords.length - 1}` : ''}`, m.locationCode, m.locationName), input: q }, 'rows', () => K.keywordMetrics({ ...q, projectId: project.id }), input.fresh)
  const by = METRIC_SORT[input.sortBy] ?? 'searchVolume'
  return { ...m, rows: [...d.rows].sort((a, b) => (b[by] ?? -1) - (a[by] ?? -1)).map((r) => kwRow(r, input.includeMonthlyTrends !== false)), ...spent(d) }
}

export async function get_suggested_keywords(input) {
  return K.suggestedSeeds((await resolveProject(input.project)).id)
}

export async function search_serp_locations(input) {
  const c = countryByIso(input.countryCode)
  if (!c) throw new Error('Unknown countryCode: pass a two-letter code such as us or nl.')
  return { locationCode: c.code, locations: await K.searchPlaces(c.code, input.query, input.limit ?? 20) }
}

export async function get_serp_results(input) {
  const project = await resolveProject(input.project)
  // The queries share the call's time, so a slow one answers "processing" instead of timing out.
  const until = Date.now() + 100_000
  const out = []
  for (const raw of input.queries ?? []) {
    const one = typeof raw === 'string' ? { keyword: raw } : raw
    try {
      const m = await market({ ...input, ...one, project: project.id }, false, true)
      const q = { keyword: K.normKeyword(one.keyword), locationCode: m.locationCode, languageCode: one.languageCode ?? input.languageCode ?? m.languageCode, locationName: m.locationName, device: (one.device ?? input.device) === 'mobile' ? 'mobile' : 'desktop' }
      const res = await K.serpLookup({ ...q, depth: input.depth ?? 10, finalUrls: Boolean(input.finalUrls), projectId: project.id, waitMs: Math.max(5000, Math.min(40_000, until - Date.now())) })
      if (res.status === 'processing') {
        out.push({ keyword: q.keyword, status: 'processing', note: 'Google is still answering: call again with the same query in a minute; it is not charged twice.', costUsd: r2(res.costUsd) })
        continue
      }
      await kept(project.id, 'serp', JSON.stringify(q), { label: label(q.keyword, q.locationCode, q.locationName), input: q }, 'serp', async () => res, true)
      const { checkUrl, features, organic, paa, ai, ...s } = res.serp
      out.push({ ...s, status: 'done', features: features.map((f) => f.type), organic: organic.map(({ description, breadcrumb, redirect, ...r }) => ({ ...r, url: redirect ? null : r.url })), paa: paa.map((p) => p.question), ai: ai && { text: ai.text.slice(0, 1500), sources: ai.references.map((x) => x.domain) }, ...spent(res) })
    } catch (err) {
      out.push({ keyword: one.keyword, status: 'failed', error: err.message })
    }
  }
  return { results: out, costUsd: total(out) }
}

// ---- domains (DataForSEO Labs countries only) ----
async function domainArgs(input) {
  const m = await market(input, true)
  return { ...m, target: D.parseTarget(input.domain, input.scope), base: { locationCode: m.locationCode, languageCode: m.languageCode, projectId: m.project.id } }
}
const ranked = (a, d) => ({ target: a.target.display, scope: a.target.scope, total: d.total, keywords: d.rows.map(({ relativeUrl, ...r }) => ({ ...r, traffic: r2(r.traffic), cpc: r2(r.cpc) })), ...spent(d) })

export async function get_domain_overview(input) {
  const a = await domainArgs(input)
  const key = JSON.stringify({ host: a.target.hostname, path: a.target.path, scope: a.target.scope, locationCode: a.locationCode, languageCode: a.languageCode })
  const d = await kept(a.project.id, 'domain', key, { label: label(a.target.display, a.locationCode), input: { domain: input.domain, scope: input.scope, locationCode: a.locationCode, languageCode: a.languageCode } }, 'overview', () => D.domainOverview({ target: a.target, ...a.base }), input.fresh)
  const { costUsd, cached, savedAt, ...o } = d
  return { ...o, trafficValue: r2(o.trafficValue), note: a.note, scopeNote: a.target.scope === 'subdomains' ? undefined : 'Totals cover the host with all its subdomains.', ...spent(d) }
}

const RANK_SORT = { rank: ['rank', 'asc'], traffic_estimate: ['traffic', 'desc'], cpc: ['cpc', 'desc'] }
export async function get_ranked_keywords(input) {
  const a = await domainArgs(input)
  const [sort, order] = RANK_SORT[input.sortBy] ?? ['volume', 'desc']
  const filters = { minVol: input.minSearchVolume, maxRank: input.maxRank, exclude: (input.excludeBrandTerms ?? []).join(',') }
  return ranked(a, await D.rankedKeywords({ target: a.target, ...a.base, limit: input.limit ?? 50, offset: input.offset, sort, order, filters, itemTypes: input.resultTypes ?? ['organic', 'paid'] }))
}

export async function get_domain_keyword_suggestions(input) {
  const a = await domainArgs(input)
  return ranked(a, await D.rankedKeywords({ target: a.target, ...a.base, limit: 100, sort: 'traffic' }))
}

export async function find_serp_competitors(input) {
  const m = await market(input, true)
  const sort = { traffic_estimate: 'etv', keyword_count: 'keywords_count' }[input.sortBy] ?? input.sortBy
  const d = await D.serpCompetitors({ ...input, locationCode: m.locationCode, languageCode: m.languageCode, itemTypes: input.resultTypes, sort, projectId: m.project.id })
  return { total: d.total, competitors: d.rows.map((r) => ({ ...r, avgPosition: r2(r.avgPosition), visibility: r2(r.visibility), etv: r2(r.etv) })), ...spent(d) }
}

// ---- backlinks ----
async function linkArgs(input) {
  const project = await resolveProject(input.project)
  const size = [50, 100, 200].includes(input.pageSize) ? input.pageSize : 100
  return { project, target: B.backlinksTarget(input.target, input.scope), limit: size, offset: (Math.max(1, input.page ?? 1) - 1) * size, sort: input.sortField, order: input.sortOrder, mode: input.mode, filters: input.filters, hideSpam: input.hideSpam, projectId: project.id }
}

export async function get_backlinks_overview(input) {
  const a = await linkArgs(input)
  const key = JSON.stringify({ target: a.target.apiTarget, scope: a.target.scope, path: a.target.path })
  const d = await kept(a.project.id, 'backlinks', key, { label: a.target.displayTarget, input: { domain: input.target, scope: input.scope } }, 'overview', () => B.backlinksOverview({ target: a.target, projectId: a.project.id }), input.fresh)
  const top = a.target.scope === 'subfolder' ? null : await B.referringDomains({ ...a, limit: 25, offset: 0, sort: 'backlinks', order: 'desc' }).catch(() => null)
  return {
    target: a.target.displayTarget, scope: a.target.scope, overview: d.summary, trendColumns: ['date', 'backlinks', 'referringDomains'], trend: d.trends.slice(-13).map((p) => [p.date, p.backlinks, p.referringDomains]),
    referringDomains: top?.rows.map((r) => ({ domain: r.domain, backlinks: r.backlinks, rank: r.rank, spamScore: r.spamScore })),
    ...spent(d), costUsd: r2(spent(d).costUsd + (top?.costUsd ?? 0)),
  }
}

const LISTS = { links: B.backlinkRows, domains: B.referringDomains, pages: B.topPages }
export async function get_backlinks_profile(input) {
  const a = await linkArgs(input)
  const d = await (LISTS[input.list] ?? LISTS.links)(a)
  return { target: a.target.displayTarget, list: input.list ?? 'links', total: d.total, hasMore: d.hasMore, rows: d.rows, ...spent(d) }
}

// ---- saved keywords ----
const own = async (project, ids) => (await K.listSaved(project.id)).filter((r) => (ids ?? []).includes(r.id))

export async function save_keywords(input) {
  const { project, ...m } = await market(input)
  const res = await K.saveKeywords(project.id, input.keywords, { ...m, tags: input.tags, tagsMode: input.tagMode, note: input.note, source: 'companion' })
  return { savedCount: res.saved.length, added: res.added, keywords: res.saved.map((r) => r.keyword), locationCode: m.locationCode, languageCode: m.languageCode }
}

export async function list_saved_keywords(input) {
  const project = await resolveProject(input.project)
  const rows = await K.listSaved(project.id, input)
  const from = input.offset ?? 0
  return {
    totalCount: rows.length, tags: K.tagSummary(await K.listSaved(project.id)).map(({ tag, count }) => ({ tag, count })),
    rows: rows.slice(from, from + (input.limit ?? 200)).map((r) => ({ id: r.id, ...kwRow(r), tags: r.tags, note: r.note || undefined, locationCode: r.locationCode, languageCode: r.languageCode })),
  }
}

export async function remove_saved_keywords(input) {
  const project = await resolveProject(input.project)
  return { deletedCount: await K.removeSaved((await own(project, input.savedKeywordIds)).map((r) => r.id)) }
}
