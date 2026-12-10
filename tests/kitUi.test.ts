/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync } from 'node:fs'
import { parseHTML } from 'linkedom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// atelier-kit/ui.js, icons.js and chart.js (src/kit) on a linkedom page: the
// helpers apps call and the behaviour importing ui.js adds.

// The kit is type-checked with the web project (tsconfig.web.json), so the modules load by a
// specifier TypeScript doesn't follow from here, typed by what these tests use.
type Fn = (...args: any[]) => any
interface UiModule {
  h: Fn
  render: Fn
  $: Fn
  $$: Fn
  icon: Fn
  iconHtml: Fn
  fillIcons: Fn
  ICONS_URL: string
  sortTable: Fn
  parseFigure: (text: string) => number
  upgrade: Fn
  toast: Fn
  dialog: Fn
  confirm: Fn
}
interface ChartModule {
  niceTicks: Fn
  curve: Fn
  bar: Fn
  line: Fn
  area: Fn
  sparkline: Fn
  donut: Fn
}
const KIT = '../src/kit/'
let ui: UiModule
let chart: ChartModule
let doc: Document

beforeAll(async () => {
  const { window, document } = parseHTML('<!doctype html><html><head></head><body></body></html>')
  doc = document as unknown as Document
  const g = globalThis as Record<string, unknown>
  for (const name of ['HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLTableElement', 'HTMLDialogElement', 'Element', 'Node', 'Event', 'CustomEvent', 'MutationObserver', 'SVGElement'])
    if ((window as unknown as Record<string, unknown>)[name]) g[name] = (window as unknown as Record<string, unknown>)[name]
  g.document = document
  g.window = globalThis
  // linkedom has no modal dialogs: enough of one for dialog() to open, close and report its value.
  const proto = (window as unknown as { HTMLElement: { prototype: Record<string, unknown> } }).HTMLElement.prototype
  proto.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
  proto.close = function (this: HTMLDialogElement & { returnValue: string }, value?: string) {
    this.returnValue = value ?? ''
    this.removeAttribute('open')
    this.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('close'))
  }
  ui = (await import(/* @vite-ignore */ `${KIT}ui`)) as UiModule
  chart = (await import(/* @vite-ignore */ `${KIT}chart`)) as ChartModule
})

afterEach(() => {
  vi.useRealTimers()
  doc.body.replaceChildren()
})

const click = (el: Element): void => void el.dispatchEvent(new CustomEvent('click', { bubbles: true }))
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

describe('h() and render()', () => {
  it('builds elements with classes, styles, data, handlers and children', () => {
    const onclick = vi.fn()
    const el = ui.h('button', { class: ['ax-btn', false, { 'ax-btn--primary': true, 'ax-btn--sm': false }], style: { marginTop: '4px', '--i': 2 }, dataset: { id: '7' }, 'aria-label': 'Save', disabled: true, hidden: false, onclick }, 'Save ', 3, null, ['!', false])
    expect(el.tagName).toBe('BUTTON')
    expect(el.getAttribute('class')).toBe('ax-btn ax-btn--primary')
    expect(el.getAttribute('style')!.replace(/\s/g, '')).toContain('margin-top:4px')
    expect(el.getAttribute('style')!.replace(/\s/g, '')).toContain('--i:2')
    expect(el.getAttribute('data-id')).toBe('7')
    expect(el.hasAttribute('disabled')).toBe(true)
    expect(el.hasAttribute('hidden')).toBe(false)
    expect(el.textContent).toBe('Save 3!')
    click(el)
    expect(onclick).toHaveBeenCalledOnce()
  })

  it('makes SVG in its namespace, sets live properties and calls ref', () => {
    const svg = ui.h('svg', { viewBox: '0 0 24 24' }, ui.h('path', { d: 'M0 0' }))
    expect(svg.namespaceURI).toBe('http://www.w3.org/2000/svg')
    let seen: Element | null = null
    const input = ui.h('input', { type: 'checkbox', checked: true, ref: (el: Element) => (seen = el) })
    expect((input as HTMLInputElement).checked).toBe(true)
    expect(seen).toBe(input)
  })

  it('replaces what is in a target, found by selector or given', () => {
    doc.body.append(ui.h('ul', { id: 'list' }, ui.h('li', null, 'old')))
    ui.render('#list', ['a', 'b'].map((t) => ui.h('li', null, t)))
    expect(doc.querySelector('#list')!.textContent).toBe('ab')
    expect(() => ui.render('#missing', 'x')).toThrow(/nothing matches/)
    expect(ui.$$('li')).toHaveLength(2)
    expect(ui.$('#list')?.tagName).toBe('UL')
  })
})

