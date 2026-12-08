/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Google Analytics 4 without a DOM: properties (Admin API), reports (Data API)
// with comparisons and diagnostics, the organic overview, the measurement
// check, and search opportunities joining Search Console with Analytics.
// Follows OpenSEO (MIT): ga4Client.ts and features/ga4/services.
import { t, wordsFor } from '../../core/i18n.js'
import { GoogleError, findIn, getBinding, google, gscQuery, previousPeriod, saveBinding, shiftDate } from './logic.js'

const ADMIN = 'https://analyticsadmin.googleapis.com/v1beta'
const ALPHA = 'https://analyticsadmin.googleapis.com/v1alpha'
const DATA = 'https://analyticsdata.googleapis.com/v1beta'
// Ids go into URLs, so only Google's own shapes pass.
const PROPERTY = /^properties\/\d+$/
const STREAM = /^properties\/\d+\/dataStreams\/\d+$/
const admin = (url, account) => google(url, { api: 'ga4admin', account })
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const invalid = (text) => new GoogleError(text, { code: 'validation_error' })

// ---- properties ----

/** Every GA4 property an account (none: the first) can read. */
export async function listProperties(account) {
  const out = []
  let token = ''
  for (let page = 0; page < 100; page++) {
    const data = await admin(`${ADMIN}/accountSummaries?pageSize=200${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`, account)
    for (const acc of data.accountSummaries ?? []) {
      for (const p of acc?.propertySummaries ?? []) if (PROPERTY.test(p?.property ?? '')) out.push({ propertyId: p.property, displayName: String(p.displayName ?? ''), accountDisplayName: String(acc.displayName ?? '') })
    }
    token = typeof data.nextPageToken === 'string' ? data.nextPageToken : ''
    if (!token) break
  }
  return out
}

/** Properties whose name mentions the project's domain first. */
export function sortProperties(props, domain) {
  const stem = String(domain ?? '').toLowerCase().replace(/^www\./, '').split('.')[0]
  const miss = (p) => (stem && `${p.displayName} ${p.accountDisplayName}`.toLowerCase().includes(stem) ? 0 : 1)
  return [...props].sort((a, b) => miss(a) - miss(b) || a.accountDisplayName.localeCompare(b.accountDisplayName) || a.displayName.localeCompare(b.displayName))
}

/** Binds a property of one of the person's accounts (the one named, or the first that has it), with the time zone and currency its reports need. */
export async function setProperty(projectId, propertyId, account) {
  if (!PROPERTY.test(String(propertyId))) throw invalid(t('A property id looks like properties/123456789.'))
  const { account: a, item: match } = (await findIn(account, listProperties, (p) => p.propertyId === propertyId)) ?? {}
  if (!match) throw new GoogleError(t('That property isn’t on the signed-in Google account.'), { code: 'not_found', fix: t('List the properties and pick one of them.') })
  const p = await admin(`${ADMIN}/${propertyId}`, a.id)
  return saveBinding(projectId, { ga4: { ...match, displayName: String(p.displayName || match.displayName), timeZone: String(p.timeZone || 'UTC'), currencyCode: String(p.currencyCode || 'USD'), account: a.id || undefined, user: a.user, at: Date.now() }, ga4Snapshot: null })
}

export const clearProperty = (projectId) => saveBinding(projectId, { ga4: null, ga4Snapshot: null })

async function boundProperty(projectId) {
  const ga4 = (await getBinding(projectId))?.ga4
  if (!ga4?.propertyId) throw new GoogleError(t('Google Analytics isn’t connected for this project.'), { code: 'not_connected', fix: t('Open SEO › Analytics, sign in and pick the property.') })
  return ga4
}

// ---- dates ----

/** Today in a time zone, as YYYY-MM-DD. */
export function dateInTimeZone(now, timeZone) {
  const f = (tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
  try {
    return f(timeZone)
  } catch {
    return f('UTC')
  }
}

const validDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v ?? '') && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v)

