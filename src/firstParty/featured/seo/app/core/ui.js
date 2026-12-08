/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The pieces every page of the pack is built from, on Atelier UI
// (/__atelier/kit/1/atelier-kit/ui.css): h() for elements, the icons, a
// toast, dialogs (a cost check before anything that spends credits), tabs,
// a segmented control, empty and error states, and form fields. Nothing here
// knows about SEO.
import { formatMoney, t } from './i18n.js'

const SVG = 'http://www.w3.org/2000/svg'

/**
 * An element: h('button.ax-btn.ax-btn--primary', { onclick, title }, 'Text', child…).
 * The first argument is a tag with .classes and #id; props set properties
 * (on* listeners, dataset, style objects, aria-* and other attributes);
 * children are nodes, text, numbers, arrays, or null/false to skip.
 */
export function h(spec, props, ...children) {
  const [tagAndId, ...classes] = spec.split('.')
  const [tag, id] = tagAndId.split('#')
  const node = document.createElement(tag || 'div')
  if (id) node.id = id
  if (classes.length) node.className = classes.join(' ')
  if (props && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) {
    children.unshift(props)
    props = null
  }
  if (props) setProps(node, props)
  append(node, children)
  return node
}

function setProps(node, props) {
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue
    if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value)
    else if (key === 'class') node.className = [node.className, value].filter(Boolean).join(' ')
    else if (key === 'dataset') Object.assign(node.dataset, value)
    else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value)
    else if (key.startsWith('aria-') || key.startsWith('data-') || key === 'role' || key === 'for' || key === 'list' || key === 'viewBox') node.setAttribute(key, value === true ? 'true' : String(value))
    else if (key in node) node[key] = value
    else node.setAttribute(key, value === true ? '' : String(value))
  }
}

/** Appends children: nodes, text, numbers, arrays; null, undefined and false are skipped. */
export function append(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue
    node.append(child instanceof Node ? child : String(child))
  }
  return node
}

/** Empties a node and fills it again. */
export function replace(node, ...children) {
  node.replaceChildren()
  return append(node, children)
}

