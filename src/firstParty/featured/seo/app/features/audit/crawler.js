/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// OpenSEO's crawler parts with no storage or network of their own: callers pass io { fetch, render, parse, now, sleep }, so app, tool host and tests share them.
import { CRAWLER_TOKEN } from './issues.js'

/** What the crawler says it is; firewalls can allow it by the token. */
export const USER_AGENT = `Mozilla/5.0 (compatible; ${CRAWLER_TOKEN}/1.0; +site audit by the person who runs it)`

const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export const defaultIo = () => ({ now: () => Date.now(), sleep: sleepMs, parse: (html) => new DOMParser().parseFromString(html, 'text/html') })

// Click and campaign tags never change the page; keeping them would crawl it twice.
const TRACKING = new Set(['_pos', '_sid', '_ss', '_kx', 'srsltid', 'fbclid', 'gclid', 'gbraid', 'wbraid', 'dclid', 'msclkid', 'mc_cid', 'mc_eid'])

/** A URL as the crawl compares it. Trailing slashes stay: sites redirect between /a and /a/, and folding them would loop. */
export function normalizeUrl(url, base, { keepTracking = false } = {}) {
  try {
    const u = new URL(url, base)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    u.hash = ''
    if (!keepTracking) for (const key of [...u.searchParams.keys()]) if (TRACKING.has(key) || key.startsWith('utm_')) u.searchParams.delete(key)
    u.searchParams.sort()
    return u.href
  } catch {
    return null
  }
}

/** https, no www, sorted query: "is this effectively the start page". */
export function canonicalUrlKey(url) {
  try {
    const u = new URL(url)
    u.protocol = 'https:'
    u.hostname = u.hostname.replace(/^www\./, '')
    u.searchParams.sort()
    return u.href
  } catch {
    return String(url).toLowerCase()
  }
}

const port = (u) => u.port || (u.protocol === 'https:' ? '443' : '80')

/** The crawl's boundary: the same host (www or not), scheme and port, or an http → https upgrade. */
export function isSameOrigin(url, origin) {
  try {
    const a = new URL(url)
    const b = new URL(origin)
    if (!(a.hostname === b.hostname || a.hostname === `www.${b.hostname}` || b.hostname === `www.${a.hostname}`)) return false
    if (a.protocol === b.protocol) return port(a) === port(b)
    return b.protocol === 'http:' && a.protocol === 'https:' && port(b) === '80' && port(a) === '443'
  } catch {
    return false
  }
}

const PRIVATE_HOST = /^(localhost|metadata(\.google\.internal)?|.*\.(localhost|local|localdomain|internal|home\.arpa)|0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?(::1?|f[cd]|fe[89ab]))/i

// Atelier refuses this computer and the local network too; checking first saves a refused request.
export function isCrawlableUrl(url) {
  try {
    const u = new URL(url)
    return (u.protocol === 'http:' || u.protocol === 'https:') && !PRIVATE_HOST.test(u.hostname)
  } catch {
    return false
  }
}

const NON_DOCUMENT = /\.(?:jpe?g|png|gif|webp|avif|svg|ico|bmp|tiff?|heic|woff2?|ttf|otf|eot|mp4|webm|m4v|mov|avi|mp3|wav|ogg|m4a|flac|css|js|mjs|json|xml|txt|map|zip|gz|tgz|tar|rar|7z|dmg|exe)$/i
const SHOPIFY_NON_PAGES = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:customer_authentication\/|customer_identity\/|discount\/|password(?:\/|$))/i

/** A page worth fetching: no media or archives, no Cloudflare /cdn-cgi/ (404s to crawlers), no Shopify account routes. */
export function isAuditablePageUrl(url, platform) {
  try {
    const { pathname } = new URL(url)
    return !NON_DOCUMENT.test(pathname) && !pathname.startsWith('/cdn-cgi/') && !(platform === 'shopify' && SHOPIFY_NON_PAGES.test(pathname))
  } catch {
    return false
  }
}

/** A path as a template (/blog/my-great-post → /blog/:slug), for one sample per page type. */
export function detectUrlTemplate(pathname) {
  const part = (s) => (/^\d+$/.test(s) ? ':id' : /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s) ? ':uuid' : /^\d{4}-\d{2}-\d{2}$/.test(s) ? ':date' : s.split('-').length > 2 ? ':slug' : s)
  return `/${pathname.split('/').filter(Boolean).map(part).join('/')}`
}