/** The given dates, or the last 28 complete days in the property's time zone; an end past the last complete day moves back (end_date_clamped). */
export function resolveGa4DateRange({ startDate, endDate } = {}, timeZone = 'UTC', now = new Date()) {
  if (Boolean(startDate) !== Boolean(endDate)) throw invalid(t('Give both a start and an end date, or neither.'))
  if (startDate && (!validDate(startDate) || !validDate(endDate) || startDate > endDate)) throw invalid(t('Dates are YYYY-MM-DD, the start on or before the end.'))
  const last = shiftDate(dateInTimeZone(now, timeZone), -1)
  const end = endDate && endDate <= last ? endDate : last
  const start = startDate ?? shiftDate(end, -27)
  if (start > end) throw invalid(t('The start date is after the last complete day.'))
  return { startDate: start, endDate: end, warnings: endDate && endDate > last ? ['end_date_clamped'] : [] }
}

/** The last n complete days in a time zone. */
export function lastDays(n, timeZone, now = new Date()) {
  const endDate = shiftDate(dateInTimeZone(now, timeZone), -1)
  return { startDate: shiftDate(endDate, -(n - 1)), endDate }
}

// ---- report definitions: [dimensions, metrics, order by] ----

export const REPORT_KINDS = ['landing_pages', 'page_performance', 'key_events', 'traffic_acquisition', 'ecommerce_performance', 'site_search', 'audience_breakdown']
const REPORTS = {
  landing_pages: [['hostName', 'landingPage'], ['sessions', 'activeUsers', 'engagedSessions', 'engagementRate', 'keyEvents', 'sessionKeyEventRate', 'transactions', 'purchaseRevenue'], 'sessions'],
  page_performance: [['hostName', 'pagePath'], ['screenPageViews', 'activeUsers', 'userEngagementDuration', 'keyEvents'], 'screenPageViews'],
  key_events: [['eventName'], ['keyEvents', 'totalUsers'], 'keyEvents'],
  traffic_acquisition: [['sessionDefaultChannelGroup'], ['sessions', 'activeUsers', 'engagedSessions', 'engagementRate', 'keyEvents', 'transactions', 'purchaseRevenue'], 'sessions'],
  ecommerce_performance: [['itemName', 'itemId'], ['itemsViewed', 'itemsAddedToCart', 'itemsPurchased', 'itemRevenue'], 'itemRevenue'],
  site_search: [['searchTerm'], ['eventCount', 'activeUsers', 'sessions', 'engagedSessions', 'engagementRate'], 'eventCount'],
  audience_breakdown: [['deviceCategory'], ['activeUsers', 'sessions', 'engagementRate', 'keyEvents'], 'activeUsers'],
}
export const OVERVIEW_METRICS = ['sessions', 'activeUsers', 'engagedSessions', 'engagementRate', 'keyEvents', 'transactions', 'purchaseRevenue']
export const ACQUISITION = { channel_group: 'sessionDefaultChannelGroup', source_medium: 'sessionSourceMedium', campaign: 'sessionCampaignName' }
export const AUDIENCE = { device: 'deviceCategory', country: 'country', new_vs_returning: 'newVsReturning' }

const exact = (fieldName, value) => ({ filter: { fieldName, stringFilter: { matchType: 'EXACT', value } } })
const organic = () => exact('sessionDefaultChannelGroup', 'Organic Search')
const above0 = (fieldName) => ({ filter: { fieldName, numericFilter: { operation: 'GREATER_THAN', value: { doubleValue: 0 } } } })
const salesPages = (i) => i.kind === 'ecommerce_performance' && i.ecommerceBreakdown === 'landing_page'

/** The breakdown a report runs with. */
export function breakdownOf(i) {
  return { landing_pages: 'landing_page', page_performance: i.includeDate ? 'page_and_date' : 'page', key_events: i.breakdown ?? 'event', traffic_acquisition: i.acquisitionBreakdown ?? 'channel_group', ecommerce_performance: i.ecommerceBreakdown ?? 'item', site_search: 'search_term' }[i.kind] ?? i.audienceBreakdown ?? 'device'
}

