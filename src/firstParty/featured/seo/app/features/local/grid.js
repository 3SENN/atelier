/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// One grid scan as local rank trackers draw it: rank-coloured pins and cells, the numbers, who Maps lists at the picked
// point and who else ranks; against an earlier scan, how each point moved; against a rival, head to head.
import { formatNumber, formatPercent, t, wordsFor } from '../../core/i18n.js'
import { dataTable } from '../../core/table.js'
import { button, confirmCost, errorText, externalLink, field, h, notice, replace, section, select, stats, toast } from '../../core/ui.js'
import { HEAT_LEGEND, NOT_FOUND, RANK_DEPTH, businessQuery, cellOf, compareScans, competitors, costOf, directionFrom, fetchProfile, findBusiness, formatDistance, headToHead, heat, isActive, matchTarget, pointLabel, rivalsOf, saveProfile, sideBySide, summarize } from './logic.js'
import { slippyMap } from './map.js'

await wordsFor(import.meta.url)

const own = (r, scan) => matchTarget([r], scan.target)
const name = (r) => (r.cid ? externalLink(`https://www.google.com/maps?cid=${encodeURIComponent(r.cid)}`, r.title) : r.title)
const chip = (rank) => h('span.seo-local-rankchip', { style: { background: heat(rank).fill, color: heat(rank).ink } }, String(rank))
export const slug = (s) => String(s).replace(/\W+/g, '-')

/** The scan's numbers; with an earlier scan's summary, how each moved (positive is better). */
export function scanNumbers(s, earlier = null) {
  const ok = s?.completed > 0
  const d = (key, lowerBetter) => (ok && earlier?.completed && s[key] !== null && earlier[key] !== null ? Math.round((lowerBetter ? earlier[key] - s[key] : s[key] - earlier[key]) * 10) / 10 : null)
  const value = (key) => (ok && s[key] !== null ? formatNumber(s[key]) : '–')
  return stats([
    { label: t('Average rank'), value: value('averageRank'), hint: t('where found'), delta: d('averageRank', true) },
    { label: t('Average position'), value: value('averageTotalRank'), hint: t('not found counts as 21'), delta: d('averageTotalRank', true) },
    { label: t('In the top 3'), value: ok ? formatPercent((s.top3Percent ?? 0) / 100, 0) : '–', delta: d('top3Percent', false) },
    { label: t('Found at'), value: ok ? formatNumber(s.found) : '–', hint: ok ? t('of {n} points', { n: s.completed }) : null, delta: d('found', false) },
  ])
}

/** Who Google Maps listed at a point, the tracked business marked, and where it was when it isn't listed. */
function pointPanel(p, scan, unit) {
  const head = h('div.seo-local-panel__head', h('h3', t('Results here')), p ? h('small.seo-muted', `${t('Row {row}, column {col}', { row: p.row + 1, col: p.col + 1 })} · ${directionFrom(scan.center, p, unit)}`) : null)
  let body
  if (p?.status !== 'completed') body = h('p.seo-local-panel__msg', p?.status === 'failed' ? (p.error ?? t('Search failed')) : t('Not searched yet'))
  else if (!p.results?.length) body = h('p.seo-local-panel__msg', t('No businesses listed here'))
  else {
    body = h('div.seo-local-panel__scroll', h('ol.seo-local-results', p.results.map((r) => h(`li.seo-local-result${own(r, scan) ? '.is-own' : ''}`,
      h('span.ax-num', String(r.rank)),
      h('span.seo-local-result__main', h('strong', name(r)), r.address ? h('small', r.address) : null),
      h('span.ax-num.seo-muted', r.rating ? `${formatNumber(r.rating)} ★ (${formatNumber(r.reviews ?? 0)})` : '–')))),
    p.results.some((r) => own(r, scan)) ? null : h('p.seo-local-panel__msg', h('strong', scan.title ?? ''), ' ', p.results.length >= RANK_DEPTH ? t('isn’t in the top {n} here.', { n: RANK_DEPTH }) : t('isn’t among the {n} listings returned here.', { n: p.results.length })))
  }
  return h('aside.seo-local-panel', { 'aria-live': 'polite' }, head, body)
}

