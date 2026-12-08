/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseHTML } from 'linkedom'
import { describe, expect, it, vi } from 'vitest'
// @ts-expect-error: a plain browser module from a first-party pack, without type declarations.
import * as C from '../src/firstParty/featured/seo/app/features/audit/crawler.js'
// @ts-expect-error: as above.
import * as I from '../src/firstParty/featured/seo/app/features/audit/issues.js'
// @ts-expect-error: as above.
import * as L from '../src/firstParty/featured/seo/app/features/audit/lighthouse.js'
// @ts-expect-error: as above.
import * as A from '../src/firstParty/featured/seo/app/features/audit/logic.js'

// The SEO pack's site audit (OpenSEO's crawler and issue rules): URL rules,
// robots.txt, sitemaps, reading HTML, the frontier, 429 pacing, the issue
// thresholds and Lighthouse parsing, tested without a browser or IndexedDB.
// linkedom stands in for DOMParser.

type Rec = { kind: string; id: string; parentId?: unknown; [key: string]: unknown }
/** IndexedDB in memory for the audit's phases: records by kind and id, read in id order as the real store reads them. */
const fake = vi.hoisted(() => {
  const rows = new Map<string, Rec>()
  const keyOf = (kind: string, id: string) => `${kind} ${id}`
  const sorted = (kind: string) => [...rows.values()].filter((r) => r.kind === kind).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  let made = 0
  const put = async (kind: string, r: Record<string, unknown>) => {
    const value = { ...structuredClone(r), kind, id: String(r.id ?? `r${++made}`) }
    rows.set(keyOf(kind, value.id), value)
    return structuredClone(value)
  }
  const db = {
    put,
    putMany: async (kind: string, list: Record<string, unknown>[]) => Promise.all(list.map((r) => put(kind, r))),
    get: async (kind: string, id: string) => structuredClone(rows.get(keyOf(kind, id)) ?? null),
    update: async (kind: string, id: string, fn: (r: Rec) => Rec) => {
      const now = rows.get(keyOf(kind, id))
      if (!now) return null
      const next = { ...fn(structuredClone(now)), kind, id }
      rows.set(keyOf(kind, id), next)
      return structuredClone(next)
    },
    list: async (kind: string, { parentId, filter }: { parentId?: string; filter?: (r: Rec) => boolean } = {}) => sorted(kind).filter((r) => (parentId === undefined || r.parentId === parentId) && (!filter || filter(r))).map((r) => structuredClone(r)),
    listAfter: async (kind: string, prefix: string, after: string | null, limit: number) => sorted(kind).filter((r) => r.id.startsWith(prefix) && (after === null || r.id > after)).slice(0, limit).map((r) => structuredClone(r)),
    remove: async (kind: string, id: string) => void rows.delete(keyOf(kind, id)),
    removeWhere: async (kind: string, { parentId }: { parentId?: string }) => {
      for (const r of sorted(kind)) if (r.parentId === parentId) rows.delete(keyOf(kind, r.id))
    },
    cacheGet: async () => null,
    cachePut: async () => undefined,
    ledgerAdd: async () => undefined,
  }
  return { rows, db }
})
vi.mock('../src/firstParty/featured/seo/app/core/db.js', () => fake.db)

const SEO = join(__dirname, '..', 'src', 'firstParty', 'featured', 'seo')
const AUDIT = join(SEO, 'app', 'features', 'audit')
const texts = JSON.parse(readFileSync(join(AUDIT, 'issues.json'), 'utf8'))
const parse = (html: string): unknown => parseHTML(html).document

type Res = { status: number; headers?: Record<string, string>; body?: string; url?: string; ms?: number }
type Call = { url: string; init: Record<string, unknown> }
/** A fake io: answers from a table of URL → response (or a list served in turn), records calls. */
function fakeIo(table: Record<string, Res | Res[] | Error>) {
  const calls: Call[] = []
  let clock = 0
  const io = {
    calls,
    now: () => clock,
    sleep: async (ms: number) => void (clock += ms),
    parse,
    render: null,
    fetch: async (url: string, init: Record<string, unknown> = {}) => {
      calls.push({ url, init })
      const got = table[url]
      if (got instanceof Error) throw got
      const res = Array.isArray(got) ? got.shift() : got
      if (!res) return { status: 404, headers: {}, body: '', url, ms: 5 }
      return { headers: {}, body: '', url, ms: 5, ...res }
    },
  }
  return io
}

const html = (head: string, body: string) => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`
const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ')

/** A crawled page record that passes every page check unless overridden. */
function page(over: Record<string, unknown> = {}) {
  return {
    id: 'p1', url: 'https://example.com/a', status: 200, fetchClass: 'ok', isHtml: true, ms: 200, depth: 1, indexable: true,
    title: 'A good title for this page', metaDescription: 'x'.repeat(100), canonical: null, headerCanonical: null, robotsMeta: null, xRobotsTag: null,
    h1Count: 1, headingOrder: [1, 2, 3], wordCount: 400, shell: false, images: 2, imagesMissingAlt: 0, internalLinks: 5, externalLinks: 1, contentHash: 'h1', redirectUrl: null,
    ...over,
  }
}
const types = (p: Record<string, unknown>) => I.pageIssues(p).map((i: { type: string }) => i.type)

describe('URLs', () => {
  it('normalizes: no fragment, no tracking tags, sorted query, trailing slash kept', () => {
    expect(C.normalizeUrl('https://example.com/a/?b=2&utm_source=x&a=1&gclid=9#top')).toBe('https://example.com/a/?a=1&b=2')
    expect(C.normalizeUrl('/b', 'https://example.com/a/')).toBe('https://example.com/b')
    expect(C.normalizeUrl('mailto:me@example.com')).toBeNull()
    expect(C.normalizeUrl('https://example.com/?utm_source=x', undefined, { keepTracking: true })).toBe('https://example.com/?utm_source=x')
  })

  it('keeps the crawl on one site: www or not, http upgraded to https, same port', () => {
    expect(C.isSameOrigin('https://www.example.com/x', 'https://example.com')).toBe(true)
    expect(C.isSameOrigin('https://example.com/x', 'http://example.com')).toBe(true)
    expect(C.isSameOrigin('http://example.com/x', 'https://example.com')).toBe(false)
    expect(C.isSameOrigin('https://example.com:8443/x', 'https://example.com')).toBe(false)
    expect(C.isSameOrigin('https://blog.example.com/', 'https://example.com')).toBe(false)
  })

  it('refuses this computer and the local network, and files that are not pages', () => {
    for (const url of ['http://localhost/', 'http://127.0.0.1/', 'http://10.0.0.1/', 'http://192.168.1.2/', 'http://printer.local/', 'ftp://example.com/']) expect(C.isCrawlableUrl(url)).toBe(false)
    expect(C.isCrawlableUrl('https://example.com/')).toBe(true)
    expect(C.isAuditablePageUrl('https://example.com/a.jpg')).toBe(false)
    expect(C.isAuditablePageUrl('https://example.com/cdn-cgi/l/email-protection')).toBe(false)
    expect(C.isAuditablePageUrl('https://example.com/password')).toBe(true)
    expect(C.isAuditablePageUrl('https://example.com/password', 'shopify')).toBe(false)
    expect(C.isAuditablePageUrl('https://example.com/blog/post')).toBe(true)
  })

  it('reads paths like robots.txt: * any run, $ the end, matched from the start', () => {
    expect(C.matchesPattern('/blog/', '/blog/post')).toBe(true)
    expect(C.matchesPattern('/blog/', '/about/blog/')).toBe(false)
    expect(C.matchesPattern('/*.pdf$', '/files/a.pdf')).toBe(true)
    expect(C.matchesPattern('/*.pdf$', '/files/a.pdf?x=1')).toBe(false)
    expect(C.matchesPattern('/*?sort=', '/shop?sort=price')).toBe(true)
    expect(C.matchingPath(['/tag/', '/*?page='], 'https://example.com/list?page=2')).toBe('/*?page=')
    expect(C.matchingPath([], 'https://example.com/')).toBeUndefined()
  })

  it('checks typed path lists', () => {
    expect(C.parsePathList('/blog/\n\n /shop/* ')).toEqual({ paths: ['/blog/', '/shop/*'], error: null })
    expect(C.parsePathList('blog').error).toMatch(/not a path/)
    expect(C.parsePathList(Array.from({ length: 21 }, (_, i) => `/p${i}`).join('\n')).error).toMatch(/20/)
  })

  it('turns paths into templates for one sample per page type', () => {
    expect(C.detectUrlTemplate('/blog/my-great-post')).toBe('/blog/:slug')
    expect(C.detectUrlTemplate('/products/123')).toBe('/products/:id')
    expect(C.detectUrlTemplate('/')).toBe('/')
  })
})

describe('robots.txt and sitemaps', () => {
  const robots = `
