/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Rank tracking's pages: the trackers, one tracker (keywords, history, trend, competitors) and its dialogs.
import { lineChart, sparkline, stackChart } from '../../core/chart.js'
import * as db from '../../core/db.js'
import { keywordList } from '../../core/dfs.js'
import { formatAgo, formatDate, formatMoney, formatNumber, t, wordsFor } from '../../core/i18n.js'
import { countries, country, languages, locationLabel } from '../../core/markets.js'
import { dataTable } from '../../core/table.js'
import { button, card, checkbox, confirm, confirmCost, debounce, dialog, difficulty, empty, externalLink, field, h, input, notice, pageHead, replace, segmented, select, stats, tabs, textarea, toast, toggle, useStyle } from '../../core/ui.js'
import { loadContext } from '../context/logic.js'
import { featureName, listSaved, normalizeTags, searchPlaces, tagSummary, tagTone } from '../keywords/logic.js'
import { advanceCheck, nudgeJob, startCheck } from './checks.js'
import * as rank from './logic.js'

useStyle(new URL('./style.css', import.meta.url).href)
useStyle(new URL('../keywords/style.css', import.meta.url).href) // the tag colours, shared with saved keywords

const DEVICES = { desktop: 'Desktop', mobile: 'Mobile', both: 'Both' }
const SCHEDULES = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', manual: 'Manual' }
// Skip reasons, SERP feature tags, and OpenSEO's tooltips on moves and column headers, kept as data.
const { skips: SKIPS, serpTags: TAGS, moves: MOVES, tips: TIPS } = await fetch(new URL('./page.json', import.meta.url)).then((r) => r.json())
const tipped = (columns, vars) => columns.map((c) => ({ ...c, title: c.title ?? (TIPS[c.key] && t(TIPS[c.key], vars)) }))
const line = (tr) => `${t(DEVICES[tr.devices])} · ${t(SCHEDULES[tr.schedule])} · ${t('top {n}', { n: tr.depth })}`
const checkedAgo = (tr) => (tr.lastCheckedAt ? t('Checked {ago}', { ago: formatAgo(tr.lastCheckedAt) }) : t('Not checked yet.'))
const muted = (text, title) => h('span.ax-muted', { title }, text)
const choices = (map) => Object.keys(map).map((value) => ({ value, label: t(map[value]) }))
const band = (p) => (p <= 3 ? 'top3' : p <= 10 ? 'top10' : p <= 20 ? 'top20' : 'beyond')
const tagPills = (tags) => h('span.seo-kw-tags', tags.map((x) => h(`span.seo-kw-tag.seo-kw-tag--${tagTone(x)}`, x)))
const moveTitle = (r, p) => (MOVES[r.move] ? t(MOVES[r.move], { n: Math.abs(r.change ?? 0), prev: r.prev, p }) : undefined)

/** A move as a badge; up is a smaller number. */
function moveBadge(r, title) {
  if (r.move === 'new' || r.move === 'lost') return h(`span.seo-rank.is-${r.move === 'new' ? 'up' : 'lost'}`, { title }, t(r.move))
  return r.change ? h(`span.seo-rank.${r.change > 0 ? 'is-up' : 'is-down'}`, { title }, `${r.change > 0 ? '+' : ''}${r.change}`) : muted('–', title)
}

// Three kinds of "no number" stay apart, as in OpenSEO: not checked yet, checked and beyond the depth, a place.
function position(r, depth) {
  if (!r.checked) return muted(t('not checked'), t('Waiting for the first check'))
  const date = formatDate(r.at)
  return r.pos === null ? muted(`>${depth}`, t('Not in Google’s top {n} on {date}', { n: depth, date })) : h(`span.seo-rank-pos.is-${band(r.pos)}`, { title: t('Position {p} on {date}', { p: r.pos, date }) }, r.pos)
}

function rivalCell(r, d, depth) {
  const p = r.rivals?.[d]
  if (p === undefined) return muted('–', t('Not checked for this competitor yet'))
  const ahead = p !== null && (r.pos === null || p < r.pos)
  return p === null ? muted(`>${depth}`) : h(`span${ahead ? '.seo-rank-ahead' : ''}`, { title: ahead ? t('Ahead of you') : undefined }, p)
}

export default async function render(root, ctx) {
  return ctx.route.rest[0] ? trackerPage(root, ctx, ctx.route.rest[0]) : listPage(root, ctx)
}

