/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// atelier-kit/ui.js (docs/apps.md › Atelier UI): the behaviour Atelier UI's CSS
// (atelier-kit/ui.css) can't give on its own, small and with no dependencies.
// Importing it is enough for most of it: tabs, segmented controls and menus
// get arrow keys and roving focus, [data-icon] placeholders get their icons,
// [data-tooltip] shows a tooltip, .ax-table__sort buttons sort their table,
// [data-copy] buttons copy, .ax-shell__menu opens the sidebar on a phone,
// sliders show their fill and drop zones show a file over them. It exports
// helpers for the rest: h() and render() to build the page, toast(),
// dialog() / confirm() / open(), sortTable() and copy().
import { fillIcons, icon } from './icons'

export { icon, iconHref, iconHtml, fillIcons, ICONS_URL } from './icons'

// ---- building the page ----

/** What h() and render() take as children: nodes, text, numbers and lists of them; null and false are skipped. */
export type Child = Node | string | number | null | undefined | false | readonly Child[]

/** Attributes and properties for h(): class, style, data-*, aria-*, on<event> handlers, ref and the rest. */
export type Props = Record<string, unknown>

const SVG_NS = 'http://www.w3.org/2000/svg'
const SVG_TAGS = new Set(['svg', 'g', 'path', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'rect', 'text', 'tspan', 'use', 'defs', 'title', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask'])
// Set as properties, so they reflect the live state rather than the starting one.
const PROPERTIES = new Set(['value', 'checked', 'selected', 'indeterminate', 'muted', 'volume', 'currentTime'])

/**
 * Makes an element: h('button', { class: 'ax-btn', onclick: save }, 'Save').
 * `class` takes a string, a list or { name: on }; `style` a string or an object
 * (custom properties too); `on<event>` functions become listeners; `ref` is
 * called with the element; true sets an empty attribute, false and null none.
 */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...children: Child[]): HTMLElementTagNameMap[K]
export function h(tag: string, props?: Props | null, ...children: Child[]): Element
export function h(tag: string, props?: Props | null, ...children: Child[]): Element {
  const el = SVG_TAGS.has(tag) ? document.createElementNS(SVG_NS, tag) : document.createElement(tag)
  for (const [key, value] of Object.entries(props ?? {})) setProp(el, key, value)
  el.append(...nodes(children))
  return el
}

/** Replaces what's in `target` (an element or a selector) with `children`. */
export function render(target: Element | string, ...children: Child[]): Element {
  const el = typeof target === 'string' ? document.querySelector(target) : target
  if (!el) throw new Error(`render: nothing matches ${String(target)}`)
  el.replaceChildren(...nodes(children))
  return el
}

/** The first element matching `selector`. */
export function $<E extends Element = HTMLElement>(selector: string, root: ParentNode = document): E | null {
  return root.querySelector<E>(selector)
}

/** Every element matching `selector`, as an array. */
export function $$<E extends Element = HTMLElement>(selector: string, root: ParentNode = document): E[] {
  return [...root.querySelectorAll<E>(selector)]
}

function nodes(children: readonly Child[]): Node[] {
  const out: Node[] = []
  const walk = (list: readonly Child[]): void => {
    for (const c of list) {
      if (c === null || c === undefined || c === false) continue
      if (Array.isArray(c)) walk(c)
      else out.push(typeof c === 'object' ? (c as Node) : document.createTextNode(String(c)))
    }
  }
  walk(children)
  return out
}

function classes(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(classes).filter(Boolean).join(' ')
  if (value && typeof value === 'object')
    return Object.entries(value)
      .filter(([, on]) => on)
      .map(([name]) => name)
      .join(' ')
  return ''
}

function setProp(el: Element, key: string, value: unknown): void {
  if (value === undefined || value === null || value === false) return
  if (key === 'class' || key === 'className') {
    const name = classes(value)
    if (name) el.setAttribute('class', name)
  } else if (key === 'style') {
    const style = (el as HTMLElement).style
    if (typeof value === 'string') style.cssText = value
    else for (const [name, v] of Object.entries(value as Record<string, unknown>)) if (v !== null && v !== undefined && v !== false) setStyle(style, name, String(v))
  } else if (key === 'dataset' && typeof value === 'object') {
    for (const [name, v] of Object.entries(value as Record<string, unknown>)) if (v !== null && v !== undefined && v !== false) (el as HTMLElement).dataset[name] = String(v)
  } else if (key === 'ref' && typeof value === 'function') {
    ;(value as (el: Element) => void)(el)
  } else if (key.startsWith('on') && typeof value === 'function') {
    el.addEventListener(key.slice(2).toLowerCase(), value as EventListener)
  } else if (PROPERTIES.has(key)) {
    ;(el as unknown as Record<string, unknown>)[key] = value
  } else {
    el.setAttribute(key, value === true ? '' : String(value))
  }
}

function setStyle(style: CSSStyleDeclaration, name: string, value: string): void {
  if (name.startsWith('--')) style.setProperty(name, value)
  else style.setProperty(name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`), value)
}

// ---- toasts ----

export interface ToastOptions {
  /** A second line under the message. */
  description?: string
  /** success, danger, warning or info: picks the icon and its colour. */
  tone?: 'success' | 'danger' | 'warning' | 'info'
  /** One button on the toast (Undo, View); clicking it closes the toast. */
  action?: { label: string; onClick: () => void }
  /** How long it stays, in ms; 0 keeps it until closed. 5000 by default, 8000 with an action. */
  duration?: number
}

const TOAST_ICONS = { success: ['circle-check', 'green'], danger: ['circle-alert', 'red'], warning: ['triangle-alert', 'amber'], info: ['info', 'blue'] } as const
const MAX_TOASTS = 4
let toaster: HTMLElement | null = null

/** Shows a short message in the corner of the page; returns its close(). */
export function toast(message: string, options: ToastOptions = {}): { close: () => void } {
  const region = toasterRegion()
  const tone = options.tone ? TOAST_ICONS[options.tone] : null
  let timer = 0
  const close = (): void => {
    window.clearTimeout(timer)
    if (!el.isConnected || el.hasAttribute('data-leaving')) return
    el.setAttribute('data-leaving', '')
    window.setTimeout(() => el.remove(), reducedMotion() ? 0 : 200)
  }
  const el = h(
    'div',
    { class: 'ax-toast', role: options.tone === 'danger' ? 'alert' : 'status', 'data-tone': tone?.[1] },
    tone ? icon(tone[0]) : null,
    h('div', { class: 'ax-toast__body' }, h('div', { class: options.description ? 'ax-toast__title' : null }, message), options.description ? h('div', { class: 'ax-toast__desc' }, options.description) : null),
    options.action
      ? h(
          'button',
          {
            class: 'ax-btn ax-btn--sm',
            type: 'button',
            onclick: () => {
              close()
              options.action?.onClick()
            },
          },
          options.action.label,
        )
      : null,
    h('button', { class: 'ax-btn ax-btn--ghost ax-btn--icon ax-btn--sm ax-toast__close', type: 'button', 'aria-label': 'Close', onclick: close }, icon('x')),
  )
  region.append(el)
  while (region.children.length > MAX_TOASTS) region.firstElementChild?.remove()
  raise(region)
  const duration = options.duration ?? (options.action ? 8000 : 5000)
  const start = (): void => {
    window.clearTimeout(timer)
    if (duration > 0) timer = window.setTimeout(close, duration)
  }
  // Reading or reaching for a toast keeps it.
  el.addEventListener('pointerenter', () => window.clearTimeout(timer))
  el.addEventListener('pointerleave', start)
  el.addEventListener('focusin', () => window.clearTimeout(timer))
  el.addEventListener('focusout', start)
  start()
  return { close }
}

function toasterRegion(): HTMLElement {
  if (toaster?.isConnected) return toaster
  toaster = h('section', { class: 'ax-toaster', popover: 'manual', 'aria-label': 'Notifications', 'aria-live': 'polite' })
  document.body.append(toaster)
  return toaster
}

/** Puts a popover="manual" element on top again, above a dialog opened since. */
function raise(el: HTMLElement): void {
  if (typeof el.showPopover !== 'function') return
  try {
    if (el.matches(':popover-open')) el.hidePopover()
    el.showPopover()
  } catch {
    // Not in the document or popovers unsupported: it still shows in the page.
  }
}

// ---- dialogs and sheets ----

export interface DialogAction {
  label: string
  /** What dialog() resolves with when this is clicked; the label when left out. */
  value?: string
  variant?: 'primary' | 'danger' | 'secondary' | 'ghost' | 'accent'
}

export interface DialogOptions {
  title?: string
  description?: string
  /** The content between the title and the actions. */
  body?: Child
  /** Buttons at the end, left to right; a Cancel and an OK when left out. */
  actions?: DialogAction[]
  /** A side drawer instead of a centred dialog: true or 'right', 'left' or 'bottom'. */
  sheet?: boolean | 'right' | 'left' | 'bottom'
  /** Width in px. */
  width?: number
}

/**
 * Opens a modal dialog (or a sheet) and resolves with the value of the action
 * clicked, or null when it's dismissed (Escape, a click outside, Cancel).
 * The dialog leaves the page once closed.
 */
export function dialog(options: DialogOptions): Promise<string | null> {
  const side = options.sheet === true ? 'right' : options.sheet || null
  const actions = options.actions ?? [
    { label: 'Cancel', value: '', variant: 'ghost' },
    { label: 'OK', value: 'ok', variant: 'primary' },
  ]
  const buttons = actions.map((a) => h('button', { class: `ax-btn${a.variant ? ` ax-btn--${a.variant}` : ''}`, value: a.value ?? a.label, type: 'submit' }, a.label))
  const titleId = `ax-dialog-${++uid}`
  const head = options.title || options.description ? h('div', null, options.title ? h('h2', { class: side ? 'ax-sheet__title' : 'ax-dialog__title', id: titleId }, options.title) : null, options.description ? h('p', { class: side ? 'ax-sheet__desc' : 'ax-dialog__desc' }, options.description) : null) : null
  const form = h('form', { method: 'dialog', class: side ? 'ax-sheet__footer' : 'ax-dialog__actions' }, buttons)
  const el = side
    ? h(
        'dialog',
        { class: `ax-sheet${side === 'right' ? '' : ` ax-sheet--${side}`}`, 'aria-labelledby': options.title ? titleId : null },
        h('div', { class: 'ax-sheet__header' }, head ?? h('div'), h('button', { class: 'ax-btn ax-btn--ghost ax-btn--icon ax-btn--sm', type: 'button', 'aria-label': 'Close', onclick: () => el.close('') }, icon('x'))),
        h('div', { class: 'ax-sheet__body' }, options.body),
        form,
      )
    : h('dialog', { class: 'ax-dialog', 'aria-labelledby': options.title ? titleId : null }, head, options.body ? h('div', { style: head ? 'margin-top: var(--space-4)' : null }, options.body) : null, form)
  if (options.width) el.style.setProperty(side ? '--sheet-width' : 'width', `${options.width}px`)
  document.body.append(el)
  return new Promise((resolve) => {
    el.addEventListener(
      'close',
      () => {
        resolve(el.returnValue ? el.returnValue : null)
        el.remove()
      },
      { once: true },
    )
    open(el)
    // The main action has focus, as in the browser's own dialogs; a sheet starts at its content.
    if (!side) (buttons.at(-1) as HTMLButtonElement | undefined)?.focus()
  })
}

/** Asks a yes-or-no question; resolves true when the person confirms. */
export async function confirm(message: string, options: { title?: string; confirm?: string; cancel?: string; danger?: boolean } = {}): Promise<boolean> {
  const value = await dialog({
    title: options.title ?? message,
    description: options.title ? message : undefined,
    actions: [
      { label: options.cancel ?? 'Cancel', value: '', variant: 'ghost' },
      { label: options.confirm ?? 'OK', value: 'yes', variant: options.danger ? 'danger' : 'primary' },
    ],
  })
  return value === 'yes'
}

/** Opens a <dialog> (an element or its id) as a modal that a click outside or Escape closes. */
export function open(target: HTMLDialogElement | string): HTMLDialogElement {
  const el = typeof target === 'string' ? (document.getElementById(target.replace(/^#/, '')) as HTMLDialogElement | null) : target
  if (!el) throw new Error(`open: no dialog ${String(target)}`)
  if (!el.hasAttribute('closedby')) el.setAttribute('closedby', 'any')
  if (!el.open) el.showModal()
  return el
}

// ---- copying ----

interface AtelierClipboard {
  atelier?: { clipboard?: { write?: (text: string) => Promise<unknown> } }
}

/** Copies text; with a button, its label says "Copied" for a moment. Resolves whether it worked. */
export async function copy(text: string, button?: Element | null): Promise<boolean> {
  const ok = await writeClipboard(text)
  if (button instanceof HTMLElement) copied(button, ok)
  else if (!ok) toast('Couldn’t copy that', { tone: 'danger' })
  return ok
}

async function writeClipboard(text: string): Promise<boolean> {
  // A pack with the clipboard permission writes through Atelier; others try the page's own ways.
  const write = (globalThis as unknown as AtelierClipboard).atelier?.clipboard?.write
  if (write) {
    try {
      await write(text)
      return true
    } catch {
      // No permission: fall through to the page's own ways.
    }
  }
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const area = h('textarea', { style: 'position:fixed;opacity:0;pointer-events:none', 'aria-hidden': 'true' })
    area.value = text
    document.body.append(area)
    area.select()
    let ok = false
    try {
      ok = document.execCommand('copy')
    } catch {
      ok = false
    }
    area.remove()
    return ok
  }
}

// The button's own content while it says "Copied", and the timer that puts it back.
const copying = new WeakMap<HTMLElement, { before: Node[]; timer: number }>()

function copied(button: HTMLElement, ok: boolean): void {
  const was = copying.get(button)
  if (was) window.clearTimeout(was.timer)
  const before = was?.before ?? [...button.childNodes]
  const iconOnly = button.classList.contains('ax-btn--icon') || !button.textContent?.trim()
  button.toggleAttribute('data-copied', ok)
  button.replaceChildren(icon(ok ? 'check' : 'x'), iconOnly ? '' : ok ? 'Copied' : 'Couldn’t copy')
  const timer = window.setTimeout(() => {
    button.replaceChildren(...before)
    button.removeAttribute('data-copied')
    copying.delete(button)
  }, 1600)
  copying.set(button, { before, timer })
}

// ---- tables ----

/**
 * Makes a table sortable by its headers: each <th> (but those with
 * data-nosort) gets a .ax-table__sort button. Clicking sorts the rows by that
 * column's cells (their data-value when set, else their text; figures as
 * numbers), then the other way. With `column`, sorts now. Fires "sort" on the
 * table with { column, direction }.
 */
export function sortTable(table: HTMLTableElement, options: { column?: number; direction?: 'ascending' | 'descending' } = {}): void {
  const heads = headCells(table)
  for (const th of heads) {
    if (th.hasAttribute('data-nosort') || th.querySelector('.ax-table__sort')) continue
    const button = h('button', { class: 'ax-table__sort', type: 'button' }, [...th.childNodes])
    th.replaceChildren(button)
    if (!th.hasAttribute('aria-sort')) th.setAttribute('aria-sort', 'none')
  }
  if (options.column !== undefined) {
    const th = heads[options.column]
    if (th) sortBy(table, th, options.direction ?? 'ascending')
  }
}

// By children rather than tHead / rows / cells, so it works on any DOM the page has.
function headCells(table: Element): Element[] {
  const row = table.querySelector('thead tr')
  return row ? [...row.children] : []
}

function sortBy(table: Element, th: Element, direction: 'ascending' | 'descending'): void {
  const column = [...(th.parentElement?.children ?? [])].indexOf(th)
  for (const body of table.querySelectorAll('tbody')) {
    if (body.closest('table') !== table) continue
    const rows = [...body.children].filter((r) => r.tagName === 'TR')
    const keys = rows.map((row) => cellKey(row.children[column]))
    const numeric = keys.every((k) => k.text === '' || !Number.isNaN(k.num))
    const order = rows.map((row, i) => ({ row, key: keys[i]!, i }))
    order.sort((a, b) => {
      const by = numeric ? (a.key.num || 0) - (b.key.num || 0) : collator.compare(a.key.text, b.key.text)
      return (direction === 'ascending' ? by : -by) || a.i - b.i
    })
    body.append(...order.map((o) => o.row))
  }
  for (const other of th.parentElement?.children ?? []) if (other !== th && other.hasAttribute('aria-sort')) other.setAttribute('aria-sort', 'none')
  th.setAttribute('aria-sort', direction)
  table.dispatchEvent(new CustomEvent('sort', { detail: { column, direction } }))
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

function cellKey(cell: Element | undefined): { text: string; num: number } {
  const text = (cell?.getAttribute('data-value') ?? cell?.textContent ?? '').trim()
  return { text, num: parseFigure(text) }
}

/** A figure in a cell ("€1,200.50", "12%", "−3", "21 days") as a number; NaN for anything else. */
export function parseFigure(text: string): number {
  const t = text.replace(/−/g, '-').trim()
  // A sign before or after a short prefix (−€30, €-30), the figure, then a short unit.
  const m = /^([+-]?)\s*[^\d\s.,+-]{0,3}\s*([+-]?)\s*(\d[\d.,\s\u00a0\u202f']*)\s*[^\d]{0,12}$/.exec(t)
  if (!m) return Number.NaN
  let digits = m[3]!.replace(/[\s\u00a0\u202f']/g, '')
  const lastDot = digits.lastIndexOf('.')
  const lastComma = digits.lastIndexOf(',')
  if (lastDot >= 0 && lastComma >= 0) {
    // The later separator is the decimal one.
    digits = lastDot > lastComma ? digits.replace(/,/g, '') : digits.replace(/\./g, '').replace(',', '.')
  } else if (lastComma >= 0) {
    // "1,200" groups thousands; "3,5" is a decimal comma.
    digits = /^\d{1,3}(,\d{3})+$/.test(digits) ? digits.replace(/,/g, '') : digits.replace(',', '.')
  } else if ((digits.match(/\./g) ?? []).length > 1) {
    digits = digits.replace(/\./g, '')
  }
  const n = Number(digits)
  return Number.isNaN(n) ? n : m[1] === '-' || m[2] === '-' ? -n : n
}

// ---- keyboard: tabs, segmented controls and menus ----

const TAB_SETS = '[role="tablist"], [role="radiogroup"], .ax-segmented'
const MENU_ITEMS = '[role^="menuitem"], .ax-menu__item, .ax-menu > button, .ax-menu > a'

function setItems(group: Element): HTMLElement[] {
  const all = group.matches('[role="tablist"]') ? group.querySelectorAll<HTMLElement>('[role="tab"]') : group.querySelectorAll<HTMLElement>('[role="radio"], .ax-segmented > button')
  return [...all].filter((el) => el.closest(TAB_SETS) === group && !isDisabled(el))
}

function isDisabled(el: Element): boolean {
  return el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true'
}

function isChosen(el: Element): boolean {
  return el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-pressed') === 'true'
}

/** One stop on Tab for a set: the chosen item (or the first) has tabindex 0, the rest -1. */
function rove(group: Element): void {
  const items = setItems(group)
  const chosen = items.find(isChosen) ?? items[0]
  for (const item of items) item.setAttribute('tabindex', item === chosen ? '0' : '-1')
}

/** Marks `item` chosen in its set and shows its tab panel. */
function choose(item: HTMLElement): void {
  const group = item.closest(TAB_SETS)
  if (!group) return
  const tabs = group.matches('[role="tablist"]')
  for (const other of setItems(group)) {
    const on = other === item
    if (tabs) other.setAttribute('aria-selected', String(on))
    else if (other.hasAttribute('aria-pressed')) other.setAttribute('aria-pressed', String(on))
    else other.setAttribute('aria-checked', String(on))
    const panel = tabs ? other.getAttribute('aria-controls') : null
    if (panel) document.getElementById(panel)?.toggleAttribute('hidden', !on)
  }
  rove(group)
}

function moveFocus(items: HTMLElement[], from: Element | null, key: string, vertical: boolean): HTMLElement | null {
  if (items.length === 0) return null
  const at = from ? items.indexOf(from as HTMLElement) : -1
  const next = vertical ? 'ArrowDown' : 'ArrowRight'
  const prev = vertical ? 'ArrowUp' : 'ArrowLeft'
  let i = at
  if (key === next) i = (at + 1) % items.length
  else if (key === prev) i = (at - 1 + items.length) % items.length
  else if (key === 'Home') i = 0
  else if (key === 'End') i = items.length - 1
  else return null
  const target = items[i] ?? null
  target?.focus()
  return target
}

function menuItems(menu: Element): HTMLElement[] {
  return [...menu.querySelectorAll<HTMLElement>(MENU_ITEMS)].filter((el) => !isDisabled(el) && el.offsetParent !== null)
}

function onKeydown(event: KeyboardEvent): void {
  const target = event.target as Element | null
  if (!target?.closest) return
  const menu = target.closest('.ax-menu, [role="menu"]')
  if (menu) {
    const items = menuItems(menu)
    if (moveFocus(items, target.closest(MENU_ITEMS), event.key, true)) return void event.preventDefault()
    if (event.key === 'Tab' && menu.matches(':popover-open')) (menu as HTMLElement).hidePopover()
    else if (event.key.length === 1 && /\S/.test(event.key)) {
      // Type a letter to jump to the next item that starts with it.
      const at = items.indexOf(target.closest(MENU_ITEMS) as HTMLElement)
      const rest = [...items.slice(at + 1), ...items.slice(0, at + 1)]
      rest.find((el) => el.textContent?.trim().toLowerCase().startsWith(event.key.toLowerCase()))?.focus()
    }
    return
  }
  const group = target.closest(TAB_SETS)
  if (group && target.closest('[role="tab"], [role="radio"], .ax-segmented > button')) {
    const vertical = group.getAttribute('aria-orientation') === 'vertical'
    const moved = moveFocus(setItems(group), target, event.key, vertical) ?? (group.matches('[role="radiogroup"], .ax-segmented') ? moveFocus(setItems(group), target, event.key, !vertical) : null)
    if (moved) {
      event.preventDefault()
      // Arrow keys choose as they move, the way native tabs and radios do.
      moved.click()
    }
    return
  }
  if (event.key === 'Escape') {
    const shell = document.querySelector('.ax-shell[data-nav-open]')
    if (shell) navOpen(shell, false)
  }
}

// ---- clicks ----

function onClick(event: MouseEvent): void {
  const target = event.target as Element | null
  if (!target?.closest) return

  const sort = target.closest<HTMLButtonElement>('.ax-table__sort')
  const th = sort?.closest('th')
  const table = th?.closest('table')
  if (th && table) {
    sortBy(table, th, th.getAttribute('aria-sort') === 'ascending' ? 'descending' : 'ascending')
    return
  }

  const item = target.closest<HTMLElement>('[role="tab"], [role="radio"], .ax-segmented > button[aria-pressed]')
  if (item && item.closest(TAB_SETS) && !isDisabled(item)) choose(item)

  const copier = target.closest<HTMLElement>('[data-copy], [data-copy-from]')
  if (copier) {
    const from = copier.getAttribute('data-copy-from')
    const source = from ? document.querySelector(from) : null
    const text = copier.getAttribute('data-copy') ?? (source instanceof HTMLInputElement || source instanceof HTMLTextAreaElement ? source.value : (source?.textContent ?? ''))
    void copy(text, copier)
  }

  // A popover opens under the button that opened it (CSS anchor positioning).
  const invoker = target.closest<HTMLElement>('[popovertarget]')
  if (invoker) anchorTo(invoker, document.getElementById(invoker.getAttribute('popovertarget') ?? ''))

  // Choosing a menu item closes the menu (checkbox items stay open).
  const menuItem = target.closest<HTMLElement>(MENU_ITEMS)
  const menu = menuItem?.closest<HTMLElement>('[popover]')
  if (menuItem && menu && !isDisabled(menuItem) && !/checkbox|radio/.test(menuItem.getAttribute('role') ?? '') && menu.matches(':popover-open')) menu.hidePopover()

  // The phone sidebar: the menu button opens it; a click outside or on a destination closes it.
  const toggle = target.closest('.ax-shell__menu')
  const shell = target.closest('.ax-shell') ?? document.querySelector('.ax-shell')
  if (toggle && shell) navOpen(shell, !shell.hasAttribute('data-nav-open'))
  else if (shell?.hasAttribute('data-nav-open') && (target === shell || target.closest('.ax-nav__item'))) navOpen(shell, false)
}

function navOpen(shell: Element, on: boolean): void {
  shell.toggleAttribute('data-nav-open', on)
  for (const b of shell.querySelectorAll('.ax-shell__menu')) b.setAttribute('aria-expanded', String(on))
  if (on) shell.querySelector<HTMLElement>('.ax-sidebar [aria-current], .ax-sidebar .ax-nav__item')?.focus()
}

let anchors = 0
function anchorTo(anchor: HTMLElement, floating: HTMLElement | null): void {
  if (!floating) return
  const name = anchor.style.getPropertyValue('anchor-name') || `--ax-anchor-${++anchors}`
  anchor.style.setProperty('anchor-name', name)
  floating.style.setProperty('position-anchor', name)
}

/** A menu opens with its first item focused, so arrow keys work at once. */
function onToggle(event: Event): void {
  const el = event.target as HTMLElement | null
  if (!el?.matches?.('.ax-menu, [role="menu"]') || (event as ToggleEvent).newState !== 'open') return
  const first = menuItems(el)[0]
  if (first) requestAnimationFrame(() => first.focus())
}

// ---- tooltips ----

let tip: HTMLElement | null = null
let tipFor: HTMLElement | null = null
let tipTimer = 0
let tipShownAt = 0

function showTip(target: HTMLElement): void {
  const text = target.getAttribute('data-tooltip')
  if (!text) return
  window.clearTimeout(tipTimer)
  // Straight away when moving between controls, after a short rest otherwise.
  const delay = Date.now() - tipShownAt < 600 ? 0 : 350
  tipTimer = window.setTimeout(() => {
    if (!target.isConnected) return
    if (!tip?.isConnected) {
      tip = h('div', { class: 'ax-tooltip', popover: 'manual', role: 'tooltip', id: 'ax-tooltip' })
      document.body.append(tip)
    }
    if (tipFor && tipFor !== target) tipFor.style.removeProperty('anchor-name')
    tipFor = target
    tip.textContent = text
    target.style.setProperty('anchor-name', '--ax-tooltip')
    tip.style.setProperty('position-anchor', '--ax-tooltip')
    target.setAttribute('aria-describedby', 'ax-tooltip')
    raise(tip)
    tipShownAt = Date.now()
  }, delay)
}

function hideTip(): void {
  window.clearTimeout(tipTimer)
  if (tip?.matches(':popover-open')) {
    tip.hidePopover()
    tipShownAt = Date.now()
  }
  if (tipFor) {
    tipFor.style.removeProperty('anchor-name')
    if (tipFor.getAttribute('aria-describedby') === 'ax-tooltip') tipFor.removeAttribute('aria-describedby')
  }
  tipFor = null
}

// ---- sliders and drop zones ----

function rangeFill(input: HTMLInputElement): void {
  const min = Number(input.getAttribute('min') || 0)
  const max = Number(input.getAttribute('max') || 100)
  const pct = max > min ? ((Number(input.value) - min) / (max - min)) * 100 : 0
  input.style.setProperty('--ax-range-fill', `${Math.max(0, Math.min(100, pct))}%`)
}

function onDrag(event: DragEvent): void {
  const zone = (event.target as Element | null)?.closest?.('.ax-dropzone')
  if (!zone) return
  if (event.type === 'dragover' || event.type === 'dragenter') {
    event.preventDefault()
    zone.setAttribute('data-dragover', '')
  } else if (event.type === 'dragleave') {
    if (!(event.relatedTarget instanceof Node && zone.contains(event.relatedTarget))) zone.removeAttribute('data-dragover')
  } else if (event.type === 'drop') {
    zone.removeAttribute('data-dragover')
    // A file input in the zone takes the files itself; otherwise keep the page from opening them.
    if (!(event.target instanceof HTMLInputElement && event.target.type === 'file')) event.preventDefault()
  }
}

// ---- upgrading what's on the page, now and later ----

/** Brings what's in `root` up to date: icons, roving focus, slider fills, tooltip labels. ui.js runs it on its own. */
export function upgrade(root: ParentNode = document): void {
  fillIcons(root)
  const within = <E extends Element>(selector: string): E[] => [...(root instanceof Element && root.matches(selector) ? [root as E] : []), ...root.querySelectorAll<E>(selector)]
  for (const group of within(TAB_SETS)) rove(group)
  for (const input of within<HTMLInputElement>('input[type="range"]')) rangeFill(input)
  // A control that only has a tooltip is named by it.
  for (const el of within('[data-tooltip]')) if (!el.hasAttribute('aria-label') && !el.textContent?.trim()) el.setAttribute('aria-label', el.getAttribute('data-tooltip') ?? '')
  for (const table of within<HTMLTableElement>('table[data-sortable]')) sortTable(table)
}

function reducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}

let uid = 0
let started = false

/** Starts the page-wide behaviour; ui.js calls it when imported, and again is harmless. */
export function start(): void {
  if (started || typeof document === 'undefined') return
  started = true
  document.addEventListener('keydown', onKeydown)
  document.addEventListener('click', onClick)
  // Capture: toggle doesn't bubble.
  document.addEventListener('toggle', onToggle, true)
  document.addEventListener('input', (e) => {
    if (e.target instanceof HTMLInputElement && e.target.type === 'range') rangeFill(e.target)
  })
  for (const type of ['dragenter', 'dragover', 'dragleave', 'drop']) document.addEventListener(type, onDrag as EventListener)
  document.addEventListener('pointerover', (e) => {
    const t = (e.target as Element | null)?.closest?.<HTMLElement>('[data-tooltip]')
    if (t && t !== tipFor) showTip(t)
    else if (!t) hideTip()
  })
  document.addEventListener('focusin', (e) => {
    const t = (e.target as Element | null)?.closest?.<HTMLElement>('[data-tooltip]')
    if (t && (e.target as Element).matches(':focus-visible')) showTip(t)
  })
  document.addEventListener('focusout', hideTip)
  document.addEventListener('pointerdown', hideTip)
  document.addEventListener('scroll', hideTip, true)
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hideTip()
  })
  const run = (): void => upgrade(document)
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run, { once: true })
  else run()
  // What a script adds later is upgraded too, in one pass per task.
  let pending: Set<Element> | null = null
  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'attributes') {
        // A chosen tab or radio changed: its set's tab stop follows; a new data-icon is drawn.
        const el = r.target as Element
        if (r.attributeName === 'data-icon') (pending ??= new Set()).add(el)
        else {
          const group = el.closest?.(TAB_SETS)
          if (group) rove(group)
        }
        continue
      }
      for (const n of r.addedNodes) if (n instanceof Element) (pending ??= new Set()).add(n)
    }
    if (!pending) return
    const batch = pending
    pending = null
    for (const el of batch) if (el.isConnected) upgrade(el)
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-icon', 'aria-selected', 'aria-checked', 'aria-pressed'] })
}

start()
