/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The DataForSEO client. The person's key never reaches this code: it is an
// Atelier secret (DATAFORSEO_KEY, or TREG_TOKEN for treg.to, which resells
// the same calls), and Atelier adds it to requests to those hosts only.
//
// In the app's pages the call goes straight to the API (DataForSEO answers
// CORS for any origin); in the hidden tool host, where pack code can't
// connect itself, it goes through atelier.fetch. Either way every answer's
// cost goes in the ledger, calls run a few at a time, and answers can be
// cached so asking again costs nothing. A call is sent again only when that
// can't be billed twice: free reads (GET) after a passing failure, and any
// call DataForSEO refused (429) or answered with a failure it says cost
// nothing. A call that ran out of time may already be billed, so it never is.
import { cacheGet, cachePut, ledgerAdd } from './db.js'
import { t } from './i18n.js'

const DFS_BASE = 'https://api.dataforseo.com/v3/'
const TREG_BASE = 'https://treg.to/call/dataforseo/'

export const KEYS = { dataforseo: 'DATAFORSEO_KEY', treg: 'TREG_TOKEN' }

/** DataForSEO's own failures (on an HTTP 200), worth trying again a moment later. */
const UPSTREAM_FLAKES = new Set([40101, 40103, 50000, 50301, 50302, 50303, 50304, 50401, 50402])
/** A task that is still running (task_get before it's ready). */
export const IN_PROGRESS = new Set([20100, 40601, 40602])
/** "No search results": an empty answer, not an error. */
const EMPTY_OK = new Set([40102])

export class DfsError extends Error {
  constructor(message, { code = null, status = null, path = '', retry = false } = {}) {
    super(message)
    this.name = 'DfsError'
    this.code = code
    this.status = status
    this.path = path
    this.retry = retry
  }
}

const bridge = () => globalThis.atelier ?? null
/** The tool host lives under /__atelier/; there only atelier.fetch connects. */
const direct = () => !globalThis.location?.pathname?.startsWith('/__atelier/')

let provider = null
/** Which account answers: DataForSEO's own key, else treg; null when neither is set. */
export async function activeProvider({ fresh = false } = {}) {
  if (provider && !fresh) return provider
  const status = (await bridge()?.secrets?.status?.()) ?? {}
  provider = status[KEYS.dataforseo] ? 'dataforseo' : status[KEYS.treg] ? 'treg' : null
  return provider
}

/** Whether a key is set; asks the person for one (opening the pack's Keys) when ask is true. */
export async function ensureKey({ ask = false } = {}) {
  if (await activeProvider({ fresh: true })) return true
  if (!ask || !bridge()?.secrets) return false
  const answer = await bridge().secrets.request(KEYS.dataforseo)
  return Boolean(answer?.set) && Boolean(await activeProvider({ fresh: true }))
}

// A few calls at a time: DataForSEO allows plenty, but a page shouldn't flood it.
const MAX_IN_FLIGHT = 6
let inFlight = 0
const waiting = []
async function slot(fn) {
  if (inFlight >= MAX_IN_FLIGHT) await new Promise((resolve) => waiting.push(resolve))
  inFlight++
  try {
    return await fn()
  } finally {
    inFlight--
    waiting.shift()?.()
  }
}

async function send(url, method, body, timeoutMs, maxBytes) {
  if (direct()) {
    const res = await fetch(url, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const text = await res.text()
    return { status: res.status, text, treg: res.headers.get('x-treg-error') === '1' }
  }
  const atelier = bridge()
  if (!atelier?.fetch) throw new DfsError(t('This page can’t reach DataForSEO.'))
  const res = await atelier.fetch(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), timeout: timeoutMs, ...(maxBytes ? { maxBytes } : {}) })
  return { status: res.status, text: res.body, treg: res.headers?.['x-treg-error'] === '1' }
}

