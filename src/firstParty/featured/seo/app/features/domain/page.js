/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Domain overview: a site's (folder's, page's) traffic and position spread, then its keywords and pages,
// each page of results kept with the lookup so going back is free. showPart, filterForm and serverList serve Backlinks too.
import * as db from '../../core/db.js'
import { bareDomain } from '../../core/dfs.js'
import { barChart } from '../../core/chart.js'
import { wordsFor, formatCompact, formatMoney, t } from '../../core/i18n.js'
import { isLabs } from '../../core/markets.js'
import { dataTable } from '../../core/table.js'
import { button, card, confirmCost, difficulty, externalLink, failure, field, h, input, loading, notice, pageHead, replace, section, select, stats, tabs, toast, useStyle } from '../../core/ui.js'
import * as K from '../keywords/logic.js'
import { costNote, historyChips, keywordActions, marketFields, pager, syncAddress } from '../keywords/page.js'
import * as D from './logic.js'

await wordsFor(import.meta.url)
const HINTS = { subdomains: 'with subdomains', domain: 'host only', subfolder: 'a path and below', exact_url: 'one page' }
export const scopeOptions = () => [{ value: '', label: t('From the address') }, ...D.SCOPES.map((v) => ({ value: v, label: `${t(D.SCOPE_LABELS[v])} · ${t(HINTS[v])}` }))]

/** Fills body with a lookup's part: the kept copy for free, else asks before paying; draw(data) gives the nodes. */
export async function showPart(body, entryId, part, o, draw, fresh = false) {
  const kept = entryId && (await db.get('research', entryId))?.parts?.[part]
  if ((!kept || fresh) && !(await confirmCost(o.what, o.usd, { always: o.ask }))) return
  replace(body, loading())
  try {
    const data = await K.lookupPart(entryId, part, o.fetch, { fresh })
    replace(body, costNote(data, () => showPart(body, entryId, part, o, draw, true)), draw(data))
  } catch (err) {
    replace(body, failure(err, () => showPart(body, entryId, part, o, draw, fresh)))
  }
}

/** Number and text boxes for filters DataForSEO applies: defs [[key, label, 'num' | 'text']]. */
export function filterForm(defs, values, onApply) {
  const boxes = defs.map(([key, label, kind]) => {
    const box = input({ value: values[key] ?? '', type: kind === 'num' ? 'number' : 'search', placeholder: label })
    box.setAttribute('aria-label', label)
    box.classList.add(kind === 'num' ? 'seo-dom-num' : 'seo-dom-text')
    box.addEventListener('keydown', (e) => e.key === 'Enter' && apply())
    return [key, kind, box]
  })
  const apply = () => {
    for (const [key, kind, box] of boxes) {
      const v = box.value.trim()
      if (v === '') delete values[key]
      else values[key] = kind === 'num' ? Number(v) : v
    }
    onApply()
  }
  const clear = () => (boxes.forEach((b) => (b[2].value = '')), apply())
  const active = Object.keys(values).length
  return h('details.seo-dom-filters', { open: active > 0 }, h('summary', t('Filters'), active ? ` (${active})` : ''), h('div.seo-dom-filterbox', boxes.map((b) => b[2]), button(t('Apply'), { small: true, primary: true, onclick: apply }), button(t('Clear'), { small: true, ghost: true, onclick: clear })))
}

/** A list DataForSEO sorts, filters and pages, each page kept with the lookup; o: { entryId, part, state, sorts, filters, extra, columns(), table, what(s), usd(s), fetch(s) }. */
export function serverList(panel, o) {
  const s = o.state
  const body = h('div.seo-dom-list')
  const reset = (fn) => (v) => (fn(v), (s.offset = 0), load())
  const load = () => showPart(body, o.entryId, `${o.part}:${JSON.stringify(s)}`, { what: o.what(s), usd: o.usd(s), fetch: () => o.fetch({ ...s }) }, (data) => [
    dataTable({ columns: o.columns().map((c) => ({ ...c, sortable: false })), rows: data.rows, search: false, ...o.table }).node,
    pager({ offset: s.offset, limit: s.limit, count: data.rows.length, total: data.total, hasMore: data.hasMore, onPage: (off) => ((s.offset = off), load()) }),
  ])
  replace(panel,
    h('div.seo-form.seo-dom-controls',
      o.sorts?.length ? field(t('Sort by'), select(o.sorts, s.sort, reset((v) => (s.sort = v)))) : null,
      field(t('Order'), select([{ value: 'desc', label: t('Highest first') }, { value: 'asc', label: t('Lowest first') }], s.order, reset((v) => (s.order = v)))),
      field(t('Rows'), select([50, 100, 200].map((n) => ({ value: n, label: String(n) })), s.limit, reset((v) => (s.limit = Number(v))))),
      o.extra),
    o.filters && filterForm(o.filters, s.filters, () => ((s.offset = 0), load())),
    body)
  void load()
  return { load }
}
const opts = (pairs) => pairs.map(([value, label]) => ({ value, label: t(label) }))