/** The business against a rival from the scan's own lists (free): side by side, then who is higher and nearer where. */
function rivalView(scan, points, unit, home) {
  const rivals = rivalsOf(points, scan.target)
  if (!rivals.length) return null
  const box = h('div.ax-stack')
  const us = scan.title ?? t('This business')
  const td = (s, v, n) => h(`td.ax-num${s.better === n ? '.is-better' : ''}`, typeof v === 'boolean' ? t(v ? 'Yes' : 'No') : typeof v === 'number' ? formatNumber(v) + s.suffix : (v ?? '–'))
  const km = (v) => (v === null ? '–' : formatDistance(v, unit))
  const rank = (n) => (n ? chip(n) : '–')
  let drawn = null
  async function draw(rival) {
    drawn = rival
    const hh = headToHead(points, scan.target, rival, home)
    const [mine, theirs] = await Promise.all([findBusiness(scan.projectId, scan.target), findBusiness(scan.projectId, rival)])
    if (drawn !== rival) return
    // The one paid step here: their profile adds photos, attributes and the claim.
    const get = button(t('Fetch their profile'), { small: true, icon: 'download', onclick: async () => {
      if (!(await confirmCost(t('Fetch {what} of {name}.', { what: t('Profile'), name: rival.title }), costOf.profile()))) return
      get.disabled = true
      const out = await fetchProfile({ projectId: scan.projectId, ...businessQuery({ ...rival, languageCode: scan.languageCode }) }).catch((err) => toast(errorText(err), 'danger'))
      if (out?.profile) await saveProfile(scan.projectId, out.profile)
      else if (out) toast(t('Google has no profile for this business.'), 'warning')
      draw(rival)
    } })
    replace(box,
      h('div.seo-form.seo-local-controls', field(t('Compare with'), select(rivals.map((r, i) => ({ value: i, label: r.title })), rivals.indexOf(rival), (i) => draw(rivals[i]))), theirs?.profile ? null : get),
      h('div.seo-local-cols',
        h('table.seo-local-h2h', h('thead', h('tr', h('th'), h('th', us), h('th', rival.title))),
          h('tbody', sideBySide(points, hh, [scan.target, mine], [rival, theirs]).filter((s) => s.mine !== null || s.theirs !== null).map((s) => h('tr', h('th', t(s.label)), td(s, s.mine, 1), td(s, s.theirs, 2))))),
        dataTable({
          name: `local-h2h-${slug(scan.keyword)}`, search: false, compact: true, rows: hh.rows,
          columns: [
            { key: 'where', label: t('Where'), value: (r) => directionFrom(scan.center, r, unit) },
            { key: 'mine', label: us, num: true, render: (r) => rank(r.mine) },
            { key: 'theirs', label: rival.title, num: true, render: (r) => rank(r.theirs) },
            ...(home ? [{ key: 'toMe', label: t('Distance to {name}', { name: us }), num: true, render: (r) => km(r.toMe) }] : []),
            { key: 'toThem', label: t('Distance to {name}', { name: rival.title }), num: true, render: (r) => km(r.toThem) },
            { key: 'ahead', label: t('Ranks higher'), value: (r) => [rival.title, '–', us][r.ahead + 1] },
          ],
        }).node))
  }
  void draw(rivals[0])
  return box
}

function tables(scan, points, unit, earlier, home) {
  const change = earlier ? new Map(compareScans(points, earlier).map((c) => [`${c.row}:${c.col}`, c])) : null
  const rows = points.map((p) => ({ ...p, key: `${p.row}:${p.col}`, where: directionFrom(scan.center, p, unit), top: p.results?.[0]?.title ?? null, before: change?.get(`${p.row}:${p.col}`)?.before }))
  const pointTable = dataTable({
    name: `local-grid-${slug(scan.keyword)}`, rowKey: (r) => r.key, compact: true,
    columns: [
      { key: 'key', label: t('Point'), value: (r) => `${r.row + 1},${r.col + 1}` },
      { key: 'where', label: t('Where') },
      { key: 'rank', label: t('Position'), num: true, render: (r) => (r.rank ? chip(r.rank) : h('span.ax-muted', pointLabel(r))) },
      ...(earlier ? [{ key: 'before', label: t('Before'), num: true, value: (r) => r.before ?? null }] : []),
      { key: 'resultsCount', label: t('Listings'), num: true },
      { key: 'top', label: t('#1 here') },
      { key: 'latitude', label: 'Lat', num: true, digits: 7 },
      { key: 'longitude', label: 'Lng', num: true, digits: 7 },
    ],
    rows,
  })
  const rivals = competitors(points, { limit: 15 })
  const vs = rivalView(scan, points, unit, home)
  const rivalTable = dataTable({
    name: `local-competitors-${slug(scan.keyword)}`, rowKey: (r) => r.cid ?? r.placeId ?? r.title, search: false, compact: true,
    columns: [
      { key: 'title', label: t('Business'), render: (r) => (own(r, scan) ? h('strong', name(r)) : name(r)) },
      { key: 'wins', label: t('#1 at'), num: true },
      { key: 'top3Percent', label: t('Top 3 at'), num: true, render: (r) => `${r.top3} (${r.top3Percent}%)` },
      { key: 'averageRank', label: t('Average rank'), num: true, digits: 1 },
      { key: 'listed', label: t('Listed at'), num: true },
      { key: 'rating', label: t('Rating'), num: true, digits: 1 },
      { key: 'reviews', label: t('Reviews'), num: true },
    ],
    rows: rivals,
  })
  return [
    rivals.length ? section(t('Who else ranks here'), t('Businesses on the map by how many points they hold a top-3 spot.'), rivalTable.node) : '',
    vs ? section(t('Head to head'), t('From this scan’s own results, at no extra cost. The better value is highlighted.'), vs) : '',
    section(t('Every point'), `${formatDistance(scan.spacingKm, unit)} · zoom ${scan.zoom}`, pointTable.node),
  ]
}