/** The runReport body: { kind, startDate, endDate, channel, limit, offset, breakdowns… }. */
export function buildReportRequest(i) {
  let [dims, metrics, order] = salesPages(i) ? [['hostName', 'landingPage'], ['sessions', 'transactions', 'purchaseRevenue'], 'purchaseRevenue'] : REPORTS[i.kind] ?? []
  if (!dims) throw invalid(t('There is no such Analytics report.'))
  if (i.kind === 'traffic_acquisition') dims = [ACQUISITION[i.acquisitionBreakdown] ?? ACQUISITION.channel_group]
  if (i.kind === 'audience_breakdown') dims = [AUDIENCE[i.audienceBreakdown] ?? AUDIENCE.device]
  if (i.kind === 'page_performance' && i.includeDate) dims = [...dims, 'date']
  if (i.kind === 'key_events' && i.breakdown === 'event_and_landing_page') dims = [...dims, 'hostName', 'landingPage']
  return {
    dateRanges: [{ startDate: i.startDate, endDate: i.endDate }],
    dimensions: dims.map((name) => ({ name })),
    metrics: metrics.map((name) => ({ name })),
    dimensionFilter: i.kind === 'site_search' ? { andGroup: { expressions: [exact('eventName', 'view_search_results'), { notExpression: exact('searchTerm', '(not set)') }] } } : i.channel === 'organic_search' ? organic() : undefined,
    metricFilter: i.kind === 'key_events' ? above0('keyEvents') : salesPages(i) && i.ecommerceOnlyWithTransactions ? above0('transactions') : undefined,
    offset: String(i.offset ?? 0),
    limit: String(i.limit ?? 100),
    orderBys: [{ metric: { metricName: order }, desc: true }],
    keepEmptyRows: false,
    returnPropertyQuota: true,
  }
}

/** Organic totals (one row), or their daily or weekly trend. */
export function buildOverviewRequest({ startDate, endDate, trend }) {
  const dims = trend ? [{ name: trend === 'weekly' ? 'yearWeek' : 'date' }] : []
  return { dateRanges: [{ startDate, endDate }], dimensions: dims, metrics: OVERVIEW_METRICS.map((name) => ({ name })), dimensionFilter: organic(), offset: '0', limit: trend ? '1000' : '1', orderBys: trend ? [{ dimension: { dimensionName: dims[0].name } }] : [], keepEmptyRows: false, returnPropertyQuota: true }
}

/** Comparison where rows line up across periods: key events by event, channel groups, devices, new or returning. */
export function supportsComparison(i) {
  const by = breakdownOf(i)
  return (i.kind === 'key_events' && by === 'event') || (i.kind === 'traffic_acquisition' && by === 'channel_group') || (i.kind === 'audience_breakdown' && ['device', 'new_vs_returning'].includes(by))
}

/** Reports whose diagnostics or comparison need every row, not one page. */
export const needsCompleteReport = (i) => i.comparePreviousPeriod === true || (i.kind === 'traffic_acquisition' && i.acquisitionBreakdown === 'source_medium') || i.kind === 'ecommerce_performance' || i.kind === 'site_search'

// ---- reading Google's answer ----

const malformed = () => new GoogleError(t('Google Analytics returned an invalid report.'), { code: 'malformed', api: 'ga4data' })

/** runReport's answer as rows keyed by field. Restricted metrics are null; a period before the property existed has no headers: empty, not broken. */
export function normalizeReport(res, request) {
  const dims = (res.dimensionHeaders ?? []).map((d) => d.name)
  const metrics = (res.metricHeaders ?? []).map((m) => m.name)
  const headerless = !res.dimensionHeaders && !res.metricHeaders && !res.rows?.length
  if (!headerless && (dims.join() !== request.dimensions.map((d) => d.name).join() || metrics.join() !== request.metrics.map((m) => m.name).join())) throw malformed()
  const meta = res.metadata ?? {}
  const restricted = (meta.schemaRestrictionResponse?.activeMetricRestrictions ?? []).map((r) => String(r.metricName))
  const rows = (Array.isArray(res.rows) ? res.rows : []).map((row) => {
    if (row.dimensionValues?.length !== dims.length || row.metricValues?.length !== metrics.length) throw malformed()
    const out = {}
    dims.forEach((name, i) => (out[name] = String(row.dimensionValues[i]?.value ?? '')))
    metrics.forEach((name, i) => {
      const n = Number(row.metricValues[i]?.value)
      if (!restricted.includes(name) && !Number.isFinite(n)) throw malformed()
      out[name] = restricted.includes(name) ? null : n
    })
    return out
  })
  const sampled = Array.isArray(meta.samplingMetadatas) && meta.samplingMetadatas.length > 0
  const reportMetadata = { dataLossFromOtherRow: Boolean(meta.dataLossFromOtherRow), subjectToThresholding: Boolean(meta.subjectToThresholding), sampled, restrictedMetrics: restricted }
  reportMetadata.hasLimitedData = reportMetadata.dataLossFromOtherRow || reportMetadata.subjectToThresholding || sampled || restricted.length > 0
  return { rows, totalRowCount: Number.isInteger(res.rowCount) ? res.rowCount : rows.length, reportMetadata }
}

