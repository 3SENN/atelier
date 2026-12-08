/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// seo-rank-tracking: OpenSEO's rank tools. It never asks: paid calls take an approved ceiling and report costUsd.
import { bareDomain } from '/app/core/dfs.js'
import { findProject, listProjects } from '/app/core/projects.js'
import { advanceCheck, nudgeJob, startCheck } from '/app/features/rank/checks.js'
import * as rank from '/app/features/rank/logic.js'

const iso = (ms) => (ms ? new Date(ms).toISOString() : null)
const view = (tr) => ({ trackerId: tr.id, domain: tr.domain, locationCode: tr.locationCode, locationName: tr.locationName, languageCode: tr.languageCode, devices: tr.devices, serpDepth: tr.depth, scheduleInterval: tr.schedule, scheduleTime: tr.scheduleTime, nextCheckAt: iso(tr.nextCheckAt), lastCheckedAt: iso(tr.lastCheckedAt), lastSkipReason: tr.lastSkipReason, keywordCount: tr.keywordCount, archived: Boolean(tr.archived), notify: Boolean(tr.notify), notifyThreshold: tr.notifyThreshold ?? 3, competitors: tr.competitors ?? [], url: `atelier://apps/seo#/p/${encodeURIComponent(tr.projectId)}/rank/${encodeURIComponent(tr.id)}` })
const run = (c) => c && { runId: c.id, status: c.status, trigger: c.trigger, startedAt: iso(c.at), completedAt: iso(c.completedAt), keywords: c.keywordIds.length, keywordsChecked: c.checked ?? null, resultsIn: c.collected, costUsd: c.costUsd, error: c.error ?? null }
const page = (list, { offset = 0, limit = 100 }) => ({ items: list.slice(offset, offset + limit), totalCount: list.length, offset, nextOffset: offset + limit < list.length ? offset + limit : null })
const days = (tr, compare) => rank.PERIODS[compare ?? rank.defaultPeriod(tr)] ?? 7
const deviceOf = (tr, device) => (rank.deviceList(tr.devices).includes(device) ? device : rank.deviceList(tr.devices)[0])

/** The project (else the one used last) and the tracker, by id or domain. */
async function target({ project: ref, trackerId }, needTracker = true) {
  const project = ref ? await findProject(ref) : (await listProjects())[0]
  if (!project) throw new Error(ref ? `No project matches “${String(ref).slice(0, 80)}”.` : 'There is no SEO project yet.')
  if (!trackerId) {
    if (needTracker) throw new Error('Pass trackerId; get_rank_tracker without one lists them.')
    return { project, tracker: null }
  }
  const tracker = (await rank.listTrackers(project.id)).sort((a, b) => a.archived - b.archived).find((x) => x.id === trackerId || x.domain === bareDomain(trackerId))
  if (!tracker) throw new Error(`No rank tracker matches “${String(trackerId).slice(0, 80)}”. get_rank_tracker without one lists them.`)
  return { project, tracker }
}

export async function get_rank_tracker(input) {
  const { project, tracker } = await target(input, false)
  if (!tracker) return { project: project.name, trackers: (await rank.listTrackers(project.id)).filter((x) => input.includeArchived || !x.archived).map(view) }
  const [all, checks] = await Promise.all([rank.listKeywords(tracker.id), rank.listChecks(tracker.id)])
  const tag = input.tag?.toLowerCase()
  const keywords = all.filter((k) => !tag || (k.tags ?? []).some((x) => x.toLowerCase() === tag))
  const n = days(tracker, input.compare)
  const devices = rank.deviceList(tracker.devices)
  const { items, ...paging } = page(keywords.sort(rank.byPin), input)
  const rows = items.map((k) => ({
    trackingKeywordId: k.id, keyword: k.keyword, pinned: Boolean(k.pinnedAt), tags: k.tags ?? [], searchVolume: k.sv, keywordDifficulty: k.kd, cpc: k.cpc, googleSerpUrl: rank.googleSerpUrl(k.keyword, tracker),
    ...Object.fromEntries(devices.map((d) => {
      const r = rank.keywordRow(k, d, n)
      return [d, { position: r.pos, previousPosition: r.prev, movement: r.move, best: r.best, rankingUrl: r.url, serpFeatures: r.features, checked: r.checked, competitors: r.rivals ?? {} }]
    })),
  }))
  const summary = Object.fromEntries(devices.map((d) => {
    const list = keywords.map((k) => rank.keywordRow(k, d, n))
    return [d, { ...rank.summarize(list), competitors: rank.rivalSummary(list, tracker.competitors ?? []) }]
  }))
  return { tracker: view(tracker), latestRun: run(checks[0]), comparedWithDaysAgo: n, summary, rows, ...paging }
}

