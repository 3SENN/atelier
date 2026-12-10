/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// atelier-kit/chart.js (docs/apps.md › Atelier UI): small SVG charts for kit
// apps, drawn in Atelier UI's colours (--chart-1 … --chart-5, the text and line
// tokens), so they follow light and dark mode and the app's own palette with no
// code. bar, line, area, sparkline and donut, with axis labels, a tooltip on
// hover and a size that follows their box. No dependencies; ui.css styles them.

const SVG_NS = 'http://www.w3.org/2000/svg'

export interface Series {
  name?: string
  values: number[]
  /** A CSS colour; --chart-1, --chart-2 … in order when left out. */
  color?: string
}

/** One series as `values`, or several as `series`, against the same labels. */
export interface ChartData {
  labels: string[]
  values?: number[]
  series?: Series[]
}

export interface ChartOptions {
  /** Height in px; the box's own height when it has one, else 220. */
  height?: number
  /** How values read on the axis and in the tooltip. */
  format?: (value: number) => string
  /** Value labels on the left (default true). */
  axis?: boolean
  /** Dashed lines across at each value label (default true). */
  grid?: boolean
  /** Names of the series under the chart (default: when there are several). */
  legend?: boolean
  /** Bars on top of each other instead of side by side. */
  stacked?: boolean
  /** Keep 0 on the value axis (default true; false lets a line use only the range it needs). */
  zero?: boolean
  /** The top of the value axis, at least. */
  max?: number
  /** Straight lines between points instead of a smooth curve. */
  linear?: boolean
  /** Labels to show dimmed, e.g. today's bar that isn't finished: their indexes. */
  dim?: number[]
  /** What the chart shows, for screen readers; a summary of the data when left out. */
  label?: string
}

export interface Chart {
  /** The box the chart draws in. */
  el: HTMLElement
  /** Draws new data with the same options. */
  update(data: ChartData): void
  /** Stops following the box's size and empties it. */
  destroy(): void
}

type Kind = 'bar' | 'line' | 'area'

/** Bars, one series or several side by side (or stacked). */
export function bar(target: Element | string, data: ChartData, options: ChartOptions = {}): Chart {
  return xyChart('bar', target, data, options)
}

/** Lines through the points of each series. */
export function line(target: Element | string, data: ChartData, options: ChartOptions = {}): Chart {
  return xyChart('line', target, data, options)
}

/** Lines with the area under them softly filled. */
export function area(target: Element | string, data: ChartData, options: ChartOptions = {}): Chart {
  return xyChart('area', target, data, options)
}

// ---- shared ----

let uid = 0

function box(target: Element | string): HTMLElement {
  const el = typeof target === 'string' ? document.querySelector<HTMLElement>(target) : (target as HTMLElement)
  if (!el) throw new Error(`atelier-kit/chart.js: nothing matches ${String(target)}`)
  return el
}

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number | undefined> = {}, style?: Record<string, string>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag)
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined) el.setAttribute(k, String(v))
  if (style) for (const [k, v] of Object.entries(style)) (el as SVGElement).style.setProperty(k, v)
  return el
}

function htmlEl(tag: string, cls: string, text?: string): HTMLElement {
  const el = document.createElement(tag)
  el.className = cls
  if (text !== undefined) el.textContent = text
  return el
}

const colorOf = (series: Series, i: number): string => series.color ?? `var(--chart-${(i % 5) + 1})`

function seriesOf(data: ChartData): Series[] {
  if (data.series?.length) return data.series
  return [{ values: data.values ?? [] }]
}

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })
const plain = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })

function defaultFormat(value: number): string {
  return Math.abs(value) >= 10000 ? compact.format(value) : plain.format(value)
}

