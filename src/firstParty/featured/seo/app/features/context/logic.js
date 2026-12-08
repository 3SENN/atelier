/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// A project's shared memory with OpenSEO's patch ops and caps: one 'context' record per project (id = projectId), so a refused batch writes nothing.
import { bareDomain } from '../../core/dfs.js'
import * as db from '../../core/db.js'

export const SECTION_KEYS = ['business_overview', 'current_goal', 'positioning', 'writing_preferences']
export const SECTION_LABELS = { business_overview: 'Business overview', current_goal: 'Current goal', positioning: 'Positioning', writing_preferences: 'Writing preferences' }
export const KEY_PAGE_ROLES = ['money', 'hub', 'spoke', 'other']
export const PROSE_MAX = 4000
const CUSTOM = 'custom:'
const OPS = ['brandName', 'section', 'customSection', 'deleteCustomSection', 'addCompetitors', 'removeCompetitors', 'addKeyPages', 'removeKeyPages', 'removeResearchLog', 'appendResearchLog']

const day = (now, offset = 0) => new Date(now + offset * 86_400_000).toISOString().slice(0, 10)
const text = (v, max) => String(v ?? '').trim().slice(0, max)

export const emptyContext = (projectId) => ({ id: projectId, projectId, brandName: null, sections: {}, competitors: [], keyPages: [], researchLog: [] })

