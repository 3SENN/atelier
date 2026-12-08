/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// seo-audit: OpenSEO's site-audit tools on the app's own crawler. Crawling is free and runs in the
// background (run_site_audit returns at once); only Lighthouse spends DataForSEO credits.
import * as db from '/app/core/db.js'
import { canReach, siteHosts } from '/app/core/net.js'
import { crawlPage, createThrottle, isCrawlableUrl } from '/app/features/audit/crawler.js'
import { describeIssue, findRedirects, issueInfo, issueTexts, ISSUE_TYPES, SEVERITY_ORDER } from '/app/features/audit/issues.js'
import { collectChecks, lighthouseAverages, LIGHTHOUSE_USD, selectSample } from '/app/features/audit/lighthouse.js'
import * as A from '/app/features/audit/logic.js'
import { resolveProject } from '/app/features/projects/logic.js'
import { appUrl } from '/app/features/reports/logic.js'

const link = (a, rest = '') => appUrl(`/p/${encodeURIComponent(a.projectId)}/audit/${a.id}${rest}`)
const pageOf = (rows, page = 1, limit = 100) => ({ total: rows.length, page, rows: rows.slice((page - 1) * limit, page * limit) })

/** The audit asked for, else the project's latest. */
async function findAudit(input) {
  if (input.auditId) {
    const a = await db.get('audit', input.auditId)
    if (a) return a
    throw new Error('No audit has that id. Call list_site_audits to see them.')
  }
  const project = await resolveProject(input.project)
  const a = (await A.listAudits(project.id))[0]
  if (!a) throw new Error('This project has no site audit yet. Start one with run_site_audit.')
  return a
}

function auditView(a, texts) {
  const s = a.summary ?? {}
  return {
    auditId: a.id, url: a.startUrl, kind: a.mode === 'page' ? 'page check' : 'site audit', status: a.status, phase: a.phase, startedAt: new Date(a.startedAt).toISOString(),
    completedAt: a.completedAt ? new Date(a.completedAt).toISOString() : null, pagesCrawled: a.progress?.crawled ?? s.pages ?? 0, pagesFound: a.progress?.total ?? null,
    health: s.health ?? null, critical: s.critical ?? 0, warnings: s.warning ?? 0, notices: s.info ?? 0, newSincePrevious: s.added, fixedSincePrevious: s.fixed,
    crawlStoppedEarly: s.stop ? issueInfo(s.stop, texts).english : null, settings: a.settings, costUsd: a.costUsd || undefined, error: a.error, appUrl: link(a),
    refusal: a.status === 'refused' ? A.refusalText(a, texts) : undefined,
  }
}

export async function run_site_audit(input = {}) {
  const project = await resolveProject(input.project)
  const settings = { maxPages: input.maxPages, maxDepth: input.maxDepth, rate: input.crawlRate, includePaths: input.includePaths, excludePaths: input.excludePaths, lighthouse: input.runLighthouse, renderJavaScript: input.renderJavaScript, renderCheck: input.compareRendered, notify: input.notify }
  const a = await A.startAudit({ projectId: project.id, url: input.url ?? `https://${project.domain}`, settings })
  return { auditId: a.id, url: a.startUrl, settings: a.settings, appUrl: link(a), note: `The crawl runs in the background${a.settings.lighthouse ? `; Lighthouse costs up to $${A.lighthouseMaxUsd().toFixed(2)} when it finishes` : ''}. Poll get_audit_status, then read get_audit_issues.` }
}

export async function get_audit_status(input = {}) {
  const [a, texts] = await Promise.all([findAudit(input), issueTexts()])
  const lh = lighthouseAverages(await db.list('lighthouse', { parentId: a.id }))
  const lease = (await db.get('audit-queue', a.id))?.lease
  return { status: { ...auditView(a, texts), crawlingNow: lease?.until > Date.now() ? (lease.by === 'page' ? 'the open app' : 'the background job') : null, recent: a.status === 'running' ? a.progress?.recent?.slice(0, 5) : undefined, lighthouse: lh.checks ? lh : undefined } }
}

export async function list_site_audits(input = {}) {
  const project = await resolveProject(input.project)
  const texts = await issueTexts()
  const audits = await A.listAudits(project.id)
  return { audits: audits.slice(0, input.limit ?? 20).map((a) => auditView(a, texts)), total: audits.length }
}

