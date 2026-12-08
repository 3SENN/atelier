/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Rank tracking from OpenSEO: rules, records and read models; checks.js runs a check. A tracker-keyword keeps
// last, best and hist per device, so tables never read rank-result ('kwId.d|m.checkId', at = the check's at).
import * as db from '../../core/db.js'
import { bareDomain } from '../../core/dfs.js'
import { t, wordsFor } from '../../core/i18n.js'
import { country, isoFor, locationLabel } from '../../core/markets.js'
import { assertPlace, keywordMetrics, listSaved, metricsUsd, normalizeTags, resultDomain, serpUsd } from '../keywords/logic.js'

export { runRankJobs } from './checks.js'

export const DEVICES = ['desktop', 'mobile']
export const MAX_KEYWORDS = 5000
export const MAX_COMPETITORS = 10
export const MAX_READS = 2
export const DAY = 86_400_000
export const DURATION_COPY = 'Usually takes about an hour, up to 2 hours.'
export const DELAYED_ERROR = 'Our search data provider didn’t return results in time.'
export const PERIODS = { '1d': 1, '7d': 7, '30d': 30, '90d': 90 }
const SCHEDULES = ['daily', 'weekly', 'monthly', 'manual']
const round = (n) => Math.round(n * 1e4) / 1e4
export const clampDepth = (d) => Math.min(100, Math.max(10, Math.round((Number(d) || 40) / 10) * 10))
export const deviceList = (devices) => (devices === 'both' ? DEVICES : [devices === 'desktop' ? 'desktop' : 'mobile'])
export const isActive = (check) => check?.status === 'pending' || check?.status === 'running'
export const defaultPeriod = (tr) => ({ daily: '1d', monthly: '30d' })[tr?.schedule] ?? '7d'
export const clampThreshold = (n) => Math.min(50, Math.max(1, Math.round(Number(n) || 3)))
const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/

/** Bare domains other than the tracker's own, at most MAX_COMPETITORS; anything else is refused. */
export function cleanCompetitors(list, own) {
  const out = []
  for (const raw of list ?? []) {
    const d = bareDomain(raw)
    if (!d || d === own || out.includes(d)) continue
    if (!DOMAIN.test(d)) throw new Error(t('“{domain}” isn’t a domain such as example.com.', { domain: String(raw).slice(0, 80) }))
    out.push(d)
  }
  if (out.length > MAX_COMPETITORS) throw new Error(t('Track at most {n} competitors.', { n: MAX_COMPETITORS }))
  return out
}

/** OpenSEO's check: DataForSEO has no Google results for this place, so the check doesn't run. */
export const placeError = (tr) => t('Google rankings aren’t available for this tracker’s location ({place}). Copy its keywords to a tracker for another place.', { place: tr.locationName || tr.locationCode })

/**
 * Keywords handed over in the address (research, Search Console). track= has one per line, so a comma stays
 * part of a keyword; add= is the older form: one per line, or comma-separated when it has no line breaks.
 */
export function handedKeywords(query = {}) {
  const { track, add } = query
  const list = track !== undefined ? String(track).split('\n') : add === undefined ? [] : String(add).split(/\n/.test(add) ? '\n' : ',')
  return [...new Set(list.map((k) => k.trim().replace(/\s+/g, ' ')).filter(Boolean))]
}

/** The most a check costs: two reads of each keyword and device (most need one). */
export function estimateCost({ keywords, devices, depth, schedule }) {
  const costUsd = round(MAX_READS * deviceList(devices).length * keywords.reduce((sum, k) => sum + serpUsd(clampDepth(depth), k, true), 0))
  const checksPerMonth = { daily: 30, weekly: 4, monthly: 1 }[schedule] ?? 0
  return { costUsd, keywordCount: keywords.length, checksPerMonth, monthlyCostUsd: round(costUsd * checksPerMonth) }
}

