/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// AI visibility tracking, after OpenSEO's ai-visibility services (MIT): one tracker per project, prompt text never
// changed in place, one check at a time, queued at DataForSEO and moved on by the job or an open page. Answers are
// claimed atomically before they are bought, so the two never pay twice. Kinds, all with projectId:
// ai-tracker { id = projectId, engines, locationCode, languageCode, enabled, scheduleInterval, scheduleTime, nextCheckAt, notify, aliases, lastSkipReason }
// prompt { text, topic, paused, archived } · ai-run (a check) { status, trigger, live, brands, engines, tally, cells, costUsd }
// ai-answer { parentId = run id, promptId, prompt, engine, status, taskId, attempts, markdown, citations, brands, costUsd }
import { againAt, sooner } from '../../core/jobs.js'
import * as db from '../../core/db.js'
import { ensureKey } from '../../core/dfs.js'
import { country } from '../../core/markets.js'
import { getProject } from '../../core/projects.js'
import { brandOf, loadContext } from '../context/logic.js'
import { accountError, canQueue, liveAnswer, postAnswers, readAnswer } from './engines.js'
import { DEFAULT_TOPIC, ENGINES, ENGINE_LABELS, MODEL_PROMPT_MAX, answerUsd, brandLabel, brandResults, engineMissesCountry, normalizeSuggestion, promptIsBranded, usesModelApi } from './match.js'
import { pct, runCells, runTally, trend } from './results.js'

const MIN = 60_000
const DAY = 86_400_000
export const PROMPT_LIMIT = 300
export const TOPIC_LIMIT = 30
export const CHECKS_PER_MONTH = { daily: 30, weekly: 4, monthly: 1 }
export const DEFAULT_ENGINES = ['chatgpt', 'gemini']
const MAX_ATTEMPTS = 3
/** Live answers asked at once (OpenSEO's step), and the least time worth starting one with: some take two minutes. */
const LIVE_AT_ONCE = 6
const LIVE_MIN_MS = 30_000
/** A claim this old was cut off mid-call; it may have been paid, so it isn't bought again. */
const CLAIM_STALE_MS = 5 * MIN
/** Minutes after posting to read a queued answer (OpenSEO's waits); then half-hourly for three days. */
const READ_STEPS = [1, 2, 4, 7, 11, 16, 23, 33, 45, 60, 80, 105, 133]
const LATE_MS = 72 * 60 * MIN
const ACTIVE = 'ai:active'
const NOT_ARRIVED = 'The engine didn’t send this answer in time. It is read again if it arrives within three days.'

/** An error the companion can act on: a stable reason, and the run in the way. */
export class AiError extends Error {
  constructor(reason, message, runId = null) {
    super(message)
    Object.assign(this, { name: 'AiError', reason, runId })
  }
}

export const isActive = (run) => run?.status === 'queued' || run?.status === 'running'
const round = (usd) => Math.round(usd * 1e4) / 1e4
const gone = () => new AiError('NOT_FOUND', 'That project is gone.')
const notSetUp = () => new AiError('NOT_CONFIGURED', 'Set up AI tracking first: save some prompts.')

// ---- the tracker ----

export const getTracker = (projectId) => db.get('ai-tracker', projectId)
export const listPrompts = (projectId) => db.list('prompt', { projectId }).then((ps) => ps.sort((a, b) => a.createdAt - b.createdAt))
export const activePrompts = (prompts) => prompts.filter((p) => !p.archived && !p.paused)
export const topicsOf = (prompts) => [...new Set(prompts.filter((p) => !p.archived).map((p) => p.topic || DEFAULT_TOPIC))]
export const usableEngines = (tracker) => (tracker?.engines ?? []).filter((e) => !engineMissesCountry(e, tracker.locationCode))

/** Your brand (project and context, plus the tracker's other names) first, then the context's competitors. */
export async function trackerBrands(projectId) {
  const [project, ctx, tracker] = await Promise.all([getProject(projectId), loadContext(projectId), getTracker(projectId)])
  if (!project) throw gone()
  const seen = new Set([project.domain])
  const rivals = (ctx.competitors ?? []).filter((c) => c?.domain && !seen.has(c.domain) && seen.add(c.domain))
  return [{ name: brandOf(project, ctx), domain: project.domain, own: true, aliases: tracker?.aliases ?? [] }, ...rivals.map((c) => ({ name: c.name || c.domain, domain: c.domain, own: false, aliases: [] }))]
}