/** current against previous, the change in numbers and as a share (null where it can't be said). */
export function comparisonValue(current, previous) {
  const absoluteChange = current !== null && previous !== null ? current - previous : null
  return { current, previous, absoluteChange, percentChange: absoluteChange !== null && previous !== 0 ? absoluteChange / previous : null }
}

/** Rows of two periods matched on their dimensions, every metric compared. */
export function buildReportComparison({ current, previous, previousDateRange, dimensions, metrics }) {
  const key = (r) => JSON.stringify(dimensions.map((d) => r[d] ?? null))
  const cur = new Map(current.rows.map((r) => [key(r), r]))
  const prev = new Map(previous.rows.map((r) => [key(r), r]))
  const rows = [...new Set([...cur.keys(), ...prev.keys()])].map((k) => {
    const c = cur.get(k)
    const p = prev.get(k)
    return { dimensions: Object.fromEntries(dimensions.map((d) => [d, (c ?? p)[d] ?? null])), metrics: Object.fromEntries(metrics.map((m) => [m, comparisonValue(num(c?.[m]), num(p?.[m]))])) }
  })
  return { previousDateRange, rows, complete: current.rows.length === current.totalRowCount && previous.rows.length === previous.totalRowCount, hasLimitedData: current.reportMetadata.hasLimitedData || previous.reportMetadata.hasLimitedData }
}

const sum = (rows, m) => rows.reduce((n, r) => n + (num(r[m]) ?? 0), 0)

/** A local or private-network address as a source: the site's own testing, not visitors. */
export function isInternalHost(value) {
  const source = String(value).split(' / ')[0].toLowerCase().replace(/^https?:\/\//, '')
  if (source === '::1' || source.startsWith('[::1]')) return true
  const host = source.split(':')[0]
  const p = host.split('.').map(Number)
  if (host === 'localhost' || host.startsWith('127.')) return true
  return p.length === 4 && p.every(Number.isInteger) && (p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168))
}

/** Source / medium checks: a big "(not set)" share, local referrers, one source in different letter case. Only on complete, unlimited data. */
export function attributionDiagnostics(report) {
  if (report.rows.length !== report.totalRowCount || report.reportMetadata.hasLimitedData) return []
  const out = []
  const sessions = sum(report.rows, 'sessions')
  const notSet = sum(report.rows.filter((r) => r.sessionSourceMedium === '(not set)'), 'sessions')
  if (sessions > 0 && notSet / sessions >= 0.05) out.push({ code: 'attribution_not_set_share_high', severity: 'warning', message: t('Many sessions have no source or medium.'), evidence: { sessions: notSet, totalSessions: sessions, share: notSet / sessions } })
  const internal = report.rows.filter((r) => isInternalHost(r.sessionSourceMedium ?? ''))
  if (internal.length) out.push({ code: 'internal_referral_traffic_detected', severity: 'warning', message: t('Local or private addresses show up as traffic sources.'), evidence: { sessions: sum(internal, 'sessions'), sources: internal.map((r) => r.sessionSourceMedium) } })
  const groups = new Map()
  for (const r of report.rows) {
    const k = String(r.sessionSourceMedium).toLowerCase()
    groups.set(k, new Set([...(groups.get(k) ?? []), r.sessionSourceMedium]))
  }
  const variantGroups = [...groups.values()].filter((s) => s.size > 1).map((s) => [...s])
  if (variantGroups.length) out.push({ code: 'source_medium_case_variants_detected', severity: 'info', message: t('Some sources differ only in capital letters, which splits their numbers.'), evidence: { variantGroups } })
  return out
}

