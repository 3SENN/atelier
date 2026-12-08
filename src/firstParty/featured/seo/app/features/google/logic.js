/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Google for the SEO pack, without a DOM: sign-in, the one door every Google
// call goes through (errors that say how to fix them), Search Console, URL
// inspection, the dashboard's snapshot and IndexNow. GA4 is in ga4.js.
// Follows OpenSEO (MIT): gscClient.ts, features/gsc, features/indexnow.
// Atelier holds the tokens (manifest auth "google") and adds them to calls
// to Google's API hosts; this code never sees one.
//
// Records:
// - google-binding, id = projectId: { projectId, at,
//     gsc: { siteUrl, permissionLevel, user, at } | null,
//     ga4: { propertyId, displayName, accountDisplayName, timeZone, currencyCode, user, at } | null,
//     snapshot: { at, siteUrl, startDate, endDate, prevStartDate, prevEndDate, totals, prevTotals, daily, dailyImpressions } | null,
//     ga4Snapshot: { at, propertyId, startDate, endDate, current: { sessions, activeUsers, keyEvents }, previous } | null }
// - indexnow, id = projectId: { projectId, at, key, hosts: { [host]: { status, at } },
//     log: [{ at, host, urlCount, status: 'submitted'|'failed', message, urls (first 20) }] } (newest first, 200 at most)
import { bareDomain } from '../../core/dfs.js'
import * as db from '../../core/db.js'
import { formatNumber, formatPercent, locale, t, wordsFor } from '../../core/i18n.js'
import { canReach, siteFetch, siteHosts } from '../../core/net.js'

const DAY = 86_400_000
const bridge = () => globalThis.atelier ?? null
// The tool host lives under /__atelier/, where only atelier.fetch connects.
const direct = () => !globalThis.location?.pathname?.startsWith('/__atelier/')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const str = (v) => (typeof v === 'string' ? v : '')
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)

// ---- signing in ----

/** { available, signedIn, user, accounts: [{ id, user, signedIn }] }; available is false in an Atelier without pack sign-ins. */
export async function googleStatus() {
  const auth = bridge()?.auth
  if (!auth?.status) return { available: false, signedIn: false, user: null, accounts: [] }
  const g = (await auth.status().catch(() => null))?.google
  // Atelier keeps each Google account apart (auth accounts "many"); one without that has one account, id ''.
  const accounts = g?.accounts ?? (g?.signedIn ? [{ id: '', user: g.user ?? null, signedIn: true }] : [])
  return { available: Boolean(g), signedIn: Boolean(g?.signedIn), user: g?.user ?? null, accounts }
}

/** Adds a Google account (or signs one in again); resolves with its id in `account`. */
export async function signIn() {
  if (!bridge()?.auth?.signIn) throw new Error(t('Update Atelier to sign in to Google.'))
  return bridge().auth.signIn('google')
}

/** Signs one account out, or every one without an id. */
export async function signOut(account) {
  await (account ? bridge()?.auth?.signOut?.('google', account) : bridge()?.auth?.signOut?.('google'))
}

/** "ana@example.com", or "Google account 2" for one without a name. */
export const accountName = (a, i = 0) => a?.user || t('Google account {n}', { n: i + 1 })

// ---- calling Google ----

export const APIS = {
  gsc: { name: 'Google Search Console API', host: 'searchconsole.googleapis.com' },
  ga4data: { name: 'Google Analytics Data API', host: 'analyticsdata.googleapis.com' },
  ga4admin: { name: 'Google Analytics Admin API', host: 'analyticsadmin.googleapis.com' },
}

/** Where the person turns an API on in their Google Cloud project. */
export const apiLibraryUrl = (api) => `https://console.cloud.google.com/apis/library/${APIS[api]?.host ?? ''}`

/** A Google failure with a code the pages act on and the fix in words. */
export class GoogleError extends Error {
  constructor(message, { code = 'error', status = 0, api = null, fix = '', link = null, retryAfter = null } = {}) {
    super(message)
    this.name = 'GoogleError'
    Object.assign(this, { code, status, api, fix, link, retryAfter })
  }
}

/** What went wrong: 401 an ended sign-in; 403 an API turned off, a permission box left unticked, or no access. Google's text is untrusted, so only a slice shows. */
export function googleError(status, text, api, retryAfter = null) {
  let body = null
  try {
    body = JSON.parse(text)?.error ?? null
  } catch {
    // Not JSON: the status says enough.
  }
  const details = Array.isArray(body?.details) ? body.details : []
  const reasons = new Set(details.map((d) => d?.reason))
  const said = str(body?.message).slice(0, 240)
  const o = { status, api }
  const what = api === 'gsc' ? t('Search Console site') : t('Analytics property')
  if (status === 401) return new GoogleError(t('Your Google sign-in has ended.'), { ...o, code: 'signed_out', fix: t('Sign in with Google again.') })
  if (status === 403 && (reasons.has('SERVICE_DISABLED') || /has not been used in project|it is disabled/i.test(said))) {
    const activation = details.map((d) => d?.metadata?.activationUrl).find((u) => typeof u === 'string' && /^https:\/\/console\.(developers|cloud)\.google\.com\//.test(u))
    return new GoogleError(t('The {api} is off in your Google Cloud project.', { api: APIS[api]?.name ?? 'Google API' }), { ...o, code: 'api_disabled', fix: t('Open the link, press Enable, wait a minute and try again.'), link: activation ?? apiLibraryUrl(api) })
  }
  if (status === 403 && (reasons.has('ACCESS_TOKEN_SCOPE_INSUFFICIENT') || /insufficient authentication scopes/i.test(said))) return new GoogleError(t('Google didn’t give Atelier permission to read this.'), { ...o, code: 'scope', fix: t('Sign in again and tick every box Google shows.') })
  if (status === 403) return new GoogleError(t('Your Google account has no access to this {what}.', { what }), { ...o, code: 'no_access', fix: t('Sign in with the account that has access, or pick another.') })
  if (status === 404) return new GoogleError(t('This {what} is gone or out of reach.', { what }), { ...o, code: 'not_found', fix: t('Pick it again.') })
  if (status === 429) return new GoogleError(t('Google’s limit is reached for now.'), { ...o, code: 'rate_limited', fix: t('Try again in a few minutes.'), retryAfter: /^\d+$/.test(String(retryAfter ?? '')) ? Math.min(Number(retryAfter), 86_400) : null })
  if (status === 400) return new GoogleError(api === 'ga4data' ? t('This report doesn’t work with this Analytics property.') : `${t('Google refused the request:')} ${said || status}`, { ...o, code: 'bad_request' })
  return new GoogleError(t('Google isn’t answering right now.'), { ...o, code: 'unavailable', fix: t('Try again in a minute.') })
}

// A named account goes through atelier.fetch, which sends that account's token; a page's own fetch sends the first account's.
async function send(url, method, body, timeout, account) {
  const init = { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(account ? { account } : {}) }
  if (!account && (direct() || !bridge()?.fetch)) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeout) })
      return { status: res.status, text: await res.text(), retryAfter: res.headers.get('retry-after') }
    } catch (err) {
      // A page Google's CORS turns away goes through Atelier, which signs the call the same way.
      if (err?.name !== 'TypeError' || !bridge()?.fetch) throw err
    }
  }
  const res = await bridge().fetch(url, { ...init, timeout: Math.min(timeout, 120_000) })
  return { status: res.status, text: res.body ?? '', retryAfter: res.headers?.['retry-after'] ?? null }
}