/** The next scheduled check in local time; a missed slot runs once, monthly checks fall on the month's last day. */
export function nextCheckAt(interval, { previous = null, time = null, now = Date.now(), notBefore = 0 } = {}) {
  const floor = Math.max(now + 1, notBefore)
  const ref = new Date(previous ?? now)
  if (interval === 'monthly') {
    for (let i = 0; ; i++) {
      const at = new Date(ref.getFullYear(), ref.getMonth() + i + 1, 0, time?.hour ?? ref.getHours(), time?.minute ?? ref.getMinutes()).getTime()
      if (at >= floor && at > (previous ?? 0)) return at
    }
  }
  const step = (interval === 'daily' ? 1 : 7) * DAY
  if (previous && !time) return previous + Math.max(1, Math.floor((floor - previous) / step) + 1) * step
  if (!time) return Math.max(now + step, floor)
  const d = new Date(now)
  d.setHours(time.hour, time.minute, 0, 0)
  if (interval === 'weekly' && Number.isInteger(time.weekday)) d.setDate(d.getDate() + ((time.weekday - d.getDay() + 7) % 7))
  let at = d.getTime()
  while (at < floor) at += step
  return at
}

const newPrompt = (projectId, text, topic, paused) => ({ id: db.newId(), projectId, text, topic: topic || DEFAULT_TOPIC, paused: Boolean(paused), archived: false, at: Date.now() })

/** A patch on prompts, unsaved: { changed, created }. Rewording archives the old text so old answers keep their prompt. */
export function applyPatch(projectId, prompts, patch = {}) {
  const all = prompts.map((p) => ({ ...p }))
  const byText = (text, not) => all.find((p) => p !== not && normalizeSuggestion(p.text) === normalizeSuggestion(text))
  for (const item of patch.prompts ?? []) {
    const text = String(item.text ?? '').trim()
    if (!text || text.length > 2000) throw new AiError('VALIDATION_ERROR', 'A prompt has 1 to 2,000 characters.')
    const topic = item.topic === undefined ? undefined : String(item.topic).trim().slice(0, 100) || DEFAULT_TOPIC
    const current = item.id ? all.find((p) => p.id === item.id) : null
    if (item.id && !current) throw new AiError('NOT_FOUND', `There is no prompt ${item.id} in this project. Read get_ai_visibility_tracker for the IDs.`)
    if (current && current.text !== text) current.archived = true
    const target = current && current.text === text ? current : byText(text, current)
    const base = current ?? target
    const next = { topic: topic ?? base?.topic, paused: item.paused ?? (current ? current.paused : target?.archived ? false : target?.paused) }
    if (target) Object.assign(target, { archived: false, topic: next.topic || DEFAULT_TOPIC, paused: Boolean(next.paused) })
    else all.push(newPrompt(projectId, text, next.topic, next.paused))
  }
  for (const id of patch.archivePromptIds ?? []) {
    const p = all.find((x) => x.id === id)
    if (p) p.archived = true
  }
  const kept = all.filter((p) => !p.archived)
  if (kept.length > PROMPT_LIMIT) throw new AiError('VALIDATION_ERROR', `A project tracks up to ${PROMPT_LIMIT} prompts. Archive some before adding more.`)
  if (topicsOf(kept).length > TOPIC_LIMIT) throw new AiError('VALIDATION_ERROR', `Prompts go in up to ${TOPIC_LIMIT} topics. Archive the prompts of an unused topic first.`)
  const before = new Map(prompts.map((p) => [p.id, p]))
  return {
    changed: all.filter((p) => before.has(p.id) && ['archived', 'topic', 'paused'].some((k) => before.get(p.id)[k] !== p[k])),
    created: all.filter((p) => !before.has(p.id)),
  }
}

/** An engine list's problem in a country, as a sentence, or null. */
function marketProblem(engines, locationCode) {
  const missing = engines.filter((e) => engineMissesCountry(e, locationCode)).map((e) => ENGINE_LABELS[e])
  return missing.length ? `${missing.join(' and ')} can’t collect answers in ${country(locationCode)?.label ?? locationCode}. Remove ${missing.length > 1 ? 'them' : 'it'} or pick another country.` : null
}