/** The address box, scope, Analyze, chips (quick picks, then history) and the results box; o.run(ask) is the page's lookup. */
export function lookupBar(ctx, tool, o) {
  const q = ctx.route.query
  const bar = { scope: D.SCOPES.includes(q.scope) ? q.scope : '', results: h('div.seo-dom-results'), box: input({ value: q.q ?? '', placeholder: 'example.com, example.com/blog' }) }
  bar.box.addEventListener('keydown', (e) => e.key === 'Enter' && o.run())
  const sel = select(scopeOptions(), bar.scope, (v) => (bar.scope = v))
  const open = (i) => ((bar.box.value = i.domain ?? ''), (sel.value = bar.scope = i.scope ?? ''), o.onOpen?.(i), o.run())
  bar.recent = historyChips(ctx.project.id, tool, (r) => open(r.input ?? {}))
  const own = ctx.project.domain && { label: t('Your site'), value: bareDomain(ctx.project.domain) }
  const quick = [own, ...(o.quick ?? [])].filter(Boolean)
  bar.node = [
    pageHead(o.title, o.hint),
    h('div.seo-kw-forms',
      h('div.seo-form', h('div.seo-form__grow', field(t('Domain or URL'), bar.box)), field(t('Scope'), sel), button(t('Analyze'), { primary: true, icon: 'search', onclick: () => o.run() })),
      o.extra,
      quick.length > 0 && h('div.seo-kw-history', quick.map((x) => h('button.seo-chip', { type: 'button', onclick: () => open({ domain: x.value }) }, x.label))),
      bar.recent),
    bar.results,
  ]
  return bar
}

