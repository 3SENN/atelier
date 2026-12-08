/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Search Console (#/p/<id>/search-console[/inspect | /indexnow]?filters), free. Filters live in
// the address so the companion can open a view; inspection and IndexNow load only when opened.
import { lineChart, PALETTE } from '../../core/chart.js'
import { formatDate, formatNumber, formatPercent, plural, t, wordsFor } from '../../core/i18n.js'
import { dataTable } from '../../core/table.js'
import { button, confirm, dialog, externalLink, field, h, input, loading, notice, pageHead, replace, section, segmented, select, tabs, toast, toggle, useStyle } from '../../core/ui.js'
import { accountLine, cached, clearCache, connectPanel, copyText, delta, googleFailure, sitePicker, tiles, updatedLine } from './connect.js'
import * as G from './logic.js'

await wordsFor(import.meta.url)

useStyle(new URL('./style.css', import.meta.url).href)

const RANGES = [['last_7_days', 7, 'days'], ['last_28_days', 28, 'days'], ['last_3_months', 3, 'months'], ['last_6_months', 6, 'months'], ['last_12_months', 12, 'months'], ['last_16_months', 16, 'months']]
const TYPES = { web: 'Web', image: 'Image', video: 'Video', news: 'News tab', googleNews: 'Google News', discover: 'Discover' }
const OPS = { contains: 'contains', equals: 'is exactly', notContains: 'doesn’t contain' }
const DEVICES = { DESKTOP: 'Desktop', MOBILE: 'Mobile', TABLET: 'Tablet' }
const BRANDS = { BRANDED: 'Branded queries', NON_BRANDED: 'Non-branded queries' }
const opts = (map, any) => [...(any ? [{ value: '', label: t('Any') }] : []), ...Object.entries(map).map(([value, label]) => ({ value, label: t(label) }))]
const ranges = (list) => list.map(([value, n, unit]) => ({ value, label: t(`{n} ${unit}`, { n }) }))
const day = (d) => formatDate(`${d}T12:00:00`)
const pos = (n) => formatNumber(n, { maximumFractionDigits: 1 })
const pathCell = (url) => h('span', { title: url }, G.pagePath(url))
// The chart's numbers and colours; the tiles switch each on and off, as in OpenSEO.
const METRICS = { clicks: ['Clicks', PALETTE[0]], impressions: ['Impressions', PALETTE[4]], ctr: ['CTR', PALETTE[1]], position: ['Position', PALETTE[2]] }
const dot = (m) => h('span.seo-chart__dot', { style: { background: METRICS[m][1] } })

/** Clicks, impressions, CTR and (where results have them) position, against the period before; with pick ({ on, toggle }) each switches its chart. */
export function totalsTiles(cur, prev, hasPosition = true, pick) {
  const tile = (m, s) => (pick ? { ...s, label: [dot(m), s.label], on: pick.on.has(m), onclick: () => pick.toggle(m) } : s)
  return tiles([
    tile('clicks', { label: t('Clicks'), value: formatNumber(cur.clicks), change: G.change(cur.clicks, prev.clicks) }),
    tile('impressions', { label: t('Impressions'), value: formatNumber(cur.impressions), change: G.change(cur.impressions, prev.impressions) }),
    tile('ctr', { label: t('Average CTR'), title: t('The share of impressions that got a click.'), value: formatPercent(cur.ctr), change: G.change(cur.ctr, prev.ctr, { format: (n) => formatPercent(n) }) }),
    hasPosition && cur.impressions > 0 && tile('position', { label: t('Average position'), title: t('Where the site showed on average; 1 is the top.'), value: pos(cur.position), change: G.change(cur.position, prev.position, { lowerIsBetter: true, format: pos }) }),
  ].filter(Boolean))
}

/** The picked numbers over time, several overlaid each on its own scale as in OpenSEO, with the previous period (lined up by day number, dashed) when given. */
function trendChart(cur, prev, metrics, height) {
  const x = (d) => Date.parse(`${d.date}T12:00:00`)
  const one = metrics.length === 1
  const [metric] = metrics
  const format = (m) => (m === 'ctr' ? (n) => formatPercent(n) : m === 'position' ? pos : undefined)
  const series = metrics.flatMap((m) => {
    const y = (d) => (!d ? null : m === 'ctr' ? (d.impressions > 0 ? d.ctr : null) : d[m])
    const name = t(METRICS[m][0])
    const base = { scale: m, invert: m === 'position', format: format(m), color: METRICS[m][1] }
    return [{ ...base, name: one ? t('This period') : name, points: cur.map((d) => ({ x: x(d), y: y(d) })) }, prev && { ...base, name: one ? t('Previous period') : `${name} · ${t('Previous period')}`, dashed: true, ...(one && { color: 'var(--text-tertiary)' }), points: cur.map((d, i) => ({ x: x(d), y: y(prev[i]) })) }]
  })
  return lineChart({ series: series.filter(Boolean), own: !one, invert: one && metric === 'position', area: one && metric !== 'position', ...(one && format(metric) && { format: format(metric) }), height, label: metrics.map((m) => t(METRICS[m][0])).join(', ') })
}

/** OpenSEO's dashboard card: a range, its numbers and daily clicks, and searches new this week; 28 days reads the snapshot (ga: Analytics' sessions). */
export function searchCard(node, projectId, ga) {
  const body = h('div.ax-stack')
  const fresh = h('div')
  let shown = ''
  const draw = async (range) => {
    shown = range
    replace(body, loading())
    const snap = range === 'last_28_days' ? (await G.getBinding(projectId))?.snapshot : null
    const res = await G.refreshOrKeep(snap, () => (snap && !G.isStale(snap) ? snap : cached(`${projectId}|card|${range}`, () => (snap ? G.refreshSnapshot(projectId) : G.periodTotals(projectId, range))))).catch((failed) => ({ failed }))
    // A range picked since wins.
    if (shown !== range) return
    if (res.failed) return replace(body, googleFailure(res.failed, { retry: () => draw(range) }))
    const s = res.value
    replace(body,
      totalsTiles(s.totals, s.prevTotals),
      trendChart(s.daily.map((clicks, i) => ({ date: G.shiftDate(s.startDate, i), clicks, impressions: s.dailyImpressions?.[i] ?? null })), null, s.dailyImpressions ? ['clicks', 'impressions'] : ['clicks'], 140),
      h('p.ax-small.ax-muted', t('{range}, compared with {previous}', { range: `${day(s.startDate)} – ${day(s.endDate)}`, previous: `${day(s.prevStartDate)} – ${day(s.prevEndDate)}` }), ' · ', res.error ? t('Couldn’t update; these numbers are from before.') : updatedLine(s.at)),
      snap && ga ? h('p.ax-small', `${ga.label}: ${ga.value} ${ga.change ?? ''}`) : null,
    )
  }
  cached(`${projectId}|card|new`, () => G.emergingQueries(projectId)).then((n) => replace(fresh,
    h('h3.seo-google-subhead', { title: t('Searches seen in the latest week, not in the four weeks before.') }, t('New this week')),
    n.rows.length ? h('ol.seo-google-moved__list', n.rows.slice(0, 6).map((r) => h('li', h('span', r.query), h('span.ax-num.ax-muted', { title: t('Impressions') }, formatNumber(r.impressions))))) : h('p.ax-small.ax-muted', t(n.hasData ? 'No new searches this week.' : 'No search data yet.')),
  ), (err) => replace(fresh, googleFailure(err)))
  void draw('last_28_days')
  replace(node, segmented(ranges(RANGES.slice(0, 3)), 'last_28_days', draw, t('Date range')), body, fresh)
}

/** A breakdown's columns: the key (a path for pages, a country's name, a code in words), then the numbers. */
function columns(dim, hasPos, { change = true, key = 'key' } = {}) {
  const first = { page: { label: t('Page'), wrap: true, csv: (r) => r[key], render: (r) => pathCell(r[key]) }, country: { label: t('Country'), value: (r) => G.countryName(r[key]) }, date: { label: t('Date'), render: (r) => day(r[key]) }, device: { label: t('Device'), value: (r) => t(G.codeLabel(r[key])) }, searchAppearance: { label: t('Search appearance'), value: (r) => t(G.codeLabel(r[key])) } }[dim] ?? { label: t('Query'), wrap: true }
  return [
    { key, ...first },
    { key: 'clicks', label: t('Clicks'), num: true },
    change && { key: 'change', label: t('Change'), num: true, value: (r) => (r.prevClicks === null ? null : r.clicks - r.prevClicks), render: (r) => delta(r.clicks, r.prevClicks) },
    { key: 'impressions', label: t('Impressions'), num: true },
    { key: 'ctr', label: 'CTR', num: true, render: (r) => formatPercent(r.ctr), csv: (r) => Math.round(r.ctr * 10_000) / 10_000 },
    hasPos && { key: 'position', label: t('Position'), num: true, digits: 1 },
  ].filter(Boolean)
}

export default async function render(root, ctx) {
  const { project } = ctx
  const first = ['inspect', 'indexnow'].includes(ctx.route.rest[0]) ? ctx.route.rest[0] : 'performance'
  const [status, binding] = await Promise.all([G.googleStatus(), G.getBinding(project.id)])
  const page = { ctx, project, binding, alive: true }
  page.setAddress = (tab, q) => history.replaceState(null, '', ctx.href('search-console', tab === 'performance' ? '' : tab, q && Object.keys(q).length ? q : null))
  page.refresh = () => {
    clearCache()
    ctx.refresh()
  }
  page.pickSite = () => {
    tabset.show('performance')
    replace(tabset.panel('performance'), sitePicker(project, { onPicked: page.refresh, onChange: page.refresh }), binding?.gsc ? button(t('Disconnect'), { small: true, ghost: true, onclick: async () => {
      if (await confirm(t('Disconnect'), t('Disconnect Search Console from this project? Nothing changes in Search Console.'), { label: t('Disconnect') })) G.clearSite(project.id).then(page.refresh)
    } }) : null)
  }
  // Performance and inspection need the sign-in and a site; IndexNow needs neither.
  const gate = (panel, then) => {
    if (!status.signedIn) return replace(panel, connectPanel({ status, onDone: page.refresh }))
    if (!binding?.gsc) return replace(panel, sitePicker(project, { onPicked: page.refresh, onChange: page.refresh }))
    replace(panel, loading())
    then(panel)
  }
  const lazy = (file) => (p) => import(file).then((m) => m.default(p, page))
  const tabset = tabs([
    { id: 'performance', label: t('Performance'), render: (p) => gate(p, (panel) => performance(panel, page)) },
    { id: 'inspect', label: t('URL inspection'), render: (p) => gate(p, lazy('./inspect.js')) },
    { id: 'indexnow', label: 'IndexNow', render: lazy('./indexnow-ui.js') },
  ], { active: first, onChange: (id) => page.setAddress(id, null) })
  replace(root,
    pageHead(t('Search Console'), binding?.gsc ? G.siteLabel(binding.gsc.siteUrl) : t('Clicks, positions and indexing in Google Search, from your own Search Console. Free.'),
      status.signedIn ? accountLine(status, { onChange: page.refresh, using: binding?.gsc?.account }) : null,
      status.signedIn && binding?.gsc ? button(t('Change site'), { small: true, onclick: page.pickSite }) : null),
    tabset.node,
  )
  return () => {
    page.alive = false
  }
}

function performance(panel, page) {
  const { ctx, project, binding, setAddress, pickSite, refresh } = page
  const alive = () => page.alive
  let f = G.filtersFromQuery(ctx.route.query)
  let view = ctx.route.query.view || 'opportunities'
  const picked = new Set(['clicks'])
  let compare = true
  // [key, report] shown; kept if a refresh fails.
  let shown = null
  const scope = h('div.seo-google-scope')
  const body = h('div.ax-stack.seo-google-body')
  replace(panel, scope, body)
  const address = () => setAddress('performance', { ...G.queryFromFilters(f), ...(view !== 'opportunities' ? { view } : {}) })
  const setF = (next) => {
    f = G.filtersFromQuery(G.queryFromFilters(next))
    address()
    void load()
  }
  const fail = (err, retry) => googleFailure(err, { retry, onChange: refresh, repick: pickSite })
  const key = (...parts) => [project.id, JSON.stringify(f), ...parts].join('|')
  // Export names: the site, the table, its dates.
  const file = (what, r = G.resolveDateRange({ dateRange: f.dateRange })) => `${G.siteLabel(binding.gsc.siteUrl).replace(/[^\w.-]+/g, '_')}-${what}-${r.startDate}-to-${r.endDate}`
  const hasPos = () => G.QUERY_TYPES.has(f.searchType)

  const chips = () => [
    f.searchType !== 'web' && [t('Search type: {type}', { type: t(TYPES[f.searchType]) }), { searchType: 'web' }],
    f.device && [t('{what}: {value}', { what: t('Device'), value: t(DEVICES[f.device]) }), { device: undefined }],
    f.country && [t('{what}: {value}', { what: t('Country'), value: G.countryName(f.country) }), { country: undefined }],
    f.brand && [t(BRANDS[f.brand]), { brand: undefined }],
    f.pageFilter && [`${t('Page')} ${t(OPS[f.pageFilter.operator])} “${f.pageFilter.expression}”`, { pageFilter: undefined }],
    f.queryFilter && [`${t('Query')} ${t(OPS[f.queryFilter.operator])} “${f.queryFilter.expression}”`, { queryFilter: undefined }],
  ].filter(Boolean).map(([label, patch]) => h('span.seo-google-chip', label, button('', { ghost: true, small: true, icon: 'close', title: t('Remove'), onclick: () => setF({ ...f, ...patch }) })))

  const drawScope = (report) => {
    const r = report?.range
    replace(scope,
      h('div.seo-google-scope__row', segmented(ranges(RANGES), f.dateRange, (v) => setF({ ...f, dateRange: v }), t('Date range')), button(t('Filters'), { small: true, icon: 'filter', onclick: () => filterDialog(report) }), chips(), h('span.ax-spacer'), button(t('Refresh'), { small: true, ghost: true, onclick: () => load(true) })),
      r ? h('p.ax-small.ax-muted', t('{range}, compared with {previous}', { range: `${day(r.startDate)} – ${day(r.endDate)}`, previous: `${day(r.prevStartDate)} – ${day(r.prevEndDate)}` }), ' ', updatedLine(report.fetchedAt)) : null,
    )
  }

  const filterDialog = async (report) => {
    const d = { ...f }
    const pick = (map, k, any) => select(opts(map, any), d[k] ?? '', (v) => {
      d[k] = v || undefined
      sync()
    })
    const countries = Object.fromEntries((report?.countries ?? []).map((c) => [c.key, G.countryName(c.key)]).concat(d.country ? [[d.country, G.countryName(d.country)]] : []))
    const text = (k) => {
      const op = select(opts(OPS), d[k]?.operator ?? 'contains')
      const box = input({ value: d[k]?.expression ?? '' })
      return { node: h('div.seo-google-textfilter', op, box), value: () => (box.value.trim() ? { operator: op.value, expression: box.value.trim() } : undefined) }
    }
    const [pageText, queryText] = [text('pageFilter'), text('queryFilter')]
    const fields = { type: field(t('Search type'), pick(TYPES, 'searchType')), device: field(t('Device'), pick(DEVICES, 'device', true)), country: field(t('Country'), pick(countries, 'country', true)), brand: field(t('Brand'), pick(BRANDS, 'brand', true), t('Google can’t split by brand together with a query filter.')), page: field(t('Page'), pageText.node), query: field(t('Query'), queryText.node) }
    const sync = () => {
      fields.device.hidden = d.searchType === 'discover'
      fields.query.hidden = !G.QUERY_TYPES.has(d.searchType)
      fields.brand.hidden = d.searchType !== 'web' || report?.brandClassified === false
    }
    sync()
    const answer = await dialog({ title: t('Filters'), body: h('div.ax-stack', Object.values(fields)), actions: [{ label: t('Clear all'), value: 'clear' }, { label: t('Cancel'), value: null }, { label: t('Apply'), primary: true, value: 'apply' }] })
    if (answer === 'clear') setF({ dateRange: f.dateRange })
    else if (answer === 'apply') setF({ ...d, pageFilter: pageText.value(), queryFilter: queryText.value() })
  }

  async function load(fresh = false) {
    const k = key('report')
    const kept = shown?.[0] === k ? shown[1] : null
    drawScope(kept)
    if (kept) body.setAttribute('aria-busy', 'true')
    else replace(body, loading(t('Asking Search Console…')))
    const res = await G.refreshOrKeep(kept, () => cached(k, () => G.performanceReport(project.id, f), fresh)).catch((failed) => ({ failed }))
    body.removeAttribute('aria-busy')
    if (!alive()) return
    if (res.failed) return replace(body, fail(res.failed, () => load(true)))
    const report = res.value
    drawScope(report)
    if (res.error) {
      body.querySelector('.seo-google-kept')?.remove()
      return void body.prepend(h('div.seo-google-kept', h('p.ax-small', t('Couldn’t update the report. The numbers below are from before.')), fail(res.error, () => load(true))))
    }
    shown = [k, report]
    drawReport(report)
    // The dashboard shows the default view; another view refreshes it only when old.
    if (G.isDefaultView(f)) G.saveSnapshot(project.id, report).catch(() => {})
    else if (G.isStale(binding.snapshot)) G.refreshSnapshot(project.id).catch(() => {})
  }

  const drawReport = (report) => {
    if (!hasPos()) picked.delete('position')
    if (!picked.size) picked.add('clicks')
    const chartBox = h('div.ax-stack')
    // Several numbers stack, each on its own scale.
    const charts = () => replace(chartBox, picked.size ? trendChart(report.trend, compare && report.prevTrend, Object.keys(METRICS).filter((m) => picked.has(m)), 220) : null)
    const pick = { on: picked, toggle: (m) => {
      if (!picked.has(m)) picked.add(m)
      else if (picked.size > 1) picked.delete(m)
      charts()
      return picked.has(m)
    } }
    charts()
    const views = [
      ['opportunities', 'Opportunities', f.searchType === 'web'], ['query', 'Queries', hasPos()], ['page', 'Pages', true], ['country', 'Countries', true], ['device', 'Devices', true], ['searchAppearance', 'Search appearance', hasPos()], ['date', 'Dates', true],
    ].filter((v) => v[2]).map(([id, label]) => ({ id, label: t(label), render: (p) => (id === 'opportunities' ? opportunities(p, report) : breakdown(p, id)) }))
    if (!views.some((v) => v.id === view)) view = views[0].id
    replace(body,
      report.totals.impressions + report.prevTotals.impressions === 0 ? notice(t('No search data for this period and these filters. A newly added site shows data after a few days.')) : null,
      totalsTiles(report.totals, report.prevTotals, hasPos(), pick),
      section(t('Over time'), t('Click the numbers above to chart them.'), toggle(t('Previous period'), compare, (v) => {
        compare = v
        charts()
      }), chartBox),
      whatMoved(),
      tabs(views, { active: view, onChange: (id) => {
        view = id
        address()
      } }).node,
    )
  }

  const whatMoved = () => {
    let dim = hasPos() ? 'query' : 'page'
    const box = h('div')
    const draw = async () => {
      replace(box, loading())
      try {
        const moved = await cached(key('moved', dim), () => G.whatMoved(project.id, f, dim))
        const move = (r) => {
          const m = hasPos() && G.positionMove(r.prevPosition, r.position)
          return m && h(`span.seo-google-move.seo-google-delta${m.better ? '.is-up' : m.better === false ? '.is-down' : ''}`, { title: t('Average position before and after. Lower is better.') }, m.text)
        }
        const list = (rows) => (rows.length ? h('ol.seo-google-moved__list', rows.map((r) => h('li', h('button.seo-google-link', { type: 'button', title: r.key, onclick: () => openDetail(dim, r.key) }, dim === 'page' ? G.pagePath(r.key) : r.key), move(r), delta(r.clicks, r.prevClicks)))) : h('p.ax-muted.ax-small', t('Nothing moved much.')))
        replace(box, h('div.seo-grid2', ...['gained', 'lost'].map((k) => h('div', h('h3.seo-google-subhead', t(k === 'gained' ? 'Gained' : 'Lost')), list(moved[k])))))
      } catch (err) {
        replace(box, fail(err, draw))
      }
    }
    void draw()
    return section(t('What moved'), t('Most clicks gained and lost against the period before.'), hasPos() ? segmented([{ value: 'query', label: t('Queries') }, { value: 'page', label: t('Pages') }], dim, (v) => {
      dim = v
      void draw()
    }, t('What moved')) : null, box)
  }

  // Into the project's saved keywords, in its market.
  const saveQueries = (list) => import('../keywords/logic.js').then((K) => K.saveKeywords(project.id, list, { locationCode: project.locationCode, languageCode: K.dataLanguage(project.locationCode, project.languageCode), source: 'search-console' })).then((res) => toast(plural(res.saved.length, 'Saved {n} keyword.', 'Saved {n} keywords.'), 'success'), (err) => toast(err.message, 'danger'))

  // Selected queries go to rank tracking, saved keywords or research; pages to inspection or IndexNow.
  const actions = (dim, keyOf = (r) => r.key) => {
    const list = (rows, n = 1000) => encodeURIComponent(rows.map(keyOf).slice(0, n).join('\n'))
    const copy = { label: t('Copy'), icon: 'copy', clear: false, run: (rows) => copyText(rows.map((r) => G.sheetSafe(keyOf(r))).join('\n')) }
    if (dim === 'query') return [{ label: t('Track rankings'), icon: 'trend', run: (rows) => ctx.go(`rank?track=${list(rows)}`) }, { label: t('Save as keywords'), icon: 'bookmark', run: (rows) => saveQueries(rows.map(keyOf)) }, { label: t('Research'), icon: 'search', run: (rows) => ctx.go(`keywords?q=${list(rows)}`) }, copy]
    if (dim === 'page') return [{ label: t('Inspect'), icon: 'search', run: (rows) => ctx.go(`search-console/inspect?inspect=${list(rows, 100)}`) }, { label: 'IndexNow', icon: 'bolt', run: (rows) => ctx.go(`search-console/indexnow?urls=${list(rows, 100)}`) }, copy]
    return []
  }

  const breakdown = async (p, dim) => {
    replace(p, loading())
    let res
    try {
      res = await cached(key(dim), () => G.dimensionTable(project.id, f, dim))
    } catch (err) {
      return replace(p, fail(err, () => breakdown(p, dim)))
    }
    let rows = res.rows
    const more = button(t('Load 1,000 more'), { small: true, onclick: async () => {
      more.disabled = true
      const next = await G.dimensionTable(project.id, f, dim, { startRow: rows.length }).catch((err) => toast(err.message, 'danger'))
      if (next) {
        rows = [...rows, ...next.rows]
        table.setRows(rows)
        more.hidden = !next.hasMore
      }
      more.disabled = false
    } })
    more.hidden = !res.hasMore
    const filterBy = dim === 'country' || (dim === 'device' && f.searchType !== 'discover') ? (r) => setF({ ...f, [dim]: r.key }) : null
    const table = dataTable({
      columns: columns(dim, hasPos(), { change: dim !== 'date' }),
      rows,
      rowKey: (r) => r.key,
      selectable: dim === 'query' || dim === 'page',
      actions: actions(dim),
      filters: ['clicks', 'impressions', ...(hasPos() ? ['position'] : [])].map((k) => ({ key: k, type: 'range' })),
      sort: { key: dim === 'date' ? 'key' : 'clicks', dir: 'desc' },
      name: file(dim),
      onRow: dim === 'query' || dim === 'page' ? (r) => openDetail(dim, r.key) : filterBy,
      toolbar: [more],
    })
    replace(p, filterBy ? h('p.ax-hint', t('Click a row to filter by it.')) : null, table.node)
  }

  const opportunities = (p, report) => {
    const box = h('div')
    const draw = async (mode) => {
      if (mode === 'striking') {
        return replace(box, h('p.ax-hint', t('Queries whose best page ranks 5 to 20, where a better page moves real traffic.')), dataTable({
          columns: [...columns('query', true, { change: false, key: 'query' }).slice(0, 1), { key: 'page', label: t('Best page'), wrap: true, render: (r) => pathCell(r.page) }, ...columns('query', true, { change: false }).slice(1)],
          rows: report.striking, rowKey: (r) => r.query, selectable: true, actions: actions('query', (r) => r.query),
          filters: [{ key: 'impressions', type: 'range' }, { key: 'position', type: 'range' }], sort: { key: 'impressions', dir: 'desc' }, name: file('striking-distance'), onRow: (r) => openDetail('query', r.query),
        }).node)
      }
      if (!(await G.getBinding(project.id))?.ga4) return replace(box, notice([t('Connect Google Analytics to score pages by what visitors do on them.'), ' ', button(t('Analytics'), { small: true, onclick: () => ctx.go('analytics') })]))
      replace(box, loading())
      let res
      try {
        const ga4 = await import('./ga4.js')
        res = await cached(`${project.id}|scored`, () => ga4.searchOpportunities(project.id, { limit: 100 }))
      } catch (err) {
        return replace(box, fail(err, () => draw(mode)))
      }
      const warn = [res.scoring.engagementFallback && 'Scored by engagement rate: no page had key events.', res.warnings.includes('source_time_zones_differ') && 'Search Console and Analytics count days in different time zones.', res.warnings.includes('ga4_no_organic_landing_pages') && 'Analytics has no organic landing pages in this period.'].filter(Boolean)
      const ga = (k) => (r) => r.ga4?.[k] ?? null
      replace(box, h('p.ax-hint', t('Pages ranking 4 to 20, scored by search demand, what visitors do there (Analytics) and closeness to the top.')), warn.length ? notice(warn.map((w) => h('p', t(w)))) : null, dataTable({
        columns: [
          { key: 'page', label: t('Page'), wrap: true, render: (r) => pathCell(r.page) },
          { key: 'score', label: t('Score'), num: true, render: (r) => (r.score === null ? h('span.ax-muted', { title: t('No matching Analytics landing page, so no score.') }, '–') : h('strong', String(r.score))) },
          ...columns('page', true, { change: false }).slice(1),
          { key: 'sessions', label: t('Sessions'), num: true, value: ga('sessions') },
          { key: 'keyRate', label: t('Key event rate'), num: true, value: ga('sessionKeyEventRate'), render: (r) => formatPercent(r.ga4?.sessionKeyEventRate) },
        ],
        rows: res.rows, rowKey: (r) => r.page, selectable: true, actions: actions('page', (r) => r.page),
        filters: [{ key: 'score', type: 'range' }], name: file('pages-worth-improving', res.dateRange), onRow: (r) => openDetail('page', r.page),
      }).node)
    }
    replace(p, segmented([{ value: 'striking', label: t('Ranking 5–20') }, { value: 'scored', label: t('Pages worth improving') }], 'striking', draw, t('Opportunities')), box)
    void draw('striking')
  }

  // One query or page, with a trail: a related row opens in the same dialog, Back returns.
  const openDetail = (dim, start) => {
    const trail = [[dim, start]]
    void dialog({ title: t('Details'), wide: true, actions: [], body: (close) => {
      const box = h('div.ax-stack')
      const goTo = (path) => {
        close(null)
        ctx.go(path)
      }
      const show = async () => {
        const [d, k] = trail.at(-1)
        const back = trail.length > 1 && button(t('Back'), { small: true, ghost: true, onclick: () => {
          trail.pop()
          void show()
        } })
        replace(box, back, loading())
        let res
        try {
          res = await cached(key('detail', d, k), () => G.detail(project.id, f, d, k))
        } catch (err) {
          return replace(box, back, fail(err, show))
        }
        const other = d === 'page' ? 'query' : 'page'
        const go = (label, icon, path) => button(label, { small: true, icon, onclick: () => goTo(path) })
        const q = encodeURIComponent(k)
        replace(box,
          back,
          h('div', h('span.ax-small.ax-muted', t(d === 'page' ? 'Page' : 'Query')), h('h3.seo-google-detail__key', d === 'page' ? G.pagePath(k) : k)),
          h('div.ax-cluster', d === 'query' ? [go(t('Track rankings'), 'trend', `rank?track=${q}`), button(t('Save as keyword'), { small: true, icon: 'bookmark', onclick: () => saveQueries([k]) }), go(t('Research'), 'search', `keywords?q=${q}`)] : [go(t('Inspect'), 'search', `search-console/inspect?inspect=${q}`), go('IndexNow', 'bolt', `search-console/indexnow?urls=${q}`), externalLink(k, t('Open page'))], button(t('Copy'), { small: true, ghost: true, icon: 'copy', onclick: () => copyText(G.sheetSafe(k)) })),
          totalsTiles(res.totals, res.prevTotals, hasPos()),
          trendChart(res.trend, compare && res.prevTrend, ['clicks']),
          hasPos() ? dataTable({ columns: columns(other, true, { change: false }), rows: res.related, rowKey: (r) => r.key, search: false, compact: true, name: file(`${other}-for-${d}`), onRow: (r) => {
            trail.push([other, r.key])
            void show()
          } }).node : null,
        )
      }
      void show()
      return box
    } })
  }

  void load()
}