/** Creates or updates tracking. A new tracker asks ChatGPT and Gemini weekly, first in about a week. */
export async function saveTracker(projectId, patch = {}) {
  const project = await getProject(projectId)
  if (!project) throw gone()
  const current = await getTracker(projectId)
  const engines = patch.engines?.length ? ENGINES.filter((e) => patch.engines.includes(e)) : current?.engines ?? DEFAULT_ENGINES
  let loc = Number(patch.locationCode ?? current?.locationCode ?? project.locationCode)
  let lang = patch.languageCode ?? (patch.locationCode && patch.locationCode !== current?.locationCode ? country(loc)?.languageCode : null) ?? current?.languageCode ?? project.languageCode
  if (!current && !patch.locationCode && marketProblem(engines, loc)) [loc, lang] = [2840, 'en']
  const problem = marketProblem(engines, loc)
  if (problem) throw new AiError('UNSUPPORTED_MARKET', problem)
  const { changed, created } = applyPatch(projectId, await listPrompts(projectId), patch)
  await db.putMany('prompt', [...changed, ...created])
  const aliases = Array.isArray(patch.aliases) ? [...new Set(patch.aliases.map((x) => String(x).trim().slice(0, 100)).filter(Boolean))].slice(0, 10) : current?.aliases ?? []
  const tracker = { enabled: true, scheduleInterval: 'weekly', scheduleTime: null, nextCheckAt: nextCheckAt('weekly', { notBefore: Date.now() + 7 * DAY }), notify: false, at: Date.now(), ...current, id: projectId, projectId, engines, locationCode: loc, languageCode: lang, aliases }
  await db.put('ai-tracker', tracker)
  return { tracker, created: created.length, changed: changed.length }
}

/** Turns scheduled checks on (cadence, time) or off. The first enable also queues a baseline check. */
export async function setSchedule(projectId, { enabled, scheduleInterval, scheduleTime, notify } = {}) {
  const tracker = await getTracker(projectId)
  if (!tracker) throw notSetUp()
  const told = notify === undefined ? {} : { notify: Boolean(notify) }
  if (!enabled) {
    await db.put('ai-tracker', { ...tracker, enabled: false, ...told })
    return { tracker: await getTracker(projectId), run: null }
  }
  if (!activePrompts(await listPrompts(projectId)).length) throw new AiError('NO_ACTIVE_PROMPTS', 'Add active prompts before turning on scheduled tracking.')
  if (!(await ensureKey())) throw new AiError('PROVIDER_NOT_CONFIGURED', 'Add your DataForSEO key in the SEO app first.')
  const interval = scheduleInterval ?? tracker.scheduleInterval
  const same = interval === tracker.scheduleInterval
  const time = scheduleTime ?? (same ? tracker.scheduleTime : null)
  const next = !scheduleTime && same && tracker.nextCheckAt > Date.now() ? tracker.nextCheckAt : nextCheckAt(interval, { time })
  await db.put('ai-tracker', { ...tracker, enabled: true, scheduleInterval: interval, scheduleTime: time ?? null, nextCheckAt: next, lastSkipReason: null, ...told })
  let run = null
  if (!(await checkRuns(projectId)).some((r) => r.trigger !== 'manual')) run = await startRun(projectId, { trigger: 'baseline' }).catch((err) => (err.reason === 'RUN_IN_PROGRESS' ? null : Promise.reject(err)))
  return { tracker: await getTracker(projectId), run }
}

// ---- cost ----

/** What checks cost: { answers, costUsd (one check, queued), liveCostUsd (one check asked live), monthlyCostUsd }. */
export function estimate(prompts, engines, scheduleInterval = 'weekly') {
  const planned = prompts.flatMap((p) => engines.filter((e) => !(usesModelApi(e) && p.text.length > MODEL_PROMPT_MAX)))
  const sum = (live) => round(planned.reduce((n, e) => n + answerUsd(e, live), 0))
  const check = sum(false)
  return { prompts: prompts.length, engines: engines.length, answers: planned.length, scheduleInterval, costUsd: check, liveCostUsd: sum(true), monthlyCostUsd: round(check * CHECKS_PER_MONTH[scheduleInterval]) }
}

// ---- runs ----

export const checkRuns = (projectId) => db.list('ai-run', { projectId, byTime: true })
export const runAnswers = (runId) => db.list('ai-answer', { parentId: runId })

async function editActive(fn) {
  if (!(await db.update('setting', ACTIVE, (r) => ({ ...r, value: fn(r.value ?? []) })))) await db.put('setting', { id: ACTIVE, value: fn([]) })
}

