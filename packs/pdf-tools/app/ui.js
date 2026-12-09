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
  add: 'M12 5v14M5 12h14',
  save: 'M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14',
  left: 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5',
  right: 'M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8M21 3v5h-5',
  earlier: 'M19 12H5M11 6l-6 6 6 6',
  later: 'M5 12h14M13 6l6 6-6 6',
  delete: 'M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3',
  close: 'M6 6l12 12M18 6 6 18',
  check: 'm6 12.5 4 4 8-9',
  undo: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  lock: 'M7 11h10a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 17 20H7a1.5 1.5 0 0 1-1.5-1.5v-6A1.5 1.5 0 0 1 7 11zM9 11V8a3 3 0 0 1 6 0v3',
  pages: 'M9 3h7l4 4v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM16 3v4h4M4 7.5V19a2 2 0 0 0 2 2h9',
  extract: 'M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8zM14 3v5h5M12 11v6M9.5 14.5 12 17l2.5-2.5',
  split: 'M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12',
  picture: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM21 15l-5-5L5 21',
  alert: 'M12 8.5v4.5M12 16.5v.01M10.3 4.6 2.8 17.5A2 2 0 0 0 4.5 20.5h15a2 2 0 0 0 1.7-3L13.7 4.6a2 2 0 0 0-3.4 0z',
}

/** An element with a class and text. */
export function el(tag, className = '', text = null) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== null) node.textContent = text
  return node
}

/** An inline icon, hidden from screen readers (the control it is in carries the words). */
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
 * pick, as with radio buttons. onChange(value) runs when the person picks.
 */
export function segmented(group, onChange) {
  const buttons = () => [...group.querySelectorAll('[role="radio"]')].filter((b) => !b.hidden && !b.disabled)
  const set = (value) => {
    for (const b of group.querySelectorAll('[role="radio"]')) {
      const on = b.dataset.value === value
      b.setAttribute('aria-checked', String(on))
      b.tabIndex = on ? 0 : -1
    }
  }
  const pick = (button) => {
    if (!button || button.disabled || button.getAttribute('aria-checked') === 'true') return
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
  return { set }
}

/** An error's message, for showing. */
export function errorText(err) {
  return err && err.message ? err.message : String(err)
}

/** Whether a key event is the platform's command key (⌘ on a Mac, Ctrl elsewhere). */
export const isMac = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform || globalThis.navigator?.userAgent || '')
export const commandKey = (event) => (isMac ? event.metaKey : event.ctrlKey)