/** Round ticks across [min, max]: steps of 1, 2, 2.5 or 5 times a power of ten. */
export function niceTicks(min: number, max: number, count = 4): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1]
  if (min === max) {
    if (max === 0) max = 1
    else if (max > 0) min = 0
    else max = 0
  }
  const raw = (max - min) / count
  const mag = 10 ** Math.floor(Math.log10(raw))
  const norm = raw / mag
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag
  const lo = Math.floor(min / step + 1e-9) * step
  const hi = Math.ceil(max / step - 1e-9) * step
  const ticks: number[] = []
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Number(v.toPrecision(12)))
  return ticks
}

let measurer: CanvasRenderingContext2D | null | undefined

/** The width of a label in px, in the page's font; a fair guess where there's no canvas. */
function textWidth(text: string, el: Element): number {
  if (measurer === undefined) {
    try {
      measurer = document.createElement('canvas').getContext('2d')
    } catch {
      measurer = null
    }
  }
  if (!measurer) return text.length * 6.6
  const style = getComputedStyle(el)
  measurer.font = `${style.fontSize || '12px'} ${style.fontFamily || 'sans-serif'}`
  return measurer.measureText(text).width
}

function sizeOf(el: HTMLElement, options: { height?: number }): { width: number; height: number } {
  const width = Math.max(120, Math.floor(el.clientWidth || el.getBoundingClientRect().width || 480))
  const own = el.style.height ? el.clientHeight : 0
  return { width, height: options.height ?? (own > 40 ? own : 220) }
}

/** Follows the box's width; returns the stop. */
function follow(el: HTMLElement, draw: () => void): () => void {
  if (typeof ResizeObserver === 'undefined') return () => undefined
  let last = el.clientWidth
  let frame = 0
  const ro = new ResizeObserver(() => {
    if (el.clientWidth === last) return
    last = el.clientWidth
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(draw)
  })
  ro.observe(el)
  return () => {
    cancelAnimationFrame(frame)
    ro.disconnect()
  }
}

