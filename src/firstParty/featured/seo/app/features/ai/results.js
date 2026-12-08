/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// What a check's answers add up to, without a DOM or a database, so the app and the companion count alike.
// Rules from OpenSEO's aiVisibilityResults.ts and aiVisibilityTrend.ts (MIT).
import { toCsv } from '../../core/table.js'
import { ENGINES, brandLabel, markdownToText, ownedDomain } from './match.js'

export const pct = (n, of) => (of ? Math.round((n / of) * 100) : null)
const ownOf = (row) => row.brands.find((b) => b.own) ?? null

/** One answer as a results row. */
export function rowOf(a) {
  return { id: a.id, runId: a.parentId, promptId: a.promptId, prompt: a.prompt, topic: a.topic, branded: Boolean(a.branded), engine: a.engine, status: a.status, answerStatus: a.status !== 'completed' ? null : a.markdown ? 'answered' : 'no_answer', collectedAt: a.collectedAt ?? null, error: a.status === 'failed' ? a.error || 'Collection failed.' : null, citationCount: a.citations?.length ?? 0, brands: a.brands ?? [] }
}

/** What one answer did for your brand. */
export function markOf(row) {
  if (!row) return 'none'
  if (row.status !== 'completed') return row.status
  if (row.answerStatus === 'no_answer') return 'no-answer'
  const own = ownOf(row)
  return own?.mentioned ? (own.cited ? 'mentioned-cited' : 'mentioned') : own?.cited ? 'cited' : 'absent'
}

/** Per brand over answered collections: answers, mentions, citations, and where it is named among tracked brands. */
export function summarizeBrands(rows) {
  const out = new Map()
  for (const row of rows.filter((r) => r.answerStatus === 'answered')) {
    const order = row.brands.filter((b) => Number.isFinite(b.firstMention)).sort((a, b) => a.firstMention - b.firstMention).map((b) => b.domain)
    for (const b of row.brands) {
      const s = out.get(b.domain) ?? { name: b.name || b.domain, domain: b.domain, own: Boolean(b.own), answers: 0, mentions: 0, citations: 0, positionTotal: 0, positionCount: 0 }
      s.answers++
      s.mentions += b.mentioned ? 1 : 0
      s.citations += b.cited ? 1 : 0
      if (order.includes(b.domain)) s.positionTotal += order.indexOf(b.domain) + 1, s.positionCount++
      out.set(b.domain, s)
    }
  }
  return [...out.values()].sort((a, b) => Number(b.own) - Number(a.own) || a.name.localeCompare(b.name))
}

export function coverage(rows) {
  const n = (f) => rows.filter(f).length
  return { expected: rows.length, completed: n((r) => r.answerStatus === 'answered'), noAnswer: n((r) => r.answerStatus === 'no_answer'), failed: n((r) => r.status === 'failed'), pending: n((r) => r.status === 'pending') }
}

/** Rows in scope; competitorGap keeps answers that name or cite a competitor but not you. */
export function filterRows(rows, { topic = null, engines = null, promptId = null, branded = 'neutral', competitorGap = false } = {}) {
  return rows.filter((r) => {
    if ((topic && r.topic !== topic) || (engines && !engines.includes(r.engine)) || (promptId && r.promptId !== promptId)) return false
    if ((branded === 'neutral' && r.branded) || (branded === 'branded' && !r.branded)) return false
    const own = ownOf(r)
    return !competitorGap || Boolean(own && !own.mentioned && !own.cited && r.brands.some((b) => !b.own && (b.mentioned || b.cited)))
  })
}

/** Brands by mentions on neutral prompts (prompts naming you don't inflate your share), with the mention total. */
export function brandShares(rows) {
  const summaries = summarizeBrands(rows.filter((r) => !r.branded)).sort((a, b) => b.mentions - a.mentions || Number(b.own) - Number(a.own))
  return { summaries, total: summaries.reduce((n, b) => n + b.mentions, 0) }
}

/** Your share of all tracked brands' mentions: { share, rank, brands }, or null. */
export function shareOfVoice(rows) {
  const { summaries, total } = brandShares(rows)
  const at = summaries.findIndex((b) => b.own)
  return at < 0 || !total ? null : { share: pct(summaries[at].mentions, total), rank: at + 1, brands: summaries.length }
}