export async function get_audit_issues(input = {}) {
  const [a, texts] = await Promise.all([findAudit(input), issueTexts()])
  const host = new URL(a.startUrl).hostname
  const all = (await db.list('audit-issue', { parentId: a.id })).filter((i) => (!input.severity || i.severity === input.severity) && (!input.issueType || i.type === input.issueType))
  all.sort((x, y) => SEVERITY_ORDER[x.severity] - SEVERITY_ORDER[y.severity] || x.type.localeCompare(y.type) || x.url.localeCompare(y.url))
  const byType = Map.groupBy(all, (i) => i.type)
  const summary = [...byType].map(([type, rows]) => {
    const info = issueInfo(type, texts)
    return { type, severity: info.severity, title: info.english, count: rows.length, explanation: info.explanation, how_to_fix: info.howToFix }
  })
  const p = pageOf(all, input.page, input.limit ?? 200)
  return { auditId: a.id, status: a.status, summary, issues: p.rows.map((i) => ({ type: i.type, severity: i.severity, url: i.url, detail: describeIssue(i.type, i.details, host, texts, { english: true }) })), total: p.total, page: p.page }
}

const SORTS = { url: 'url', status: 'status', words: 'wordCount', depth: 'depth', ms: 'ms', inlinks: 'inlinks', images: 'imagesMissingAlt' }

export async function get_audit_pages(input = {}) {
  const a = await findAudit(input)
  const q = input
  const has = (v) => v !== undefined && v !== null
  const rows = (await db.list('audit-page', { parentId: a.id })).filter((p) => (!q.fetchClass || p.fetchClass === q.fetchClass) && (!has(q.statusCode) || p.status === q.statusCode) && (!q.urlContains || p.url.toLowerCase().includes(q.urlContains.toLowerCase())) && (!has(q.minWords) || p.wordCount >= q.minWords) && (!has(q.maxWords) || p.wordCount <= q.maxWords) && (!has(q.minResponseMs) || p.ms >= q.minResponseMs) && (!has(q.maxResponseMs) || p.ms <= q.maxResponseMs) && (!has(q.missingAlt) || p.imagesMissingAlt > 0 === q.missingAlt) && (!has(q.indexable) || p.indexable === q.indexable))
  const key = SORTS[q.sort ?? 'url']
  const dir = q.order === 'desc' ? -1 : 1
  rows.sort((x, y) => (x[key] === null ? 1 : y[key] === null ? -1 : (x[key] > y[key] ? 1 : x[key] < y[key] ? -1 : 0) * dir))
  const p = pageOf(rows, q.page, q.limit)
  return { auditId: a.id, pages: p.rows.map((r) => ({ url: r.url, status: r.status, fetch: r.fetchClass, title: r.title?.slice(0, 70), description: r.metaDescription?.slice(0, 90), words: r.wordCount, indexable: r.indexable, depth: r.depth, inSitemap: r.inSitemap, internalLinks: r.internalLinks, inlinks: r.inlinks, ms: r.ms, redirect: r.redirectUrl ?? undefined, imagesMissingAlt: r.imagesMissingAlt || undefined })), total: p.total, page: p.page }
}

export async function get_audit_page(input = {}) {
  const [a, texts] = await Promise.all([findAudit(input), issueTexts()])
  const pages = await db.list('audit-page', { parentId: a.id })
  const page = pages.find((p) => p.url === input.url) ?? pages.find((p) => p.url.replace(/\/$/, '') === String(input.url).replace(/\/$/, ''))
  if (!page) throw new Error('That URL is not in this audit. Call get_audit_pages with urlContains to find it.')
  const host = new URL(a.startUrl).hostname
  const [issues, links] = await Promise.all([db.list('audit-issue', { parentId: a.id }), db.list('audit-link', { parentId: a.id })])
  const out = links.find((r) => r.id === page.id)
  const { links: _links, headingOrder: _order, ...data } = page
  return {
    page: data,
    issues: issues.filter((i) => i.pageId === page.id).map((i) => ({ type: i.type, severity: i.severity, detail: describeIssue(i.type, i.details, host, texts, { english: true }), how_to_fix: issueInfo(i.type, texts).howToFix })),
    linksOut: out?.links.slice(0, input.limit ?? 100).map((l) => A.readLink(out, l)),
    linkedFrom: links.filter((r) => r.links.some((l) => A.readLink(r, l).to === page.url)).map((r) => r.from).slice(0, input.limit ?? 100),
    appUrl: link(a, `/page/${page.id}`),
  }
}

