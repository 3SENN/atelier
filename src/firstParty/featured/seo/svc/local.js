/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// seo-local: OpenSEO's local SEO tools (Maps results, rank grids, Business Profiles, reviews, posts, Q&A, listings) on
// the app's logic, plus the businesses the app tracks. Nothing here asks the person: paid calls report costUsd, and a
// tracked business's check takes the ceiling they approved (maxCostUsd). What a call saves shows in the app.
import * as db from '/app/core/db.js'
import { get as dfsGet, post } from '/app/core/dfs.js'
import * as L from '/app/features/local/logic.js'
import { resolveProject } from '/app/features/projects/logic.js'

const FEATURE = 'local'
const DAY = 86_400_000
const iso = (ms) => (ms ? new Date(ms).toISOString() : null)
const cut = (s, n) => (s && s.length > n ? `${s.slice(0, n - 1)}…` : s)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** Drops empty fields, so answers stay short for a model. */
const trim = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)))
const link = (projectId, rest) => `atelier://apps/seo#/p/${encodeURIComponent(projectId)}/local${rest ? `/${rest}` : ''}`

/** Exactly one of businessName, cid or placeId, as OpenSEO's business_data tools take them. */
function ident({ businessName, cid, placeId }) {
  if ([businessName, cid, placeId].filter((v) => v !== undefined && v !== null && v !== '').length !== 1) throw new Error('Pass exactly one of businessName, cid or placeId.')
  return { cid, placeId, name: businessName }
}
const place = (input, project) => ({ near: input.near, locationCode: input.locationCode ?? project.locationCode, languageCode: input.languageCode ?? project.languageCode })

async function saved(project, ref) {
  const b = await L.findBusiness(project.id, ref)
  if (!b) throw new Error('No saved business matches that. Call list_local_businesses.')
  return b
}

const row = (r) => trim({ rank: r.rank, sponsored: r.sponsored || undefined, title: r.title, cid: r.cid, placeId: r.placeId, category: r.category, rating: r.rating, reviews: r.reviews, address: r.address, phone: r.phone, domain: r.domain, claimed: r.claimed, latitude: r.latitude, longitude: r.longitude })

const hoursText = (hours) => (hours ? L.WEEK.map((d) => `${d.slice(0, 3)} ${hours[d]?.length ? hours[d].join(',') : 'closed'}`).join(' | ') : null)

/** A grid as text, north up: a rank, – for not found, x for a failed search, ? for one still out. */
function gridText(points, size, rankOf = (p) => p.rank) {
  return Array.from({ length: size }, (_, r) => points.filter((p) => p.row === r).sort((a, b) => a.col - b.col).map((p) => (p.status === 'failed' ? 'x' : p.status === 'pending' ? '?' : String(rankOf(p) ?? '–')).padStart(2)).join(' '))
}

/** Who holds the grid: OpenSEO's report counts who ranks #1 most often. */
const rivals = (points) => L.competitors(points, { limit: 8 }).map((c) => trim({ title: c.title, cid: c.cid, first: c.wins, top3: c.top3, averageRank: c.averageRank }))
const summaryOf = (s) => s && trim({ averageRank: s.averageRank, averageTotalRank: s.averageTotalRank, top3Percent: s.top3Percent, found: s.found, completed: s.completed, total: s.total, failed: s.failed || undefined })

function view(b) {
  const checks = b.profile ? L.profileChecks(b.profile) : null
  return trim({
    businessId: b.id, title: b.title, cid: b.cid, placeId: b.placeId, address: b.address, category: b.category, latitude: b.latitude, longitude: b.longitude, tracked: Boolean(b.tracked),
    keywords: b.tracked ? b.keywords : undefined, gridSize: b.tracked ? b.gridSize : undefined, spacingKm: b.tracked ? b.spacingKm : undefined, center: b.tracked ? b.center : undefined,
    rating: b.profile?.rating ?? b.rating, reviews: b.profile?.reviews ?? b.reviewsTotal, profileCompleteness: checks ? L.completeness(checks) : undefined,
    lastCheckAt: iso(b.lastCheckAt), profileAt: iso(b.profileAt), reviewsAt: iso(b.reviewsAt), pending: Object.keys(b.pending ?? {}), url: link(b.projectId, `b/${b.id}`),
  })
}