/** Per prompt: its answer per engine, your mention rate, and the competitors named. */
export function promptRows(prompts, rows) {
  return prompts.map((p) => {
    const rs = rows.filter((r) => r.promptId === p.id)
    const answered = rs.filter((r) => r.answerStatus === 'answered')
    const named = new Map()
    for (const r of answered) for (const b of r.brands) if (!b.own && b.mentioned) named.set(b.domain, { name: b.name || b.domain, count: (named.get(b.domain)?.count ?? 0) + 1 })
    return { ...p, branded: rs.some((r) => r.branded), byEngine: Object.fromEntries(rs.map((r) => [r.engine, r])), mentionRate: pct(answered.filter((r) => ownOf(r)?.mentioned).length, answered.length), citationRate: pct(answered.filter((r) => ownOf(r)?.cited).length, answered.length), competitors: [...named.values()].sort((a, b) => b.count - a.count) }
  })
}

/** Cited pages (or sites), most cited first: owner (you, a competitor, other), answers, prompts, engines, up to 20 answer ids. */
export function sourceRows(rows, citations, { groupBy = 'url', ownership = 'all' } = {}) {
  const groups = new Map()
  for (const row of rows.filter((r) => r.answerStatus === 'answered')) {
    for (const c of citations.get(row.id) ?? []) {
      const owner = ownedDomain(c.domain, ownOf(row)?.domain) ? 'own' : row.brands.some((b) => !b.own && ownedDomain(c.domain, b.domain)) ? 'competitor' : 'other'
      if (ownership !== 'all' && ownership !== owner) continue
      const key = groupBy === 'domain' ? c.domain.replace(/^www\./, '') : c.url
      const g = groups.get(key) ?? { key, url: groupBy === 'url' ? c.url : null, domain: c.domain, title: groupBy === 'url' ? c.title : null, ownership: owner, answers: new Set(), prompts: new Set(), engines: {} }
      g.answers.add(row.id)
      g.prompts.add(row.promptId)
      g.engines[row.engine] = (g.engines[row.engine] ?? 0) + 1
      groups.set(key, g)
    }
  }
  return [...groups.values()]
    .map(({ answers, prompts, engines, ...g }) => ({ ...g, answerCount: answers.size, promptCount: prompts.size, engines: Object.entries(engines).map(([engine, answerCount]) => ({ engine, answerCount })), observationIds: [...answers].slice(0, 20) }))
    .sort((a, b) => b.answerCount - a.answerCount || a.key.localeCompare(b.key))
}

// Review, social, reference and publishing sites AI answers often cite: sources, not competitors (OpenSEO's list).
const PLATFORMS = new Set('reddit.com youtube.com wikipedia.org en.wikipedia.org quora.com medium.com linkedin.com x.com twitter.com facebook.com instagram.com tiktok.com github.com stackoverflow.com producthunt.com g2.com capterra.com trustpilot.com trustradius.com getapp.com softwareadvice.com gartner.com forbes.com techradar.com zapier.com google.com support.google.com'.split(' '))
const bare = (domain) => String(domain ?? '').replace(/^www\./, '')

/** The other sites a check's answers cite most, without tracked brands and platforms: competitors worth suggesting. */
export function suggestedCompetitors(rows, citations, brands, n = 5) {
  const hide = new Set([...PLATFORMS, ...brands.map((b) => bare(b.domain))])
  return sourceRows(rows, citations, { groupBy: 'domain', ownership: 'other' }).filter((r) => !hide.has(bare(r.domain))).slice(0, n)
}

// ---- runs ----

/** Compact answers for trends: [promptId, engine, state (1 answered, 0 no answer, -1 failed, -2 pending), mentioned, cited, branded]. */
export const runCells = (answers) => answers.map((a) => {
  const own = (a.brands ?? []).find((b) => b.own)
  return [a.promptId, a.engine, a.status === 'completed' ? (a.markdown ? 1 : 0) : a.status === 'failed' ? -1 : -2, own?.mentioned ? 1 : 0, own?.cited ? 1 : 0, a.branded ? 1 : 0]
})

export function runTally(answers) {
  const n = (f) => answers.filter(f).length
  return { expected: answers.length, completed: n((a) => a.status === 'completed'), failed: n((a) => a.status === 'failed'), pending: n((a) => a.status === 'pending') }
}

// ---- the trend ----

const mean = (vs) => (vs.length ? vs.reduce((n, v) => n + v, 0) / vs.length : null)
const r1 = (v) => (v === null ? null : Math.round(v * 10) / 10)