export function normalizeScheduleTime(time) {
  if (!time) return null
  const out = { hour: Number(time.hour), minute: Number(time.minute ?? 0) }
  if (!(out.hour >= 0 && out.hour < 24 && out.minute >= 0 && out.minute < 60 && Number.isInteger(out.hour + out.minute))) throw new Error(t('Pick a time between 00:00 and 23:59.'))
  if (time.weekday !== undefined && time.weekday !== null) out.weekday = Math.min(6, Math.max(0, Math.trunc(time.weekday) || 0))
  if (time.timeZone) out.timeZone = new Intl.DateTimeFormat('en', { timeZone: String(time.timeZone) }).resolvedOptions().timeZone
  return out
}

/** The chosen time in UTC at the zone's offset now; dayShift is how far the date moved. */
function inUtc(time, now) {
  if (!time.timeZone) return { ...time, dayShift: 0 }
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: time.timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(now)
  const part = (type) => Number(parts.find((p) => p.type === type)?.value)
  const minutes = time.hour * 60 + time.minute - (Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute')) - now + (now % 60_000)) / 60_000
  const dayShift = Math.floor(minutes / 1440)
  const ofDay = minutes - dayShift * 1440
  return { weekday: time.weekday === undefined ? undefined : (time.weekday + dayShift + 7) % 7, hour: Math.floor(ofDay / 60), minute: ofDay % 60, dayShift }
}

// Monthly runs on the person's last day of the month at its UTC date; the shift is read back off the anchor.
const monthEnd = (y, m, shift, time) => Date.UTC(y, m + 1, shift, time.hour, time.minute)
const anchorShift = (a) => (a.getUTCDate() === 1 ? 1 : a.getUTCDate() === new Date(Date.UTC(a.getUTCFullYear(), a.getUTCMonth() + 1, 0)).getUTCDate() - 1 ? -1 : 0)

/** OpenSEO's: whole intervals on from an anchor (no drift), else the chosen time or a random 04–09 UTC. */
export function computeNextCheckAt(interval, previous, chosen, now = Date.now(), random = Math.random) {
  const st = chosen ? inUtc(chosen, now) : null
  if (interval === 'monthly') {
    const a = previous ? new Date(previous) : null
    const shift = a ? anchorShift(a) : (st?.dayShift ?? 0)
    const time = a ? { hour: a.getUTCHours(), minute: a.getUTCMinutes() } : { hour: st?.hour ?? 4 + Math.floor(random() * 6), minute: st?.minute ?? Math.floor(random() * 60) }
    const y = new Date(a ?? now).getUTCFullYear()
    // A +1 anchor on the 1st belongs to the month before; without one, start a month back.
    let m = a ? a.getUTCMonth() + (shift === 1 ? 0 : 1) : new Date(now).getUTCMonth() - 1
    let next = monthEnd(y, m, shift, time)
    while (next <= now) next = monthEnd(y, ++m, shift, time)
    return next
  }
  const step = (interval === 'daily' ? 1 : 7) * DAY
  if (previous) return previous + (Math.floor(Math.max(0, now - previous) / step) + 1) * step
  const next = new Date(now)
  if (!st) {
    next.setUTCDate(next.getUTCDate() + step / DAY)
    next.setUTCHours(4 + Math.floor(random() * 6), Math.floor(random() * 60), 0, 0)
    return next.getTime()
  }
  next.setUTCHours(st.hour, st.minute, 0, 0)
  const weekday = interval === 'weekly' ? st.weekday : undefined
  if (weekday !== undefined) next.setUTCDate(next.getUTCDate() + ((weekday - next.getUTCDay() + 7) % 7))
  if (next.getTime() <= now) next.setUTCDate(next.getUTCDate() + (weekday === undefined ? 1 : 7))
  return next.getTime()
}

export function resolveNextCheckAt(schedule, time, now = Date.now()) {
  if (schedule === 'manual' && time) throw new Error(t('A schedule time needs a daily, weekly or monthly schedule.'))
  if (schedule === 'weekly' && time && time.weekday === undefined) throw new Error(t('A weekly schedule time needs a weekday.'))
  return schedule === 'manual' ? null : computeNextCheckAt(schedule, null, time ?? undefined, now)
}

function lower(text, language) {
  try {
    return text.toLocaleLowerCase(language)
  } catch {
    return text.toLowerCase()
  }
}

/** New keywords, lowercased in the tracker's language unless matchCase; old toLowerCase rows count as had. */
export function prepareKeywords(raw, { languageCode = 'en', matchCase = false, existing = [] } = {}) {
  const have = new Set(existing)
  const add = []
  const plain = raw.map((r) => String(r ?? '').trim().replace(/\s+/g, ' ')).filter(Boolean)
  for (const p of plain) {
    const k = matchCase ? p : lower(p, languageCode)
    if (k.length > 200 || have.has(k) || (!matchCase && have.has(p.toLowerCase()))) continue
    have.add(k)
    add.push(k)
  }
  return { add, skipped: plain.length - add.length }
}

export const safeUrl = (url) => (typeof url === 'string' && url.length <= 2048 && /^https?:\/\/\S+$/i.test(url) ? url : null)

/**
 * The first organic result on the domain or a subdomain, by rank_group (its place among organic results).
 * Competitors' places come from the same page, so tracking them costs nothing more.
 */
export function readSerp(items, target, rivals = []) {
  const list = Array.isArray(items) ? items.filter((i) => i && typeof i === 'object') : []
  const find = (want) => list.find((i) => {
    const d = i.type === 'organic' && resultDomain(i).toLowerCase()
    return d && (d === want || d.endsWith(`.${want}`))
  })
  const place = (hit) => {
    const p = Number(hit?.rank_group ?? hit?.rank_absolute)
    return Number.isInteger(p) && p > 0 && p < 1000 ? p : null
  }
  const hit = find(target)
  const out = { position: place(hit), url: safeUrl(hit?.url), features: [...new Set(list.map((i) => i.type).filter((x) => /^[a-z_]{1,40}$/.test(x)))] }
  return rivals.length ? { ...out, rivals: Object.fromEntries(rivals.map((d) => [d, place(find(d))])) } : out
}

/** A google.com search like the check's, the city as Google's uule protobuf. */
export function googleSerpUrl(keyword, { locationCode, languageCode, locationName }) {
  const name = new TextEncoder().encode(locationName ?? '')
  const n = name.length
  const uule = n ? `&uule=w+${encodeURIComponent(btoa(String.fromCharCode(8, 2, 16, 32, 34, ...(n < 128 ? [n] : [(n & 127) | 128, n >> 7]), ...name)))}` : ''
  return `https://www.google.com/search?${new URLSearchParams({ q: keyword, hl: languageCode, gl: isoFor(locationCode), pws: '0' })}${uule}`
}

export function movement(prev, now) {
  if (prev === undefined || now === undefined || (prev === null && now === null)) return 'none'
  return prev === null ? 'new' : now === null ? 'lost' : now < prev ? 'up' : now > prev ? 'down' : 'same'
}

/** Against the latest point at or before `days` ago, else the earliest, as OpenSEO compares. */
export function keywordRow(kw, device, days, now = Date.now()) {
  const last = kw.last?.[device]
  const hist = kw.hist?.[device] ?? []
  const prev = last ? (hist.filter((p) => p[0] <= now - days * DAY).at(-1) ?? hist[0])?.[1] : undefined
  const move = movement(prev, last?.p)
  return {
    id: kw.id, keyword: kw.keyword, matchCase: Boolean(kw.matchCase), pinned: Boolean(kw.pinnedAt), sv: kw.sv ?? null, kd: kw.kd ?? null, cpc: kw.cpc ?? null,
    checked: Boolean(last), pos: last?.p ?? null, prev: prev ?? null, move, change: move === 'up' || move === 'down' ? prev - last.p : null,
    best: kw.best?.[device]?.p ?? null, url: last?.url ?? null, features: last?.f ?? [], spark: hist.slice(-20).map((p) => p[1]), at: last?.at ?? null, tags: kw.tags ?? [], rivals: last?.c ?? null,
  }
}

/** You and each competitor on the same keywords: places, average, visibility and keywords where they beat you. */
export function rivalSummary(rows, competitors) {
  return competitors.map((domain) => {
    const seen = rows.filter((r) => r.rivals && domain in r.rivals)
    const s = summarize(seen.map((r) => ({ ...r, pos: r.rivals[domain], move: 'none', checked: true })))
    const ahead = seen.filter((r) => r.rivals[domain] !== null && (r.pos === null || r.rivals[domain] < r.pos)).length
    return { domain, seen: seen.length, top3: s.top3, top10: s.top10, avg: s.avg, vis: s.vis, ahead }
  })
}

/** OpenSEO's history view: keywords down, the latest checks across; undefined where a check got no result. */
export function historyMatrix(keywords, device, limit = 10) {
  const ats = [...new Set(keywords.flatMap((k) => (k.hist?.[device] ?? []).map((p) => p[0])))].sort((a, b) => a - b).slice(-limit)
  const rows = [...keywords].sort(byPin).map((k) => {
    const at = new Map(k.hist?.[device] ?? [])
    const cells = ats.map((x) => at.get(x))
    const got = cells.filter((c) => c !== undefined)
    const move = got.length > 1 ? movement(got[0], got.at(-1)) : 'none'
    return { id: k.id, keyword: k.keyword, tags: k.tags ?? [], cells, move, change: move === 'up' || move === 'down' ? got[0] - got.at(-1) : null }
  })
  return { ats, rows }
}

export const byPin = (a, b) => Boolean(b.pinnedAt) - Boolean(a.pinnedAt) || a.keyword.localeCompare(b.keyword)

// Visibility: the share of place 1's clicks, by volume, on a common click curve (page two gets a little).
const CTR = [0, 0.28, 0.157, 0.11, 0.08, 0.072, 0.051, 0.04, 0.032, 0.028, 0.025]
const mean = (list) => (list.length ? Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 10) / 10 : null)
const top = (list, n) => list.filter((p) => p <= n).length

