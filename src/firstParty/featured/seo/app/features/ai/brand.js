/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Brand mentions: how ChatGPT and Google's AI answers mention a brand or cite a site, against up to five competitors.
import { barChart, lineChart } from '../../core/chart.js'
import { formatCompact, formatDate, formatMoney, t, wordsFor } from '../../core/i18n.js'
import { dataTable } from '../../core/table.js'
import { button, confirmCost, externalLink, failure, field, h, input, loading, notice, pageHead, section, select, stats } from '../../core/ui.js'
import { loadContext } from '../context/logic.js'
import { savedList, style } from './answer.js'
import { SCOPES, brandLookup, domainSlip, lookupUsd } from './lookups.js'

await wordsFor(import.meta.url)

const PLATFORMS = { chat_gpt: 'ChatGPT', google: 'Google AI Overviews' }

export default async function render(root, ctx) {
  style()
  const pid = ctx.project.id
  const context = await loadContext(pid)
  const out = h('div.ax-stack')
  const query = input({ value: ctx.project.domain ?? '', placeholder: t('A brand name or a domain') })
  const rivals = input({ value: (context.competitors ?? []).slice(0, 5).map((c) => c.domain).join(', '), placeholder: t('Up to five, separated by commas') })
  const scope = select(SCOPES.map(([value, label]) => ({ value, label: t(label) })), '')
  const look = async () => {
    const competitors = rivals.value.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 5)
    const slip = domainSlip([query.value, ...competitors])
    if (slip) return out.replaceChildren(notice(slip, 'warning'))
    if (!query.value.trim() || !(await confirmCost(t('Look up how AI answers mention {query}.', { query: query.value.trim() }), lookupUsd(competitors.length)))) return
    out.replaceChildren(loading())
    try {
      out.replaceChildren(...view(await brandLookup(pid, { query: query.value, competitors, scope: scope.value || null })))
      saved.redraw()
    } catch (err) {
      out.replaceChildren(failure(err, look))
    }
  }
  const saved = savedList(pid, 'brand', (r) => {
    query.value = r.params.query
    rivals.value = r.params.competitors.join(', ')
    scope.value = r.params.scope ?? ''
    out.replaceChildren(notice(t('Saved {date}, free to reopen.', { date: formatDate(r.at, { time: true }) })), ...view(r.result))
  })
  root.append(
    pageHead(t('Brand mentions'), t('How AI answers mention a brand or cite a site, and the questions behind them. Looking up the same again today is free.')),
    h('div.seo-form', h('div.seo-grid2', field(t('Brand or domain'), query), field(t('Competitors'), rivals)), field(t('Scope'), scope, t('For a domain or a page address.')), h('div', button(t('Look up'), { primary: true, icon: 'search', onclick: look }))),
    out,
    saved,
  )
}

function view(r) {
  const platform = (p) => PLATFORMS[p] ?? p
  return [
    r.failedParts ? notice(t('Some data didn’t arrive; what is shown is incomplete.'), 'warning') : null,
    r.domainLevel ? notice(t('Mentions, AI search volume and share of voice count the whole domain; pages and questions are those citing {target}.', { target: r.resolvedTarget })) : null,
    r.chatGptCounted ? null : notice(t('ChatGPT data covers the US in English, so it is left out of the totals for your market.')),
    !r.hasData ? notice(t('AI answers don’t mention {query} yet, as far as DataForSEO has seen.', { query: r.query })) : null,
    stats([
      { label: t('Mentions'), value: formatCompact(r.totalMentions ?? 0) },
      { label: t('AI search volume'), value: formatCompact(r.totalAiSearchVolume ?? 0) },
      ...r.perPlatform.map((p) => ({ label: platform(p.platform), value: p.status === 'success' ? formatCompact(p.mentions ?? 0) : t('Failed') })),
      { label: t('Cost'), value: formatMoney(r.costUsd), hint: formatDate(r.fetchedAt, { time: true }) },
    ]),
    h('div.seo-grid2',
      r.shareOfVoice ? section(t('Share of voice'), t('Mentions against your competitors.'), barChart({ horizontal: true, format: (v) => `${v}%`, bars: r.shareOfVoice.map((s) => ({ label: s.key, value: s.sharePct ?? 0 })) })) : null,
      r.monthlyVolume.length ? section(t('AI search volume by month'), null, lineChart({ label: t('AI search volume by month'), series: [{ name: t('Volume'), points: r.monthlyVolume.map((m) => ({ x: new Date(m.year, m.month - 1).getTime(), y: m.volume })) }] })) : null),
    section(t('Top pages'), t('Pages AI answers cite.'), dataTable({ name: 'ai-top-pages', rows: r.topPages, rowKey: (p) => `${p.platform}${p.url}`, search: false, columns: [
      { key: 'url', label: t('Page'), wrap: true, render: (p) => externalLink(p.url) },
      { key: 'platform', label: t('Where'), value: (p) => platform(p.platform) },
      { key: 'mentions', label: t('Mentions'), num: true },
      { key: 'capturedVolume', label: t('AI search volume'), num: true },
    ] }).node),
    section(t('Top questions'), t('Questions whose answers mention it.'), dataTable({ name: 'ai-top-questions', rows: r.topQueries, rowKey: (q) => `${q.platform}${q.question}`, columns: [
      { key: 'question', label: t('Question'), wrap: true },
      { key: 'platform', label: t('Where'), value: (q) => platform(q.platform) },
      { key: 'aiSearchVolume', label: t('AI search volume'), num: true },
      { key: 'brandsMentioned', label: t('Brands named'), wrap: true, value: (q) => q.brandsMentioned.slice(0, 6).join(', ') },
    ] }).node),
  ]
}
