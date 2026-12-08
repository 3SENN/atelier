/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Backlinks without a DOM (DataForSEO's Backlinks API, its own subscription): a profile, its year of history, the links,
// referring sites and linked pages. Follows OpenSEO (MIT) src/server/features/backlinks.
import { DfsError, live } from '../../core/dfs.js'
import { t, wordsFor } from '../../core/i18n.js'
import { CACHE, assertBudget, clamp, filterTerms, joinFilters, likeEscape, rangeClauses } from '../keywords/logic.js'
import { parseTarget, subfolderClauses } from '../domain/logic.js'

await wordsFor(import.meta.url)

export const SPAM_LIMIT = 40

/** { apiTarget, displayTarget, scope, includeSubdomains, path }: a page is a URL kept as typed (/post and /post/ differ), else a host. */
export function backlinksTarget(input, scope) {
  const text = String(input ?? '').trim()
  const target = parseTarget(text, scope)
  if (target.scope !== 'exact_url') return { apiTarget: target.hostname, displayTarget: target.scope === 'subfolder' ? target.display : target.hostname, scope: target.scope, includeSubdomains: target.scope === 'subdomains', path: target.scope === 'subfolder' ? target.path : '' }
  if (/[?#]/.test(text)) throw new Error(t('Remove the query string or fragment (? or #) to look up an exact page.'))
  const url = `${/^http:\/\//i.test(text) ? 'http' : 'https'}://${target.urlHostname}${target.path || '/'}${target.path && text.endsWith('/') ? '/' : ''}`
  return { apiTarget: url, displayTarget: url, scope: 'exact_url', includeSubdomains: true, path: '' }
}

const common = (target) => ({ target: target.apiTarget, include_subdomains: target.includeSubdomains, include_indirect_links: true, exclude_internal_backlinks: true, backlinks_status_type: 'live', rank_scale: 'one_hundred' })
const scopeClauses = (target, field) => (target.scope === 'subfolder' ? [subfolderClauses(field, target.apiTarget, target.path)] : [])
/** A Backlinks API call; a missing subscription is said plainly. */
async function call(path, task, { projectId = null, feature = 'backlinks' } = {}) {
  try {
    return await live(path, task, { feature, projectId, cacheMs: CACHE.backlinks })
  } catch (err) {
    if (err instanceof DfsError && (err.code === 40204 || /subscription|access denied/i.test(err.message))) throw new DfsError(t('Backlinks need DataForSEO’s Backlinks API subscription. Turn it on at app.dataforseo.com › Backlinks API, then try again.'), { code: err.code, path })
    throw err
  }
}
const day = (v) => (v ? String(v).slice(0, 10) : null)
export function historyRange(now = new Date()) {
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1))
  const from = new Date(to)
  from.setUTCFullYear(from.getUTCFullYear() - 1)
  return { dateFrom: from.toISOString().slice(0, 10), dateTo: to.toISOString().slice(0, 10) }
}
const newLost = (s) => ({ newBacklinks: s.new_backlinks ?? null, lostBacklinks: s.lost_backlinks ?? null, newReferringDomains: s.new_referring_domains ?? s.new_reffering_domains ?? null, lostReferringDomains: s.lost_referring_domains ?? s.lost_reffering_domains ?? null })

/** Totals and monthly history; a folder's totals are two filtered link counts, a page has no history. */
export async function backlinksOverview({ target, projectId = null, feature = 'backlinks' }) {
  const opts = { projectId, feature }
  const head = { target: target.apiTarget, displayTarget: target.displayTarget, scope: target.scope }
  if (target.scope === 'subfolder') {
    const read = (mode) => call('backlinks/backlinks/live', { ...common(target), limit: 1, mode, filters: joinFilters(scopeClauses(target, 'url_to')) }, opts)
    const [all, per] = await Promise.all([read('as_is'), read('one_per_domain')])
    return { ...head, summary: { backlinks: all.result?.total_count ?? null, referringDomains: per.result?.total_count ?? null }, trends: [], newLost: [], costUsd: all.cost + per.cost, cached: all.cached && per.cached }
  }
  const range = historyRange()
  // History fails for some subdomains whose summary loads: those show without trends.
  const [summary, history] = await Promise.all([
    call('backlinks/summary/live', common(target), opts),
    target.scope === 'exact_url' ? null : call('backlinks/history/live', { target: target.apiTarget, date_from: range.dateFrom, date_to: range.dateTo, rank_scale: 'one_hundred' }, opts).catch((err) => (target.apiTarget.split('.').length > 2 ? null : Promise.reject(err))),
  ])
  const s = summary.result ?? {}
  const rows = (history?.result?.items ?? []).map((i) => ({ date: day(i.date), backlinks: i.backlinks ?? null, referringDomains: i.referring_domains ?? null, rank: i.rank ?? null, ...newLost(i) })).filter((r) => r.date).sort((a, b) => (a.date < b.date ? -1 : 1))
  const point = (r) => ({ date: r.date, backlinks: r.backlinks, referringDomains: r.referringDomains, rank: r.rank })
  return {
    ...head,
    summary: { rank: s.rank ?? null, backlinks: s.backlinks ?? null, referringPages: s.referring_pages ?? null, referringDomains: s.referring_domains ?? null, referringMainDomains: s.referring_main_domains ?? null, brokenBacklinks: s.broken_backlinks ?? null, brokenPages: s.broken_pages ?? null, backlinksSpamScore: s.backlinks_spam_score ?? null, targetSpamScore: s.info?.target_spam_score ?? null, ...newLost(s) },
    // Monthly points, plus today's summary when both count subdomains alike.
    trends: [...rows.map(point), ...(rows.length && target.includeSubdomains ? [point({ date: new Date().toISOString().slice(0, 10), backlinks: s.backlinks ?? null, referringDomains: s.referring_domains ?? null, rank: s.rank ?? null })] : [])],
    newLost: rows.map(({ date, newBacklinks, lostBacklinks, newReferringDomains, lostReferringDomains }) => ({ date, newBacklinks, lostBacklinks, newReferringDomains, lostReferringDomains })),
    costUsd: summary.cost + (history?.cost ?? 0),
    cached: summary.cached && (history?.cached ?? true),
  }
}

// ---- the lists: words kept (any) as one OR group, words left out and bounds each a condition ----
const words = (field, f) => [joinFilters(filterTerms(f.include).map((w) => [field, 'ilike', `%${likeEscape(w)}%`]), 'or'), ...filterTerms(f.exclude).map((w) => [field, 'not_ilike', `%${likeEscape(w)}%`])]
const finish = (clauses) => assertBudget(joinFilters(clauses.filter(Boolean), 'and'))
const SPAM = ['backlinks_spam_score', '<=', SPAM_LIMIT]
async function list(path, a, sorts, fallback, expr, map, extra = {}) {
  const lim = clamp(a.limit ?? 100, 1, 1000)
  const off = Math.max(0, Number(a.offset) || 0)
  const r = await call(path, { ...common(a.target), limit: lim, offset: off, order_by: [`${sorts[a.sort] ?? sorts[fallback]},${a.order === 'asc' ? 'asc' : 'desc'}`], ...extra, ...(expr ? { filters: expr } : {}) }, a)
  const rows = (r.result?.items ?? []).map(map)
  const total = r.result?.total_count ?? null
  return { rows, total, hasMore: total != null ? off + rows.length < total : rows.length === lim, costUsd: r.cost, cached: r.cached }
}

const LINK_SORT = { rank: 'rank', domainRank: 'domain_from_rank', spamScore: 'backlink_spam_score', firstSeen: 'first_seen' }
/** f: { include, exclude (linking URL), min/maxDomainRank, min/maxLinkAuthority, min/maxSpamScore, linkType, hideLost, hideBroken, domainFrom }; hideSpam drops links scored 40+. */
export function linkFilter(target, f = {}, hideSpam = true) {
  return finish([
    ...scopeClauses(target, 'url_to'), ...words('url_from', f),
    ...rangeClauses('domain_from_rank', f.minDomainRank, f.maxDomainRank), ...rangeClauses('rank', f.minLinkAuthority, f.maxLinkAuthority), ...rangeClauses('backlink_spam_score', f.minSpamScore, f.maxSpamScore),
    (f.linkType === 'dofollow' || f.linkType === 'nofollow') && ['dofollow', '=', f.linkType === 'dofollow'],
    f.hideLost && ['is_lost', '=', false], f.hideBroken && ['is_broken', '=', false], f.domainFrom && ['domain_from', '=', String(f.domainFrom).toLowerCase()],
    hideSpam && [['backlink_spam_score', '<', SPAM_LIMIT], 'or', ['backlink_spam_score', '=', null]],
  ])
}
export const backlinkRows = (a) => list('backlinks/backlinks/live', a, LINK_SORT, 'firstSeen', linkFilter(a.target, a.filters, a.hideSpam ?? true), (i) => ({
  domainFrom: i.domain_from ?? null, urlFrom: i.url_from ?? null, urlTo: i.url_to ?? null, anchor: i.anchor ?? null, itemType: i.item_type ?? null, isDofollow: i.dofollow ?? null, relAttributes: i.rel_attributes ?? i.attributes ?? [],
  rank: i.rank ?? null, domainFromRank: i.domain_from_rank ?? null, pageFromRank: i.page_from_rank ?? null, spamScore: i.backlink_spam_score ?? i.backlinks_spam_score ?? null,
  firstSeen: day(i.first_seen), lastSeen: day(i.lost_date ?? i.last_seen ?? i.last_visited), isLost: i.is_lost ?? Boolean(i.lost_date), isBroken: i.is_broken ?? false, linksCount: i.links_count ?? null,
}), { mode: a.mode === 'as_is' ? 'as_is' : 'one_per_domain' })

const DOMAIN_SORT = { domain: 'domain', backlinks: 'backlinks', referringPages: 'referring_pages', rank: 'rank', spamScore: 'backlinks_spam_score', firstSeen: 'first_seen', brokenBacklinks: 'broken_backlinks' }
/** f: { include, exclude (domain), min/maxBacklinks, min/maxRank, min/maxSpamScore } */
export const domainFilter = (f = {}, hideSpam = true) => finish([...words('domain', f), ...rangeClauses('backlinks', f.minBacklinks, f.maxBacklinks), ...rangeClauses('rank', f.minRank, f.maxRank), ...rangeClauses('backlinks_spam_score', f.minSpamScore, f.maxSpamScore), hideSpam && SPAM])
// Not for a folder: the API counts whole targets.
export async function referringDomains(a) {
  if (a.target.scope === 'subfolder') throw new Error(t('Referring domains aren’t available for a folder. Look up the whole domain, or one page.'))
  return list('backlinks/referring_domains/live', a, DOMAIN_SORT, 'backlinks', domainFilter(a.filters, a.hideSpam ?? true), (i) => ({ domain: i.domain ?? null, backlinks: i.backlinks ?? null, referringPages: i.referring_pages ?? null, rank: i.rank ?? null, spamScore: i.backlinks_spam_score ?? null, firstSeen: day(i.first_seen), brokenBacklinks: i.broken_backlinks ?? null, brokenPages: i.broken_pages ?? null, nofollow: i.referring_links_attributes?.nofollow ?? null }))
}

const PAGE_SORT = { backlinks: 'backlinks', referringDomains: 'referring_domains', rank: 'rank', brokenBacklinks: 'broken_backlinks' }
/** f: { include, exclude (page URL), min/maxBacklinks, min/maxReferringDomains, min/maxRank } */
export const pageFilter = (target, f = {}) => finish([...scopeClauses(target, 'url'), ...words('url', f), ...rangeClauses('backlinks', f.minBacklinks, f.maxBacklinks), ...rangeClauses('referring_domains', f.minReferringDomains, f.maxReferringDomains), ...rangeClauses('rank', f.minRank, f.maxRank)])
export async function topPages(a) {
  if (a.target.scope === 'exact_url') throw new Error(t('Top pages are for a domain or folder, not one page.'))
  return list('backlinks/domain_pages_summary/live', a, PAGE_SORT, 'backlinks', pageFilter(a.target, a.filters), (i) => ({ page: i.page ?? i.url ?? null, backlinks: i.backlinks ?? null, referringDomains: i.referring_domains ?? null, rank: i.rank ?? null, brokenBacklinks: i.broken_backlinks ?? null }))
}
