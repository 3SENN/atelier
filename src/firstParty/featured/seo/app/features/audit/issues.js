/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// OpenSEO's issue types, severities and thresholds, so reports and its skill read the same; the words live in issues.json.
import { formatNumber, lang } from '../../core/i18n.js'

/** The crawler's name in robots.txt groups and firewall rules. */
export const CRAWLER_TOKEN = 'AtelierSEO'
export const RENDERED_CRAWL_TIME_LIMIT_HOURS = 22
export const SEVERITIES = ['critical', 'warning', 'info']
export const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 }

const BY_SEVERITY = {
  critical: ['blocked-page', 'server-error', 'broken-internal-link', 'missing-title'],
  warning: ['javascript-rendering-suspected', 'rate-limited-page', 'crawl-rate-limited', 'crawl-time-limit', 'crawl-credits-exhausted', 'crawl-page-limit', 'broken-page', 'duplicate-title', 'duplicate-meta-description', 'duplicate-content', 'missing-meta-description', 'missing-h1', 'multiple-h1', 'redirect-chain', 'redirect-loop', 'canonical-conflict', 'thin-content', 'images-missing-alt', 'orphan-page', 'no-outgoing-links'],
  info: ['title-too-long', 'title-too-short', 'meta-description-too-long', 'meta-description-too-short', 'heading-order-skip', 'slow-response', 'noindex-page', 'canonicalized-page', 'deep-page'],
}
export const SEVERITY = Object.fromEntries(Object.entries(BY_SEVERITY).flatMap(([s, types]) => types.map((type) => [type, s])))
export const ISSUE_TYPES = Object.keys(SEVERITY)
export const severityOf = (type) => SEVERITY[type] ?? 'info'
// Crawl stops (crawl-*) are context for the report, not something to fix on the site.
export const isCrawlStop = (type) => type.startsWith('crawl-')

let words = null
export function issueTexts() {
  words ??= fetch(new URL('./issues.json', import.meta.url)).then((r) => r.json())
  return words
}

/** One type's words; titles and details have Dutch, explanations stay English like OpenSEO's. */
export function issueInfo(type, texts) {
  const w = texts?.types?.[type] ?? { title: type, explanation: '', howToFix: '' }
  return { type, severity: severityOf(type), ...w, title: lang === 'nl' && w.nl ? w.nl : w.title, english: w.title }
}

export const LIMITS = { titleMax: 60, titleMin: 10, descriptionMax: 160, descriptionMin: 70, thinWords: 150, slowMs: 1500, deepDepth: 5 }
const clip = (text) => (text.length > 100 ? `${text.slice(0, 100)}…` : text)

export function hasHeadingSkip(order) {
  for (let i = 1; i < order.length; i++) if (order[i] > order[i - 1] + 1) return true
  return false
}

