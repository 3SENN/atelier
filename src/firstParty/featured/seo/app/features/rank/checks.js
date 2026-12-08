/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// OpenSEO's RankCheckWorkflow on DataForSEO's task queue. State lives on the rank-check, so any run carries on;
// a lease keeps the page and the job off one check at once.
import { againAt, sooner } from '../../core/jobs.js'
import * as db from '../../core/db.js'
import { activeProvider, get, IN_PROGRESS, post } from '../../core/dfs.js'
import { t, wordsFor } from '../../core/i18n.js'
import { country } from '../../core/markets.js'
import { isGoogleRedirect } from '../keywords/logic.js'
import { applyResult, clampDepth, computeNextCheckAt, DELAYED_ERROR, DEVICES, deviceList, deviceStats, estimateCost, getMany, isActive, listAt, listKeywords, MAX_READS, movesNotice, partialMessage, placeError, readSerp, removeByIdPrefixes, resultId, safeUrl } from './logic.js'

await wordsFor(import.meta.url)

const Q = 'serp/google/organic/'
const F = { feature: 'rank' }
const DEVICE = { d: 'desktop', m: 'mobile' }
// Minutes after posting to look: OpenSEO's first hour, then half-hourly to 6 hours for first reads.
const sums = (list) => list.map((_, i) => list.slice(0, i + 1).reduce((a, b) => a + b))
const FIRST = [4, 2, 2, 2, 2, 3, 5, 5, 5, 15, 15]
const POLLS = { 1: sums([...FIRST, ...Array(10).fill(30)]), 2: sums(FIRST) }
const RUN_MS = 18_000
const save = (id, patch) => db.update('rank-check', id, (x) => ({ ...x, ...(typeof patch === 'function' ? patch(x) : patch) }))
const fail = (message, code) => Object.assign(new Error(message), { code })
const pairOf = (s) => s.split(':').slice(0, 2).join(':')
const rankedBefore = (kw) => DEVICES.some((d) => (kw?.best?.[d]?.p ?? null) !== null)
const ofCheck = async (check) => (await listAt('rank-result', check.at)).filter((r) => r.checkId === check.id)
function bump(failed, pairs) {
  const f = { ...failed }
  for (const p of pairs) f[p] = (f[p] ?? 0) + 1
  return f
}

/** One check per tracker: a second start returns the running one. */
export async function startCheck(trackerId, { trigger = 'manual', keywordIds = null, maxCostUsd = null } = {}) {
  const tracker = await db.get('tracker', trackerId)
  if (!tracker) throw fail(t('That tracker is gone.'))
  const seen = tracker.activeCheckId ?? null
  const running = await db.get('rank-check', seen ?? '')
  if (isActive(running)) return { started: false, check: running }
  const keywords = (await listKeywords(trackerId)).filter((k) => !keywordIds || keywordIds.includes(k.id))
  if (!keywords.length) throw fail(t('Add keywords to this tracker first.'), 'NO_KEYWORDS')
  // A country outside the list (an old or imported tracker) has no Google results to read; a city was checked when saved.
  if (!tracker.locationName && !country(tracker.locationCode)) throw fail(placeError(tracker), 'BAD_PLACE')
  const devices = deviceList(tracker.devices)
  const { costUsd } = estimateCost({ keywords: keywords.map((k) => k.keyword), devices: tracker.devices, depth: tracker.depth })
  if (maxCostUsd !== null && costUsd > maxCostUsd + 1e-9) throw fail(`This check costs up to $${costUsd}, more than the approved $${maxCostUsd}. Show the person the estimate first.`, 'OVER_BUDGET')
  if (!(await activeProvider({ fresh: true }))) throw fail(t('Add your DataForSEO key first (Settings › DataForSEO).'), 'NO_KEY')
  const now = Date.now()
  const check = await db.put('rank-check', {
    parentId: trackerId, projectId: tracker.projectId, at: now, trigger, status: 'pending', subset: Boolean(keywordIds), keywordIds: keywords.map((k) => k.id), devices, depth: tracker.depth,
    queue: keywords.flatMap((k) => devices.map((d) => `${k.id}:${d[0]}:1`)), pending: [], failed: {}, phase: 1, phaseAt: now, polls: 0, nextPollAt: null, collected: 0, gaveUp: 0, costUsd: 0,
  })
  let won = false
  await db.update('tracker', trackerId, (x) => {
    if ((x.activeCheckId ?? null) !== seen) return x
    won = true
    return { ...x, activeCheckId: check.id, lastSkipReason: null }
  })
  if (won) return { started: true, check }
  await db.remove('rank-check', check.id)
  return { started: false, check: await db.get('rank-check', (await db.get('tracker', trackerId))?.activeCheckId ?? '') }
}