export async function create_rank_tracker(input) {
  const { project } = await target({ project: input.project }, false)
  const copyFrom = input.copyKeywordsFrom && (await target({ project: project.id, trackerId: input.copyKeywordsFrom })).tracker.id
  const { tracker, restored, copied } = await rank.createTracker(project, { ...input, depth: input.serpDepth, schedule: input.scheduleInterval, copyFrom })
  return { tracker: view(tracker), restored, copied, note: tracker.schedule === 'manual' ? 'Nothing was spent.' : 'Scheduled checks spend credits once keywords are added: estimate first.' }
}

export async function update_rank_tracker(input) {
  const { tracker } = await target(input)
  const { devices, serpDepth: depth, scheduleInterval: schedule, scheduleTime, notify, notifyThreshold, competitors, archived } = input
  return { tracker: view(await rank.updateTracker(tracker.id, { devices, depth, schedule, scheduleTime, notify, notifyThreshold, competitors, archived })) }
}

export async function estimate_rank_tracker_cost(input) {
  const { tracker } = await target(input)
  const extra = input.additionalKeywords ?? Array(input.additionalKeywordCount ?? 0).fill('')
  const keywords = [...(await rank.listKeywords(tracker.id)).map((k) => k.keyword), ...extra]
  return { trackerId: tracker.id, ...rank.estimateCost({ keywords, devices: tracker.devices, depth: tracker.depth, schedule: tracker.schedule }), metricsCostUsd: rank.metricsCostUsd(tracker, extra.length) }
}

export async function add_rank_tracking_keywords(input) {
  const { tracker } = await target(input)
  if (tracker.schedule !== 'manual') {
    const existing = (await rank.listKeywords(tracker.id)).map((k) => k.keyword)
    const e = rank.estimateCost({ keywords: [...existing, ...input.keywords], devices: tracker.devices, depth: tracker.depth, schedule: tracker.schedule })
    if (!(input.maxScheduledCheckUsd >= e.costUsd)) throw new Error(`Each ${tracker.schedule} check would cost up to $${e.costUsd} (about $${e.monthlyCostUsd} a month). Ask the person, then pass that as maxScheduledCheckUsd.`)
  }
  const res = await rank.addKeywords(tracker, input.keywords, { matchCase: input.matchCase, tags: input.tags })
  return { added: res.added.length, skipped: res.skipped, overLimit: res.overLimit, trackingKeywordIds: res.added.map((k) => k.id), costUsd: res.costUsd }
}

export async function tag_rank_tracking_keywords(input) {
  return { updated: await rank.tagKeywords((await target(input)).tracker.id, input.trackingKeywordIds, { add: input.addTags, remove: input.removeTags }) }
}

export async function remove_rank_tracking_keywords(input) {
  return { removed: await rank.removeKeywords((await target(input)).tracker.id, input.trackingKeywordIds) }
}

export async function pin_rank_tracking_keywords(input) {
  return { updated: await rank.pinKeywords((await target(input)).tracker.id, input.trackingKeywordIds, input.pinned !== false) }
}

export async function run_rank_tracker(input) {
  const { tracker } = await target(input)
  const { started, check } = await startCheck(tracker.id, { trigger: 'companion', keywordIds: input.trackingKeywordIds ?? null, maxCostUsd: input.maxCostUsd })
  if (started) await advanceCheck(check.id, { deadline: Date.now() + 20_000 })
  nudgeJob()
  return { started, run: run(started ? (await rank.listChecks(tracker.id))[0] : check), note: started ? 'Usually about an hour, up to 2: poll get_rank_tracker until latestRun is done.' : 'A check is already running; nothing new was charged.' }
}

export async function get_rank_history(input) {
  const { tracker } = await target(input)
  const device = deviceOf(tracker, input.device)
  const keywords = (await rank.listKeywords(tracker.id)).filter((k) => !input.trackingKeywordId || k.id === input.trackingKeywordId).sort(rank.byPin)
  const { items, ...paging } = page(keywords, input)
  const rows = items.map((k) => ({ trackingKeywordId: k.id, keyword: k.keyword, pinned: Boolean(k.pinnedAt), history: (k.hist?.[device] ?? []).slice(-(input.runs ?? 12)).map(([at, p]) => ({ checkedAt: iso(at), position: p })) }))
  return { trackerId: tracker.id, domain: tracker.domain, device, rows, ...paging }
}

export async function get_rank_movers(input) {
  const { project, tracker: named } = await target(input, false)
  const tracker = named ?? rank.mainTracker(await rank.listTrackers(project.id), project)
  if (!tracker) return { tracker: null, note: 'This project has no rank tracker yet.' }
  const device = deviceOf(tracker, input.device)
  const n = days(tracker, input.compare)
  const rows = (await rank.listKeywords(tracker.id)).map((k) => rank.keywordRow(k, device, n))
  const moves = rank.biggestMoves(rows, tracker.depth, input.limit ?? 10)
  const slim = (r) => ({ keyword: r.keyword, from: r.prev, to: r.pos, movement: r.move, rankingUrl: r.url })
  return { tracker: view(tracker), device, comparedWithDaysAgo: n, summary: rank.summarize(rows), gains: moves.up.map(slim), drops: moves.down.map(slim) }
}