/** The tooltip box in a chart: a title and a row per series. */
function tooltip(el: HTMLElement): { show(x: number, y: number, title: string, rows: Array<{ color: string; name: string; value: string }>): void; hide(): void } {
  const tip = htmlEl('div', 'ax-chart__tip')
  tip.hidden = true
  tip.setAttribute('aria-hidden', 'true')
  el.append(tip)
  return {
    show(x, y, title, rows) {
      tip.replaceChildren()
      if (title) tip.append(htmlEl('div', 'ax-chart__tip-title', title))
      for (const r of rows) {
        const row = htmlEl('div', 'ax-chart__tip-row')
        const swatch = htmlEl('span', 'ax-chart__swatch')
        swatch.style.setProperty('--swatch', r.color)
        const value = document.createElement('b')
        value.textContent = r.value
        row.append(swatch, r.name, value)
        tip.append(row)
      }
      tip.hidden = false
      // Above the point, kept inside the chart's box.
      const w = tip.offsetWidth
      const h = tip.offsetHeight
      const left = Math.max(0, Math.min(el.clientWidth - w, x - w / 2))
      const top = y - h - 10 < 0 ? y + 14 : y - h - 10
      tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`
    },
    hide() {
      tip.hidden = true
    },
  }
}

function legend(el: HTMLElement, items: Array<{ color: string; name: string; value?: string }>): void {
  const box = htmlEl('div', 'ax-chart__legend')
  for (const item of items) {
    const row = htmlEl('span', 'ax-chart__legend-item')
    const swatch = htmlEl('span', 'ax-chart__swatch')
    swatch.style.setProperty('--swatch', item.color)
    row.append(swatch, item.name)
    if (item.value !== undefined) {
      const v = document.createElement('b')
      v.textContent = item.value
      v.style.marginLeft = '2px'
      v.style.color = 'var(--text-primary)'
      v.style.fontWeight = '600'
      row.append(v)
    }
    box.append(row)
  }
  el.append(box)
}

/** A bar with its far end rounded: up from the axis for a positive value, down for a negative one. */
function barPath(x: number, y0: number, y1: number, w: number, r: number): string {
  const top = Math.min(y0, y1)
  const h = Math.abs(y1 - y0)
  const rr = Math.max(0, Math.min(r, w / 2, h))
  if (y1 <= y0) return `M${x},${y0}V${top + rr}Q${x},${top} ${x + rr},${top}H${x + w - rr}Q${x + w},${top} ${x + w},${top + rr}V${y0}Z`
  const bottom = top + h
  return `M${x},${y0}V${bottom - rr}Q${x},${bottom} ${x + rr},${bottom}H${x + w - rr}Q${x + w},${bottom} ${x + w},${bottom - rr}V${y0}Z`
}

/** A smooth line that never overshoots its points (monotone cubic). */
export function curve(points: Array<[number, number]>, linear = false): string {
  if (points.length === 0) return ''
  const [x0, y0] = points[0]!
  if (linear || points.length < 3) return `M${x0},${y0}${points
    .slice(1)
    .map(([x, y]) => `L${x},${y}`)
    .join('')}`
  const n = points.length
  const dx: number[] = []
  const m: number[] = []
  for (let i = 0; i < n - 1; i++) {
    dx.push(points[i + 1]![0] - points[i]![0])
    m.push((points[i + 1]![1] - points[i]![1]) / (dx[i] || 1))
  }
  const t: number[] = [m[0]!]
  for (let i = 1; i < n - 1; i++) t.push(m[i - 1]! * m[i]! <= 0 ? 0 : (3 * (dx[i - 1]! + dx[i]!)) / ((2 * dx[i]! + dx[i - 1]!) / m[i - 1]! + (dx[i]! + 2 * dx[i - 1]!) / m[i]!))
  t.push(m[n - 2]!)
  let d = `M${x0},${y0}`
  for (let i = 0; i < n - 1; i++) {
    const [xa, ya] = points[i]!
    const [xb, yb] = points[i + 1]!
    const h = dx[i]! / 3
    d += `C${xa + h},${ya + t[i]! * h} ${xb - h},${yb - t[i + 1]! * h} ${xb},${yb}`
  }
  return d
}

const r1 = (n: number): number => Math.round(n * 10) / 10

// ---- bar, line and area ----

function xyChart(kind: Kind, target: Element | string, initial: ChartData, options: ChartOptions): Chart {
  const el = box(target)
  el.classList.add('ax-chart')
  const id = `ax-chart-${++uid}`
  let data = initial
  let first = true
  const format = options.format ?? defaultFormat

  const draw = (): void => {
    el.replaceChildren()
    const series = seriesOf(data)
    const labels = data.labels
    const n = labels.length
    const withLegend = options.legend ?? series.length > 1
    const size = sizeOf(el, options)
    const width = size.width
    // A box with its own height holds the legend too.
    const height = withLegend && !options.height && el.style.height ? Math.max(80, size.height - 30) : size.height
    const stacked = kind === 'bar' && options.stacked === true
    const all = stacked ? labels.map((_, i) => series.reduce((sum, s) => sum + Math.max(0, s.values[i] ?? 0), 0)) : series.flatMap((s) => s.values.filter((v) => Number.isFinite(v)))
    const lowest = stacked ? Math.min(0, ...series.flatMap((s) => s.values.filter((v) => v < 0))) : Math.min(...all, Infinity)
    const highest = Math.max(...all, options.max ?? -Infinity)
    const keepZero = kind === 'bar' || options.zero !== false
    const ticks = niceTicks(keepZero ? Math.min(0, lowest) : lowest, keepZero ? Math.max(0, highest) : highest)
    const lo = ticks[0]!
    const hi = ticks.at(-1)!
    const showAxis = options.axis !== false
    const axisWidth = showAxis ? Math.ceil(Math.max(...ticks.map((t) => textWidth(format(t), el)))) + 10 : 0
    const top = 8
    const bottom = 26
    const plotW = Math.max(1, width - axisWidth - 2)
    const plotH = Math.max(1, height - top - bottom)
    const yOf = (v: number): number => r1(top + plotH - ((v - lo) / (hi - lo || 1)) * plotH)
    const band = plotW / Math.max(1, n)
    // A line keeps half a label of room at each end, so its first and last labels fit.
    const widest = Math.max(1, ...labels.map((l) => textWidth(l, el)))
    const inset = kind === 'bar' ? 0 : Math.min(widest / 2, plotW / 6)
    const step = n > 1 ? (plotW - inset * 2) / (n - 1) : 0
    const xOf = (i: number): number => r1(axisWidth + (kind === 'bar' ? band * i + band / 2 : n > 1 ? inset + step * i : plotW / 2))

    const svg = svgEl('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': options.label ?? summary(kind, labels, series, format) })
    if (first) svg.classList.add('ax-chart--enter')
    const defs = svgEl('defs')
    svg.append(defs)

    // Value lines across, with their labels on the left.
    const grid = svgEl('g', { 'aria-hidden': 'true' })
    for (const t of ticks) {
      const y = yOf(t)
      if (options.grid !== false && t !== 0 && t !== lo) grid.append(svgEl('line', { class: 'ax-chart__grid', x1: axisWidth, x2: width, y1: y, y2: y }))
      if (showAxis) {
        const label = svgEl('text', { class: 'ax-chart__label', x: axisWidth - 10, y, 'text-anchor': 'end', 'dominant-baseline': 'middle' })
        label.textContent = format(t)
        grid.append(label)
      }
    }
    grid.append(svgEl('line', { class: 'ax-chart__baseline', x1: axisWidth, x2: width, y1: yOf(Math.max(lo, Math.min(0, hi))), y2: yOf(Math.max(lo, Math.min(0, hi))) }))
    // Labels along the bottom, thinned out when they'd run into each other.
    const every = Math.max(1, Math.ceil((widest + (kind === 'bar' ? 6 : 14)) / Math.max(1, kind === 'bar' ? band : step)))
    labels.forEach((l, i) => {
      if (i % every !== 0) return
      const anchor = 'middle'
      const text = svgEl('text', { class: 'ax-chart__label', x: xOf(i), y: height - 6, 'text-anchor': anchor })
      text.textContent = l
      grid.append(text)
    })
    svg.append(grid)

    const hover = svgEl('rect', { class: 'ax-chart__hover', y: top, height: plotH, width: 0, rx: 6, visibility: 'hidden' })
    const cursor = svgEl('line', { class: 'ax-chart__cursor', y1: top, y2: top + plotH, visibility: 'hidden' })
    svg.append(kind === 'bar' ? hover : cursor)
    const dots: SVGCircleElement[][] = []
    const dim = new Set(options.dim ?? [])

    if (kind === 'bar') {
      const groupW = Math.min(band * 0.64, Math.max(14, 40 * (stacked ? 1 : series.length)))
      const gap = series.length > 1 && !stacked ? 3 : 0
      const barW = stacked ? groupW : (groupW - gap * (series.length - 1)) / series.length
      const bars = svgEl('g')
      labels.forEach((_, i) => {
        let base = 0
        series.forEach((s, si) => {
          const v = s.values[i] ?? 0
          if (!Number.isFinite(v)) return
          const x = r1(xOf(i) - groupW / 2 + (stacked ? 0 : si * (barW + gap)))
          const from = stacked ? base : 0
          const to = stacked ? base + Math.max(0, v) : v
          if (stacked) base = to
          const lastInStack = !stacked || si === series.length - 1 || series.slice(si + 1).every((o) => !(o.values[i]! > 0))
          const path = svgEl('path', { d: barPath(x, yOf(from), yOf(to), r1(barW), lastInStack ? Math.min(5, barW / 3) : 0), 'data-i': i }, { fill: colorOf(s, si) })
          if (dim.has(i)) path.setAttribute('data-dim', '')
          bars.append(path)
        })
      })
      svg.append(bars)
    } else {
      const bottomY = yOf(Math.max(lo, Math.min(0, hi)))
      series.forEach((s, si) => {
        const color = colorOf(s, si)
        const pts: Array<[number, number]> = s.values.map((v, i) => [xOf(i), yOf(v)])
        if (pts.length === 0) return
        if (kind === 'area') {
          const gid = `${id}-fill-${si}`
          const gradient = svgEl('linearGradient', { id: gid, x1: 0, y1: 0, x2: 0, y2: 1 })
          gradient.append(svgEl('stop', { offset: '0%' }, { 'stop-color': color, 'stop-opacity': '0.28' }), svgEl('stop', { offset: '100%' }, { 'stop-color': color, 'stop-opacity': '0.02' }))
          defs.append(gradient)
          const d = `${curve(pts, options.linear)}L${pts.at(-1)![0]},${bottomY}L${pts[0]![0]},${bottomY}Z`
          svg.append(svgEl('path', { d, class: 'ax-chart__area', fill: `url(#${gid})` }))
        }
        svg.append(svgEl('path', { d: curve(pts, options.linear), class: 'ax-chart__line', fill: 'none', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, { stroke: color }))
        dots.push(pts.map(([x, y]) => svgEl('circle', { class: 'ax-chart__dot', cx: x, cy: y, r: 4, visibility: 'hidden' }, { fill: color })))
        for (const d of dots.at(-1)!) svg.append(d)
      })
    }

    el.append(svg)
    const tip = tooltip(el)
    if (withLegend) legend(el, series.map((s, i) => ({ color: colorOf(s, i), name: s.name ?? `Series ${i + 1}` })))

    // The tooltip follows the pointer across the labels.
    const indexAt = (clientX: number): number => {
      const x = clientX - svg.getBoundingClientRect().left - axisWidth
      if (kind === 'bar') return Math.max(0, Math.min(n - 1, Math.floor(x / band)))
      return Math.max(0, Math.min(n - 1, Math.round((x - inset) / Math.max(1, step))))
    }
    let shown = -1
    const show = (i: number): void => {
      if (i === shown || n === 0) return
      shown = i
      const x = xOf(i)
      if (kind === 'bar') {
        hover.setAttribute('x', String(r1(axisWidth + band * i + band * 0.08)))
        hover.setAttribute('width', String(r1(band * 0.84)))
        hover.setAttribute('visibility', 'visible')
      } else {
        cursor.setAttribute('x1', String(x))
        cursor.setAttribute('x2', String(x))
        cursor.setAttribute('visibility', 'visible')
        dots.forEach((list) => list.forEach((d, j) => d.setAttribute('visibility', j === i ? 'visible' : 'hidden')))
      }
      const values = series.map((s) => s.values[i] ?? 0)
      const peak = stacked ? values.reduce((a, b) => a + Math.max(0, b), 0) : Math.max(...values)
      const named = series.length > 1 || series[0]?.name
      tip.show(
        x,
        yOf(peak),
        labels[i] ?? '',
        series.map((s, si) => ({ color: colorOf(s, si), name: named ? (s.name ?? `Series ${si + 1}`) : 'Value', value: format(s.values[i] ?? 0) })),
      )
    }
    const hide = (): void => {
      shown = -1
      hover.setAttribute('visibility', 'hidden')
      cursor.setAttribute('visibility', 'hidden')
      dots.forEach((list) => list.forEach((d) => d.setAttribute('visibility', 'hidden')))
      tip.hide()
    }
    svg.addEventListener('pointermove', (e) => show(indexAt(e.clientX)))
    svg.addEventListener('pointerleave', hide)
    first = false
  }

  draw()
  const stop = follow(el, draw)
  return {
    el,
    update(next) {
      data = next
      draw()
    },
    destroy() {
      stop()
      el.replaceChildren()
    },
  }
}