async function listPage(root, ctx) {
  const trackers = await rank.listTrackers(ctx.project.id)
  const live = trackers.filter((x) => !x.archived)
  const add = rank.handedKeywords(ctx.route.query)
  const open = (tr, replaceHistory = false) => ctx.go(`rank/${tr.id}${add.length ? `?track=${encodeURIComponent(add.join('\n'))}` : ''}`, { replaceHistory })
  if (add.length && live.length === 1) return open(live[0], true)
  const make = () => button(t('New tracker'), { primary: true, icon: 'plus', onclick: async () => {
    const tr = await trackerForm(ctx.project, null)
    if (tr) open(tr)
  } })
  const tile = (tr) => {
    const s = tr.stats?.[rank.deviceList(tr.devices)[0]]
    return h('button.ax-card.seo-card.seo-rank-tile', { type: 'button', onclick: () => open(tr) }, h('strong', rank.trackerLabel(tr)), h('div.ax-small.ax-muted', line(tr)),
      stats([{ label: t('Keywords'), value: formatNumber(tr.keywordCount ?? 0) }, { label: t('Top 10'), value: s ? s.b3 + s.b10 : '–' }, { label: t('Average position'), value: s?.avg ?? '–' }]),
      h('div.ax-small.ax-muted', tr.activeCheckId ? t('Checking…') : checkedAgo(tr)))
  }
  // replace() skips the null entries; replaceChildren would print them as text.
  replace(root,
    pageHead(t('Rank tracking'), t('Where your site ranks on Google for your keywords, checked on a schedule.'), make()),
    add.length ? notice(t('Pick a tracker for {n} keyword(s), or make one.', { n: add.length })) : null,
    live.length ? h('div.seo-grid3', live.map(tile)) : empty('trend', t('No rank trackers yet'), t('A tracker checks a domain’s keywords in one country or city, on desktop, mobile or both.'), make()),
    trackers.length > live.length ? h('details.seo-gap-top', h('summary', t('Archived')), h('div.seo-grid3', trackers.filter((x) => x.archived).map(tile))) : null,
  )
}