export function summarize(rows) {
  const s = { total: rows.length, checked: 0, up: 0, down: 0, same: 0, new: 0, lost: 0, b3: 0, b10: 0, b20: 0, bx: 0 }
  let got = 0
  let could = 0
  for (const r of rows) {
    if (r.move !== 'none') s[r.move]++
    if (!r.checked) continue
    s.checked++
    s[r.pos === null || r.pos > 20 ? 'bx' : r.pos <= 3 ? 'b3' : r.pos <= 10 ? 'b10' : 'b20']++
    got += (r.pos === null ? 0 : (CTR[r.pos] ?? (r.pos <= 20 ? 0.01 : 0))) * (r.sv || 10)
    could += CTR[1] * (r.sv || 10)
  }
  const now = rows.filter((r) => r.pos !== null).map((r) => r.pos)
  const then = rows.filter((r) => r.move !== 'none' && r.prev !== null).map((r) => r.prev)
  return { ...s, top3: top(now, 3), top10: top(now, 10), avg: mean(now), prevTop3: top(then, 3), prevTop10: top(then, 10), prevAvg: mean(then), vis: could ? Math.round((got / could) * 1000) / 10 : 0 }
}

/** Kept on the tracker and on each full check, for the trend. */
export function deviceStats(keywords, device) {
  const { b3, b10, b20, bx, total, checked, avg, vis } = summarize(keywords.map((k) => keywordRow(k, device, 0)))
  return { b3, b10, b20, bx, unchecked: total - checked, avg, vis }
}

