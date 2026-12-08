/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// seo-ai-visibility: OpenSEO's AI visibility MCP tools on the app's own logic. Nothing here asks the person: paid calls
// take the ceiling they approved (maxCostUsd) and report costUsd; checks are queued and finish in the background job.
import * as db from '/app/core/db.js'
import { country, languageLabel } from '/app/core/markets.js'
import { canQueue } from '/app/features/ai/engines.js'
import * as ai from '/app/features/ai/logic.js'
import * as look from '/app/features/ai/lookups.js'
import { DEFAULT_TOPIC, ENGINES, MODEL_PROMPT_MAX, engineMissesCountry, promptIsBranded, usesModelApi } from '/app/features/ai/match.js'
import { answersJson, coverage, exportCsv, filterRows, promptRows, rowOf, runTally, shareOfVoice, sourceRows, summarizeBrands } from '/app/features/ai/results.js'
import { loadContext } from '/app/features/context/logic.js'
import { researchWebsite, resolveProject, saveWebsiteSetup } from '/app/features/projects/logic.js'

const iso = (ms) => (ms ? new Date(ms).toISOString() : null)
const round = (n) => Math.round((n ?? 0) * 1e4) / 1e4
const url = (pid, query = '') => `atelier://apps/seo#/p/${encodeURIComponent(pid)}/prompts${query}`
const project = (input) => resolveProject(input.project)
const ceiling = (cost, max, what) => {
  if (!(Number(max) >= cost - 1e-9)) throw new Error(`${what} costs about $${cost.toFixed(2)}. Ask the person, then pass maxCostUsd of at least that.`)
}

/** A check as the companion reads it. */
function runView(run, answers) {
  const tally = answers ? runTally(answers) : run.tally ?? { expected: run.expected }
  return { runId: run.id, status: run.status, trigger: run.trigger, live: Boolean(run.live), ...tally, startedAt: iso(run.at), completedAt: iso(run.completedAt), costUsd: round(run.costUsd), estimateUsd: round(run.estimateUsd), pollAfterSeconds: ai.isActive(run) ? 60 : null, url: url(run.projectId, `?run=${run.id}`) }
}

async function trackerView(pid) {
  const [t, prompts, runs, brands] = await Promise.all([ai.getTracker(pid), ai.listPrompts(pid), ai.checkRuns(pid), ai.trackerBrands(pid)])
  const answered = new Set(runs.flatMap((r) => (r.cells ?? []).filter((c) => c[2] === 1).map((c) => c[0])))
  return {
    configured: Boolean(t),
    tracker: t && { enabled: t.enabled, scheduleInterval: t.scheduleInterval, scheduleTime: t.scheduleTime, nextCheckAt: t.enabled ? iso(t.nextCheckAt) : null, engines: t.engines, locationCode: t.locationCode, languageCode: t.languageCode, market: `${country(t.locationCode)?.label ?? t.locationCode} · ${languageLabel(t.languageCode)}`, aliases: t.aliases ?? [], notify: Boolean(t.notify), lastSkipReason: t.lastSkipReason ?? null },
    brands: brands.map(({ name, domain, own }) => ({ name, domain, own })),
    topics: ai.topicsOf(prompts),
    prompts: prompts.filter((p) => !p.archived).map((p) => ({ id: p.id, text: p.text, topic: p.topic || DEFAULT_TOPIC, paused: Boolean(p.paused), branded: promptIsBranded(p.text, brands[0]), hasResults: answered.has(p.id) })),
    archivedPrompts: prompts.filter((p) => p.archived).length,
    engines: ENGINES.map((e) => ({ engine: e, collectsHere: !engineMissesCountry(e, t?.locationCode ?? 2840), queued: canQueue(e), maxPromptChars: usesModelApi(e) ? MODEL_PROMPT_MAX : 2000 })),
    recentRuns: runs.slice(0, 5).map((r) => runView(r)),
    estimate: t ? ai.estimate(ai.activePrompts(prompts), ai.usableEngines(t), t.scheduleInterval) : null,
    url: url(pid),
  }
}

/** The run asked for, else the newest baseline or scheduled check, else the newest. */
async function pickRun(pid, runId) {
  const runs = await ai.checkRuns(pid)
  const run = runId ? runs.find((r) => r.id === runId) : runs.find((r) => r.trigger !== 'manual' && !ai.isActive(r)) ?? runs[0]
  if (!run) throw new Error(runId ? 'There is no such check in this project. get_ai_visibility_tracker lists recent ones.' : 'No check has run yet. Call run_ai_visibility_check first.')
  return run
}

async function scoped(input) {
  const p = await project(input)
  const run = await pickRun(p.id, input.runId)
  const answers = await ai.runAnswers(run.id)
  const rows = filterRows(answers.map(rowOf), { topic: input.topic ?? null, engines: input.engines ?? null, branded: input.branded ?? 'neutral' })
  return { p, run, answers, rows, gap: input.competitorGap ? filterRows(rows, { branded: 'all', competitorGap: true }) : rows }
}