/** The issues one page shows on its own; chains, loops and duplicates need the whole crawl. */
export function pageIssues(page) {
  const out = []
  const report = (type, details = null) => out.push({ type, details })
  const length = (kind, field, text, max, min) => {
    if (!text) report(`missing-${kind}`)
    else if (text.length > max) report(`${kind}-too-long`, { length: text.length, max, [field]: clip(text) })
    else if (text.length < min) report(`${kind}-too-short`, { length: text.length, min, [field]: text })
  }
  const status = { statusCode: page.status }
  if (page.fetchClass === 'blocked') report('blocked-page', status)
  else if (page.fetchClass === 'rate_limited') report('rate-limited-page', status)
  else if (page.fetchClass === 'error' || (page.status >= 300 && page.status < 400)) return out
  else if (page.status >= 500) report('server-error', status)
  else if (page.status >= 400) report('broken-page', status)
  if (out.length) return out
  if (page.ms > LIMITS.slowMs) report('slow-response', { responseTimeMs: page.ms })
  if (!page.isHtml) return out
  if (!page.indexable) report('noindex-page', { robotsMeta: page.robotsMeta, xRobotsTag: page.xRobotsTag })
  if (page.canonical && page.headerCanonical && page.canonical !== page.headerCanonical) report('canonical-conflict', { htmlCanonical: page.canonical, headerCanonical: page.headerCanonical })
  const canonical = page.canonical ?? page.headerCanonical
  if (canonical && canonical !== page.url) report('canonicalized-page', { canonicalUrl: canonical })
  if (page.depth >= LIMITS.deepDepth) report('deep-page', { crawlDepth: page.depth })
  // An app shell's HTML can't show what the rendered page lacks: report the gap, not thin content.
  if (page.shell) return report('javascript-rendering-suspected', { wordCount: page.wordCount }), out
  length('title', 'title', page.title ?? '', LIMITS.titleMax, LIMITS.titleMin)
  length('meta-description', 'description', page.metaDescription ?? '', LIMITS.descriptionMax, LIMITS.descriptionMin)
  if (page.h1Count === 0) report('missing-h1')
  else if (page.h1Count > 1) report('multiple-h1', { h1Count: page.h1Count })
  if (hasHeadingSkip(page.headingOrder ?? [])) report('heading-order-skip')
  if (page.indexable && page.wordCount < LIMITS.thinWords) report('thin-content', { wordCount: page.wordCount })
  if (page.imagesMissingAlt > 0) report('images-missing-alt', { imagesMissingAlt: page.imagesMissingAlt, imagesTotal: page.images })
  if (page.indexable && page.internalLinks + page.externalLinks === 0) report('no-outgoing-links')
  return out
}

const okPage = (p) => p.fetchClass === 'ok' && p.status >= 200 && p.status < 300

/** Duplicates among indexable pages that are their own canonical: the owner de-duplicated the rest. */
export function findDuplicates(pages) {
  const candidates = pages.filter((p) => okPage(p) && p.indexable && !p.shell && [undefined, null, p.url].includes(p.canonical ?? p.headerCanonical))
  const out = []
  const rules = [['duplicate-title', (p) => p.title], ['duplicate-meta-description', (p) => p.metaDescription], ['duplicate-content', (p) => (p.wordCount > 0 ? p.contentHash : null)]]
  for (const [type, keyOf] of rules) {
    for (const g of Map.groupBy(candidates.filter(keyOf), keyOf).values()) {
      if (g.length > 1) for (const p of g) out.push({ type, url: p.url, pageId: p.id, details: { groupSize: g.length, otherUrls: g.filter((o) => o !== p).slice(0, 3).map((o) => o.url) } })
    }
  }
  return out
}

/** Redirect chains (two or more hops) and loops, one issue per chain from its head. */
export function findRedirects(pages) {
  const next = new Map()
  for (const p of pages) if (p.status >= 300 && p.status < 400 && p.redirectUrl) next.set(p.url, p)
  const targets = new Set([...next.values()].map((p) => p.redirectUrl))
  const out = []
  const walked = new Set()
  const walk = (url) => {
    const hops = [url]
    walked.add(url)
    for (let at = next.get(url)?.redirectUrl; at; at = next.get(at)?.redirectUrl) {
      hops.push(at)
      if (hops.indexOf(at) < hops.length - 1) return { hops, loop: true }
      walked.add(at)
    }
    return { hops, loop: false }
  }
  for (const [url, head] of next) {
    if (targets.has(url)) continue
    const { hops, loop } = walk(url)
    if (loop) out.push({ type: 'redirect-loop', url, pageId: head.id, details: { hops } })
    else if (hops.length > 2) out.push({ type: 'redirect-chain', url, pageId: head.id, details: { hops, finalUrl: hops.at(-1) } })
  }
  // Cycles with no head (a ↔ b, a → a) are never reached above: one loop each.
  for (const [url, p] of next) if (!walked.has(url)) out.push({ type: 'redirect-loop', url, pageId: p.id, details: { hops: walk(url).hops } })
  return out
}