export default async function render(root, ctx) {
  useStyle(new URL('../keywords/style.css', import.meta.url).href)
  const { project } = ctx
  const q = ctx.route.query
  const start = K.resolveLabsMarket({ locationCode: Number(q.loc) || undefined, languageCode: q.lang || undefined }, project)
  const market = { locationCode: isLabs(start.locationCode) ? start.locationCode : 2840, languageCode: '', locationName: '' }
  market.languageCode = K.dataLanguage(market.locationCode, start.languageCode)
  const context = await db.get('context', project.id).catch(() => null)
  const bar = lookupBar(ctx, 'domain', {
    title: t('Domain overview'), hint: t('What a site ranks for on Google, the traffic that brings and its best pages.'), run: (ask) => run(ask),
    extra: marketFields(market, { places: false, labsOnly: true }), quick: (context?.competitors ?? []).slice(0, 3).map((c) => ({ label: c.domain, value: c.domain })),
    onOpen: (i) => i.locationCode && Object.assign(market, { locationCode: i.locationCode, languageCode: i.languageCode }),
  })
  root.append(...bar.node)

  // A run the address started (not a click) always asks first; its price covers the first page of keywords too.
  async function run(ask = false) {
    let target
    try {
      target = D.parseTarget(bar.box.value, bar.scope || undefined)
      K.assertLabs(market.locationCode)
    } catch (err) {
      return toast(err.message, 'danger')
    }
    const m = { locationCode: market.locationCode, languageCode: market.languageCode }
    syncAddress(ctx, 'domain', { q: bar.box.value.trim(), scope: bar.scope, loc: m.locationCode, lang: m.languageCode })
    const key = JSON.stringify({ host: target.hostname, path: target.path, scope: target.scope, ...m })
    const id = K.lookupId(project.id, 'domain', key)
    // The history entry is made once the person agreed to pay.
    const fetch = async () => (await K.openLookup(project.id, 'domain', key, { label: K.lookupLabel(target.display, m.locationCode), input: { domain: bar.box.value.trim(), scope: bar.scope || undefined, ...m } }), D.domainOverview({ target, ...m, projectId: project.id }))
    await showPart(bar.results, id, 'overview', { what: t('Analyze “{target}”', { target: target.display }), usd: K.labsUsd(1) + K.labsUsd(100), ask, fetch }, (o) => draw(id, target, o, m))
    bar.recent.redraw()
  }

  function draw(entryId, target, o, m) {
    const base = { target, ...m, projectId: project.id }
    const exact = (url) => ctx.href('domain', '', { q: url, scope: 'exact_url', loc: m.locationCode, lang: m.languageCode })
    const state = () => ({ sort: 'traffic', order: 'desc', limit: 100, offset: 0, filters: {} })
    const kwColumns = () => [
      { key: 'keyword', label: t('Keyword'), wrap: true },
      { key: 'position', label: t('Position'), num: true },
      { key: 'searchVolume', label: t('Volume'), num: true },
      { key: 'traffic', label: t('Traffic'), num: true, digits: 0 },
      { key: 'keywordDifficulty', label: t('KD'), num: true, render: (r) => difficulty(r.keywordDifficulty) },
      { key: 'cpc', label: t('CPC'), num: true, render: (r) => formatMoney(r.cpc, 2) },
      { key: 'relativeUrl', label: t('URL'), wrap: true, render: (r) => (r.url ? h('a', { href: exact(r.url), title: r.url }, r.relativeUrl ?? r.url) : '–'), csv: (r) => r.url },
    ]
    const list = [
      { id: 'keywords', label: t('Top keywords'), render: (panel) => serverList(panel, {
        entryId, part: 'kw', state: state(),
        sorts: opts([['traffic', 'Traffic'], ['volume', 'Volume'], ['rank', 'Position'], ['score', 'KD'], ['cpc', 'CPC']]),
        filters: [['include', t('Include words'), 'text'], ['exclude', t('Exclude words'), 'text'], ['minVol', t('Min volume'), 'num'], ['maxVol', t('Max volume'), 'num'], ['minKd', t('Min KD'), 'num'], ['maxKd', t('Max KD'), 'num'], ['minRank', t('Min position'), 'num'], ['maxRank', t('Max position'), 'num'], ['minTraffic', t('Min traffic'), 'num']],
        columns: kwColumns,
        table: { selectable: true, rowKey: (r) => `${r.keyword}|${r.url}`, name: `${target.hostname}-keywords`, actions: keywordActions(ctx, () => ({ ...m, locationName: '' }), kwColumns) },
        what: (s) => t('Read {n} keywords of {target}', { n: s.limit, target: target.display }), usd: (s) => K.labsUsd(s.limit),
        fetch: (s) => D.rankedKeywords({ ...base, ...s }),
      }) },
      { id: 'pages', label: t('Top pages'), render: (panel) => serverList(panel, {
        entryId, part: 'pages', state: state(),
        sorts: opts([['traffic', 'Traffic'], ['keywords', 'Keywords']]),
        filters: [['include', t('Include words'), 'text'], ['exclude', t('Exclude words'), 'text'], ['minTraffic', t('Min traffic'), 'num'], ['minKeywords', t('Min keywords'), 'num']],
        columns: () => [
          { key: 'relativePath', label: t('Page'), wrap: true, render: (r) => h('span.seo-dom-page', h('a', { href: exact(r.page), title: r.page }, r.relativePath ?? r.page), ' ', externalLink(r.page, '↗')), csv: (r) => r.page },
          { key: 'organicTraffic', label: t('Traffic'), num: true, digits: 0 },
          { key: 'keywords', label: t('Keywords'), num: true },
          { key: 'top3', label: t('Top 3'), num: true },
          { key: 'trafficValue', label: t('Traffic value'), num: true, render: (r) => formatMoney(r.trafficValue, 0) },
        ],
        table: { name: `${target.hostname}-pages` },
        what: (s) => t('Read {n} pages of {target}', { n: s.limit, target: target.display }), usd: (s) => K.labsUsd(s.limit),
        fetch: (s) => D.topPages({ ...base, ...s }),
      }) },
    ]
    return [
      target.scope !== 'subdomains' && notice(t('Totals cover {host} with all its subdomains; the lists follow the scope.', { host: target.hostname })),
      !o.hasData && notice(t('No ranked keywords found for this site in this market. Check the address and the country; for a new site, research keywords on its main topics.'), 'warning'),
      stats([
        { label: t('Organic traffic'), value: formatCompact(o.organicTraffic), hint: t('Estimated monthly visits from Google') },
        { label: t('Organic keywords'), value: formatCompact(o.organicKeywords) },
        { label: t('Traffic value'), value: formatMoney(o.trafficValue, 0), hint: t('What this traffic would cost in ads, per month') },
      ]),
      o.hasData && section(t('Keywords by position'), null, card(barChart({ bars: o.distribution, height: 160, label: t('Keywords by position') }))),
      o.hasData && tabs(list).node,
    ]
  }

  if (q.q) await run(true)
}
