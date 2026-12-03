/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getDomain } from 'tldts'
import { isSignInUrl } from '@shared/signInHosts'
import type { OnBeforeRequestListenerDetails } from 'electron'
import { CLEAN_URL_RULES, DEBOUNCE_RULES, QUERY_FILTER_RULES, type BounceRule, type ParamRule } from './braveLists'

// Clean links (Settings › Privacy › Tracking, on by default), as Brave does it,
// on Brave's own lists (braveLists.ts):
// - PV-06 Tracking parameters: a top-level GET navigation that comes from
//   another site (or from no page: typed, a bookmark, another app) loses the
//   click ids sites add to links (fbclid, gclid, msclkid, …; a few only on
//   their own sites, such as YouTube's si). Same-site navigations and
//   same-site redirects keep everything, as do parameters with no value and
//   urldefense.com. Brave's query_filter/browser/utils.cc, step for step.
// - PV-07 Bounce tracking: a top-level navigation to a known click-tracking
//   redirector (affiliate and email-link trackers) goes straight to the
//   address it carries, when that is an http(s) page on another site, so the
//   tracker never sees the visit. At most MAX_HOPS redirects per navigation,
//   one count for skips and parameter cleans together.
//   Brave's debounce/core/browser/debounce_rule.cc.
// - PV-08 AMP: Google's AMP viewer (google.com/amp/s/…) and the AMP caches
//   (*.cdn.ampproject.org/c/s/…, turbopages.org) open the publisher's own
//   page; they are among Brave's debounce rules. Brave also reads a page's
//   HTML for <html amp> and its canonical link; Atelier doesn't, so an AMP
//   page served from the publisher's own site stays as it is.
// - PV-09 Copy clean link: the link and address menus copy an address
//   without the tracking parameters of clean-urls.json (utm_* among them),
//   whatever the switch says; nothing is navigated.
// Sign-in pages (signInHosts.ts) are never touched, and neither is a site
// where ads and trackers are allowed (protections down, as Shields down).

