/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Projects: a site and the market it competes in. Every other record hangs
// off a project (projectId), so removing a project removes its research,
// trackers, audits, prompts and reports with it. Used by pages and service
// modules alike; no DOM.
import { bareDomain } from './dfs.js'
import * as db from './db.js'
import { country, defaultMarket } from './markets.js'

/** Every kind that belongs to a project, for removing one cleanly. Features list theirs here. */
export const PROJECT_KINDS = new Set(['context', 'saved-keyword', 'research', 'tracker', 'audit', 'prompt', 'topic', 'ai-tracker', 'ai-run', 'ai-lookup', 'report', 'report-template', 'local-scan', 'business', 'google-binding', 'indexnow', 'competitor-scan', 'note'])

/** Kinds that hang under a parent record rather than a project; removed with their parent's project. */
export const CHILD_KINDS = new Set(['tracker-keyword', 'audit-queue', 'rank-check', 'rank-result', 'audit-page', 'audit-issue', 'audit-link', 'lighthouse', 'ai-answer', 'local-point', 'review'])

/** The projects, opened last first; archived ones (OpenSEO) only with { archived: true }. */
export async function listProjects({ archived = false } = {}) {
  const all = (await db.list('project')).filter((p) => !p.archivedAt === !archived)
  return all.sort((a, b) => (b.openedAt ?? b.createdAt ?? 0) - (a.openedAt ?? a.createdAt ?? 0))
}

/** Archives a project, or restores it with false. Archived, it leaves the picker, lists and tools, and background work skips it (db.list). */
export const setArchived = (id, on = true) => db.update('project', id, (p) => ({ ...p, archivedAt: on ? Date.now() : null }))

export function getProject(id) {
  return db.get('project', id)
}

/** A new project: { name?, domain, locationCode?, languageCode? }. */
export async function createProject({ name, domain, locationCode, languageCode }) {
  const site = bareDomain(domain)
  if (!site || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(site)) throw new Error('Enter a domain such as example.com.')
  const market = defaultMarket()
  const loc = country(locationCode) ? Number(locationCode) : market.locationCode
  return db.put('project', {
    name: String(name ?? '').trim() || site,
    domain: site,
    locationCode: loc,
    languageCode: languageCode || country(loc)?.languageCode || market.languageCode,
    openedAt: Date.now(),
  })
}

/** Changes a project's name, domain or market. */
export async function updateProject(id, changes) {
  const next = { ...changes }
  if (next.domain !== undefined) {
    next.domain = bareDomain(next.domain)
    if (!next.domain) throw new Error('Enter a domain such as example.com.')
  }
  return db.update('project', id, (p) => ({ ...p, ...next }))
}

/** Marks a project as the one opened last, so the pack opens there next time. */
export async function touchProject(id) {
  await db.update('project', id, (p) => ({ ...p, openedAt: Date.now() }))
}

/** Finds a project that isn't archived by id, by its domain, or by its name. */
export async function findProject(ref) {
  if (!ref) return null
  const want = bareDomain(ref)
  const all = await listProjects()
  return all.find((p) => p.id === String(ref)) ?? all.find((p) => p.domain === want) ?? all.find((p) => p.name.toLowerCase() === String(ref).toLowerCase()) ?? null
}

/** Removes a project and everything in it. */
export async function deleteProject(id) {
  for (const kind of PROJECT_KINDS) {
    const rows = await db.list(kind, { projectId: id })
    for (const row of rows) for (const child of CHILD_KINDS) await db.removeWhere(child, { parentId: row.id })
    await db.removeWhere(kind, { projectId: id })
  }
  await db.remove('context', id)
  await db.remove('project', id)
}