/** The extras a report carries: attribution diagnostics, or whether ecommerce or site search was measured at all. */
export function reportEnhancements(report, i) {
  if (i.kind === 'traffic_acquisition' && i.acquisitionBreakdown === 'source_medium') return { diagnostics: attributionDiagnostics(report) }
  if (i.kind !== 'ecommerce_performance' && i.kind !== 'site_search') return { diagnostics: [] }
  const search = i.kind === 'site_search'
  const metrics = search ? ['eventCount'] : salesPages(i) ? ['transactions', 'purchaseRevenue'] : ['itemsViewed', 'itemsAddedToCart', 'itemsPurchased', 'itemRevenue']
  const evidence = Object.fromEntries(metrics.map((m) => [m, sum(report.rows, m)]))
  const status = report.reportMetadata.hasLimitedData || report.rows.length !== report.totalRowCount ? 'unknown' : Object.values(evidence).some((v) => v > 0) ? 'detected' : 'none'
  const diagnostics = status === 'none' ? [{ code: search ? 'no_site_search_activity' : 'no_ecommerce_activity', severity: 'info', message: search ? t('No site searches were measured in this period.') : t('No ecommerce activity in this period and channel.'), evidence }] : []
  return { diagnostics, [search ? 'siteSearchActivity' : 'ecommerceActivity']: { status, evidence } }
}

// ---- running reports ----

/** A Data API report for the bound property, as the account it was picked from. */
async function runReport(ga4, request) {
  if (!PROPERTY.test(ga4.propertyId)) throw malformed()
  return google(`${DATA}/${ga4.propertyId}:runReport`, { method: 'POST', body: request, api: 'ga4data', account: ga4.account })
}

const propertyOf = (ga4) => ({ propertyId: ga4.propertyId, displayName: ga4.displayName, timeZone: ga4.timeZone, currencyCode: ga4.currencyCode })

/** One report: { kind, startDate?, endDate?, limit?, offset?, channel?, breakdowns…, comparePreviousPeriod? }. Reports needing every row read 1,000 and page here. */
export async function runGa4Report(projectId, input) {
  const ga4 = await boundProperty(projectId)
  const { limit = 100, offset = 0 } = input
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw invalid(t('limit is a whole number from 1 to 1,000.'))
  if (!Number.isInteger(offset) || offset < 0) throw invalid(t('offset is a whole number, 0 or more.'))
  const { warnings, ...range } = resolveGa4DateRange(input, ga4.timeZone)
  if (input.comparePreviousPeriod && !supportsComparison(input)) throw invalid(t('Comparing is only for key events by event, channel groups, devices, and new or returning visitors.'))
  const spec = { ...input, ...range, channel: input.channel ?? 'organic_search' }
  const complete = needsCompleteReport(input)
  const request = buildReportRequest({ ...spec, limit: complete ? 1000 : limit, offset: complete ? 0 : offset })
  const dimensions = request.dimensions.map((d) => d.name)
  const metrics = request.metrics.map((m) => m.name)
  const prevRange = input.comparePreviousPeriod ? previousPeriod(range.startDate, range.endDate) : null
  const prevRequest = prevRange && buildReportRequest({ ...spec, ...prevRange, limit: 1000, offset: 0 })
  const [res, prevRes] = await Promise.all([runReport(ga4, request), prevRequest && runReport(ga4, prevRequest)])
  const report = normalizeReport(res, request)
  let rows = complete ? report.rows.slice(offset, offset + limit) : report.rows
  // A page past the 1,000 rows read is asked for on its own.
  if (complete && report.totalRowCount > report.rows.length && offset + limit > report.rows.length) {
    const pageRequest = { ...request, offset: String(offset), limit: String(limit) }
    rows = normalizeReport(await runReport(ga4, pageRequest), pageRequest).rows
  }
  const next = offset + rows.length
  const comparison = prevRes ? buildReportComparison({ current: report, previous: normalizeReport(prevRes, prevRequest), previousDateRange: prevRange, dimensions, metrics }) : undefined
  return {
    property: propertyOf(ga4),
    request: { ...range, channel: spec.channel, kind: input.kind, breakdown: breakdownOf(input), dimensions, metrics },
    rows,
    totalRowCount: report.totalRowCount,
    pageInfo: { offset, limit, hasMore: next < report.totalRowCount, nextOffset: next < report.totalRowCount ? next : null },
    reportMetadata: report.reportMetadata,
    warnings: [...warnings, ...(comparison && !comparison.complete ? ['comparison_incomplete'] : [])],
    ...reportEnhancements(report, spec),
    comparison,
  }
}

