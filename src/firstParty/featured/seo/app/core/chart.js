/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Charts drawn as SVG, in the page's colours: lines over time (traffic,
// positions, backlinks), bars (distributions, volumes by month), a donut
// (shares) and a sparkline for a table cell. Hovering shows the values; each
// chart also has a text summary for screen readers. No library: these few
// shapes are all the pack needs.
import { formatCompact, formatDate, formatNumber } from './i18n.js'
import { h } from './ui.js'

const SVG = 'http://www.w3.org/2000/svg'
const s = (tag, attrs = {}, ...children) => {
  const node = document.createElementNS(SVG, tag)
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) node.setAttribute(k, String(v))
  for (const c of children) if (c) node.append(c)
  return node
}

/** Series colours: the accent first, then distinct tones that hold in light and dark. */
export const PALETTE = ['var(--accent)', '#2f9e8f', '#e0883a', '#d6457a', '#5b8def', '#a37b2c', '#7d5fd3', '#4f9d3a']

function niceMax(max) {
  if (max <= 0) return 1
  const p = 10 ** Math.floor(Math.log10(max))
  const n = max / p
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p
}

function tooltip(wrap) {
  const tip = h('div.seo-chart__tip', { hidden: true, role: 'presentation' })
  wrap.append(tip)
  return {
    show(x, y, content) {
      tip.replaceChildren(...content)
      tip.hidden = false
      const w = wrap.clientWidth
      tip.style.left = `${Math.min(Math.max(x + 12, 0), Math.max(w - tip.offsetWidth - 4, 0))}px`
      tip.style.top = `${Math.max(y - tip.offsetHeight - 8, 0)}px`
    },
    hide() {
      tip.hidden = true
    },
  }
}

/**
 * A line chart: lineChart({ series: [{ name, points: [{ x, y }] }], x: 'time'|'index',
 * invert: true (positions: 1 at the top), height, format(y), label }).
 * x is a timestamp for 'time'. Gaps (y null) break the line. own: true puts each scale group (sr.scale, else the
 * series) on a hidden scale of its own, with sr.invert, as Search Console overlays its numbers. sr.format formats a
 * series' values, sr.dashed dashes its line.
 */