/** Redirects per navigation, bounce skips and parameter cleans together, as Brave's redirect-chain limit, so two rules can never bounce a tab back and forth. */
export const MAX_HOPS = 7
/** Hosts Brave never filters: a link rewriter whose links stop working without their parameters. */
const EXEMPT_HOSTS = new Set(['urldefense.com'])
/** Stripped unless the address matches: unsubscribe and web-view links need these ids to work. */
const CONDITIONAL: readonly [param: string, keepWhen: RegExp][] = [
  ['ck_subscriber_id', /\/unsubscribe/],
  ['h_sid', /\/email\//],
  ['h_slt', /\/email\//],
  ['mkt_tok', /([uU]nsubscribe|emailWebview)/],
]

// ---- match patterns ----

interface Pattern {
  schemes: readonly string[] | null
  host: { any: true } | { name: string; subdomains: boolean }
  path: RegExp
}

const patternCache = new Map<string, Pattern | null>()

/** A Chromium match pattern (`*://*.example.com/path*`): `*` scheme means http and https, `*.` takes subdomains too, and the path part covers the query. */
export function parsePattern(source: string): Pattern | null {
  if (patternCache.has(source)) return patternCache.get(source) ?? null
  const m = /^(\*|https?):\/\/(\*|(?:\*\.)?[^/*]+)(\/.*)$/.exec(source)
  let parsed: Pattern | null = null
  if (m) {
    const [, scheme, host, path] = m as unknown as [string, string, string, string]
    const glob = path.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')
    parsed = {
      schemes: scheme === '*' ? null : [scheme],
      host: host === '*' ? { any: true } : { name: host.replace(/^\*\./, '').toLowerCase(), subdomains: host.startsWith('*.') },
      path: new RegExp(`^${glob}$`),
    }
  }
  patternCache.set(source, parsed)
  return parsed
}

export function matchesPattern(url: URL, source: string): boolean {
  const p = parsePattern(source)
  if (!p) return false
  const scheme = url.protocol.slice(0, -1)
  if (scheme !== 'http' && scheme !== 'https') return false
  if (p.schemes && !p.schemes.includes(scheme)) return false
  if (!('any' in p.host)) {
    const host = url.hostname.toLowerCase()
    if (host !== p.host.name && !(p.host.subdomains && host.endsWith(`.${p.host.name}`))) return false
  }
  return p.path.test(url.pathname + url.search)
}

const matchesRule = (url: URL, rule: { include: readonly string[]; exclude: readonly string[] }): boolean =>
  rule.include.some((p) => matchesPattern(url, p)) && !rule.exclude.some((p) => matchesPattern(url, p))

// ---- sites ----

function parse(url: string): URL | null {
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : null
  } catch {
    return null
  }
}

/** The registrable domain (private registries count, as Chromium's SameDomainOrHost), or the host itself. */
export function siteKey(host: string): string {
  const bare = host.replace(/^\[|\]$/g, '').toLowerCase()
  return getDomain(bare, { allowPrivateDomains: true }) ?? bare
}

function sameSite(a: URL, b: URL): boolean {
  return siteKey(a.hostname) === siteKey(b.hostname)
}

// ---- tracking parameters (PV-06, PV-09) ----

/**
 * The query without the listed parameters, each kept exactly as written and
 * in its order (Brave splits on & by hand rather than reparsing, so nothing
 * else in the address changes); null when nothing was removed. A token with
 * no `=`, no name or no value always stays.
 */
export function stripParams(query: string, blocked: ReadonlySet<string>, spec: string, conditional = false): string | null {
  let stripped = false
  const kept: string[] = []
  for (const token of query.split('&')) {
    const eq = token.indexOf('=')
    const name = eq < 0 ? '' : token.slice(0, eq)
    const value = eq < 0 ? '' : token.slice(eq + 1)
    if (eq < 0 || !name || !value) {
      kept.push(token)
      continue
    }
    if (blocked.has(name)) {
      stripped = true
      continue
    }
    const rule = conditional ? CONDITIONAL.find(([param]) => param === name) : undefined
    if (rule && !rule[1].test(spec)) {
      stripped = true
      continue
    }
    kept.push(token)
  }
  return stripped ? kept.join('&') : null
}

function paramsFor(url: URL, rules: readonly ParamRule[]): Set<string> {
  const out = new Set<string>()
  for (const rule of rules) if (matchesRule(url, rule)) for (const p of rule.params) out.add(p)
  return out
}

function withQuery(url: URL, query: string): string {
  const next = new URL(url.href)
  next.search = query ? `?${query}` : ''
  return next.href
}

/** The address without the tracking parameters Brave strips on navigation; null when there are none. */
export function filterQuery(url: string): string | null {
  const u = parse(url)
  if (!u || u.search.length < 2 || EXEMPT_HOSTS.has(u.hostname.toLowerCase())) return null
  const query = u.search.slice(1)
  const clean = stripParams(query, paramsFor(u, QUERY_FILTER_RULES), u.href, true)
  return clean !== null && clean.length < query.length ? withQuery(u, clean) : null
}

export interface NavigationRequest {
  url: string
  method: string
  /** The origin that started the navigation, as Brave's request initiator; null when the browser started it (typed, a bookmark, another app). */
  initiator: string | null
  /** The address that redirected here; null for the first request of a navigation. */
  redirectedFrom: string | null
  /** The redirect was Atelier's own (an earlier clean or skip). */
  internalRedirect: boolean
}

/** Brave's MaybeApplyQueryStringFilter: where a navigation goes without its tracking parameters, or null to leave it. */
export function queryFilterTarget(r: NavigationRequest): string | null {
  if (r.method !== 'GET') return null
  const url = parse(r.url)
  if (!url || url.search.length < 2) return null
  if (r.redirectedFrom !== null) {
    if (r.internalRedirect) return null
    const from = parse(r.redirectedFrom)
    if (from && sameSite(from, url)) return null
  } else if (r.initiator) {
    const from = parse(r.initiator)
    if (from && sameSite(from, url)) return null
  }
  return filterQuery(r.url)
}

/** Brave's URLSanitizerService: each clean-urls.json rule that matches strips its parameters, in order. */
export function sanitizeUrl(url: string): string {
  let u = parse(url)
  if (!u) return url
  for (const rule of CLEAN_URL_RULES) {
    if (u.search.length < 2 || !matchesRule(u, rule)) continue
    const clean = stripParams(u.search.slice(1), new Set(rule.params), u.href)
    if (clean !== null) u = new URL(withQuery(u, clean))
  }
  return u.href
}

/**
 * PV-09: an address to copy, as Brave's "Copy link with strict cleaning":
 * past a bounce tracker to where it leads, without the navigation list's
 * tracking parameters, then without clean-urls.json's (utm_* among them).
 * Anything that isn't an http(s) address comes back as it is.
 */
export function cleanLinkForCopy(url: string): string {
  if (!parse(url)) return url
  let out = debounceTarget(url) ?? url
  out = filterQuery(out) ?? out
  return sanitizeUrl(out)
}

// ---- bounce tracking and AMP (PV-07, PV-08) ----

function base64UrlDecode(value: string): string | null {
  if (!/^[A-Za-z0-9_-]*={0,2}$/.test(value)) return null
  try {
    return Buffer.from(value.replace(/=+$/, ''), 'base64url').toString('utf8')
  } catch {
    return null
  }
}

/** Brave's REPLACE_PLUS_WITH_SPACE unescape of a path capture; the capture itself when it isn't valid escaping. */
function unescapeCapture(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '))
  } catch {
    return value
  }
}

function applyBounceRule(url: URL, rule: BounceRule): URL | null {
  if (!matchesRule(url, rule)) return null
  let value: string | null
  if (rule.action === 'regex-path') {
    const m = new RegExp(rule.param).exec(url.pathname)
    if (!m || m[0] !== url.pathname) return null
    const joined = m.slice(1).filter(Boolean).join('')
    value = joined ? unescapeCapture(joined) : null
  } else {
    value = url.searchParams.get(rule.param)
    if (value !== null && rule.action === 'base64,redirect') value = base64UrlDecode(value)
  }
  if (!value) return null
  let next = parse(value)
  // A destination that already has a scheme where the rule expects none is a broken rule, as in Brave.
  if (rule.prependScheme) {
    if (next) return null
    next = parse(`${rule.prependScheme}://${value}`)
  }
  // An http(s) page with a registrable domain on another site: never an IP address, a bare name or the tracker's own site.
  if (!next || !getDomain(next.hostname) || sameSite(url, next)) return null
  return next
}

/** Where a top-level navigation goes instead of a known click-tracking redirector or an AMP viewer; null for anything else. */
export function debounceTarget(url: string): string | null {
  const u = parse(url)
  if (!u) return null
  for (const rule of DEBOUNCE_RULES) {
    const next = applyBounceRule(u, rule)
    if (next) return next.href
  }
  return null
}

// ---- the mux layer ----

export interface CleanLinksContext {
  /** The Clean links switch of the profile the request belongs to. */
  enabled(): boolean
  /** Ads and trackers are allowed on this site (protections down there): its links are left alone. */
  protectionsDown(url: string): boolean
  /** A request of a tab's own page (not a popup, a pack or a worker). */
  isTabNavigation(d: Pick<OnBeforeRequestListenerDetails, 'webContentsId' | 'resourceType'>): boolean
  /** Told of each change, for the site info popover and tests. */
  onClean?(kind: 'params' | 'bounce', from: string, to: string, webContentsId: number | undefined): void
}

interface Chain {
  /** The last address this navigation asked for. */
  last: string
  /** Where Atelier sent it, when the last step was Atelier's own redirect. */
  sentTo: string | null
  kind: 'params' | 'bounce' | null
  hops: number
}

/** Navigations followed at once; older ones are forgotten first (a navigation lasts a few redirects at most). */
const CHAIN_LIMIT = 256

/**
 * The mux layer (onBeforeRequest, main frames of tabs): skips a bounce
 * tracker first, then strips tracking parameters. Electron keeps a request's
 * id across its redirects, Atelier's own included, so each navigation's chain
 * is followed by id: what redirected here, and whether that was Atelier.
 */
export function cleanLinksLayer(ctx: CleanLinksContext): { onBeforeRequest(d: OnBeforeRequestListenerDetails): { redirectURL: string } | null } {
  const chains = new Map<number, Chain>()
  const remember = (id: number, chain: Chain): void => {
    chains.delete(id)
    chains.set(id, chain)
    if (chains.size > CHAIN_LIMIT) chains.delete(chains.keys().next().value as number)
  }
  return {
    onBeforeRequest(d) {
      if (d.resourceType !== 'mainFrame' || !ctx.isTabNavigation(d)) return null
      const prev = chains.get(d.id) ?? null
      const ours = prev !== null && prev.sentTo === d.url
      const hops = prev?.hops ?? 0
      const leave = (): null => {
        remember(d.id, { last: d.url, sentTo: null, kind: null, hops })
        return null
      }
      if (!ctx.enabled() || isSignInUrl(d.url) || ctx.protectionsDown(d.url)) return leave()
      if (hops < MAX_HOPS) {
        const bounce = debounceTarget(d.url)
        if (bounce && !isSignInUrl(bounce)) {
          remember(d.id, { last: d.url, sentTo: bounce, kind: 'bounce', hops: hops + 1 })
          ctx.onClean?.('bounce', d.url, bounce, d.webContentsId)
          return { redirectURL: bounce }
        }
      }
      // A skipped bounce lands like a cross-site redirect from the tracker, so its parameters go too; a clean is final.
      // The initiator is Chromium's own origin, as Brave's (not the referrer, which rel=noreferrer, referrer policies and
      // downgrades empty). An opaque origin ('null') is never the same site, so its links are cleaned.
      const target = queryFilterTarget({
        url: d.url,
        method: d.method,
        initiator: d.initiatorOrigin ?? null,
        redirectedFrom: prev ? prev.last : null,
        internalRedirect: ours && prev?.kind === 'params',
      })
      if (!target || target === d.url) return leave()
      remember(d.id, { last: d.url, sentTo: target, kind: 'params', hops: hops + 1 })
      ctx.onClean?.('params', d.url, target, d.webContentsId)
      return { redirectURL: target }
    },
  }
}

// ---- referrers and speculative loads (PV-10, PV-11) ----

type Headers = Record<string, string>

function header(headers: Headers, name: string): { key: string; value: string } | null {
  for (const [key, value] of Object.entries(headers)) if (key.toLowerCase() === name) return { key, value }
  return null
}

/**
 * PV-10, as Brave with Shields up: a request to another origin carries only
 * the referring page's origin (strict-origin-when-cross-origin), whatever
 * policy the page asked for, and none from https to http. Chromium already
 * does this unless a page opts into sending more (unsafe-url,
 * no-referrer-when-downgrade); this holds the line for those pages. The
 * headers unchanged come back as null. (document.referrer in the page that
 * opens is Chromium's own and isn't changed.)
 */
export function cappedReferrer(headers: Headers, requestUrl: string): Headers | null {
  const found = header(headers, 'referer')
  if (!found) return null
  const to = parse(requestUrl)
  const from = parse(found.value)
  if (!to || !from || from.origin === to.origin) return null
  const out = { ...headers }
  if (from.protocol === 'https:' && to.protocol === 'http:') {
    delete out[found.key]
    return out
  }
  const origin = `${from.origin}/`
  if (found.value === origin) return null
  out[found.key] = origin
  return out
}

/**
 * PV-11: a page's speculation rules make Chromium fetch, and try to render,
 * pages nobody has clicked (Sec-Purpose: prefetch, or prefetch;prerender).
 * Brave turns preloading off; Atelier cancels those top-level requests in the
 * mux, which Electron allows where Chromium's switch isn't reachable. The
 * click itself then loads as usual. A page's <link rel=prefetch> of its own
 * files is a subresource and stays.
 */
export function isSpeculativeNavigation(d: { resourceType: string; requestHeaders: Headers }): boolean {
  if (d.resourceType !== 'mainFrame') return false
  const purpose = header(d.requestHeaders, 'sec-purpose')
  return purpose !== null && /\bpre(fetch|render)\b/i.test(purpose.value)
}