export async function get_ai_visibility_tracker(input) {
  return trackerView((await project(input)).id)
}

export async function save_ai_visibility_tracker(input) {
  const p = await project(input)
  const { created, changed } = await ai.saveTracker(p.id, input)
  return { created, changed, ...(await trackerView(p.id)), note: 'Saving spends nothing. Scheduled checks spend credits: see estimate.' }
}

export async function estimate_ai_visibility_cost(input) {
  const p = await project(input)
  const tracker = await ai.getTracker(p.id)
  let prompts = await ai.listPrompts(p.id)
  if (input.prompts || input.archivePromptIds) {
    const { changed, created } = ai.applyPatch(p.id, prompts, input)
    prompts = [...prompts.map((x) => changed.find((c) => c.id === x.id) ?? x), ...created]
  }
  const engines = ai.usableEngines({ engines: input.engines ?? tracker?.engines ?? ai.DEFAULT_ENGINES, locationCode: input.locationCode ?? tracker?.locationCode ?? p.locationCode })
  const chosen = ai.activePrompts(prompts).filter((x) => !input.promptIds || input.promptIds.includes(x.id))
  return { ...ai.estimate(chosen, engines, input.scheduleInterval ?? tracker?.scheduleInterval ?? 'weekly'), note: 'Raw DataForSEO prices; an answer that fails and is retried can cost a little more.' }
}

export async function set_ai_visibility_schedule(input) {
  const p = await project(input)
  const tracker = await ai.getTracker(p.id)
  if (input.enabled && tracker && !(await ai.checkRuns(p.id)).some((r) => r.trigger !== 'manual')) ceiling(ai.estimate(ai.activePrompts(await ai.listPrompts(p.id)), ai.usableEngines(tracker)).costUsd, input.maxCostUsd, 'Turning the schedule on runs a first check now, which')
  const { run } = await ai.setSchedule(p.id, input)
  return { ...(await trackerView(p.id)), baselineRun: run && runView(run) }
}

export async function run_ai_visibility_check(input) {
  const p = await project(input)
  const run = await ai.startRun(p.id, { trigger: 'manual', promptIds: input.promptIds ?? null, maxCostUsd: input.maxCostUsd, live: Boolean(input.live) })
  return { run: runView(run), note: `Answers arrive over a few minutes${input.live ? ' while Atelier is open' : ''}. Poll get_ai_visibility_run no more than once a minute.` }
}

export async function get_ai_visibility_run(input) {
  const p = await project(input)
  let run = await pickRun(p.id, input.runId)
  // Live answers are left to the job and the open page: one can take two minutes, longer than this call may.
  if (ai.isActive(run)) run = (await ai.advanceRun(run.id, { deadline: Date.now() + 15_000, liveUntil: 0 })).run ?? run
  return { run: runView(run, await ai.runAnswers(run.id)) }
}

export async function get_ai_visibility_results(input) {
  const { p, run, rows, gap } = await scoped(input)
  const prompts = (await ai.listPrompts(p.id)).filter((x) => gap.some((r) => r.promptId === x.id))
  const offset = input.offset ?? 0
  const limit = input.limit ?? 50
  const list = promptRows(prompts, gap)
  return {
    run: runView(run),
    coverage: coverage(rows),
    brands: summarizeBrands(gap).map(({ positionTotal, positionCount, ...b }) => ({ ...b, averagePosition: positionCount ? Math.round((positionTotal / positionCount) * 10) / 10 : null })),
    shareOfVoice: shareOfVoice(gap),
    prompts: list.slice(offset, offset + limit).map((x) => ({ promptId: x.id, text: x.text, topic: x.topic, branded: x.branded, mentionRate: x.mentionRate, citationRate: x.citationRate, competitorsNamed: x.competitors.slice(0, 5), answers: Object.values(x.byEngine).map((r) => ({ answerId: r.id, engine: r.engine, status: r.answerStatus ?? r.status, mentioned: Boolean(r.brands.find((b) => b.own)?.mentioned), cited: Boolean(r.brands.find((b) => b.own)?.cited), error: r.error })) })),
    totalPrompts: list.length,
    nextOffset: offset + limit < list.length ? offset + limit : null,
    note: 'Rates count answered collections only; failed ones are coverage, not lost visibility. Branded prompts are left out unless branded is "branded" or "all".',
  }
}

export async function get_ai_visibility_answer(input) {
  const p = await project(input)
  const a = await db.get('ai-answer', input.answerId)
  if (a?.projectId !== p.id) throw new Error('There is no such answer in this project. get_ai_visibility_results lists answer ids.')
  const max = input.maxChars ?? 12_000
  return { answerId: a.id, runId: a.parentId, prompt: a.prompt, topic: a.topic, engine: a.engine, status: a.status, error: a.error ?? null, collectedAt: iso(a.collectedAt), modelName: a.modelName ?? null, brands: a.brands ?? [], citations: a.citations ?? [], fanOut: a.fanOut ?? [], answerMarkdown: a.markdown ? a.markdown.slice(0, max) : null, truncated: (a.markdown?.length ?? 0) > max }
}