// ---- OpenSEO's tools ----

export async function get_local_serp_results(input) {
  const project = await resolveProject(input.project)
  const { latitude, longitude, zoom = 12 } = input.near ?? {}
  const out = await L.localSerp({ projectId: project.id, keyword: input.keyword, latitude, longitude, zoom, locationName: input.locationName, searchType: input.searchType, device: input.device, depth: input.depth ?? 20, languageCode: input.languageCode ?? project.languageCode })
  return { keyword: input.keyword, results: out.rows.map(row), costUsd: out.cost, cached: out.cached || undefined, note: 'rank counts unpaid listings; sponsored rows have no rank. Match a business by cid or placeId, not by name.' }
}

export async function search_local_businesses(input) {
  const project = await resolveProject(input.project)
  const { latitude, longitude, radiusKm = 5 } = input.near
  const filters = [input.minRating && ['rating.value', '>=', input.minRating], input.minReviews && ['rating.votes_count', '>=', input.minReviews]].filter(Boolean)
  const order = { rating: ['rating.value,desc'], reviews: ['rating.votes_count,desc'] }[input.sortBy]
  // Business Listings takes the radius in whole kilometres.
  const task = trim({
    location_coordinate: `${L.coord(latitude)},${L.coord(longitude)},${Math.max(1, Math.round(radiusKm))}`, limit: input.limit ?? 20, offset: input.offset || undefined, title: input.query?.trim(),
    categories: input.categories, is_claimed: input.isClaimed, filters: filters.length ? filters.flatMap((f, i) => (i ? ['and', f] : [f])) : undefined, order_by: order,
  })
  const { tasks, cost, cached } = await post('business_data/business_listings/search/live', [task], { feature: FEATURE, projectId: project.id, cacheMs: DAY, allowFailed: true })
  L.taskOk(tasks[0])
  const businesses = L.parseLocalRows(tasks[0]?.result?.[0]?.items).map((r) => row({ ...r, rank: undefined }))
  return trim({
    businesses, total: tasks[0]?.result?.[0]?.total_count, costUsd: cost, cached: cached || undefined,
    note: !businesses.length && input.query ? 'Missing from the listings database doesn’t mean there is no Google Business Profile: get_business_profile checks Google directly, for less.' : undefined,
  })
}

export async function list_business_categories(input) {
  const { tasks } = await dfsGet('business_data/business_listings/categories', { feature: FEATURE, cacheMs: 7 * DAY })
  const q = input.query?.toLowerCase()
  const all = (tasks[0]?.result ?? []).filter((r) => typeof r?.category_name === 'string' && (!q || r.category_name.toLowerCase().includes(q)))
  return { categories: all.sort((a, b) => (b.business_count ?? 0) - (a.business_count ?? 0)).slice(0, input.limit ?? 50).map((r) => ({ category: r.category_name, businessCount: L.num(r.business_count) })), total: all.length, costUsd: 0 }
}