/** One Google API call as `account` (none: the first): parsed JSON, or a GoogleError. A 429 or 5xx (often just after the hour) is tried again with jitter. */
export async function google(url, { method = 'GET', body, api = 'gsc', timeout = 45_000, retries = 2, account } = {}) {
  for (let attempt = 0; ; attempt++) {
    let res
    try {
      res = await send(url, method, body, timeout, account)
    } catch (err) {
      if (attempt < 1 && err?.name !== 'TimeoutError') {
        await sleep(800)
        continue
      }
      throw new GoogleError(err?.name === 'TimeoutError' ? t('Google took too long to answer. Try again.') : t('Couldn’t reach Google. Check your connection.'), { code: 'unavailable', api })
    }
    if (res.status >= 200 && res.status < 300) {
      try {
        return res.text ? JSON.parse(res.text) : {}
      } catch {
        throw new GoogleError(t('Google sent an answer that isn’t JSON.'), { code: 'malformed', api })
      }
    }
    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      await sleep(1000 * 2 ** attempt * (1 + Math.random()))
      continue
    }
    // An account signed out on this computer sends no token at all.
    if (res.status === 401 && account && !(await googleStatus()).accounts.some((a) => a.id === account)) throw new GoogleError(t('The Google account this used is signed out.'), { code: 'gone', status: 401, api, fix: t('Sign in with it again, or pick again.') })
    throw googleError(res.status, res.text, api, res.retryAfter)
  }
}

// ---- dates (YYYY-MM-DD; days counted as Search Console counts them, in Pacific time) ----

const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
const parseDay = (date) => Date.parse(`${date}T00:00:00Z`)
export const shiftDate = (date, days) => iso(parseDay(date) + days * DAY)
/** Today in Search Console's time zone (America/Los_Angeles), as YYYY-MM-DD. */
export const gscToday = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)

/** The same-length period right before [startDate, endDate]. */
export function previousPeriod(startDate, endDate) {
  const prevEnd = parseDay(startDate) - DAY
  return { startDate: iso(prevEnd - Math.max(parseDay(endDate) - parseDay(startDate), 0)), endDate: iso(prevEnd) }
}

// Calendar months back, the day clamped to the target month's length.
function monthsBack(date, months) {
  const d = new Date(date)
  const day = d.getUTCDate()
  d.setUTCDate(1)
  d.setUTCMonth(d.getUTCMonth() - months)
  d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()))
  return d
}

// ---- Search Console: what can be asked ----

export const GSC_DIMENSIONS = ['query', 'page', 'country', 'device', 'date', 'searchAppearance', 'brandedClassification']
export const GSC_OPERATORS = ['equals', 'notEquals', 'contains', 'notContains']
export const GSC_SEARCH_TYPES = ['web', 'image', 'video', 'news', 'googleNews', 'discover']
export const GSC_RANGES = ['last_7_days', 'last_28_days', 'last_3_months', 'last_6_months', 'last_12_months', 'last_16_months']
export const GSC_DEVICES = ['DESKTOP', 'MOBILE', 'TABLET']
export const GSC_BRANDS = ['BRANDED', 'NON_BRANDED']
/** Search types with queries and positions; Discover and Google News have neither. */
export const QUERY_TYPES = new Set(['web', 'image', 'video', 'news'])
/** Google's largest page of rows; rows come by clicks, so a scan for low-click rows reads this many. */
export const GSC_API_MAX_ROWS = 25_000
export const GSC_DEFAULT_ROWS = 250
export const GSC_MAX_ROWS = 1000

/** A range or explicit dates as Search Console dates: inclusive, ending three Pacific days back (the data's lag), never past 16 months. */
export function resolveDateRange({ dateRange, startDate, endDate } = {}, now = new Date()) {
  const today = new Date(parseDay(gscToday(now)))
  const floor = iso(monthsBack(today, 16).getTime())
  if (startDate && endDate) return { startDate: startDate < floor ? floor : startDate, endDate }
  const end = new Date(today.getTime() - 3 * DAY)
  const range = GSC_RANGES.includes(dateRange) ? dateRange : 'last_28_days'
  const start = range === 'last_7_days' || range === 'last_28_days' ? new Date(end.getTime() - (range === 'last_7_days' ? 6 : 27) * DAY) : monthsBack(end, Number(range.match(/\d+/)[0]))
  const from = iso(start.getTime())
  return { startDate: from < floor ? floor : from, endDate: iso(end.getTime()) }
}

/** The searchAnalytics.query body; filters go in a dimensionFilterGroup, as Google ignores a top-level `filters`. */
export function buildSearchAnalyticsRequest(input = {}, today = new Date()) {
  const request = {
    ...resolveDateRange(input, today),
    dimensions: input.dimensions?.length ? input.dimensions : ['query'],
    rowLimit: Math.min(Math.max(Math.round(input.rowLimit ?? GSC_DEFAULT_ROWS), 1), GSC_API_MAX_ROWS),
    type: input.type ?? 'web',
    dataState: input.dataState ?? 'all',
  }
  if (input.startRow > 0) request.startRow = Math.round(input.startRow)
  if (input.filters?.length) request.dimensionFilterGroups = [{ groupType: 'and', filters: input.filters }]
  return request
}

