/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Small pieces the rest of the page shares: making elements, the icons (in
// the kit's style: 24-unit paths drawn with the text's colour, see .ax-icon),
// and Atelier UI's segmented control wired for the mouse and the keyboard.

const SVG = 'http://www.w3.org/2000/svg'

/** The icons' paths, all on a 24 × 24 grid. */
const PATHS = {
  open: 'M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z',
  save: 'M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14',
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM20 20l-4.8-4.8',
  arrow: 'M12 19V5M6.5 10.5 12 5l5.5 5.5',
  chevron: 'm9.5 6 6 6-6 6',
  columns: 'M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5zM14.5 4v16',
  alert: 'M12 8.5v4.5M12 16.5v.01M10.3 4.6 2.8 17.5A2 2 0 0 0 4.5 20.5h15a2 2 0 0 0 1.7-3L13.7 4.6a2 2 0 0 0-3.4 0z',
  data: 'M6.5 3h7.5l5 5v11.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19.5v-15A1.5 1.5 0 0 1 6.5 3zM14 3v5h5M8.5 12h7M8.5 15.5h7M12 12v7',
  lock: 'M7 11h10a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 17 20H7a1.5 1.5 0 0 1-1.5-1.5v-6A1.5 1.5 0 0 1 7 11zM9 11V8a3 3 0 0 1 6 0v3',
  close: 'M6 6l12 12M18 6 6 18',
}

/** An element with a class and text. */
export function el(tag, className = '', text = null) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== null) node.textContent = text
  return node
}

/** An inline icon, hidden from screen readers (the control next to it carries the words). */
export function icon(name, className = 'ax-icon') {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('class', className)
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(SVG, 'path')
  path.setAttribute('d', PATHS[name] ?? '')
  svg.append(path)
  return svg
}

/** Fills every <svg data-icon="name"> in the page's own HTML. */
export function placeIcons(root = document) {
  for (const slot of root.querySelectorAll('[data-icon]')) slot.replaceWith(icon(slot.dataset.icon, slot.getAttribute('class') || 'ax-icon'))
}

/**
 * Atelier UI's segmented control (role="radiogroup" with role="radio"
 * buttons, each with data-value) as one tab stop: a click or the arrow keys
 * pick, as for radio buttons. onChange(value) runs when the person picks.
 */
export function segmented(group, onChange) {
  const buttons = () => [...group.querySelectorAll('[role="radio"]')].filter((b) => !b.hidden)
  const set = (value) => {
    for (const b of group.querySelectorAll('[role="radio"]')) {
      const on = b.dataset.value === value
      b.setAttribute('aria-checked', String(on))
      b.tabIndex = on ? 0 : -1
    }
  }
  const pick = (button) => {
    if (!button || button.getAttribute('aria-checked') === 'true') return
    set(button.dataset.value)
    button.focus()
    onChange(button.dataset.value)
  }
  group.addEventListener('click', (event) => pick(event.target.closest('[role="radio"]')))
  group.addEventListener('keydown', (event) => {
    const list = buttons()
    const at = list.indexOf(document.activeElement)
    if (at === -1) return
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      pick(event.key === 'Home' ? list[0] : list[list.length - 1])
    } else if (step) {
      event.preventDefault()
      pick(list[(at + step + list.length) % list.length])
    }
  })
  return {
    set,
    get: () => group.querySelector('[aria-checked="true"]')?.dataset.value ?? null,
  }
}

/** An error's message, for showing. */
export function errorText(err) {
  return err && err.message ? err.message : String(err)
}