export async function get_business_profile(input) {
  const project = await resolveProject(input.project)
  const out = await L.fetchProfile({ projectId: project.id, ...ident(input), ...place(input, project), fresh: input.fresh })
  const p = out.profile
  if (!p) return { found: false, costUsd: out.cost, note: 'Google returned no profile. Check the name, or pass near with the storefront’s coordinate.' }
  const b = await L.saveProfile(project.id, p)
  const checks = L.profileChecks(p, { domain: project.domain })
  return {
    found: true,
    profile: trim({
      title: p.title, category: p.category, additionalCategories: p.categories, cid: p.cid, placeId: p.placeId, address: p.address, phone: p.phone, website: p.url, bookingUrl: p.bookUrl,
      latitude: p.latitude, longitude: p.longitude, claimed: p.claimed, status: p.status, rating: p.rating, reviews: p.reviews, ratingDistribution: p.distribution, photos: p.photos,
      priceLevel: p.priceLevel, hours: hoursText(p.hours), description: cut(p.description, 750), attributes: Object.values(p.attributes).flat(), notOffered: Object.values(p.missing).flat(),
      reviewTopics: p.topics.slice(0, 15).map(([topic, count]) => ({ topic, count })), links: p.links, peopleAlsoSearch: p.alsoSearch.map(trim), checkUrl: p.checkUrl,
    }),
    completeness: L.completeness(checks), missing: checks.filter((c) => !c.ok).map((c) => trim({ check: c.id, detail: c.detail })),
    costUsd: out.cost, cached: out.cached || undefined, url: b ? link(project.id, `b/${b.id}`) : undefined,
  }
}

/** Reads a queued business task for up to ms; DataForSEO usually has it within half a minute at high priority. */
async function waitTask(taskId, ms) {
  const until = Date.now() + ms
  for (;;) {
    const out = await L.readTask(taskId)
    if (out.status === 'completed' || Date.now() + 4000 > until) return out
    await sleep(4000)
  }
}

const processing = (taskId, costUsd) => ({ status: 'processing', taskId, costUsd, retryAfterSeconds: 45, note: 'Call again with this taskId in 30–60 seconds; collecting it costs nothing.' })

export async function get_business_reviews(input) {
  const project = await resolveProject(input.project)
  let { taskId } = input
  let costUsd = 0
  if (taskId && !/^(reviews|extended):/.test(taskId)) throw new Error('That taskId isn’t a reviews task.')
  if (!taskId) ({ taskId, cost: costUsd } = await L.postBusinessTask(input.includeOtherSources ? 'extended' : 'reviews', { projectId: project.id, ...ident(input), ...place(input, project), depth: input.depth ?? 20, sortBy: input.sortBy }))
  const res = await waitTask(taskId, 24_000)
  if (res.status !== 'completed') return processing(taskId, costUsd)
  const { business, reviews } = await L.saveReviews(project.id, res.result)
  const s = L.reviewStats(reviews)
  return trim({
    status: 'completed', business: business && trim({ businessId: business.id, title: business.title, cid: business.cid, rating: business.rating, reviewsTotal: business.reviewsTotal }),
    stats: trim({ fetched: s.count, average: s.average, distribution: s.distribution, last30Days: s.last30, last90Days: s.last90, newest: iso(s.newest), ownerReplyRate: s.responseRate, medianReplyDays: s.medianReplyDays, unansweredLow: s.unansweredLow }),
    reviews: reviews.sort((a, b) => (b.time ?? 0) - (a.time ?? 0)).map((r) => trim({ rating: r.rating, time: iso(r.time) ?? r.timeAgo, author: r.author, localGuide: r.localGuide || undefined, text: cut(r.text, 600), reply: cut(r.reply, 300), replyTime: iso(r.replyTime), source: r.source === 'Google' ? undefined : r.source })),
    costUsd, url: business ? link(project.id, `b/${business.id}?tab=reviews`) : undefined,
  })
}

export async function get_business_updates(input) {
  const project = await resolveProject(input.project)
  let { taskId } = input
  let costUsd = 0
  if (taskId && !taskId.startsWith('posts:')) throw new Error('That taskId isn’t a posts task.')
  if (!taskId) ({ taskId, cost: costUsd } = await L.postBusinessTask('posts', { projectId: project.id, ...ident(input), ...place(input, project), depth: input.depth ?? 10 }))
  const res = await waitTask(taskId, 24_000)
  if (res.status !== 'completed') return processing(taskId, costUsd)
  const posts = (res.result?.items ?? []).filter((it) => it && typeof it === 'object').map((it) => trim({
    time: iso(L.parseTime(it.timestamp) ?? L.parseTime(it.post_date)), text: cut(L.str(it.post_text) ?? L.str(it.snippet), 500), url: L.str(it.url), image: Boolean(it.images_url) || undefined,
    links: Array.isArray(it.links) ? it.links.map((l) => trim({ title: L.str(l?.title) ?? L.str(l?.type), url: L.str(l?.url) })).filter((l) => l.url) : [],
  })).sort((a, b) => String(b.time ?? '').localeCompare(String(a.time ?? '')))
  const newest = posts[0]?.time ? Date.parse(posts[0].time) : null
  return trim({ status: 'completed', posts, count: posts.length, daysSinceLastPost: newest ? Math.floor((Date.now() - newest) / DAY) : null, costUsd })
}

