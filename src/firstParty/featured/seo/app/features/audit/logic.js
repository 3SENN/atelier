/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// A crawl runs in phases saved as it goes (audit-queue), so the open app or the background job resumes it; a lease lets one crawl at a time.
// audit-link records share their page's id and hold links as [path or URL, anchor, 1 internal | 2 nofollow].
import { sooner } from '../../core/jobs.js'
import * as db from '../../core/db.js'
import { formatNumber, t, wordsFor } from '../../core/i18n.js'
import { askForSite, canReach, canRender, hostOf, renderPage, siteFetch, siteHosts } from '../../core/net.js'
import { analyzeHtml, crawlPage, createThrottle, defaultIo, fetchRobots, fetchSitemapDoc, Frontier, hashText, isAuditablePageUrl, isCrawlableUrl, isSameOrigin, matchingPath, normalizeUrl, parsePathList, parseRobots, resolveStart } from './crawler.js'
import { compareIssues, countIssues, findDuplicates, findLinkIssues, findRedirects, healthScore, pageIssues, RENDERED_CRAWL_TIME_LIMIT_HOURS, severityOf } from './issues.js'
import { collectChecks, LIGHTHOUSE_USD, postChecks, selectSample } from './lighthouse.js'

// The words, here too: the background job tells the person an audit finished.
await wordsFor(import.meta.url)

export const PAGE_LIMITS = { min: 10, max: 10_000, standard: 50 }
export const RATES = [0.5, 1, 2, 5]
// The open app's lease beats every 4 s, so one that stopped belongs to a closed app.
const LEASE_MS = { page: 12_000, job: 25_000 }
const BEAT_MS = { page: 4000, job: 8000 }
const CHECKPOINT_MS = 10_000
const RENDER_FAIL_STOP = 5

class LostLease extends Error {}

const pageId = (auditId, url) => `${auditId}.${hashText(url)}`
const issueId = (auditId, i) => `${auditId}.${hashText(`${i.type}|${i.url}|${i.key ?? ''}`)}`
const runJobs = () => void globalThis.atelier?.jobs?.run?.('checks')
export const okHtml = (p) => p.isHtml && p.fetchClass === 'ok' && p.status >= 200 && p.status < 300

export function liveIo() {
  return { ...defaultIo(), fetch: (url, o) => siteFetch(url, o), render: canRender() ? (url, o) => renderPage(url, o) : null }
}

/** The person's choices, clamped; throws one plain sentence when one can't be used. */
export function normalizeSettings(input = {}, mode = 'site') {
  const num = (v, d) => (v === '' || v === null || v === undefined || Number.isNaN(Number(v)) ? d : Number(v))
  const paths = (v) => {
    const { paths: list, error } = parsePathList(Array.isArray(v) ? v.join('\n') : v)
    if (error) throw new Error(error)
    return list
  }
  const depth = num(input.maxDepth, null)
  return {
    maxPages: mode === 'page' ? 1 : Math.round(Math.min(PAGE_LIMITS.max, Math.max(PAGE_LIMITS.min, num(input.maxPages, PAGE_LIMITS.standard)))),
    maxDepth: depth === null ? null : Math.max(0, Math.min(100, Math.round(depth))),
    rate: Math.min(10, Math.max(0.2, num(input.rate, 1))),
    includePaths: paths(input.includePaths),
    excludePaths: paths(input.excludePaths),
    lighthouse: Boolean(input.lighthouse),
    renderJavaScript: Boolean(input.renderJavaScript),
    renderCheck: input.renderCheck !== false,
    notify: Boolean(input.notify),
  }
}

// Ten pages, mobile and desktop.
export const lighthouseMaxUsd = (pages = 10) => pages * 2 * LIGHTHOUSE_USD