/** Starts a check: an answer per active prompt and engine, queued (or asked live) by whoever moves it on; refused above maxCostUsd. */
export async function startRun(projectId, { trigger = 'manual', promptIds = null, maxCostUsd = null, live = false } = {}) {
  const tracker = await getTracker(projectId)
  if (!tracker) throw notSetUp()
  const running = (await checkRuns(projectId)).find(isActive)
  if (running) throw new AiError('RUN_IN_PROGRESS', 'A check is already running for this project.', running.id)
  const prompts = activePrompts(await listPrompts(projectId)).filter((p) => !promptIds || promptIds.includes(p.id))
  const engines = usableEngines(tracker)
  if (!prompts.length || !engines.length) throw new AiError('NO_ACTIVE_PROMPTS', 'There are no active prompts and engines to check.')
  const price = estimate(prompts, engines)[live ? 'liveCostUsd' : 'costUsd']
  if (maxCostUsd !== null && maxCostUsd !== undefined && price > maxCostUsd + 1e-9) throw new AiError('COST_LIMIT_EXCEEDED', `This check now costs about $${price.toFixed(2)}, above the $${Number(maxCostUsd).toFixed(2)} limit.`)
  if (!(await ensureKey())) throw new AiError('PROVIDER_NOT_CONFIGURED', 'Add your DataForSEO key in the SEO app first.')
  const brands = await trackerBrands(projectId)
  const at = Date.now()
  const run = { id: db.newId(), projectId, type: 'check', trigger, status: 'queued', live: Boolean(live), locationCode: tracker.locationCode, languageCode: tracker.languageCode, brands, engines, expected: 0, costUsd: 0, estimateUsd: price, at }
  const answers = prompts.flatMap((p) => engines.map((engine) => {
    const tooLong = usesModelApi(engine) && p.text.length > MODEL_PROMPT_MAX
    return { id: db.newId(), parentId: run.id, projectId, promptId: p.id, prompt: p.text, topic: p.topic || DEFAULT_TOPIC, branded: promptIsBranded(p.text, brands[0]), engine, status: tooLong ? 'failed' : 'pending', error: tooLong ? `${ENGINE_LABELS[engine]} takes prompts up to ${MODEL_PROMPT_MAX} characters.` : null, attempts: 0, costUsd: 0, at }
  }))
  run.expected = answers.length
  await db.put('ai-run', run)
  await db.putMany('ai-answer', answers)
  await editActive((ids) => [...ids, run.id])
  globalThis.atelier?.jobs?.run?.('checks')?.catch?.(() => undefined)
  return run
}

const completed = (a, parsed, run, cost) => ({ ...a, status: 'completed', markdown: parsed.markdown, citations: parsed.citations, brands: brandResults(parsed, run.brands), collectedAt: parsed.collectedAt ?? Date.now(), fanOut: parsed.fanOut ?? null, modelName: parsed.modelName ?? null, costUsd: (a.costUsd ?? 0) + cost, error: null, late: false, claimBy: null })
const failed = (a, message, extra = {}) => ({ ...a, status: 'failed', error: String(message).slice(0, 300), claimBy: null, ...extra })

/** Claims a waiting answer unless someone has (the page and the job may both move a run on); returns it or null. */
async function claim(id, token) {
  const next = await db.update('ai-answer', id, (cur) => (cur.status === 'pending' && !cur.claimBy && !cur.taskId ? { ...cur, claimBy: token, claimedAt: Date.now() } : cur))
  return next?.claimBy === token ? next : null
}

/** One answer asked live (Perplexity has no queue; a live check asks every engine so), tried up to three times while
 * the failure is DataForSEO's own. Each call ends by `until`; with too little time left it waits, unclaimed. */
async function collectLive(answer, run, until) {
  let a = answer
  for (;;) {
    const timeoutMs = Math.min(120_000, until - Date.now())
    if (timeoutMs < LIVE_MIN_MS) return db.put('ai-answer', { ...a, claimBy: null })
    a = { ...a, attempts: (a.attempts ?? 0) + 1 }
    let res
    try {
      res = await liveAnswer(a.engine, { id: a.id, prompt: a.prompt, locationCode: run.locationCode, languageCode: run.languageCode }, { projectId: run.projectId, timeoutMs })
    } catch (err) {
      // A timeout may still have been billed, so it isn't asked again; account errors stop the run.
      await db.put('ai-answer', failed(a, err?.message ?? err))
      if (accountError(err)) throw err
      return
    }
    if (res.answer) return db.put('ai-answer', completed(a, res.answer, run, res.cost))
    a.costUsd = (a.costUsd ?? 0) + res.cost
    if (!res.error.retry || a.attempts >= MAX_ATTEMPTS) return db.put('ai-answer', failed(a, res.error.message))
  }
}