function summary(kind: Kind, labels: string[], series: Series[], format: (v: number) => string): string {
  const name = kind === 'bar' ? 'Bar chart' : kind === 'line' ? 'Line chart' : 'Area chart'
  const parts = series.map((s) => `${s.name ? `${s.name}: ` : ''}${labels.map((l, i) => `${l} ${format(s.values[i] ?? 0)}`).join(', ')}`)
  return `${name}. ${parts.join('; ')}`
}

// ---- sparkline ----

/** A small line for a stat tile or a table cell, no axes; the box's size (96 × 28 by default). */
export function sparkline(target: Element | string, values: number[], options: { color?: string; area?: boolean; label?: string } = {}): Chart {
  const el = box(target)
  el.classList.add('ax-sparkline')
  let data = values
  const id = `ax-spark-${++uid}`
  const draw = (): void => {
    const width = Math.max(24, el.clientWidth || 96)
    const height = Math.max(12, el.clientHeight || 28)
    const color = options.color ?? 'var(--chart-1)'
    const lo = Math.min(...data)
    const hi = Math.max(...data)
    const pad = 3
    const pts: Array<[number, number]> = data.map((v, i) => [r1(pad + ((width - pad * 2) / Math.max(1, data.length - 1)) * i), r1(height - pad - ((v - lo) / (hi - lo || 1)) * (height - pad * 2))])
    const svg = svgEl('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': options.label ?? `Trend: ${data.join(', ')}` })
    svg.style.display = 'block'
    svg.style.overflow = 'visible'
    if (options.area !== false && pts.length > 1) {
      const gradient = svgEl('linearGradient', { id: `${id}-fill`, x1: 0, y1: 0, x2: 0, y2: 1 })
      gradient.append(svgEl('stop', { offset: '0%' }, { 'stop-color': color, 'stop-opacity': '0.22' }), svgEl('stop', { offset: '100%' }, { 'stop-color': color, 'stop-opacity': '0' }))
      const defs = svgEl('defs')
      defs.append(gradient)
      svg.append(defs, svgEl('path', { d: `${curve(pts)}L${pts.at(-1)![0]},${height}L${pts[0]![0]},${height}Z`, fill: `url(#${id}-fill)` }))
    }
    svg.append(svgEl('path', { d: curve(pts), fill: 'none', 'stroke-width': 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, { stroke: color }))
    const last = pts.at(-1)
    if (last) svg.append(svgEl('circle', { cx: last[0], cy: last[1], r: 2.5 }, { fill: color }))
    el.replaceChildren(svg)
  }
  draw()
  const stop = follow(el, draw)
  return {
    el,
    update(next) {
      data = next.values ?? next.series?.[0]?.values ?? []
      draw()
    },
    destroy() {
      stop()
      el.replaceChildren()
    },
  }
}