/** The report's filters for Google, `omit` dropping one for its own breakdown. No device filter on Discover, no queries on Discover or News, brand only without a query filter. */
export function buildGscFilters(f = {}, omit) {
  const type = f.searchType ?? 'web'
  const out = []
  if (f.device && type !== 'discover') out.push({ dimension: 'device', operator: 'equals', expression: f.device })
  if (f.pageFilter) out.push({ dimension: 'page', ...f.pageFilter })
  if (QUERY_TYPES.has(type)) {
    if (f.queryFilter) out.push({ dimension: 'query', ...f.queryFilter })
    else if (f.brand && type === 'web') out.push({ dimension: 'brandedClassification', operator: 'equals', expression: f.brand })
  }
  if (f.country) out.push({ dimension: 'country', operator: 'equals', expression: f.country })
  return omit ? out.filter((x) => x.dimension !== omit) : out
}

const TEXT_OPS = ['contains', 'equals', 'notContains']

/** The address query (range, type, device, country, brand, page, query…) as report filters, invalid values dropped. */
export function filtersFromQuery(q = {}) {
  const type = GSC_SEARCH_TYPES.includes(q.type) ? q.type : 'web'
  const text = (v) => String(v ?? '').trim().slice(0, 4096)
  const page = text(q.page)
  const query = QUERY_TYPES.has(type) ? text(q.query) : ''
  return {
    searchType: type,
    dateRange: GSC_RANGES.includes(q.range) ? q.range : 'last_28_days',
    device: type !== 'discover' && GSC_DEVICES.includes(q.device) ? q.device : undefined,
    country: /^[a-z]{3}$/.test(String(q.country ?? '')) ? q.country : undefined,
    brand: type === 'web' && !query && GSC_BRANDS.includes(q.brand) ? q.brand : undefined,
    pageFilter: page ? { operator: TEXT_OPS.includes(q.pageMatch) ? q.pageMatch : 'contains', expression: page } : undefined,
    queryFilter: query ? { operator: TEXT_OPS.includes(q.queryMatch) ? q.queryMatch : 'contains', expression: query } : undefined,
  }
}

/** Report filters back as the address query, defaults left out. */
export function queryFromFilters(f) {
  const q = {}
  if (f.dateRange && f.dateRange !== 'last_28_days') q.range = f.dateRange
  if (f.searchType && f.searchType !== 'web') q.type = f.searchType
  for (const k of ['device', 'country', 'brand']) if (f[k]) q[k] = f[k]
  for (const [k, v] of [['page', f.pageFilter], ['query', f.queryFilter]]) {
    if (!v) continue
    q[k] = v.expression
    if (v.operator !== 'contains') q[`${k}Match`] = v.operator
  }
  return q
}

/** The default view: the dashboard's snapshot comes from it. */
export const isDefaultView = (f) => Object.keys(queryFromFilters(f)).length === 0

// ---- Search Console: shaping rows ----

const cleanRows = (rows) => (Array.isArray(rows) ? rows : []).map((r) => ({ keys: Array.isArray(r?.keys) ? r.keys.map(String) : [], clicks: num(r?.clicks), impressions: num(r?.impressions), ctr: num(r?.ctr), position: num(r?.position) }))

/** Clicks and impressions summed, position weighted by impressions; zeros for no rows. */
export function sumTotals(rows) {
  let clicks = 0
  let impressions = 0
  let weighted = 0
  for (const r of rows) {
    clicks += r.clicks
    impressions += r.impressions
    weighted += r.position * r.impressions
  }
  return { clicks, impressions, ctr: impressions > 0 ? clicks / impressions : 0, position: impressions > 0 ? weighted / impressions : 0 }
}

export const toDimensionRows = (rows) => rows.filter((r) => r.keys?.[0]).map((r) => ({ key: r.keys[0], clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position }))

/** A point for every day, oldest first (Google leaves out days without impressions); no position on those days, as 0 would chart as the top. */
export function buildDailyTrend(rows, startDate, endDate) {
  const byDate = new Map(rows.map((r) => [r.keys?.[0], r]))
  const days = []
  for (let d = parseDay(startDate); d <= parseDay(endDate); d += DAY) {
    const r = byDate.get(iso(d))
    days.push({ date: iso(d), clicks: r?.clicks ?? 0, impressions: r?.impressions ?? 0, ctr: r?.ctr ?? 0, position: r && r.impressions > 0 ? r.position : null })
  }
  return days
}

/** ["query","page"] rows down to each query's best page (lowest position, then most impressions). */
export function bestPagePerQuery(rows) {
  const best = new Map()
  for (const r of rows) {
    const [query, page] = r.keys ?? []
    if (!query || !page) continue
    const cur = best.get(query)
    if (cur && !(r.position < cur.position || (r.position === cur.position && r.impressions > cur.impressions))) continue
    best.set(query, { query, page, clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position })
  }
  return [...best.values()]
}

/** OpenSEO's striking distance: queries whose best page ranks 5–20, where a better page moves real traffic. Most seen first. */
export const buildStrikingDistanceRows = (rows, limit = 250) => bestPagePerQuery(rows).filter((r) => r.position >= 5 && r.position <= 20).sort((a, b) => b.impressions - a.impressions).slice(0, limit)

// Rows come most-clicked first, so a key missing from a full page had at most the last row's clicks: 0 if that row had none, else unknown.
function indexPeriod(rows, limit) {
  const byKey = new Map()
  for (const r of rows) if (r.keys?.[0]) byKey.set(r.keys[0], r)
  return { byKey, missingIsZero: rows.length < limit || rows.some((r) => r.clicks === 0) }
}

/** Previous-period clicks for a key; null when unknown. */
export function previousClicksLookup(previousRows, limit) {
  const prev = indexPeriod(previousRows, limit)
  return (key) => prev.byKey.get(key)?.clicks ?? (prev.missingIsZero ? 0 : null)
}

