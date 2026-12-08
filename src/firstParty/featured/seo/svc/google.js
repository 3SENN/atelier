/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// seo-google: OpenSEO's Search Console, Google Analytics and IndexNow tools on the app's own logic. All free; Google answers only after the person signs in on the app's pages.
import { resolveProject } from '/app/features/projects/logic.js'
import { appUrl } from '/app/features/reports/logic.js'
import * as A from '/app/features/google/ga4.js'
import * as G from '/app/features/google/logic.js'

const pageUrl = (project, page, query) => appUrl(`/p/${encodeURIComponent(project.id)}/${page}${query ? `?${new URLSearchParams(query)}` : ''}`)
const r = (n, d) => (typeof n === 'number' ? Math.round(n * 10 ** d) / 10 ** d : n)
const fail = (text) => {
  throw new Error(text)
}

/** Google's failures as one plain answer: what happened, the fix, and the link that fixes it. */
async function google(fn) {
  try {
    return await fn()
  } catch (err) {
    if (err?.name !== 'GoogleError') throw err
    throw new Error([err.message, err.fix, err.link ? `Link: ${err.link}` : '', err.code === 'signed_out' || err.code === 'not_connected' ? 'The person signs in on the app’s Search Console or Analytics page.' : ''].filter(Boolean).join(' '))
  }
}

/** The project, and Google signed in; otherwise the plain way to get there. */
async function ready(input) {
  const project = await resolveProject(input.project)
  const status = await G.googleStatus()
  if (!status.signedIn) fail(`Google isn’t signed in. Ask the person to open ${pageUrl(project, 'search-console')} and press Sign in with Google (the page has a setup guide).`)
  return project
}

/** Every working Google account's list, each item with its account; one that fails is a problem, not the end. */
async function acrossAccounts(list) {
  const items = []
  const problems = []
  for (const a of (await G.googleStatus()).accounts) {
    try {
      if (!a.signedIn) fail('The sign-in ended; ask the person to sign in with this account again.')
      for (const x of await list(a.id)) items.push({ ...x, account: a.id || undefined, accountUser: a.user })
    } catch (err) {
      problems.push({ account: a.id || undefined, accountUser: a.user, problem: [err.message, err.fix, err.link].filter(Boolean).join(' ') })
    }
  }
  return problems.length ? { items, problems } : { items }
}

export async function get_google_connection(input = {}) {
  const project = await resolveProject(input.project)
  const [status, b, ix] = await Promise.all([G.googleStatus(), G.getBinding(project.id), G.indexNowSetup(project.id)])
  return {
    project: { id: project.id, name: project.name, domain: project.domain },
    google: { available: status.available, signedIn: status.signedIn, accounts: status.accounts.map((a) => ({ account: a.id || undefined, user: a.user, signedIn: a.signedIn })) },
    searchConsole: b?.gsc ? { siteUrl: b.gsc.siteUrl, permissionLevel: b.gsc.permissionLevel, accountUser: b.gsc.user } : null,
    analytics: b?.ga4 ? { propertyId: b.ga4.propertyId, displayName: b.ga4.displayName, timeZone: b.ga4.timeZone, currencyCode: b.ga4.currencyCode, accountUser: b.ga4.user } : null,
    indexNow: ix?.key ? { keyFileUrl: `https://${G.siteLabel(project.domain)}/${ix.key}.txt`, hosts: ix.hosts } : null,
    next: !status.signedIn ? 'Ask the person to sign in with Google on the Search Console page.' : !b?.gsc ? 'Call list_search_console_sites, then set_search_console_site.' : !b?.ga4 ? 'For Analytics, call list_ga4_properties, then set_ga4_property.' : null,
    url: pageUrl(project, 'search-console'),
  }
}

export async function list_search_console_sites(input = {}) {
  const project = await ready(input)
  const { items, problems } = await acrossAccounts(G.listSites)
  return { sites: G.sortSites(items, project.domain).map((s) => ({ ...s, matchesProject: G.siteMatches(s.siteUrl, project.domain) })), problems }
}

export async function set_search_console_site(input = {}) {
  const project = await ready(input)
  await google(() => G.setSite(project.id, input.siteUrl, input.account))
  return { project: project.name, siteUrl: input.siteUrl, url: pageUrl(project, 'search-console') }
}

const NO_QUERY = new Set(['discover', 'googleNews'])