async function trackerPage(root, ctx, id) {
  const tracker = await db.get('tracker', id)
  if (tracker?.projectId !== ctx.project.id) return root.replaceChildren(empty('trend', t('That tracker is gone.'), '', button(t('All trackers'), { onclick: () => ctx.go('rank') })))
  const [keywords, checks] = await Promise.all([rank.listKeywords(id), rank.listChecks(id)])
  const devices = rank.deviceList(tracker.devices)
  const comps = tracker.competitors ?? []
  const state = { device: devices[0], period: rank.defaultPeriod(tracker), tab: 'keywords' }
  const active = checks.find(rank.isActive)
  const last = checks.find((c) => !rank.isActive(c))
  const begin = async (ids, trigger) => {
    try {
      const { started, check } = await startCheck(id, { keywordIds: ids, trigger })
      if (!started) return toast(t('A check is already running.'))
      await advanceCheck(check.id, { deadline: Date.now() + 15_000 })
      nudgeJob()
      toast(t(rank.DURATION_COPY), 'success')
      ctx.refresh()
    } catch (err) {
      toast(err.message, 'danger')
    }
  }
  const checkNow = async (ids = null) => {
    const list = ids ? keywords.filter((k) => ids.includes(k.id)) : keywords
    if (!list.length) return toast(t('Add keywords first.'), 'danger')
    const { costUsd } = rank.estimateCost({ keywords: list.map((k) => k.keyword), devices: tracker.devices, depth: tracker.depth })
    if (await confirmCost(`${t('Check {n} keyword(s).', { n: list.length })} ${t(rank.DURATION_COPY)}`, costUsd)) await begin(ids, 'manual')
  }
  const act = (fn) => async (rows) => {
    await fn(rows.map((r) => r.id))
    ctx.refresh()
  }
  const pin = (on) => act((ids) => rank.pinKeywords(id, ids, on))
  const remove = act(async (ids) => (await confirm(t('Remove {n} keyword(s)?', { n: ids.length }), t('Their history goes too.'), { label: t('Remove') })) && rank.removeKeywords(id, ids))
  const retag = (how) => act(async (ids) => {
    const box = input({ placeholder: 'blog, pricing' })
    const ok = await dialog({ title: how === 'add' ? t('Add tags') : t('Remove tags'), body: field(t('Tags'), box, t('Separate tags with commas.')), actions: [{ label: t('Cancel'), value: false }, { label: t('Apply'), primary: true, value: true }] })
    if (ok) await rank.tagKeywords(id, ids, { [how]: normalizeTags(box.value) })
  })
  const adding = async (handed) => {
    const res = await addDialog(tracker, keywords, handed)
    if (res?.check) await begin(res.ids, 'auto')
    else if (res) ctx.refresh()
  }
  const settings = async () => (await trackerForm(ctx.project, tracker)) && ctx.refresh()
  const copyTo = async () => {
    const tr = await trackerForm(ctx.project, null, tracker)
    if (tr) ctx.go(`rank/${tr.id}`)
  }
  const open = (kwId) => void historyDialog(tracker, keywords.find((k) => k.id === kwId), state.device)

  const progress = h('div')
  const showProgress = (c) => progress.replaceChildren(notice(`${t('Checking {n} keyword(s): {got} of {all} results in.', { n: c.keywordIds.length, got: c.collected, all: c.keywordIds.length * c.devices.length })} ${t(rank.DURATION_COPY)}`, 'accent'))
  if (active) showProgress(active)
  const body = h('div.ax-stack')
  const bands = (r) => (!r.checked ? [] : r.pos === null ? ['none'] : [r.pos <= 3 && 'top3', r.pos <= 10 && 'top10', r.pos <= 20 && 'top20', r.pos <= 100 && 'top100'].filter(Boolean))
  const features = (r) => r.features.filter((f) => TAGS[f])
  const draw = () => {
    const rows = keywords.map((k) => rank.keywordRow(k, state.device, rank.PERIODS[state.period])).sort((a, b) => b.pinned - a.pinned || (a.pos ?? 1e9) - (b.pos ?? 1e9))
    const s = rank.summarize(rows)
    const vis = tracker.stats?.[state.device]?.vis
    const p = state.period
    const tagged = tagSummary(rows)
    const table = dataTable({
      name: `rank-${tracker.domain}-${state.device}`,
      rows,
      selectable: true,
      empty: t('No keywords yet.'),
      onRow: (r) => open(r.id),
      columns: tipped([
        { key: 'keyword', label: t('Keyword'), render: (r) => h('span.seo-rank-kw', button('', { ghost: true, small: true, icon: 'star', title: r.pinned ? t('Unpin') : t('Pin to the top'), onclick: () => pin(!r.pinned)([r]) }), r.keyword, r.matchCase ? muted(' Aa', t('Tracked exactly as typed')) : null, Object.assign(externalLink(rank.googleSerpUrl(r.keyword, tracker), '↗'), { title: t('Search on Google with this tracker’s country, city and language') })) },
        ...(tagged.length ? [{ key: 'tags', label: t('Tags'), value: (r) => r.tags, csv: (r) => r.tags.join(', '), render: (r) => tagPills(r.tags) }] : []),
        { key: 'pos', label: t('Position'), num: true, render: (r) => position(r, tracker.depth) },
        { key: 'change', label: t('Change'), num: true, render: (r) => moveBadge(r, moveTitle(r, p)) },
        ...comps.map((d) => ({ key: `c:${d}`, label: d, num: true, title: t('{domain} on the same results', { domain: d }), value: (r) => r.rivals?.[d], render: (r) => rivalCell(r, d, tracker.depth) })),
        { key: 'best', label: t('Best'), num: true },
        { key: 'spark', label: t('Trend'), sortable: false, export: false, render: (r) => sparkline(r.spark, { invert: true }) },
        { key: 'url', label: t('Ranking page'), render: (r) => (r.url ? externalLink(r.url, r.url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60)) : muted('–')) },
        { key: 'sv', label: tracker.locationName ? t('Local volume') : t('Volume'), num: true, title: tracker.locationName ? t('Monthly searches in {place}', { place: locationLabel(tracker.locationName, 1) }) : undefined },
        { key: 'kd', label: 'KD', num: true, render: (r) => difficulty(r.kd) },
        { key: 'cpc', label: 'CPC', num: true, render: (r) => (r.cpc === null ? muted('–') : formatMoney(r.cpc, 2)) },
        { key: 'features', label: t('SERP features'), value: (r) => features(r).join(' '), render: (r) => features(r).map((f) => h('span.ax-badge.seo-rank-tag', { title: featureName(f) }, TAGS[f])) },
        { key: 'band', label: t('Position'), hidden: true, value: bands },
        { key: 'move', label: t('Change'), hidden: true },
        // Not ranking counts as one past the depth, so "up to 10" leaves it out.
        { key: 'range', label: t('Position range'), hidden: true, value: (r) => (r.checked ? (r.pos ?? tracker.depth + 1) : undefined) },
      ], { p }),
      filters: [
        { key: 'band', type: 'choice', label: t('Position'), options: choices({ top3: 'Top 3', top10: 'Top 10', top20: 'Top 20', top100: 'Top 100', none: 'Not ranking' }) },
        { key: 'move', type: 'choice', label: t('Change'), options: choices({ up: 'Up', down: 'Down', new: 'new', lost: 'lost' }) },
        { key: 'range', type: 'range' },
        ...(tagged.length ? [{ key: 'tags', type: 'choice', options: tagged.map((x) => ({ value: x.tag, label: `${x.tag} (${x.count})` })) }] : []),
        { key: 'sv', type: 'range' },
      ],
      actions: [
        { label: t('Check these'), icon: 'play', run: (rows) => checkNow(rows.map((r) => r.id)) }, { label: t('Pin'), run: pin(true) }, { label: t('Unpin'), run: pin(false) },
        { label: t('Add tags'), icon: 'plus', run: retag('add') }, { label: t('Remove tags'), run: retag('remove') }, { label: t('Remove'), icon: 'trash', run: remove },
      ],
    })
    body.replaceChildren(
      h('div.ax-cluster', devices.length > 1 ? segmented(devices.map((d) => ({ value: d, label: t(DEVICES[d]) })), state.device, (v) => draw((state.device = v))) : null, h('span.ax-small', t('Compare with')), segmented(Object.keys(rank.PERIODS).map((x) => ({ value: x, label: x })), state.period, (v) => draw((state.period = v)))),
      stats([
        { label: t('Keywords'), value: formatNumber(s.total), hint: s.checked < s.total ? t('{n} not checked yet', { n: s.total - s.checked }) : null },
        { label: t('Top 3'), value: s.top3, delta: s.top3 - s.prevTop3 },
        { label: t('Top 10'), value: s.top10, delta: s.top10 - s.prevTop10 },
        { label: t('Average position'), value: s.avg ?? '–', delta: s.avg !== null && s.prevAvg !== null ? Math.round((s.prevAvg - s.avg) * 10) / 10 : null },
        { label: t('Visibility'), value: vis === undefined ? '–' : `${vis}%`, hint: t('Clicks you’d get of the most possible, by volume') },
        { label: t('Moved'), value: `↑${s.up + s.new} ↓${s.down + s.lost}` },
      ]),
      tabs([
        { id: 'keywords', label: t('Keywords'), count: keywords.length, render: (pn) => pn.append(table.node) },
        { id: 'history', label: t('History'), render: (pn) => pn.append(history()) },
        { id: 'trend', label: t('Trend'), render: (pn) => pn.append(h('div.ax-stack', movers(rows), trend())) },
        { id: 'rivals', label: t('Competitors'), count: comps.length || null, render: (pn) => pn.append(rivals(rows, s)) },
      ], { active: state.tab, onChange: (x) => (state.tab = x) }).node,
    )
  }
  const trend = () => {
    const cs = checks.filter((c) => c.stats?.[state.device]).reverse()
    if (!cs.length) return empty('chart', t('No trend yet'), t('Each full check adds to it.'))
    const over = (key, name, format) => card(h('h3.ax-title', t(name)), lineChart({ series: [{ name: t(name), points: cs.map((c) => ({ x: c.at, y: c.stats[state.device][key] })) }], invert: key === 'avg', format, height: 180 }))
    const keys = [['b3', '1–3'], ['b10', '4–10'], ['b20', '11–20'], ['bx', t('Further')]].map(([key, name]) => ({ key, name }))
    return h('div.seo-grid2', card(h('h3.ax-title', t('Keywords by position')), stackChart({ steps: cs.map((c) => ({ x: c.at, values: c.stats[state.device] })), keys })), over('avg', 'Average position'), over('vis', 'Visibility', (v) => `${Math.round(v)}%`))
  }
  // OpenSEO's biggest moves: new and lost keywords count as the whole depth.
  const movers = (rows) => {
    const { up, down } = rank.biggestMoves(rows, tracker.depth)
    const at = (x) => x ?? `>${tracker.depth}`
    const list = (title, items) => card(h('h3.ax-title', title, ' ', h('span.ax-small.ax-muted', t('since {p} ago', { p: state.period }))),
      items.length ? h('ul.seo-rank-movers', items.map((r) => h('li', h('button.seo-rank-mover', { type: 'button', title: t('Position history'), onclick: () => open(r.id) }, moveBadge(r), h('span', r.keyword), h('span.ax-muted.ax-num', `${at(r.prev)} → ${at(r.pos)}`))))) : h('p.ax-muted', t('No keyword moved.')))
    return h('div.seo-grid2', list(t('Moved up'), up), list(t('Moved down'), down))
  }
  // Keywords down, the latest checks across, each place tinted by its band.
  const history = () => {
    const m = rank.historyMatrix(keywords, state.device)
    if (!m.ats.length) return empty('chart', t('No history yet'), t('Each check adds a column.'))
    const cell = (c) => (c === undefined ? '' : c === null ? muted('–', t('Not in the top {n}', { n: tracker.depth })) : h(`span.seo-rank-mx.is-${band(c)}`, c))
    return dataTable({
      name: `rank-history-${tracker.domain}-${state.device}`,
      rows: m.rows,
      compact: true,
      onRow: (r) => open(r.id),
      columns: [
        { key: 'keyword', label: t('Keyword') },
        ...m.ats.map((at, i) => ({ key: `h${i}`, label: formatDate(at, { short: true }), title: formatDate(at, { time: true }), num: true, value: (r) => r.cells[i], render: (r) => cell(r.cells[i]) })),
        { key: 'change', label: t('Change'), num: true, title: t('Places gained since {p}', { p: formatDate(m.ats[0]) }), render: (r) => moveBadge(r) },
      ],
    }).node
  }
  const rivals = (rows, s) => {
    const why = t('Their places come from the results each check already reads, at no extra cost.')
    if (!comps.length) return empty('users', t('No competitors yet'), `${t('Track up to 10 competitor domains on these keywords.')} ${why}`, button(t('Add competitors'), { icon: 'plus', onclick: settings }))
    const you = { domain: tracker.domain, you: true, seen: s.checked, top3: s.top3, top10: s.top10, avg: s.avg, vis: s.vis, ahead: null }
    return h('div.ax-stack', dataTable({
      name: `rank-competitors-${tracker.domain}-${state.device}`,
      rows: [you, ...rank.rivalSummary(rows, comps)],
      rowKey: (r) => r.domain,
      search: false,
      compact: true,
      columns: tipped([
        { key: 'domain', label: t('Domain'), render: (r) => (r.you ? h('strong', r.domain, ' ', muted(t('(you)'))) : r.domain) },
        { key: 'seen', label: t('Keywords'), num: true },
        { key: 'top3', label: t('Top 3'), num: true },
        { key: 'top10', label: t('Top 10'), num: true },
        { key: 'avg', label: t('Average position'), num: true },
        { key: 'vis', label: t('Visibility'), num: true, render: (r) => `${r.vis}%` },
        { key: 'ahead', label: t('Ahead of you'), num: true },
      ]),
    }).node, h('p.ax-hint', `${why} ${t('A competitor added now shows from the next check.')}`))
  }

  replace(root,
    pageHead(rank.trackerLabel(tracker), `${line(tracker)} · ${checkedAgo(tracker)}`,
      button(t('All trackers'), { ghost: true, onclick: () => ctx.go('rank') }),
      button(t('Settings'), { icon: 'gear', onclick: settings }),
      button(t('Copy to another market'), { icon: 'copy', onclick: copyTo }),
      button(t('Add keywords'), { icon: 'plus', onclick: () => adding([]) }),
      button(t('Check now'), { primary: true, icon: 'play', disabled: Boolean(active), onclick: () => checkNow() })),
    progress,
    last?.error ? notice(`${last.errorCode === 'place' ? t('Your last rank check didn’t run.') : last.status === 'failed' ? t('The last check failed.') : t('The last check was partial; the rest keep their previous position.')} ${last.error}`, last.status === 'failed' ? 'danger' : 'warning') : null,
    tracker.lastSkipReason ? notice(t(SKIPS[tracker.lastSkipReason] ?? tracker.lastSkipReason), 'warning') : null,
    body,
  )
  draw()
  const handed = rank.handedKeywords(ctx.route.query)
  if (handed.length) {
    await adding(handed)
    return ctx.go(`rank/${id}`, { replaceHistory: true })
  }
  const timer = active && setInterval(async () => {
    const c = await db.get('rank-check', active.id)
    if (rank.isActive(c)) showProgress(c)
    else ctx.refresh()
  }, 20_000)
  return () => clearInterval(timer)
}