export function toUrl(raw) {
  const text = String(raw ?? '').trim()
  const url = normalizeUrl(/^https?:\/\//i.test(text) ? text : `https://${text}`)
  if (!url || !isCrawlableUrl(url)) throw new Error(t('Enter a web address such as https://example.com.'))
  return url
}

export async function ensureAllowed(url, ask, message = t('The audit needs your permission to read {host}.', { host: hostOf(url) })) {
  if (!(await (ask ? askForSite(url) : canReach(siteHosts(url))))) throw new Error(message)
}

/** Anchors to where the start address redirects, so the crawl stays on the real site. */
export async function startAudit({ projectId, url, settings, previousId = null, ask = true }) {
  const s = normalizeSettings(settings)
  const first = toUrl(url)
  await ensureAllowed(first, ask)
  let start = await resolveStart(first, liveIo())
  if (start.movedTo) {
    await ensureAllowed(start.movedTo, ask, t('{from} moves to {to}. Allow the SEO app to read {to} to audit it.', { from: hostOf(first), to: hostOf(start.movedTo) }))
    start = await resolveStart(start.movedTo, liveIo())
  }
  if (matchingPath(s.excludePaths, start.url)) throw new Error(t('The start address is in an excluded path.'))
  const origin = new URL(start.url).origin
  const previous = previousId ?? (await listAudits(projectId)).find((a) => a.status === 'completed' && a.mode === 'site' && a.origin === origin)?.id ?? null
  const now = Date.now()
  const audit = await db.put('audit', { projectId, mode: 'site', startUrl: start.url, origin, sitePlatform: /shopify/i.test(start.poweredBy ?? '') ? 'shopify' : null, settings: s, status: 'running', phase: 'discovering', progress: { crawled: 0, total: 0, recent: [] }, startedAt: now, at: now, previousId: previous, costUsd: 0 })
  await db.put('audit-queue', { id: audit.id, parentId: audit.id, lease: null })
  runJobs()
  return audit
}

export async function rerunAudit(auditId, { ask = true } = {}) {
  const a = await db.get('audit', auditId)
  if (!a) throw new Error(t('That audit is gone.'))
  return startAudit({ projectId: a.projectId, url: a.startUrl, settings: a.settings, previousId: a.status === 'completed' ? a.id : a.previousId, ask })
}

export async function stopAudit(auditId) {
  await db.update('audit', auditId, (a) => ({ ...a, stopRequested: true }))
  runJobs()
}

// The audit goes first so a running crawl stops writing.
export async function deleteAudit(auditId) {
  await db.remove('audit', auditId)
  await db.remove('audit-queue', auditId)
  for (const kind of ['audit-page', 'audit-issue', 'audit-link', 'lighthouse']) await db.removeWhere(kind, { parentId: auditId })
}

export async function listAudits(projectId) {
  return (await db.list('audit', { projectId })).sort((a, b) => b.startedAt - a.startedAt)
}

const leaseFor = (by, mine) => ({ by, token: mine, until: Date.now() + LEASE_MS[by], beat: Date.now() })

async function takeLease(auditId, by, mine) {
  const q = await db.update('audit-queue', auditId, (r) => (r.lease?.token !== mine && r.lease?.until > Date.now() ? r : { ...r, lease: leaseFor(by, mine) }))
  return q?.lease?.token === mine ? q : null
}

async function renewLease(run) {
  const q = await db.update('audit-queue', run.id, (r) => (r.lease?.token === run.token ? { ...r, lease: leaseFor(run.by, run.token) } : r))
  if (q?.lease?.token !== run.token) {
    run.lost = true
    run.ctl.abort()
  }
}

// Replaces the record, so dropped state goes; only while the run holds the lease.
async function checkpoint(run) {
  const state = { lease: leaseFor(run.by, run.token), ...(run.frontier && { frontier: run.frontier.toJSON() }), ...(run.throttle && { throttle: run.throttle.state }) }
  const q = await db.update('audit-queue', run.id, (r) => (r.lease?.token === run.token ? { ...run.q, id: r.id, parentId: r.parentId, ...state } : r))
  if (q?.lease?.token !== run.token) throw new LostLease()
  const { lease: _lease, ...rest } = q
  run.q = rest
  run.savedAt = Date.now()
}

async function setAudit(run, patch) {
  const a = await db.update('audit', run.id, (r) => ({ ...r, ...patch }))
  if (!a) throw new LostLease()
  run.audit = a
  run.stopRequested ||= Boolean(a.stopRequested)
  run.onProgress?.(a)
}

/** Crawls an audit onward until done, the deadline or abort, by 'page' (the open app) or 'job'; { busy } when another holds it. */
export async function driveAudit(auditId, { by = 'page', deadline = Infinity, signal, onProgress, io } = {}) {
  const mine = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
  let q = await takeLease(auditId, by, mine)
  const audit = await db.get('audit', auditId)
  if (!q && audit?.status === 'running' && !(await db.get('audit-queue', auditId))) {
    // A running audit without its state (a restored backup) starts its crawl over.
    await db.put('audit-queue', { id: auditId, parentId: auditId, lease: null })
    await db.put('audit', { ...audit, phase: 'discovering' })
    q = await takeLease(auditId, by, mine)
  }
  if (!q) return { busy: true }
  if (audit?.status !== 'running') {
    await db.remove('audit-queue', auditId)
    return { done: true }
  }
  const ctl = new AbortController()
  const onAbort = () => ctl.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  const { lease: _lease, ...state } = q
  const run = { id: auditId, by, token: mine, audit, q: state, io: io ?? liveIo(), deadline, ctl, signal: ctl.signal, onProgress, stopRequested: Boolean(audit.stopRequested), savedAt: Date.now(), lost: false }
  const beat = setInterval(() => void renewLease(run).catch(() => undefined), BEAT_MS[by])
  try {
    const phases = { discovering: discover, crawling: crawl, rendering: renderCheck, finalizing: finalize }
    while (!run.signal.aborted && Date.now() < deadline && phases[run.audit.phase]) {
      if (run.stopRequested && run.audit.phase !== 'finalizing') {
        run.q.crawl = { ...run.q.crawl, completed: false }
        await setAudit(run, { phase: 'finalizing' })
      }
      if (!(await phases[run.audit.phase](run))) break
    }
    if (run.lost) return { lost: true }
    if (run.audit.status === 'running') await checkpoint(run)
  } catch (err) {
    if (err instanceof LostLease || run.lost) return { lost: true }
    globalThis.atelier?.log?.(`audit ${auditId}: ${err?.message ?? err}`)
    await failAudit(run, err).catch(() => undefined)
  } finally {
    clearInterval(beat)
    signal?.removeEventListener('abort', onAbort)
    await db.update('audit-queue', auditId, (r) => (r.lease?.token === mine ? { ...r, lease: null } : r)).catch(() => undefined)
  }
  return { status: run.audit.status, phase: run.audit.phase }
}

async function waitUntil(run, until) {
  while (Date.now() < until) {
    if (run.signal.aborted || until >= run.deadline) return false
    await run.io.sleep(Math.min(1000, until - Date.now()))
    if (Date.now() - run.savedAt > CHECKPOINT_MS) await checkpoint(run)
  }
  return true
}

const robotsOf = (run) => (run.robots ??= parseRobots(run.q.robots ?? null))

function allowedUrl(run, url, depth) {
  const s = run.audit.settings
  if (!isSameOrigin(url, run.audit.origin) || !isCrawlableUrl(url) || !isAuditablePageUrl(url, run.audit.sitePlatform)) return false
  if (depth !== null && s.maxDepth !== null && depth > s.maxDepth) return false
  if (matchingPath(s.excludePaths, url) || (s.includePaths.length && !matchingPath(s.includePaths, url))) return false
  return robotsOf(run).isAllowed(url)
}

// Sitemap indexes three levels deep, 300 documents at most, five at a time.
async function discover(run) {
  const { origin, settings } = run.audit
  const d = (run.q.discovery ??= { robotsDone: false, queue: [], seen: [], found: [], waitedMs: 0, pausedUntil: 0 })
  // 429s: wait for Retry-After (a minute at most each, two in all), then go on without.
  const pause = (ms) => {
    d.waitedMs += Math.min(ms, 60_000)
    d.pausedUntil = Math.max(d.pausedUntil, Date.now() + Math.min(ms, 60_000))
  }
  if (!d.robotsDone) {
    if (!(await waitUntil(run, d.pausedUntil))) return false
    const r = await fetchRobots(origin, run.io)
    if (r.wait && d.waitedMs < 120_000) return pause(r.wait), true
    run.q.robots = r.text ?? null
    run.robots = null
    d.robotsDone = true
    d.queue = [...new Set([...robotsOf(run).sitemaps, `${origin}/sitemap.xml`])].map((u) => normalizeUrl(u, origin)).filter((u) => u && isSameOrigin(u, origin)).map((u) => [u, 3, 0])
  }
  const seen = new Set(d.seen)
  const found = new Set(d.found)
  const maxFound = Math.min(Math.max(settings.maxPages * 20, 500), 50_000)
  const more = () => d.queue.length && seen.size < 300 && found.size < maxFound
  while (more() && !run.stopRequested) {
    if (Date.now() >= run.deadline - 3000 || !(await waitUntil(run, d.pausedUntil))) return checkpoint(run).then(() => false)
    const batch = d.queue.splice(0, 5).filter(([u, depth]) => depth > 0 && !seen.has(u))
    batch.forEach(([u]) => seen.add(u))
    const results = await Promise.all(batch.map(([u]) => fetchSitemapDoc(u, origin, run.io)))
    results.forEach((r, i) => {
      const [u, depth, tries] = batch[i]
      if ((r.wait || r.timedOut) && !tries && d.waitedMs < 120_000) {
        seen.delete(u)
        d.queue.push([u, depth, 1])
        if (r.wait) pause(r.wait)
      }
      for (const p of r.pages) if (found.size < maxFound) found.add(p)
      if (depth > 1) for (const s of r.sitemaps) if (!seen.has(s) && isSameOrigin(s, origin)) d.queue.push([s, depth - 1, 0])
    })
    Object.assign(d, { seen: [...seen], found: [...found] })
    await setAudit(run, { progress: { ...run.audit.progress, total: Math.min(found.size + 1, settings.maxPages), found: found.size } })
    if (Date.now() - run.savedAt > CHECKPOINT_MS) await checkpoint(run)
  }
  // The frontier: the start page, then every sitemap page the crawl may visit.
  const f = new Frontier()
  if (isSameOrigin(run.audit.startUrl, origin) && robotsOf(run).isAllowed(run.audit.startUrl)) f.seedStart(run.audit.startUrl)
  for (const u of found) if (allowedUrl(run, u, null)) f.seedSitemap(u)
  run.frontier = f
  delete run.q.discovery
  await setAudit(run, { phase: 'crawling', progress: { crawled: 0, total: Math.min(f.seen, settings.maxPages), waiting: f.pending, recent: [] } })
  await checkpoint(run)
  return true
}

/** A crawled page's records: the page, its links (500 at most, internal first) and its own issues. */
export function pageRecords(auditId, page) {
  const id = pageId(auditId, page.url)
  const { links, ...rest } = page
  const record = { ...rest, id, parentId: auditId, inlinks: 0, at: Date.now() }
  const host = new URL(page.url).host
  const short = (url) => (url.startsWith(`https://${host}/`) && page.url.startsWith('https:') ? url.slice(8 + host.length) : url)
  const sorted = [...links].sort((a, b) => b.internal - a.internal).slice(0, 500)
  const linkRecord = links.length ? { id, parentId: auditId, pageId: id, from: page.url, links: sorted.map((l) => [short(l.url), (l.anchor ?? '').slice(0, 100), (l.internal ? 1 : 0) | (l.nofollow ? 2 : 0)]) } : null
  return { record, linkRecord, issues: pageIssues(record).map((i) => ({ ...i, url: page.url, pageId: id })) }
}

export const issueRecords = (auditId, list) => list.map((i) => ({ id: issueId(auditId, i), parentId: auditId, type: i.type, severity: severityOf(i.type), url: i.url, pageId: i.pageId ?? null, details: i.details ?? null, key: i.key ?? null }))

// Several fetches in flight at the person's rate, written every few seconds.
async function crawl(run) {
  const { settings } = run.audit
  const f = (run.frontier ??= new Frontier(run.q.frontier))
  const baseMs = Math.min(60_000, Math.max(1000 / settings.rate, (robotsOf(run).crawlDelay ?? 0) * 1000))
  const throttle = (run.throttle ??= createThrottle(run.q.throttle, { baseMs, now: run.io.now, sleep: run.io.sleep }))
  const render = settings.renderJavaScript ? run.io.render : null
  // Atelier renders two pages at a time; plain fetches overlap more so slow answers don't slow the rate.
  const width = render ? 2 : Math.min(6, Math.ceil(settings.rate * 1.5))
  const timeLimit = settings.renderJavaScript ? RENDERED_CRAWL_TIME_LIMIT_HOURS * 3600_000 : Infinity
  const inflight = new Set()
  let batch = []
  let deferred = false
  let fatal = null
  let lastFlush = Date.now()
  const left = () => settings.maxPages - f.done.size - f.leased.size
  const flush = async () => {
    const pages = batch
    batch = []
    run.q.crawlMs = (run.q.crawlMs ?? 0) + (Date.now() - lastFlush)
    lastFlush = Date.now()
    if (pages.length) {
      if (!(await db.get('audit', run.id))) throw new LostLease()
      const made = pages.map((p) => pageRecords(run.id, p))
      await db.putMany('audit-page', made.map((m) => m.record))
      await db.putMany('audit-link', made.map((m) => m.linkRecord).filter(Boolean))
      await db.putMany('audit-issue', issueRecords(run.id, made.flatMap((m) => m.issues)))
      for (const p of pages) {
        f.finish(p.url)
        const child = p.depth === null ? null : p.depth + 1
        for (const l of p.links) if (l.internal && !f.has(l.url) && allowedUrl(run, l.url, child)) f.discover(l.url, child)
        if (p.redirectUrl && !f.has(p.redirectUrl) && allowedUrl(run, p.redirectUrl, p.depth)) f.discover(p.redirectUrl, p.depth)
        run.q.renderFails = p.renderFailed ? (run.q.renderFails ?? 0) + 1 : p.rendered ? 0 : run.q.renderFails
      }
      const recent = [...pages.slice(-8).reverse().map((p) => ({ url: p.url, status: p.status, title: p.title.slice(0, 120) })), ...run.audit.progress.recent].slice(0, 8)
      await setAudit(run, { progress: { crawled: f.done.size, total: Math.min(f.seen, settings.maxPages), waiting: f.pending, recent, pausedUntil: throttle.state.pausedUntil } })
    }
    if (Date.now() - run.savedAt > CHECKPOINT_MS) await checkpoint(run)
  }
  const launch = (entry) => {
    const job = crawlPage(entry, { io: run.io, throttle, deadline: run.deadline, signal: run.signal, render, renderThrottled: run.audit.sitePlatform === 'shopify' })
      .then((page) => (page ? batch.push(page) : (f.release(entry), (deferred = true))))
      .catch((err) => (f.release(entry), (fatal = err)))
      .finally(() => inflight.delete(job))
    inflight.add(job)
  }
  const halt = () => fatal || deferred || run.lost || run.signal.aborted || Date.now() >= run.deadline || throttle.stopped || run.stopRequested || run.q.renderFails >= RENDER_FAIL_STOP || run.q.crawlMs >= timeLimit
  for (;;) {
    for (let entry; !halt() && inflight.size < width && (entry = f.claim(left())); ) launch(entry)
    if (!inflight.size) {
      // Nothing to claim yet: the fetched pages' links may hold the next URLs.
      if (!batch.length || halt()) break
      await flush()
      continue
    }
    await Promise.race(inflight)
    if (batch.length >= 10 || Date.now() - lastFlush > 3000 || (batch.length && !f.pending)) await flush()
  }
  await flush()
  if (run.lost) throw new LostLease()
  if (fatal) throw new Error(t('Atelier no longer lets the SEO app read {host}. Allow it again and re-run the audit.', { host: hostOf(run.audit.startUrl) }))
  let stop = throttle.stopped ? 'crawl-rate-limited' : run.q.renderFails >= RENDER_FAIL_STOP ? 'crawl-credits-exhausted' : run.q.crawlMs >= timeLimit ? 'crawl-time-limit' : null
  const outOfBudget = left() <= 0 && f.pending + f.dropped > 0
  if (!stop && !run.stopRequested && !outOfBudget && (f.pending || f.leased.size)) return checkpoint(run).then(() => false)
  if (!stop && outOfBudget) stop = 'crawl-page-limit'
  run.q.crawl = { stop: stop && { type: stop, details: stop === 'crawl-page-limit' ? { pagesCrawled: f.done.size, urlsNotCrawled: f.pending + f.dropped } : null }, completed: !stop && !run.stopRequested && !f.pending && !f.dropped }
  await setAudit(run, { phase: settings.renderCheck && !render && run.io.render && !run.stopRequested ? 'rendering' : 'finalizing' })
  await checkpoint(run)
  return true
}

/** Much more text or links after JavaScript ran means the content needs JavaScript. */
export function compareRendered(page, rendered) {
  const links = rendered.links.filter((l) => l.internal).length
  const more = (r, raw, step) => r >= raw + step && r >= raw * 1.5
  const suspected = page.shell || more(rendered.wordCount, page.wordCount, 100) || more(links, page.internalLinks, 10) || (!page.title && Boolean(rendered.title))
  return { check: { words: rendered.wordCount, links, title: rendered.title.slice(0, 300) }, suspected, details: { wordCount: page.wordCount, renderedWords: rendered.wordCount, rawLinks: page.internalLinks, renderedLinks: links } }
}

export async function renderOne(run, page) {
  const started = Date.now()
  try {
    const got = await run.io.render(page.url, { timeout: 30_000 })
    const c = compareRendered(page, analyzeHtml(String(got?.html ?? ''), page.url, run.io.parse))
    await db.put('audit-page', { ...page, renderCheck: { ...c.check, ms: Date.now() - started } })
    if (c.suspected) await db.putMany('audit-issue', issueRecords(run.id, [{ type: 'javascript-rendering-suspected', url: page.url, pageId: page.id, details: c.details }]))
  } catch (err) {
    await db.put('audit-page', { ...page, renderCheck: { error: String(err?.message ?? err).slice(0, 200) } })
  }
}

// What OpenSEO can only guess at: app shells (ten) and sample pages (six) rendered and compared with their HTML.
async function renderCheck(run) {
  if (!run.io.render) return setAudit(run, { phase: 'finalizing' }).then(() => true)
  if (!run.q.render) {
    const ok = (await db.list('audit-page', { parentId: run.id })).filter(okHtml)
    run.q.render = { ids: [...ok.filter((p) => p.shell).slice(0, 10), ...selectSample(ok.filter((p) => !p.shell), run.audit.startUrl, 6)].map((p) => p.id), at: 0 }
  }
  const r = run.q.render
  for (; r.at < r.ids.length; r.at++) {
    if (run.signal.aborted || Date.now() >= run.deadline - 5000 || run.stopRequested) return checkpoint(run).then(() => false)
    const page = await db.get('audit-page', r.ids[r.at])
    if (page) await renderOne(run, page)
    await setAudit(run, { progress: { ...run.audit.progress, rendered: r.at + 1, renderTotal: r.ids.length } })
  }
  await setAudit(run, { phase: 'finalizing' })
  return true
}

export function summarize(pages, issues, { stop = null } = {}) {
  const ms = pages.filter((p) => p.status > 0).map((p) => p.ms)
  const of = (fetchClass) => pages.filter((p) => p.fetchClass === fetchClass).length
  return { pages: pages.length, blocked: of('blocked'), rateLimited: of('rate_limited'), avgMs: ms.length ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) : null, ...countIssues(issues).bySeverity, health: healthScore(pages.length, issues), stop: stop?.type ?? null }
}

