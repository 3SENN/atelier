/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Lighthouse through DataForSEO's task queue: a check takes a minute, so it is posted now and collected later; a report is MBs, so only OpenSEO's summary is kept.
import * as db from '../../core/db.js'
import { get as dfsGet, post as dfsPost } from '../../core/dfs.js'
import { canonicalUrlKey, detectUrlTemplate } from './crawler.js'

/** An honest upper price per check (DataForSEO bills about $0.00425). */
export const LIGHTHOUSE_USD = 0.005
const CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo']
export const SCORES = ['performance', 'accessibility', 'bestPractices', 'seo']
const GIVE_UP_MS = 30 * 60_000
const DIAGNOSTIC = new Set(['largest-contentful-paint-element', 'layout-shifts', 'diagnostics', 'metrics', 'network-requests', 'network-rtt', 'network-server-latency', 'main-thread-tasks', 'screenshot-thumbnails', 'final-screenshot', 'script-treemap-data', 'resource-summary'])
const ITEM_KEYS = ['url', 'source', 'nodeLabel', 'snippet', 'totalBytes', 'wastedBytes', 'wastedMs', 'label', 'value']
const METRICS = { fcp: 'first-contentful-paint', lcp: 'largest-contentful-paint', tbt: 'total-blocking-time', cls: 'cumulative-layout-shift', si: 'speed-index', tti: 'interactive', inp: 'interaction-to-next-paint', ttfb: 'server-response-time' }

export const toPercent = (score) => (typeof score === 'number' && !Number.isNaN(score) ? Math.round(score * 100) : null)
const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const num = (v) => (typeof v === 'number' ? v : null)

/** OpenSEO's severity for a failed Lighthouse audit: by savings first, then score. */
export function lighthouseSeverity({ score, impactMs, impactBytes }) {
  if (impactMs >= 300 || impactBytes >= 150_000 || (score !== null && score < 50)) return 'critical'
  if (impactMs >= 100 || impactBytes >= 50_000 || (score !== null && score < 90)) return 'warning'
  return 'info'
}

function compactItem(item) {
  const kept = ITEM_KEYS.filter((k) => item[k] !== null && item[k] !== undefined).map((k) => [k, item[k]])
  return JSON.stringify(Object.fromEntries(kept.length ? kept : Object.entries(item).slice(0, 6))).slice(0, 1000)
}

/** A report as { scores, metrics: { fcp, lcp, tbt, cls, si, tti, inp, ttfb }, issues (failed audits, largest savings first) }. */
export function parseLighthouse(result) {
  const categories = isRecord(result?.categories) ? result.categories : {}
  const audits = isRecord(result?.audits) ? result.audits : {}
  const issues = []
  for (const category of CATEGORIES) {
    for (const ref of categories[category]?.auditRefs ?? []) {
      const a = audits[ref?.id]
      const score = toPercent(a?.score)
      if (!a || DIAGNOSTIC.has(ref.id) || score === null || score >= 90 || ['numeric', 'notApplicable', 'informative', 'manual', 'error'].includes(a.scoreDisplayMode)) continue
      const impactMs = num(a.details?.overallSavingsMs)
      const impactBytes = num(a.details?.overallSavingsBytes)
      const raw = a.details?.items
      const items = (Array.isArray(raw) ? raw : [raw]).filter(isRecord).slice(0, 10).map(compactItem)
      issues.push({ category, key: ref.id, title: String(a.title ?? ref.id), description: String(a.description ?? ''), score, displayValue: a.displayValue ?? null, impactMs, impactBytes, severity: lighthouseSeverity({ score, impactMs, impactBytes }), items })
    }
  }
  const weight = (x) => (x.impactMs ?? 0) * 1000 + (x.impactBytes ?? 0)
  issues.sort((x, y) => weight(y) - weight(x) || (x.score ?? 100) - (y.score ?? 100))
  const scores = Object.fromEntries(CATEGORIES.map((c, i) => [SCORES[i], toPercent(categories[c]?.score)]))
  if (Object.values(scores).every((v) => v === null)) throw new Error('Lighthouse returned no scores for this page.')
  const metrics = Object.fromEntries(Object.entries(METRICS).map(([k, id]) => [k, { score: toPercent(audits[id]?.score), display: audits[id]?.displayValue ?? null, value: num(audits[id]?.numericValue) }]))
  return { scores, metrics, issues, finalUrl: result?.finalUrl ?? null, version: result?.lighthouseVersion ?? null }
}