/** A sharp fall in organic key events (half or more, from 5 or more), unless the data is limited. */
export function keyEventDiagnostics(current, previous, limited) {
  const c = num(current?.keyEvents)
  const p = num(previous?.keyEvents)
  if (limited || c === null || p === null || p < 5 || (c - p) / p > -0.5) return []
  return [{ code: 'key_events_sharp_decline', severity: 'warning', message: t('Organic key events fell sharply against the period before.'), evidence: { current: c, previous: p, percentChange: (c - p) / p } }]
}

/** Whether organic search traffic is improving: totals against the period before, and a daily or weekly trend. */
export async function organicOverview(projectId, { startDate, endDate, trend = 'daily' } = {}) {
  const ga4 = await boundProperty(projectId)
  const { warnings, ...range } = resolveGa4DateRange({ startDate, endDate }, ga4.timeZone)
  const previousDateRange = previousPeriod(range.startDate, range.endDate)
  const requests = [buildOverviewRequest(range), buildOverviewRequest(previousDateRange), buildOverviewRequest({ ...range, trend })]
  const [cur, prev, line] = (await Promise.all(requests.map((r) => runReport(ga4, r)))).map((res, i) => normalizeReport(res, requests[i]))
  const current = cur.rows[0] ?? null
  const previous = prev.rows[0] ?? null
  const limited = [cur, prev, line].some((r) => r.reportMetadata.hasLimitedData)
  return {
    property: propertyOf(ga4),
    request: { ...range, previousDateRange, channel: 'organic_search', trend },
    current,
    previous,
    comparison: Object.fromEntries(OVERVIEW_METRICS.map((m) => [m, comparisonValue(num(current?.[m]), num(previous?.[m]))])),
    trend: line.rows,
    diagnostics: keyEventDiagnostics(current, previous, limited),
    reportMetadata: { hasLimitedData: limited },
    warnings: [...warnings, ...(line.totalRowCount > line.rows.length ? ['trend_truncated'] : [])],
  }
}

/** Keeps the default overview's totals for the dashboard. */
export async function saveGa4Snapshot(projectId, res) {
  const pick = (row) => row && { sessions: num(row.sessions) ?? 0, activeUsers: num(row.activeUsers) ?? 0, keyEvents: num(row.keyEvents) ?? 0 }
  const ga4Snapshot = { at: Date.now(), propertyId: res.property.propertyId, startDate: res.request.startDate, endDate: res.request.endDate, current: pick(res.current) ?? { sessions: 0, activeUsers: 0, keyEvents: 0 }, previous: pick(res.previous) }
  await saveBinding(projectId, { ga4Snapshot })
  return ga4Snapshot
}

export const refreshGa4Snapshot = async (projectId) => saveGa4Snapshot(projectId, await organicOverview(projectId))

// ---- measurement health ----

const EM = ['streamEnabled', 'scrollsEnabled', 'outboundClicksEnabled', 'siteSearchEnabled', 'videoEngagementEnabled', 'fileDownloadsEnabled', 'pageChangesEnabled', 'formInteractionsEnabled']

