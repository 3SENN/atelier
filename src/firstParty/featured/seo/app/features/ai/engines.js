/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Asking the engines through DataForSEO: ChatGPT and Gemini as their apps show them, Google's AI answers from its
// results, Claude and Perplexity from their APIs. Queued (task_post, read later) except Perplexity, which is live only;
// a live check (Run now, live) asks every engine live, one prompt per call, at the higher live price.
// Every call is billed, so failed tasks come back (allowFailed) and the run logic decides whether to pay again.
import { DfsError, IN_PROGRESS, get, post } from '../../core/dfs.js'
import { isoOf, modelTakesCountry, parseLlmResponse, parseScraperAnswer, pickModel, providerLanguage } from './match.js'

export const FEATURE = 'ai'
/** DataForSEO's own hiccups: worth paying for again (up to three tries). */
const RETRYABLE = new Set([40101, 40103, 50000, 50301, 50302, 50303, 50304, 50401, 50402])
const SCRAPER = { read: 'task_get/advanced' }
const ROUTES = {
  chatgpt: { base: 'ai_optimization/chat_gpt/llm_scraper', ...SCRAPER },
  gemini: { base: 'ai_optimization/gemini/llm_scraper', ...SCRAPER },
  google_ai_overview: { base: 'serp/google/organic', ...SCRAPER },
  google_ai_mode: { base: 'serp/google/ai_mode', ...SCRAPER },
  claude: { base: 'ai_optimization/claude/llm_responses', read: 'task_get', model: 'claude' },
  perplexity: { base: 'ai_optimization/perplexity/llm_responses', model: 'perplexity' },
}
export const canQueue = (engine) => Boolean(ROUTES[engine]?.read)
/** No key, a refused key or an empty balance: stops a whole run. */
export const accountError = (err) => err instanceof DfsError && (err.code === 'NO_KEY' || err.status === 401 || err.status === 402)

/** The model a provider is asked, from DataForSEO's free catalog (kept a day). */
export async function modelName(slug) {
  const res = await get(`ai_optimization/${slug}/llm_responses/models`, { feature: FEATURE, cacheMs: 86_400_000 }).catch(() => null)
  return pickModel(slug, (res?.tasks[0]?.result ?? []).map((m) => (typeof m === 'string' ? m : m?.model_name)).filter((n) => typeof n === 'string'))
}

/** An LLM Responses task: web search on, and the country when the model can use it. */
export function modelTask(slug, { prompt, model, webSearch = true, iso = '', tag }) {
  const task = { user_prompt: prompt, model_name: model, web_search: webSearch, max_output_tokens: 4096, tag }
  if (webSearch && slug === 'claude') task.force_web_search = true
  if (webSearch && iso && modelTakesCountry(slug, iso)) task.web_search_country_iso_code = iso
  return task
}

/** One answer's task: item is { id, prompt, locationCode, languageCode }. The scrapers decode % and + once more. */
async function answerTask(engine, item) {
  const route = ROUTES[engine]
  if (route.model) return modelTask(route.model, { prompt: item.prompt, model: await modelName(route.model), iso: isoOf(item.locationCode), tag: item.id })
  const task = { keyword: String(item.prompt).replaceAll('%', '%25').replaceAll('+', '%2B'), location_code: Number(item.locationCode), language_code: providerLanguage(engine, item.languageCode), tag: item.id }
  return engine === 'google_ai_overview' ? { ...task, depth: 10, load_async_ai_overview: true } : task
}

const failure = (task) => ({ message: String(task?.status_message ?? 'DataForSEO could not collect this answer.').slice(0, 300), retry: RETRYABLE.has(task?.status_code) })
const UNREADABLE = { message: 'DataForSEO sent an answer we could not read.', retry: false }

/** A finished task as { answer } or { error }. */
function outcome(engine, task) {
  if (!task || (task.status_code !== 20000 && task.status_code !== 40102)) return { error: failure(task) }
  const raw = task.result?.[0] ?? null
  const answer = ROUTES[engine].model ? raw && parseLlmResponse(raw) : parseScraperAnswer(raw, engine)
  return answer ? { answer } : { error: UNREADABLE }
}

/** Queues answers, 100 per call: per item { taskId, cost } or { error }. */
export async function postAnswers(engine, items, { projectId } = {}) {
  const out = []
  for (let i = 0; i < items.length; i += 100) {
    const batch = items.slice(i, i + 100)
    const res = await post(`${ROUTES[engine].base}/task_post`, await Promise.all(batch.map((item) => answerTask(engine, item))), { feature: FEATURE, projectId, allowFailed: true })
    const byTag = new Map(res.tasks.map((t) => [t.data?.tag, t]))
    batch.forEach((item, j) => {
      const task = byTag.get(item.id) ?? res.tasks[j]
      out.push(task?.id && (task.status_code === 20100 || task.status_code === 20000) ? { taskId: task.id, cost: Number(task.cost) || 0 } : { error: failure(task) })
    })
  }
  return out
}

/** Reads a queued answer (free): { state: pending | done | failed, answer?, error? }. */
export async function readAnswer(engine, taskId, { projectId } = {}) {
  const route = ROUTES[engine]
  const { tasks } = await get(`${route.base}/${route.read}/${encodeURIComponent(taskId)}`, { feature: FEATURE, projectId, allowFailed: true })
  if (!tasks[0] || IN_PROGRESS.has(tasks[0].status_code)) return { state: 'pending' }
  const o = outcome(engine, tasks[0])
  return o.answer ? { state: 'done', answer: o.answer } : { state: 'failed', error: o.error }
}

/** One answer asked live (Perplexity always, the others in a live check): { answer, cost } or { error, cost }; account errors throw. */
export async function liveAnswer(engine, item, { projectId, timeoutMs = 120_000 } = {}) {
  const route = ROUTES[engine]
  const res = await post(`${route.base}/live${route.model ? '' : '/advanced'}`, [await answerTask(engine, item)], { feature: FEATURE, projectId, allowFailed: true, timeoutMs })
  return { ...outcome(engine, res.tasks[0]), cost: Number(res.tasks[0]?.cost ?? res.cost) || 0 }
}

/** A live LLM Responses answer (Prompt explorer). cacheMs 1 forces a fresh, paid answer and stores it over the old one. */
export async function llmResponse(slug, { prompt, webSearch = true, iso = '', projectId, cacheMs = 0 }) {
  const model = await modelName(slug)
  const res = await post(`ai_optimization/${slug}/llm_responses/live`, [modelTask(slug, { prompt, model, webSearch, iso })], { feature: FEATURE, projectId, cacheMs, timeoutMs: 120_000 })
  const result = res.tasks[0]?.result?.[0]
  return { answer: result ? parseLlmResponse(result) : null, model, cost: res.cost, cached: Boolean(res.cached) }
}
