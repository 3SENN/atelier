/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// SERP analysis: Google's live results for a keyword in a country or place; a read is kept, so reopening it is free.
import * as db from '../../core/db.js'
import { bareDomain } from '../../core/dfs.js'
import { formatCompact, formatNumber, t, wordsFor } from '../../core/i18n.js'
import { dataTable } from '../../core/table.js'
import { append, badge, button, card, confirmCost, empty, externalLink, failure, field, h, input, loading, notice, pageHead, replace, select, stats, tabs, toast, useStyle } from '../../core/ui.js'
import * as K from './logic.js'
import { costNote, historyChips, marketFields, syncAddress } from './page.js'

await wordsFor(import.meta.url)

export default async function render(root, ctx) {
  useStyle(new URL('./style.css', import.meta.url).href)
  const { project } = ctx
  const q = ctx.route.query
  const market = { locationCode: Number(q.loc) || project.locationCode, languageCode: q.lang || project.languageCode, locationName: q.place || '' }
  let device = q.device === 'mobile' ? 'mobile' : 'desktop'
  let depth = K.clamp(Number(q.depth) || 10, 10, 100)
  const own = bareDomain(project.domain)
  const rivals = new Set(((await db.get('context', project.id).catch(() => null))?.competitors ?? []).map((c) => c.domain))
  const kwInput = input({ value: q.q ?? '', placeholder: 'running shoes' })
  kwInput.addEventListener('keydown', (e) => e.key === 'Enter' && run())
  const results = h('div.seo-kw-results')
  const recent = historyChips(project.id, 'serp', (r) => {
    const i = r.input ?? {}
    kwInput.value = i.keyword ?? ''
    Object.assign(market, { locationCode: i.locationCode, languageCode: i.languageCode, locationName: i.locationName ?? '' })
    device = i.device ?? 'desktop'
    drawForm()
    void run()
  })
  const form = h('div.seo-kw-forms')
  const drawForm = () => form.replaceChildren(
    h('div.seo-form', h('div.seo-form__grow', field(t('Keyword'), kwInput)),
      field(t('Device'), select([{ value: 'desktop', label: t('Desktop') }, { value: 'mobile', label: t('Mobile') }], device, (v) => (device = v))),
      field(t('Depth'), select([10, 20, 30, 50, 100].map((n) => ({ value: n, label: t('Top {n}', { n }) })), depth, (v) => (depth = Number(v)))),
      button(t('Check results'), { primary: true, icon: 'search', onclick: () => run() })),
    marketFields(market, { anyLanguage: true }),
    recent,
  )
  drawForm()
  root.append(pageHead(t('SERP analysis'), t('Google’s live results for a keyword: who ranks and what else is on the page.')), form, results)

  async function run({ fresh = false, want = depth, ask = false } = {}) {
    const keyword = K.normKeyword(kwInput.value)
    if (!keyword) return toast(t('Type a keyword.'))
    const input = { keyword, locationCode: market.locationCode, languageCode: market.languageCode, locationName: market.locationName || undefined, device }
    syncAddress(ctx, 'serp', { q: keyword, loc: market.locationCode, lang: market.languageCode, place: market.locationName, device: device === 'mobile' && device, depth: want !== 10 && want })
    const key = JSON.stringify(input)
    const kept = (await db.get('research', K.lookupId(project.id, 'serp', key)))?.parts?.serp
    const pay = fresh || !kept || kept.data.depth < want
    if (pay && !(await confirmCost(t('Read Google’s top {n} for “{keyword}”', { n: want, keyword }), K.serpUsd(want, keyword), { always: ask }))) return
    replace(results, loading(t('Reading Google, up to 40 seconds…')))
    try {
      const entry = await K.openLookup(project.id, 'serp', key, { label: `${K.lookupLabel(keyword, market.locationCode, market.locationName)}${device === 'mobile' ? ` · ${t('Mobile')}` : ''}`, input })
      recent.redraw()
      if (!pay) return draw({ ...kept.data, savedAt: kept.at }, keyword)
      const res = await K.serpLookup({ ...input, depth: want, projectId: project.id })
      if (res.status === 'processing') return replace(results, notice([t('Google is still answering. Check again in a minute: it isn’t charged twice.'), ' ', button(t('Check again'), { small: true, onclick: () => run({ want }) })]))
      draw(await K.lookupPart(entry.id, 'serp', async () => res, { fresh: true }), keyword)
    } catch (err) {
      replace(results, failure(err, () => run({ fresh, want })))
    }
  }

  const mark = (d) => (own && (d === own || d.endsWith(`.${own}`)) ? badge(t('You'), 'success') : rivals.has(d) ? badge(t('Competitor'), 'warning') : null)
  const site = (r) => (r.domain ? h('span', h('a', { href: ctx.href('domain', '', { q: r.domain }) }, r.domain), ' ', mark(r.domain)) : '–')
  const fill = (panel, ...kids) => append(panel, kids)
  const list = (rows, columns, name) => dataTable({ columns, rows, name, search: false }).node

  function draw(data, keyword) {
    const s = data.serp
    const tabList = [{ id: 'organic', label: t('Organic results'), count: s.organic.length, render: (panel) => fill(panel,
      s.organic.length ? null : empty('globe', t('Google showed no organic results.')),
      s.organic.some((r) => r.redirect) ? h('p.ax-hint', t('Addresses are Google redirects; the site comes from the breadcrumb.')) : null,
      dataTable({
        columns: [
          { key: 'rank', label: t('Position'), num: true },
          { key: 'title', label: t('Page'), wrap: true, render: (r) => h('div', r.redirect ? h('strong', r.title) : externalLink(r.url, r.title || r.url), h('div.ax-small.seo-muted', r.breadcrumb || r.url), h('div.ax-small', r.description)) },
          { key: 'url', label: t('URL'), hidden: true },
          { key: 'domain', label: t('Domain'), render: site },
        ],
        rows: s.organic,
        name: `serp-${keyword.replace(/[^a-z0-9]+/gi, '-')}`,
        sort: { key: 'rank', dir: 'asc' },
        rowKey: (r) => `${r.rank}-${r.url}`,
      }).node,
      data.depth < 100 ? button(t('Load top 100'), { small: true, onclick: () => run({ want: 100 }) }) : null,
    ) }]
    if (s.snippet || s.paa.length) tabList.push({ id: 'paa', label: t('People also ask'), count: s.paa.length, render: (panel) => fill(panel,
      s.snippet ? card(h('div.ax-small.seo-muted', K.featureName('featured_snippet')), h('strong', s.snippet.title), h('p', s.snippet.description), externalLink(s.snippet.url, s.snippet.domain)) : null,
      ...s.paa.map((p) => h('details.seo-kw-paa', h('summary', p.question), p.answer ? h('p', p.answer) : null, p.url ? externalLink(p.url, p.domain || p.url) : null)),
    ) })
    if (s.ai) tabList.push({ id: 'ai', label: K.featureName('ai_overview'), count: s.ai.references.length, render: (panel) => fill(panel, s.ai.text ? card(h('p.seo-kw-ai', s.ai.text)) : null, list(s.ai.references, [{ key: 'title', label: t('Page'), wrap: true, render: (r) => externalLink(r.url, r.title || r.url) }, { key: 'domain', label: t('Domain'), render: site }], 'ai-overview-sources')) })
    replace(results,
      costNote(data, () => run({ fresh: true, want: data.depth })),
      stats([{ label: t('Results on Google'), value: formatCompact(s.total) }, { label: t('Organic results'), value: formatNumber(s.organic.length) }, { label: t('Boxes on the page'), value: formatNumber(s.features.length) }]),
      h('div.seo-kw-feature-row', s.features.map((f) => badge(f.count > 1 ? `${f.name} ×${f.count}` : f.name))),
      s.checkUrl ? externalLink(s.checkUrl, t('Open the page Google showed')) : null,
      tabs(tabList).node,
    )
  }

  if (q.q) await run({ ask: true })
}