/** Icon paths on a 24 × 24 grid, drawn with the text's colour (.ax-icon). */
const PATHS = {
  home: 'M4 11.5 12 4.5l8 7M6 10v9.5h4.5V15h3v4.5H18V10',
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM20 20l-4.8-4.8',
  bookmark: 'M7 4h10a1 1 0 0 1 1 1v15l-6-4-6 4V5a1 1 0 0 1 1-1z',
  chart: 'M4 20h16M7 16v-4M11 16V8M15 16v-6M19 16V5',
  trend: 'M3.5 17 9 11.5l4 4 7.5-7.5M15 8h5.5v5.5',
  pin: 'M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  google: 'M20 12.2c0-.6-.1-1.2-.2-1.7H12v3.3h4.5a3.9 3.9 0 0 1-1.7 2.5v2.1h2.7c1.6-1.5 2.5-3.6 2.5-6.2zM12 20.5c2.3 0 4.2-.8 5.5-2.1l-2.7-2.1c-.7.5-1.7.8-2.8.8a4.9 4.9 0 0 1-4.6-3.4H4.6v2.2A8.5 8.5 0 0 0 12 20.5zM7.4 13.7a5 5 0 0 1 0-3.4V8.1H4.6a8.5 8.5 0 0 0 0 7.8zM12 6.9c1.2 0 2.3.4 3.2 1.2l2.4-2.4A8.5 8.5 0 0 0 4.6 8.1l2.8 2.2A4.9 4.9 0 0 1 12 6.9z',
  globe: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM3.5 12h17M12 3.5c2.3 2.3 3.4 5.2 3.4 8.5s-1.1 6.2-3.4 8.5c-2.3-2.3-3.4-5.2-3.4-8.5S9.7 5.8 12 3.5z',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  audit: 'M9 4h6l1 2h2.5A1.5 1.5 0 0 1 20 7.5v11a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H8zM8.5 13l2.5 2.5 4.5-5',
  sparkle: 'M12 3.5l1.8 4.7 4.7 1.8-4.7 1.8L12 16.5l-1.8-4.7L5.5 10l4.7-1.8zM18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z',
  chat: 'M5 5h14a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 17h-8l-4.5 3.5V17H5a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 5 5z',
  report: 'M6.5 3h7.5l5 5v11.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19.5v-15A1.5 1.5 0 0 1 6.5 3zM14 3v5h5M8.5 13h7M8.5 16.5h5',
  book: 'M5 4.5h5.5a2 2 0 0 1 2 2V20a1.5 1.5 0 0 0-1.5-1.5H5zM19 4.5h-5.5a2 2 0 0 0-2 2V20a1.5 1.5 0 0 1 1.5-1.5h6z',
  gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19.4 13.5l1.6 1.2-1.6 2.8-1.9-.7a7 7 0 0 1-1.8 1l-.3 2.2h-3.2l-.3-2.2a7 7 0 0 1-1.8-1l-1.9.7-1.6-2.8 1.6-1.2a7 7 0 0 1 0-3L4.6 9.3l1.6-2.8 1.9.7a7 7 0 0 1 1.8-1l.3-2.2h3.2l.3 2.2a7 7 0 0 1 1.8 1l1.9-.7 1.6 2.8-1.6 1.2a7 7 0 0 1 0 3z',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M18 6 6 18',
  check: 'm5 12.5 4.5 4.5L19 7.5',
  chevron: 'm9.5 6 6 6-6 6',
  down: 'm6 9.5 6 6 6-6',
  up: 'm6 14.5 6-6 6 6',
  arrowUp: 'M12 19V5M6.5 10.5 12 5l5.5 5.5',
  arrowDown: 'M12 5v14M6.5 13.5 12 19l5.5-5.5',
  external: 'M14 4h6v6M20 4l-9 9M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10',
  download: 'M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14',
  copy: 'M8.5 8.5h10v11h-10zM15.5 8.5V5a1 1 0 0 0-1-1h-9a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3',
  trash: 'M5 7h14M10 4h4M7 7l1 12.5a1.5 1.5 0 0 0 1.5 1.5h5a1.5 1.5 0 0 0 1.5-1.5L17 7',
  alert: 'M12 8.5v4.5M12 16.5v.01M10.3 4.6 2.8 17.5A2 2 0 0 0 4.5 20.5h15a2 2 0 0 0 1.7-3L13.7 4.6a2 2 0 0 0-3.4 0z',
  info: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 11v5.5M12 7.5v.01',
  key: 'M14.5 4a5.5 5.5 0 0 0-5.2 7.3L4 16.5V20h3.5v-2h2v-2h2l1.2-1.3A5.5 5.5 0 1 0 14.5 4zM16 8v.01',
  clock: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5V12l3 2',
  play: 'M8 5.5v13l10-6.5z',
  pause: 'M8 5h3v14H8zM13 5h3v14h-3z',
  star: 'M12 4l2.4 5 5.4.6-4 3.7 1.1 5.4L12 16l-4.9 2.7 1.1-5.4-4-3.7 5.4-.6z',
  users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20a6 6 0 0 1 12 0M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14.5a6 6 0 0 1 3 5.5',
  map: 'M9 4.5 3.5 6.5v13L9 17.5l6 2 5.5-2v-13L15 6.5zM9 4.5v13M15 6.5v13',
  bolt: 'M13 3 5 13.5h6L10 21l8-10.5h-6z',
  dots: 'M5 12h.01M12 12h.01M19 12h.01',
  filter: 'M4 5h16l-6 7.5V19l-4 1.5v-8z',
  columns: 'M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5zM14.5 4v16',
  lock: 'M7 11h10a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 17 20H7a1.5 1.5 0 0 1-1.5-1.5v-6A1.5 1.5 0 0 1 7 11zM9 11V8a3 3 0 0 1 6 0v3',
  wallet: 'M4 7.5A2.5 2.5 0 0 1 6.5 5H18v3M4 7.5v10A2.5 2.5 0 0 0 6.5 20H20V8H6.5A2.5 2.5 0 0 1 4 7.5zM16 14h.01',
  bolt2: 'M12 3.5v4M12 16.5v4M3.5 12h4M16.5 12h4',
}

/** An inline icon, hidden from screen readers (the control next to it carries the words). */
export function icon(name, className = 'ax-icon') {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('class', className)
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(SVG, 'path')
  path.setAttribute('d', PATHS[name] ?? PATHS.info)
  svg.append(path)
  return svg
}