async function historyDialog(tracker, kw, device) {
  const devices = rank.deviceList(tracker.devices)
  const comps = tracker.competitors ?? []
  // Competitors' places over time are on the stored result of each check.
  const res = comps.length ? (await rank.keywordResults(kw.id).catch(() => [])).filter((r) => r.device === device && r.rivals).sort((a, b) => a.at - b.at) : []
  void dialog({
    title: kw.keyword,
    wide: true,
    body: h('div.ax-stack',
      lineChart({ series: devices.map((d) => ({ name: t(DEVICES[d]), points: (kw.hist?.[d] ?? []).map(([x, y]) => ({ x, y })) })), invert: true, label: t('Position over time') }),
      h('p.ax-hint', t('1 is the top; gaps are checks where it wasn’t in the top {n}.', { n: tracker.depth })),
      res.length ? [h('h3.ax-title', t('Next to your competitors ({device})', { device: t(DEVICES[device]) })), lineChart({ series: [{ name: tracker.domain, points: res.map((r) => ({ x: r.at, y: r.position })) }, ...comps.map((d) => ({ name: d, points: res.map((r) => ({ x: r.at, y: r.rivals[d] ?? null })) }))], invert: true, label: t('Position over time') })] : null,
      devices.map((d) => kw.last?.[d] && h('p', `${t(DEVICES[d])}: ${kw.last[d].p ?? '–'} · ${t('best {n}', { n: kw.best?.[d]?.p ?? '–' })} · `, kw.last[d].url ? externalLink(kw.last[d].url) : '–')),
      externalLink(rank.googleSerpUrl(kw.keyword, tracker), t('Search on Google in this market'))),
  })
}

