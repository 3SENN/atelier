/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// AI answers on screen, shared by the AI pages. Answers are untrusted, so a
// tiny Markdown reader builds nodes with h() (which only sets text): headings,
// lists, quotes, code, table rows, bold, italics and http(s) links through
// externalLink; citation pills become source chips; tracked brands are marked.
import { formatDate, formatMoney, t, wordsFor } from '../../core/i18n.js'
import { badge, button, dialog, externalLink, h, section, useStyle } from '../../core/ui.js'
import { forgetLookup, lookupLabel, savedLookups } from './lookups.js'
import { ENGINE_LABELS, MODEL_LABELS, brandNames, hostOfUrl, isPill, mentionSpans, ownedDomain, safeHttpUrl, splitThink } from './match.js'
import { markOf } from './results.js'

await wordsFor(import.meta.url)

export const style = () => useStyle(new URL('./style.css', import.meta.url).href)
export const engineName = (e) => ENGINE_LABELS[e] ?? MODEL_LABELS[e] ?? e
export const rate = (v) => (v === null || v === undefined ? '–' : `${v}%`)

const INLINE = /(!\[[^\]]*\]\([^)\s]*\))|\[((?:[^[\]]|\[[^\]]*\])*)\]\((\S+?)\)|\*\*([^*]+)\*\*|`([^`]+)`|(?<![\w*])\*([^*\s][^*]*?)\*(?![\w*])/g

/** Text with tracked brands' mentions marked (yours in the accent). */
function marked(text, brands) {
  const spans = brands.flatMap((b) => mentionSpans(text, brandNames(b)).map((s) => ({ ...s, b }))).sort((x, y) => x.start - y.start)
  const out = []
  let at = 0
  for (const s of spans) {
    if (s.start < at) continue
    out.push(text.slice(at, s.start), h(`mark.seo-ai-mark${s.b.own ? '.is-own' : ''}`, { title: s.b.name }, text.slice(s.start, s.end)))
    at = s.end
  }
  return [...out, text.slice(at)]
}

function inline(text, brands) {
  const out = []
  let at = 0
  for (const m of text.matchAll(INLINE)) {
    out.push(...marked(text.slice(at, m.index), brands))
    at = m.index + m[0].length
    const url = m[3] && safeHttpUrl(m[3])
    if (m[1]) continue
    if (m[2] !== undefined) out.push(!url ? m[2] : isPill(m[2], url) ? h('span.seo-ai-chip', externalLink(url, hostOfUrl(url).replace(/^www\./, ''))) : externalLink(url, m[2]))
    else if (m[4]) out.push(h('strong', marked(m[4], brands)))
    else if (m[5]) out.push(h('code', m[5]))
    else out.push(h('em', marked(m[6], brands)))
  }
  return [...out, ...marked(text.slice(at), brands)]
}

/** Markdown blocks as nodes. */
function blocks(markdown, brands) {
  const out = []
  let para = []
  let list = null
  const flush = () => {
    if (para.length) out.push(h('p', inline(para.join(' '), brands)))
    para = []
    list = null
  }
  const lines = markdown.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const head = /^(#{1,6})\s+(.*)$/.exec(line)
    const item = /^(\s*)([*+-]|\d+[.)])\s+(.*)$/.exec(line)
    if (/^\s*```/.test(line)) {
      flush()
      const code = []
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i])
      out.push(h('pre.seo-ai-pre', code.join('\n')))
    } else if (!line.trim() || /^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) flush()
    else if (head) {
      flush()
      out.push(h(`h${Math.min(6, head[1].length + 2)}`, inline(head[2], brands)))
    } else if (/^\s*\|/.test(line)) {
      flush()
      if (!/^[\s|:-]+$/.test(line)) out.push(h('p.seo-ai-row', line.trim().replace(/^\||\|$/g, '').split('|').map((c, n) => [n ? ' · ' : '', ...inline(c.trim(), brands)])))
    } else if (/^\s*>/.test(line)) {
      flush()
      out.push(h('blockquote', inline(line.replace(/^\s*>\s?/, ''), brands)))
    } else if (item) {
      if (para.length) flush()
      const tag = /\d/.test(item[2]) ? 'ol' : 'ul'
      if (list?.tagName !== tag.toUpperCase()) out.push((list = h(tag)))
      list.append(h(`li${item[1].length >= 2 ? '.seo-ai-sub' : ''}`, inline(item[3], brands)))
    } else para.push(line.trim())
  }
  flush()
  return out
}