/** Marked first: a run that stops mid-post counts them as failed reads rather than posting twice. */
async function postBatch(check, tracker, keywords) {
  const now = Date.now()
  const slice = check.queue.slice(0, 100)
  const live = slice.filter((s) => keywords.has(s.split(':')[0]))
  check = await save(check.id, (x) => ({ queue: x.queue.slice(slice.length), posting: live }))
  if (!live.length) return check
  const where = tracker.locationName ? { location_name: tracker.locationName } : { location_code: tracker.locationCode }
  const tasks = live.map((s) => {
    const [id, d] = s.split(':')
    return { keyword: keywords.get(id).keyword, ...where, language_code: tracker.languageCode, device: DEVICE[d], os: d === 'd' ? 'windows' : 'android', depth: clampDepth(check.depth), resolve_poisoned_results: true, tag: s }
  })
  let res
  try {
    res = await post(`${Q}task_post`, tasks, { ...F, projectId: check.projectId, allowFailed: true })
  } catch (err) {
    // Busy: nothing was posted, so they go back. No answer: failed reads. A refusal ends the check.
    if (err?.status && err.retry && (check.postErrors ?? 0) < 4) return save(check.id, (x) => ({ queue: [...live, ...x.queue], posting: null, postErrors: (x.postErrors ?? 0) + 1 }))
    const skip = err?.code === 'NO_KEY' || err?.status === 401 ? 'no_key' : err?.status === 402 ? 'no_balance' : null
    if (!skip && !err?.status) return save(check.id, (x) => ({ posting: null, failed: bump(x.failed, live.map(pairOf)), lastError: String(err?.message ?? err) }))
    if (skip) await db.update('tracker', tracker.id, (x) => ({ ...x, lastSkipReason: skip }))
    return finalize(await save(check.id, (x) => ({ queue: [], posting: null, gaveUp: x.gaveUp + x.pending.length, pending: [], lastError: err.message })), tracker)
  }
  const refused = new Set(live)
  const pending = []
  let message = null
  for (const task of res.tasks) {
    const s = task?.data?.tag
    if (!refused.has(s)) continue
    if (task.status_code === 20100 && typeof task.id === 'string') {
      refused.delete(s)
      pending.push([task.id, pairOf(s), Number(s.split(':')[2]), now])
    } else message = String(task.status_message ?? task.status_code).slice(0, 300)
  }
  // DataForSEO refuses every task (free) for a place it has no Google results for: stop rather than post the rest.
  if (!pending.length && !check.pending.length && /Invalid Field:\s*'location_(code|name)'/i.test(message)) return finalize(await save(check.id, (x) => ({ queue: [], posting: null, costUsd: x.costUsd + res.cost, lastError: placeError(tracker), errorCode: 'place' })), tracker)
  return save(check.id, (x) => ({ posting: null, status: 'running', phaseAt: now, polls: 0, nextPollAt: now + POLLS[x.phase][0] * 60_000, pending: [...x.pending, ...pending], failed: bump(x.failed, [...refused].map(pairOf)), costUsd: x.costUsd + res.cost, lastError: message ?? x.lastError ?? null }))
}

