/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Report Markdown (skills/seo-report/report-format.md) drawn with h(): a model's words are only ever text.
import { formatDate, t, wordsFor } from '../../core/i18n.js'
import { country, languageLabel } from '../../core/markets.js'
import { externalLink, h } from '../../core/ui.js'
import { templateAccent } from './logic.js'

await wordsFor(import.meta.url)

const LIST = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/
const BOX_OPEN = /^\s*:::\s*([a-z][\w-]*)\s*(.*)$/i
const BOX_CLOSE = /^\s*:::\s*$/
const FENCE = /^\s*```\s*([\w-]*)(?:\s+([\w-]+))?\s*$/
const LABEL = /^(facts|do|why)\s*:\s*$|^(worth)\s*:\s*(.+)$/i
const startsBlock = (line) => BOX_OPEN.test(line) || BOX_CLOSE.test(line) || FENCE.test(line) || /^#{1,4}\s/.test(line) || LIST.test(line) || /^\s*\|/.test(line) || LABEL.test(line.trim())

/** Blocks: { type: p | h | list | table | code | widget | box | label, … }. */
export function parseBlocks(src) {
  return blocks(String(src ?? '').replace(/\r\n?/g, '\n').split('\n'))
}

function blocks(lines) {
  const out = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    let m
    if (!line.trim()) i++
    else if ((m = BOX_OPEN.exec(line))) {
      let depth = 1
      let fence = false
      let j = i + 1
      for (; j < lines.length; j++) {
        if (FENCE.test(lines[j])) fence = !fence
        if (fence) continue
        if (BOX_CLOSE.test(lines[j]) && --depth === 0) break
        if (BOX_OPEN.test(lines[j])) depth++
      }
      out.push({ type: 'box', name: m[1].toLowerCase(), arg: m[2].trim(), blocks: blocks(lines.slice(i + 1, j)) })
      i = j + 1
    } else if ((m = FENCE.exec(line))) {
      let j = i + 1
      while (j < lines.length && !/^\s*```\s*$/.test(lines[j])) j++
      const name = (m[1] === 'widget' ? m[2] : m[1])?.toLowerCase()
      out.push({ type: name === 'rank-grid' ? 'widget' : 'code', text: lines.slice(i + 1, j).join('\n') })
      i = j + 1
    } else if ((m = /^(#{1,4})\s+(.*?)\s*#*\s*$/.exec(line))) {
      out.push({ type: 'h', level: m[1].length, text: m[2] })
      i++
    } else if ((m = LABEL.exec(line.trim()))) {
      out.push({ type: 'label', name: (m[1] ?? m[2]).toLowerCase(), text: m[3] ?? '' })
      i++
    } else if (/^\s*\|/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? '')) {
      const align = cells(lines[i + 1]).map((c) => /:$/.test(c))
      const head = cells(line)
      const rows = []
      for (i += 2; i < lines.length && /^\s*\|/.test(lines[i]); i++) {
        const row = cells(lines[i])
        const pick = /^!\s/.test(row[0] ?? '')
        if (pick) row[0] = row[0].replace(/^!\s+/, '')
        rows.push({ cells: row, pick })
      }
      out.push({ type: 'table', head, align, rows })
    } else if (LIST.test(line)) {
      const [list, next] = parseList(lines, i)
      out.push(list)
      i = next
    } else {
      const para = [line.trim()]
      for (i++; i < lines.length && lines[i].trim() && !startsBlock(lines[i]); i++) para.push(lines[i].trim())
      out.push({ type: 'p', text: para.join(' ') })
    }
  }
  return out
}

const cells = (row) => row.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'))