/**
 * Broken internal links (max, 2,000) and, after a complete crawl, orphan pages. outlinks: [{ pageId, url, targets }].
 * Links to crawled pages add to inbound, so a big crawl's links can be read a part at a time.
 */
export function findLinkIssues(pages, outlinks, { startUrl, orphanCheck, inbound = new Map(), max = 2000 }) {
  const byUrl = new Map(pages.map((p) => [p.url, p]))
  const out = []
  for (const { pageId, url, targets } of outlinks) {
    for (const target of new Set(targets)) {
      const hit = byUrl.get(target)
      if (hit && target !== url) inbound.set(target, (inbound.get(target) ?? 0) + 1)
      if (hit?.fetchClass === 'ok' && hit.status >= 400 && out.length < max) out.push({ type: 'broken-internal-link', url, pageId, key: target, details: { targetUrl: target, targetStatus: hit.status } })
    }
  }
  if (orphanCheck) {
    const redirected = new Set(pages.map((p) => p.redirectUrl))
    for (const p of pages) if (p.url !== startUrl && okPage(p) && !inbound.has(p.url) && !redirected.has(p.url)) out.push({ type: 'orphan-page', url: p.url, pageId: p.id, details: null })
  }
  return { issues: out, inbound }
}

/** Health 0–100: pages without critical issues or warnings; a page with warnings only counts half. */
export function healthScore(pageCount, issues) {
  if (!pageCount) return null
  const worst = new Map()
  for (const i of issues) if (i.pageId && !isCrawlStop(i.type)) worst.set(i.pageId, Math.min(worst.get(i.pageId) ?? 9, SEVERITY_ORDER[severityOf(i.type)]))
  let lost = 0
  for (const s of worst.values()) lost += s === 0 ? 1 : s === 1 ? 0.5 : 0
  return Math.max(0, Math.round(100 * (1 - lost / pageCount)))
}

export function countIssues(issues) {
  const bySeverity = { critical: 0, warning: 0, info: 0 }
  const byType = {}
  for (const i of issues) {
    byType[i.type] = (byType[i.type] ?? 0) + 1
    bySeverity[severityOf(i.type)]++
  }
  return { total: issues.length, bySeverity, byType }
}

/** Issue groups, worst first, then by how many pages they touch. */
export function issueGroups(byType, texts) {
  return Object.entries(byType).map(([type, count]) => ({ count, ...issueInfo(type, texts) })).sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.count - a.count)
}

/** Pages with issues, the most serious first; a crawl stop is no page's. */
export function issuesByPage(issues) {
  const pages = new Map()
  for (const i of issues) {
    if (isCrawlStop(i.type)) continue
    let p = pages.get(i.url)
    if (!p) pages.set(i.url, (p = { url: i.url, pageId: i.pageId, critical: 0, warning: 0, info: 0, types: {} }))
    p[severityOf(i.type)]++
    p.types[i.type] = (p.types[i.type] ?? 0) + 1
  }
  return [...pages.values()].sort((a, b) => b.critical - a.critical || b.warning - a.warning || b.info - a.info || a.url.localeCompare(b.url))
}

/** Text split at its http(s) addresses, the odd parts. */
export const linkParts = (text) => String(text ?? '').split(/(https?:\/\/[^\s)]+[^\s).,;:])/)

export const issueKey = (i) => `${i.type}|${i.url}|${i.details?.targetUrl ?? ''}`

/** New issues, and ones gone from pages this audit read again: a page it didn't reach isn't fixed, just unchecked. */
export function compareIssues(current, previous, crawledUrls) {
  const now = new Set(current.map(issueKey))
  const before = new Set(previous.map(issueKey))
  return {
    added: current.filter((i) => !before.has(issueKey(i)) && !isCrawlStop(i.type)),
    fixed: previous.filter((i) => !now.has(issueKey(i)) && !isCrawlStop(i.type) && crawledUrls.has(i.url)),
  }
}