/** Keywords that came in or fell out score the whole depth. */
export function biggestMoves(rows, depth, limit = 5) {
  const scored = rows.map((r) => ({ ...r, score: r.move === 'new' ? depth : r.move === 'lost' ? -depth : (r.change ?? 0) }))
  return { up: scored.filter((r) => r.score > 0).sort((a, b) => b.score - a.score).slice(0, limit), down: scored.filter((r) => r.score < 0).sort((a, b) => a.score - b.score).slice(0, limit) }
}

/** Applying a result twice changes nothing. */
export function applyResult(kw, device, at, r) {
  const k = { ...kw, last: { ...kw.last }, best: { ...kw.best }, hist: { ...kw.hist } }
  const p = r.position ?? null
  if (!(kw.last?.[device]?.at > at)) k.last[device] = { p, url: r.url ?? null, f: r.serpFeatures ?? [], at, ...(r.rivals ? { c: r.rivals } : {}) }
  if (p !== null && !(kw.best?.[device]?.p <= p)) k.best[device] = { p, at }
  k.hist[device] = [...(kw.hist?.[device] ?? []).filter((x) => x[0] !== at), [at, p]].sort((a, b) => a[0] - b[0]).slice(-120)
  return k
}

export function movesNotice(tracker, before, after, devices) {
  const moves = after.flatMap((k) => devices.map((d) => [k, d, before.get(k.id)?.last?.[d], k.last?.[d]])).filter(([, , a, b]) => a && b && a.at !== b.at).map(([k, d, a, b]) => ({ k, d, a, b, by: a.p === b.p ? 0 : a.p === null ? 100 : b.p === null ? -100 : a.p - b.p })).filter((m) => Math.abs(m.by) >= (tracker.notifyThreshold ?? 3)).sort((x, y) => Math.abs(y.by) - Math.abs(x.by))
  if (!moves.length) return null
  const [m] = moves
  const up = moves.filter((x) => x.by > 0).length
  return { title: t('Rankings moved for {domain}', { domain: tracker.domain }), body: t('{up} up, {down} down. Biggest: “{keyword}” {from} → {to} ({device}).', { up, down: moves.length - up, keyword: m.k.keyword.slice(0, 60), from: m.a.p ?? '–', to: m.b.p ?? '–', device: m.d }) }
}