/** OpenSEO's overview facts; a narrowed crawl skips the orphan check. */
export function auditFacts(a) {
  const s = a.settings ?? {}
  const sec = (a.completedAt - a.startedAt) / 1000
  const time = sec < 90 ? `${Math.round(sec)} s` : sec < 5400 ? `${Math.round(sec / 60)} min` : `${formatNumber(sec / 3600, { maximumFractionDigits: 1 })} h`
  const left = [s.includePaths?.length && t('only {paths}', { paths: s.includePaths.join(', ') }), s.excludePaths?.length && t('skipped {paths}', { paths: s.excludePaths.join(', ') }), Number.isInteger(s.maxDepth) && t('at most {n} clicks deep', { n: s.maxDepth })].filter(Boolean)
  return [t('{n}-page limit', { n: formatNumber(s.maxPages) }), sec > 0 && t('took {time}', { time }), s.renderJavaScript && t('JavaScript rendered'), ...left, left.length && t('orphan pages not checked')].filter(Boolean)
}

// The checks across pages go in parts that save their place (run.q.final): a 10,000-page crawl can hold
// a million links, more than one background run may read. Issue ids are fixed, so a part done twice writes the same.
export const LINK_PART = 500

async function finalize(run) {
  const { audit } = run
  const s = audit.settings
  const crawlInfo = run.q.crawl ?? { stop: null, completed: false }
  const f = (run.q.final ??= { step: 'links', after: null, inbound: [], broken: 0, checked: 0 })
  const pages = (run.pages ??= await db.list('audit-page', { parentId: run.id }))
  const inbound = new Map(f.inbound)
  if (f.step !== 'done') {
    if (f.step === 'links') {
      const recs = await db.listAfter('audit-link', `${run.id}.`, f.after, LINK_PART)
      const outlinks = recs.map((r) => ({ pageId: r.pageId, url: r.from, targets: r.links.filter((l) => l[2] & 1).map((l) => new URL(l[0], r.from).href) }))
      const { issues } = findLinkIssues(pages, outlinks, { inbound, max: 2000 - f.broken })
      await db.putMany('audit-issue', issueRecords(run.id, issues))
      Object.assign(f, { step: recs.length < LINK_PART ? 'site' : 'links', after: recs.at(-1)?.id ?? f.after, inbound: [...inbound], broken: f.broken + issues.length, checked: f.checked + recs.length })
    } else {
      // Pages whose HTML isn't the whole page (JavaScript) make no duplicate or orphan findings.
      const jsPages = new Set((await db.list('audit-issue', { parentId: run.id, filter: (i) => i.type === 'javascript-rendering-suspected' })).map((i) => i.pageId))
      const readable = pages.filter((p) => !jsPages.has(p.id))
      const orphanCheck = crawlInfo.completed && !jsPages.size && !pages.some((p) => p.shell) && !s.excludePaths.length && !s.includePaths.length && s.maxDepth === null
      const site = [...findDuplicates(readable), ...findRedirects(readable), ...findLinkIssues(pages, [], { startUrl: audit.startUrl, orphanCheck, inbound }).issues]
      if (crawlInfo.stop) site.push({ type: crawlInfo.stop.type, url: audit.startUrl, details: crawlInfo.stop.details })
      await db.putMany('audit-issue', issueRecords(run.id, site))
      await db.putMany('audit-page', pages.filter((p) => (inbound.get(p.url) ?? 0) !== p.inlinks).map((p) => ({ ...p, inlinks: inbound.get(p.url) ?? 0 })))
      f.step = 'done'
    }
    await setAudit(run, { progress: { ...run.audit.progress, checked: f.checked } })
    if (Date.now() - run.savedAt > CHECKPOINT_MS) await checkpoint(run)
    return true
  }
  const all = await db.list('audit-issue', { parentId: run.id })
  const summary = summarize(pages, all, crawlInfo)
  if (audit.previousId) {
    const diff = compareIssues(all, await db.list('audit-issue', { parentId: audit.previousId }), new Set(pages.map((p) => p.url)))
    Object.assign(summary, { added: diff.added.length, fixed: diff.fixed.length })
  }
  // Refused: the site turned every request away, so there is nothing to report on.
  const refused = !pages.some((p) => p.fetchClass === 'ok') && summary.blocked + summary.rateLimited > 0
  let costUsd = audit.costUsd ?? 0
  if (s.lighthouse && !run.q.lighthousePosted && !refused) {
    run.q.lighthousePosted = true
    await checkpoint(run)
    try {
      costUsd += (await postChecks({ auditId: run.id, projectId: audit.projectId, targets: selectSample(pages, audit.startUrl).map((p) => ({ url: p.url, pageId: p.id })) })).cost
    } catch (err) {
      summary.lighthouseError = String(err?.message ?? err)
    }
  }
  await setAudit(run, { status: refused ? 'refused' : 'completed', phase: 'done', completedAt: Date.now(), summary, costUsd, progress: { ...audit.progress, crawled: pages.length } })
  await db.remove('audit-queue', run.id)
  if (s.notify && (run.by === 'job' || globalThis.document?.visibilityState === 'hidden')) {
    void globalThis.atelier?.notify?.({ title: t('Site audit finished'), body: t('{host}: {pages} pages, {critical} critical issues, health {health}.', { host: hostOf(audit.startUrl), pages: formatNumber(summary.pages), critical: formatNumber(summary.critical), health: summary.health ?? '–' }) })
  }
  return false
}

