/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Prompt research: the questions people ask ChatGPT about a keyword, how often, and the sources the answers cite.
import { sparkline } from '../../core/chart.js'
import { formatMoney, t, wordsFor } from '../../core/i18n.js'
import { dataTable } from '../../core/table.js'
import { badge, button, confirmCost, failure, h, input, loading, notice, pageHead, toast } from '../../core/ui.js'
import { style } from './answer.js'
import { saveTracker } from './logic.js'
import { aiKeywordVolume, researchKeywords, researchPrompts, updateResearchKeywords, volumeUsd } from './lookups.js'
import { PRICE } from './match.js'

await wordsFor(import.meta.url)

export default async function render(root, ctx) {
  style()
  const pid = ctx.project.id
  let saved = await researchKeywords(pid)
  const out = h('div.ax-stack')
  const chips = h('div.ax-cluster')
  const box = input({ placeholder: t('A keyword, such as running shoes') })
  const drawChips = () => chips.replaceChildren(...saved.keywords.map((k) => h('span.seo-chip', button(k, { small: true, ghost: true, onclick: () => research(k) }), saved.trackedTopics.includes(k) ? null : button('', { small: true, ghost: true, icon: 'close', title: t('Remove'), onclick: async () => ((saved = await updateResearchKeywords(pid, { remove: [k] })), drawChips()) }))))
  const research = async (keyword) => {
    box.value = keyword
    if (!(await confirmCost(t('Find the questions people ask ChatGPT about “{keyword}”.', { keyword }), PRICE.research))) return
    out.replaceChildren(loading(t('Reading ChatGPT questions and checking which fit your business…')))
    try {
      const res = await researchPrompts(pid, keyword)
      saved = await updateResearchKeywords(pid, { add: [keyword] })
      drawChips()
      out.replaceChildren(table(pid, keyword, res))
    } catch (err) {
      out.replaceChildren(failure(err, () => research(keyword)))
    }
  }
  // How often people ask AI about the saved keywords, in the project's market.
  const volume = async () => {
    const list = saved.keywords
    if (!list.length || !(await confirmCost(t('Look up how often people ask AI tools about your {n} keywords.', { n: list.length }), volumeUsd(list.length)))) return
    out.replaceChildren(loading())
    try {
      const res = await aiKeywordVolume(pid, list)
      out.replaceChildren(h('div.ax-stack', h('p.ax-hint', t('Estimated from the questions in Google’s “People also ask”. Click a keyword to research its questions. {cost}', { cost: formatMoney(res.costUsd) })), dataTable({
        name: 'ai-keyword-volume', rows: res.keywords, rowKey: (r) => r.keyword, onRow: (r) => research(r.keyword), columns: [
          { key: 'keyword', label: t('Keyword') },
          { key: 'aiSearchVolume', label: t('AI search volume'), num: true },
          { key: 'monthly', label: t('Last 12 months'), value: (r) => r.monthly.at(-1)?.volume ?? null, render: (r) => sparkline(r.monthly.map((m) => m.volume)) },
        ] }).node))
    } catch (err) {
      out.replaceChildren(failure(err, volume))
    }
  }
  drawChips()
  root.append(
    pageHead(t('Prompt research'), t('Questions people ask ChatGPT about a topic, most asked first. ChatGPT data covers the US in English.')),
    h('form.ax-cluster', { onsubmit: (e) => (e.preventDefault(), box.value.trim() && research(box.value.trim())) }, box, button(t('Research'), { primary: true, type: 'submit', icon: 'search' }), button(t('AI search volume'), { icon: 'chart', title: t('How often people ask AI tools about your saved keywords'), onclick: volume })),
    chips,
    out,
  )
  if (ctx.route.query.q) void research(ctx.route.query.q)
}

function table(pid, keyword, res) {
  if (!res.prompts.length) return notice(t('No questions about this keyword fit your business. Try a broader keyword.'))
  return h('div.ax-stack',
    h('p.ax-hint', t('{n} questions · {cost}', { n: res.prompts.length, cost: formatMoney(res.costUsd) })),
    dataTable({
      name: `prompt-research-${keyword}`, rows: res.prompts, rowKey: (r) => r.text, selectable: true,
      columns: [
        { key: 'text', label: t('Question'), wrap: true, render: (r) => [r.text, r.variants.length ? h('div.ax-hint', t('Also asked as: {list}', { list: r.variants.slice(0, 3).join(' · ') })) : null] },
        { key: 'aiSearchVolume', label: t('AI search volume'), num: true },
        { key: 'sources', label: t('Sources cited'), wrap: true, value: (r) => r.sources.map((s) => s.domain).join(', '), render: (r) => [...new Set(r.sources.map((s) => s.domain))].slice(0, 4).map((d) => h('span.seo-chip', d)) },
        { key: 'you', label: t('You'), value: (r) => [r.ownDomainCited && t('Cited'), r.brandMentioned && t('Named')].filter(Boolean).join(', '), render: (r) => [r.ownDomainCited ? badge(t('Cited'), 'success') : null, r.brandMentioned ? badge(t('Named'), 'success') : null] },
        { key: 'tracked', label: t('Tracked'), value: (r) => (r.tracked ? t('Tracked') : '') },
      ],
      actions: [{ label: t('Track'), primary: true, run: async (sel) => {
        try {
          const { created } = await saveTracker(pid, { prompts: sel.map((p) => ({ text: p.text, topic: keyword })) })
          toast(t('{n} prompts added to tracking under “{topic}”.', { n: created, topic: keyword }), 'success')
        } catch (err) {
          toast(err.message, 'danger')
        }
      } }],
    }).node)
}