/** A path when the URL is on the site's host, so lists read as a site map. */
export function displayPath(url, host) {
  try {
    const u = new URL(url)
    return `${u.hostname === host ? '' : u.hostname}${u.pathname}${u.search}`
  } catch {
    return String(url ?? '')
  }
}

/** One line for an issue on a page: the first detail template in issues.json whose values are all there. */
export function describeIssue(type, d, host = '', texts = null, { english = false } = {}) {
  const w = texts?.types?.[type]
  const value = (k) => {
    const v = d?.[k]
    if (Array.isArray(v)) return v.map((u) => displayPath(u, host)).join(k === 'hops' ? ' → ' : ', ')
    return typeof v === 'number' ? (english ? String(v) : formatNumber(v)) : /^https?:/.test(v) ? displayPath(v, host) : v
  }
  const fits = (tpl) => [...tpl.matchAll(/\{(\w+)\}/g)].every((m) => d?.[m[1]] !== null && d?.[m[1]] !== undefined)
  const tpl = ((!english && lang === 'nl' && w?.detailNl) || w?.detail || []).find(fits)
  return tpl ? tpl.replace(/\{(\w+)\}/g, (m, k) => value(k)) : null
}

// OpenSEO's "copy prompt": issues handed to an AI coding agent, in plain English from issues.json.
const SEVERITY_NAME = { critical: 'Critical', warning: 'Warning', info: 'Notice' }
const count = (x, one) => `${x.toLocaleString('en-US')} ${x === 1 ? one : `${one}s`}`

// Template lines filled from vars; a line that is only {name} of an array becomes those lines.
const fill = (lines, vars) => lines.flatMap((line) => {
  const whole = /^\{(\w+)\}$/.exec(line)?.[1]
  return Array.isArray(vars[whole]) ? vars[whole] : [line.replace(/\{(\w+)\}/g, (m, k) => String(vars[k] ?? m))]
})

function pageLines(rows, total, host, texts) {
  const lines = rows.flatMap((r) => [`- ${r.url}`, describeIssue(r.type, r.details, host, texts, { english: true })].filter(Boolean).map((l, i) => (i ? `  ${l}` : l)))
  return total > rows.length ? [...lines, `- and ${count(total - rows.length, 'more page')}`] : lines
}

export function issuePrompt({ host, pageCount }, type, rows, texts) {
  const p = texts.prompts
  const w = texts.types[type] ?? { title: type }
  return fill(p.issue, { ...w, host, severity: SEVERITY_NAME[severityOf(type)].toLowerCase(), affected: rows.length.toLocaleString('en-US'), pageCount: count(pageCount, 'page'), pages: pageLines(rows.slice(0, 1000), rows.length, host, texts), steps: p.steps }).join('\n')
}

/** Every issue type of an audit; the agent asks which severities to fix first. */
export function auditPrompt({ host, pageCount }, issues, texts) {
  const p = texts.prompts
  const byType = Map.groupBy(issues, (i) => i.type)
  const groups = issueGroups(Object.fromEntries([...byType].map(([k, v]) => [k, v.length])), texts)
  const toFix = groups.filter((g) => !isCrawlStop(g.type))
  const counts = [['critical', 'Critical'], ['warning', 'Warnings'], ['info', 'Notices']].map(([s, label]) => {
    const types = toFix.filter((g) => g.severity === s)
    return `- ${label}: ${types.length ? `${count(types.reduce((a, g) => a + g.count, 0), 'issue')} of ${count(types.length, 'type')}` : 'none'}`
  })
  const stops = groups.filter((g) => isCrawlStop(g.type)).map((g) => p.stop.replace('{reason}', g.english.replace(/^Crawl stopped early: /, '')))
  const sections = toFix.flatMap((g) => fill(p.group, { ...g, title: g.english, severity: SEVERITY_NAME[g.severity], count: count(g.count, 'page'), pages: pageLines(byType.get(g.type).slice(0, 25), g.count, host, texts) }))
  return fill(p.audit, { host, pageCount: count(pageCount, 'page'), counts, stops, steps: p.steps, groups: sections }).join('\n')
}