/** Collects what tasks_ready listed (`ready`, or null) and up to 40 older tasks asked directly. */
async function collect(check, tracker, deadline, ready) {
  const listed = check.pending.filter((p) => ready?.has(p[0]))
  const found = listed.length
  const take = [...listed, ...check.pending.filter((p) => !ready?.has(p[0]) && (!ready || Date.now() - p[3] > 20 * 60_000)).slice(0, 40)]
  const pages = []
  const errors = []
  const done = new Set()
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (take.length && Date.now() < deadline) {
      const [id, pair, read] = take.shift()
      const task = (await get(`${Q}task_get/advanced/${encodeURIComponent(id)}`, { ...F, allowFailed: true, timeoutMs: 30_000 }).catch(() => null))?.tasks[0]
      if (!task || IN_PROGRESS.has(task.status_code)) continue
      done.add(id)
      // "No search results" is an empty page, not a failure.
      if (task.status_code === 20000 || task.status_code === 40102 || /no search results/i.test(task.status_message ?? '')) pages.push([pair, read, readSerp(task.result?.[0]?.items, tracker.domain, tracker.competitors ?? [])])
      else errors.push([pair, String(task.status_message ?? task.status_code).slice(0, 300)])
    }
  }))
  const rid = (pair) => resultId(...pair.split(':'), check.id)
  const have = new Map((await getMany('rank-result', pages.map(([pair]) => rid(pair)))).map((r) => [r.id, r]))
  for (const [pair, read, serp] of pages) {
    const [keywordId, d] = pair.split(':')
    const old = have.get(rid(pair)) ?? { id: rid(pair), parentId: check.parentId, checkId: check.id, keywordId, device: DEVICE[d], position: null, reads: [], misses: 0, at: check.at }
    if (old.reads.includes(read)) continue
    const better = !old.reads.length || (serp.position !== null && (old.position === null || serp.position < old.position))
    have.set(old.id, { ...old, reads: [...old.reads, read], misses: old.misses + (serp.position === null ? 1 : 0), ...(better ? { position: serp.position, url: serp.url, serpFeatures: serp.features, rivals: serp.rivals } : {}) })
  }
  await db.putMany('rank-result', [...have.values()])
  const polls = Math.max(check.polls + 1, POLLS[check.phase].filter((m) => check.phaseAt + m * 60_000 <= Date.now()).length)
  return save(check.id, (x) => ({
    pending: x.pending.filter((p) => !done.has(p[0])), failed: bump(x.failed, errors.map((e) => e[0])), collected: x.collected + pages.length, polls, found, lastError: errors.at(-1)?.[1] ?? x.lastError ?? null,
    nextPollAt: take.length ? Date.now() : polls < POLLS[x.phase].length ? x.phaseAt + POLLS[x.phase][polls] * 60_000 : null,
  }))
}

/** Within the hour, reads again what got no page and misses on a keyword that ranked (before, or on the other device). */
async function secondReads(check) {
  const now = Date.now()
  const queue = []
  if (now - check.at <= 60 * 60_000) {
    const results = new Map((await ofCheck(check)).map((r) => [`${r.keywordId}:${r.device[0]}`, r]))
    const keywords = await getMany('tracker-keyword', check.keywordIds)
    const ranked = new Set([...keywords.filter(rankedBefore).map((k) => k.id), ...[...results.values()].filter((r) => r.position !== null).map((r) => r.keywordId)])
    const waiting = new Set(check.pending.map((p) => p[1]))
    for (const pair of keywords.flatMap((k) => check.devices.map((d) => `${k.id}:${d[0]}`))) {
      const r = results.get(pair)
      if (!waiting.has(pair) && (r?.reads.length ?? 0) + (check.failed[pair] ?? 0) < MAX_READS && (!r || (r.position === null && ranked.has(pair.split(':')[0])))) queue.push(`${pair}:2`)
    }
  }
  return save(check.id, { phase: 2, phaseAt: now, polls: 0, nextPollAt: now + POLLS[2][0] * 60_000, queue, rereads: queue.length })
}