// A run that broke on our side keeps what it crawled.
async function failAudit(run, err) {
  const [pages, issues] = await Promise.all([db.list('audit-page', { parentId: run.id }), db.list('audit-issue', { parentId: run.id })])
  await db.update('audit', run.id, (a) => ({ ...a, status: 'failed', phase: 'done', error: String(err?.message ?? err).slice(0, 500), completedAt: Date.now(), summary: summarize(pages, issues) }))
  await db.remove('audit-queue', run.id)
}

/** Paid: targets [{ url, pageId }]. */
export async function requestLighthouse(auditId, targets, devices = ['mobile', 'desktop']) {
  const a = await db.get('audit', auditId)
  if (!a) throw new Error(t('That audit is gone.'))
  const posted = await postChecks({ auditId, projectId: a.projectId, targets, devices })
  await db.update('audit', auditId, (r) => ({ ...r, costUsd: (r.costUsd ?? 0) + posted.cost }))
  runJobs()
  return posted
}

export async function loadResults(auditId) {
  const audit = await db.get('audit', auditId)
  if (!audit) return null
  const [pages, issues, lighthouse] = await Promise.all(['audit-page', 'audit-issue', 'lighthouse'].map((kind) => db.list(kind, { parentId: auditId })))
  return { audit, pages, issues, lighthouse }
}