function parseList(lines, start) {
  const first = LIST.exec(lines[start])
  const indent = first[1].length
  const ordered = /\d/.test(first[2])
  const items = []
  let i = start
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      // A blank line ends the list unless an item at this depth or deeper follows.
      let k = i + 1
      while (k < lines.length && !lines[k].trim()) k++
      const n = LIST.exec(lines[k] ?? '')
      if (n && (n[1].length > indent || (n[1].length === indent && /\d/.test(n[2]) === ordered))) {
        i = k
        continue
      }
      break
    }
    const m = LIST.exec(line)
    const lead = /^\s*/.exec(line)[0].length
    if (m && lead === indent && /\d/.test(m[2]) === ordered) {
      items.push({ text: m[3], children: [] })
      i++
    } else if (m && lead > indent && items.length) {
      const [sub, next] = parseList(lines, i)
      items[items.length - 1].children.push(sub)
      i = next
    } else if (!m && lead > indent && items.length && !startsBlock(line.trim())) {
      items[items.length - 1].text += ` ${line.trim()}`
      i++
    } else break
  }
  return [{ type: 'list', ordered, items }, i]
}

/** An anchor, a web or mail address, or a path on the project's site; null otherwise. */
export function linkTarget(href, base = '') {
  const s = String(href ?? '').trim()
  if (/^#[\w-]+$/.test(s)) return { anchor: s.slice(1) }
  if (/^mailto:[^\s"<>]+$/i.test(s)) return { url: s }
  if (/^\/(?!\/)/.test(s) && base) return { url: base.replace(/\/+$/, '') + s }
  return /^https?:\/\/[^\s"<>/]+(\/[^\s"<>]*)?$/i.test(s) ? { url: s } : null
}

function inline(text, base) {
  const s = String(text ?? '')
  const out = []
  let buf = ''
  const push = (node) => {
    if (buf) out.push(buf)
    buf = ''
    out.push(node)
  }
  let i = 0
  while (i < s.length) {
    const c = s[i]
    let m
    let j
    if (c === '\\' && /[\\`*_[\]()#!|>~-]/.test(s[i + 1] ?? '')) {
      buf += s[i + 1]
      i += 2
    } else if (c === '`' && (j = s.indexOf('`', i + 1)) > i + 1) {
      push(h('code', s.slice(i + 1, j)))
      i = j + 1
    } else if ((c === '*' || c === '_') && s[i + 1] === c && (j = s.indexOf(c + c, i + 2)) > i + 2) {
      push(h('strong', inline(s.slice(i + 2, j), base)))
      i = j + 2
    } else if ((c === '*' || c === '_') && s[i + 1] && s[i + 1] !== ' ' && !(c === '_' && /\w/.test(s[i - 1] ?? '')) && (j = emEnd(s, i, c)) > i + 1) {
      push(h('em', inline(s.slice(i + 1, j), base)))
      i = j + 1
    } else if (c === '[' && (m = /^\[((?:[^\]\\]|\\.)*)\]\(\s*<?([^\s()<>]+(?:\([^\s()]*\))?[^\s()<>]*)>?(?:\s+"[^"]*")?\s*\)/.exec(s.slice(i)))) {
      push(link(m[2], inline(m[1], base), base))
      i += m[0].length
    } else {
      buf += c
      i++
    }
  }
  if (buf) out.push(buf)
  return out
}

function emEnd(s, i, c) {
  let j = i + 1
  while ((j = s.indexOf(c, j)) > 0 && (s[j - 1] === ' ' || s[j + 1] === c || (c === '_' && /\w/.test(s[j + 1] ?? '')))) j++
  return j
}

function link(href, kids, base) {
  const to = linkTarget(href, base)
  if (!to) return h('span', kids)
  return to.anchor ? h('a', { href: `#r-${to.anchor}` }, kids) : externalLink(to.url, kids)
}

const slug = (text) => String(text ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'section'
const P = 'seo-reports-'
const BANDS = [[3, '#3f9d4e', '#fff', '1–3'], [5, '#8bc34a', '#fff', '3–5'], [7, '#f2c94c', '#2a1e05', '5–7'], [10, '#f28c28', '#fff', '7–10'], [15, '#e23b3b', '#fff', '10–15'], [20, '#a31515', '#fff', '15–20'], [Infinity, '#a3adb8', '#fff', '20+']]

function context(base) {
  const ids = new Set(['what-to-do'])
  return { base, toc: [], moves: [], idFor: (text) => {
    let id = slug(text)
    for (let n = 2; ids.has(id); n++) id = `${slug(text)}-${n}`
    ids.add(id)
    return id
  } }
}

/** The plan is built from the moves so the two agree; ids start r- so they can't clash with the app's. */
export function reportNode(markdown, meta) {
  let all = parseBlocks(markdown)
  if (all[0]?.type === 'h' && all[0].level === 1) all = all.slice(1)
  const ctx = context(meta.base ?? '')
  ctx.moves = all.filter((b) => b.type === 'box' && b.name === 'move')
  const planBox = all.find((b) => b.type === 'box' && b.name === 'plan')
  const body = []
  let planned = false
  const putPlan = () => {
    if (planned || (!ctx.moves.length && !planBox)) return
    planned = true
    ctx.toc.push({ id: 'what-to-do', text: t('What to do') })
    body.push(h('h2', { id: 'r-what-to-do' }, t('What to do')))
    body.push(planBox ? planBox.blocks.map((b) => block(b, ctx)) : h(`ol.${P}plan`, ctx.moves.map((mv, n) => {
      const worth = mv.blocks.find((b) => b.type === 'label' && b.name === 'worth')
      return h('li', h('a', { href: `#r-move-${n + 1}` }, inline(mv.arg, ctx.base)), worth ? h('span', inline(worth.text, ctx.base)) : null)
    })))
  }
  if (!all.some((b) => b.type === 'box' && b.name === 'verdict')) putPlan()
  for (const b of all) {
    if (b === planBox) continue
    body.push(block(b, ctx))
    if (b.type === 'box' && b.name === 'verdict') putPlan()
  }
  putPlan()
  const rail = ctx.toc.length > 1 ? h(`aside.${P}rail`, h(`div.${P}sticky`, h(`p.${P}toc-label`, t('Contents')), h(`nav.${P}toc`, { 'aria-label': t('Contents') }, h('ol', ctx.toc.map((x) => h('li', h('a', { href: `#r-${x.id}` }, x.text))))))) : null
  const doc = h('div.seo-reports-doc', h(`div.${P}shell`,
    h(`header.${P}head`, h('h1', meta.title), meta.byline ? h(`p.${P}byline`, meta.byline) : null),
    h(`div.${P}body${rail ? '' : `.${P}body--solo`}`, rail, h(`article.${P}article`, body)),
    meta.footer ? h(`footer.${P}foot`, meta.footer) : null))
  if (/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(meta.accent ?? '')) doc.style.setProperty('--r-accent', meta.accent)
  return doc
}

/** A summary: no header or plan. */
export function fragmentNode(markdown) {
  const ctx = context('')
  return h('div.seo-reports-doc.seo-reports-fragment', parseBlocks(markdown).map((b) => block(b, ctx)))
}

/** In-page links scroll inside the report instead of changing the app's address. */
export function keepAnchors(root) {
  root.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href^="#r-"]')
    if (!a) return
    e.preventDefault()
    root.querySelector(`#${CSS.escape(a.getAttribute('href').slice(1))}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  })
  return root
}

function block(b, ctx) {
  const { type, text } = b
  if (type === 'p') return h('p', inline(text, ctx.base))
  if (type === 'h' && b.level > 2) return h('h3', inline(text, ctx.base))
  if (type === 'h') {
    const node = h('h2', inline(text, ctx.base))
    const id = ctx.idFor(node.textContent)
    ctx.toc.push({ id, text: node.textContent })
    node.id = `r-${id}`
    return node
  }
  if (type === 'list') return list(b, ctx.base)
  if (type === 'table') return table(b, ctx.base)
  if (type === 'code') return h(`pre.${P}code`, h('code', text))
  if (type === 'label') return b.name === 'worth' ? null : h(`p.${P}label`, t({ facts: 'Facts', do: 'Do this', why: 'Why' }[b.name]))
  if (type === 'widget') return rankGrid(text)
  return type === 'box' ? box(b, ctx) : null
}

function list(b, base, cls = '') {
  return h(`${b.ordered ? 'ol' : 'ul'}${cls}`, b.items.map((it) => h('li', inline(it.text, base), it.children.map((c) => list(c, base)))))
}

function table(b, base) {
  const n = (i) => (b.align[i] ? { class: `${P}n` } : null)
  return h(`div.${P}tw`, h('table',
    h('thead', h('tr', b.head.map((c, i) => h('th', n(i), inline(c, base))))),
    h('tbody', b.rows.map((r) => h(`tr${r.pick ? `.${P}pick` : ''}`, b.head.map((_, i) => h('td', n(i), inline(r.cells[i] ?? '', base))))))))
}

function box(b, ctx) {
  const inner = () => b.blocks.map((x) => block(x, ctx))
  if (b.name === 'verdict') return h(`p.${P}verdict`, b.blocks.filter((x) => x.type === 'p').map((x, i) => [i ? ' ' : null, inline(x.text, ctx.base)]))
  if (b.name === 'move') return move(b, ctx)
  if (b.name === 'note') return h(`div.${P}note`, inner())
  if (b.name === 'details') return h(`details.${P}details`, h('summary', b.arg || t('Details')), inner())
  if (b.name === 'bars') return bars(b, ctx.base)
  return h('div', inner())
}

function move(b, ctx) {
  const n = ctx.moves.indexOf(b) + 1
  const parts = []
  let label = null
  for (const x of b.blocks) {
    if (x.type === 'label') {
      label = x.name === 'worth' ? null : x.name
      continue
    }
    if (label === 'facts' && x.type === 'list') {
      parts.push(h(`div.${P}facts`, x.items.map((it) => {
        const kids = inline(it.text, ctx.base)
        // A fact's bold lead is its figure.
        return h('p', kids[0]?.localName === 'strong' ? h('b', kids.shift().textContent) : null, kids)
      })))
    } else if (label === 'do') parts.push(h(`div.${P}do`, h(`p.${P}label`, t('Do this')), x.type === 'list' ? list(x, ctx.base, x.ordered ? `.${P}steps` : '') : block(x, ctx)))
    else if (label === 'why') parts.push(h(`p.${P}label`, t('Why')), x.type === 'list' ? list(x, ctx.base, `.${P}why`) : block(x, ctx))
    else parts.push(block(x, ctx))
    label = null
  }
  return h(`section.${P}move`, { id: `r-move-${n}` }, h('h3', h(`span.${P}num`, `${n}. `), inline(b.arg, ctx.base)), parts)
}

/** "1,300", "12.5%" or "$4.20": commas before three digits are thousands. */
export function numberIn(text) {
  const m = /-?\d[\d,]*(?:\.\d+)?/.exec(String(text ?? '').replace(/,(?=\d{3}\b)/g, ''))
  return m ? Number(m[0].replace(/,/g, '.')) : NaN
}

function bars(b, base) {
  const rows = (b.blocks.find((x) => x.type === 'list')?.items ?? []).slice(0, 40).map((it) => {
    const at = it.text.lastIndexOf(':')
    const value = at > 0 ? it.text.slice(at + 1).trim() : ''
    return { label: at > 0 ? it.text.slice(0, at).trim() : it.text, value, n: Math.abs(numberIn(value)) || 0 }
  })
  const max = Math.max(1e-9, ...rows.map((r) => r.n))
  return h(`figure.${P}figure`,
    h(`div.${P}bars`, { role: 'img', 'aria-label': `${b.arg ? `${b.arg}: ` : ''}${rows.map((r) => `${r.label} ${r.value}`).join(', ')}` },
      rows.map((r) => [h(`span.${P}bar-label`, { title: r.label }, r.label), h(`span.${P}track`, h(`span.${P}bar`, { style: { width: `${Math.round((r.n / max) * 1000) / 10}%` } })), h(`span.${P}bar-value`, r.value)])),
    b.arg ? h('figcaption', inline(b.arg, base)) : null)
}

/** OpenSEO's rank-grid data { keywords: [{ keyword, points: [{ row, col, rank, top? }] }] }, checked; null when unusable. */
export function gridData(text) {
  let data
  try {
    data = JSON.parse(text)
  } catch {
    return null
  }
  const num = (x) => typeof x === 'number' && Number.isFinite(x)
  if (!Array.isArray(data?.keywords)) return null
  const keywords = []
  for (const kw of data.keywords.slice(0, 12)) {
    if (typeof kw?.keyword !== 'string' || !Array.isArray(kw.points)) return null
    const points = kw.points.filter((p) => num(p?.row) && num(p.col) && p.row >= 0 && p.col >= 0 && p.row < 25 && p.col < 25).map((p) => ({ row: Math.round(p.row), col: Math.round(p.col), rank: num(p.rank) ? p.rank : null, top: typeof p.top === 'string' ? p.top.slice(0, 100) : null }))
    if (points.length) keywords.push({ keyword: kw.keyword.slice(0, 120), points })
  }
  return keywords.length ? { keywords } : null
}

function rankGrid(text) {
  const data = gridData(text)
  if (!data) return h(`div.${P}note`, h('p', t('This map’s data couldn’t be read.')))
  return h(`figure.${P}figure`,
    h(`div.${P}grid-list`, data.keywords.map((kw) => {
      const rows = Math.max(...kw.points.map((p) => p.row)) + 1
      const cols = Math.max(...kw.points.map((p) => p.col)) + 1
      const at = new Map(kw.points.map((p) => [`${p.row},${p.col}`, p]))
      const avg = kw.points.reduce((a, p) => a + (p.rank ?? 21), 0) / kw.points.length
      const out = []
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const p = at.get(`${r},${c}`)
          if (!p) {
            out.push(h(`span.${P}cell.${P}cell--none`))
            continue
          }
          const [, fill, ink] = BANDS.find(([max]) => (p.rank ?? 21) <= max)
          const shown = p.rank === null || p.rank > 20 ? '20+' : String(Math.round(p.rank * 10) / 10)
          const home = r === Math.floor(rows / 2) && c === Math.floor(cols / 2)
          out.push(h(`span.${P}cell${home ? `.${P}cell--home` : ''}`, { style: { background: fill, color: ink }, title: `${shown}${p.top ? ` · ${t('top')}: ${p.top}` : ''}` }, shown))
        }
      }
      return h(`div.${P}grid`, h(`p.${P}grid-title`, h('b', kw.keyword), ` · ${t('average')} ${avg > 20 ? '20+' : avg.toFixed(1)}`), h(`div.${P}cells`, { style: { gridTemplateColumns: `repeat(${cols}, 1fr)` }, role: 'img', 'aria-label': `${kw.keyword}: ${kw.points.map((p) => p.rank ?? '20+').join(', ')}` }, out))
    })),
    h(`div.${P}legend`, BANDS.map(([, fill, , label]) => h('span', h('i', { style: { background: fill } }), label))))
}

export function reportMeta(report, project, template) {
  const date = formatDate(report.updatedAt ?? Date.now())
  return {
    title: report.title,
    byline: report.byline || [project ? t('Prepared for {name}', { name: project.name }) : null, date, project ? `${country(project.locationCode)?.label ?? ''} · ${languageLabel(project.languageCode)}` : null].filter(Boolean).join(' · '),
    footer: report.footer || `${t('Made with the SEO pack in Atelier.')} ${t('Data as of {date}.', { date })}`,
    accent: templateAccent(template?.instructions),
    base: project?.domain ? `https://${project.domain}` : '',
  }
}

const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)

/** Self-contained: its own stylesheet, no scripts, nothing loaded from elsewhere. */
export async function reportDocument(report, meta, lang = 'en') {
  const res = await fetch(new URL('./doc.css', import.meta.url)).catch(() => null)
  const css = res?.ok ? (await res.text()).replace(/<\/style/gi, '') : ''
  return `<!doctype html>
<html lang="${esc(lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>${esc(report.title)}</title>
<style>html{color-scheme:light}body{margin:0;background:#fff}${css}</style></head>
<body>${reportNode(report.markdown, meta).outerHTML}</body></html>
`
}