/** A robots.txt-style pattern from the start of path + query: "*" any run, "$" the end. Linear, no regex from the person's text. */
export function matchesPattern(pattern, target) {
  const anchored = pattern.endsWith('$')
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split('*')
  if (!target.startsWith(parts[0])) return false
  let at = parts[0].length
  for (let i = 1; i < parts.length; i++) {
    if (anchored && i === parts.length - 1) return target.length - parts[i].length >= at && target.endsWith(parts[i])
    const found = target.indexOf(parts[i], at)
    if (found === -1) return false
    at = found + parts[i].length
  }
  return !anchored || at === target.length
}

export function matchingPath(patterns, url) {
  if (!patterns?.length) return undefined
  try {
    const u = new URL(url)
    return patterns.find((p) => matchesPattern(p, u.pathname + u.search))
  } catch {
    return undefined
  }
}

export function parsePathList(text) {
  const paths = String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean)
  const bad = paths.find((p) => !/^[/*]\S*$/.test(p) || p.length > 200)
  if (bad) return { paths, error: `“${bad}” is not a path. Start it with / (for example /blog/) and leave out spaces.` }
  return { paths, error: paths.length > 20 ? 'You can list up to 20 paths.' : null }
}

// A rule's path in the percent-encoding URLs use, so /café matches /caf%C3%A9.
function encodedPath(raw) {
  try {
    return encodeURI(decodeURI(raw)).replace(/%25/g, '%')
  } catch {
    return raw
  }
}

/** robots.txt as robots-parser (OpenSEO's) reads it: our token's group else "*", the longest rule wins, Allow wins a tie. */
export function parseRobots(text, token = CRAWLER_TOKEN) {
  const groups = new Map()
  const sitemaps = []
  let current = []
  let inRules = false
  for (const raw of String(text ?? '').split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*$/, '').trim()
    const colon = line.indexOf(':')
    if (colon < 1) continue
    const field = line.slice(0, colon).trim().toLowerCase()
    const value = line.slice(colon + 1).trim()
    if (field === 'sitemap') {
      if (value) sitemaps.push(value)
    } else if (field === 'user-agent') {
      if (inRules) [current, inRules] = [[], false]
      const ua = value.toLowerCase().split('/')[0].trim()
      if (!groups.has(ua)) groups.set(ua, { rules: [], delay: null })
      current.push(groups.get(ua))
    } else if (current.length && (field === 'allow' || field === 'disallow' || field === 'crawl-delay')) {
      inRules = true
      const delay = Number(value)
      if (field === 'crawl-delay') for (const g of current) g.delay = Number.isFinite(delay) && delay >= 0 ? delay : g.delay
      else if (value) for (const g of current) g.rules.push({ allow: field === 'allow', length: value.length, pattern: encodedPath(value) })
    }
  }
  const group = groups.get(token.toLowerCase()) ?? groups.get('*') ?? null
  return {
    sitemaps,
    crawlDelay: group?.delay ?? null,
    isAllowed(url) {
      let path
      try {
        path = new URL(url).pathname + new URL(url).search
      } catch {
        return true
      }
      let best = null
      for (const r of group?.rules ?? []) if (matchesPattern(r.pattern, path) && (!best || r.length > best.length || (r.length === best.length && r.allow))) best = r
      return path === '/robots.txt' || !best || best.allow
    },
  }
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const decodeXml = (s) => s.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(/x/i.test(e[1]) ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e.toLowerCase()]))

const isSitemapXml = (contentType, body) => /xml/i.test(contentType ?? '') || /^<(\?xml|urlset|sitemapindex)/i.test(body.trimStart().slice(0, 200))

/** A sitemap's own <loc>s: pages from a urlset, child sitemaps from an index (image:loc is not a page). */
export function parseSitemap(xml) {
  const text = String(xml ?? '')
  const kind = /<(?:\w+:)?sitemapindex[\s>]/i.test(text) ? 'index' : /<(?:\w+:)?urlset[\s>]/i.test(text) ? 'urlset' : null
  const locs = [...text.matchAll(/<loc>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/loc>/gi)].map((m) => decodeXml(m[1].trim())).filter(Boolean)
  return { pages: kind === 'urlset' ? locs : [], sitemaps: kind === 'index' ? locs : [] }
}