export function lineChart({ series, x = 'time', invert = false, height = 220, format = formatCompact, label = '', area = false, yMax = null, own = false }) {
  const W = 640
  const H = height
  const pad = { l: own ? 12 : 44, r: 12, t: 12, b: 26 }
  const all = series.flatMap((sr) => sr.points.filter((p) => p.y !== null && p.y !== undefined))
  const wrap = h('figure.seo-chart', { 'aria-label': label || undefined })
  if (all.length === 0) {
    wrap.append(h('p.ax-muted.seo-chart__none', '–'))
    return wrap
  }
  const xs = all.map((p) => p.x)
  const x0 = Math.min(...xs)
  const x1 = Math.max(...xs)
  const scale = (ys, inv) => {
    const top = inv ? Math.max(...ys) : (yMax ?? niceMax(Math.max(...ys)))
    const bottom = inv ? Math.max(1, Math.min(...ys)) : 0
    return Object.assign((v) => (inv ? pad.t + ((v - bottom) / Math.max(top - bottom, 1)) * (H - pad.t - pad.b) : H - pad.b - (v / top) * (H - pad.t - pad.b)), { top, bottom })
  }
  const sy = scale(all.map((p) => p.y), invert)
  const { top, bottom } = sy
  const group = (sr, si) => sr.scale ?? si
  const ysOf = (g) => series.flatMap((sr, si) => (group(sr, si) === g ? sr.points.map((p) => p.y).filter((y) => y !== null && y !== undefined) : []))
  const syOf = series.map((sr, si) => (own ? scale(ysOf(group(sr, si)), sr.invert) : sy))
  const sx = (v) => pad.l + (x1 === x0 ? (W - pad.l - pad.r) / 2 : ((v - x0) / (x1 - x0)) * (W - pad.l - pad.r))
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'seo-chart__svg', role: 'img', 'aria-label': label })
  // Grid and the y axis.
  for (let i = 0; i <= 4; i++) {
    const v = invert ? bottom + ((top - bottom) * i) / 4 : (top * i) / 4
    const y = sy(v)
    svg.append(s('line', { x1: pad.l, x2: W - pad.r, y1: y, y2: y, class: 'seo-chart__grid' }))
    if (!own) svg.append(s('text', { x: pad.l - 6, y: y + 4, 'text-anchor': 'end', class: 'seo-chart__tick' }, document.createTextNode(invert ? formatNumber(Math.round(v)) : format(v))))
  }
  // The x axis: up to six labels.
  const ticks = Math.min(6, new Set(xs).size)
  for (let i = 0; i < ticks; i++) {
    const v = x0 + ((x1 - x0) * i) / Math.max(ticks - 1, 1)
    svg.append(s('text', { x: sx(v), y: H - 6, 'text-anchor': i === 0 ? 'start' : i === ticks - 1 ? 'end' : 'middle', class: 'seo-chart__tick' }, document.createTextNode(x === 'time' ? formatDate(v, { short: true }) : formatNumber(Math.round(v)))))
  }
  series.forEach((sr, si) => {
    const color = sr.color ?? PALETTE[si % PALETTE.length]
    const sy = syOf[si]
    let d = ''
    let open = false
    for (const p of sr.points) {
      if (p.y === null || p.y === undefined) {
        open = false
        continue
      }
      d += `${open ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`
      open = true
    }
    if (area && !own && !invert && sr.points.length > 1) {
      const pts = sr.points.filter((p) => p.y !== null && p.y !== undefined)
      const a = `M${sx(pts[0].x)},${sy(0)}${pts.map((p) => `L${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join('')}L${sx(pts[pts.length - 1].x)},${sy(0)}Z`
      svg.append(s('path', { d: a, fill: color, class: 'seo-chart__area' }))
    }
    svg.append(s('path', { d, stroke: color, class: 'seo-chart__line', ...(sr.dashed && { 'stroke-dasharray': '5 4' }) }))
    if (sr.points.length <= 40) for (const p of sr.points) if (p.y !== null && p.y !== undefined) svg.append(s('circle', { cx: sx(p.x), cy: sy(p.y), r: 2.5, fill: color }))
  })
  // Hover: the nearest x across series.
  const cursor = s('line', { y1: pad.t, y2: H - pad.b, class: 'seo-chart__cursor', visibility: 'hidden' })
  svg.append(cursor)
  wrap.append(svg)
  const tip = tooltip(wrap)
  const allX = [...new Set(xs)].sort((a, b) => a - b)
  svg.addEventListener('pointermove', (e) => {
    const box = svg.getBoundingClientRect()
    const vx = ((e.clientX - box.left) / box.width) * W
    let best = allX[0]
    for (const v of allX) if (Math.abs(sx(v) - vx) < Math.abs(sx(best) - vx)) best = v
    cursor.setAttribute('x1', sx(best))
    cursor.setAttribute('x2', sx(best))
    cursor.setAttribute('visibility', 'visible')
    const lines = [h('div.seo-chart__tiphead', x === 'time' ? formatDate(best) : formatNumber(best))]
    series.forEach((sr, si) => {
      const p = sr.points.find((q) => q.x === best)
      if (p && p.y !== null && p.y !== undefined) lines.push(h('div', h('span.seo-chart__dot', { style: { background: sr.color ?? PALETTE[si % PALETTE.length] } }), `${sr.name}: ${(sr.format ?? (invert ? formatNumber : format))(p.y)}`))
    })
    tip.show((sx(best) / W) * box.width, e.clientY - box.top, lines)
  })
  svg.addEventListener('pointerleave', () => {
    cursor.setAttribute('visibility', 'hidden')
    tip.hide()
  })
  if (series.length > 1) wrap.append(legend(series))
  wrap.append(h('figcaption.ax-sr-only', summary(series, x)))
  return wrap
}

/** Bars: barChart({ bars: [{ label, value, color? }] | groups, stacked series, format, height }). */
export function barChart({ bars, height = 200, format = formatCompact, label = '', horizontal = false }) {
  const wrap = h('figure.seo-chart', { 'aria-label': label || undefined })
  if (!bars.length) {
    wrap.append(h('p.ax-muted.seo-chart__none', '–'))
    return wrap
  }
  if (horizontal) {
    const max = Math.max(...bars.map((b) => b.value), 1)
    wrap.append(h('div.seo-hbars', bars.map((b, i) => h('div.seo-hbar', h('span.seo-hbar__label', { title: b.label }, b.label), h('span.seo-hbar__track', h('span.seo-hbar__fill', { style: { width: `${(b.value / max) * 100}%`, background: b.color ?? PALETTE[i % PALETTE.length] } })), h('span.seo-hbar__value.ax-num', format(b.value))))))
    return wrap
  }
  const W = 640
  const H = height
  const pad = { l: 44, r: 8, t: 10, b: 26 }
  const top = niceMax(Math.max(...bars.map((b) => b.value), 0))
  const bw = (W - pad.l - pad.r) / bars.length
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'seo-chart__svg', role: 'img', 'aria-label': label })
  for (let i = 0; i <= 4; i++) {
    const v = (top * i) / 4
    const y = H - pad.b - (v / top) * (H - pad.t - pad.b)
    svg.append(s('line', { x1: pad.l, x2: W - pad.r, y1: y, y2: y, class: 'seo-chart__grid' }))
    svg.append(s('text', { x: pad.l - 6, y: y + 4, 'text-anchor': 'end', class: 'seo-chart__tick' }, document.createTextNode(format(v))))
  }
  wrap.append(svg)
  const tip = tooltip(wrap)
  const every = Math.ceil(bars.length / 12)
  bars.forEach((b, i) => {
    const hgt = (b.value / top) * (H - pad.t - pad.b)
    const x = pad.l + i * bw + bw * 0.15
    const rect = s('rect', { x, y: H - pad.b - hgt, width: Math.max(bw * 0.7, 1), height: Math.max(hgt, 0), rx: 2, fill: b.color ?? PALETTE[0], class: 'seo-chart__bar' })
    rect.addEventListener('pointerenter', (e) => {
      const box = svg.getBoundingClientRect()
      tip.show(e.clientX - box.left, e.clientY - box.top, [h('div.seo-chart__tiphead', b.label), h('div', format(b.value))])
    })
    rect.addEventListener('pointerleave', () => tip.hide())
    svg.append(rect)
    if (i % every === 0) svg.append(s('text', { x: x + bw * 0.35, y: H - 8, 'text-anchor': 'middle', class: 'seo-chart__tick' }, document.createTextNode(b.short ?? b.label)))
  })
  wrap.append(h('figcaption.ax-sr-only', bars.map((b) => `${b.label}: ${format(b.value)}`).join('; ')))
  return wrap
}

/** A stacked bar over time: stackChart({ steps: [{ x, values: { key: n } }], keys: [{ key, name, color }] }). */
export function stackChart({ steps, keys, height = 200, label = '' }) {
  const W = 640
  const H = height
  const pad = { l: 44, r: 8, t: 10, b: 26 }
  const wrap = h('figure.seo-chart', { 'aria-label': label || undefined })
  if (!steps.length) {
    wrap.append(h('p.ax-muted.seo-chart__none', '–'))
    return wrap
  }
  const top = niceMax(Math.max(...steps.map((st) => keys.reduce((n, k) => n + (st.values[k.key] ?? 0), 0)), 1))
  const bw = (W - pad.l - pad.r) / steps.length
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'seo-chart__svg', role: 'img', 'aria-label': label })
  wrap.append(svg)
  const tip = tooltip(wrap)
  const every = Math.ceil(steps.length / 8)
  steps.forEach((st, i) => {
    let y = H - pad.b
    const x = pad.l + i * bw + bw * 0.12
    const g = s('g')
    keys.forEach((k, ki) => {
      const v = st.values[k.key] ?? 0
      const hgt = (v / top) * (H - pad.t - pad.b)
      y -= hgt
      g.append(s('rect', { x, y, width: Math.max(bw * 0.76, 1), height: Math.max(hgt, 0), fill: k.color ?? PALETTE[ki % PALETTE.length] }))
    })
    g.addEventListener('pointerenter', (e) => {
      const box = svg.getBoundingClientRect()
      tip.show(e.clientX - box.left, e.clientY - box.top, [h('div.seo-chart__tiphead', typeof st.x === 'number' ? formatDate(st.x) : String(st.x)), ...keys.map((k, ki) => h('div', h('span.seo-chart__dot', { style: { background: k.color ?? PALETTE[ki % PALETTE.length] } }), `${k.name}: ${formatNumber(st.values[k.key] ?? 0)}`))])
    })
    g.addEventListener('pointerleave', () => tip.hide())
    svg.append(g)
    if (i % every === 0) svg.append(s('text', { x: x + bw * 0.38, y: H - 8, 'text-anchor': 'middle', class: 'seo-chart__tick' }, document.createTextNode(typeof st.x === 'number' ? formatDate(st.x, { short: true }) : String(st.x))))
  })
  wrap.append(legend(keys))
  return wrap
}

/** A donut: donut({ parts: [{ name, value, color? }], center, size }). */
export function donut({ parts, center = '', size = 160, label = '' }) {
  const total = parts.reduce((n, p) => n + p.value, 0)
  const wrap = h('figure.seo-chart.seo-donut', { 'aria-label': label || undefined })
  const r = 60
  const c = 2 * Math.PI * r
  const svg = s('svg', { viewBox: '0 0 160 160', width: size, height: size, role: 'img', 'aria-label': label })
  svg.append(s('circle', { cx: 80, cy: 80, r, class: 'seo-donut__track' }))
  let offset = 0
  parts.forEach((p, i) => {
    const len = total > 0 ? (p.value / total) * c : 0
    svg.append(s('circle', { cx: 80, cy: 80, r, stroke: p.color ?? PALETTE[i % PALETTE.length], 'stroke-dasharray': `${len} ${c - len}`, 'stroke-dashoffset': -offset, class: 'seo-donut__part', transform: 'rotate(-90 80 80)' }))
    offset += len
  })
  if (center !== '') svg.append(s('text', { x: 80, y: 86, 'text-anchor': 'middle', class: 'seo-donut__center' }, document.createTextNode(String(center))))
  wrap.append(svg, legend(parts.map((p) => ({ ...p, name: `${p.name} (${formatNumber(p.value)})` }))))
  return wrap
}

/** A sparkline for a table cell: sparkline([n, n, …]). */
export function sparkline(values, { width = 80, height = 22, invert = false } = {}) {
  const vs = (values ?? []).map((v) => (v === null || v === undefined ? null : Number(v)))
  const known = vs.filter((v) => v !== null)
  const svg = s('svg', { viewBox: `0 0 ${width} ${height}`, width, height, class: 'seo-spark', 'aria-hidden': 'true' })
  if (known.length < 2) return svg
  const min = Math.min(...known)
  const max = Math.max(...known)
  const sx = (i) => (i / (vs.length - 1)) * (width - 2) + 1
  const sy = (v) => {
    const f = max === min ? 0.5 : (v - min) / (max - min)
    return invert ? 1 + f * (height - 2) : height - 1 - f * (height - 2)
  }
  let d = ''
  let open = false
  vs.forEach((v, i) => {
    if (v === null) {
      open = false
      return
    }
    d += `${open ? 'L' : 'M'}${sx(i).toFixed(1)},${sy(v).toFixed(1)}`
    open = true
  })
  svg.append(s('path', { d, class: 'seo-spark__line' }))
  return svg
}

function legend(items) {
  return h('div.seo-legend', items.map((it, i) => h('span.seo-legend__item', h('span.seo-chart__dot', { style: { background: it.color ?? PALETTE[i % PALETTE.length] } }), it.name)))
}

function summary(series, x) {
  return series
    .map((sr) => {
      const pts = sr.points.filter((p) => p.y !== null && p.y !== undefined)
      if (!pts.length) return `${sr.name}: –`
      const first = pts[0]
      const last = pts[pts.length - 1]
      const at = (p) => (x === 'time' ? formatDate(p.x) : formatNumber(p.x))
      return `${sr.name}: ${formatNumber(first.y)} (${at(first)}) → ${formatNumber(last.y)} (${at(last)})`
    })
    .join('. ')
}