/** Misses no second read confirmed are dropped, so they keep their previous place. Safe to repeat. */
async function finalize(check, tracker) {
  let results = await ofCheck(check)
  const keywords = await getMany('tracker-keyword', check.keywordIds)
  const before = new Map(keywords.map((k) => [k.id, k]))
  const rankedNow = new Set(results.filter((r) => r.position !== null).map((r) => r.keywordId))
  const unconfirmed = new Set(results.filter((r) => r.position === null && r.misses < 2 && (rankedNow.has(r.keywordId) || rankedBefore(before.get(r.keywordId)))).map((r) => r.id))
  await removeByIdPrefixes('rank-result', [...unconfirmed])
  results = results.filter((r) => !unconfirmed.has(r.id))
  // google.com/goto links become the real pages ($0.001 per 100).
  const gotos = [...new Set(results.map((r) => r.url).filter((u) => u && isGoogleRedirect(u)))]
  const real = new Map()
  let cost = 0
  for (let i = 0; i < gotos.length; i += 100) {
    const res = await post('appendix/goto_url_converter', [{ goto_urls: gotos.slice(i, i + 100) }], { ...F, projectId: check.projectId }).catch(() => null)
    if (!res) break
    cost += res.cost
    for (const r of res.tasks[0]?.result ?? []) if (safeUrl(r?.url)) real.set(r.goto, r.url.replace(/([?&])srsltid=[^&]*&?/, '$1').replace(/[?&]$/, ''))
  }
  const fixed = await db.putMany('rank-result', results.filter((r) => real.has(r.url)).map((r) => ({ ...r, url: real.get(r.url) })))
  results = [...results.filter((r) => !real.has(r.url)), ...fixed]
  const byPair = new Map(results.map((r) => [`${r.keywordId}:${r.device}`, r]))
  const updated = keywords.map((k) => check.devices.reduce((next, d) => (byPair.has(`${k.id}:${d}`) ? applyResult(next, d, check.at, byPair.get(`${k.id}:${d}`)) : next), k))
  await db.putMany('tracker-keyword', updated)
  const done = new Set(byPair.keys())
  const checked = keywords.filter((k) => check.devices.some((d) => done.has(`${k.id}:${d}`))).length
  const failed = checked === 0
  const partial = done.size < keywords.length * check.devices.length
  const error = failed ? (check.lastError ?? (check.gaveUp ? DELAYED_ERROR : 'No keywords could be checked.')) : partial ? partialMessage(keywords, check.devices, done) : null
  const all = failed ? null : await listKeywords(tracker.id)
  const stats = all && Object.fromEntries(check.devices.map((d) => [d, deviceStats(all, d)]))
  const now = Date.now()
  // Only full checks chart the bands over time.
  await save(check.id, (x) => ({ status: failed ? 'failed' : 'completed', completedAt: now, checked, error, stats: check.subset ? null : stats, queue: [], pending: [], costUsd: Math.round((x.costUsd + cost) * 1e6) / 1e6 }))
  await db.update('tracker', tracker.id, (x) => ({ ...x, activeCheckId: x.activeCheckId === check.id ? null : x.activeCheckId, ...(failed ? {} : { lastCheckedAt: now, lastSkipReason: null, stats }) }))
  const notice = !failed && tracker.notify ? movesNotice(tracker, before, updated, check.devices) : null
  if (notice) await Promise.resolve(globalThis.atelier?.notify?.(notice)).catch(() => undefined)
  return db.get('rank-check', check.id)
}

export async function advanceCheck(id, { deadline = Date.now() + RUN_MS, me = db.newId(), ready = null } = {}) {
  let leased = false
  let check = await db.update('rank-check', id, (x) => {
    if (!isActive(x) || (x.lease && x.lease.by !== me && x.lease.until > Date.now())) return x
    leased = true
    return { ...x, lease: { by: me, until: deadline + 4 * 60_000 } }
  })
  if (!leased) return { again: false, busy: true }
  try {
    const tracker = await db.get('tracker', check.parentId)
    if (!tracker) return { again: false, finished: await save(id, { status: 'failed', error: 'The tracker was deleted.' }) }
    if (check.posting?.length) check = await save(id, (x) => ({ failed: bump(x.failed, x.posting.map(pairOf)), posting: null }))
    if (Date.now() - check.at > 12 * 3_600_000) return { again: false, finished: await finalize(await save(id, (x) => ({ queue: [], gaveUp: x.gaveUp + x.pending.length, pending: [] })), tracker) }
    let keywords = null
    while (check.queue.length && Date.now() < deadline - 3_000) {
      keywords ??= new Map((await listKeywords(tracker.id)).map((k) => [k.id, k]))
      check = await postBatch(check, tracker, keywords)
      if (!isActive(check)) return { again: false, finished: check }
    }
    if (check.queue.length) return { again: true }
    // After the last poll each run sweeps once more; what still isn't ready is given up.
    if (check.pending.length && !(check.nextPollAt > Date.now()) && Date.now() < deadline - 2_000) {
      check = await collect(check, tracker, deadline, ready)
      if (check.nextPollAt === null && !check.found && check.pending.length) check = await save(id, (x) => ({ failed: bump(x.failed, x.pending.map((p) => p[1])), gaveUp: x.gaveUp + x.pending.length, pending: [] }))
    }
    // Second reads may start with 2% of first reads still out.
    if (check.phase === 1 && (!check.pending.length || (check.polls > 0 && check.pending.length <= Math.floor(0.02 * check.keywordIds.length * check.devices.length)))) {
      check = await secondReads(check)
      if (check.queue.length) return { again: true }
    }
    if (check.phase === 2 && !check.pending.length) return { again: false, finished: await finalize(check, tracker) }
    return { again: againAt(check.nextPollAt ?? 0) }
  } finally {
    await save(id, (x) => (x.lease?.by === me ? { lease: null } : {})).catch(() => undefined)
  }
}