/** Closes a run once nothing waits: status, cost, tally, cells; notifies when the person asked to be told. */
async function finishIfDone(runId) {
  const answers = await runAnswers(runId)
  if (answers.some((a) => a.status === 'pending')) return null
  const tally = runTally(answers)
  const late = answers.filter((a) => a.late && a.taskId)
  let closing = false
  const run = await db.update('ai-run', runId, (r) => {
    closing = isActive(r)
    return { ...r, status: tally.completed === tally.expected ? 'completed' : tally.completed ? 'partial' : 'failed', tally, cells: runCells(answers), costUsd: round(answers.reduce((n, a) => n + (a.costUsd ?? 0), 0)), completedAt: r.completedAt ?? Date.now(), lateUntil: late.length ? Math.max(...late.map((a) => a.postedAt + LATE_MS)) : null }
  })
  if (closing && run) await notifyRun(run).catch(() => undefined)
  return run
}

/** Your mention and citation rates on a run's answered neutral prompts. */
const ownRates = (run) => {
  const cells = (run?.cells ?? []).filter((c) => !c[5] && c[2] === 1)
  return { m: pct(cells.filter((c) => c[3]).length, cells.length), c: pct(cells.filter((c) => c[4]).length, cells.length), n: cells.length }
}

/** "Acme was named in 42% of answers (+5 points)", after a scheduled check, when notifications are on. */
async function notifyRun(run) {
  if (!(await getTracker(run.projectId))?.notify || run.trigger === 'manual' || !globalThis.atelier?.notify) return
  const before = (await checkRuns(run.projectId)).find((r) => r.trigger !== 'manual' && r.cells && r.at < run.at)
  const now = ownRates(run).m
  const change = before && now !== null && ownRates(before).m !== null ? now - ownRates(before).m : 0
  const body = now === null ? `The check finished, but no answers came back (${run.tally.failed} failed).` : `${brandLabel(run.brands[0])} was named in ${now}% of answers${change ? ` (${change > 0 ? '+' : ''}${change} points)` : ''}.`
  await globalThis.atelier.notify({ title: `AI visibility: ${(await getProject(run.projectId))?.name ?? ''}`, body })
}

/** Queues waiting answers at DataForSEO, per engine; failures DataForSEO may retry are posted again, up to three times. */
async function postQueued(run, answers, token) {
  const byEngine = new Map()
  for (const a of answers) if (a.status === 'pending' && !a.taskId && !a.claimBy && canQueue(a.engine) && (a.nextReadAt ?? 0) <= Date.now()) byEngine.set(a.engine, [...(byEngine.get(a.engine) ?? []), a])
  for (const [engine, list] of byEngine) {
    const mine = (await Promise.all(list.map((a) => claim(a.id, token)))).filter(Boolean)
    if (!mine.length) continue
    let posted
    try {
      posted = await postAnswers(engine, mine.map((a) => ({ id: a.id, prompt: a.prompt, locationCode: run.locationCode, languageCode: run.languageCode })), { projectId: run.projectId })
    } catch (err) {
      // Nothing was queued: fail them when the account can't pay, else try again in two minutes.
      await db.putMany('ai-answer', mine.map((a) => (accountError(err) ? failed(a, err.message) : { ...a, claimBy: null, nextReadAt: Date.now() + 2 * MIN })))
      if (accountError(err)) throw err
      continue
    }
    const at = Date.now()
    await db.putMany('ai-answer', mine.map((a, i) => {
      const p = posted[i]
      const attempts = (a.attempts ?? 0) + 1
      if (p.taskId) return { ...a, claimBy: null, taskId: p.taskId, attempts, postedAt: at, reads: 0, nextReadAt: at + READ_STEPS[0] * MIN, costUsd: (a.costUsd ?? 0) + p.cost }
      return p.error.retry && attempts < MAX_ATTEMPTS ? { ...a, claimBy: null, attempts } : failed({ ...a, attempts }, p.error.message)
    }))
  }
}