/** Resolves { ids, check } (check: start one for them now), or false. Handed-over keywords stay whole, never comma-split. */
async function addDialog(tracker, keywords, handed) {
  const existing = keywords.map((k) => k.keyword)
  const saved = (await listSaved(tracker.projectId, { locationCode: tracker.locationCode })).filter((s) => !existing.includes(s.keyword)).slice(0, 500)
  const picks = new Set(handed)
  const opts = { matchCase: false, check: true }
  const box = textarea({ rows: 6, placeholder: t('One per line or comma-separated') })
  const tagBox = input({ placeholder: 'blog, pricing' })
  const hint = h('p.ax-hint')
  const fresh = () => rank.prepareKeywords([...keywordList(box.value, { keepCase: true, max: rank.MAX_KEYWORDS }), ...picks], { languageCode: tracker.languageCode, matchCase: opts.matchCase, existing }).add
  // A scheduled check within the hour covers them, so they aren't paid for twice.
  const soon = tracker.nextCheckAt > 0 && tracker.nextCheckAt - Date.now() <= 3_600_000
  const cost = (list) => rank.metricsCostUsd(tracker, list.length) + (opts.check && !soon ? rank.estimateCost({ keywords: list, devices: tracker.devices, depth: tracker.depth }).costUsd : 0)
  const update = () => {
    const list = fresh()
    const month = rank.estimateCost({ keywords: [...existing, ...list], devices: tracker.devices, depth: tracker.depth, schedule: tracker.schedule }).monthlyCostUsd
    hint.textContent = t('{n} new, up to {now} now and {month} a month on the schedule.', { n: list.length, now: formatMoney(cost(list)), month: formatMoney(month) })
  }
  const pickList = (list, on) => h('div.seo-rank-picks', list.map((k) => checkbox(k, on, (x) => update(x ? picks.add(k) : picks.delete(k)))))
  box.addEventListener('input', debounce(update, 200))
  update()
  const ok = await dialog({
    title: t('Add keywords'),
    wide: true,
    body: h('div.ax-stack',
      handed.length ? h('details', { open: true }, h('summary', t('Sent here ({n})', { n: handed.length })), pickList(handed, true)) : null,
      field(t('Keywords'), box),
      saved.length ? h('details', h('summary', t('From saved keywords ({n})', { n: saved.length })), pickList(saved.map((s) => s.keyword), false)) : null,
      field(t('Tags'), tagBox, t('Optional. Separate tags with commas.')),
      checkbox(t('Match case: track exactly as typed'), false, (v) => update((opts.matchCase = v))),
      checkbox(soon ? t('Check them now (a scheduled check starts within the hour)') : t('Check them now'), !soon, (v) => update((opts.check = v))),
      hint),
    actions: [{ label: t('Cancel'), value: false }, { label: t('Add'), primary: true, value: true }],
  })
  const list = ok ? fresh() : []
  if (!list.length || !(await confirmCost(t('Add {n} keyword(s) with their volume, difficulty and CPC.', { n: list.length }), cost(list)))) return false
  const res = await rank.addKeywords(tracker, list, { matchCase: opts.matchCase, tags: normalizeTags(tagBox.value) })
  toast(`${t('Added {n} keyword(s).', { n: res.added.length })} ${res.overLimit ? t('{n} didn’t fit.', { n: res.overLimit }) : ''} ${res.costUsd ? formatMoney(res.costUsd) : ''}`, 'success')
  return { ids: res.added.map((k) => k.id), check: opts.check && !soon && res.added.length > 0 }
}