export const readLink = (rec, l) => ({ from: rec.from, to: new URL(l[0], rec.from).href, anchor: l[1], internal: Boolean(l[2] & 1), nofollow: Boolean(l[2] & 2) })

/**
 * Every stored link with its target's status as the crawl read it (null: not crawled, or another site), and how many
 * links keep passes. At most max rows, broken ones first: a big crawl's million links would not fit a table.
 */
export function linkRows(linkRecs, pages, { max = 100_000, keep = () => true } = {}) {
  const byUrl = new Map(pages.map((p) => [p.url, p]))
  const broken = []
  const rest = []
  let total = 0
  for (const r of linkRecs) {
    // A path is on the page's own https host (pageRecords); joining it is quicker than parsing a URL.
    const origin = r.from.slice(0, r.from.indexOf('/', 8))
    for (const [target, anchor, flags] of r.links) {
      const to = target[0] === '/' ? origin + target : target
      const p = byUrl.get(to)
      const l = { pageId: r.pageId, from: r.from, to, anchor, internal: Boolean(flags & 1), nofollow: Boolean(flags & 2), status: p ? (p.fetchClass === 'ok' ? p.status : p.fetchClass) : null }
      if (!keep(l)) continue
      total++
      if (l.status >= 400) broken.push(l)
      else if (rest.length < max) rest.push(l)
    }
  }
  return { rows: [...broken, ...rest].slice(0, max), total }
}

