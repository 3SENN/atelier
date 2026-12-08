/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Projects beyond core/projects.js: checks, backup, spending, overviews, and OpenSEO's website setup (drafted by the person's model, saved only where missing).
import * as db from '../../core/db.js'
import { bareDomain, pageUrl, post } from '../../core/dfs.js'
import { t, wordsFor } from '../../core/i18n.js'
import { country, languageLabel } from '../../core/markets.js'
import { askForSite, canReach, siteFetch, siteHosts } from '../../core/net.js'
import { CHILD_KINDS, createProject, findProject, listProjects, PROJECT_KINDS } from '../../core/projects.js'
import { applyContextUpdates, competitorDomain, loadContext, patchContext, PROSE_MAX } from '../context/logic.js'

await wordsFor(import.meta.url)

// Labs competitors_domain at 20 rows: $0.012 a task + $0.00012 a row (OpenSEO's pricing.ts).
export const COMPETITOR_LOOKUP_USD = 0.015
const FEATURES = { keywords: 'Keyword research', rank: 'Rank tracking', audit: 'Site audit', ai: 'AI visibility', local: 'Local SEO', domain: 'Domain overview', backlinks: 'Backlinks', projects: 'Project setup' }
export const featureLabel = (f) => t(FEATURES[f] ?? 'Other')
export const marketLabel = (locationCode, languageCode) => `${country(locationCode)?.label ?? locationCode} · ${languageLabel(languageCode)}`
export const projectView = (p) => ({ id: p.id, name: p.name, domain: p.domain, locationCode: p.locationCode, languageCode: p.languageCode, market: marketLabel(p.locationCode, p.languageCode) })

/** The project a service call names (an id, a name or a domain), else the one used last. */
export async function resolveProject(ref) {
  const found = ref ? await findProject(ref) : (await listProjects())[0]
  if (found) return found
  throw new Error(ref ? `No project matches “${String(ref).slice(0, 80)}”. Call list_projects to see them.` : 'There is no SEO project yet. Ask the person for their website, then call create_project.')
}

export async function createProjectChecked({ name, domain, locationCode, languageCode }) {
  const label = String(name ?? '').trim()
  if (label.length > 120) throw new Error(t('A project name is at most 120 characters.'))
  const site = bareDomain(domain)
  const twin = site && (await listProjects()).find((p) => p.domain === site)
  if (twin) throw new Error(t('There is already a project for {site}: “{name}”. Open that one instead.', { site, name: twin.name }))
  if (languageCode && !locationCode) throw new Error(t('Pick a country with the language.'))
  return createProject({ name: label, domain: site, locationCode, languageCode })
}

/** One project in the backup format that Settings › Restore reads. */
export async function exportProject(projectId) {
  const records = [await db.get('project', projectId)]
  for (const kind of PROJECT_KINDS) {
    for (const row of await db.list(kind, { projectId })) {
      records.push(row)
      for (const child of CHILD_KINDS) records.push(...(await db.list(child, { parentId: row.id })))
    }
  }
  const ledger = (await db.ledgerSince(0)).filter((l) => l.projectId === projectId)
  return { format: 'atelier-seo-backup', version: 1, at: Date.now(), project: projectId, records, ledger }
}

/** This month's ledger, for one project or all: the total and sums by feature and by project. */
export async function spending(projectId) {
  const now = new Date()
  const lines = (await db.ledgerSince(new Date(now.getFullYear(), now.getMonth(), 1).getTime())).filter((l) => !projectId || l.projectId === projectId)
  const sum = (key) => lines.reduce((m, l) => m.set(l[key], (m.get(l[key]) ?? 0) + (l.cost ?? 0)), new Map())
  return { total: lines.reduce((n, l) => n + (l.cost ?? 0), 0), byFeature: sum('feature'), byProject: sum('projectId') }
}

/** Each area's overview(): IndexedDB only, so the dashboard and the new tab card never spend money. */
export async function overviews(projectId, areas) {
  const all = await Promise.all(areas.map((area) => import(`../${area}/logic.js`).then((m) => m.overview?.(projectId)).then((o) => o && { ...o, area }, () => null)))
  return all.filter(Boolean)
}