/** A button: button('Save', { primary: true, icon: 'check', onclick }). */
export function button(label, { primary, danger, ghost, small, icon: name, title, onclick, disabled, type = 'button' } = {}) {
  const cls = ['ax-btn', primary && 'ax-btn--primary', danger && 'ax-btn--danger', ghost && 'ax-btn--ghost', small && 'ax-btn--sm', !label && 'ax-btn--icon'].filter(Boolean).join('.')
  return h(`button.${cls}`, { type, title: title ?? (label ? undefined : undefined), 'aria-label': !label ? title : undefined, onclick, disabled }, name ? icon(name) : null, label ? h('span', label) : null)
}

/** A badge: badge('Critical', 'danger'). Tones: success, warning, danger, accent. */
export function badge(text, tone) {
  return h(`span.ax-badge${tone ? `.ax-badge--${tone}` : ''}`, text)
}

/** A notice box: notice('text', 'warning'). */
export function notice(content, tone) {
  return h(`div.ax-notice${tone ? `.ax-notice--${tone}` : ''}`, { role: tone === 'danger' ? 'alert' : 'status' }, content)
}

/** An error's message, for showing. */
export function errorText(err) {
  return err && err.message ? err.message : String(err)
}

/** An empty state: empty('search', 'No keywords yet', 'Search for a topic to start.', action). */
export function empty(iconName, title, text, ...actions) {
  return h('section.ax-empty.seo-empty', icon(iconName), h('h2.ax-empty__title', title), text ? h('p', text) : null, actions.length ? h('div.ax-cluster', actions) : null)
}

/** A loading line with a spinner. */
export function loading(text = t('Loading…')) {
  return h('div.seo-loading', { role: 'status' }, h('span.seo-spinner', { 'aria-hidden': 'true' }), h('span', text))
}

/** An error state with Retry. */
export function failure(err, retry) {
  return notice([h('strong', t('Something went wrong')), ' ', errorText(err), retry ? h('div.seo-gap-top', button(t('Retry'), { small: true, onclick: retry })) : null], 'danger')
}

let toastTimer = 0
/** A short message at the bottom of the page, also said aloud. */
export function toast(text, tone) {
  let box = document.getElementById('seo-toast')
  if (!box) {
    box = h('div#seo-toast.seo-toast', { role: 'status', 'aria-live': 'polite' })
    document.body.append(box)
  }
  box.className = `seo-toast${tone ? ` seo-toast--${tone}` : ''}`
  box.textContent = text
  box.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (box.hidden = true), 5000)
}

/**
 * A modal dialog: dialog({ title, body, actions: [{ label, primary, danger, value }], wide }).
 * Resolves with the pressed action's value, or null when closed.
 * body may be a function (close) => node, to close from inside.
 */
export function dialog({ title, body, actions = [{ label: t('Close'), value: null }], wide = false }) {
  return new Promise((resolve) => {
    const d = h(`dialog.ax-dialog.seo-dialog${wide ? '.seo-dialog--wide' : ''}`, { 'aria-label': title })
    let result = null
    const close = (value) => {
      result = value
      d.close()
    }
    d.append(
      h('header.seo-dialog__head', h('h2.ax-title', title), button('', { ghost: true, icon: 'close', title: t('Close'), onclick: () => close(null) })),
      h('div.seo-dialog__body', typeof body === 'function' ? body(close) : body),
      actions.length ? h('div.ax-dialog__actions', actions.map((a) => button(a.label, { primary: a.primary, danger: a.danger, onclick: () => close(a.value ?? a.label) }))) : '', // Not null: d.append() would show it as text.
    )
    d.addEventListener('close', () => {
      d.remove()
      resolve(result)
    })
    document.body.append(d)
    d.showModal()
  })
}

/** Asks before something that can't be undone: resolves true when confirmed. */
export async function confirm(title, text, { label = t('Delete'), danger = true } = {}) {
  const answer = await dialog({ title, body: h('p', text), actions: [{ label: t('Cancel'), value: false }, { label, danger, primary: !danger, value: true }] })
  return answer === true
}

/**
 * Asks before spending DataForSEO credits: what it does and what it costs at
 * most. Skipped (true) when the person turned the check off for amounts below
 * their limit (Settings › Spending), so small lookups stay quick.
 */