/** Reads due queued answers (free); one still missing after the last step is marked late and read half-hourly for three days. */
async function readDue(run, answers, deadline) {
  for (const a of answers) {
    const now = Date.now()
    const waiting = a.status === 'pending' && a.taskId
    const late = a.status === 'failed' && a.late && a.taskId && now < a.postedAt + LATE_MS
    if (!(waiting || late) || (a.nextReadAt ?? 0) > now) continue
    if (now > deadline) return true
    const res = await readAnswer(a.engine, a.taskId, { projectId: run.projectId }).catch(() => null)
    if (!res) continue
    const reads = (a.reads ?? 0) + 1
    let next
    if (res.state === 'done') next = completed(a, res.answer, run, 0)
    else if (res.state === 'failed') next = waiting && res.error.retry && a.attempts < MAX_ATTEMPTS ? { ...a, taskId: null, postedAt: null, nextReadAt: null } : failed(a, res.error.message, { late: false })
    else if (late) next = { ...a, nextReadAt: now + 30 * MIN }
    else next = reads < READ_STEPS.length ? { ...a, reads, nextReadAt: a.postedAt + READ_STEPS[reads] * MIN } : failed(a, NOT_ARRIVED, { reads, late: true, nextReadAt: now + 30 * MIN })
    await db.put('ai-answer', next)
  }
  return false
}

const CUT_OFF = 'This answer was cut off while it was collected. It wasn’t asked again, so it isn’t paid for twice.'

/** Moves a run on (the job and an open page both call it): { run, left: work cut short, nextAt }. Live answers start
 * before `deadline` and end by `liveUntil`, which a caller stopped within two minutes sets. */
export async function advanceRun(runId, { deadline = Date.now() + 15_000, liveUntil = Infinity } = {}) {
  let run = await db.get('ai-run', runId)
  if (!run) return { run: null, left: false, nextAt: Infinity }
  const token = db.newId()
  const wasActive = isActive(run)
  const fail = (a, message, test) => db.update('ai-answer', a.id, (cur) => (cur.status === 'pending' && test(cur) ? failed(cur, message) : cur))
  let left = false
  try {
    if (wasActive) {
      for (const a of await runAnswers(runId)) if (a.status === 'pending' && a.claimBy && a.claimedAt < Date.now() - CLAIM_STALE_MS) await fail(a, CUT_OFF, (cur) => cur.claimBy === a.claimBy)
      if (!run.live) await postQueued(run, await runAnswers(runId), token)
      const live = (await runAnswers(runId)).filter((a) => a.status === 'pending' && !a.claimBy && !a.taskId && (run.live || !canQueue(a.engine)))
      for (let i = 0; i < live.length && !left; i += LIVE_AT_ONCE) {
        if (Date.now() > deadline - 5_000 || liveUntil - Date.now() < LIVE_MIN_MS) left = true
        else await Promise.all(live.slice(i, i + LIVE_AT_ONCE).map(async (a) => (await claim(a.id, token)) && collectLive(await db.get('ai-answer', a.id), run, liveUntil)))
      }
    }
    left = (await readDue(run, await runAnswers(runId), deadline)) || left
  } catch (err) {
    if (!accountError(err)) throw err
    for (const a of await runAnswers(runId)) await fail(a, err.message, (cur) => !cur.claimBy && !cur.taskId)
  }
  const answers = await runAnswers(runId)
  if (run.status === 'queued' && answers.some((a) => a.taskId || a.status !== 'pending')) await db.update('ai-run', runId, (r) => ({ ...r, status: r.status === 'queued' ? 'running' : r.status }))
  if (wasActive || answers.some((a) => a.late)) await finishIfDone(runId)
  run = await db.get('ai-run', runId)
  if (!isActive(run) && !(run.lateUntil > Date.now())) await editActive((ids) => ids.filter((id) => id !== runId))
  const nextAt = Math.min(Infinity, ...answers.filter((a) => a.status === 'pending' || (a.late && a.taskId)).map((a) => a.nextReadAt ?? 0))
  return { run, left, nextAt }
}