export async function get_audit_links(input = {}) {
  const a = await findAudit(input)
  const [recs, pages] = await Promise.all([db.list('audit-link', { parentId: a.id }), db.list('audit-page', { parentId: a.id })])
  const q = input.urlContains?.toLowerCase()
  const keep = (l) => (!input.broken || l.status >= 400) && (input.internal ?? l.internal) === l.internal && (input.nofollow ?? l.nofollow) === l.nofollow && (!q || `${l.from} ${l.to}`.toLowerCase().includes(q))
  const { page = 1, limit = 200 } = input
  const { rows, total } = A.linkRows(recs, pages, { max: page * limit, keep })
  return { auditId: a.id, links: rows.slice((page - 1) * limit).map(({ pageId: _id, ...l }) => l), total, page }
}

export async function get_audit_lighthouse(input = {}) {
  const a = await findAudit(input)
  let costUsd = 0
  if (input.run) {
    const pages = await db.list('audit-page', { parentId: a.id })
    const targets = input.url ? pages.filter((p) => p.url === input.url) : selectSample(pages, a.startUrl)
    if (!targets.length) throw new Error(input.url ? 'That URL is not in this audit; Lighthouse tests pages the audit crawled.' : 'No page of this audit loaded well enough to test.')
    costUsd = (await A.requestLighthouse(a.id, targets.map((p) => ({ url: p.url, pageId: p.id })), input.device ? [input.device] : undefined)).cost
  } else await collectChecks({ auditId: a.id })
  const records = (await db.list('lighthouse', { parentId: a.id })).filter((r) => !input.url || r.url === input.url)
  const results = records.map((r) => ({ url: r.url, device: r.device, state: r.state, error: r.error ?? undefined, scores: r.scores, metrics: r.metrics && Object.fromEntries(['lcp', 'cls', 'inp', 'ttfb', 'tbt', 'fcp'].map((k) => [k, r.metrics[k]?.display])), issues: input.url ? r.issues?.slice(0, 15).map((i) => ({ severity: i.severity, title: i.title, category: i.category, displayValue: i.displayValue, impactMs: i.impactMs, impactBytes: i.impactBytes, items: i.items.slice(0, 5) })) : undefined }))
  const queued = records.filter((r) => r.state === 'queued').length
  return { auditId: a.id, results, averages: lighthouseAverages(records), note: queued ? `${queued} check(s) still running; ask again in a minute.` : undefined, costUsd: costUsd || undefined }
}

export async function compare_site_audits(input = {}) {
  const [a, texts] = await Promise.all([findAudit(input), issueTexts()])
  const [issues, pages] = await Promise.all([db.list('audit-issue', { parentId: a.id }), db.list('audit-page', { parentId: a.id })])
  const diff = await A.compareWithPrevious(a, issues, pages)
  if (!diff) throw new Error('This audit has no earlier audit of the same site to compare with.')
  const host = new URL(a.startUrl).hostname
  const rows = (list) => list.slice(0, input.limit ?? 100).map((i) => ({ type: i.type, title: issueInfo(i.type, texts).english, severity: i.severity, url: i.url, detail: describeIssue(i.type, i.details, host, texts, { english: true }) }))
  return { auditId: a.id, previousAuditId: diff.previous.id, previousDate: new Date(diff.previous.startedAt).toISOString(), newIssues: rows(diff.added), newTotal: diff.added.length, fixedIssues: rows(diff.fixed), fixedTotal: diff.fixed.length }
}

export async function stop_site_audit(input = {}) {
  const a = await findAudit(input)
  if (a.status !== 'running') return { auditId: a.id, status: a.status, note: 'The audit is not running.' }
  await A.stopAudit(a.id)
  return { auditId: a.id, status: 'stopping', note: 'It keeps what it crawled and finishes its checks within a minute.' }
}

export async function delete_site_audit(input = {}) {
  const a = await findAudit({ auditId: input.auditId })
  await A.deleteAudit(a.id)
  return { auditId: a.id, deleted: true }
}