/** As OpenSEO words it. */
export function partialMessage(keywords, devices, done) {
  const counts = devices.map((d) => `${keywords.filter((k) => done.has(`${k.id}:${d}`)).length} of ${keywords.length}${devices.length > 1 ? ` ${d}` : ''}`)
  const missing = keywords.flatMap((k) => {
    const off = devices.filter((d) => !done.has(`${k.id}:${d}`))
    return off.length ? [`“${k.keyword}”${off.length < devices.length ? ` (${off[0]})` : ''}`] : []
  })
  return `Checked ${counts.join(' and ')} keyword(s).${missing.length ? ` Not checked: ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ` and ${missing.length - 10} more` : ''}.` : ''}`
}

// db.js has no key-range delete, batch get or exact-time lookup.
const ask = (req) => new Promise((resolve, reject) => Object.assign(req, { onsuccess: () => resolve(req.result), onerror: () => reject(req.error) }))
const store = async (mode) => (await db.open()).transaction('records', mode).objectStore('records')
export async function removeByIdPrefixes(kind, prefixes) {
  const s = await store('readwrite')
  await Promise.all(prefixes.map((p) => ask(s.delete(IDBKeyRange.bound([kind, p], [kind, `${p}￿`])))))
}
export const listAt = async (kind, at) => ask((await store()).index('time').getAll(IDBKeyRange.only([kind, at])))
export async function getMany(kind, ids) {
  const s = await store()
  return (await Promise.all(ids.map((id) => ask(s.get([kind, id]))))).filter(Boolean)
}
export const resultId = (keywordId, device, checkId) => `${keywordId}.${device[0]}.${checkId}`
/** A keyword's stored results, every check and device, for its competitors' history. */
export const keywordResults = async (id) => ask((await store()).getAll(IDBKeyRange.bound(['rank-result', `${id}.`], ['rank-result', `${id}.￿`])))