/** An answer: the model's reasoning (when shown) folded away, then the answer, brands marked. */
export function answerNode(markdown, brands = []) {
  const { thinking, answer } = splitThink(markdown)
  return h('div.seo-ai-answer', thinking ? h('details', h('summary', t('How the model reasoned')), h('p.seo-ai-pre', thinking)) : null, blocks(answer, brands))
}

/** The pages an answer cites, numbered, yours and competitors' marked. */
export function citationList(citations, brands = []) {
  return h('ol.seo-ai-cites', citations.map((c) => {
    const b = brands.find((x) => ownedDomain(c.domain, x.domain))
    return h('li', externalLink(c.url, c.title || c.url), ' ', h('span.ax-muted.ax-small', c.domain), b ? [' ', badge(b.own ? t('Your site') : b.name, b.own ? 'accent' : undefined)] : null)
  }))
}

const MARKS = { 'mentioned-cited': ['Named and cited', 'good'], mentioned: ['Named', 'good'], cited: ['Cited', 'ok'], absent: ['Not named', 'bad'], 'no-answer': ['No answer', 'none'], failed: ['Failed', 'none'], pending: ['Waiting', 'none'], none: ['–', 'none'] }

/** One answer's outcome for your brand as a small mark (a failure's reason as its title). */
export function outcome(row) {
  const [label, tone] = MARKS[markOf(row)]
  return h(`span.seo-ai-out.is-${tone}`, { title: row?.error ?? t(label) }, t(label))
}

/** The answer viewer: prompt, engine, when, the brands it names or cites, the answer and its sources. */
export function openAnswer(a, brands = []) {
  style()
  return dialog({
    title: engineName(a.engine),
    wide: true,
    body: h('div.ax-stack',
      h('p.seo-ai-prompt', a.prompt),
      h('div.ax-cluster', a.branded ? badge(t('Branded')) : null, a.collectedAt ? h('span.ax-muted.ax-small', formatDate(a.collectedAt, { time: true })) : null, (a.brands ?? []).filter((b) => b.mentioned || b.cited).map((b) => badge(`${b.name}: ${t(b.mentioned ? (b.cited ? 'Named and cited' : 'Named') : 'Cited')}`, b.own ? 'accent' : undefined))),
      a.error ? h('p.ax-notice.ax-notice--warning', a.error) : null,
      a.markdown ? answerNode(a.markdown, brands) : null,
      a.citations?.length ? [h('h3.ax-section__title', t('Sources cited')), citationList(a.citations, brands)] : null,
      a.fanOut?.length ? [h('h3.ax-section__title', t('Searches the model ran')), h('ul', a.fanOut.map((q) => h('li', q)))] : null,
    ),
  })
}

/** A page's saved lookups (explore or brand): each reopens for free, or goes. redraw() after a new one. */
export function savedList(projectId, type, open) {
  const box = h('div')
  const draw = async () => {
    const list = await savedLookups(projectId, type).catch(() => [])
    box.replaceChildren(list.length ? section(t('Saved'), t('Reopening one is free.'), h('ul.seo-ai-list', list.map((r) => h('li',
      h('button.seo-ai-cell', { type: 'button', onclick: () => open(r) }, lookupLabel(r)),
      h('span.ax-muted.ax-small', `${formatDate(r.at, { time: true })} · ${formatMoney(r.costUsd)}`),
      button('', { small: true, ghost: true, icon: 'close', title: t('Delete'), onclick: () => forgetLookup(r.id).then(draw) }))))) : '')
  }
  void draw()
  return Object.assign(box, { redraw: draw })
}