/** The keys that gained and lost the most clicks; one whose clicks are unknown in a period is left out, not guessed. */
export function buildClickChanges(currentRows, previousRows, limit, top = 5) {
  const cur = indexPeriod(currentRows, limit)
  const prev = indexPeriod(previousRows, limit)
  const out = []
  for (const [key, r] of cur.byKey) {
    const before = prev.byKey.get(key)
    if (before || prev.missingIsZero) out.push({ key, clicks: r.clicks, prevClicks: before?.clicks ?? 0, position: r.position, prevPosition: before?.position ?? null })
  }
  for (const [key, before] of prev.byKey) if (!cur.byKey.has(key) && cur.missingIsZero) out.push({ key, clicks: 0, prevClicks: before.clicks, position: null, prevPosition: before.position })
  const d = (r) => r.clicks - r.prevClicks
  return { gained: out.filter((r) => d(r) > 0).sort((a, b) => d(b) - d(a)).slice(0, top), lost: out.filter((r) => d(r) < 0).sort((a, b) => d(a) - d(b)).slice(0, top) }
}

/** The change against the previous period for a tile, up always better (a position from 8.4 to 6.1 reads "▲ 2.3"); null with nothing to compare. */
export function change(current, previous, { lowerIsBetter = false, format = (n) => formatNumber(n) } = {}) {
  if (current === null || current === undefined || !(previous > 0)) return null
  const title = t('Previous period: {was}', { was: format(previous) })
  if (lowerIsBetter) {
    const places = previous - current
    if (!(current > 0) || Math.abs(places) < 0.05) return current > 0 ? { better: null, text: '=', title } : null
    return { better: places > 0, text: `${places > 0 ? '▲' : '▼'} ${formatNumber(Math.abs(places), { maximumFractionDigits: 1 })}`, title }
  }
  const share = (current - previous) / previous
  if (Math.abs(share) < 0.0005) return { better: null, text: '0%', title }
  return { better: share > 0, text: `${share > 0 ? '+' : '−'}${formatPercent(Math.abs(share), Math.abs(share) < 0.1 ? 1 : 0)}`, title }
}

/** OpenSEO's "8.4 → 6.1": better when the position fell (lower ranks higher). */
export function positionMove(from, to) {
  if (from === null && to === null) return null
  const p = (n) => formatNumber(n, { maximumFractionDigits: 1 })
  return { better: from === null || to === null || Math.abs(from - to) < 0.05 ? null : to < from, text: `${from === null ? t('new') : p(from)} → ${to === null ? '–' : p(to)}` }
}

/** Text a spreadsheet won't run as a formula: a quote before a leading =, +, -, @ or tab. */
export const sheetSafe = (text) => String(text ?? '').replace(/^[=+\-@\t\r\n]/, "'$&")

/** { value, error }: what load() gives, or when it fails, what is kept and why. */
export async function refreshOrKeep(kept, load) {
  try {
    return { value: await load(), error: null }
  } catch (err) {
    if (!kept) throw err
    return { value: kept, error: err }
  }
}

// ---- names for people ----

// Search Console names countries in ISO alpha-3, Intl in alpha-2; mostly the first two letters, these are the rest.
const A3 = new Map('abw:aw ago:ao ala:ax and:ad are:ae arm:am ata:aq atf:tf atg:ag aut:at bdi:bi ben:bj bes:bq bgd:bd bhs:bs bih:ba blr:by blz:bz brb:bb brn:bn caf:cf chl:cl chn:cn cod:cd cog:cg cok:ck com:km cpv:cv cuw:cw cym:ky dnk:dk esh:eh est:ee flk:fk fro:fo fsm:fm gin:gn glp:gp gnb:gw gnq:gq grd:gd grl:gl guf:gf guy:gy irl:ie irq:iq isr:il jam:jm kaz:kz kor:kr lbr:lr lby:ly mac:mo maf:mf mdg:mg mdv:mv mex:mx mlt:mt mne:me mnp:mp moz:mz mtq:mq myt:yt niu:nu pak:pk pcn:pn plw:pw png:pg pol:pl prk:kp prt:pt pry:py pyf:pf sen:sn sgs:gs slb:sb slv:sv spm:pm srb:rs sur:sr svk:sk svn:si swe:se swz:sz syc:sc tcd:td tkm:tm tun:tn tur:tr tuv:tv ukr:ua ury:uy wlf:wf'.split(' ').map((p) => p.split(':')))
let regions
/** "Netherlands" for "nld", in the person's language; the code in capitals when unknown. */
export function countryName(code) {
  const c = String(code ?? '').toLowerCase()
  try {
    regions ??= new Intl.DisplayNames([locale, 'en'], { type: 'region' })
    const name = /^[a-z]{3}$/.test(c) ? regions.of((A3.get(c) ?? c.slice(0, 2)).toUpperCase()) : ''
    if (name && name.length > 2) return name
  } catch {
    // An unknown code falls through.
  }
  return c.toUpperCase()
}

/** "Rich result" for "RICH_RESULT". */
export function codeLabel(code) {
  const s = String(code ?? '').replace(/_/g, ' ').toLowerCase()
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '–'
}