export const listKeywords = (trackerId) => db.list('tracker-keyword', { parentId: trackerId })
export const listChecks = async (trackerId) => (await db.list('rank-check', { parentId: trackerId })).sort((a, b) => b.at - a.at)
export const listTrackers = async (projectId) => (await db.list('tracker', { projectId })).sort((a, b) => a.domain.localeCompare(b.domain) || a.at - b.at)
export const trackerLabel = (tr) => [tr.domain, country(tr.locationCode)?.label, tr.locationName && locationLabel(tr.locationName, 1)].filter(Boolean).join(' · ')

export function mainTracker(trackers, project) {
  const live = trackers.filter((x) => !x.archived).sort((a, b) => (b.lastCheckedAt ?? 0) - (a.lastCheckedAt ?? 0))
  return live.find((x) => x.domain === project?.domain) ?? live[0] ?? null
}

/** The same domain and market again brings an archived tracker back with its history, as in OpenSEO. */
export async function createTracker(project, input) {
  const domain = bareDomain(input.domain || project.domain)
  const locationCode = Number(input.locationCode ?? project.locationCode)
  if (!DOMAIN.test(domain) || !country(locationCode)) throw new Error(t('Enter a domain such as example.com and a country.'))
  const languageCode = String(input.languageCode || (locationCode === project.locationCode ? project.languageCode : country(locationCode).languageCode))
  const locationName = input.locationName || null
  if (locationName) await assertPlace(locationCode, locationName)
  const schedule = SCHEDULES.includes(input.schedule) ? input.schedule : 'manual'
  const scheduleTime = normalizeScheduleTime(input.scheduleTime)
  const all = await db.list('tracker', { projectId: project.id })
  const twin = all.find((x) => x.domain === domain && x.locationCode === locationCode && x.languageCode === languageCode && x.locationName === locationName)
  if (twin && !twin.archived) throw new Error(t('There is already a tracker for {domain} in this market.', { domain }))
  if (!twin && all.length >= 500) throw new Error('A project holds at most 500 trackers.')
  const settings = { devices: ['desktop', 'both'].includes(input.devices) ? input.devices : 'mobile', depth: clampDepth(input.depth), schedule, scheduleTime, nextCheckAt: resolveNextCheckAt(schedule, scheduleTime), notify: Boolean(input.notify), notifyThreshold: clampThreshold(input.notifyThreshold), competitors: cleanCompetitors(input.competitors ?? twin?.competitors, domain), archived: false }
  const tracker = twin ? await db.update('tracker', twin.id, (x) => ({ ...x, ...settings })) : await db.put('tracker', { projectId: project.id, domain, locationCode, languageCode, locationName, ...settings, activeCheckId: null, keywordCount: 0, at: Date.now() })
  const added = []
  let costUsd = 0
  if (input.copyFrom) {
    // Pins and tags come along and exact-case keywords stay exact; metrics in the new market are paid, so only when asked.
    const from = await listKeywords(input.copyFrom)
    const by = new Map(from.map((k) => [k.keyword, k]))
    for (const matchCase of [false, true]) added.push(...(await addKeywords(tracker, from.filter((k) => Boolean(k.matchCase) === matchCase).map((k) => k.keyword), { matchCase, metrics: false })).added)
    await db.putMany('tracker-keyword', added.map((k) => ({ ...k, pinnedAt: by.get(k.keyword)?.pinnedAt ?? null, tags: normalizeTags([...k.tags, ...(by.get(k.keyword)?.tags ?? [])]) })))
    if (input.copyMetrics) costUsd = (await refreshMetrics(tracker, added.filter((k) => !k.metricsAt)).catch(() => ({ costUsd: 0 }))).costUsd
  }
  return { tracker: await db.get('tracker', tracker.id), restored: Boolean(twin), copied: added.length, costUsd }
}