User-agent: *
Disallow: /private/
Crawl-delay: 2
Sitemap: https://example.com/sitemap_index.xml

User-agent: AtelierSEO
Disallow: /admin/
Allow: /admin/public/
Disallow: /caf%C3%A9
Disallow: /*.pdf$
Crawl-delay: 5
`
  it('uses our group over *, the longest rule, and Allow on a tie', () => {
    const r = C.parseRobots(robots)
    expect(r.sitemaps).toEqual(['https://example.com/sitemap_index.xml'])
    expect(r.crawlDelay).toBe(5)
    expect(r.isAllowed('https://example.com/private/x')).toBe(true)
    expect(r.isAllowed('https://example.com/admin/x')).toBe(false)
    expect(r.isAllowed('https://example.com/admin/public/x')).toBe(true)
    expect(r.isAllowed('https://example.com/café')).toBe(false)
    expect(r.isAllowed('https://example.com/a.pdf')).toBe(false)
    expect(r.isAllowed('https://example.com/robots.txt')).toBe(true)
    const tie = C.parseRobots('User-agent: *\nDisallow: /a\nAllow: /a')
    expect(tie.isAllowed('https://example.com/a')).toBe(true)
  })

  it('falls back to * and allows everything without rules', () => {
    const r = C.parseRobots(robots, 'OtherBot')
    expect(r.crawlDelay).toBe(2)
    expect(r.isAllowed('https://example.com/private/x')).toBe(false)
    expect(C.parseRobots(null).isAllowed('https://example.com/anything')).toBe(true)
  })

  it('reads a urlset and an index, not image locations', () => {
    const urlset = '<?xml version="1.0"?><urlset><url><loc> https://example.com/a?x=1&amp;y=2 </loc><image:image><image:loc>https://example.com/i.jpg</image:loc></image:image></url><url><loc><![CDATA[https://example.com/b]]></loc></url></urlset>'
    expect(C.parseSitemap(urlset)).toEqual({ pages: ['https://example.com/a?x=1&y=2', 'https://example.com/b'], sitemaps: [] })
    expect(C.parseSitemap('<sitemapindex><sitemap><loc>https://example.com/s1.xml</loc></sitemap></sitemapindex>')).toEqual({ pages: [], sitemaps: ['https://example.com/s1.xml'] })
    expect(C.parseSitemap('<html>not a sitemap</html>')).toEqual({ pages: [], sitemaps: [] })
  })

  it('fetches robots.txt following redirects, and waits on a 429', async () => {
    const io = fakeIo({ 'https://example.com/robots.txt': [{ status: 429, headers: { 'retry-after': '7' } }, { status: 200, body: 'User-agent: *\nDisallow: /x' }] })
    expect(await C.fetchRobots('https://example.com', io)).toEqual({ wait: 7000 })
    expect((await C.fetchRobots('https://example.com', io)).text).toMatch(/Disallow/)
    expect(io.calls[0]?.init.follow).toBe(true)
    expect(await C.fetchRobots('https://example.com', fakeIo({ 'https://example.com/robots.txt': new Error('offline') }))).toEqual({ text: null })
  })

  it('reads a sitemap only when it stays on the site and is XML', async () => {
    const xml = '<urlset><url><loc>/a</loc></url></urlset>'
    const io = fakeIo({
      'https://example.com/s.xml': { status: 200, headers: { 'content-type': 'application/xml' }, body: xml },
      'https://example.com/moved.xml': { status: 200, headers: { 'content-type': 'application/xml' }, body: xml, url: 'https://other.com/s.xml' },
      'https://example.com/page.xml': { status: 200, headers: { 'content-type': 'text/html' }, body: '<html></html>' },
    })
    expect(await C.fetchSitemapDoc('https://example.com/s.xml', 'https://example.com', io)).toEqual({ pages: ['https://example.com/a'], sitemaps: [] })
    expect(await C.fetchSitemapDoc('https://example.com/moved.xml', 'https://example.com', io)).toEqual({ pages: [], sitemaps: [] })
    expect(await C.fetchSitemapDoc('https://example.com/page.xml', 'https://example.com', io)).toEqual({ pages: [], sitemaps: [] })
  })
})

describe('reading a page', () => {
  it('counts words, also in languages written without spaces', () => {
    expect(C.countWords('  one two\nthree ')).toBe(3)
    expect(C.countWords('我喜欢学习中文')).toBeGreaterThan(1)
  })

  it('reads what SEO needs from HTML', () => {
    const doc = html(
      '<title>The title</title><meta name="description" content=" About us "><meta name="robots" content="noindex"><link rel="canonical" href="/canonical"><base href="https://example.com/dir/"><script type="application/ld+json">{}</script>',
      '<svg><title>icon</title></svg><h1>Main <b>heading</b></h1><h3>Skipped</h3><p>Some text<br>here</p><noscript>Enable JS</noscript>' +
        '<img src="a.png"><img src="b.png" alt=""><a href="page">In</a><a href="https://other.com/x" rel="nofollow sponsored">Out</a><a href="mailto:a@b.c">Mail</a><a href="#top">Top</a><a href="page">Again</a>',
    )
    const a = C.analyzeHtml(doc, 'https://example.com/dir/index', parse)
    expect(a.title).toBe('The title')
    expect(a.metaDescription).toBe('About us')
    expect(a.robotsMeta).toBe('noindex')
    expect(a.canonical).toBe('/canonical')
    expect(a.h1s).toEqual(['Main heading'])
    expect(a.headingOrder).toEqual([1, 3])
    expect(a.images.map((i: { alt: string | null }) => i.alt)).toEqual([null, ''])
    expect(a.structuredData).toBe(true)
    expect(a.links).toEqual([
      { url: 'https://example.com/dir/page', anchor: 'In', internal: true, nofollow: false },
      { url: 'https://other.com/x', anchor: 'Out', internal: false, nofollow: true },
    ])
    expect(a.bodyText).not.toMatch(/Enable JS|icon/)
    expect(a.bodyText).toMatch(/Some text here/)
    expect(a.shell).toBe(false)
  })

  it('reads Open Graph tags as OpenSEO does, and hreflang with where each language lives', () => {
    const doc = html(
      '<meta property="og:title"><meta property="og:title" content="Social"><meta name="description" property="og:description" content="Desc"><meta property="og:description" content="About">' +
        '<meta property="og:image" content="/social.png"><link rel="alternate" hreflang="en" href="/en#top"><link rel="alternate" hreflang="x-default"><link rel="alternate" type="application/rss+xml" href="/feed.xml"><link rel="canonical" hreflang="de" href="/de">',
      '<p>Hi</p>',
    )
    const a = C.analyzeHtml(doc, 'https://example.com/dir/', parse)
    // The first tag with content wins; a meta that is the description isn't also Open Graph.
    expect([a.ogTitle, a.ogDescription, a.ogImage]).toEqual(['Social', 'About', '/social.png'])
    expect(a.metaDescription).toBe('Desc')
    expect(a.hreflang).toEqual([['en', 'https://example.com/en'], ['x-default', null]])
    const none = C.analyzeHtml(html('', '<p>Hi</p>'), 'https://example.com/', parse)
    expect([none.ogTitle, none.ogDescription, none.ogImage, none.hreflang]).toEqual([null, null, null, []])
  })

  it('flags an app shell only with a root, a script and almost nothing else', () => {
    const shell = C.analyzeHtml(html('<title>App</title><script src="/app.js"></script>', '<div id="root"></div>'), 'https://example.com/', parse)
    expect(shell.shell).toBe(true)
    const real = C.analyzeHtml(html('<script src="/app.js"></script>', `<div id="root"><h1>Hi</h1><p>${words(50)}</p></div>`), 'https://example.com/', parse)
    expect(real.shell).toBe(false)
  })

  it('reads a Link header canonical and how a fetch went', () => {
    expect(C.linkHeaderCanonical('<https://example.com/a>; rel="canonical", <https://example.com/b>; rel="alternate"', 'https://example.com/x')).toBe('https://example.com/a')
    expect(C.linkHeaderCanonical(undefined, 'https://example.com/')).toBeNull()
    expect(C.classifyFetch(0, false, '')).toBe('error')
    expect(C.classifyFetch(429, false, '')).toBe('rate_limited')
    expect(C.classifyFetch(403, false, '')).toBe('blocked')
    expect(C.classifyFetch(200, true, '')).toBe('blocked')
    expect(C.classifyFetch(200, false, '<title>Just a moment...</title>')).toBe('blocked')
    expect(C.classifyFetch(503, false, 'challenge-platform')).toBe('blocked')
    expect(C.classifyFetch(503, false, 'Down for maintenance')).toBe('ok')
    expect(C.classifyFetch(404, false, '')).toBe('ok')
  })

  it('hashes text stably', () => {
    expect(C.hashText('abc')).toBe(C.hashText('abc'))
    expect(C.hashText('abc')).not.toBe(C.hashText('abd'))
    expect(C.hashText('abc')).toMatch(/^[0-9a-f]{16}$/)
  })
})

describe('crawling one page', () => {
  // A clock that sleeping moves on, so a 429's pause ends.
  const throttle = () => {
    let clock = 0
    return C.createThrottle(null, { baseMs: 0, now: () => clock, sleep: async (ms: number) => void (clock += ms) })
  }
  const entry = { url: 'https://example.com/a', depth: 1, inSitemap: true }

  it('turns an HTML answer into a page record with its links', async () => {
    const body = html('<title>Hello</title><link rel="canonical" href="https://example.com/a">', `<h1>Hello</h1><p>${words(200)}</p><img src="x.png"><a href="/b">B</a>`)
    const io = fakeIo({ 'https://example.com/a': { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex' }, body } })
    const p = await C.crawlPage(entry, { io, throttle: throttle() })
    expect(p).toMatchObject({ url: entry.url, status: 200, fetchClass: 'ok', isHtml: true, title: 'Hello', h1: 'Hello', h1Count: 1, canonical: 'https://example.com/a', indexable: false, images: 1, imagesMissingAlt: 1, internalLinks: 1, externalLinks: 0, depth: 1, inSitemap: true })
    expect(p.wordCount).toBeGreaterThanOrEqual(200)
    expect(p.contentHash).toMatch(/^[0-9a-f]{32}$/)
    expect(p.links[0].url).toBe('https://example.com/b')
    expect(p).toMatchObject({ ogTitle: null, ogDescription: null, ogImage: null, hreflang: [] })
    expect(io.calls[0]?.init.headers).toMatchObject({ 'User-Agent': C.USER_AGENT })
  })

  it('keeps a redirect as its own page and does not follow it', async () => {
    const io = fakeIo({ 'https://example.com/a': { status: 301, headers: { location: '/b' } } })
    const p = await C.crawlPage(entry, { io, throttle: throttle() })
    expect(p).toMatchObject({ status: 301, fetchClass: 'ok', redirectUrl: 'https://example.com/b', isHtml: false, links: [] })
  })

  it('retries a 429 once, then marks the page rate limited', async () => {
    const io = fakeIo({ 'https://example.com/a': [{ status: 429, headers: { 'retry-after': '1' } }, { status: 200, headers: { 'content-type': 'text/html' }, body: html('<title>T</title>', 'x') }] })
    const p = await C.crawlPage(entry, { io, throttle: throttle() })
    expect(p).toMatchObject({ status: 200, rateLimited: true })
    const io2 = fakeIo({ 'https://example.com/a': [{ status: 429 }, { status: 429 }] })
    expect(await C.crawlPage(entry, { io: io2, throttle: throttle() })).toMatchObject({ status: 429, fetchClass: 'rate_limited' })
  })

  it('records a network error, but stops the crawl when Atelier refuses the host', async () => {
    const failed = await C.crawlPage(entry, { io: fakeIo({ 'https://example.com/a': new Error('socket hang up') }), throttle: throttle() })
    expect(failed).toMatchObject({ status: 0, fetchClass: 'error', error: 'socket hang up' })
    await expect(C.crawlPage(entry, { io: fakeIo({ 'https://example.com/a': new Error('example.com is not in this pack’s network permission') }), throttle: throttle() })).rejects.toThrow(/network permission/)
  })

  it('loads the page in a browser when rendering, and a challenge with it', async () => {
    const io = fakeIo({ 'https://example.com/a': { status: 403, headers: { 'content-type': 'text/html' }, body: '<title>Just a moment...</title>' } })
    const render = async () => ({ status: 200, html: html('<title>Real</title>', `<h1>Real</h1><p>${words(10)}</p>`) })
    const p = await C.crawlPage(entry, { io, throttle: throttle(), render })
    expect(p).toMatchObject({ status: 200, fetchClass: 'ok', rendered: true, title: 'Real' })
  })

  it('finds where a start address lives', async () => {
    const io = fakeIo({ 'https://example.net/': { status: 301, headers: { location: 'https://www.example.com/' } }, 'https://www.example.com/': { status: 200, headers: { 'powered-by': 'Shopify' } } })
    expect(await C.resolveStart('https://example.net/', io)).toEqual({ url: 'https://www.example.com/', poweredBy: 'Shopify' })
    const refused = fakeIo({ 'https://example.net/': { status: 301, headers: { location: 'https://example.org/' } }, 'https://example.org/': new Error('example.org is not in this pack’s network permission') })
    expect(await C.resolveStart('https://example.net/', refused)).toEqual({ url: 'https://example.org/', poweredBy: null, movedTo: 'https://example.org/' })
  })
})

describe('the frontier', () => {
  it('crawls linked pages before sitemap-only ones and keeps click depth', () => {
    const f = new C.Frontier()
    f.seedStart('https://example.com/')
    f.seedSitemap('https://example.com/s1')
    f.seedSitemap('https://example.com/')
    expect(f.claim(10)).toEqual({ url: 'https://example.com/', depth: 0, inSitemap: true })
    f.finish('https://example.com/')
    f.discover('https://example.com/l1', 1)
    f.discover('https://example.com/s1', 1)
    expect(f.claim(10)).toEqual({ url: 'https://example.com/l1', depth: 1, inSitemap: false })
    expect(f.claim(10)).toEqual({ url: 'https://example.com/s1', depth: 1, inSitemap: true })
    expect(f.claim(10)).toBeNull()
    expect(f.has('https://example.com/l1')).toBe(true)
  })

  it('keeps the budget for sitemap pages so link traps cannot spend it', () => {
    const f = new C.Frontier()
    f.seedStart('https://example.com/')
    f.seedSitemap('https://example.com/s1')
    f.seedSitemap('https://example.com/s2')
    f.claim(3)
    f.finish('https://example.com/')
    f.discover('https://example.com/trap', 1)
    expect(f.claim(2).url).toBe('https://example.com/s1')
    expect(f.claim(1).url).toBe('https://example.com/s2')
    expect(f.claim(0)).toBeNull()
  })

  it('puts an unfetched URL back at the front and survives a save', () => {
    const f = new C.Frontier()
    for (const u of ['a', 'b', 'c']) f.discover(`https://example.com/${u}`, 1)
    const a = f.claim(10)
    f.claim(10)
    f.release(a)
    expect(f.claim(10).url).toBe('https://example.com/a')
    f.finish('https://example.com/a')
    const saved = JSON.parse(JSON.stringify(f))
    expect(saved.links.map((e: unknown[]) => e[0])).toEqual(['https://example.com/b', 'https://example.com/c'])
    const g = new C.Frontier(saved)
    expect(g.has('https://example.com/a')).toBe(true)
    expect(g.pending).toBe(2)
    expect(g.claim(10).url).toBe('https://example.com/b')
  })

  it('drops URLs past its cap and counts them', () => {
    const f = new C.Frontier({}, { cap: 2 })
    for (const u of ['a', 'b', 'c', 'd']) f.discover(`https://example.com/${u}`, 1)
    expect(f.pending).toBe(2)
    expect(f.dropped).toBe(2)
    expect(f.seen).toBe(4)
  })
})

describe('429 pacing', () => {
  it('reads Retry-After as seconds or a date', () => {
    expect(C.parseRetryAfterMs('30')).toBe(30_000)
    expect(C.parseRetryAfterMs(new Date(70_000).toUTCString(), 10_000)).toBe(60_000)
    expect(C.parseRetryAfterMs('')).toBeNull()
  })

  it('spaces requests, slows down on a 429 and stops after three refused URLs', async () => {
    let clock = 0
    const th = C.createThrottle(null, { baseMs: 1000, now: () => clock, sleep: async (ms: number) => void (clock += ms) })
    expect(await th.ready()).toBe(true)
    expect(await th.ready()).toBe(true)
    expect(clock).toBe(1000)
    expect(th.backoff('https://example.com/a', '5')).toBe(true)
    expect(th.state.intervalMs).toBe(2000)
    expect(th.state.pausedUntil).toBe(clock + 5000)
    expect(th.backoff('https://example.com/a')).toBe(false)
    th.backoff('https://example.com/b')
    th.backoff('https://example.com/b')
    th.refuse('https://example.com/c')
    expect(th.stopped).toBe(true)
    expect(await th.ready()).toBe(false)
  })

  it('gives up waiting at the deadline and recovers its pace', async () => {
    let clock = 0
    const th = C.createThrottle(null, { baseMs: 1000, now: () => clock, sleep: async (ms: number) => void (clock += ms) })
    th.backoff('https://example.com/a', '60')
    expect(await th.ready(30_000)).toBe(false)
    for (let i = 0; i < 20; i++) th.recovered(`https://example.com/${i}`)
    expect(th.state.intervalMs).toBe(1000)
  })
})

describe('issue catalogue', () => {
  it('has OpenSEO’s 33 types with their severities', () => {
    expect(I.ISSUE_TYPES).toHaveLength(33)
    const by = (s: string) => I.ISSUE_TYPES.filter((t: string) => I.severityOf(t) === s).length
    expect([by('critical'), by('warning'), by('info')]).toEqual([4, 20, 9])
    expect(I.isCrawlStop('crawl-page-limit')).toBe(true)
    expect(I.isCrawlStop('broken-page')).toBe(false)
  })

  it('has words for every type in issues.json', () => {
    expect(Object.keys(texts.types).sort()).toEqual([...I.ISSUE_TYPES].sort())
    for (const [type, w] of Object.entries(texts.types) as [string, Record<string, unknown>][]) {
      for (const k of ['title', 'nl', 'explanation', 'howToFix']) expect(typeof w[k], `${type}.${k}`).toBe('string')
      expect(w.detail === undefined || Array.isArray(w.detail), `${type}.detail`).toBe(true)
    }
    expect(I.issueInfo('missing-title', texts)).toMatchObject({ severity: 'critical', title: 'Missing title tag', english: 'Missing title tag' })
  })
})

describe('page checks (OpenSEO thresholds)', () => {
  it('passes a good page', () => {
    expect(I.pageIssues(page())).toEqual([])
  })

  it('checks title and description lengths at their limits', () => {
    expect(types(page({ title: 'x'.repeat(60) }))).toEqual([])
    expect(types(page({ title: 'x'.repeat(61) }))).toEqual(['title-too-long'])
    expect(types(page({ title: 'x'.repeat(9) }))).toEqual(['title-too-short'])
    expect(types(page({ title: '' }))).toEqual(['missing-title'])
    expect(types(page({ metaDescription: 'x'.repeat(161) }))).toEqual(['meta-description-too-long'])
    expect(types(page({ metaDescription: 'x'.repeat(69) }))).toEqual(['meta-description-too-short'])
    expect(types(page({ metaDescription: '' }))).toEqual(['missing-meta-description'])
    expect(I.pageIssues(page({ title: 'y'.repeat(150) }))[0].details).toEqual({ length: 150, max: 60, title: `${'y'.repeat(100)}…` })
  })

  it('checks headings, content, images and links', () => {
    expect(types(page({ h1Count: 0 }))).toEqual(['missing-h1'])
    expect(types(page({ h1Count: 2 }))).toEqual(['multiple-h1'])
    expect(types(page({ headingOrder: [1, 3] }))).toEqual(['heading-order-skip'])
    expect(types(page({ headingOrder: [2, 1, 2, 3, 2] }))).toEqual([])
    expect(types(page({ wordCount: 149 }))).toEqual(['thin-content'])
    expect(types(page({ imagesMissingAlt: 1 }))).toEqual(['images-missing-alt'])
    expect(types(page({ internalLinks: 0, externalLinks: 0 }))).toEqual(['no-outgoing-links'])
  })

  it('checks indexability, canonicals, depth and speed', () => {
    expect(types(page({ indexable: false, wordCount: 10, robotsMeta: 'noindex' }))).toEqual(['noindex-page'])
    expect(types(page({ canonical: 'https://example.com/other' }))).toEqual(['canonicalized-page'])
    expect(types(page({ canonical: 'https://example.com/a', headerCanonical: 'https://example.com/b' }))).toEqual(['canonical-conflict'])
    expect(types(page({ depth: 5 }))).toEqual(['deep-page'])
    expect(types(page({ depth: 4 }))).toEqual([])
    expect(types(page({ ms: 1501 }))).toEqual(['slow-response'])
  })

  it('reports status problems alone, and nothing for redirects and errors', () => {
    expect(types(page({ status: 404, title: '' }))).toEqual(['broken-page'])
    expect(types(page({ status: 503 }))).toEqual(['server-error'])
    expect(types(page({ fetchClass: 'blocked', status: 403 }))).toEqual(['blocked-page'])
    expect(types(page({ fetchClass: 'rate_limited', status: 429 }))).toEqual(['rate-limited-page'])
    expect(types(page({ status: 301 }))).toEqual([])
    expect(types(page({ fetchClass: 'error', status: 0 }))).toEqual([])
  })

  it('reports an app shell as needing JavaScript, not as thin content', () => {
    expect(types(page({ shell: true, wordCount: 3, title: '', h1Count: 0 }))).toEqual(['javascript-rendering-suspected'])
  })
})

describe('checks across the crawl', () => {
  it('finds duplicates among pages that are their own canonical', () => {
    const pages = [
      page({ id: 'a', url: 'https://example.com/a', title: 'Same', contentHash: 'x' }),
      page({ id: 'b', url: 'https://example.com/b', title: 'Same', contentHash: 'x' }),
      page({ id: 'c', url: 'https://example.com/c', title: 'Same', canonical: 'https://example.com/a' }),
      page({ id: 'd', url: 'https://example.com/d', title: 'Same', indexable: false }),
    ]
    const found = I.findDuplicates(pages)
    expect(found.filter((i: { type: string }) => i.type === 'duplicate-title').map((i: { url: string }) => i.url)).toEqual(['https://example.com/a', 'https://example.com/b'])
    expect(found.find((i: { type: string }) => i.type === 'duplicate-content').details).toEqual({ groupSize: 2, otherUrls: ['https://example.com/b'] })
    expect(found.filter((i: { type: string }) => i.type === 'duplicate-meta-description')).toHaveLength(2)
  })

  it('finds redirect chains and loops', () => {
    const r = (id: string, url: string, to: string) => page({ id, url, status: 301, redirectUrl: to })
    const chain = I.findRedirects([r('1', 'https://e.com/a', 'https://e.com/b'), r('2', 'https://e.com/b', 'https://e.com/c'), page({ url: 'https://e.com/c' })])
    expect(chain).toEqual([{ type: 'redirect-chain', url: 'https://e.com/a', pageId: '1', details: { hops: ['https://e.com/a', 'https://e.com/b', 'https://e.com/c'], finalUrl: 'https://e.com/c' } }])
    expect(I.findRedirects([r('1', 'https://e.com/a', 'https://e.com/b')])).toEqual([])
    const loop = I.findRedirects([r('1', 'https://e.com/x', 'https://e.com/a'), r('2', 'https://e.com/a', 'https://e.com/b'), r('3', 'https://e.com/b', 'https://e.com/a')])
    expect(loop.map((i: { type: string; url: string }) => `${i.type} ${i.url}`)).toEqual(['redirect-loop https://e.com/x'])
    expect(I.findRedirects([r('1', 'https://e.com/a', 'https://e.com/a')])[0].type).toBe('redirect-loop')
  })

  it('finds broken internal links and orphan pages, and counts inbound links', () => {
    const pages = [page({ id: 'h', url: 'https://e.com/' }), page({ id: 'a', url: 'https://e.com/a' }), page({ id: 'x', url: 'https://e.com/x', status: 404 }), page({ id: 'o', url: 'https://e.com/orphan' })]
    const outlinks = [{ pageId: 'h', url: 'https://e.com/', targets: ['https://e.com/a', 'https://e.com/x', 'https://e.com/a'] }, { pageId: 'a', url: 'https://e.com/a', targets: ['https://e.com/', 'https://e.com/a'] }]
    const { issues, inbound } = I.findLinkIssues(pages, outlinks, { startUrl: 'https://e.com/', orphanCheck: true })
    expect(issues.map((i: { type: string; url: string }) => `${i.type} ${i.url}`)).toEqual(['broken-internal-link https://e.com/', 'orphan-page https://e.com/orphan'])
    expect(inbound.get('https://e.com/a')).toBe(1)
    expect(I.findLinkIssues(pages, outlinks, { startUrl: 'https://e.com/', orphanCheck: false }).issues).toHaveLength(1)
  })

  it('scores health by pages with critical issues or warnings', () => {
    const issues = [{ type: 'missing-title', pageId: 'a' }, { type: 'missing-h1', pageId: 'b' }, { type: 'title-too-long', pageId: 'c' }, { type: 'crawl-page-limit', pageId: null }]
    expect(I.healthScore(4, issues)).toBe(63)
    expect(I.healthScore(0, [])).toBeNull()
  })

  it('compares with the audit before: new issues, and fixed ones only on pages read again', () => {
    const before = [{ type: 'missing-h1', url: 'https://e.com/a' }, { type: 'missing-h1', url: 'https://e.com/gone' }, { type: 'crawl-page-limit', url: 'https://e.com/' }]
    const now = [{ type: 'missing-title', url: 'https://e.com/a' }, { type: 'crawl-time-limit', url: 'https://e.com/' }]
    const diff = I.compareIssues(now, before, new Set(['https://e.com/a', 'https://e.com/']))
    expect(diff.added.map((i: { type: string }) => i.type)).toEqual(['missing-title'])
    expect(diff.fixed.map((i: { url: string }) => i.url)).toEqual(['https://e.com/a'])
  })
})

describe('issue words', () => {
  it('fills detail templates, paths on the site’s own host', () => {
    expect(I.describeIssue('title-too-long', { length: 72, max: 60, title: 'Long' }, 'e.com', texts)).toBe('“Long” · 72 characters, max 60')
    expect(I.describeIssue('redirect-chain', { hops: ['https://e.com/a', 'https://e.com/b', 'https://x.com/c'] }, 'e.com', texts)).toBe('/a → /b → x.com/c')
    expect(I.describeIssue('noindex-page', { robotsMeta: null, xRobotsTag: 'noindex' }, 'e.com', texts)).toBe('X-Robots-Tag: noindex')
    expect(I.describeIssue('missing-h1', null, 'e.com', texts)).toBeNull()
  })

  it('writes prompts for a coding agent', () => {
    const rows = [{ type: 'missing-h1', url: 'https://e.com/a', details: null }, { type: 'missing-h1', url: 'https://e.com/b', details: null }]
    const one = I.issuePrompt({ host: 'e.com', pageCount: 10 }, 'missing-h1', rows, texts)
    expect(one).toMatch(/e\.com/)
    expect(one).toMatch(/Affected: 2 of the 10 pages crawled/)
    expect(one).toContain(texts.types['missing-h1'].howToFix)
    expect(one).toContain('- https://e.com/b')
    const all = I.auditPrompt({ host: 'e.com', pageCount: 10 }, [...rows, { type: 'crawl-page-limit', url: 'https://e.com/', details: null }], texts)
    expect(all).toMatch(/- Warnings: 2 issues of 1 type/)
    expect(all).toMatch(/- Critical: none/)
    expect(all).toMatch(/stopped early \(page limit\)/)
    expect(all).toMatch(/## Warning: Missing H1 heading \(2 pages\)/)
  })

  it('groups issues by page as OpenSEO does: the most serious first, without crawl stops', () => {
    const at = (type: string, url: string) => ({ type, url: `https://e.com/${url}`, pageId: url })
    const pages = I.issuesByPage([at('missing-h1', 'a'), at('title-too-long', 'a'), at('broken-internal-link', 'b'), at('broken-internal-link', 'b'), at('title-too-long', 'c'), at('title-too-long', 'c'), at('missing-h1', 'd'), { type: 'crawl-page-limit', url: 'https://e.com/', pageId: null }])
    expect(pages.map((p: { pageId: string }) => p.pageId)).toEqual(['b', 'a', 'd', 'c'])
    expect(pages[0]).toEqual({ url: 'https://e.com/b', pageId: 'b', critical: 2, warning: 0, info: 0, types: { 'broken-internal-link': 2 } })
    expect(pages[1]).toMatchObject({ critical: 0, warning: 1, info: 1, types: { 'missing-h1': 1, 'title-too-long': 1 } })
    expect(I.issuesByPage([])).toEqual([])
  })

  it('finds only http(s) addresses in how-to-fix text, without the sentence around them', () => {
    expect(I.linkParts('See https://e.com/docs/a. Or (http://x.org/b?q=1), not javascript:alert(1) or ftp://f.com.')).toEqual(['See ', 'https://e.com/docs/a', '. Or (', 'http://x.org/b?q=1', '), not javascript:alert(1) or ftp://f.com.'])
    expect(I.linkParts('<a href="x">no link</a>')).toEqual(['<a href="x">no link</a>'])
    expect(I.linkParts(null)).toEqual([''])
    const links = Object.values(texts.types as Record<string, { howToFix: string }>).flatMap((w) => I.linkParts(w.howToFix).filter((_: string, i: number) => i % 2))
    expect(links.length).toBeGreaterThan(0)
    for (const url of links) expect(url).toMatch(/^https:\/\/[\w.-]+\/\S*[\w/]$/)
  })
})

describe('Lighthouse', () => {
  const report = {
    lighthouseVersion: '12.0.0',
    finalUrl: 'https://e.com/',
    categories: {
      performance: { score: 0.42, auditRefs: [{ id: 'render-blocking-resources' }, { id: 'largest-contentful-paint' }, { id: 'uses-text-compression' }] },
      accessibility: { score: 0.9, auditRefs: [{ id: 'image-alt' }] },
      'best-practices': { score: 1, auditRefs: [] },
      seo: { score: 0.85, auditRefs: [{ id: 'meta-description' }] },
    },
    audits: {
      'render-blocking-resources': { score: 0.3, title: 'Eliminate render-blocking resources', scoreDisplayMode: 'metricSavings', details: { overallSavingsMs: 450, items: [{ url: 'https://e.com/a.css', wastedMs: 450 }] } },
      'largest-contentful-paint': { score: 0.2, displayValue: '4.1 s', numericValue: 4100, scoreDisplayMode: 'numeric' },
      'uses-text-compression': { score: 0.95, scoreDisplayMode: 'metricSavings' },
      'image-alt': { score: 0, title: 'Images lack alt', scoreDisplayMode: 'binary', details: { items: [{ nodeLabel: 'logo' }] } },
      'meta-description': { score: 0, title: 'No meta description', scoreDisplayMode: 'binary' },
    },
  }

  it('keeps scores, metrics and failed audits, largest savings first', () => {
    const r = L.parseLighthouse(report)
    expect(r.scores).toEqual({ performance: 42, accessibility: 90, bestPractices: 100, seo: 85 })
    expect(r.metrics.lcp).toEqual({ score: 20, display: '4.1 s', value: 4100 })
    expect(r.issues.map((i: { key: string }) => i.key)).toEqual(['render-blocking-resources', 'image-alt', 'meta-description'])
    expect(r.issues[0]).toMatchObject({ category: 'performance', severity: 'critical', impactMs: 450, items: ['{"url":"https://e.com/a.css","wastedMs":450}'] })
    expect(() => L.parseLighthouse({})).toThrow(/no scores/)
  })

  it('rates opportunities by savings, then score', () => {
    expect(L.lighthouseSeverity({ score: 95, impactMs: 300, impactBytes: null })).toBe('critical')
    expect(L.lighthouseSeverity({ score: 95, impactMs: null, impactBytes: 60_000 })).toBe('warning')
    expect(L.lighthouseSeverity({ score: 85, impactMs: null, impactBytes: null })).toBe('warning')
    expect(L.lighthouseSeverity({ score: 95, impactMs: 50, impactBytes: null })).toBe('info')
    expect(L.scoreBand(90)).toBe('good')
    expect(L.scoreBand(50)).toBe('fair')
    expect(L.scoreBand(49)).toBe('poor')
  })

  it('samples the start page and one page per URL pattern', () => {
    const pages = ['https://e.com/blog/first-post-here', 'https://e.com/blog/second-post-here', 'https://e.com/about', 'https://www.e.com/', 'https://e.com/broken'].map((url, i) => page({ id: String(i), url, status: url.endsWith('broken') ? 404 : 200 }))
    expect(L.selectSample(pages, 'https://e.com').map((p: { url: string }) => p.url)).toEqual(['https://www.e.com/', 'https://e.com/blog/first-post-here', 'https://e.com/about'])
    expect(L.selectSample(pages, 'https://e.com', 1)).toHaveLength(1)
  })

  it('averages finished checks', () => {
    const records = [{ state: 'done', scores: { performance: 40, seo: 100 } }, { state: 'done', scores: { performance: 61, seo: null } }, { state: 'queued' }]
    expect(L.lighthouseAverages(records)).toEqual({ checks: 3, done: 2, queued: 1, performance: 51, accessibility: null, bestPractices: null, seo: 100 })
  })

  it('collects a report in the tool host with room for 16 MB, so a big one needn’t wait for the app', async () => {
    const g = globalThis as unknown as Record<string, unknown>
    const before = { atelier: g.atelier, location: g.location }
    const asked: Record<string, unknown>[] = []
    g.location = { pathname: '/__atelier/tools' }
    g.atelier = {
      secrets: { status: async () => ({ DATAFORSEO_KEY: true }) },
      fetch: async (url: string, init: Record<string, unknown>) => {
        asked.push({ url, ...init })
        return { status: 200, headers: {}, body: JSON.stringify({ status_code: 20000, cost: 0, tasks: [{ status_code: 20000, result: [report] }] }) }
      },
    }
    try {
      await fake.db.put('lighthouse', { id: 'lh1', parentId: 'lh-audit', projectId: 'p', url: 'https://e.com/', device: 'mobile', state: 'queued', taskId: 't1', postedAt: Date.now() - 60_000 })
      expect(await L.collectChecks({ auditId: 'lh-audit' })).toEqual({ done: 1, waiting: 0 })
      expect(asked[0]).toMatchObject({ method: 'GET', maxBytes: 16 * 1024 * 1024 })
      expect(String(asked[0]?.url)).toMatch(/lighthouse\/task_get\/json\/t1$/)
      expect(await fake.db.get('lighthouse', 'lh1')).toMatchObject({ state: 'done', scores: { performance: 42 } })
    } finally {
      Object.assign(g, before)
    }
  })
})

describe('audit logic', () => {
  it('clamps settings and refuses bad paths', () => {
    expect(A.normalizeSettings({})).toEqual({ maxPages: 50, maxDepth: null, rate: 1, includePaths: [], excludePaths: [], lighthouse: false, renderJavaScript: false, renderCheck: true, notify: false })
    expect(A.normalizeSettings({ maxPages: 999_999, maxDepth: '-3', rate: 100, excludePaths: ['/tag/'] })).toMatchObject({ maxPages: 10_000, maxDepth: 0, rate: 10, excludePaths: ['/tag/'] })
    expect(A.normalizeSettings({ maxPages: 2 }).maxPages).toBe(10)
    expect(A.normalizeSettings({}, 'page').maxPages).toBe(1)
    expect(() => A.normalizeSettings({ includePaths: 'blog' })).toThrow(/not a path/)
    expect(A.lighthouseMaxUsd()).toBeCloseTo(0.1)
  })

  it('reads a typed address', () => {
    expect(A.toUrl(' example.com ')).toBe('https://example.com/')
    expect(() => A.toUrl('http://localhost:3000')).toThrow()
    expect(() => A.toUrl('')).toThrow()
  })

  it('stores a page with its links as short paths, and its own issues', () => {
    const crawled = { ...page({ url: 'https://e.com/a', h1Count: 0 }), links: [{ url: 'https://x.com/', anchor: 'X', internal: false, nofollow: true }, { url: 'https://e.com/b?q=1', anchor: 'B', internal: true, nofollow: false }] }
    const { record, linkRecord, issues } = A.pageRecords('aud', crawled)
    expect(record.id).toMatch(/^aud\./)
    expect(record).not.toHaveProperty('links')
    expect(linkRecord.links).toEqual([['/b?q=1', 'B', 1], ['https://x.com/', 'X', 2]])
    expect(A.readLink(linkRecord, linkRecord.links[0])).toEqual({ from: 'https://e.com/a', to: 'https://e.com/b?q=1', anchor: 'B', internal: true, nofollow: false })
    expect(issues).toEqual([{ type: 'missing-h1', details: null, url: 'https://e.com/a', pageId: record.id }])
    const rows = A.issueRecords('aud', issues)
    expect(rows[0]).toMatchObject({ parentId: 'aud', type: 'missing-h1', severity: 'warning', pageId: record.id })
    expect(A.issueRecords('aud', issues)[0].id).toBe(rows[0].id)
  })

  it('suspects JavaScript when the rendered page has much more', () => {
    const raw = page({ wordCount: 50, internalLinks: 2 })
    const more = { wordCount: 400, links: [], title: 'T' }
    expect(A.compareRendered(raw, more).suspected).toBe(true)
    expect(A.compareRendered(raw, { wordCount: 120, links: [], title: 'T' }).suspected).toBe(false)
    expect(A.compareRendered(raw, { wordCount: 50, links: Array.from({ length: 12 }, () => ({ internal: true })), title: 'T' }).details).toEqual({ wordCount: 50, renderedWords: 50, rawLinks: 2, renderedLinks: 12 })
  })

  it('summarizes an audit', () => {
    const pages = [page({ ms: 100 }), page({ id: 'p2', fetchClass: 'blocked', status: 403, ms: 300 }), page({ id: 'p3', status: 0, fetchClass: 'error' })]
    const s = A.summarize(pages, [{ type: 'blocked-page', pageId: 'p2' }, { type: 'title-too-long', pageId: 'p1' }], { stop: { type: 'crawl-page-limit' } })
    expect(s).toEqual({ pages: 3, blocked: 1, rateLimited: 0, avgMs: 200, critical: 1, warning: 0, info: 1, health: 67, stop: 'crawl-page-limit' })
  })

  it('lists the overview’s facts as OpenSEO does: the page limit, the time taken and what the crawl left out', () => {
    const facts = (ms: number | undefined, settings: Record<string, unknown>) => A.auditFacts({ startedAt: 1000, completedAt: ms === undefined ? undefined : 1000 + ms, settings: A.normalizeSettings(settings) })
    expect(facts(42_400, {})).toEqual(['50-page limit', 'took 42 s'])
    expect(facts(192_000, { maxPages: 1000, excludePaths: '/tag/\n/cart', renderJavaScript: true })).toEqual(['1,000-page limit', 'took 3 min', 'JavaScript rendered', 'skipped /tag/, /cart', 'orphan pages not checked'])
    expect(facts(9_000_000, { maxDepth: 3, includePaths: '/blog/' })).toEqual(['50-page limit', 'took 2.5 h', 'only /blog/', 'at most 3 clicks deep', 'orphan pages not checked'])
    expect(facts(undefined, { maxDepth: 0 })).toEqual(['50-page limit', 'at most 0 clicks deep', 'orphan pages not checked'])
  })

  it('says what to do when the site refused every page', () => {
    expect(A.refusalText({ summary: { blocked: 3, rateLimited: 0 }, settings: {} }, texts)).toContain(texts.types['blocked-page'].howToFix)
    expect(A.refusalText({ summary: { blocked: 0, rateLimited: 3 }, settings: {} }, texts)).toContain(texts.types['rate-limited-page'].howToFix)
  })

  it('lists every stored link with its target’s status, broken ones first', () => {
    const pages = [page({ id: 'a', url: 'https://e.com/a' }), page({ id: 'x', url: 'https://e.com/x', status: 404 }), page({ id: 'b', url: 'https://e.com/b', fetchClass: 'blocked', status: 403 })]
    const recs = [{ pageId: 'a', from: 'https://e.com/a', links: [['/b', 'B', 1], ['/new', 'N', 1], ['/x', 'X', 1], ['https://o.com/', 'O', 2]] }]
    const { rows, total } = A.linkRows(recs, pages)
    expect(total).toBe(4)
    expect(rows.map((l: { to: string; status: unknown }) => [l.to, l.status])).toEqual([['https://e.com/x', 404], ['https://e.com/b', 'blocked'], ['https://e.com/new', null], ['https://o.com/', null]])
    expect(rows[3]).toEqual({ pageId: 'a', from: 'https://e.com/a', to: 'https://o.com/', anchor: 'O', internal: false, nofollow: true, status: null })
    expect(A.linkRows(recs, pages, { max: 2 })).toMatchObject({ total: 4, rows: [{ status: 404 }, { status: 'blocked' }] })
    expect(A.linkRows(recs, pages, { keep: (l: { internal: boolean }) => !l.internal })).toMatchObject({ total: 1, rows: [{ to: 'https://o.com/' }] })
  })

  it('checks a 10,000-page crawl across pages in parts, with the same result as in one go', async () => {
    const N = 10_000
    const site = 'https://e.com'
    const urlOf = (i: number) => (i ? `${site}/p${i}` : `${site}/`)
    // Pages 7, 1007, … answer 404 and every third page links to one, past the cap of 2,000 broken links;
    // pages whose number divides by 97 get no links (orphans); titles repeat; /p1 → /p2 → /p3 is a redirect chain.
    const crawled = Array.from({ length: N }, (_, i) => {
      if (i === 1 || i === 2) return { ...page({ url: urlOf(i), status: 301, isHtml: false, redirectUrl: urlOf(i + 1) }), links: [] }
      const targets = Array.from({ length: 10 }, (_, k) => (7 * i + 13 * (k + 1)) % N).filter((x) => x % 97 && x !== i).map(urlOf)
      if (i % 3 === 0) targets.push(urlOf((i % 10) * 1000 + 7))
      const links = [...new Set([urlOf(0), ...targets])].map((url) => ({ url, anchor: url.slice(-4), internal: true, nofollow: false }))
      links.push({ url: 'https://other.com/', anchor: 'Other', internal: false, nofollow: i % 2 === 0 })
      return { ...page({ url: urlOf(i), status: i % 1000 === 7 ? 404 : 200, title: `Title ${i % 5000}`, contentHash: `h${i}`, metaDescription: `${'x'.repeat(90)}${i}`, internalLinks: links.length - 1 }), links }
    })
    const seed = async (id: string) => {
      const made = crawled.map((p) => A.pageRecords(id, p))
      await fake.db.putMany('audit-page', made.map((m: { record: Rec }) => m.record))
      await fake.db.putMany('audit-link', made.map((m: { linkRecord: Rec | null }) => m.linkRecord).filter(Boolean) as Rec[])
      await fake.db.putMany('audit-issue', A.issueRecords(id, made.flatMap((m: { issues: Rec[] }) => m.issues)))
      await fake.db.put('audit', { id, projectId: 'p', mode: 'site', startUrl: urlOf(0), origin: site, settings: A.normalizeSettings({ maxPages: N }), status: 'running', phase: 'finalizing', progress: { crawled: N, total: N, recent: [] }, startedAt: 1, previousId: null, costUsd: 0 })
      await fake.db.put('audit-queue', { id, parentId: id, lease: null, crawl: { stop: null, completed: true } })
    }
    await seed('whole')
    await seed('split')

    expect(await A.driveAudit('whole', { by: 'job' })).toEqual({ status: 'completed', phase: 'done' })
    // The background job's way: each run stops after one part (as at its deadline), saves its place and comes back.
    const checked: number[] = []
    let runs = 0
    while ((await fake.db.get('audit', 'split'))?.status === 'running' && runs < 100) {
      const ctl = new AbortController()
      const onProgress = (a: { progress: { checked?: number } }) => {
        checked.push(a.progress.checked ?? 0)
        ctl.abort()
      }
      await A.driveAudit('split', { by: 'job', signal: ctl.signal, onProgress })
      runs++
    }
    const parts = Math.ceil((N - 2) / A.LINK_PART)
    expect(runs).toBe(parts + 2)
    expect(checked.slice(0, parts).every((n, i) => n - (checked[i - 1] ?? 0) <= A.LINK_PART)).toBe(true)
    expect(checked[parts - 1]).toBe(N - 2)

    // The same issues, inbound counts and summary either way.
    const read = async (kind: string, id: string) => (await fake.db.list(kind, { parentId: id })).map((r: Rec) => JSON.stringify({ ...r, at: 0 }).replaceAll(`${id}.`, 'X.').replaceAll(`"${id}"`, '"X"')).sort()
    for (const kind of ['audit-issue', 'audit-page']) expect(await read(kind, 'split'), kind).toEqual(await read(kind, 'whole'))
    const [whole, split] = await Promise.all(['whole', 'split'].map((id) => fake.db.get('audit', id)))
    expect(split).toMatchObject({ status: 'completed', summary: whole?.summary })
    expect(await fake.db.get('audit-queue', 'split')).toBeNull()

    // And what the checks give over the whole crawl at once.
    const pages = await fake.db.list('audit-page', { parentId: 'split' })
    const outlinks = (await fake.db.list('audit-link', { parentId: 'split' })).map((r: Rec) => ({ pageId: r.pageId, url: r.from, targets: (r.links as [string, string, number][]).filter((l) => l[2] & 1).map((l) => new URL(l[0], String(r.from)).href) }))
    const once = I.findLinkIssues(pages, outlinks, { startUrl: urlOf(0), orphanCheck: true })
    const issues = await fake.db.list('audit-issue', { parentId: 'split' })
    const pick = (list: Rec[], type: string) => list.filter((i) => i.type === type).map((i) => `${i.url} ${i.details && (i.details as Rec).targetUrl}`).sort()
    expect(pick(issues, 'broken-internal-link')).toEqual(pick(once.issues, 'broken-internal-link'))
    expect(pick(issues, 'broken-internal-link')).toHaveLength(2000)
    expect(pick(issues, 'orphan-page')).toEqual(pick(once.issues, 'orphan-page'))
    expect(pick(issues, 'orphan-page').length).toBeGreaterThan(90)
    expect(pick(issues, 'redirect-chain')).toEqual([`${urlOf(1)} undefined`])
    expect(pages.every((p: Rec) => p.inlinks === (once.inbound.get(p.url) ?? 0))).toBe(true)
    expect(split?.summary).toMatchObject({ pages: N, critical: 2000 })
  }, 60_000)
})

describe('pack files', () => {
  const read = (...p: string[]) => readFileSync(join(SEO, ...p), 'utf8')

  it('has Dutch for every literal t() text of the audit pages', () => {
    const nl = JSON.parse(read('app', 'features', 'audit', 'nl.json'))
    for (const file of ['page.js', 'logic.js']) {
      for (const m of read('app', 'features', 'audit', file).matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)) expect(nl[(m[1] ?? '').replace(/\\'/g, "'")], `${file}: ${m[1]}`).toBeTypeOf('string')
    }
  })

  it('describes each service method within Atelier’s limits', () => {
    const methods = JSON.parse(read('svc', 'audit.methods.json'))
    const source = read('svc', 'audit.js')
    expect(Object.keys(methods).length).toBeLessThanOrEqual(30)
    for (const [name, m] of Object.entries(methods) as [string, { description: string; input: Record<string, unknown>; timeout?: number }][]) {
      expect(source, name).toMatch(new RegExp(`export async function ${name}\\(`))
      expect(m.description.length, name).toBeLessThanOrEqual(500)
      expect(m.input.type).toBe('object')
      expect(m.input.additionalProperties, name).toBe(false)
      expect(JSON.stringify(m.input).length, name).toBeLessThanOrEqual(8000)
      if (m.timeout !== undefined) expect(m.timeout).toBeLessThanOrEqual(300)
    }
  })

  it('asks the companion with a skill the pack has', () => {
    const asked = [...read('app', 'features', 'audit', 'page.js').matchAll(/\bt\('\/([a-z-]+) /g)].map((m) => m[1] ?? '')
    expect(asked).toEqual(['seo-audit'])
    for (const name of asked) expect(existsSync(join(SEO, 'skills', name, 'SKILL.md')), name).toBe(true)
  })

  it('has a skill named after its folder', () => {
    const skill = read('skills', 'seo-audit', 'SKILL.md')
    const front = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(skill)
    expect(front?.[1]).toBe('seo-audit')
    expect(front?.[2]?.length).toBeLessThanOrEqual(500)
  })

  it('keeps code lines readable', () => {
    for (const file of ['crawler.js', 'issues.js', 'lighthouse.js', 'logic.js', 'page.js']) {
      for (const line of read('app', 'features', 'audit', file).split('\n')) expect(line.length, file).toBeLessThan(2000)
    }
  })
})