export async function confirmCost(what, maxUsd, { always = false } = {}) {
  const limit = Number(globalThis.localStorage?.getItem('seo:askAbove') ?? '0.05')
  if (!always && maxUsd <= limit) return true
  const answer = await dialog({
    title: t('Estimated cost'),
    body: h('div.ax-stack', h('p', what), h('p.seo-cost', t('At most {cost}', { cost: formatMoney(maxUsd) })), h('p.ax-hint', t('This uses DataForSEO credits.'))),
    actions: [{ label: t('Cancel'), value: false }, { label: t('Run'), primary: true, value: true }],
  })
  return answer === true
}

/**
 * Tabs: tabs([{ id, label, render(panel) }], { active, onChange }). Renders
 * each panel when first shown and keeps it, so switching back is instant.
 */
export function tabs(list, { active, onChange } = {}) {
  const bar = h('div.seo-tabs', { role: 'tablist' })
  const panels = h('div.seo-tabpanels')
  const made = new Map()
  const show = (id) => {
    for (const b of bar.children) {
      const on = b.dataset.id === id
      b.setAttribute('aria-selected', String(on))
      b.tabIndex = on ? 0 : -1
    }
    for (const p of panels.children) p.hidden = p.dataset.id !== id
    if (!made.has(id)) {
      const tab = list.find((x) => x.id === id)
      const panel = h('div.seo-tabpanel', { role: 'tabpanel', dataset: { id } })
      panels.append(panel)
      made.set(id, panel)
      tab?.render(panel)
    }
  }
  for (const tab of list) {
    bar.append(
      h('button.seo-tab', {
        type: 'button',
        role: 'tab',
        dataset: { id: tab.id },
        onclick: () => {
          show(tab.id)
          onChange?.(tab.id)
        },
      }, tab.label, tab.count !== undefined && tab.count !== null ? h('span.seo-tab__count', String(tab.count)) : null),
    )
  }
  bar.addEventListener('keydown', (e) => {
    const all = [...bar.children]
    const at = all.indexOf(document.activeElement)
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
    if (at >= 0 && step) {
      const next = all[(at + step + all.length) % all.length]
      next.focus()
      next.click()
    }
  })
  show(active ?? list[0]?.id)
  return { node: h('div.seo-tabset', bar, panels), show, panel: (id) => made.get(id) ?? null }
}

/** Atelier UI's segmented control: segmented([{ value, label }], value, onChange). */
export function segmented(options, value, onChange, label = '') {
  const group = h('div.ax-segmented', { role: 'radiogroup', 'aria-label': label || undefined })
  const set = (v) => {
    for (const b of group.children) {
      const on = b.dataset.value === v
      b.setAttribute('aria-checked', String(on))
      b.tabIndex = on ? 0 : -1
    }
  }
  for (const o of options) {
    group.append(
      h('button', {
        type: 'button',
        role: 'radio',
        dataset: { value: o.value },
        onclick: () => {
          if (group.querySelector('[aria-checked="true"]')?.dataset.value === o.value) return
          set(o.value)
          onChange(o.value)
        },
      }, o.label),
    )
  }
  set(value)
  return Object.assign(group, { setValue: set })
}

/** A labelled field around a control: field('Name', input, 'hint'). */
export function field(label, control, hint) {
  const id = control.id || `f-${Math.random().toString(36).slice(2, 9)}`
  control.id = id
  return h('div.ax-field', h('label.ax-label', { for: id }, label), control, hint ? h('p.ax-hint', hint) : null)
}

/** A text input. */
export function input({ value = '', placeholder = '', type = 'text', oninput, onchange, min, max, step, required, maxLength, list } = {}) {
  return h(`input.ax-input${type === 'number' ? '.ax-input--num' : ''}`, { type, value, placeholder, oninput, onchange, min, max, step, required, maxLength, list, autocomplete: 'off', spellcheck: false })
}

/** A select: select([{ value, label }], value, onchange). */
export function select(options, value, onchange) {
  const node = h('select.ax-select', { onchange: (e) => onchange?.(e.target.value) }, options.map((o) => h('option', { value: o.value, selected: String(o.value) === String(value) }, o.label)))
  return node
}

/** A checkbox with its label. */
export function checkbox(label, checked, onchange) {
  return h('label.ax-check', h('input', { type: 'checkbox', checked, onchange: (e) => onchange?.(e.target.checked) }), h('span', label))
}