// ---- donut ----

export interface Slice {
  label: string
  value: number
  color?: string
}

export interface DonutOptions {
  /** The big figure in the middle; the total when left out. */
  total?: string | number
  /** The line under it ("Visitors"). */
  label?: string
  /** How values read in the tooltip and legend. */
  format?: (value: number) => string
  /** The names under the ring with their values (default true). */
  legend?: boolean
  /** The ring's outer size in px (default 200, or the box's width if smaller). */
  size?: number
  /** The ring's thickness in px (default a sixth of its size). */
  thickness?: number
}

/** A ring of slices with a figure in the middle. */
export function donut(target: Element | string, slices: Slice[], options: DonutOptions = {}): Chart {
  const el = box(target)
  el.classList.add('ax-chart')
  let data = slices
  const format = options.format ?? defaultFormat
  const draw = (): void => {
    el.replaceChildren()
    const size = Math.min(options.size ?? 200, Math.max(120, el.clientWidth || 200))
    const thick = options.thickness ?? Math.round(size / 6)
    const total = data.reduce((sum, s) => sum + Math.max(0, s.value), 0)
    const c = size / 2
    const ro = c - 2
    const ri = ro - thick
    const svg = svgEl('svg', { width: size, height: size, viewBox: `0 0 ${size} ${size}`, role: 'img', 'aria-label': `${options.label ?? 'Donut chart'}. ${data.map((s) => `${s.label} ${format(s.value)}`).join(', ')}` })
    svg.style.margin = '0 auto'
    const tip = tooltip(el)
    const pad = data.length > 1 ? 0.012 : 0
    let angle = -Math.PI / 2
    const paths: SVGPathElement[] = []
    data.forEach((s, i) => {
      const share = total > 0 ? Math.max(0, s.value) / total : 0
      if (share <= 0) return
      const a0 = angle + pad
      const a1 = angle + share * Math.PI * 2 - pad
      angle += share * Math.PI * 2
      const color = s.color ?? `var(--chart-${(i % 5) + 1})`
      const path = svgEl('path', { d: arc(c, ro, ri, a0, Math.max(a0 + 0.001, a1)), 'data-i': i }, { fill: color })
      const mid = (a0 + a1) / 2
      path.addEventListener('pointerenter', () => {
        for (const p of paths) p.toggleAttribute('data-dim', p !== path)
        const rect = svg.getBoundingClientRect()
        const host = el.getBoundingClientRect()
        tip.show(rect.left - host.left + c + Math.cos(mid) * (ri + thick / 2), rect.top - host.top + c + Math.sin(mid) * (ri + thick / 2), '', [{ color, name: s.label, value: `${format(s.value)} · ${Math.round(share * 100)}%` }])
      })
      path.addEventListener('pointerleave', () => {
        for (const p of paths) p.removeAttribute('data-dim')
        tip.hide()
      })
      paths.push(path)
      svg.append(path)
    })
    if (total <= 0) svg.append(svgEl('circle', { cx: c, cy: c, r: (ro + ri) / 2, fill: 'none', 'stroke-width': thick }, { stroke: 'var(--bg-muted)' }))
    const figure = svgEl('text', { class: 'ax-chart__center', x: c, y: options.label ? c - 2 : c, 'text-anchor': 'middle', 'dominant-baseline': options.label ? 'auto' : 'middle' })
    figure.textContent = String(options.total ?? format(total))
    svg.append(figure)
    if (options.label) {
      const sub = svgEl('text', { class: 'ax-chart__center-label', x: c, y: c + 18, 'text-anchor': 'middle' })
      sub.textContent = options.label
      svg.append(sub)
    }
    el.prepend(svg)
    if (options.legend !== false) legend(el, data.map((s, i) => ({ color: s.color ?? `var(--chart-${(i % 5) + 1})`, name: s.label, value: format(s.value) })))
  }
  draw()
  const stop = follow(el, draw)
  return {
    el,
    update(next) {
      data = next.labels.map((label, i) => ({ label, value: next.values?.[i] ?? next.series?.[0]?.values[i] ?? 0 }))
      draw()
    },
    destroy() {
      stop()
      el.replaceChildren()
    },
  }
}

/** A slice of a ring between two angles. */
function arc(c: number, ro: number, ri: number, a0: number, a1: number): string {
  const large = a1 - a0 > Math.PI ? 1 : 0
  const p = (r: number, a: number): string => `${r1(c + Math.cos(a) * r)},${r1(c + Math.sin(a) * r)}`
  // A whole ring can't be one arc: draw it as two halves.
  if (a1 - a0 >= Math.PI * 2 - 0.002) {
    const m = a0 + Math.PI
    return `M${p(ro, a0)}A${ro},${ro} 0 1 1 ${p(ro, m)}A${ro},${ro} 0 1 1 ${p(ro, a0)}M${p(ri, a0)}A${ri},${ri} 0 1 0 ${p(ri, m)}A${ri},${ri} 0 1 0 ${p(ri, a0)}Z`
  }
  return `M${p(ro, a0)}A${ro},${ro} 0 ${large} 1 ${p(ro, a1)}L${p(ri, a1)}A${ri},${ri} 0 ${large} 0 ${p(ri, a0)}Z`
}