/** The whole scan; update(scan, points) redraws after a collection without moving the map. earlier: an earlier scan's points. */
export function scanView(scan, points, { unit = 'km', earlier = null, earlierSummary = null, storefront = null } = {}) {
  let current = { scan, points }
  let selected = null
  const home = Number.isFinite(storefront?.lat) ? { latitude: storefront.lat, longitude: storefront.lng } : null
  const numbers = h('div')
  const panel = h('div')
  const lower = h('div.ax-stack')
  const map = slippyMap({ label: t('Rank at each point'), center: { lat: scan.center.latitude, lng: scan.center.longitude } })
  map.node.classList.add('seo-local-map--grid')
  const legend = h('ul.seo-local-legend', { 'aria-label': t('Rank at each point') }, [...HEAT_LEGEND, [t('Not in top 20'), NOT_FOUND.fill], [t('Pending'), '', 'pending'], [t('Search failed'), '', 'failed']].map(([text, fill, kind]) => h('li', h('i.seo-local-swatch', { dataset: { kind: kind ?? 'rank' }, style: { background: fill } }), text)))

  function draw(refit) {
    const { scan: s, points: pts } = current
    const changes = earlier ? new Map(compareScans(pts, earlier).map((c) => [`${c.row}:${c.col}`, c])) : null
    const chosen = pts.find((p) => `${p.row}:${p.col}` === selected) ?? pts[Math.floor(pts.length / 2)]
    map.setCells(pts.filter((p) => p.status === 'completed').map((p) => ({ ...cellOf(p, s.center, s.spacingKm), fill: heat(p.rank).fill })))
    const pins = pts.map((p) => {
      const c = changes?.get(`${p.row}:${p.col}`)
      const done = p.status === 'completed'
      return {
        lat: p.latitude, lng: p.longitude, fill: done ? heat(p.rank).fill : '', ink: done ? heat(p.rank).ink : '', on: chosen === p, kind: done ? 'rank' : p.status,
        label: done ? (p.rank ? String(p.rank) : '–') : p.status === 'failed' ? '!' : '', badge: c?.change ? (c.change > 0 ? '▲' : '▼') : null, badgeTone: c?.change > 0 ? 'up' : 'down',
        title: `${t('Row {row}, column {col}', { row: p.row + 1, col: p.col + 1 })}: ${pointLabel(p)}${c?.before === undefined ? '' : `, ${t('was {n}', { n: c.before ?? '–' })}`}`,
        onClick: () => {
          selected = `${p.row}:${p.col}`
          draw(false)
        },
      }
    })
    if (Number.isFinite(storefront?.lat)) pins.unshift({ ...storefront, size: 'dot', kind: 'store' })
    map.setPins(pins)
    if (refit) map.fit(pts.map((p) => ({ lat: p.latitude, lng: p.longitude })), 30)
    numbers.replaceChildren(scanNumbers(s.summary ?? summarize(pts), earlierSummary))
    panel.replaceChildren(pointPanel(chosen, s, unit))
  }

  const node = h('div.ax-stack.seo-local-scan', scan.error ? notice(scan.error, 'warning') : null, numbers,
    h('div.seo-local-ov', h('div.seo-local-ov__map', legend, map.node, h('p.ax-hint', t('No rank beside a full list of 20 means outranked; beside a short list, Google showed few businesses.'))), panel),
    lower)
  draw(true)
  lower.replaceChildren(...tables(scan, points, unit, earlier, home))
  return {
    node,
    update(nextScan, nextPoints) {
      current = { scan: nextScan, points: nextPoints }
      draw(false)
      if (!isActive(nextScan)) lower.replaceChildren(...tables(nextScan, nextPoints, unit, earlier, home))
    },
    destroy: () => map.destroy(),
  }
}