/** Starts due scheduled checks; the schedule steps on first, so a failing start never repeats every quarter hour. */
async function startDue(said) {
  for (const tracker of await db.list('ai-tracker')) {
    if (!tracker.enabled || !(tracker.nextCheckAt <= Date.now())) continue
    if (!(await getProject(tracker.projectId))) {
      await db.remove('ai-tracker', tracker.id)
      continue
    }
    await db.update('ai-tracker', tracker.id, (t) => ({ ...t, nextCheckAt: nextCheckAt(t.scheduleInterval, { previous: t.nextCheckAt }) }))
    const reason = await startRun(tracker.projectId, { trigger: 'scheduled' }).then(() => said.push('started a scheduled check') && null, (err) => (err.reason === 'RUN_IN_PROGRESS' ? null : err.reason ?? (accountError(err) ? 'INSUFFICIENT_CREDITS' : 'START_FAILED')))
    await db.update('ai-tracker', tracker.id, (t) => ({ ...t, lastSkipReason: reason }))
  }
}

/** Once a day: drops checks older than 13 months and re-lists runs that dropped off the active list. */
async function prune() {
  if (Date.now() - (await db.setting('ai:pruned', 0)) < DAY) return
  await db.setSetting('ai:pruned', Date.now())
  const active = new Set(await db.setting(ACTIVE, []))
  for (const r of await db.list('ai-run')) {
    if (Date.now() - r.at > 395 * DAY && !isActive(r)) await db.removeWhere('ai-answer', { parentId: r.id }).then(() => db.remove('ai-run', r.id))
    else if ((isActive(r) || r.lateUntil > Date.now()) && !active.has(r.id)) await editActive((ids) => [...ids, r.id])
  }
}

/** The background job's AI part: due scheduled checks, then every open run moved on. Returns { summary, again }. */
export async function runAiJobs({ deadline = Date.now() + 15_000 } = {}) {
  const said = []
  let again = false
  let soonest = Infinity
  await prune().catch(() => undefined)
  await startDue(said)
  for (const runId of await db.setting(ACTIVE, [])) {
    if (Date.now() > deadline) {
      again = true
      break
    }
    const before = await db.get('ai-run', runId)
    // Atelier stops a job run 60 seconds in, 40 after the deadline svc/jobs.js gives: a live answer ends before that.
    const { run, left, nextAt } = await advanceRun(runId, { deadline, liveUntil: deadline + 35_000 })
    if (!run) await editActive((ids) => ids.filter((id) => id !== runId))
    else if (isActive(before) && !isActive(run)) said.push(`finished a check (${run.tally.completed}/${run.tally.expected} answers)`)
    again ||= left
    soonest = Math.min(soonest, nextAt)
  }
  return { summary: said.length ? `AI visibility: ${said.join(', ')}.` : '', again: sooner(again, againAt(soonest)) }
}

// ---- reading ----

/** One prompt's answers across checks, newest first. */
export const promptHistory = async (projectId, promptId, limit = 50) => (await db.list('ai-answer', { projectId, filter: (a) => a.promptId === promptId })).sort((a, b) => b.at - a.at).slice(0, limit)

/** The trend over finished baseline and scheduled checks; market and brand are in each cell's key, so a new setup reads as scope_changed. */
export const trendFor = async (projectId, days = 28) => trend((await checkRuns(projectId)).filter((r) => r.trigger !== 'manual'), { days })

/** The dashboard card: the newest finished check's rates against the one before. IndexedDB only. */
export async function overview(projectId) {
  const [tracker, runs] = await Promise.all([getTracker(projectId), checkRuns(projectId)])
  if (!tracker) return null
  const done = runs.filter((r) => r.cells && !isActive(r))
  const note = runs.some(isActive) ? 'A check is running.' : tracker.enabled ? `Next check ${new Date(tracker.nextCheckAt).toLocaleDateString()}` : 'Scheduled checks are off.'
  if (!done.length) return { title: 'AI visibility', href: 'prompts', stats: [{ label: 'Prompts tracked', value: activePrompts(await listPrompts(projectId)).length }], note }
  const [now, before] = [ownRates(done[0]), done[1] ? ownRates(done[1]) : null]
  const change = (k) => (now[k] !== null && before?.[k] !== null && before?.[k] !== undefined ? now[k] - before[k] : undefined)
  return {
    title: 'AI visibility',
    href: 'prompts',
    stats: [
      { label: 'Named in AI answers', value: now.m === null ? '–' : `${now.m}%`, change: change('m'), tone: now.m === null ? undefined : now.m >= 50 ? 'success' : now.m >= 20 ? 'warning' : 'danger' },
      { label: 'Your site cited', value: now.c === null ? '–' : `${now.c}%`, change: change('c') },
      { label: 'Answers read', value: now.n },
    ],
    note,
    updatedAt: done[0].completedAt ?? done[0].at,
  }
}