export async function compareWithPrevious(audit, issues, pages) {
  const previous = audit?.previousId && (await db.get('audit', audit.previousId))
  if (!previous) return null
  return { previous, ...compareIssues(issues, await db.list('audit-issue', { parentId: previous.id }), new Set(pages.map((p) => p.url))) }
}

export function refusalText(audit, texts) {
  const s = audit.summary ?? {}
  if (s.blocked > 0 && !s.rateLimited) return `${t('The site’s bot protection blocked the crawler before it read a page, so there are no results.')} ${texts?.types?.['blocked-page']?.howToFix ?? ''}`
  if (audit.sitePlatform === 'shopify' && !audit.settings?.renderJavaScript && canRender()) return t('Shopify refused the crawler (429 Too Many Requests) before it read a page. Run the audit again with Render JavaScript on, which loads pages in a browser.')
  return `${t('The site rate limited the crawler (429 Too Many Requests) before it read a page, so there are no results.')} ${texts?.types?.['rate-limited-page']?.howToFix ?? ''}`
}

// The dashboard's card: IndexedDB only.
export async function overview(projectId) {
  const audits = (await listAudits(projectId)).filter((a) => a.mode === 'site')
  const a = audits[0]
  if (!a) return null
  const base = { title: t('Site audit'), href: `audit/${a.id}`, updatedAt: a.completedAt ?? a.updatedAt }
  if (a.status === 'running') return { ...base, stats: [{ label: t('Pages crawled'), value: formatNumber(a.progress?.crawled ?? 0) }], note: t('Crawling {host}…', { host: hostOf(a.startUrl) }) }
  const s = a.summary ?? {}
  const prev = audits.find((x) => x.id === a.previousId)?.summary
  const change = (k) => (typeof s[k] === 'number' && typeof prev?.[k] === 'number' ? s[k] - prev[k] : undefined)
  const notes = { refused: t('The site turned the crawler away.'), failed: t('The last audit stopped with an error.') }
  return {
    ...base,
    stats: [
      { label: t('Health'), value: s.health ?? '–', change: change('health'), tone: s.health >= 80 ? 'success' : s.health >= 50 ? 'warning' : 'danger' },
      { label: t('Critical issues'), value: formatNumber(s.critical ?? 0), change: change('critical'), tone: s.critical ? 'danger' : 'success' },
      { label: t('Warnings'), value: formatNumber(s.warning ?? 0), change: change('warning') },
      { label: t('Pages crawled'), value: formatNumber(s.pages ?? 0) },
    ],
    note: notes[a.status] ?? (s.added !== undefined ? t('{added} new and {fixed} fixed since the audit before.', { added: s.added, fixed: s.fixed }) : null),
  }
}