/** One row per page: https, no www, no fragment, a bare host without its slash. */
export function normalizeKeyPageUrl(raw) {
  const input = String(raw ?? '').trim()
  let url = null
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`)
  } catch {
    // Refused below.
  }
  if (!url || !/^https?:$/.test(url.protocol)) throw new Error(`Not a valid page address: ${input}`)
  url.protocol = 'https:'
  url.hash = ''
  url.hostname = url.hostname.replace(/^www\./, '')
  return url.pathname === '/' && !url.search ? url.href.replace(/\/$/, '') : url.href
}

export function competitorDomain(raw) {
  const d = bareDomain(raw)
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d)) throw new Error(`Not a domain: ${text(raw, 80)}`)
  return d
}

/** Cut to 1,000 characters without leaving half an emoji. */
export function shortenSummary(summary) {
  const s = text(summary)
  return s.length <= 1000 ? s : `${s.slice(0, 999).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…`
}

function listOf(value, name) {
  if (!Array.isArray(value) || !value.length) throw new Error(`${name} needs a list.`)
  if (value.length > 100) throw new Error(`${name} takes at most 100 at a time.`)
  return value
}

function prose(content) {
  const s = text(content)
  if (s.length > PROSE_MAX) throw new Error(`Sections are capped at ${PROSE_MAX} characters. Summarise instead of pasting.`)
  return s
}

/** As in OpenSEO, a field left out (undefined) keeps what the row had, and a blank one (null) clears it. */
const opt = (v, max) => (v === undefined ? undefined : text(v, max) || null)
function upsert(list, rows, key, what, stamp) {
  const have = new Set(list.map((x) => x[key]))
  if (have.size + rows.filter((r) => !have.has(r[key])).length > 100) throw new Error(`A project keeps 100 ${what}. Remove some first.`)
  for (const row of rows) {
    const at = list.findIndex((x) => x[key] === row[key])
    const next = { ...Object.fromEntries(Object.keys(row).map((k) => [k, null])), ...list[at], ...Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined)), ...stamp }
    if (at >= 0) list[at] = next
    else list.push(next)
  }
}

/** Applies patch ops in order to a copy; each is checked against the record as it grows. Pure. */
export function resolveUpdates(record, updates, author = 'user', now = Date.now()) {
  if (!Array.isArray(updates) || !updates.length) throw new Error('Send at least one change in updates.')
  if (updates.length > 50) throw new Error('Send at most 50 changes at a time.')
  const next = { ...emptyContext(record?.projectId), ...structuredClone(record ?? {}) }
  updates.forEach((op, index) => {
    try {
      const keys = Object.keys(op ?? {}).filter((k) => OPS.includes(k))
      if (keys.length !== 1) throw new Error(`Each change needs exactly one of: ${OPS.join(', ')}.`)
      apply(next, op, keys[0], { updatedAt: now, updatedBy: author }, now)
    } catch (err) {
      throw new Error(`updates[${index}] was refused (nothing in this batch was saved): ${err.message}`)
    }
  })
  return next
}

function apply(next, op, kind, stamp, now) {
  const s = next.sections
  if (kind === 'brandName') next.brandName = text(op.brandName, 120) || null
  else if (kind === 'section') {
    if (!SECTION_KEYS.includes(op.section)) throw new Error(`section must be one of ${SECTION_KEYS.join(', ')}.`)
    const content = prose(op.content)
    // Empty clears it, so it reads back as missing rather than blank.
    if (content) s[op.section] = { content, ...stamp }
    else delete s[op.section]
  } else if (kind === 'customSection') {
    const slug = text(op.customSection)
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 60) throw new Error('A custom section needs a lowercase slug such as launch-plan.')
    const key = CUSTOM + slug
    const content = prose(op.content)
    if (!content) delete s[key]
    else if (!s[key] && Object.keys(s).filter((k) => k.startsWith(CUSTOM)).length >= 20) throw new Error('A project holds 20 custom sections. Delete one first.')
    else s[key] = { title: text(op.title, 120) || s[key]?.title || null, content, ...stamp }
  } else if (kind === 'deleteCustomSection') delete s[CUSTOM + text(op.deleteCustomSection)]
  else if (kind === 'addCompetitors') {
    const rows = listOf(op.addCompetitors, kind).map((c) => ({ domain: competitorDomain(c?.domain), name: opt(c?.name, 120), notes: opt(c?.notes, 500) }))
    upsert(next.competitors, rows, 'domain', 'competitors', stamp)
  } else if (kind === 'removeCompetitors') {
    const gone = new Set(listOf(op.removeCompetitors, kind).map(bareDomain))
    next.competitors = next.competitors.filter((c) => !gone.has(c.domain))
  } else if (kind === 'addKeyPages') {
    const rows = listOf(op.addKeyPages, kind).map((p) => {
      if (p?.role != null && !KEY_PAGE_ROLES.includes(p.role)) throw new Error(`role must be one of ${KEY_PAGE_ROLES.join(', ')}.`)
      return { url: normalizeKeyPageUrl(p?.url), role: p?.role, topic: opt(p?.topic, 200), notes: opt(p?.notes, 500) }
    })
    upsert(next.keyPages, rows, 'url', 'key pages (a shortlist, not a page inventory)', stamp)
    for (const p of next.keyPages) p.role ??= 'other'
  } else if (kind === 'removeKeyPages') {
    const gone = new Set(listOf(op.removeKeyPages, kind).map(normalizeKeyPageUrl))
    next.keyPages = next.keyPages.filter((p) => !gone.has(p.url))
  } else if (kind === 'removeResearchLog') {
    const gone = new Set(listOf(op.removeResearchLog, kind).map(String))
    next.researchLog = next.researchLog.filter((e) => !gone.has(e.id))
  } else {
    const summary = shortenSummary(op.appendResearchLog?.summary)
    if (!summary) throw new Error('appendResearchLog needs a summary: what was researched and the verdict.')
    // The log answers "was this bought recently?", so old lines go.
    next.researchLog = [...next.researchLog, { id: db.newId(), entryDate: day(now), summary, createdBy: stamp.updatedBy, at: now }].filter((e) => e.entryDate >= day(now, -90))
  }
}

export async function loadContext(projectId) {
  return (await db.get('context', projectId)) ?? emptyContext(projectId)
}

/** Inside the write, so a change from the other side isn't lost. */
export async function applyContextUpdates(projectId, updates, author = 'user') {
  if (!(await db.get('context', projectId))) await db.put('context', emptyContext(projectId))
  await db.update('context', projectId, (current) => resolveUpdates(current, updates, author))
  return getContext(projectId)
}

export const logResearch = (projectId, summary, author = 'user') => applyContextUpdates(projectId, [{ appendResearchLog: { summary } }], author)

/** OpenSEO's shape. */
export function contextView(r = {}, { templates = [], logLimit = 20 } = {}) {
  const log = [...(r.researchLog ?? [])].sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
  return {
    brandName: r.brandName ?? null,
    sections: SECTION_KEYS.filter((k) => r.sections?.[k]).map((k) => ({ key: k, label: SECTION_LABELS[k], ...r.sections[k] })),
    missingSections: SECTION_KEYS.filter((k) => !r.sections?.[k]),
    customSections: Object.entries(r.sections ?? {}).filter(([k]) => k.startsWith(CUSTOM)).map(([k, v]) => ({ slug: k.slice(CUSTOM.length), ...v, title: v.title ?? null })),
    competitors: r.competitors ?? [],
    keyPages: r.keyPages ?? [],
    researchLog: log.slice(0, logLimit),
    researchLogTotal: log.length,
    reportTemplates: templates.map((x) => ({ id: x.id, name: x.name, description: x.description })),
    suggestedTopics: r.suggestedTopics ?? [],
    researchKeywords: r.researchKeywords ?? [],
  }
}

export async function getContext(projectId, { logLimit } = {}) {
  const [record, templates] = await Promise.all([loadContext(projectId), db.list('report-template', { projectId })])
  return contextView(record, { templates, logLimit })
}

/** The name AI answers are searched for. */
export const brandOf = (project, record) => record?.brandName || project?.name || project?.domain || ''

/** Fields outside the patch ops: setup's topics and keywords, the dashboard's skipped steps. */
export async function patchContext(projectId, fields) {
  return db.put('context', { ...(await loadContext(projectId)), ...fields })
}