/** A new tracker, a tracker's settings, or (from) a copy of a tracker in another market, as OpenSEO's "Add location". */
async function trackerForm(project, tracker, from = null) {
  const v = tracker ? { ...tracker } : from ? { ...from, locationName: '' } : { domain: project.domain, locationCode: project.locationCode, languageCode: project.languageCode, locationName: '', devices: 'mobile', depth: 40, schedule: 'weekly', notify: false }
  const copy = { on: Boolean(from?.keywordCount), metrics: false }
  const theirs = (await loadContext(project.id).catch(() => null))?.competitors?.map((c) => c.domain) ?? []
  const st = v.scheduleTime ?? {}
  const err = h('p.ax-hint.seo-rank-error', { role: 'alert' })
  const cost = h('p.ax-hint')
  const showCost = () => {
    const n = tracker?.keywordCount || (copy.on && from.keywordCount) || 100
    const e = rank.estimateCost({ keywords: Array(n).fill(''), devices: v.devices, depth: v.depth, schedule: v.schedule })
    cost.textContent = t('{n} keywords: up to {check} a check, {month} a month.', { n, check: formatMoney(e.costUsd), month: formatMoney(e.monthlyCostUsd) })
  }
  const cities = h('datalist#seo-rank-cities')
  const lang = select(languages().map((l) => ({ value: l.code, label: l.label })), v.languageCode, (x) => (v.languageCode = x))
  const where = select(countries().map((c) => ({ value: c.code, label: c.label })), v.locationCode, (x) => {
    v.locationCode = Number(x)
    v.languageCode = lang.value = country(x).languageCode
  })
  const city = input({ value: v.locationName ?? '', placeholder: t('The whole country'), list: 'seo-rank-cities', oninput: debounce(async (e) => {
    v.locationName = e.target.value.trim()
    if (v.locationName.length > 1) cities.replaceChildren(...(await searchPlaces(v.locationCode, v.locationName).catch(() => [])).map((p) => h('option', { value: p.name }, t(p.type))))
  }, 300) })
  const domain = input({ value: v.domain, oninput: (e) => (v.domain = e.target.value) })
  for (const c of [domain, where, lang, city]) c.disabled = Boolean(tracker) // a new market is a new tracker
  const time = input({ type: 'time', value: st.hour === undefined ? '' : `${String(st.hour).padStart(2, '0')}:${String(st.minute).padStart(2, '0')}`, onchange: () => (v.moved = true) })
  const weekday = select([0, 1, 2, 3, 4, 5, 6].map((d) => ({ value: d, label: new Date(Date.UTC(2024, 0, 7 + d)).toLocaleDateString(undefined, { weekday: 'long', timeZone: 'UTC' }) })), st.weekday ?? new Date().getDay(), () => (v.moved = true))
  const rivals = textarea({ value: (v.competitors ?? []).join('\n'), rows: 3, placeholder: 'competitor.com' })
  const threshold = input({ type: 'number', min: 1, max: 50, value: v.notifyThreshold ?? 3 })
  const body = (close) => {
    const save = async () => {
      try {
        const [hour, minute] = time.value.split(':').map(Number)
        const scheduleTime = time.value && v.schedule !== 'manual' ? { hour, minute, weekday: v.schedule === 'weekly' ? Number(weekday.value) : undefined, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone } : null
        const { devices, depth, schedule, notify } = v
        const more = { notifyThreshold: Number(threshold.value), competitors: rivals.value.split(/[\s,]+/) }
        if (tracker) return close(await rank.updateTracker(tracker.id, { devices, depth, schedule, notify, ...more, ...(v.moved || schedule !== tracker.schedule ? { scheduleTime } : {}) }))
        const n = from?.keywordCount ?? 0
        if (copy.on && copy.metrics && !(await confirmCost(t('Copy {n} keyword(s) with their volume, difficulty and CPC.', { n }), rank.metricsCostUsd(v, n)))) return
        const made = await rank.createTracker(project, { ...v, ...more, scheduleTime, copyFrom: copy.on ? from.id : null, copyMetrics: copy.metrics })
        if (made.restored) toast(t('This tracker was archived; it is back with its history.'))
        else if (made.copied) toast(`${t('Added {n} keyword(s).', { n: made.copied })} ${made.costUsd ? formatMoney(made.costUsd) : ''}`, 'success')
        close(made.tracker)
      } catch (e) {
        err.textContent = e.message
      }
    }
    const archive = async () => close(await rank.updateTracker(tracker.id, { archived: !tracker.archived }))
    const remove = async () => (await confirm(t('Delete this tracker?'), t('Its keywords and history go. Archiving keeps them.'))) && close(await rank.deleteTracker(tracker.id).then(() => ({})))
    showCost()
    return h('div.ax-stack',
      h('div.seo-form', field(t('Domain'), domain, t('Subdomains count too.')), field(t('Country'), where), field(t('Language'), lang), field(t('City'), city, t('Optional, for local rankings.')), cities),
      from ? checkbox(t('Copy {n} keyword(s) from {label}, with their pins and tags', { n: from.keywordCount ?? 0, label: rank.trackerLabel(from) }), copy.on, (x) => showCost((copy.on = x))) : null,
      from ? checkbox(t('Also get their volume, difficulty and CPC in this market (paid; the price shows first)'), false, (x) => (copy.metrics = x)) : null,
      field(t('Devices'), segmented(choices(DEVICES), v.devices, (x) => showCost((v.devices = x)))),
      field(t('Search depth'), select([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((p) => ({ value: p * 10, label: t('Top {n} · {p} page(s)', { n: p * 10, p }) })), v.depth, (x) => showCost((v.depth = Number(x))))),
      field(t('Schedule'), segmented(choices(SCHEDULES), v.schedule, (x) => showCost((v.schedule = x)))),
      h('div.seo-form', field(t('At'), time, t('Optional; else early morning UTC.')), field(t('On (weekly)'), weekday)),
      field(t('Competitors'), rivals, t('Up to 10 domains, one per line. Their places come from the same results, at no extra cost.')),
      theirs.length ? button(t('Add the project’s competitors'), { small: true, ghost: true, onclick: () => (rivals.value = [...new Set([...rivals.value.split(/[\s,]+/), ...theirs])].filter(Boolean).slice(0, rank.MAX_COMPETITORS).join('\n')) }) : null,
      h('div.seo-form', toggle(t('Notify me when rankings move'), v.notify, (x) => (v.notify = x)), field(t('By at least'), threshold, t('Places, 1 to 50. Coming in or dropping out always counts.'))),
      cost, err,
      h('div.ax-dialog__actions', tracker ? [button(t('Delete'), { danger: true, ghost: true, onclick: remove }), button(tracker.archived ? t('Restore') : t('Archive'), { ghost: true, onclick: archive })] : null, h('span.ax-spacer'), button(t('Cancel'), { onclick: () => close(null) }), button(t('Save'), { primary: true, onclick: save })))
  }
  return dialog({ title: tracker ? t('Tracker settings') : from ? t('Copy to another market') : t('New tracker'), body, actions: [] })
}

await wordsFor(import.meta.url)