/** A page as its path; every page shares the origin. */
export function pagePath(url) {
  try {
    const u = new URL(url)
    return `${u.pathname}${u.search}` || '/'
  } catch {
    return String(url ?? '').replace(/^https?:\/\//, '')
  }
}

/** "example.com" for "sc-domain:example.com" or "https://www.example.com/". */
export const siteLabel = (siteUrl) => String(siteUrl ?? '').replace(/^sc-domain:/, '').replace(/^https?:\/\//, '').replace(/\/$/, '')

export const PERMISSION_LABELS = { siteOwner: 'Owner', siteFullUser: 'Full user', siteRestrictedUser: 'Restricted user', siteUnverifiedUser: 'Not verified' }

/** Whether a property covers a domain (a domain property covers its subdomains). */
export function siteMatches(siteUrl, domain) {
  const want = bareDomain(domain)
  const s = String(siteUrl ?? '')
  if (!want) return false
  if (!s.startsWith('sc-domain:')) return bareDomain(s) === want
  const d = s.slice(10).toLowerCase()
  return want === d || want.endsWith(`.${d}`)
}

/** Whether a URL belongs to a property: any host of a domain property, the exact prefix of a URL-prefix one. */
export function urlInProperty(url, siteUrl) {
  let u
  try {
    u = new URL(url)
  } catch {
    return false
  }
  const s = String(siteUrl ?? '')
  if (!/^https?:$/.test(u.protocol)) return false
  if (!s.startsWith('sc-domain:')) return url.startsWith(s)
  const d = s.slice(10).toLowerCase()
  return u.hostname === d || u.hostname.endsWith(`.${d}`)
}

// ---- which site and property a project reads ----

export const getBinding = (projectId) => db.get('google-binding', projectId)

/** Changes a project's binding with patch (an object, or binding → object), creating it when missing. */
export async function saveBinding(projectId, patch) {
  const make = (b) => ({ ...b, ...(typeof patch === 'function' ? patch(b) : patch) })
  return (await db.update('google-binding', projectId, make)) ?? db.put('google-binding', make({ id: projectId, projectId, at: Date.now(), gsc: null, ga4: null, snapshot: null, ga4Snapshot: null }))
}

/** What the project has connected, for the project context and the companion. */
export async function googleSummary(projectId) {
  const [b, ix] = await Promise.all([getBinding(projectId), db.get('indexnow', projectId)])
  return { searchConsole: b?.gsc ? { siteUrl: b.gsc.siteUrl } : null, analytics: b?.ga4 ? { propertyId: b.ga4.propertyId, displayName: b.ga4.displayName } : null, indexNow: Boolean(ix?.key) }
}

const GSC = 'https://www.googleapis.com/webmasters/v3'

/** The Search Console sites on the signed-in account. */
export async function listSites(account) {
  const data = await google(`${GSC}/sites`, { account })
  return (Array.isArray(data.siteEntry) ? data.siteEntry : []).filter((s) => typeof s?.siteUrl === 'string').map((s) => ({ siteUrl: s.siteUrl, permissionLevel: str(s.permissionLevel), selectable: s.permissionLevel !== 'siteUnverifiedUser' }))
}

/** Sites matching the project's domain first, then domain properties, unverified last. */
export function sortSites(sites, domain) {
  const rank = (s) => (siteMatches(s.siteUrl, domain) ? 0 : 2) + (s.siteUrl.startsWith('sc-domain:') ? 0 : 1) + (s.selectable ? 0 : 4)
  return [...sites].sort((a, b) => rank(a) - rank(b) || a.siteUrl.localeCompare(b.siteUrl))
}

/** The first working account (or the one named) whose list(id) has an item that matches: { account, item }, or null. */
export async function findIn(account, list, match) {
  for (const a of (await googleStatus()).accounts) {
    if (!a.signedIn || (account && a.id !== account)) continue
    const item = (await list(a.id).catch((err) => (account ? Promise.reject(err) : []))).find(match)
    if (item) return { account: a, item }
  }
  return null
}

/** Binds a verified site of one of the person's accounts (the one named, or the first that has it); the project keeps which account. */
export async function setSite(projectId, siteUrl, account) {
  const { account: a, item: match } = (await findIn(account, listSites, (s) => s.siteUrl === siteUrl)) ?? {}
  if (!match) throw new GoogleError(t('That site isn’t on the signed-in Google account.'), { code: 'not_found', fix: t('List the sites and pick one of them.') })
  if (!match.selectable) throw new GoogleError(t('You don’t have verified access to that site.'), { code: 'no_access', fix: t('Verify it in Search Console first.') })
  return saveBinding(projectId, { gsc: { siteUrl, permissionLevel: match.permissionLevel, account: a.id || undefined, user: a.user, at: Date.now() }, snapshot: null })
}

export const clearSite = (projectId) => saveBinding(projectId, { gsc: null, snapshot: null })

/** The project's site and the account it is read as (none in a binding from before accounts: the first). */
async function boundSite(projectId) {
  const gsc = (await getBinding(projectId))?.gsc
  if (!gsc?.siteUrl) throw new GoogleError(t('Search Console isn’t connected for this project.'), { code: 'not_connected', fix: t('Open SEO › Search Console, sign in and pick the site.') })
  return gsc
}

/** searchAnalytics.query for the project's site: { siteUrl, request, rows }. Free. */
export async function gscQuery(projectId, input) {
  const { siteUrl, account } = await boundSite(projectId)
  const request = buildSearchAnalyticsRequest(input)
  const data = await google(`${GSC}/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`, { method: 'POST', body: request, timeout: 90_000, account })
  return { siteUrl, request, rows: cleanRows(data.rows) }
}

const ROWS = { daily: 500, compare: 1000 }
const periods = (f) => {
  const range = resolveDateRange({ dateRange: f.dateRange })
  return { range, prev: previousPeriod(range.startDate, range.endDate), type: f.searchType ?? 'web' }
}

/** The page's report: totals and trend for both periods, opportunities, the countries for the filter, and whether Google splits queries by brand. */
export async function performanceReport(projectId, f = {}) {
  const { range, prev, type } = periods(f)
  const q = (input) => gscQuery(projectId, { type, filters: buildGscFilters(f), ...range, ...input })
  const [current, previous, queryPages, countries, brands] = await Promise.all([
    q({ dimensions: ['date'], rowLimit: ROWS.daily }),
    q({ dimensions: ['date'], rowLimit: ROWS.daily, ...prev }),
    // Most of the 5–20 band has no clicks and rows come by clicks, so read Google's largest page.
    type === 'web' ? q({ dimensions: ['query', 'page'], rowLimit: GSC_API_MAX_ROWS }) : { rows: [] },
    q({ dimensions: ['country'], filters: buildGscFilters(f, 'country'), rowLimit: 25 }),
    type === 'web' && !f.queryFilter ? q({ dimensions: ['brandedClassification'], filters: buildGscFilters(f, 'brandedClassification') }) : null,
  ])
  return {
    siteUrl: current.siteUrl,
    range: { ...range, prevStartDate: prev.startDate, prevEndDate: prev.endDate },
    totals: sumTotals(current.rows),
    prevTotals: sumTotals(previous.rows),
    trend: buildDailyTrend(current.rows, range.startDate, range.endDate),
    prevTrend: buildDailyTrend(previous.rows, prev.startDate, prev.endDate),
    striking: buildStrikingDistanceRows(queryPages.rows),
    countries: toDimensionRows(countries.rows),
    // No rows for a site Google doesn't classify by brand.
    brandClassified: brands ? brands.rows.length > 0 : null,
  }
}

/** One dimension's rows (limit from startRow), each with its clicks in the previous period. */
export async function dimensionTable(projectId, f, dimension, { startRow = 0, limit = 1000 } = {}) {
  const { range, prev, type } = periods(f)
  const base = { type, filters: buildGscFilters(f), dimensions: [dimension] }
  const dated = dimension === 'date'
  const [result, previous] = await Promise.all([gscQuery(projectId, { ...base, ...range, rowLimit: dated ? ROWS.daily : limit, startRow }), dated ? null : gscQuery(projectId, { ...base, ...prev, rowLimit: ROWS.compare })])
  const prevClicks = previous ? previousClicksLookup(previous.rows, ROWS.compare) : () => null
  return { rows: toDimensionRows(result.rows).map((r) => ({ ...r, prevClicks: prevClicks(r.key) })), hasMore: !dated && result.rows.length >= limit }
}

/** The queries or pages that gained and lost the most clicks. */
export async function whatMoved(projectId, f, dimension) {
  const { range, prev, type } = periods(f)
  const base = { type, filters: buildGscFilters(f), dimensions: [dimension], rowLimit: ROWS.compare }
  const [cur, before] = await Promise.all([gscQuery(projectId, { ...base, ...range }), gscQuery(projectId, { ...base, ...prev })])
  return buildClickChanges(cur.rows, before.rows, ROWS.compare)
}

/** One query or page: totals and trend for both periods, and its top pages (or queries). Its own key replaces a text filter on its dimension. */
export async function detail(projectId, f, dimension, key) {
  const { range, prev, type } = periods(f)
  const own = { operator: 'equals', expression: key }
  const filters = buildGscFilters({ ...f, ...(dimension === 'page' ? { pageFilter: own } : { queryFilter: own }) })
  const daily = { type, filters, dimensions: ['date'], rowLimit: ROWS.daily }
  const [cur, before, related] = await Promise.all([
    gscQuery(projectId, { ...daily, ...range }),
    gscQuery(projectId, { ...daily, ...prev }),
    QUERY_TYPES.has(type) ? gscQuery(projectId, { type, filters, ...range, dimensions: [dimension === 'page' ? 'query' : 'page'], rowLimit: 10 }) : { rows: [] },
  ])
  return { totals: sumTotals(cur.rows), prevTotals: sumTotals(before.rows), trend: buildDailyTrend(cur.rows, range.startDate, range.endDate), prevTrend: buildDailyTrend(before.rows, prev.startDate, prev.endDate), related: toDimensionRows(related.rows) }
}

/** The project's most-clicked pages. */
export async function topPages(projectId, n = 10) {
  return (await gscQuery(projectId, { dimensions: ['page'], rowLimit: n })).rows.map((r) => r.keys[0]).filter(Boolean)
}

// ---- URL inspection ----

/** Asks Google about pages, five at a time (each takes seconds). A page's own failure is its row; a sign-in or setup failure stops all. */
export async function inspectUrls(projectId, urls, { languageCode, onProgress } = {}) {
  const { siteUrl, account } = await boundSite(projectId)
  const list = [...new Set(urls.map((u) => String(u).trim()).filter(Boolean))]
  const results = []
  let next = 0
  let stop = null
  const worker = async () => {
    while (next < list.length && !stop) {
      const i = next++
      const url = list[i]
      if (!urlInProperty(url, siteUrl)) results[i] = { url, result: null, error: t('This address isn’t part of {site}.', { site: siteUrl }) }
      else {
        try {
          const data = await google('https://searchconsole.googleapis.com/v1/urlInspection/index:inspect', { method: 'POST', body: { siteUrl, inspectionUrl: url, ...(languageCode ? { languageCode } : {}) }, timeout: 60_000, account })
          results[i] = { url, result: data.inspectionResult ?? null }
        } catch (err) {
          if (['signed_out', 'scope', 'api_disabled'].includes(err?.code)) return void (stop = err)
          results[i] = { url, result: null, error: err?.message ?? String(err) }
        }
      }
      onProgress?.(results.filter(Boolean).length, list.length)
    }
  }
  await Promise.all(Array.from({ length: Math.min(5, list.length) }, worker))
  if (stop) throw stop
  return { siteUrl, results }
}

const strList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [])

/** An inspection as a flat row; Google's chosen canonical against the declared one often answers "why isn't it indexed?". */
export function inspectionRow({ url, result, error }) {
  const ix = result?.indexStatusResult ?? {}
  const googleCanonical = str(ix.googleCanonical)
  const userCanonical = str(ix.userCanonical)
  const link = str(result?.inspectionResultLink)
  return {
    url,
    error: error ?? null,
    verdict: str(ix.verdict) || (error ? 'ERROR' : 'UNKNOWN'),
    coverage: str(ix.coverageState),
    indexing: str(ix.indexingState),
    robots: str(ix.robotsTxtState),
    fetch: str(ix.pageFetchState),
    lastCrawl: str(ix.lastCrawlTime) || null,
    crawledAs: str(ix.crawledAs),
    googleCanonical,
    userCanonical,
    canonicalMismatch: Boolean(googleCanonical && userCanonical && googleCanonical !== userCanonical),
    mobile: str(result?.mobileUsabilityResult?.verdict),
    richResults: str(result?.richResultsResult?.verdict),
    sitemaps: strList(ix.sitemap),
    referringUrls: strList(ix.referringUrls),
    link: /^https:\/\/search\.google\.com\//.test(link) ? link : null,
  }
}

/** The canonical in words, a mismatch called out. */
export function canonicalSummary(googleCanonical, userCanonical) {
  if (googleCanonical && userCanonical && googleCanonical !== userCanonical) return t('Google chose {google}, the page declares {user}', { google: googleCanonical, user: userCanonical })
  return googleCanonical || userCanonical || ''
}

// ---- the dashboard's snapshot ----

export const isStale = (s) => !s?.at || Date.now() - s.at > 20 * 3_600_000
const round = (n, d) => Math.round(n * 10 ** d) / 10 ** d
const roundTotals = (x) => ({ clicks: x.clicks, impressions: x.impressions, ctr: round(x.ctr, 4), position: round(x.position, 1) })

const snapshotOf = (report) => ({ at: Date.now(), siteUrl: report.siteUrl, ...report.range, totals: roundTotals(report.totals), prevTotals: roundTotals(report.prevTotals), daily: report.trend.map((d) => d.clicks), dailyImpressions: report.trend.map((d) => d.impressions) })

/** Keeps the default view's numbers (last 28 days vs the 28 before) for overview(), from a report or periodTotals(). */
export async function saveSnapshot(projectId, report) {
  const snapshot = report.daily ? report : snapshotOf(report)
  await saveBinding(projectId, { snapshot })
  return snapshot
}

/** A range's totals against the period before and its daily clicks (two free calls), as a snapshot. */
export async function periodTotals(projectId, dateRange) {
  const { range, prev } = periods({ dateRange })
  const q = (r) => gscQuery(projectId, { dimensions: ['date'], rowLimit: ROWS.daily, ...r })
  const [cur, before] = await Promise.all([q(range), q(prev)])
  return snapshotOf({ siteUrl: cur.siteUrl, range: { ...range, prevStartDate: prev.startDate, prevEndDate: prev.endDate }, totals: sumTotals(cur.rows), prevTotals: sumTotals(before.rows), trend: buildDailyTrend(cur.rows, range.startDate, range.endDate) })
}

export const refreshSnapshot = async (projectId) => saveSnapshot(projectId, await periodTotals(projectId))

function stat(label, current, previous, options) {
  const c = change(current, previous, options)
  return { label, value: (options?.format ?? ((n) => formatNumber(n)))(current), change: c?.text, tone: c?.better === true ? 'success' : c?.better === false ? 'danger' : undefined }
}

// site:, inurl:… is someone checking the site, not a search finding it.
const OPERATOR = /(?:^|\s)-?(?:site|filetype|(?:all)?in(?:url|title|text)):\S/i

/** OpenSEO's new this week: queries with 10+ impressions in the week that the four before lacked, most seen first. */
export function newQueries(recent, baseline, top = 25) {
  const seen = new Set(baseline.map((r) => r.keys?.[0]))
  return recent.filter((r) => r.keys?.[0] && r.impressions >= 10 && !seen.has(r.keys[0]) && !OPERATOR.test(r.keys[0])).sort((a, b) => b.impressions - a.impressions).slice(0, top).map((r) => ({ query: r.keys[0], clicks: r.clicks, impressions: r.impressions }))
}

/** { rows, hasData }, kept a day as OpenSEO keeps it; a full page of the four weeks may miss quiet queries, so then each is checked alone. */
export async function emergingQueries(projectId) {
  const key = `gsc-new|${projectId}|${(await getBinding(projectId))?.gsc?.siteUrl}`
  const kept = await db.cacheGet(key, 86_400_000)
  if (kept) return kept.value
  const value = await findNew(projectId)
  await db.cachePut(key, value)
  return value
}
async function findNew(projectId) {
  const week = resolveDateRange({ dateRange: 'last_7_days' })
  const before = { startDate: shiftDate(week.startDate, -28), endDate: shiftDate(week.startDate, -1) }
  const q = (input) => gscQuery(projectId, { dimensions: ['query'], rowLimit: GSC_API_MAX_ROWS, dataState: 'final', ...input })
  const [recent, past] = await Promise.all([q(week), q(before)])
  let rows = newQueries(recent.rows, past.rows)
  if (past.rows.length >= GSC_API_MAX_ROWS) {
    const had = await Promise.all(rows.map((r) => q({ ...before, rowLimit: 1, filters: [{ dimension: 'query', operator: 'equals', expression: r.query }] })))
    rows = rows.filter((_, i) => !had[i].rows.some((x) => x.impressions > 0))
  }
  return { rows, hasData: recent.rows.length > 0 }
}

/** The dashboard's card from the snapshots the pages and the job keep: never calls Google. With Search Console, panel(node) fills the dashboard's with OpenSEO's (searchCard). */
export async function overview(projectId) {
  const b = await getBinding(projectId)
  const s = b?.gsc ? b.snapshot : null
  const a = b?.ga4 ? b.ga4Snapshot : null
  if (!s && !a?.current) return null
  const ga = a?.current && stat(t('Organic sessions'), a.current.sessions ?? 0, a.previous?.sessions ?? null)
  const stats = []
  if (s) stats.push(stat(t('Clicks'), s.totals.clicks, s.prevTotals.clicks), stat(t('Impressions'), s.totals.impressions, s.prevTotals.impressions))
  if (s?.totals.impressions > 0) stats.push(stat(t('Average position'), s.totals.position, s.prevTotals.position, { lowerIsBetter: true, format: (n) => formatNumber(n, { maximumFractionDigits: 1 }) }))
  if (ga) stats.push(ga)
  return { title: s ? t('Search Console') : t('Analytics'), href: s ? 'search-console' : 'analytics', stats, note: t('Last 28 days, compared with the 28 days before.'), updatedAt: Math.max(s?.at ?? 0, a?.at ?? 0), panel: s && ((node) => (import('./search-console.js').then((m) => m.searchCard(node, projectId, ga)), node)) }
}

/** The background job: refreshes stale snapshots about daily while signed in, so the dashboard stays current. Free. */
export async function runGoogleJobs({ deadline = Infinity } = {}) {
  if (!(await googleStatus()).signedIn) return { summary: '', again: false }
  let refreshed = 0
  for (const b of await db.list('google-binding')) {
    if (Date.now() > deadline) return { summary: `Google: refreshed ${refreshed}.`, again: true }
    try {
      if (b.gsc && isStale(b.snapshot)) refreshed += Boolean(await refreshSnapshot(b.projectId))
      if (b.ga4 && isStale(b.ga4Snapshot)) refreshed += Boolean(await (await import('./ga4.js')).refreshGa4Snapshot(b.projectId))
    } catch {
      // An ended sign-in or a removed property waits for the person to open the page.
    }
  }
  return { summary: refreshed ? `Google: refreshed ${refreshed} snapshot(s).` : '', again: false }
}

// ---- IndexNow ----

export const indexNowSetup = (projectId) => db.get('indexnow', projectId)

/** The project's IndexNow key (32 hex characters), made on first use. */
export async function ensureIndexNowKey(projectId) {
  const have = await indexNowSetup(projectId)
  if (have?.key) return { record: have, created: false }
  const key = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')
  return { record: await db.put('indexnow', { id: projectId, projectId, at: Date.now(), key, hosts: {}, log: [] }), created: true }
}

/** A host's key file: found, missing, wrong_content, redirects, moved (to the same file on another host), unreachable, or unknown (bot wall, error, timeout). */
export async function checkKeyFile(host, key) {
  const url = `https://${host}/${key}.txt`
  let res
  try {
    res = await siteFetch(url, { timeout: 10_000 })
  } catch (err) {
    return /time ?out|too long/i.test(`${err?.name} ${err?.message}`) ? 'unknown' : 'unreachable'
  }
  if (res.status === 404 || res.status === 410) return 'missing'
  if (res.status >= 300 && res.status < 400) {
    let to = null
    try {
      to = new URL(res.headers.location ?? '', url)
    } catch {
      // A broken location is a plain redirect.
    }
    return to && to.hostname !== host && to.pathname === `/${key}.txt` ? 'moved' : 'redirects'
  }
  if (res.status < 200 || res.status >= 300) return 'unknown'
  return String(res.body ?? '').trim() === key ? 'found' : 'wrong_content'
}

/** The key file on the bare domain and on www, kept on the record. */
export async function checkKeyFiles(projectId, domain) {
  const rec = await indexNowSetup(projectId)
  if (!rec?.key) return []
  const hosts = await Promise.all(siteHosts(domain).map(async (host) => ({ host, status: await checkKeyFile(host, rec.key) })))
  const at = Date.now()
  await db.update('indexnow', projectId, (r) => ({ ...r, hosts: { ...r.hosts, ...Object.fromEntries(hosts.map((x) => [x.host, { status: x.status, at }])) } }))
  return hosts
}

/** The setup mistake the engines would refuse later; null when fine or unclear. */
export function keyFileProblem(status, host) {
  if (status === 'missing') return t('No key file at the root of https://{host}. Upload it there, then try again.', { host })
  if (status === 'wrong_content') return t('The key file on https://{host} should contain only the key.', { host })
  if (status === 'redirects' || status === 'moved') return t('The key file on https://{host} redirects. Upload it to https://{host} itself.', { host })
  return null
}

/** What IndexNow's answer means. */
export function describeIndexNow(status, urlCount, host) {
  const urls = t('{n} URL(s)', { n: formatNumber(urlCount) })
  if (status === 200 || status === 202) return { status: 'submitted', message: status === 200 ? t('Submitted {urls}.', { urls }) : t('Submitted {urls}; the engines check the key file on https://{host} first.', { urls, host }) }
  if (status === 403) return { status: 'failed', message: t('The key wasn’t accepted. The key file on https://{host} should contain only the key.', { host }) }
  if (status === 422) return { status: 'failed', message: t('IndexNow says these URLs aren’t on https://{host}, or the key doesn’t match.', { host }) }
  if (status === 429) return { status: 'failed', message: t('The engines refuse submissions for now. Try later, and submit only changed pages.') }
  return { status: 'failed', message: status === undefined ? t('IndexNow didn’t answer. Try again later.') : t('IndexNow answered HTTP {status}.', { status }) }
}

async function postIndexNow(body) {
  if (!bridge()?.fetch) throw new Error(t('This page can’t reach IndexNow.'))
  let status
  for (let attempt = 0; attempt < 2; attempt++) {
    status = await bridge().fetch('https://api.indexnow.org/indexnow', { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body, timeout: 15_000 }).then((r) => r.status, () => undefined)
    // The engines share submissions, so one endpoint does; a busy one is tried once more.
    if (status !== undefined && status !== 429 && status < 500) break
    if (attempt === 0) await sleep(1500)
  }
  return status
}

/** Sends URLs on the project's site to IndexNow, one request per host (10,000 at most), off-site ones skipped; a readable host's key file is checked first. */
export async function submitIndexNow(projectId, domain, urls) {
  const site = bareDomain(domain)
  if (!site) throw new Error(t('Add the project’s website before using IndexNow.'))
  const { record, created } = await ensureIndexNowKey(projectId)
  const byHost = new Map()
  const skipped = []
  for (const raw of urls) {
    let u = null
    try {
      u = new URL(String(raw).trim())
    } catch {
      // Not an address: skipped below.
    }
    if (!u || !/^https?:$/.test(u.protocol) || (u.hostname !== site && !u.hostname.endsWith(`.${site}`))) {
      skipped.push(String(raw))
      continue
    }
    u.hash = ''
    if (!byHost.has(u.hostname)) byHost.set(u.hostname, new Set())
    byHost.get(u.hostname).add(u.href)
  }
  const hosts = []
  const seen = {}
  for (const [host, set] of byHost) {
    const list = [...set].slice(0, 10_000)
    let problem = null
    if (await canReach([host])) {
      seen[host] = { status: await checkKeyFile(host, record.key), at: Date.now() }
      problem = keyFileProblem(seen[host].status, host)
    }
    const res = problem ? { status: 'failed', message: problem } : describeIndexNow(await postIndexNow(JSON.stringify({ host, key: record.key, keyLocation: `https://${host}/${record.key}.txt`, urlList: list })), list.length, host)
    hosts.push({ host, urlCount: list.length, ...res, urls: list })
  }
  const at = Date.now()
  await db.update('indexnow', projectId, (r) => ({ ...r, hosts: { ...r.hosts, ...seen }, log: [...hosts.map((x) => ({ at, host: x.host, urlCount: x.urlCount, status: x.status, message: x.message, urls: x.urls.slice(0, 20) })), ...(r.log ?? [])].slice(0, 200) }))
  return { key: record.key, keyCreated: created, hosts: hosts.map(({ urls: _u, ...x }) => x), skipped }
}

await wordsFor(import.meta.url)
