/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Prompt explorer: one prompt asked of several AI models side by side, with the sources they cite and your brand marked.
import { formatDate, formatMoney, t, wordsFor } from '../../core/i18n.js'
import { countries } from '../../core/markets.js'
import { badge, button, checkbox, confirmCost, failure, field, h, input, loading, notice, pageHead, section, select, textarea, toggle } from '../../core/ui.js'
import { answerNode, citationList, savedList, style } from './answer.js'
import { trackerBrands } from './logic.js'
import { exploreUsd, explorePrompt } from './lookups.js'
import { MODELS, MODEL_LABELS, MODEL_PROMPT_MAX } from './match.js'

await wordsFor(import.meta.url)

export default async function render(root, ctx) {
  style()
  const pid = ctx.project.id
  const brands = await trackerBrands(pid)
  const out = h('div.ax-stack')
  const text = textarea({ rows: 3, placeholder: t('Ask what your customers would ask, such as: What is the best running shoe for flat feet?') })
  text.maxLength = MODEL_PROMPT_MAX
  const highlight = input({ placeholder: t('A brand or domain to look for') })
  const boxes = MODELS.map((m) => checkbox(MODEL_LABELS[m], m === 'chat_gpt'))
  const from = select([{ value: '', label: t('Your project’s country') }, ...countries().map((c) => ({ value: c.iso, label: c.label }))], '')
  const web = toggle(t('Search the web'), true)
  const show = (record, savedAt = 0) => {
    const marks = [...brands, ...(record.highlightBrand ? [{ name: record.highlightBrand, domain: '', own: false }] : [])]
    out.replaceChildren(h('p.ax-hint', `${record.prompt} · ${savedAt ? t('Saved {date}, free to reopen', { date: formatDate(savedAt, { time: true }) }) : formatMoney(record.costUsd)}`), h('div.seo-ai-models', record.results.map((r) => section(r.label, r.status === 'ok' ? r.modelName : null,
      r.status !== 'ok' ? notice(r.error, 'warning') : [
        h('div.ax-cluster', r.webSearched ? badge(t('Searched the web')) : null, r.highlight ? badge(`${r.highlight.brand}: ${t(r.highlight.mentioned ? 'Named' : r.highlight.cited ? 'Cited' : 'Not named')}`, r.highlight.mentioned || r.highlight.cited ? 'success' : 'warning') : null, ...r.brands.map((b) => badge(b.name, b.own ? 'accent' : undefined))),
        answerNode(r.answer, marks),
        r.citations.length ? [h('h3.ax-section__title', t('Sources cited')), citationList(r.citations, brands)] : null,
      ]))))
  }
  const ask = async () => {
    const prompt = text.value.trim()
    const models = MODELS.filter((m, i) => boxes[i].firstChild.checked)
    const webSearch = web.firstChild.checked
    if (!prompt || !models.length) return
    if (!(await confirmCost(t('Ask {models} this prompt. One that skips the web search is asked once more.', { models: models.map((m) => MODEL_LABELS[m]).join(', ') }), exploreUsd(models, webSearch)))) return
    out.replaceChildren(loading(t('Asking the models… this can take a minute.')))
    try {
      const res = await explorePrompt(pid, { prompt, models, webSearch, country: from.value.replace(/^UK$/, 'GB') || null, highlightBrand: highlight.value.trim() || null })
      show({ ...res, highlightBrand: highlight.value.trim() })
      saved.redraw()
    } catch (err) {
      out.replaceChildren(failure(err, ask))
    }
  }
  const saved = savedList(pid, 'explore', ({ params: p, result, at }) => {
    text.value = p.prompt
    highlight.value = p.highlightBrand ?? ''
    boxes.forEach((b, i) => (b.firstChild.checked = p.models.includes(MODELS[i])))
    web.firstChild.checked = p.webSearch !== false
    from.value = (p.country ?? '').replace(/^GB$/, 'UK')
    show({ ...result, highlightBrand: p.highlightBrand }, at)
  })
  root.append(
    pageHead(t('Prompt explorer'), t('Ask AI models a question your customers ask and see who they name and cite. Asking the same again within a week is free.')),
    h('div.seo-form',
      field(t('Prompt'), text, t('Up to {n} characters.', { n: MODEL_PROMPT_MAX })),
      h('div.ax-cluster', boxes),
      h('div.seo-grid2', field(t('Search from'), from), field(t('Highlight a brand'), highlight)),
      web,
      h('div', button(t('Ask'), { primary: true, icon: 'chat', onclick: ask }))),
    out,
    saved,
  )
}