/** A new market is a new tracker; the schedule's anchor moves only with its time or interval. */
export async function updateTracker(id, changes) {
  const cur = await db.get('tracker', id)
  if (!cur) throw new Error(t('That tracker is gone.'))
  const next = Object.fromEntries(['devices', 'notify', 'archived'].filter((key) => changes[key] !== undefined).map((key) => [key, changes[key]]))
  if (changes.depth !== undefined) next.depth = clampDepth(changes.depth)
  if (changes.notifyThreshold !== undefined) next.notifyThreshold = clampThreshold(changes.notifyThreshold)
  if (changes.competitors !== undefined) next.competitors = cleanCompetitors(changes.competitors, cur.domain)
  next.schedule = SCHEDULES.includes(changes.schedule) ? changes.schedule : cur.schedule
  next.scheduleTime = changes.scheduleTime !== undefined ? normalizeScheduleTime(changes.scheduleTime) : next.schedule === 'manual' ? null : cur.scheduleTime
  if (changes.scheduleTime !== undefined || next.schedule !== cur.schedule || (next.schedule !== 'manual' && !cur.nextCheckAt)) next.nextCheckAt = resolveNextCheckAt(next.schedule, next.scheduleTime ?? undefined)
  return db.update('tracker', id, (x) => ({ ...x, ...next }))
}

export async function deleteTracker(id) {
  for (const kind of ['rank-result', 'rank-check', 'tracker-keyword']) await db.removeWhere(kind, { parentId: id })
  await db.remove('tracker', id)
}

async function recount(id) {
  const n = await db.count('tracker-keyword', { parentId: id })
  await db.update('tracker', id, (x) => ({ ...x, keywordCount: n }))
}

/** Volume, KD and CPC come from saved keywords (free; a city has its own volumes), else DataForSEO (metricsCostUsd). Saved tags come along. */
export async function addKeywords(tracker, raw, { matchCase = false, metrics = true, tags = [] } = {}) {
  const existing = await listKeywords(tracker.id)
  const { add, skipped } = prepareKeywords(raw, { languageCode: tracker.languageCode, matchCase, existing: existing.map((k) => k.keyword) })
  const take = add.slice(0, Math.max(0, MAX_KEYWORDS - existing.length))
  const saved = await listSaved(tracker.projectId, { locationCode: tracker.locationCode })
  const known = new Map(saved.map((r) => [r.keyword, { tags: r.tags ?? [], ...(!tracker.locationName && r.metricsAt && r.searchVolume !== null ? { sv: r.searchVolume, kd: r.keywordDifficulty, cpc: r.cpc, metricsAt: r.metricsAt } : {}) }]))
  const added = await db.putMany('tracker-keyword', take.map((keyword) => {
    const k = known.get(keyword.toLowerCase())
    return { parentId: tracker.id, keyword, matchCase, pinnedAt: null, sv: null, kd: null, cpc: null, metricsAt: null, ...k, tags: normalizeTags([...(k?.tags ?? []), ...normalizeTags(tags)]).slice(0, 20), at: Date.now() }
  }))
  await recount(tracker.id)
  const costUsd = metrics ? (await refreshMetrics(tracker, added.filter((k) => !k.metricsAt)).catch(() => ({ costUsd: 0 }))).costUsd : 0
  return { added, skipped, overLimit: add.length - take.length, costUsd }
}

export async function removeKeywords(trackerId, ids) {
  const gone = (await listKeywords(trackerId)).filter((k) => ids.includes(k.id)).map((k) => k.id)
  await removeByIdPrefixes('tracker-keyword', gone) // ids are all one length, so the prefix is the id
  await removeByIdPrefixes('rank-result', gone.map((id) => `${id}.`))
  await recount(trackerId)
  return gone.length
}