/** Mean of per-cell rates over cells collected in both periods (all current cells when none match). */
function metric(now, before, i) {
  const rates = (cells) => new Map([...cells].map(([k, c]) => [k, (c[i] / c.n) * 100]))
  const a = rates(now)
  const b = rates(before)
  const matched = [...a.keys()].filter((k) => b.has(k))
  const cur = mean(matched.length ? matched.map((k) => a.get(k)) : [...a.values()])
  const prev = mean(matched.map((k) => b.get(k)))
  return { current: r1(cur), previous: r1(prev), change: cur !== null && prev !== null ? r1(cur - prev) : null, matchedCells: matched.length }
}

/** The latest `days` against the `days` before, per prompt-engine-market-brand cell on neutral prompts; a change needs 90% coverage in both. */
export function trend(runs, { days = 28, now = Date.now() } = {}) {
  const split = now - days * 86_400_000
  const start = split - days * 86_400_000
  const period = () => ({ cells: new Map(), cov: { runs: 0, expected: 0, answered: 0 } })
  const cur = period()
  const prev = period()
  const points = []
  for (const run of runs.filter((r) => Array.isArray(r.cells) && r.at > start && r.at <= now).sort((a, b) => a.at - b.at)) {
    const p = run.at > split ? cur : prev
    const own = (run.brands ?? []).find((b) => b.own) ?? {}
    const cells = run.cells.filter((c) => !c[5])
    const answered = cells.filter((c) => c[2] === 1)
    p.cov.runs++
    p.cov.expected += cells.length
    p.cov.answered += answered.length
    for (const c of answered) {
      const key = [c[0], c[1], run.locationCode, run.languageCode, brandLabel(own), own.domain].join('|')
      const s = p.cells.get(key) ?? { engine: c[1], n: 0, 3: 0, 4: 0 }
      s.n++
      s[3] += c[3]
      s[4] += c[4]
      p.cells.set(key, s)
    }
    points.push({ runId: run.id, createdAt: run.at, mentionRate: pct(answered.filter((c) => c[3]).length, answered.length), citationRate: pct(answered.filter((c) => c[4]).length, answered.length), answered: answered.length, expected: cells.length })
  }
  const m = metric(cur.cells, prev.cells, 3)
  const full = (p) => p.cov.expected > 0 && p.cov.answered / p.cov.expected >= 0.9
  const comparison = !cur.cov.runs ? 'no_data' : !prev.cov.runs ? 'no_previous' : !m.matchedCells ? 'scope_changed' : full(cur) && full(prev) ? 'comparable' : 'incomplete'
  const shown = (x) => ({ ...x, change: comparison === 'comparable' ? x.change : null })
  const only = (cells, e) => new Map([...cells].filter(([, s]) => s.engine === e))
  const engines = new Set([...cur.cells.values(), ...prev.cells.values()].map((s) => s.engine))
  return {
    days,
    comparison,
    current: { start: new Date(split).toISOString(), coverage: cur.cov },
    previous: { start: new Date(start).toISOString(), coverage: prev.cov },
    mentions: shown(m),
    citations: shown(metric(cur.cells, prev.cells, 4)),
    engines: ENGINES.filter((e) => engines.has(e)).map((engine) => ({ engine, mentions: shown(metric(only(cur.cells, engine), only(prev.cells, engine), 3)), citations: shown(metric(only(cur.cells, engine), only(prev.cells, engine), 4)) })),
    runs: points,
  }
}

// ---- export ----

const yes = (v) => (v ? 'yes' : 'no')
const mine = (a) => (a.brands ?? []).find((b) => b.own) ?? {}
const COLUMNS = [
  ['run_id', (a) => a.parentId], ['observation_id', (a) => a.id], ['prompt', (a) => a.prompt], ['topic', (a) => a.topic], ['branded', (a) => yes(a.branded)], ['engine', (a) => a.engine], ['status', (a) => a.status],
  ['collected_at', (a) => (a.collectedAt ? new Date(a.collectedAt).toISOString() : '')], ['brand_mentioned', (a) => yes(mine(a).mentioned)], ['site_cited', (a) => yes(mine(a).cited)],
  ['brands_mentioned', (a) => (a.brands ?? []).filter((b) => b.mentioned).map((b) => b.name || b.domain).join('; ')], ['citation_urls', (a) => (a.citations ?? []).map((c) => c.url).join('; ')], ['answer', (a) => (a.markdown ? markdownToText(a.markdown) : '')],
].map(([label, value]) => ({ label, value }))

/** A run's answers in full as CSV. */
export const exportCsv = (answers) => toCsv(COLUMNS, answers)
/** A run's answers in full for JSON, as the page and the service both export them. */
export const answersJson = (answers) => answers.map((a) => ({ ...rowOf(a), answerMarkdown: a.markdown ?? null, sources: a.citations ?? [] }))