/** A switch with its label. */
export function toggle(label, checked, onchange) {
  return h('label.ax-check.seo-switch', h('input.ax-switch', { type: 'checkbox', role: 'switch', checked, onchange: (e) => onchange?.(e.target.checked) }), h('span', label))
}

/** A text area. */
export function textarea({ value = '', placeholder = '', rows = 4, oninput } = {}) {
  return h('textarea.ax-textarea', { value, placeholder, rows, oninput, spellcheck: false })
}

/** A titled section: section('Title', 'hint', ...children). */
export function section(title, hint, ...children) {
  return h('section.ax-section.seo-section', title ? h('h2.ax-section__title', title) : null, hint ? h('p.ax-section__hint', hint) : null, children)
}

/** A card. */
export function card(...children) {
  return h('div.ax-card.seo-card', children)
}

/**
 * A row of stat tiles: stats([{ label, value, hint, delta, tone }]).
 * delta is a number (up good) or text.
 */
export function stats(items) {
  return h(
    'div.seo-stats',
    items.map((s) =>
      h(
        'div.seo-stat',
        h('div.seo-stat__label', s.label),
        h('div.seo-stat__value.ax-num', s.value ?? '–'),
        s.delta !== undefined && s.delta !== null && s.delta !== 0
          ? h(`div.seo-stat__delta.${typeof s.delta === 'number' ? (s.delta > 0 ? 'is-up' : 'is-down') : ''}`, typeof s.delta === 'number' ? `${s.delta > 0 ? '+' : ''}${s.delta}` : s.delta)
          : null,
        s.hint ? h('div.seo-stat__hint.ax-small', s.hint) : null,
      ),
    ),
  )
}

/** A page heading with actions on the right. */
export function pageHead(title, subtitle, ...actions) {
  return h('header.seo-pagehead', h('div', h('h1.seo-pagehead__title', title), subtitle ? h('p.seo-pagehead__sub', subtitle) : null), h('span.ax-spacer'), actions)
}

/** A link that opens in a normal browser tab (pack pages can't navigate). */
export function externalLink(url, text) {
  return h('a.seo-ext', { href: url, target: '_blank', rel: 'noreferrer noopener', title: url }, text ?? url)
}

const styles = new Set()
/** Loads a page's own stylesheet once: useStyle(new URL('./style.css', import.meta.url)). */
export function useStyle(url) {
  const href = String(url)
  if (styles.has(href)) return
  styles.add(href)
  document.head.append(h('link', { rel: 'stylesheet', href }))
}

/** Waits until calls stop for `ms`. */
export function debounce(fn, ms = 250) {
  let timer = 0
  return (...args) => {
    clearTimeout(timer)
    timer = setTimeout(() => fn(...args), ms)
  }
}

/** A difficulty score 0–100 as a coloured pill, like the big SEO tools draw it. */
export function difficulty(kd) {
  if (kd === null || kd === undefined) return h('span.ax-muted', '–')
  const tone = kd < 30 ? 'easy' : kd < 50 ? 'medium' : kd < 70 ? 'hard' : 'vhard'
  return h(`span.seo-kd.seo-kd--${tone}`, String(Math.round(kd)))
}

/** A search intent as a small badge. */
export function intent(value) {
  if (!value) return h('span.ax-muted', '–')
  const short = { informational: 'I', navigational: 'N', commercial: 'C', transactional: 'T' }
  const key = String(value).toLowerCase()
  return h(`span.seo-intent.seo-intent--${key}`, { title: t(key.charAt(0).toUpperCase() + key.slice(1)) }, short[key] ?? key.charAt(0).toUpperCase())
}

/** A position change: "8 → 5" with an arrow coloured by direction (lower is better). */
export function rankChange(previous, current) {
  if (current === null || current === undefined) return h('span.seo-rank.is-lost', previous ? t('lost') : '–')
  if (previous === null || previous === undefined || previous === current) return h('span.seo-rank', String(current))
  const better = current < previous
  return h(`span.seo-rank.${better ? 'is-up' : 'is-down'}`, h('span.ax-muted', `${previous} → `), String(current))
}

/** A progress bar with its label. */
export function progress(value, max = 1, label = '') {
  return h('div.seo-progress', h('progress.ax-progress', { value, max, 'aria-label': label || undefined }), label ? h('span.ax-small', label) : null)
}