export async function pinKeywords(trackerId, ids, pinned) {
  const rows = (await listKeywords(trackerId)).filter((k) => ids.includes(k.id))
  await db.putMany('tracker-keyword', rows.map((k) => ({ ...k, pinnedAt: pinned ? (k.pinnedAt ?? Date.now()) : null })))
  return rows.length
}

/** Adds and removes tags (any case) on a tracker's keywords, 20 at most on each. */
export async function tagKeywords(trackerId, ids, { add = [], remove = [] } = {}) {
  const want = new Set(ids)
  const drop = new Set(normalizeTags(remove).map((x) => x.toLowerCase()))
  const rows = (await listKeywords(trackerId)).filter((k) => want.has(k.id))
  await db.putMany('tracker-keyword', rows.map((k) => ({ ...k, tags: normalizeTags([...(k.tags ?? []), ...normalizeTags(add)]).filter((x) => !drop.has(x.toLowerCase())).slice(0, 20) })))
  return rows.length
}

export const metricsCostUsd = (tr, n) => (n ? round(metricsUsd(n, tr.locationCode, { local: Boolean(tr.locationName) })) : 0)

export async function refreshMetrics(tr, keywords) {
  if (!keywords.length) return { costUsd: 0 }
  const { rows, costUsd } = await keywordMetrics({ keywords: keywords.map((k) => k.keyword), locationCode: tr.locationCode, languageCode: tr.languageCode, locationName: tr.locationName, projectId: tr.projectId, feature: 'rank' })
  const found = new Map(rows.map((r) => [r.keyword, { sv: r.searchVolume, kd: r.keywordDifficulty, cpc: r.cpc }]))
  await db.putMany('tracker-keyword', (await getMany('tracker-keyword', keywords.map((k) => k.id))).map((k) => ({ ...k, ...found.get(k.keyword.toLowerCase()), metricsAt: Date.now() })))
  return { costUsd: round(costUsd) }
}

/** The dashboard card, from IndexedDB only. */
export async function overview(projectId) {
  const tracker = mainTracker(await db.list('tracker', { projectId }), await db.get('project', projectId))
  if (!tracker) return null
  const keywords = await listKeywords(tracker.id)
  const base = { title: t('Rankings'), href: `rank/${tracker.id}`, updatedAt: tracker.lastCheckedAt }
  if (!tracker.lastCheckedAt) return { ...base, stats: [{ label: t('Keywords'), value: keywords.length }], note: t('Not checked yet.') }
  const rows = keywords.map((k) => keywordRow(k, deviceList(tracker.devices)[0], 7))
  const s = summarize(rows)
  const tone = (n) => (n > 0 ? 'success' : n < 0 ? 'danger' : undefined)
  const avg = s.avg === null || s.prevAvg === null ? null : Math.round((s.avg - s.prevAvg) * 10) / 10
  const { up, down } = biggestMoves(rows, tracker.depth, 1)
  const [m] = [...up, ...down].sort((a, b) => Math.abs(b.score) - Math.abs(a.score))
  const at = (p) => p ?? `>${tracker.depth}`
  return {
    ...base,
    stats: [
      { label: t('Top 3'), value: s.top3, change: s.top3 - s.prevTop3, tone: tone(s.top3 - s.prevTop3) },
      { label: t('Top 10'), value: s.top10, change: s.top10 - s.prevTop10, tone: tone(s.top10 - s.prevTop10) },
      { label: t('Average position'), value: s.avg, change: avg, tone: tone(-avg) },
      { label: t('Moved up'), value: s.up + s.new, tone: 'success' },
      { label: t('Moved down'), value: s.down + s.lost, tone: s.down + s.lost ? 'danger' : undefined },
    ],
    note: [t('{domain}, compared with 7 days ago.', { domain: tracker.domain }), m && t('Biggest move: “{keyword}” {from} → {to}.', { keyword: m.keyword, from: at(m.prev), to: at(m.pos) })].filter(Boolean).join(' '),
  }
}

await wordsFor(import.meta.url)