/** How Analytics is set up: streams and enhanced measurement, key events, custom definitions, and the issues that leave numbers missing. */
export async function measurementHealth(projectId) {
  const ga4 = await boundProperty(projectId)
  const list = async (base, child) => (await admin(`${base}/${ga4.propertyId}/${child}?pageSize=200`, ga4.account))[child] ?? []
  const streams = (await list(ALPHA, 'dataStreams')).filter((s) => STREAM.test(s?.name ?? ''))
  const webStreams = []
  for (const s of streams.filter((x) => x.type === 'WEB_DATA_STREAM')) {
    // Google leaves out settings at their default (false).
    const em = await admin(`${ALPHA}/${s.name}/enhancedMeasurementSettings`, ga4.account)
    webStreams.push({ streamId: s.name.split('/').pop(), displayName: String(s.displayName ?? ''), measurementId: s.webStreamData?.measurementId ?? null, defaultUri: s.webStreamData?.defaultUri ?? null, enhancedMeasurement: { ...Object.fromEntries(EM.map((k) => [k, em?.[k] === true])), searchQueryParameter: String(em?.searchQueryParameter ?? '') } })
  }
  const [keyEvents, dimensions, metrics] = await Promise.all([list(ADMIN, 'keyEvents'), list(ADMIN, 'customDimensions'), list(ADMIN, 'customMetrics')])
  const on = (s, k) => s.enhancedMeasurement.streamEnabled && s.enhancedMeasurement[k]
  const issues = [
    !webStreams.length && 'no_web_stream',
    webStreams.length && !webStreams.some((s) => on(s, 'streamEnabled')) && 'enhanced_measurement_disabled',
    webStreams.length && !webStreams.some((s) => on(s, 'siteSearchEnabled')) && 'site_search_measurement_disabled',
    !keyEvents.length && 'no_key_events_configured',
  ].filter(Boolean)
  const text = (o, keys) => Object.fromEntries(keys.map((k) => [k, String(o[k] ?? '')]))
  return {
    property: { propertyId: ga4.propertyId, displayName: ga4.displayName },
    summary: { dataStreamCount: streams.length, webStreamCount: webStreams.length, keyEventCount: keyEvents.length, customDimensionCount: dimensions.length, customMetricCount: metrics.length, issueCount: issues.length },
    issues,
    webStreams,
    otherStreams: streams.filter((s) => s.type !== 'WEB_DATA_STREAM').map((s) => ({ streamId: s.name.split('/').pop(), ...text(s, ['type', 'displayName']) })),
    keyEvents: keyEvents.map((k) => ({ ...text(k, ['eventName', 'countingMethod']), custom: k.custom === true })),
    customDimensions: dimensions.map((d) => text(d, ['parameterName', 'displayName', 'scope'])),
    customMetrics: metrics.map((m) => text(m, ['parameterName', 'displayName', 'scope', 'measurementUnit'])),
  }
}

// ---- search opportunities: Search Console × Analytics ----

/** A page as host + path, to match Search Console URLs with landing pages; null when it isn't one. */
export function normalizePageKey(value) {
  const s = String(value ?? '').trim()
  if (!s || s === '(not set)') return null
  try {
    const u = new URL(s.includes('://') ? s : `https://${s}`)
    return `${u.host.toLowerCase()}${u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : '/'}`
  } catch {
    return null
  }
}

/** Each value's share of the others below it (0 to 1); a lone value is 1. */
export const percentileRanks = (values) => values.map((v) => (values.length < 2 ? 1 : values.filter((x) => x < v).length / (values.length - 1)))