describe('icons', () => {
  it('makes an <svg class="ax-icon"> that uses the sprite next to the module', () => {
    const svg = ui.icon('Search')
    expect(svg.getAttribute('class')).toBe('ax-icon')
    expect(svg.getAttribute('aria-hidden')).toBe('true')
    const href = svg.querySelector('use')!.getAttribute('href')!
    expect(href).toMatch(/\/icons\.svg#search$/)
    expect(ui.ICONS_URL).toMatch(/icons\.svg$/)
    const named = ui.icon('trash-2', { label: 'Delete', size: 20, class: 'x' })
    expect(named.getAttribute('role')).toBe('img')
    expect(named.getAttribute('aria-label')).toBe('Delete')
    expect(named.getAttribute('class')).toBe('ax-icon x')
    expect(named.getAttribute('width')).toBe('20')
    expect(ui.iconHtml('plus', { label: 'Add "one"' })).toMatch(/^<svg class="ax-icon" viewBox="0 0 24 24" data-icon="plus" role="img" aria-label="Add &quot;one&quot;"><use href="[^"]+#plus"><\/use><\/svg>$/)
  })

  it('fills [data-icon] placeholders inside them, once, and again when the name changes', () => {
    const span = ui.h('span', { 'data-icon': 'bell' })
    doc.body.append(span)
    ui.fillIcons(doc)
    expect(span.classList.contains('ax-icon')).toBe(true)
    expect(span.getAttribute('aria-hidden')).toBe('true')
    expect(span.querySelectorAll('svg')).toHaveLength(1)
    expect(span.querySelector('use')!.getAttribute('href')).toMatch(/#bell$/)
    ui.fillIcons(doc)
    expect(span.querySelectorAll('svg')).toHaveLength(1)
    span.setAttribute('data-icon', 'bell-off')
    ui.fillIcons(span)
    expect(span.querySelector('use')!.getAttribute('href')).toMatch(/#bell-off$/)
    const labelled = ui.h('span', { 'data-icon': 'info', 'aria-label': 'About' })
    ui.fillIcons(labelled)
    expect(labelled.getAttribute('role')).toBe('img')
  })

  it('ships every icon the kit names as a symbol in the built sprite', () => {
    const sprite = 'out/kit/1/atelier-kit/icons.svg'
    if (!existsSync(sprite)) return
    const text = readFileSync(sprite, 'utf8')
    for (const name of ['search', 'x', 'check', 'circle-check', 'circle-alert', 'triangle-alert', 'info', 'chart-column', 'bar-chart']) expect(text, name).toContain(`<symbol id="${name}" viewBox="0 0 24 24">`)
    expect(existsSync('out/kit/1/atelier-kit/LUCIDE-LICENSE')).toBe(true)
  })
})

describe('tables', () => {
  const table = (): HTMLTableElement => {
    doc.body.innerHTML = `<table class="ax-table"><thead><tr><th>Name</th><th class="ax-num">Total</th><th data-nosort>Actions</th></tr></thead>
      <tbody><tr><td>Bowl</td><td>€1,200.50</td><td></td></tr><tr><td>apple</td><td>€9</td><td></td></tr><tr><td>Cup</td><td>−€30</td><td></td></tr></tbody></table>`
    return doc.querySelector('table') as HTMLTableElement
  }
  // linkedom has no tBodies / rows / cells: walk the children.
  const rows = (t: HTMLTableElement): Element[] => [...t.querySelector('tbody')!.children]
  const column = (t: HTMLTableElement, i: number): string[] => rows(t).map((r) => r.children[i]!.textContent!)

  it('adds sort buttons to the headers and sorts figures as numbers, then the other way', () => {
    const t = table()
    const sorted = vi.fn()
    t.addEventListener('sort', sorted)
    ui.sortTable(t)
    const [name, total, actions] = [...t.querySelector('thead tr')!.children]
    expect(name!.querySelector('.ax-table__sort')?.textContent).toBe('Name')
    expect(name!.getAttribute('aria-sort')).toBe('none')
    expect(actions!.querySelector('.ax-table__sort')).toBeNull()
    click(total!.querySelector('.ax-table__sort')!)
    expect(column(t, 1)).toEqual(['−€30', '€9', '€1,200.50'])
    expect(total!.getAttribute('aria-sort')).toBe('ascending')
    click(total!.querySelector('.ax-table__sort')!)
    expect(column(t, 1)).toEqual(['€1,200.50', '€9', '−€30'])
    expect(total!.getAttribute('aria-sort')).toBe('descending')
    click(name!.querySelector('.ax-table__sort')!)
    expect(column(t, 0)).toEqual(['apple', 'Bowl', 'Cup'])
    expect(total!.getAttribute('aria-sort')).toBe('none')
    expect(sorted).toHaveBeenCalledTimes(3)
  })

  it('sorts now when asked, by data-value when a cell has one', () => {
    const t = table()
    const cells = rows(t).map((r) => r.children[0]!)
    cells.forEach((c, i) => c.setAttribute('data-value', String(10 - i)))
    ui.sortTable(t, { column: 0 })
    expect(column(t, 0)).toEqual(['Cup', 'apple', 'Bowl'])
  })

  it('reads figures the way people write them', () => {
    expect(ui.parseFigure('€1,200.50')).toBe(1200.5)
    expect(ui.parseFigure('1.200,50 €')).toBe(1200.5)
    expect(ui.parseFigure('3,5')).toBe(3.5)
    expect(ui.parseFigure('12%')).toBe(12)
    expect(ui.parseFigure('−3')).toBe(-3)
    expect(ui.parseFigure('−€30')).toBe(-30)
    expect(ui.parseFigure('21 days')).toBe(21)
    expect(ui.parseFigure('1 234 567')).toBe(1234567)
    expect(ui.parseFigure('Morning run')).toBeNaN()
    expect(ui.parseFigure('10 Dec 2026')).toBeNaN()
  })
})

describe('tabs and segmented controls', () => {
  it('chooses a tab on click, shows its panel and keeps one tab stop', async () => {
    doc.body.innerHTML = `<div class="ax-tabs" role="tablist"><button role="tab" aria-selected="true" aria-controls="p1">One</button><button role="tab" aria-selected="false" aria-controls="p2">Two</button></div>
      <div id="p1" role="tabpanel">1</div><div id="p2" role="tabpanel" hidden>2</div>`
    await settle()
    const [one, two] = [...doc.querySelectorAll('[role="tab"]')] as HTMLElement[]
    const stops = (): Array<string | null> => [one!.getAttribute('tabindex'), two!.getAttribute('tabindex')]
    expect(stops()).toEqual(['0', '-1'])
    click(two!)
    expect(two!.getAttribute('aria-selected')).toBe('true')
    expect(one!.getAttribute('aria-selected')).toBe('false')
    expect(doc.getElementById('p1')!.hasAttribute('hidden')).toBe(true)
    expect(doc.getElementById('p2')!.hasAttribute('hidden')).toBe(false)
    expect(stops()).toEqual(['-1', '0'])
  })

  it('marks the chosen radio of a segmented control', async () => {
    doc.body.innerHTML = `<div class="ax-segmented" role="radiogroup"><button role="radio" aria-checked="true">A</button><button role="radio" aria-checked="false">B</button></div>`
    await settle()
    const [a, b] = [...doc.querySelectorAll('[role="radio"]')] as HTMLElement[]
    click(b!)
    expect([a!.getAttribute('aria-checked'), b!.getAttribute('aria-checked')]).toEqual(['false', 'true'])
  })
})

describe('upgrading the page', () => {
  it('names icon-only controls by their tooltip, fills slider tracks and makes data-sortable tables sortable', () => {
    doc.body.innerHTML = `<button data-tooltip="Settings"><span data-icon="settings"></span></button><input type="range" min="0" max="200" value="50"><table data-sortable><thead><tr><th>A</th></tr></thead><tbody></tbody></table>`
    ui.upgrade(doc)
    expect(doc.querySelector('button')!.getAttribute('aria-label')).toBe('Settings')
    expect(doc.querySelector('input')!.getAttribute('style')!.replace(/\s/g, '')).toContain('--ax-range-fill:25%')
    expect(doc.querySelector('th .ax-table__sort')).not.toBeNull()
  })

  it('upgrades what a script adds later', async () => {
    const box = ui.h('div', null, ui.h('span', { 'data-icon': 'plus' }))
    doc.body.append(box)
    await settle()
    expect(box.querySelector('use')?.getAttribute('href')).toMatch(/#plus$/)
  })

  it('opens and closes the phone sidebar', () => {
    doc.body.innerHTML = `<div class="ax-shell"><aside class="ax-sidebar"><a class="ax-nav__item" href="#">A</a></aside><header class="ax-topbar"><button class="ax-shell__menu">Menu</button></header></div>`
    const shell = doc.querySelector('.ax-shell')!
    click(doc.querySelector('.ax-shell__menu')!)
    expect(shell.hasAttribute('data-nav-open')).toBe(true)
    expect(doc.querySelector('.ax-shell__menu')!.getAttribute('aria-expanded')).toBe('true')
    click(doc.querySelector('.ax-nav__item')!)
    expect(shell.hasAttribute('data-nav-open')).toBe(false)
  })
})

describe('toasts, copying and dialogs', () => {
  it('shows a toast with an action that closes it, at most four at once', () => {
    vi.useFakeTimers()
    const onClick = vi.fn()
    ui.toast('Order created', { tone: 'success', description: 'Number 3202', action: { label: 'Undo', onClick } })
    const toast = doc.querySelector('.ax-toaster .ax-toast')!
    expect(toast.getAttribute('role')).toBe('status')
    expect(toast.getAttribute('data-tone')).toBe('green')
    expect(toast.querySelector('.ax-toast__title')!.textContent).toBe('Order created')
    expect(toast.querySelector('.ax-toast__desc')!.textContent).toBe('Number 3202')
    click([...toast.querySelectorAll('button')].find((b) => b.textContent === 'Undo')!)
    expect(onClick).toHaveBeenCalledOnce()
    expect(toast.hasAttribute('data-leaving')).toBe(true)
    vi.advanceTimersByTime(300)
    expect(toast.isConnected).toBe(false)
    for (let i = 0; i < 6; i++) ui.toast(`n${i}`)
    expect(doc.querySelectorAll('.ax-toast')).toHaveLength(4)
    vi.advanceTimersByTime(5300)
    expect(doc.querySelectorAll('.ax-toast')).toHaveLength(0)
  })

  it('copies through Atelier when it can, and the button says so for a moment', async () => {
    vi.useFakeTimers()
    const write = vi.fn(async () => undefined)
    ;(globalThis as Record<string, unknown>).atelier = { clipboard: { write } }
    doc.body.innerHTML = '<button class="ax-btn" data-copy="hello">Copy link</button>'
    const button = doc.querySelector('button')!
    click(button)
    await vi.advanceTimersByTimeAsync(0)
    expect(write).toHaveBeenCalledWith('hello')
    expect(button.hasAttribute('data-copied')).toBe(true)
    expect(button.textContent).toBe('Copied')
    await vi.advanceTimersByTimeAsync(1700)
    expect(button.textContent).toBe('Copy link')
    expect(button.hasAttribute('data-copied')).toBe(false)
    delete (globalThis as Record<string, unknown>).atelier
  })

  it('resolves a dialog with the action chosen, and leaves no dialog behind', async () => {
    const answer = ui.dialog({ title: 'Delete it?', description: 'This can’t be undone.', actions: [{ label: 'Keep', value: '' }, { label: 'Delete', value: 'delete', variant: 'danger' }] })
    const el = doc.querySelector('dialog.ax-dialog') as HTMLDialogElement
    expect(el.hasAttribute('open')).toBe(true)
    expect(el.getAttribute('closedby')).toBe('any')
    expect(el.querySelector('.ax-dialog__title')!.textContent).toBe('Delete it?')
    expect([...el.querySelectorAll('button')].map((b) => b.className)).toEqual(['ax-btn', 'ax-btn ax-btn--danger'])
    el.close('delete')
    expect(await answer).toBe('delete')
    expect(doc.querySelector('dialog')).toBeNull()
  })

  it('opens a sheet, and confirm() says whether the person agreed', async () => {
    void ui.dialog({ sheet: 'left', title: 'Details', body: ui.h('p', null, 'Body') })
    const sheet = doc.querySelector('dialog.ax-sheet')!
    expect(sheet.classList.contains('ax-sheet--left')).toBe(true)
    expect(sheet.querySelector('.ax-sheet__body')!.textContent).toBe('Body')
    const yes = ui.confirm('Remove the photo?', { danger: true, confirm: 'Remove' })
    const box = doc.querySelector('dialog.ax-dialog') as HTMLDialogElement
    expect(box.querySelector('.ax-btn--danger')!.textContent).toBe('Remove')
    box.close('')
    expect(await yes).toBe(false)
  })
})

describe('charts', () => {
  it('picks round ticks', () => {
    expect(chart.niceTicks(0, 1320)).toEqual([0, 500, 1000, 1500])
    expect(chart.niceTicks(0, 4)).toEqual([0, 1, 2, 3, 4])
    expect(chart.niceTicks(-30, 70)).toEqual([-50, -25, 0, 25, 50, 75])
    expect(chart.niceTicks(5, 5)).toEqual([0, 2, 4, 6])
    expect(chart.niceTicks(0, 0)).toEqual([0, 0.25, 0.5, 0.75, 1])
  })

  it('draws curves that pass through their points', () => {
    expect(chart.curve([[0, 0], [10, 10]])).toBe('M0,0L10,10')
    const d = chart.curve([[0, 10], [10, 0], [20, 10]])
    expect(d.startsWith('M0,10C')).toBe(true)
    expect(d.endsWith(' 20,10')).toBe(true)
  })

  it('draws a bar chart in the chart colours, with a legend for several series', () => {
    const box = ui.h('div')
    doc.body.append(box)
    const c = chart.bar(box, { labels: ['Mon', 'Tue', 'Wed'], series: [{ name: 'Shop', values: [3, 5, 2] }, { name: 'Market', values: [1, 0, 4] }] }, { height: 200 })
    expect(box.classList.contains('ax-chart')).toBe(true)
    const svg = box.querySelector('svg')!
    expect(svg.getAttribute('role')).toBe('img')
    expect(svg.getAttribute('aria-label')).toContain('Shop: Mon 3, Tue 5, Wed 2')
    const bars = svg.querySelectorAll('path[data-i]')
    expect(bars).toHaveLength(6)
    expect(bars[0]!.getAttribute('style')).toContain('var(--chart-1)')
    expect(bars[1]!.getAttribute('style')).toContain('var(--chart-2)')
    expect(box.querySelector('.ax-chart__legend')!.textContent).toBe('ShopMarket')
    expect([...svg.querySelectorAll('text')].map((t) => t.textContent)).toEqual(expect.arrayContaining(['Mon', 'Tue', 'Wed', '0', '6']))
    c.update({ labels: ['A'], values: [1] })
    expect(box.querySelectorAll('path[data-i]')).toHaveLength(1)
    c.destroy()
    expect(box.children).toHaveLength(0)
  })

  it('draws lines, areas, a sparkline and a donut', () => {
    const [a, b, s, d] = [0, 1, 2, 3].map(() => doc.body.appendChild(ui.h('div')))
    chart.line(a!, { labels: ['1', '2', '3'], values: [1, 3, 2] })
    expect(a!.querySelector('.ax-chart__line')).not.toBeNull()
    chart.area(b!, { labels: ['1', '2', '3'], values: [1, 3, 2] })
    expect(b!.querySelector('.ax-chart__area')!.getAttribute('fill')).toMatch(/^url\(#ax-chart-\d+-fill-0\)$/)
    chart.sparkline(s!, [1, 4, 2, 5])
    expect(s!.classList.contains('ax-sparkline')).toBe(true)
    expect(s!.querySelectorAll('path')).toHaveLength(2)
    chart.donut(d!, [{ label: 'Shop', value: 3 }, { label: 'Market', value: 1 }], { label: 'orders' })
    expect(d!.querySelectorAll('path[data-i]')).toHaveLength(2)
    expect(d!.querySelector('.ax-chart__center')!.textContent).toBe('4')
    expect(d!.querySelector('.ax-chart__legend')!.textContent).toBe('Shop3Market1')
  })
})