function httpError(status, text, path, viaTreg) {
  let detail = ''
  try {
    const parsed = JSON.parse(text)
    detail = parsed.status_message || parsed.detail?.error || parsed.detail || ''
  } catch {
    detail = text.slice(0, 200)
  }
  if (status === 401) return new DfsError(viaTreg ? t('treg refused the token. Check it in the pack’s Keys.') : t('DataForSEO refused the key. Check it in the pack’s Keys: it is the “Base64” credential from app.dataforseo.com › API Access.'), { status, path })
  if (status === 402) return new DfsError(viaTreg ? t('Your treg balance is empty. Top up at treg.to.') : t('Your DataForSEO balance is empty. Top up at app.dataforseo.com.'), { status, path })
  if (status === 429) return new DfsError(t('DataForSEO is busy. Try again in a minute.'), { status, path, retry: true })
  if (status >= 500) return new DfsError(t('DataForSEO is not answering right now. Try again in a minute.'), { status, path, retry: true })
  return new DfsError(`${t('DataForSEO said:')} ${String(detail || status)}`, { status, path })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** A stable text for a request, for the cache. */
function cacheKey(path, body) {
  return `${path}\n${JSON.stringify(body)}`
}

/**
 * Calls DataForSEO: post('dataforseo_labs/google/keyword_ideas/live', [task], options).
 * Returns { tasks, cost, cached }: each task as DataForSEO sends it
 * ({ id, status_code, status_message, cost, result }), with failed tasks
 * thrown unless allowFailed. Options:
 * - feature, projectId: what the spend is noted under (the ledger);
 * - cacheMs: reuse an answer this young (0 = always ask);
 * - timeoutMs: how long to wait (live AI answers and Lighthouse are slow);
 * - allowFailed: return failed tasks instead of throwing (task_post batches);
 * - maxBytes: room for a big answer through atelier.fetch (16 MB at most).
 */
export async function post(path, tasks, { feature = 'other', projectId = null, cacheMs = 0, timeoutMs = 60_000, allowFailed = false, method = 'POST', maxBytes = 0 } = {}) {
  const key = cacheKey(path, tasks)
  if (cacheMs > 0) {
    const hit = await cacheGet(key, cacheMs).catch(() => null)
    if (hit) return { ...hit.value, cost: 0, cached: true, cachedAt: hit.at }
  }
  const which = await activeProvider()
  if (!which) throw new DfsError(t('Add your DataForSEO key first (Settings › DataForSEO).'), { code: 'NO_KEY', path })
  const url = (which === 'treg' ? TREG_BASE : DFS_BASE) + path.replace(/^\/+/, '').replace(/^v3\//, '')
  let attempt = 0
  for (;;) {
    let res
    try {
      res = await slot(() => send(url, method, method === 'GET' ? undefined : tasks, timeoutMs, maxBytes))
    } catch (err) {
      if (method === 'GET' && attempt < 2 && (err?.name === 'TimeoutError' || err?.name === 'TypeError')) {
        attempt++
        await sleep(400 * attempt)
        continue
      }
      if (err?.name === 'TimeoutError') throw new DfsError(t('DataForSEO took too long to answer. Try again.'), { path, retry: true })
      throw err instanceof DfsError ? err : new DfsError(err?.message ?? String(err), { path })
    }
    if (res.status !== 200) {
      const error = httpError(res.status, res.text, path, which === 'treg')
      if (error.retry && attempt < 2 && (method === 'GET' || res.status === 429)) {
        attempt++
        await sleep(800 * attempt)
        continue
      }
      throw error
    }
    let data
    try {
      data = JSON.parse(res.text)
    } catch {
      throw new DfsError(t('DataForSEO sent an answer that isn’t JSON.'), { path })
    }
    const cost = Number(data.cost ?? 0) || 0
    if (cost > 0) await ledgerAdd({ path, cost, feature, projectId, tasks: data.tasks_count ?? tasks?.length ?? 1 }).catch(() => undefined)
    if (data.status_code !== 20000) {
      if (UPSTREAM_FLAKES.has(data.status_code) && attempt < 2 && (method === 'GET' || cost === 0)) {
        attempt++
        await sleep(800 * attempt)
        continue
      }
      throw new DfsError(`${t('DataForSEO said:')} ${data.status_message ?? data.status_code}`, { code: data.status_code, path })
    }
    const out = []
    for (const task of data.tasks ?? []) {
      const ok = task.status_code === 20000 || (method === 'POST' && /task_post$/.test(path) && task.status_code === 20100) || EMPTY_OK.has(task.status_code) || IN_PROGRESS.has(task.status_code)
      if (!ok && !allowFailed) {
        if (UPSTREAM_FLAKES.has(task.status_code) && attempt < 2 && (data.tasks?.length ?? 0) === 1 && (method === 'GET' || cost === 0)) {
          attempt++
          await sleep(800 * attempt)
          out.length = 0
          break
        }
        throw new DfsError(`${t('DataForSEO said:')} ${task.status_message ?? task.status_code}`, { code: task.status_code, path })
      }
      out.push({ ...task, result: task.result ?? [] })
    }
    if (out.length === 0 && (data.tasks?.length ?? 0) > 0) continue
    const value = { tasks: out, cost }
    if (cacheMs > 0 && out.every((x) => x.status_code === 20000 || EMPTY_OK.has(x.status_code))) await cachePut(key, value, { path }).catch(() => undefined)
    return { ...value, cached: false }
  }
}

/** One live task's first result object (most live endpoints answer one), or null. */
export async function live(path, task, options = {}) {
  const { tasks, cost, cached } = await post(path, [task], options)
  const first = tasks[0]
  return { result: first?.result?.[0] ?? null, results: first?.result ?? [], cost, cached, task: first ?? null }
}

/** A GET endpoint (appendix, locations, task_get, tasks_ready). */
export async function get(path, options = {}) {
  return post(path, undefined, { ...options, method: 'GET' })
}

/** The account: balance and price table (free). */
export async function account() {
  const { tasks } = await get('appendix/user_data', { feature: 'account' })
  const r = tasks[0]?.result?.[0] ?? null
  return r ? { login: r.login ?? null, balance: r.money?.balance ?? null, limits: r.rates?.limits ?? null, prices: r.price ?? null } : null
}

// ---- small helpers the features share ----

/** A domain the way DataForSEO wants it: example.com, without scheme, www or path. */
export function bareDomain(input) {
  let text = String(input ?? '').trim().toLowerCase()
  if (!text) return ''
  text = text.replace(/^[a-z]+:\/\//, '').replace(/^www\./, '')
  return text.split(/[/?#]/)[0].replace(/:\d+$/, '').replace(/\.$/, '')
}

/** A full https URL for a page or a bare domain. */
export function pageUrl(input) {
  const text = String(input ?? '').trim()
  if (!text) return ''
  return /^https?:\/\//i.test(text) ? text : `https://${text}`
}

/** Keywords from text: one per line or comma, trimmed, lowercased unless keepCase, without duplicates. */
export function keywordList(text, { keepCase = false, max = 1000 } = {}) {
  const seen = new Set()
  const out = []
  for (const raw of String(text ?? '').split(/[\n,]+/)) {
    const k = (keepCase ? raw : raw.toLowerCase()).trim().replace(/\s+/g, ' ')
    if (!k || seen.has(k)) continue
    seen.add(k)
    out.push(k)
    if (out.length >= max) break
  }
  return out
}