/** OpenSEO's score for pages ranking 4–20 with a landing page: percentiles of impressions (log), key-event rate (else engagement rate) and closeness to the top, weighted 0.5/0.3/0.2. */
export function scoreOpportunities(gscRows, ga4Rows) {
  const byPage = new Map()
  let invalidRows = 0
  for (const r of ga4Rows) {
    // A session without a landing page ("" or "(not set)") would read as the home page.
    const key = String(r.landingPage ?? '').startsWith('/') ? normalizePageKey(`${r.hostName ?? ''}${r.landingPage}`) : null
    if (key) byPage.set(key, r)
    else invalidRows++
  }
  const candidates = gscRows.filter((r) => r.position >= 4 && r.position <= 20).map((r) => {
    const page = r.keys?.[0] ?? ''
    const a = byPage.get(normalizePageKey(page))
    const ga4 = a ? Object.fromEntries(['sessions', 'activeUsers', 'engagedSessions', 'engagementRate', 'keyEvents', 'sessionKeyEventRate', 'transactions', 'purchaseRevenue'].map((m) => [m, num(a[m]) ?? 0])) : null
    return { page, clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position, joinStatus: a ? 'joined' : 'gsc_only', ga4, score: null, scoreComponents: null }
  })
  const joined = candidates.filter((c) => c.ga4)
  const engagementFallback = joined.length > 0 && joined.every((c) => c.ga4.keyEvents === 0)
  const demand = percentileRanks(joined.map((c) => Math.log1p(c.impressions)))
  const value = percentileRanks(joined.map((c) => (engagementFallback ? c.ga4.engagementRate : c.ga4.sessionKeyEventRate)))
  const reach = percentileRanks(joined.map((c) => 20 - c.position))
  const r4 = (n) => Math.round(n * 10_000) / 10_000
  joined.forEach((c, i) => {
    c.scoreComponents = { demand: r4(demand[i]), businessValue: r4(value[i]), reachability: r4(reach[i]) }
    c.score = Math.round(100 * (0.5 * c.scoreComponents.demand + 0.3 * c.scoreComponents.businessValue + 0.2 * c.scoreComponents.reachability))
  })
  candidates.sort((a, b) => (a.score === null) - (b.score === null) || (b.score ?? 0) - (a.score ?? 0) || b.impressions - a.impressions)
  return { candidates, matched: joined.length, engagementFallback, unmatchedGa4Rows: Math.max(byPage.size - joined.length, 0) + invalidRows }
}

/** The pages most worth improving, from both Google sources; by default 28 days ending three days back, once Search Console's data settles. */
export async function searchOpportunities(projectId, { startDate, endDate, limit = 50 } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid(t('limit is a whole number from 1 to 100.'))
  const ga4 = await boundProperty(projectId)
  const end = shiftDate(dateInTimeZone(new Date(), ga4.timeZone), -3)
  const dates = startDate || endDate ? resolveGa4DateRange({ startDate, endDate }, ga4.timeZone) : { startDate: shiftDate(end, -27), endDate: end, warnings: [] }
  const range = { startDate: dates.startDate, endDate: dates.endDate }
  const gsc = await gscQuery(projectId, { dimensions: ['page'], ...range, rowLimit: 1000, dataState: 'final' })
  const report = await runGa4Report(projectId, { kind: 'landing_pages', ...range, limit: 1000 })
  const scored = scoreOpportunities(gsc.rows, report.rows)
  return {
    sources: { searchConsoleSiteUrl: gsc.siteUrl, analyticsPropertyId: ga4.propertyId, analyticsPropertyName: ga4.displayName },
    dateRange: range,
    rows: scored.candidates.slice(0, limit),
    totalCandidateRows: scored.candidates.length,
    scoring: { formula: 'round(100 * (0.5 * demand + 0.3 * businessValue + 0.2 * reachability))', businessValueMetric: scored.engagementFallback ? 'engagementRate' : 'sessionKeyEventRate', engagementFallback: scored.engagementFallback, scoreDataLimited: report.reportMetadata.hasLimitedData },
    coverage: { gscRows: gsc.rows.length, ga4Rows: report.rows.length, matched: scored.matched, unmatchedGsc: scored.candidates.length - scored.matched, unmatchedGa4: scored.unmatchedGa4Rows },
    truncated: { gsc: gsc.rows.length >= 1000, ga4: report.totalRowCount > report.rows.length, candidates: limit < scored.candidates.length },
    warnings: [
      ...dates.warnings,
      // Search Console counts days in Pacific time.
      ...(ga4.timeZone === 'America/Los_Angeles' ? [] : ['source_time_zones_differ']),
      // Usually a property that started collecting after this window.
      ...(report.rows.length === 0 && scored.candidates.length > 0 ? ['ga4_no_organic_landing_pages'] : []),
    ],
  }
}

await wordsFor(import.meta.url)