/** The background job's 20 s: audits the open app isn't crawling (a lease that stopped beating is waited out) and Lighthouse. */
export async function runAuditJobs({ deadline } = {}) {
  const end = Math.min(deadline ?? Infinity, Date.now() + 20_000)
  const running = (await db.list('audit', { filter: (a) => a.status === 'running' && a.mode === 'site' })).sort((x, y) => x.startedAt - y.startedAt)
  let again = false
  const said = []
  for (const a of running) {
    if (Date.now() >= end - 2000) {
      again = true
      break
    }
    let r = await driveAudit(a.id, { by: 'job', deadline: end })
    const lease = r.busy && (await db.get('audit-queue', a.id))?.lease
    if (lease && Date.now() - lease.beat < BEAT_MS[lease.by] * 1.5) continue
    if (lease && lease.until < end - 4000) {
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, lease.until - Date.now()) + 50))
      r = await driveAudit(a.id, { by: 'job', deadline: end })
    }
    const now = await db.get('audit', a.id)
    if (r.busy || now?.status === 'running') again = true
    if (!r.busy) said.push(`${hostOf(a.startUrl)} ${now?.status === 'running' ? `${now.progress.crawled} pages` : (now?.status ?? 'removed')}`)
  }
  const lh = await collectChecks({ deadline: end }).catch(() => ({ done: 0, waiting: 0 }))
  if (lh.done) said.push(`Lighthouse ${lh.done} done`)
  // Lighthouse tests queued at DataForSEO take minutes: a look each minute is enough.
  return { summary: said.length ? `audit: ${said.join(', ')}` : '', again: sooner(again, lh.waiting > 0 ? 60 : false) }
}