export async function get_google_business_questions(input) {
  const project = await resolveProject(input.project)
  const { near, locationCode, languageCode } = place(input, project)
  const task = { keyword: L.identifierKeyword(ident(input)), ...L.where({ near, locationCode, languageCode }), depth: L.clamp(input.depth ?? 20, 1, 100) }
  const { tasks, cost, cached } = await post('business_data/google/questions_and_answers/live', [task], { feature: FEATURE, projectId: project.id, cacheMs: DAY, allowFailed: true })
  L.taskOk(tasks[0])
  const r = tasks[0]?.result?.[0] ?? {}
  const questions = [...(r.items ?? []), ...(r.items_without_answers ?? [])].map((q) => {
    const answers = (Array.isArray(q.items) ? q.items : []).map((a) => trim({ text: cut(L.str(a?.answer_text) ?? L.str(a?.original_answer_text), 400), author: L.str(a?.profile_name), time: iso(L.parseTime(a?.timestamp)) }))
    return trim({ question: cut(L.str(q.question_text) ?? L.str(q.original_question_text), 400), time: iso(L.parseTime(q.timestamp)) ?? L.str(q.time_ago), answers })
  })
  return trim({ questions, costUsd: cost, cached: cached || undefined, note: questions.length ? undefined : 'Google stopped taking new questions in late 2025, so an empty Q&A section is normal, not a gap to fix.' })
}

export async function get_local_rank_grid(input) {
  const project = await resolveProject(input.project)
  const keyword = String(input.keyword ?? '').trim()
  const { gridSize = 3, spacingKm = 2, device = 'mobile', center, target } = input
  const zoom = input.zoom ?? L.gridZoom(spacingKm, center.latitude)
  const languageCode = input.languageCode ?? project.languageCode ?? 'en'
  if (!target?.cid && !target?.placeId && !target?.name) throw new Error('Say which business to look for: target with its cid, placeId or name.')
  // A repeat within the hour collects the searches already bought, as OpenSEO's receipt does; the target only filters rows.
  const same = (s) => s.keyword.toLowerCase() === keyword.toLowerCase() && s.gridSize === gridSize && s.spacingKm === spacingKm && s.zoom === zoom && s.device === device && s.languageCode === languageCode && L.distanceKm(s.center, center) < 0.01
  let scan = (await L.listScans(project.id)).find((s) => same(s) && Date.now() - s.at < 3_600_000 && s.status !== 'failed')
  let costUsd = 0
  if (!scan) {
    const out = await L.startScans(project.id, [{ keyword, target, title: target.name ?? null, center, gridSize, spacingKm, zoom, device, languageCode, source: 'companion' }])
    ;[scan] = out.scans
    costUsd = out.cost
  }
  const until = Date.now() + 22_000
  while (L.isActive(scan)) {
    const res = await L.collectScans({ scanIds: [scan.id], deadline: until })
    scan = await db.get('local-scan', scan.id)
    if (!res.pending || Date.now() + 5000 > until) break
    await sleep(4000)
  }
  const points = await L.scanPoints(scan.id)
  const ready = points.filter((p) => p.status !== 'pending').length
  if (ready < points.length) return { status: 'processing', scanId: scan.id, pointsReady: ready, pointsTotal: points.length, costUsd, retryAfterSeconds: 60, note: 'Call again with the same arguments in about a minute; collecting costs nothing.' }
  if (points.every((p) => p.status === 'failed')) throw new Error(`Every grid search failed at DataForSEO: ${points[0]?.error ?? 'no reason given'}`)
  const ranked = points.map((p) => ({ ...p, rank: p.status === 'completed' ? (L.matchTarget(p.results ?? [], target)?.rank ?? null) : null }))
  const match = ranked.flatMap((p) => p.results ?? []).find((r) => L.matchTarget([r], target))
  const unit = await L.distanceUnit(project)
  return trim({
    status: 'completed', scanId: scan.id, keyword, gridSize, spacingKm, zoom, device, distanceUnit: unit, spacing: L.formatDistance(spacingKm, unit),
    matchedBusiness: match ? trim({ title: match.title, cid: match.cid, placeId: match.placeId }) : null, summary: summaryOf(L.summarize(ranked)), grid: gridText(ranked, gridSize),
    // rank stays null where the business wasn't found: that is a finding, not a gap.
    points: ranked.map((p) => ({ row: p.row, col: p.col, latitude: p.latitude, longitude: p.longitude, ...(p.status === 'completed' ? { rank: p.rank, resultsCount: p.resultsCount, topResult: p.results?.[0] ? trim({ title: p.results[0].title, cid: p.results[0].cid }) : null } : { error: true }) })),
    whoRanks: rivals(ranked),
    costUsd, url: link(project.id, `scan/${scan.id}`),
    note: 'Row 0 is north. A missing rank means not among the results returned there: read it against resultsCount (a full 20 means outranked, a short list a sparse map).',
  })
}