/** OpenSEO's checks on a performance request, as plain sentences. */
function checkPerformance(input) {
  const dims = input.dimensions ?? ['query']
  const type = input.type ?? 'web'
  const filters = input.filters ?? []
  if (!dims.length || dims.length > 4) fail('Give 1 to 4 dimensions.')
  if (dims.includes('searchAppearance') && dims.length > 1) fail('searchAppearance can’t be combined with other dimensions.')
  if (Boolean(input.startDate) !== Boolean(input.endDate)) fail('Give both startDate and endDate, or use dateRange.')
  if (NO_QUERY.has(type) && (dims.includes('query') || filters.some((f) => f.dimension === 'query'))) fail(`${type} has no queries; use page, country, device or date.`)
  if (type === 'discover' && filters.some((f) => f.dimension === 'device')) fail('Google doesn’t filter Discover by device.')
  const brand = filters.filter((f) => f.dimension === 'brandedClassification')
  if (brand.some((f) => f.operator !== 'equals' || !G.GSC_BRANDS.includes(f.expression))) fail('Filter brandedClassification only with equals BRANDED or NON_BRANDED.')
  if (brand.length && (type !== 'web' || filters.some((f) => f.dimension === 'query'))) fail('The brand filter works on web results without a query filter.')
}

export async function get_search_console_performance(input = {}) {
  const project = await ready(input)
  checkPerformance(input)
  const type = input.type ?? 'web'
  const dims = input.dimensions ?? ['query']
  const limit = input.rowLimit ?? G.GSC_DEFAULT_ROWS
  const startRow = input.startRow ?? 0
  const metricFilter = (row) => (input.minPosition === undefined || row.position >= input.minPosition) && (input.maxPosition === undefined || row.position <= input.maxPosition) && (input.minImpressions === undefined || row.impressions >= input.minImpressions)
  const filtered = input.minPosition !== undefined || input.maxPosition !== undefined || input.minImpressions !== undefined
  // Metric filters run here over Google's largest page, so paging stays in Google's row numbers.
  const res = await google(() => G.gscQuery(project.id, { dimensions: dims, type, dateRange: input.dateRange, startDate: input.startDate, endDate: input.endDate, filters: input.filters, dataState: input.dataState, startRow, rowLimit: filtered ? G.GSC_API_MAX_ROWS : limit + 1 }))
  let rows = res.rows
  let next = null
  if (filtered) {
    const picked = []
    let i = 0
    for (; i < rows.length && picked.length < limit; i++) if (metricFilter(rows[i])) picked.push(rows[i])
    if (i < rows.length || rows.length === G.GSC_API_MAX_ROWS) next = startRow + i
    rows = picked
  } else if (rows.length > limit) {
    rows = rows.slice(0, limit)
    next = startRow + limit
  }
  const positions = !NO_QUERY.has(type)
  return {
    siteUrl: res.siteUrl,
    dateRange: { startDate: res.request.startDate, endDate: res.request.endDate },
    type,
    dimensions: dims,
    rows: rows.map((row) => ({ ...Object.fromEntries(dims.map((d, i) => [d, row.keys[i]])), clicks: row.clicks, impressions: row.impressions, ctr: r(row.ctr, 4), ...(positions ? { position: r(row.position, 1) } : {}) })),
    rowCount: rows.length,
    hasMore: next !== null,
    nextStartRow: next,
    url: pageUrl(project, 'search-console'),
  }
}

export async function get_search_console_overview(input = {}) {
  const project = await ready(input)
  const f = G.filtersFromQuery({ range: input.dateRange, type: input.type })
  const [report, queries, pages] = await google(() => Promise.all([G.performanceReport(project.id, f), G.QUERY_TYPES.has(f.searchType) ? G.whatMoved(project.id, f, 'query') : null, G.whatMoved(project.id, f, 'page')]))
  const totals = (x) => ({ clicks: x.clicks, impressions: x.impressions, ctr: r(x.ctr, 4), position: r(x.position, 1) })
  if (G.isDefaultView(f)) await G.saveSnapshot(project.id, report).catch(() => {})
  return {
    siteUrl: report.siteUrl,
    dateRange: report.range,
    totals: totals(report.totals),
    previousTotals: totals(report.prevTotals),
    dailyClicks: report.trend.map((d) => d.clicks),
    moved: { queries, pages },
    strikingDistanceCount: report.striking.length,
    url: pageUrl(project, 'search-console', G.queryFromFilters(f)),
  }
}

export async function get_new_search_queries(input = {}) {
  const project = await ready(input)
  return { ...(await google(() => G.emergingQueries(project.id))), url: pageUrl(project, 'dashboard') }
}