export async function get_ai_visibility_sources(input) {
  const { run, answers, gap } = await scoped(input)
  const rows = sourceRows(gap, new Map(answers.map((a) => [a.id, a.citations ?? []])), { groupBy: input.groupBy ?? 'url', ownership: input.ownership ?? 'all' })
  return { run: runView(run), sources: rows.slice(0, input.limit ?? 50), total: rows.length }
}

export async function get_ai_visibility_trend(input) {
  const p = await project(input)
  return { ...(await ai.trendFor(p.id, input.days ?? 28)), note: 'Changes are given only when comparison is "comparable": both periods collected at least 90% of their answers on the same prompts, engines, market and brand.' }
}

export async function export_ai_visibility_data(input) {
  const { run, answers } = await scoped({ ...input, branded: 'all' })
  if (input.format !== 'json') return { format: 'csv', run: runView(run, answers), content: exportCsv(answers) }
  return { format: 'json', run: runView(run, answers), brands: run.brands, answers: answersJson(answers) }
}

export async function get_ai_research_keywords(input) {
  return look.researchKeywords((await project(input)).id)
}

export async function update_ai_research_keywords(input) {
  return look.updateResearchKeywords((await project(input)).id, input)
}

export async function research_ai_visibility_prompts(input) {
  const p = await project(input)
  const out = await look.researchPrompts(p.id, input.keyword)
  await look.updateResearchKeywords(p.id, { add: [input.keyword] })
  return { ...out, prompts: out.prompts.slice(0, input.limit ?? 50), total: out.prompts.length }
}

export async function generate_ai_visibility_prompts(input) {
  return look.generatePrompts((await project(input)).id, input)
}

/** Keywords and starter tracking from the website (OpenSEO's complete_ai_research_setup); no answer is bought. */
export async function complete_ai_research_setup(input) {
  const p = await project(input)
  if (await ai.getTracker(p.id)) return { status: 'ready', ...(await look.researchKeywords(p.id)), seededTracking: false }
  let ctx = await loadContext(p.id)
  const reviewed = (c) => Boolean(c.sections?.business_overview) && c.competitors?.length > 0
  if (!ctx.suggestedTopics?.length || !reviewed(ctx)) {
    const draft = await researchWebsite(p, { ask: false })
    if (!reviewed(ctx)) return { status: 'review', review: { ...draft, preserveCompetitors: ctx.competitors?.length > 0 }, costUsd: draft.costUsd ?? 0, note: 'Nothing is saved yet. Review this draft with the person, save what they confirm with save_project_website_setup (service seo-projects), then call this again.' }
    await saveWebsiteSetup(p.id, draft, 'companion')
    ctx = await loadContext(p.id)
  }
  const topics = (ctx.suggestedTopics ?? []).slice(0, 3)
  if (topics.length) await ai.saveTracker(p.id, { engines: ['chatgpt'], prompts: topics.flatMap((tp) => tp.prompts.map((text) => ({ text, topic: tp.name }))) })
  return { status: 'ready', ...(await look.researchKeywords(p.id)), seededTracking: topics.length > 0, note: topics.length ? 'Tracking ChatGPT weekly, first check in about a week. Nothing was bought.' : undefined }
}

export async function explore_prompt(input) {
  const p = await project(input)
  const models = input.models ?? ['chat_gpt']
  ceiling(look.exploreUsd(models, input.webSearch ?? true), input.maxCostUsd, 'Asking these models')
  return look.explorePrompt(p.id, input)
}

export async function lookup_ai_brand_mentions(input) {
  const p = await project(input)
  ceiling(look.lookupUsd(input.competitors?.length ?? 0), input.maxCostUsd, 'A brand lookup')
  return look.brandLookup(p.id, { query: input.query ?? p.domain, competitors: input.competitors ?? [], scope: input.scope ?? null })
}

export async function get_ai_keyword_volume(input) {
  const p = await project(input)
  ceiling(look.volumeUsd(input.keywords.length), input.maxCostUsd, 'AI search volume for these keywords')
  return look.aiKeywordVolume(p.id, input.keywords, input)
}

/** Explorer questions and brand lookups kept in the app: listed, or one in full, free. */
export async function get_saved_ai_lookups(input) {
  const list = await look.savedLookups((await project(input)).id, input.type)
  if (!input.lookupId) return { lookups: list.map((r) => ({ lookupId: r.id, type: r.type, label: look.lookupLabel(r), params: r.params, costUsd: round(r.costUsd), savedAt: iso(r.at) })) }
  const r = list.find((x) => x.id === input.lookupId)
  if (!r) throw new Error('There is no such saved lookup in this project. get_saved_ai_lookups lists them.')
  return { lookupId: r.id, type: r.type, params: r.params, savedAt: iso(r.at), result: r.result }
}

export async function delete_saved_ai_lookup(input) {
  const list = await look.savedLookups((await project(input)).id)
  if (!list.some((r) => r.id === input.lookupId)) throw new Error('There is no such saved lookup in this project.')
  await look.forgetLookup(input.lookupId)
  return { deleted: input.lookupId }
}