// ---- the businesses the app tracks ----

export async function list_local_businesses(input) {
  const project = await resolveProject(input.project)
  const all = (await L.listBusinesses(project.id)).filter((b) => !input.trackedOnly || b.tracked)
  const scans = await L.listScans(project.id)
  return {
    project: project.name, unit: await L.distanceUnit(project),
    businesses: all.map((b) => {
      const last = L.groupChecks(scans.filter((s) => s.businessId === b.id)).find((c) => c.status === 'done' && c.completed)
      return trim({ ...view(b), latestCheck: last && trim({ at: iso(last.at), averageTotalRank: last.averageTotalRank, averageRank: last.averageRank, top3Percent: last.top3Percent }) })
    }),
  }
}

export async function get_local_business(input) {
  const project = await resolveProject(input.project)
  let b = await saved(project, input.business)
  let scans = await L.listScans(project.id, { businessId: b.id })
  // Collecting what is ready is free; the job does it too, this just brings it in now.
  const running = scans.filter(L.isActive)
  if (running.length) {
    await L.collectScans({ scanIds: running.map((s) => s.id), deadline: Date.now() + 8000 }).catch(() => null)
    scans = await L.listScans(project.id, { businessId: b.id })
  }
  if (Object.keys(b.pending ?? {}).length) b = await L.collectBusinessTasks(b)
  const latest = L.latestByKeyword(scans)
  const keywords = await Promise.all([...latest.values()].map(async (s) => trim({ keyword: s.keyword, scanId: s.id, status: s.status, checkedAt: iso(s.at), summary: summaryOf(s.summary), grid: gridText(await L.scanPoints(s.id), s.gridSize) })))
  const pick = input.scanId ? scans.find((s) => s.id === input.scanId) : input.keyword ? latest.get(input.keyword) : null
  let detail
  if (pick) {
    const points = await L.scanPoints(pick.id)
    detail = { scanId: pick.id, keyword: pick.keyword, points: points.map((p) => (p.status === 'completed' ? { row: p.row, col: p.col, rank: p.rank, resultsCount: p.resultsCount, topResult: p.results?.[0]?.title ?? null } : { row: p.row, col: p.col, [p.status === 'failed' ? 'error' : 'pending']: true })), whoRanks: rivals(points) }
  }
  const checks = L.groupChecks(scans).slice(0, input.historyLimit ?? 10).map((c) => trim({ checkId: c.checkId, at: iso(c.at), status: c.status, averageTotalRank: c.averageTotalRank, top3Percent: c.top3Percent, keywords: Object.fromEntries(c.scans.map((s) => [s.keyword, s.summary?.averageTotalRank ?? null])) }))
  const p = b.profile
  return trim({
    business: view(b), estimatePerCheck: b.tracked ? L.checkEstimate(b) : undefined, keywords, detail, history: checks,
    profile: p && trim({ category: p.category, claimed: p.claimed, rating: p.rating, reviews: p.reviews, missing: L.profileChecks(p, { domain: project.domain }).filter((c) => !c.ok).map((c) => c.id) }),
    reviewStats: b.reviewStats && trim({ ...b.reviewStats, newest: iso(b.reviewStats.newest), distribution: undefined }), reviewThemes: b.themes && trim({ summary: b.themes.summary, praise: b.themes.praise, complaints: b.themes.complaints }),
    note: 'averageTotalRank counts not found as 21, so it can be compared across checks; averageRank is only where found.',
  })
}