export async function get_search_opportunities(input = {}) {
  const project = await ready(input)
  const b = await G.getBinding(project.id)
  const limit = input.limit ?? 50
  if (input.kind === 'striking_distance' || !b?.ga4) {
    const report = await google(() => G.performanceReport(project.id, G.filtersFromQuery({ range: input.dateRange })))
    return {
      kind: 'striking_distance',
      note: b?.ga4 ? undefined : 'Google Analytics isn’t connected, so these are Search Console’s striking-distance queries (best page ranking 5–20). Connect Analytics for pages scored by business value too.',
      dateRange: report.range,
      rows: report.striking.slice(0, limit).map((x) => ({ ...x, ctr: r(x.ctr, 4), position: r(x.position, 1) })),
      total: report.striking.length,
      url: pageUrl(project, 'search-console'),
    }
  }
  const res = await google(() => A.searchOpportunities(project.id, { startDate: input.startDate, endDate: input.endDate, limit }))
  return { kind: 'pages_worth_improving', ...res, rows: res.rows.map((x) => ({ ...x, ctr: r(x.ctr, 4), position: r(x.position, 1) })), url: pageUrl(project, 'search-console') }
}

export async function inspect_urls(input = {}) {
  const project = await ready(input)
  const res = await google(() => G.inspectUrls(project.id, input.urls ?? [], { languageCode: input.languageCode }))
  return { siteUrl: res.siteUrl, results: res.results.map((x) => {
    const { sitemaps, referringUrls, ...row } = G.inspectionRow(x)
    return { ...row, sitemaps: sitemaps.slice(0, 5), referringUrls: referringUrls.slice(0, 5) }
  }) }
}

export async function list_ga4_properties(input = {}) {
  const project = await ready(input)
  const { items, problems } = await acrossAccounts(A.listProperties)
  return { properties: A.sortProperties(items, project.domain), problems }
}

export async function set_ga4_property(input = {}) {
  const project = await ready(input)
  const b = await google(() => A.setProperty(project.id, input.propertyId, input.account))
  return { project: project.name, property: b.ga4, url: pageUrl(project, 'analytics') }
}

export async function get_ga4_organic_overview(input = {}) {
  const project = await ready(input)
  const res = await google(() => A.organicOverview(project.id, { startDate: input.startDate, endDate: input.endDate, trend: input.trend }))
  if (!input.startDate) await A.saveGa4Snapshot(project.id, res).catch(() => {})
  return { ...res, url: pageUrl(project, 'analytics') }
}

/** One report kind, its input names mapped onto the report's; comparisons stay as Google matched them. */
const report = (kind, tab, map = {}) => async (input = {}) => {
  const project = await ready(input)
  const spec = { kind, startDate: input.startDate, endDate: input.endDate, channel: input.channel, limit: input.limit ?? 100, offset: input.offset ?? 0, comparePreviousPeriod: input.comparePreviousPeriod }
  for (const [from, to] of Object.entries(map)) if (input[from] !== undefined) spec[to] = input[from]
  const res = await google(() => A.runGa4Report(project.id, spec))
  return { ...res, url: pageUrl(project, `analytics/${tab}`) }
}

export const get_ga4_landing_pages = report('landing_pages', 'landing')
export const get_ga4_page_performance = report('page_performance', 'pages', { includeDate: 'includeDate' })
export const get_ga4_traffic_acquisition = report('traffic_acquisition', 'sources', { breakdown: 'acquisitionBreakdown' })
export const get_ga4_audience_breakdown = report('audience_breakdown', 'audience', { breakdown: 'audienceBreakdown' })
export const get_ga4_key_events = report('key_events', 'events', { breakdown: 'breakdown' })
export const get_ga4_ecommerce_performance = report('ecommerce_performance', 'ecommerce', { breakdown: 'ecommerceBreakdown', onlyWithTransactions: 'ecommerceOnlyWithTransactions' })
export const get_ga4_site_search = report('site_search', 'search')

export async function get_ga4_measurement_health(input = {}) {
  const project = await ready(input)
  return { ...(await google(() => A.measurementHealth(project.id))), url: pageUrl(project, 'analytics/health') }
}

export async function get_indexnow_setup(input = {}) {
  const project = await resolveProject(input.project)
  if (!project.domain) fail('The project has no website yet; add it in the project settings.')
  const { record, created } = await G.ensureIndexNowKey(project.id)
  return {
    key: record.key,
    keyCreated: created,
    keyFile: { name: `${record.key}.txt`, content: record.key, url: `https://${G.siteLabel(project.domain)}/${record.key}.txt` },
    instructions: 'Put the key file at the root of the site, containing only the key. The person can save it and check it on the app’s IndexNow tab.',
    hosts: record.hosts,
    recent: (record.log ?? []).slice(0, 10).map(({ urls: _u, ...x }) => x),
    url: pageUrl(project, 'search-console/indexnow'),
  }
}

export async function submit_indexnow_urls(input = {}) {
  const project = await resolveProject(input.project)
  const res = await G.submitIndexNow(project.id, project.domain, input.urls ?? [])
  return { ...res, keyFileUrl: `https://${G.siteLabel(project.domain)}/${res.key}.txt`, url: pageUrl(project, 'search-console/indexnow') }
}