/** The slot moves on first, so a failing check can't retry each tick (OpenSEO's order). */
async function runScheduled(tracker) {
  if (isActive(await db.get('rank-check', tracker.activeCheckId ?? ''))) return null
  let claimed = false
  await db.update('tracker', tracker.id, (x) => {
    if (x.archived || x.schedule === 'manual' || !(x.nextCheckAt <= Date.now())) return x
    claimed = true
    return { ...x, nextCheckAt: computeNextCheckAt(x.schedule, x.nextCheckAt), lastSkipReason: null }
  })
  try {
    const out = claimed && (await startCheck(tracker.id, { trigger: 'scheduled' }))
    return out?.started ? `${tracker.domain}: started its ${tracker.schedule} check of ${out.check.keywordIds.length} keyword(s).` : null
  } catch (err) {
    const skip = { NO_KEYWORDS: 'no_keywords', NO_KEY: 'no_key', BAD_PLACE: 'place' }[err?.code] ?? null
    await db.update('tracker', tracker.id, (x) => ({ ...x, lastSkipReason: skip }))
    return skip === 'no_keywords' ? null : `${tracker.domain}: ${err?.message}`
  }
}

export async function runRankJobs({ deadline } = {}) {
  const end = Math.min(deadline ?? Infinity, Date.now() + RUN_MS)
  const me = db.newId()
  const said = []
  const summary = () => said.filter(Boolean).join(' ')
  let again = false
  let finished = 0
  let ready
  for (const tr of await db.list('tracker')) {
    if (Date.now() > end - 2_000) return { summary: summary(), again: true }
    if (!tr.archived && tr.schedule !== 'manual' && tr.nextCheckAt <= Date.now()) said.push(await runScheduled(tr))
  }
  for (const tr of (await db.list('tracker')).filter((x) => x.activeCheckId)) {
    if (Date.now() > end - 2_000) {
      again = true
      break
    }
    const check = await db.get('rank-check', tr.activeCheckId)
    if (!isActive(check)) {
      await db.update('tracker', tr.id, (x) => ({ ...x, activeCheckId: x.activeCheckId === tr.activeCheckId ? null : x.activeCheckId }))
      continue
    }
    // Finished, uncollected tasks (free); null falls back to asking one by one.
    if (ready === undefined && check.pending.length && !(check.nextPollAt > Date.now())) ready = await get(`${Q}tasks_ready`, { ...F, timeoutMs: 30_000 }).then(({ tasks }) => new Set((tasks[0]?.result ?? []).map((r) => r?.id)), () => null)
    const out = await advanceCheck(check.id, { deadline: end, me, ready })
    finished += out.finished ? 1 : 0
    again = sooner(again, out.again)
  }
  if (finished) said.push(`${finished} rank check(s) finished.`)
  return { summary: summary(), again }
}

/** Asks Atelier to run the job soon (an older Atelier waits for its 15-minute run). */
export function nudgeJob() {
  Promise.resolve().then(() => globalThis.atelier?.jobs?.run?.('checks')).catch(() => undefined)
}