export async function track_local_business(input) {
  const project = await resolveProject(input.project)
  const area = input.area ? L.AREAS[input.area] : null
  const b = await L.trackBusiness(project.id, { ...input, gridSize: area?.gridSize ?? input.gridSize ?? 3, spacingKm: area?.spacingKm ?? input.spacingKm ?? 2, languageCode: input.languageCode ?? project.languageCode })
  return { business: view(b), estimatePerCheck: L.checkEstimate(b), note: 'Nothing was spent. run_local_check runs a check once the person agrees to its cost.' }
}

export async function update_local_business(input) {
  const project = await resolveProject(input.project)
  const b = await saved(project, input.business)
  const changes = {}
  if (input.keywords || input.addKeywords || input.removeKeywords) {
    const drop = new Set((input.removeKeywords ?? []).map((k) => k.trim().toLowerCase()))
    changes.keywords = [...(input.keywords ?? b.keywords ?? []), ...(input.addKeywords ?? [])].filter((k) => !drop.has(k.trim().toLowerCase()))
  }
  const area = input.area ? L.AREAS[input.area] : null
  if (area || input.gridSize) changes.gridSize = area?.gridSize ?? input.gridSize
  if (area || input.spacingKm) changes.spacingKm = area?.spacingKm ?? input.spacingKm
  if (input.center) changes.center = input.center
  const next = await L.updateBusiness(b.id, changes)
  return { business: view(next), estimatePerCheck: next.tracked ? L.checkEstimate(next) : undefined }
}

export async function delete_local_business(input) {
  const project = await resolveProject(input.project)
  const b = await saved(project, input.business)
  if (!(await L.deleteBusiness(b.id))) throw new Error('A check is running for this business. Try again once it has finished.')
  return { deleted: b.id, title: b.title }
}

export async function run_local_check(input) {
  const project = await resolveProject(input.project)
  const b = await saved(project, input.business)
  if (!b.tracked) throw new Error('That business isn’t tracked. Call track_local_business first.')
  const count = input.keywords?.length ? L.cleanKeywords(input.keywords).filter((k) => b.keywords.some((x) => x.toLowerCase() === k.toLowerCase())).length : b.keywords.length
  const e = L.checkEstimate(b, count)
  if (!(Number(input.maxCostUsd) >= e.costUsd - 1e-9)) throw new Error(`This check runs ${e.searches} searches for up to $${e.costUsd.toFixed(4)}. Ask the person, then pass maxCostUsd of at least that.`)
  const out = await L.startCheck(b.id, { keywords: input.keywords, source: 'companion' })
  return {
    checkId: out.checkId, alreadyRunning: Boolean(out.already), scans: out.scans.map((s) => trim({ scanId: s.id, keyword: s.keyword, status: s.status, error: s.error })), costUsd: out.cost,
    url: link(project.id, `b/${b.id}`), note: 'Results come in over a few minutes and the background job collects them. Read them with get_local_business.',
  }
}