const WORTH = /\b(about|over|over-ons|ueber-uns|a-propos|company|pricing|prices|prijzen|tarieven|plans|services?|diensten|products?|producten|solutions?|features|shop|collections?|what-we-do|work|cases?|customers|klanten|menu)\b/i
const SKIP = /\b(login|log-in|signin|sign-in|register|account|cart|checkout|privacy|cookie|terms|voorwaarden|legal|wp-|feed|tag|author|search)\b|\.(pdf|jpe?g|png|gif|zip|xml)$/i

/** Up to `max` pages worth reading after the homepage (about, pricing, services, products). */
export function pickPages(links, max = 4) {
  const seen = new Set()
  const scored = []
  for (const l of links) {
    const u = new URL(l.url)
    const path = u.pathname.replace(/\/+$/, '') || '/'
    if (path === '/' || seen.has(path) || SKIP.test(path)) continue
    seen.add(path)
    const score = (WORTH.test(path) ? 3 : 0) + (WORTH.test(l.anchor ?? '') ? 2 : 0) - path.split('/').filter(Boolean).length
    if (score > -2) scored.push({ url: `${u.origin}${path}`, score })
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, max).map((s) => s.url)
}

async function readPage(url) {
  try {
    const res = await siteFetch(url, { follow: true, timeout: 15_000 })
    const type = Object.entries(res.headers).find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? 'text/html'
    if (res.status !== 200 || !/html/i.test(type)) return null
    // The crawler loads only here, so the tab card and the services stay light.
    const { analyzeHtml, defaultIo } = await import('../audit/crawler.js')
    const a = analyzeHtml(String(res.body).slice(0, 2_000_000), res.url || url, defaultIo().parse)
    const links = a.links.filter((l) => l.internal)
    const menu = [...new Set(links.map((l) => l.anchor).filter((x) => x && x.length < 40))].slice(0, 30)
    return { url: res.url || url, title: a.title.slice(0, 200), description: (a.metaDescription || a.og.description || '').slice(0, 400), h1: a.h1s.slice(0, 5), menu, text: a.bodyText.slice(0, 2500), links }
  } catch {
    return null
  }
}

/** Sites ranking for the same keywords on Google, as evidence for competitors. Paid, cached a week. */
export async function googleCompetitors(project) {
  const { tasks, cost } = await post('dataforseo_labs/google/competitors_domain/live', [{ target: project.domain, location_code: project.locationCode, language_code: project.languageCode, limit: 20, exclude_top_domains: true }], { feature: 'projects', projectId: project.id, cacheMs: 7 * 86_400_000 })
  const candidates = (tasks[0]?.result?.[0]?.items ?? []).map((i) => ({ domain: bareDomain(i.domain), sharedKeywords: i.intersections ?? null })).filter((c) => c.domain && c.domain !== project.domain)
  return { candidates, costUsd: cost }
}

/** A draft setup from the website; nothing is saved. A service call can't ask for the site, so it says what to do instead. */
export async function researchWebsite(project, { ask = false, google = false, onStep } = {}) {
  const site = project.domain
  const record = await loadContext(project.id)
  if (!(await canReach(siteHosts(site))) && !(ask && (await askForSite(site)))) {
    throw new Error(ask ? t('Atelier needs your OK to read {site}. Try again and choose Allow.', { site }) : `The SEO app may not read ${site} yet. Ask the person to open the SEO app, go to Project settings › Set up from your website, and allow reading the site; then try again.`)
  }
  onStep?.('read')
  const home = await readPage(pageUrl(site))
  if (!home) throw new Error(t('We couldn’t read this website. Check the address and try again.'))
  const more = await Promise.all(pickPages(home.links).map(readPage))
  const pages = [home, ...more.filter(Boolean)].map(({ links: _links, ...p }) => p)
  let found = { candidates: [], costUsd: 0 }
  if (google && !record.competitors?.length) {
    onStep?.('google')
    found = await googleCompetitors(project)
  }
  onStep?.('write')
  const ai = globalThis.atelier?.ai
  if (!ai?.json) throw new Error(t('Atelier has no model for the SEO pack. Set one up in Atelier’s settings and try again.'))
  const { system, schema } = await (await fetch(new URL('./research.json', import.meta.url))).json()
  const facts = { domain: site, market: marketLabel(project.locationCode, project.languageCode), savedOverview: record.sections?.business_overview?.content?.slice(0, 1500) ?? null, savedCompetitors: record.competitors?.map((c) => c.domain) ?? [], googleCandidates: found.candidates, pages }
  const out = await ai.json(JSON.stringify(facts), { schema, system: system.join('\n'), tier: 'smart', maxTokens: 6000 })
  return draftFrom(out, { project, record, pages, ...found })
}