const SKIP_LINK = /^(javascript:|mailto:|tel:|#)/i
const NON_CONTENT = new Set(['script', 'style', 'noscript', 'svg', 'template'])
// Elements on their own line: minified HTML must not glue their words together.
const BLOCK = new Set(['address', 'article', 'aside', 'blockquote', 'br', 'caption', 'dd', 'details', 'dialog', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'td', 'th', 'tr', 'ul'])
const APP_ROOT_IDS = new Set(['root', 'app', '__next', '__nuxt'])
const EXECUTABLE = new Set(['', 'module', 'text/javascript', 'application/javascript'])
const OPEN_GRAPH = { 'og:title': 'ogTitle', 'og:description': 'ogDescription', 'og:image': 'ogImage' }
const MAX_LINKS = 1000
const MAX_IMAGES = 1000

// Chinese, Japanese, Thai, Lao, Khmer and Burmese write words without spaces: Intl.Segmenter counts those.
const SPACELESS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u
let segmenter
export function countWords(text) {
  let count = 0
  for (const token of String(text).split(/\s+/)) {
    if (!token) continue
    segmenter ??= typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null
    if (!SPACELESS.test(token) || !segmenter) count++
    else for (const s of segmenter.segment(token)) if (s.isWordLike) count++
  }
  return count
}

const attr = (el, name) => (el.hasAttribute(name) ? el.getAttribute(name) : null)
const rels = (el) => String(attr(el, 'rel') ?? '').toLowerCase().split(/\s+/)

function rawText(node) {
  let out = ''
  for (const c of node.childNodes) {
    if (c.nodeType === 3) out += c.nodeValue
    else if (c.nodeType === 1 && !NON_CONTENT.has(c.localName)) out += (BLOCK.has(c.localName) ? ' ' : '') + rawText(c)
  }
  return out
}
const textOf = (node) => rawText(node).replace(/\s+/g, ' ').trim()

/** What SEO reads from a page's HTML; parse is DOMParser, or a stand-in in tests. */
export function analyzeHtml(html, pageUrl, parse) {
  const doc = parse(html)
  const a = { title: null, metaDescription: null, canonical: null, robotsMeta: null, ogTitle: null, ogDescription: null, ogImage: null, hreflang: [], h1s: [], headingOrder: [], images: [], structuredData: false }
  let appRoot = false
  let script = false
  const text = []
  const links = new Map()
  const baseHref = doc.querySelector?.('base[href]')?.getAttribute('href')
  const base = (baseHref && normalizeUrl(baseHref, pageUrl, { keepTracking: true })) || pageUrl
  const walk = (node, head, hidden) => {
    for (const el of node.childNodes) {
      if (el.nodeType === 3 && !hidden && !head) text.push(el.nodeValue)
      // Scripting is on in a browser, so <noscript> holds no page content.
      if (el.nodeType !== 1 || el.localName === 'noscript') continue
      const tag = el.localName
      const inHead = head || tag === 'head'
      const isHidden = hidden || NON_CONTENT.has(tag)
      const block = BLOCK.has(tag) && !isHidden
      if (block) text.push(' ')
      if (!inHead && !isHidden) appRoot ||= APP_ROOT_IDS.has(el.getAttribute('id')) || tag === 'app-root'
      if (tag === 'title') {
        // Only the document's title counts, not an SVG's.
        if (a.title === null && !isHidden) a.title = el.textContent.trim()
        continue
      }
      const name = attr(el, 'name')?.toLowerCase()
      if (tag === 'meta' && name === 'description') a.metaDescription ??= attr(el, 'content')?.trim() ?? ''
      else if (tag === 'meta' && name === 'robots') a.robotsMeta ??= attr(el, 'content')
      else if (tag === 'meta' && OPEN_GRAPH[attr(el, 'property')]) a[OPEN_GRAPH[attr(el, 'property')]] ??= attr(el, 'content')
      else if (tag === 'link' && rels(el).includes('canonical')) a.canonical ??= attr(el, 'href')
      // OpenSEO keeps the language codes; the address each points to is kept too, to show.
      else if (tag === 'link' && attr(el, 'hreflang') && rels(el).includes('alternate') && a.hreflang.length < 100) {
        const href = attr(el, 'href')
        a.hreflang.push([attr(el, 'hreflang'), href && (normalizeUrl(href, base, { keepTracking: true }) ?? href)])
      } else if (tag === 'img' && a.images.length < MAX_IMAGES) a.images.push({ src: attr(el, 'src'), alt: attr(el, 'alt') })
      else if (tag === 'script') {
        const type = (attr(el, 'type') ?? '').toLowerCase()
        script ||= EXECUTABLE.has(type)
        a.structuredData ||= type === 'application/ld+json'
      } else if (tag === 'a' && links.size < MAX_LINKS) {
        const href = attr(el, 'href')?.trim()
        const target = href && !SKIP_LINK.test(href) ? normalizeUrl(href, base) : null
        if (target && !links.has(target)) links.set(target, { url: target, anchor: textOf(el).slice(0, 200) || null, internal: isSameOrigin(target, pageUrl), nofollow: rels(el).includes('nofollow') })
      }
      const level = /^h[1-6]$/.test(tag) ? Number(tag[1]) : 0
      if (level) a.headingOrder.push(level)
      if (level === 1) a.h1s.push(textOf(el))
      walk(el, inHead, isHidden)
      if (block) text.push(' ')
    }
  }
  walk(doc, false, false)
  a.title ??= ''
  a.metaDescription ??= ''
  a.links = [...links.values()]
  a.bodyText = text.join('').replace(/\s+/g, ' ').trim()
  a.wordCount = countWords(a.bodyText)
  // A conservative sign of an app shell, not proof of missing content.
  a.shell = appRoot && script && a.wordCount < 20 && !a.headingOrder.length && !a.links.length && !a.images.length
  return a
}

export function linkHeaderCanonical(header, pageUrl) {
  for (const part of String(header ?? '').split(',')) {
    const m = part.match(/<([^>]+)>\s*;([^]*)/)
    if (m && /rel\s*=\s*"?canonical"?/i.test(m[2])) return normalizeUrl(m[1].trim(), pageUrl, { keepTracking: true })
  }
  return null
}

// Challenges that answer 200 (Cloudflare, Imunify360, Brilliant Directories, SiteGround) or 503.
const CHALLENGE_2XX = /<title>\s*(?:just a moment\.\.\.|attention required! \| cloudflare|one moment, please\.\.\.|checking your browser)\s*<\/title>|\/\.well-known\/sgcaptcha\//i
const CHALLENGE_503 = /just a moment\.\.\.|challenge-platform|cf-browser-verification|attention required! \| cloudflare|verifying you are human/i

/** How a fetch went: "ok", "blocked" (bot protection), "rate_limited" (429) or "error". */
export function classifyFetch(status, mitigated, snippet) {
  if (status === 0) return 'error'
  if (status === 429) return 'rate_limited'
  if (mitigated || [401, 403, 202].includes(status) || (status < 300 && CHALLENGE_2XX.test(snippet)) || (status === 503 && CHALLENGE_503.test(snippet))) return 'blocked'
  return 'ok'
}

export function hashText(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed
  let h2 = 0x41c6ce57 ^ seed
  for (let i = 0; i < str.length; i++) {
    h1 = Math.imul(h1 ^ str.charCodeAt(i), 2654435761)
    h2 = Math.imul(h2 ^ str.charCodeAt(i), 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0')
}

/** The URLs to crawl: linked pages first (a link gives click depth), then sitemap-only ones; budget is kept for sitemap pages so link traps can't spend it. */
export class Frontier {
  constructor(saved = {}, { cap = 50_000 } = {}) {
    Object.assign(this, { cap, links: new Map(), sitemap: new Map(), leased: new Map(), done: new Set(saved.done ?? []), dropped: saved.dropped ?? 0, inSitemapPending: 0 })
    for (const list of ['links', 'sitemap']) for (const [url, depth, s] of saved[list] ?? []) this.#add(list, { url, depth: depth ?? null, inSitemap: Boolean(s) })
  }

  #add(list, e, front = false) {
    this[list] = front ? new Map([[e.url, e], ...this[list]]) : this[list].set(e.url, e)
    if (e.inSitemap) this.inSitemapPending++
  }

  #get(url) {
    return this.links.get(url) ?? this.sitemap.get(url)
  }

  has(url) {
    return Boolean(this.#get(url)) || this.leased.has(url) || this.done.has(url)
  }

  get pending() {
    return this.links.size + this.sitemap.size
  }

  get seen() {
    return this.pending + this.leased.size + this.done.size + this.dropped
  }

  seedStart(url) {
    if (!this.has(url)) this.#add('links', { url, depth: 0, inSitemap: false })
  }

  /** A sitemap URL: new, or a flag on one already queued (it keeps its place and depth). */
  seedSitemap(url) {
    const e = this.#get(url) ?? this.leased.get(url)
    if (e && !e.inSitemap) {
      e.inSitemap = true
      if (!this.leased.has(url)) this.inSitemapPending++
    }
    if (e || this.done.has(url)) return
    if (this.pending >= this.cap) this.dropped++
    else this.#add('sitemap', { url, depth: null, inSitemap: true })
  }

  /** A URL a link reached. A waiting sitemap seed takes the link's depth and place. */
  discover(url, depth) {
    const e = this.#get(url)
    if (e?.depth === null && depth !== null) {
      if (!this.sitemap.delete(url)) this.links.delete(url)
      this.links.set(url, { ...e, depth })
    }
    if (e || this.leased.has(url) || this.done.has(url)) return
    if (this.pending >= this.cap) this.dropped++
    else this.#add('links', { url, depth, inSitemap: false })
  }

  claim(pagesLeft) {
    if (pagesLeft <= 0) return null
    const restrict = this.inSitemapPending > pagesLeft - 1
    let scanned = 0
    for (const e of this.links.values()) {
      if (!restrict || e.inSitemap || e.depth === 0) return this.#take('links', e)
      if (++scanned > 5000 && this.sitemap.size) break
    }
    const [e] = this.sitemap.values()
    return e ? this.#take('sitemap', e) : null
  }

  #take(list, e) {
    this[list].delete(e.url)
    if (e.inSitemap) this.inSitemapPending--
    this.leased.set(e.url, e)
    return { url: e.url, depth: e.depth, inSitemap: e.inSitemap }
  }

  /** A URL that wasn't fetched goes back to the front. */
  release(entry) {
    this.leased.delete(entry.url)
    this.#add(entry.depth === null ? 'sitemap' : 'links', { ...entry }, true)
  }

  finish(url) {
    this.leased.delete(url)
    this.done.add(url)
  }

  /** In-flight URLs count as waiting, so a crash fetches them again. */
  toJSON() {
    const leased = [...this.leased.values()]
    const of = (list, sitemap) => [...leased.filter((e) => (e.depth === null) === sitemap), ...this[list].values()].map((e) => [e.url, e.depth, e.inSitemap ? 1 : 0])
    return { links: of('links', false), sitemap: of('sitemap', true), done: [...this.done], dropped: this.dropped }
  }
}

const MAX_COOLDOWN_MS = 2 * 60 * 60_000

export function parseRetryAfterMs(header, now = Date.now()) {
  const v = String(header ?? '').trim()
  if (/^\d+$/.test(v)) return Math.min(Number(v) * 1000, MAX_COOLDOWN_MS + 1)
  const at = Date.parse(v)
  return v && !Number.isNaN(at) ? Math.max(0, at - now) : null
}

/** One request per interval; a 429 pauses for Retry-After and doubles the interval (10 s at most); three refused URLs in a row or two hours of waiting stop the crawl. */
export function createThrottle(saved, { baseMs = 1000, now = Date.now, sleep = sleepMs } = {}) {
  const s = { intervalMs: baseMs, nextRequestAt: 0, pausedUntil: 0, givenUpRun: 0, served: 0, cooldownMs: 0, ...saved, refusals: { ...saved?.refusals } }
  s.intervalMs = Math.max(s.intervalMs, baseMs)
  const stopped = () => s.givenUpRun >= 3 || s.cooldownMs > MAX_COOLDOWN_MS
  const pause = (url, count, retryAfter) => {
    s.served = 0
    // Only a fresh URL's 429 slows the crawl; its second refusal says nothing new.
    if (count === 1) s.intervalMs = Math.min(Math.max(10_000, baseMs), s.intervalMs * 2)
    if (count > 1) {
      delete s.refusals[url]
      s.givenUpRun++
    } else s.refusals[url] = count
    const t = now()
    const until = Math.max(s.pausedUntil, t + Math.max(s.intervalMs, parseRetryAfterMs(retryAfter, t) ?? 30_000 * 2 ** s.givenUpRun))
    s.cooldownMs += until - Math.max(t, s.pausedUntil)
    s.pausedUntil = until
  }
  return {
    /** Waits for this request's turn; false when it can't come before the deadline or the crawl stopped. */
    async ready(deadline = Infinity, signal) {
      while (!stopped() && !signal?.aborted) {
        const t = now()
        const at = Math.max(s.pausedUntil, s.nextRequestAt)
        if (t >= deadline || at >= deadline) return false
        if (at <= t) {
          s.nextRequestAt = t + s.intervalMs
          return true
        }
        await sleep(Math.min(at - t, 1000))
      }
      return false
    },
    /** A 429 for url: pauses; true when the URL may be tried again. */
    backoff(url, retryAfter) {
      const c = (s.refusals[url] ?? 0) + 1
      pause(url, c, retryAfter)
      return !stopped() && c <= 1
    },
    refuse: (url, retryAfter) => pause(url, 2, retryAfter),
    recovered(url) {
      s.served++
      delete s.refusals[url]
      if (s.served >= 20) s.intervalMs = baseMs
      s.givenUpRun = 0
    },
    get stopped() {
      return stopped()
    },
    get state() {
      return { ...s, refusals: { ...s.refusals } }
    },
  }
}

// Atelier refused the host (permission gone): the crawl can't go on.
const isFatal = (err) => /network permission|not in this pack|can’t reach other sites/i.test(String(err?.message ?? err))
const HEADERS = { Accept: 'text/html,application/xhtml+xml', 'User-Agent': USER_AGENT }
// robots.txt and sitemaps may redirect; Atelier follows and re-checks each hop.
const fetchFollowing = (url, io, timeout = 10_000) => io.fetch(url, { headers: HEADERS, timeout, follow: true })

/** Where a start address really lives (…net → …com, apex → www), with Shopify's Powered-By; movedTo is a host not allowed yet. */
export async function resolveStart(url, io) {
  let current = url
  for (let hop = 0; hop < 5; hop++) {
    let res
    try {
      res = await io.fetch(current, { method: 'HEAD', headers: HEADERS, timeout: 10_000 })
    } catch (err) {
      return hop > 0 && isFatal(err) ? { url: current, poweredBy: null, movedTo: current } : { url: current, poweredBy: null }
    }
    const next = res.status >= 300 && res.status < 400 && res.headers?.location ? normalizeUrl(res.headers.location, current) : null
    if (!next) return { url: current, poweredBy: res.headers?.['powered-by'] ?? null }
    if (!isCrawlableUrl(next)) return { url: current, poweredBy: null }
    current = next
  }
  return { url: current, poweredBy: null }
}

function emptyPage(p) {
  return { title: '', metaDescription: '', canonical: null, robotsMeta: null, h1: '', h1Count: 0, headings: [0, 0, 0, 0, 0, 0], headingOrder: [], wordCount: 0, contentHash: null, shell: false, images: 0, imagesMissingAlt: 0, missingAlt: [], internalLinks: 0, externalLinks: 0, nofollowLinks: 0, structuredData: false, indexable: false, links: [], bytes: 0, ...p }
}

/** One URL as an audit page, or null when its turn can't come before the deadline; each redirect hop is a page, so chains show. */
export async function crawlPage(entry, { io, throttle, deadline = Infinity, signal, render = null, renderThrottled = false }) {
  const { url, depth, inSitemap } = entry
  const started = io.now()
  const base = { url, depth, inSitemap, redirectUrl: null, isHtml: false, rateLimited: false, renderFailed: false, rendered: false }
  try {
    let res
    for (let attempt = 1; ; attempt++) {
      if (!(await throttle.ready(deadline, signal))) return null
      res = await io.fetch(url, { headers: HEADERS, timeout: 15_000 })
      base.rateLimited = attempt > 1
      if (res.status !== 429) {
        throttle.recovered(url)
        break
      }
      if ((renderThrottled && render) || !throttle.backoff(url, res.headers?.['retry-after'])) break
    }
    const h = res.headers ?? {}
    const meta = { ...base, status: res.status, ms: res.ms ?? io.now() - started, xRobotsTag: h['x-robots-tag'] ?? null, headerCanonical: linkHeaderCanonical(h.link, url) }
    if (res.status >= 300 && res.status < 400) return emptyPage({ ...meta, fetchClass: 'ok', redirectUrl: h.location ? normalizeUrl(h.location, url) : null })
    let isHtml = /text\/html|application\/xhtml/i.test(h['content-type'] ?? '')
    let body = isHtml ? String(res.body ?? '') : ''
    let fetchClass = classifyFetch(res.status, Boolean(h['cf-mitigated']), body.slice(0, 4000))
    const challenged = fetchClass === 'blocked' && res.status !== 401
    const throttled = renderThrottled && res.status === 429
    if (render && (throttled || challenged || (isHtml && fetchClass === 'ok' && res.status < 400))) {
      try {
        const page = await render(url, { timeout: 30_000 })
        body = String(page?.html ?? '')
        isHtml = meta.rendered = true
        // A challenge's or a 429's status was never the page's.
        if (challenged || throttled) meta.status = page?.status || 200
        fetchClass = classifyFetch(meta.status, false, body.slice(0, 4000))
      } catch {
        meta.renderFailed = true
        if (throttled) throttle.refuse(url, h['retry-after'])
      }
    }
    if (!isHtml || fetchClass !== 'ok' || meta.status >= 400) return emptyPage({ ...meta, fetchClass, bytes: body.length })
    const a = analyzeHtml(body, url, io.parse)
    const missing = a.images.filter((i) => i.alt === null)
    const internal = a.links.filter((l) => l.internal).length
    return {
      ...meta,
      fetchClass,
      isHtml: true,
      bytes: body.length,
      title: a.title,
      metaDescription: a.metaDescription,
      canonical: a.canonical ? (normalizeUrl(a.canonical, url, { keepTracking: true }) ?? a.canonical) : null,
      robotsMeta: a.robotsMeta,
      ogTitle: a.ogTitle,
      ogDescription: a.ogDescription,
      ogImage: a.ogImage,
      hreflang: a.hreflang,
      h1: a.h1s.find(Boolean)?.slice(0, 300) ?? '',
      h1Count: a.h1s.filter(Boolean).length,
      headings: [1, 2, 3, 4, 5, 6].map((l) => a.headingOrder.filter((x) => x === l).length),
      headingOrder: a.headingOrder.slice(0, 300),
      wordCount: a.wordCount,
      contentHash: a.bodyText && !a.shell ? hashText(a.bodyText) + hashText(a.bodyText, 1) : null,
      shell: a.shell,
      images: a.images.length,
      // Only a missing alt counts: alt="" is right for decoration.
      imagesMissingAlt: missing.length,
      missingAlt: missing.slice(0, 20).map((i) => String(i.src ?? '').slice(0, 500)),
      internalLinks: internal,
      externalLinks: a.links.length - internal,
      nofollowLinks: a.links.filter((l) => l.nofollow).length,
      structuredData: a.structuredData,
      indexable: !`${a.robotsMeta},${meta.xRobotsTag}`.toLowerCase().includes('noindex'),
      links: a.links,
    }
  } catch (err) {
    if (isFatal(err)) throw err
    return emptyPage({ ...base, status: 0, fetchClass: 'error', ms: io.now() - started, xRobotsTag: null, headerCanonical: null, error: String(err?.message ?? err).slice(0, 200) })
  }
}

const waitOf = (res, io) => (res.status === 429 ? (parseRetryAfterMs(res.headers?.['retry-after'], io.now()) ?? 60_000) : 0)

/** robots.txt: { text } (null when missing), or { wait } ms after a 429. RFC 9309 lets a parser stop at 500 KiB. */
export async function fetchRobots(origin, io) {
  try {
    const res = await fetchFollowing(`${origin}/robots.txt`, io)
    if (waitOf(res, io)) return { wait: waitOf(res, io) }
    return { text: res.status >= 200 && res.status < 300 ? String(res.body ?? '').slice(0, 500 * 1024) : null }
  } catch {
    return { text: null }
  }
}

/** One sitemap document: { pages, sitemaps }, plus wait on a 429 or timedOut. */
export async function fetchSitemapDoc(url, origin, io) {
  const none = { pages: [], sitemaps: [] }
  try {
    const res = await fetchFollowing(url, io, 15_000)
    const finalUrl = normalizeUrl(res.url ?? url)
    if (!finalUrl || !isSameOrigin(finalUrl, origin)) return none
    if (waitOf(res, io)) return { ...none, wait: waitOf(res, io) }
    const body = String(res.body ?? '')
    if (res.status < 200 || res.status >= 300 || !isSitemapXml(res.headers?.['content-type'], body)) return none
    const parsed = parseSitemap(body)
    const resolve = (list) => list.map((loc) => normalizeUrl(loc, finalUrl)).filter(Boolean)
    return { pages: resolve(parsed.pages), sitemaps: resolve(parsed.sitemaps) }
  } catch (err) {
    return { ...none, timedOut: /time|abort/i.test(`${err?.name} ${err?.message}`) }
  }
}
