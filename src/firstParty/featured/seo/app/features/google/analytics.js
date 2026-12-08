/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Analytics (#/p/<id>/analytics[/<report>]?days=…|from=…&to=…): what search
// visitors do on the site, from the person's own GA4 property, free. Every
// OpenSEO report, drawn by one table renderer, plus the measurement check.
import { lineChart } from '../../core/chart.js'
import { formatDate, formatDuration, formatNumber, formatPercent, t, wordsFor } from '../../core/i18n.js'
import { dataTable } from '../../core/table.js'
import { badge, button, confirm, dialog, externalLink, field, h, input, loading, notice, pageHead, replace, section, segmented, tabs, toggle, useStyle } from '../../core/ui.js'
import { accountLine, cached, clearCache, connectPanel, delta, googleFailure, propertyPicker, tiles, updatedLine } from './connect.js'
import * as A from './ga4.js'
import * as G from './logic.js'

await wordsFor(import.meta.url)

useStyle(new URL('./style.css', import.meta.url).href)

const REPORTS = {
  landing: ['landing_pages', 'Landing pages'],
  pages: ['page_performance', 'Pages', null, null, 'includeDate'],
  sources: ['traffic_acquisition', 'Traffic sources', 'acquisitionBreakdown', [['channel_group', 'Channel group'], ['source_medium', 'Source / medium'], ['campaign', 'Campaign']]],
  audience: ['audience_breakdown', 'Audience', 'audienceBreakdown', [['device', 'Device'], ['country', 'Country'], ['new_vs_returning', 'New or returning']]],
  events: ['key_events', 'Key events', 'breakdown', [['event', 'Event'], ['event_and_landing_page', 'Event and landing page']]],
  ecommerce: ['ecommerce_performance', 'Ecommerce', 'ecommerceBreakdown', [['item', 'Item'], ['landing_page', 'Landing page']], 'ecommerceOnlyWithTransactions'],
  search: ['site_search', 'Site search'],
}
const TABS = ['overview', ...Object.keys(REPORTS), 'health']

// field: [label, format (n count, pct share, money, secs, date, or text), explanation]
const FIELDS = {
  landingPage: ['Landing page'], pagePath: ['Page'], date: ['Date', 'date'], eventName: ['Event'], sessionDefaultChannelGroup: ['Channel group'], sessionSourceMedium: ['Source / medium'], sessionCampaignName: ['Campaign'], itemName: ['Item'], itemId: ['Item ID'], searchTerm: ['Search term'], deviceCategory: ['Device'], country: ['Country'], newVsReturning: ['New or returning'],
  sessions: ['Sessions', 'n'], activeUsers: ['Active users', 'n'], totalUsers: ['Users', 'n'], engagedSessions: ['Engaged sessions', 'n'], engagementRate: ['Engagement rate', 'pct', 'Sessions over 10 seconds, with a key event, or with two or more pages.'],
  keyEvents: ['Key events', 'n', 'Actions marked important in Analytics, such as a purchase or a sign-up.'], sessionKeyEventRate: ['Key event rate', 'pct'], transactions: ['Transactions', 'n'], purchaseRevenue: ['Revenue', 'money'], screenPageViews: ['Views', 'n'], userEngagementDuration: ['Engagement time', 'secs'],
  itemsViewed: ['Items viewed', 'n'], itemsAddedToCart: ['Added to cart', 'n'], itemsPurchased: ['Items purchased', 'n'], itemRevenue: ['Item revenue', 'money'], eventCount: ['Searches', 'n'],
}
const ISSUES = {
  no_web_stream: ['This property has no web stream, so it doesn’t measure a website.', 'Admin › Data streams › Add stream › Web.'],
  enhanced_measurement_disabled: ['Enhanced measurement is off, so scrolls, outbound clicks, site search and downloads aren’t measured.', 'Admin › Data streams › your web stream › Enhanced measurement.'],
  site_search_measurement_disabled: ['Site search isn’t measured, so its report stays empty.', 'Turn on Site search under Enhanced measurement; add your search parameter (often q or s).'],
  no_key_events_configured: ['No key events are set, so conversions aren’t counted.', 'Admin › Key events: mark the events that matter, such as a purchase.'],
}

const ymd = (d) => (/^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : d)
const day = (d) => formatDate(`${ymd(d)}T12:00:00`)
// GA's yearWeek (YYYYWW, weeks from Sunday) as its first day, for the chart.
const weekStart = (yw) => {
  const jan1 = Date.UTC(Number(yw.slice(0, 4)), 0, 1)
  return jan1 + ((Number(yw.slice(4)) - 1) * 7 - new Date(jan1).getUTCDay() + 0.5) * 86_400_000
}
const formatter = (kind, currency) => ({ pct: (v) => formatPercent(v), money: (v) => formatNumber(v, { style: 'currency', currency: currency || 'USD' }), secs: (v) => formatDuration(v * 1000), date: day }[kind] ?? ((v) => formatNumber(v, { maximumFractionDigits: 2 })))

/** Columns from the report's fields; host and path show as one page, and a comparison adds each metric's change. */
function columnsFor(dims, metrics, currency, compare) {
  const d = (r, k) => (compare ? r.dimensions[k] : r[k])
  const m = (r, k) => (compare ? r.metrics[k]?.current : r[k])
  const page = (r, k) => `${d(r, 'hostName') ?? ''}${d(r, k) ?? ''}`
  return [
    ...dims.filter((k) => k !== 'hostName').map((k) => {
      const [label, kind] = FIELDS[k] ?? [k]
      if ((k === 'landingPage' || k === 'pagePath') && dims.includes('hostName')) return { key: k, label: t(label), wrap: true, value: (r) => page(r, k), render: (r) => h('span', { title: page(r, k) }, d(r, k) || '(not set)') }
      return { key: k, label: t(label), wrap: kind !== 'date', value: (r) => d(r, k), render: kind === 'date' ? (r) => day(d(r, k)) : undefined }
    }),
    ...metrics.flatMap((k) => {
      const [label, kind, title] = FIELDS[k] ?? [k, 'n']
      const fmt = formatter(kind, currency)
      return [
        { key: k, label: t(label), num: true, title: title && t(title), value: (r) => m(r, k), render: (r) => (m(r, k) === null || m(r, k) === undefined ? '–' : fmt(m(r, k))) },
        compare && { key: `${k}Change`, label: '±', num: true, value: (r) => r.metrics[k]?.percentChange ?? null, render: (r) => delta(r.metrics[k]?.current, r.metrics[k]?.previous, fmt) },
      ].filter(Boolean)
    }),
  ]
}

/** The notes a report carries: limited data, moved dates, diagnostics with their evidence and fix. */
function notes(res) {
  const out = []
  if (res.reportMetadata?.hasLimitedData) out.push(notice(t('Google limited this report (privacy thresholds, sampling or hidden metrics), so some numbers are approximate or missing.'), 'warning'))
  if (res.warnings?.includes('end_date_clamped')) out.push(notice(t('The end moved to the last complete day.')))
  if (res.warnings?.includes('comparison_incomplete')) out.push(notice(t('Only the first 1,000 rows of each period are compared.')))
  for (const d of res.diagnostics ?? []) {
    const e = d.evidence ?? {}
    const extra = { attribution_not_set_share_high: formatPercent(e.share), internal_referral_traffic_detected: e.sources?.slice(0, 5).join(', '), source_medium_case_variants_detected: e.variantGroups?.slice(0, 3).map((g) => g.join(' / ')).join('; '), key_events_sharp_decline: `${formatNumber(e.previous)} → ${formatNumber(e.current)}`, no_ecommerce_activity: t('Ecommerce needs purchase events sent from your shop.'), no_site_search_activity: t('Turn on Site search in enhanced measurement.') }[d.code]
    out.push(notice([h('strong', d.message), extra ? ` ${extra}` : ''], d.severity === 'warning' ? 'warning' : undefined))
  }
  return out
}

export default async function render(root, ctx) {
  const { project } = ctx
  let tab = TABS.includes(ctx.route.rest[0]) ? ctx.route.rest[0] : 'overview'
  const q = ctx.route.query
  let alive = true
  const [status, binding] = await Promise.all([G.googleStatus(), G.getBinding(project.id)])
  const ga4 = binding?.ga4
  const refresh = () => {
    clearCache()
    ctx.refresh()
  }
  const body = h('div')
  const pickProperty = () => replace(body, propertyPicker(project, { onPicked: refresh, onChange: refresh }), ga4 ? button(t('Disconnect'), { small: true, ghost: true, onclick: async () => (await confirm(t('Disconnect'), t('Disconnect Analytics from this project? Nothing changes in Google Analytics.'), { label: t('Disconnect') })) && A.clearProperty(project.id).then(refresh) }) : null)
  replace(root, pageHead(t('Analytics'), ga4 ? `${ga4.displayName} · ${ga4.accountDisplayName}` : t('What search visitors do on your site, from your own Google Analytics. Free.'), status.signedIn ? accountLine(status, { onChange: refresh, using: ga4?.account }) : null, status.signedIn && ga4 ? button(t('Change property'), { small: true, onclick: pickProperty }) : null), body)
  if (!status.signedIn) return void replace(body, connectPanel({ status, onDone: refresh }))
  if (!ga4) return void pickProperty()

  // The period: a preset in the property's time zone, or two dates. Per-tab options live in the address too.
  let days = ['7', '28', '90', '365'].includes(q.days) ? q.days : '28'
  let custom = q.from && q.to ? { startDate: q.from, endDate: q.to } : null
  const opts = { [tab]: { channel: q.channel, by: q.by, compare: q.compare === '1', extra: q.extra === '1', trend: q.trend } }
  const dates = () => custom ?? A.lastDays(Number(days), ga4.timeZone)
  const address = () => {
    const o = opts[tab] ?? {}
    const out = { ...(custom ? { from: custom.startDate, to: custom.endDate } : days !== '28' ? { days } : {}), ...(o.channel ? { channel: o.channel } : {}), ...(o.by ? { by: o.by } : {}), ...(o.compare ? { compare: '1' } : {}), ...(o.extra ? { extra: '1' } : {}), ...(o.trend === 'weekly' ? { trend: 'weekly' } : {}) }
    history.replaceState(null, '', ctx.href('analytics', tab === 'overview' ? '' : tab, Object.keys(out).length ? out : null))
  }
  const fail = (err, retry) => googleFailure(err, { retry, onChange: refresh, repick: pickProperty })
  const periodLine = h('p.ax-small.ax-muted')
  const showPeriod = (r, prev, at) => replace(periodLine, t('{range} ({zone})', { range: `${day(r.startDate)} – ${day(r.endDate)}`, zone: ga4.timeZone }), prev ? ` ${t('compared with {range}', { range: `${day(prev.startDate)} – ${day(prev.endDate)}` })}` : '', ' ', updatedLine(at))

  const preset = segmented([['7', t('{n} days', { n: 7 })], ['28', t('{n} days', { n: 28 })], ['90', t('{n} days', { n: 90 })], ['365', t('12 months')], ['custom', t('Custom')]].map(([value, label]) => ({ value, label })), custom ? 'custom' : days, async (v) => {
    if (v !== 'custom') {
      days = v
      custom = null
      return drawTabs()
    }
    const [from, to] = [input({ type: 'date', value: dates().startDate }), input({ type: 'date', value: dates().endDate })]
    if (await dialog({ title: t('Custom'), body: h('div.seo-form', field(t('From'), from), field(t('To'), to)), actions: [{ label: t('Apply'), primary: true, value: true }] }) && from.value && to.value) {
      custom = { startDate: [from.value, to.value].sort()[0], endDate: [from.value, to.value].sort()[1] }
      drawTabs()
    } else preset.setValue(custom ? 'custom' : days)
  }, t('Date range'))
  const tabsBox = h('div')
  // A new period redraws the tabs; each panel loads when first shown.
  const drawTabs = () => {
    address()
    replace(tabsBox, tabs(TABS.map((id) => ({ id, label: t(id === 'overview' ? 'Organic overview' : id === 'health' ? 'Measurement health' : REPORTS[id][1]), render: (p) => (id === 'overview' ? overview(p) : id === 'health' ? health(p) : report(p, id)) })), { active: tab, onChange: (id) => {
      tab = id
      address()
    } }).node)
  }
  replace(body, h('div.seo-google-scope', h('div.seo-google-scope__row', preset, h('span.ax-spacer'), button(t('Refresh'), { small: true, ghost: true, onclick: () => {
    clearCache()
    drawTabs()
  } })), periodLine), tabsBox)
  drawTabs()

  async function overview(p) {
    const o = (opts.overview ??= {})
    const trend = o.trend === 'weekly' ? 'weekly' : 'daily'
    replace(p, loading(t('Asking Google Analytics…')))
    let res
    try {
      res = await cached(`${project.id}|overview|${JSON.stringify(dates())}|${trend}`, () => A.organicOverview(project.id, { ...dates(), trend }))
    } catch (err) {
      return alive && replace(p, fail(err, () => overview(p)))
    }
    if (!alive) return
    if (tab === 'overview') showPeriod(res.request, res.request.previousDateRange, res.fetchedAt)
    if (!custom && days === '28') A.saveGa4Snapshot(project.id, res).catch(() => {})
    else if (G.isStale(binding.ga4Snapshot)) A.refreshGa4Snapshot(project.id).catch(() => {})
    const c = res.comparison
    let metric = 'sessions'
    const chart = h('div')
    const drawChart = () => replace(chart, lineChart({ series: [{ name: t(FIELDS[metric][0]), points: res.trend.map((r) => ({ x: trend === 'weekly' ? weekStart(r.yearWeek) : Date.parse(`${ymd(r.date)}T12:00:00`), y: r[metric] })) }], format: FIELDS[metric][1] === 'n' ? undefined : formatter(FIELDS[metric][1], ga4.currencyCode), area: true, label: t('Over time') }))
    drawChart()
    replace(p, h('div.ax-stack',
      res.current ? null : notice(t('No organic search sessions in this period. Check Measurement health.'), 'warning'),
      c.sessions.percentChange <= -0.2 ? notice([t('Organic sessions fell {pct}. See which landing pages lost visits, and check Search Console.', { pct: formatPercent(-c.sessions.percentChange) }), ' ', button(t('Search Console'), { small: true, onclick: () => ctx.go('search-console') })], 'warning') : null,
      notes(res),
      tiles(A.OVERVIEW_METRICS.map((k) => {
        const [label, kind, title] = FIELDS[k]
        const fmt = formatter(kind, ga4.currencyCode)
        return { label: t(label), title: title && t(title), value: c[k].current === null ? '–' : fmt(c[k].current), change: G.change(c[k].current, c[k].previous, { format: fmt }) }
      })),
      section(t('Over time'), null, h('div.ax-cluster', segmented(A.OVERVIEW_METRICS.map((k) => ({ value: k, label: t(FIELDS[k][0]) })), metric, (v) => {
        metric = v
        drawChart()
      }, t('Over time')), segmented([{ value: 'daily', label: t('By day') }, { value: 'weekly', label: t('By week') }], trend, (v) => {
        o.trend = v
        address()
        void overview(p)
      }, t('Over time'))), chart),
    ))
  }

  // One report kind: channel, breakdown, comparison and its extra switch; Load more pages through.
  async function report(p, id) {
    const [kind, , byKey, bys, extraKey] = REPORTS[id]
    const o = (opts[id] ??= {})
    const by = bys?.some(([v]) => v === o.by) ? o.by : bys?.[0][0]
    const set = (patch) => {
      Object.assign(o, patch)
      address()
      void report(p, id)
    }
    const spec = { kind, ...dates(), channel: o.channel === 'all' || (id === 'sources' && o.channel !== 'organic_search') ? 'all' : 'organic_search', ...(byKey ? { [byKey]: by } : {}), ...(extraKey && o.extra ? { [extraKey]: true } : {}), limit: 1000 }
    const canCompare = A.supportsComparison(spec)
    if (o.compare && canCompare) spec.comparePreviousPeriod = true
    const controls = h('div.ax-cluster',
      id === 'search' ? null : segmented([{ value: 'organic_search', label: t('Organic search') }, { value: 'all', label: t('All channels') }], spec.channel, (v) => set({ channel: v }), t('Channel')),
      bys ? segmented(bys.map(([value, label]) => ({ value, label: t(label) })), by, (v) => set({ by: v }), t('Breakdown')) : null,
      canCompare ? toggle(t('Compare with the period before'), Boolean(o.compare), (v) => set({ compare: v })) : null,
      extraKey && (id === 'pages' || by === 'landing_page') ? toggle(t(id === 'pages' ? 'Show each day' : 'Only pages with sales'), Boolean(o.extra), (v) => set({ extra: v })) : null,
    )
    replace(p, controls, loading(t('Asking Google Analytics…')))
    let res
    try {
      res = await cached(`${project.id}|${JSON.stringify(spec)}`, () => A.runGa4Report(project.id, spec))
    } catch (err) {
      return alive && replace(p, controls, fail(err, () => report(p, id)))
    }
    if (!alive) return
    if (tab === id) showPeriod(res.request, res.comparison?.previousDateRange, res.fetchedAt)
    const cmp = Boolean(res.comparison)
    let rows = cmp ? res.comparison.rows : res.rows
    let next = res.pageInfo
    const more = button(t('Load more'), { small: true, onclick: async () => {
      more.disabled = true
      const page = await A.runGa4Report(project.id, { ...spec, offset: next.nextOffset }).catch((err) => void replace(p, controls, fail(err, () => report(p, id))))
      if (page) {
        rows = [...rows, ...page.rows]
        next = page.pageInfo
        table.setRows(rows)
      }
      more.disabled = false
      more.hidden = !next.hasMore
    } })
    more.hidden = cmp || !next.hasMore
    const table = dataTable({ columns: columnsFor(res.request.dimensions, res.request.metrics, ga4.currencyCode, cmp), rows, rowKey: (r, i) => i, filters: res.request.metrics.slice(0, 2).map((key) => ({ key, type: 'range' })), name: `analytics-${kind}-${by ?? ''}`, toolbar: [more] })
    replace(p, h('div.ax-stack', controls, notes(res), !rows.length && spec.channel === 'organic_search' && id !== 'search' ? notice(t('No organic search sessions in this period. Check Measurement health.')) : null, table.node))
  }

  async function health(p) {
    replace(p, loading(t('Asking Google Analytics…')))
    let res
    try {
      res = await cached(`${project.id}|health`, () => A.measurementHealth(project.id))
    } catch (err) {
      return alive && replace(p, fail(err, () => health(p)))
    }
    const s = res.summary
    const onOff = (v) => badge(t(v ? 'On' : 'Off'), v ? 'success' : null)
    const small = (title, columns, rows) => (rows.length ? section(t(title), null, dataTable({ columns: columns.map(([key, label, value, render]) => ({ key, label: t(label), value, render })), rows, search: false, compact: true, rowKey: (r, i) => i, name: `analytics-${title.toLowerCase().replace(/\W+/g, '-')}` }).node) : null)
    replace(p, h('div.ax-stack',
      res.issues.length ? res.issues.map((code) => notice([h('strong', t(ISSUES[code][0])), h('p', t(ISSUES[code][1])), externalLink('https://analytics.google.com/analytics/web/', 'Google Analytics')], 'warning')) : notice(t('Nothing to fix: Analytics measures your site.'), 'success'),
      tiles([['Data streams', s.dataStreamCount], ['Web streams', s.webStreamCount], ['Key events', s.keyEventCount], ['Custom dimensions', s.customDimensionCount], ['Custom metrics', s.customMetricCount]].map(([label, n]) => ({ label: t(label), value: formatNumber(n) }))),
      small('Web streams', [['displayName', 'Name'], ['measurementId', 'Measurement ID'], ['defaultUri', 'Website'], ['em', 'Enhanced measurement', (r) => r.enhancedMeasurement.streamEnabled, (r) => onOff(r.enhancedMeasurement.streamEnabled)], ['ss', 'Site search', (r) => r.enhancedMeasurement.siteSearchEnabled, (r) => onOff(r.enhancedMeasurement.streamEnabled && r.enhancedMeasurement.siteSearchEnabled)], ['sp', 'Search parameter', (r) => r.enhancedMeasurement.searchQueryParameter]], res.webStreams),
      small('Other streams', [['displayName', 'Name'], ['type', 'Type', (r) => G.codeLabel(r.type.replace(/_DATA_STREAM$/, ''))]], res.otherStreams),
      small('Key events', [['eventName', 'Event'], ['countingMethod', 'Counting', (r) => G.codeLabel(r.countingMethod)]], res.keyEvents),
      small('Custom dimensions', [['displayName', 'Name'], ['parameterName', 'Parameter'], ['scope', 'Scope', (r) => G.codeLabel(r.scope)]], res.customDimensions),
      small('Custom metrics', [['displayName', 'Name'], ['parameterName', 'Parameter'], ['scope', 'Scope', (r) => G.codeLabel(r.scope)]], res.customMetrics),
    ))
  }

  return () => {
    alive = false
  }
}