/** A model's answer made safe: trimmed, capped, deduplicated, never the project's own domain. */
export function draftFrom(out, { project, record = {}, pages = [], candidates = [], costUsd = 0 }) {
  const fromGoogle = new Set(candidates.map((c) => c.domain))
  const competitors = []
  for (const c of [].concat(out?.competitors ?? [])) {
    let domain
    try {
      domain = competitorDomain(c?.domain)
    } catch {
      continue
    }
    if (domain === project.domain || competitors.some((x) => x.domain === domain)) continue
    competitors.push({ name: String(c.name ?? '').trim().slice(0, 120) || domain, domain, notes: String(c.notes ?? '').trim().slice(0, 500), source: fromGoogle.has(domain) ? 'google' : 'guess' })
  }
  const names = new Set()
  const topics = []
  for (const tp of [].concat(out?.topics ?? [])) {
    const name = String(tp?.name ?? '').trim().split(/\s+/).slice(0, 5).join(' ').slice(0, 120)
    const prompts = [...new Set([].concat(tp?.prompts ?? []).map((p) => String(p).trim().slice(0, 500)).filter(Boolean))].slice(0, 5)
    if (!name || names.has(name.toLowerCase()) || !prompts.length) continue
    names.add(name.toLowerCase())
    topics.push({ name, prompts })
  }
  const keywords = [...new Set([].concat(out?.keywords ?? []).map((k) => String(k).trim().toLowerCase()).filter((k) => k && k.length <= 100 && k.split(/\s+/).length <= 5 && !names.has(k)))]
  const saved = record.sections?.business_overview?.content
  return {
    name: record.brandName || String(out?.name ?? '').trim().slice(0, 120) || project.name,
    domain: project.domain,
    overview: saved ?? String(out?.overview ?? '').trim().slice(0, PROSE_MAX),
    keepOverview: Boolean(saved),
    competitors: record.competitors?.length ? [] : competitors.slice(0, 5),
    keepCompetitors: Boolean(record.competitors?.length),
    suggestedTopics: record.suggestedTopics?.length ? [] : topics.slice(0, 5),
    suggestedKeywords: record.researchKeywords?.length ? [] : keywords.slice(0, 15),
    pagesRead: pages.map((p) => p.url),
    costUsd,
  }
}

/** Saves a reviewed setup, filling only what is missing (OpenSEO's rule). Tracks nothing: topics wait in the context for AI visibility. */
export async function saveWebsiteSetup(projectId, draft, author = 'user') {
  const project = await db.get('project', projectId)
  if (!project) throw new Error(t('That project is gone.'))
  const record = await loadContext(projectId)
  const ops = []
  const kept = []
  const name = String(draft.name ?? '').trim()
  if (name && name !== record.brandName) ops.push({ brandName: name })
  const overview = String(draft.overview ?? '').trim()
  if (overview && record.sections?.business_overview) kept.push('overview')
  else if (overview) ops.push({ section: 'business_overview', content: overview.slice(0, PROSE_MAX) })
  const competitors = (draft.competitors ?? []).filter((c) => c?.domain)
  if (competitors.length && record.competitors?.length) kept.push('competitors')
  else if (competitors.length) {
    if (competitors.some((c) => competitorDomain(c.domain) === project.domain)) throw new Error(t('Your own website can’t be a competitor.'))
    ops.push({ addCompetitors: competitors.map(({ domain, name: n, notes }) => ({ domain, name: n || undefined, notes: notes || undefined })) })
  }
  if (ops.length) await applyContextUpdates(projectId, ops, author)
  const fields = {}
  for (const [from, to, max] of [['suggestedTopics', 'suggestedTopics', 5], ['suggestedKeywords', 'researchKeywords', 15]]) {
    if (!draft[from]?.length) continue
    if (record[to]?.length) kept.push(to === 'researchKeywords' ? 'keywords' : 'topics')
    else fields[to] = draft[from].slice(0, max)
  }
  if (Object.keys(fields).length) await patchContext(projectId, fields)
  return { project, kept }
}