/** Lighthouse bands: 90 and up is good, 50–89 needs work, below 50 is poor. */
export const scoreBand = (s) => (typeof s !== 'number' ? null : s >= 90 ? 'good' : s >= 50 ? 'fair' : 'poor')

/** The pages to test: the start page and one per URL pattern, ten at most, from pages that loaded. */
export function selectSample(pages, startUrl, max = 10) {
  const valid = pages.filter((p) => p.status >= 200 && p.status < 300 && p.fetchClass === 'ok' && p.isHtml)
  const key = (u) => canonicalUrlKey(u).replace(/(?<=[^/])\/(?=$|\?)/, '')
  const picked = new Map()
  for (const p of [...valid.filter((v) => key(v.url) === key(startUrl)).slice(0, 1), ...valid]) {
    const template = detectUrlTemplate(new URL(p.url).pathname)
    if (picked.size < max && !picked.has(template)) picked.set(template, p)
  }
  return [...picked.values()]
}

/** Posts checks for targets [{ url, pageId }] on each device: { records, cost }. */
export async function postChecks({ auditId, projectId, targets, devices = ['mobile', 'desktop'] }) {
  const jobs = targets.flatMap((t) => devices.map((device) => ({ ...t, device })))
  const out = []
  let cost = 0
  for (let i = 0; i < jobs.length; i += 100) {
    const batch = jobs.slice(i, i + 100)
    const tasks = batch.map((j) => ({ url: j.url, for_mobile: j.device === 'mobile', categories: ['performance', 'accessibility', 'best_practices', 'seo'], tag: `${auditId}:${j.device}` }))
    const posted = await dfsPost('on_page/lighthouse/task_post', tasks, { feature: 'audit', projectId, allowFailed: true })
    cost += posted.cost
    posted.tasks.forEach((task, k) => {
      const ok = task?.id && [20000, 20100].includes(task.status_code)
      out.push({ parentId: auditId, projectId, pageId: batch[k].pageId ?? null, url: batch[k].url, device: batch[k].device, state: ok ? 'queued' : 'failed', taskId: ok ? task.id : null, postedAt: Date.now(), error: ok ? null : String(task?.status_message ?? 'DataForSEO did not take the check.'), at: Date.now() })
    })
  }
  return { records: await db.putMany('lighthouse', out), cost }
}

// A report is often over atelier.fetch's usual 5 MB, so the tool host asks for room up to its 16 MB most.
const REPORT_BYTES = 16 * 1024 * 1024

/** Collects finished checks (free), each at most every 30 s; a report past 16 MB waits a day at most for the open app (big), which has no limit. */
export async function collectChecks({ auditId, deadline = Infinity, big = false } = {}) {
  const queued = await db.list('lighthouse', { parentId: auditId, filter: (r) => r.state === 'queued' })
  let done = 0
  let waiting = 0
  const save = (r, patch) => db.put('lighthouse', { ...r, ...patch })
  for (const r of queued) {
    const age = Date.now() - r.postedAt
    if (Date.now() >= deadline || Date.now() - (r.checkedAt ?? r.postedAt) < 30_000 || (r.tooLarge && !big)) {
      waiting++
      continue
    }
    try {
      const task = (await dfsGet(`on_page/lighthouse/task_get/json/${r.taskId}`, { feature: 'audit', projectId: r.projectId, maxBytes: REPORT_BYTES })).tasks[0]
      if (task?.status_code === 20000 && task.result?.[0]) {
        await save(r, { ...parseLighthouse(task.result[0]), state: 'done', error: null })
        done++
      } else if (age > GIVE_UP_MS) await save(r, { state: 'failed', error: 'Lighthouse did not finish within 30 minutes.' })
      else waiting += Boolean(await save(r, { checkedAt: Date.now() }))
    } catch (err) {
      const message = String(err?.message ?? err).slice(0, 300)
      const tooLarge = /larger than/i.test(message) && age < 24 * 3600_000
      if (!tooLarge && ((err?.code && !err.retry) || age > GIVE_UP_MS)) await save(r, { state: 'failed', error: message })
      else waiting += Boolean(await save(r, { checkedAt: Date.now(), tooLarge }))
    }
  }
  return { done, waiting }
}

export function lighthouseAverages(records) {
  const ok = records.filter((r) => r.state === 'done')
  const avg = (k) => {
    const v = ok.map((r) => r.scores?.[k]).filter((x) => typeof x === 'number')
    return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null
  }
  return { checks: records.length, done: ok.length, queued: records.filter((r) => r.state === 'queued').length, ...Object.fromEntries(SCORES.map((k) => [k, avg(k)])) }
}