let pageDriver = null

/** Crawls running audits while the app is open; leaving hands them to the job. */
export function startPageDriver(onProgress) {
  if (!pageDriver) {
    const ctl = new AbortController()
    const listeners = new Set()
    pageDriver = { listeners, stop: () => ctl.abort() }
    globalThis.addEventListener?.('pagehide', () => (ctl.abort(), runJobs()), { once: true })
    const tell = (a) => listeners.forEach((l) => l(a))
    void (async () => {
      for (let lastCollect = 0; !ctl.signal.aborted; ) {
        const running = await db.list('audit', { filter: (a) => a.status === 'running' && a.mode === 'site' }).catch(() => [])
        let drove = false
        for (const a of running) {
          const r = ctl.signal.aborted ? { busy: true } : await driveAudit(a.id, { by: 'page', signal: ctl.signal, onProgress: tell }).catch(() => ({ busy: true }))
          if (!r.busy) drove = true
        }
        if (Date.now() - lastCollect > 15_000) {
          lastCollect = Date.now()
          if ((await collectChecks({ big: true }).catch(() => ({ done: 0 }))).done) tell(null)
        }
        if (!drove) await new Promise((resolve) => setTimeout(resolve, 3000))
      }
      pageDriver = null
    })()
  }
  if (onProgress) pageDriver.listeners.add(onProgress)
  return pageDriver
}