/** One address now, no crawl: each redirect hop, the page's issues and a JavaScript comparison, saved as a small audit. */
export async function check_page(input = {}) {
  const project = await resolveProject(input.project)
  const target = A.toUrl(input.url)
  await A.ensureAllowed(target, true)
  const now = Date.now()
  const audit = await db.put('audit', { projectId: project.id, mode: 'page', startUrl: target, origin: new URL(target).origin, settings: A.normalizeSettings({ lighthouse: input.runLighthouse }, 'page'), status: 'running', phase: 'crawling', progress: { crawled: 0, total: 1, recent: [] }, startedAt: now, at: now, costUsd: 0 })
  const run = { id: audit.id, io: A.liveIo() }
  try {
    const throttle = createThrottle(null, { baseMs: 0 })
    const pages = []
    for (let at = target; at && pages.length < 6; ) {
      const page = await crawlPage({ url: at, depth: 0, inSitemap: false }, { io: run.io, throttle, deadline: now + 45_000 })
      if (!page) break
      pages.push(page)
      const next = page.redirectUrl
      at = next && !pages.some((p) => p.url === next) && isCrawlableUrl(next) && (await canReach(siteHosts(next))) ? next : null
    }
    if (!pages.length) throw new Error('The site kept answering 429 Too Many Requests. Try again in a few minutes.')
    const made = pages.map((p) => A.pageRecords(audit.id, p))
    const records = made.map((m) => m.record)
    await db.putMany('audit-page', records)
    await db.putMany('audit-link', made.map((m) => m.linkRecord).filter(Boolean))
    await db.putMany('audit-issue', A.issueRecords(audit.id, [...made.flatMap((m) => m.issues), ...findRedirects(records)]))
    const last = records.at(-1)
    if (run.io.render && A.okHtml(last)) await A.renderOne(run, last)
    const costUsd = input.runLighthouse && A.okHtml(last) ? (await A.requestLighthouse(audit.id, [{ url: last.url, pageId: last.id }])).cost : 0
    const issues = await db.list('audit-issue', { parentId: audit.id })
    await db.update('audit', audit.id, (x) => ({ ...x, status: 'completed', phase: 'done', completedAt: Date.now(), summary: A.summarize(records, issues), costUsd, progress: { crawled: records.length, total: records.length, recent: [] } }))
    const texts = await issueTexts()
    const host = new URL(target).hostname
    const final = (await db.get('audit-page', last.id)) ?? last
    return {
      auditId: audit.id, url: target, hops: records.map((p) => ({ url: p.url, status: p.status, ms: p.ms })),
      page: { status: final.status, fetch: final.fetchClass, title: final.title, description: final.metaDescription, h1: final.h1, canonical: final.canonical ?? final.headerCanonical, indexable: final.indexable, words: final.wordCount, internalLinks: final.internalLinks, externalLinks: final.externalLinks, imagesMissingAlt: final.imagesMissingAlt, structuredData: final.structuredData, withJavaScript: final.renderCheck, openGraph: final.isHtml ? { title: final.ogTitle, description: final.ogDescription, image: final.ogImage } : undefined, hreflang: final.hreflang },
      issues: issues.sort((x, y) => SEVERITY_ORDER[x.severity] - SEVERITY_ORDER[y.severity]).map((i) => ({ type: i.type, severity: i.severity, url: i.url, detail: describeIssue(i.type, i.details, host, texts, { english: true }), how_to_fix: issueInfo(i.type, texts).howToFix })),
      lighthouse: costUsd ? 'Queued: read it with get_audit_lighthouse and this auditId in a minute or two.' : undefined,
      appUrl: link(audit), costUsd: costUsd || undefined,
    }
  } catch (err) {
    await db.update('audit', audit.id, (x) => ({ ...x, status: 'failed', phase: 'done', error: String(err?.message ?? err).slice(0, 500), completedAt: Date.now() }))
    throw err
  }
}

/** The issue types an audit can report, with their severity (for issueType filters). */
export async function list_audit_issue_types() {
  const texts = await issueTexts()
  return { types: ISSUE_TYPES.map((type) => ({ type, severity: issueInfo(type, texts).severity, title: issueInfo(type, texts).english })), lighthouseUsdPerCheck: LIGHTHOUSE_USD }
}
