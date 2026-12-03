/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The tree: JSON that isn't a table, as nodes you open and close. Only open
// nodes have their children drawn, and a node with many children shows them
// in groups (0–99, 100–199…), so even a big document opens at once. Values
// are coloured by type from Atelier's tokens (see style.css).
//
// It is an ARIA tree with one tab stop: Up and Down move, Right opens (or
// goes to the first child), Left closes (or goes to the parent), Home and
// End go to the first and last node, Enter or Space opens and closes, and
// Ctrl+C (⌘C) copies the node's value as JSON.
import { el, icon } from './ui.js'

const GROUP = 100
const TEXT_CHARS = 240
const EXPAND_ALL_MAX = 2000

export function createTree(root, { t, formatNumber, onCopy }) {
  root.setAttribute('role', 'tree')
  /** What each node shows: { value, key, level, from, to } (from and to for a group of children). */
  const info = new WeakMap()
  let current = null

  const isContainer = (v) => v !== null && typeof v === 'object'

  function primitive(value) {
    if (value === null) return el('span', 'v v--null', 'null')
    if (typeof value === 'string') {
      const shown = value.length > TEXT_CHARS ? `${value.slice(0, TEXT_CHARS)}…` : value
      return el('span', 'v v--string', JSON.stringify(shown))
    }
    return el('span', `v v--${typeof value}`, String(value))
  }

  function sizeText(value) {
    if (Array.isArray(value)) return t(value.length === 1 ? '{n} item' : '{n} items', { n: formatNumber(value.length) })
    const n = Object.keys(value).length
    return t(n === 1 ? '{n} field' : '{n} fields', { n: formatNumber(n) })
  }

  /** A node: a value with its key, or a group of a big container's children. */
  function makeNode(data) {
    const node = el('div', 'node')
    node.setAttribute('role', 'treeitem')
    node.setAttribute('aria-level', String(data.level))
    node.tabIndex = -1
    const line = el('div', 'node__line')
    line.style.setProperty('--level', String(data.level - 1))
    const twisty = el('span', 'node__twisty')
    twisty.append(icon('chevron', 'ax-icon node__chevron'))
    line.append(twisty)
    let label
    if (data.group) {
      const text = `${formatNumber(data.from)}–${formatNumber(data.to - 1)}`
      line.append(el('span', 'node__key node__key--index', text))
      label = text
    } else {
      if (data.key !== null) {
        // The colon sits in the key, so the gap between parts falls after it.
        const key = el('span', typeof data.key === 'number' ? 'node__key node__key--index' : 'node__key', String(data.key))
        key.append(el('span', 'node__punct', ':'))
        line.append(key)
      }
      if (isContainer(data.value)) {
        const empty = Array.isArray(data.value) ? data.value.length === 0 : Object.keys(data.value).length === 0
        line.append(el('span', 'node__punct', Array.isArray(data.value) ? (empty ? '[]' : '[…]') : empty ? '{}' : '{…}'), el('span', 'node__meta', sizeText(data.value)))
        label = `${data.key ?? ''} ${Array.isArray(data.value) ? t('list') : t('object')}, ${sizeText(data.value)}`.trim()
      } else {
        line.append(primitive(data.value))
        label = data.key === null ? line.lastChild.textContent : `${data.key}: ${line.lastChild.textContent}`
      }
    }
    // Its own name: without one, a tree item's name would be all of its children's text.
    node.setAttribute('aria-label', label)
    node.append(line)
    info.set(node, data)
    if (opens(data)) node.setAttribute('aria-expanded', 'false')
    else twisty.classList.add('is-leaf')
    return node
  }

  function opens(data) {
    if (data.group) return true
    if (!isContainer(data.value)) return false
    return Array.isArray(data.value) ? data.value.length > 0 : Object.keys(data.value).length > 0
  }

  /** The children of a node, as data for makeNode. */
  function childrenOf(data) {
    const value = data.value
    const keys = Array.isArray(value) ? null : Object.keys(value)
    const count = keys ? keys.length : value.length
    const from = data.group ? data.from : 0
    const to = data.group ? data.to : count
    const span = to - from
    // A big container shows its children in groups, each at most GROUP groups or items big.
    if (span > GROUP && !(data.group && data.size === 1)) {
      let size = GROUP
      while (Math.ceil(span / size) > GROUP) size *= 10
      if (data.group && size >= span) size = Math.max(1, size / 10)
      const groups = []
      for (let at = from; at < to; at += size) groups.push({ group: true, value, from: at, to: Math.min(to, at + size), size, level: data.level + 1 })
      if (groups.length > 1) return groups
    }
    const out = []
    for (let i = from; i < to; i++) out.push({ key: keys ? keys[i] : i, value: keys ? value[keys[i]] : value[i], level: data.level + 1 })
    return out
  }

  function expand(node) {
    if (node.getAttribute('aria-expanded') !== 'false') return
    const group = el('div', 'node__group')
    group.setAttribute('role', 'group')
    for (const child of childrenOf(info.get(node))) group.append(makeNode(child))
    node.append(group)
    node.setAttribute('aria-expanded', 'true')
  }

  function collapse(node) {
    if (node.getAttribute('aria-expanded') !== 'true') return
    node.querySelector(':scope > .node__group')?.remove()
    node.setAttribute('aria-expanded', 'false')
  }

  function toggle(node) {
    if (node.getAttribute('aria-expanded') === 'true') collapse(node)
    else expand(node)
  }

  function focusNode(node, move = true) {
    if (!node) return
    if (current && current !== node) current.tabIndex = -1
    current = node
    node.tabIndex = 0
    if (move) {
      node.focus({ preventScroll: true })
      node.firstChild.scrollIntoView({ block: 'nearest' })
    }
  }

  const visible = () => [...root.querySelectorAll('[role="treeitem"]')]

  root.addEventListener('keydown', (event) => {
    const node = event.target.closest('[role="treeitem"]')
    if (!node) return
    const mod = event.ctrlKey || event.metaKey
    const expanded = node.getAttribute('aria-expanded')
    let handled = true
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const list = visible()
      focusNode(list[list.indexOf(node) + (event.key === 'ArrowDown' ? 1 : -1)])
    } else if (event.key === 'ArrowRight') {
      if (expanded === 'false') expand(node)
      else if (expanded === 'true') focusNode(node.querySelector(':scope > .node__group > [role="treeitem"]'))
    } else if (event.key === 'ArrowLeft') {
      if (expanded === 'true') collapse(node)
      else focusNode(node.parentElement.closest('[role="treeitem"]'))
    } else if (event.key === 'Home') focusNode(visible()[0])
    else if (event.key === 'End') {
      const list = visible()
      focusNode(list[list.length - 1])
    } else if ((event.key === 'Enter' || event.key === ' ') && expanded) toggle(node)
    else if (mod && (event.key === 'c' || event.key === 'C') && String(getSelection() ?? '') === '') {
      const data = info.get(node)
      const value = data.group ? (Array.isArray(data.value) ? data.value.slice(data.from, data.to) : Object.fromEntries(Object.keys(data.value).slice(data.from, data.to).map((k) => [k, data.value[k]]))) : data.value
      onCopy?.(JSON.stringify(value, null, 2) ?? 'null')
    } else handled = false
    if (handled) event.preventDefault()
  })

  root.addEventListener('click', (event) => {
    const line = event.target.closest('.node__line')
    if (!line) return
    const node = line.parentElement
    focusNode(node)
    if (node.hasAttribute('aria-expanded')) toggle(node)
  })

  return {
    /** Shows a JSON value, its first level open. */
    show(value, label) {
      root.setAttribute('aria-label', label)
      const top = makeNode({ key: null, value, level: 1 })
      root.replaceChildren(top)
      current = null
      expand(top)
      focusNode(top, false)
    },
    /** Opens nodes level by level until about EXPAND_ALL_MAX are showing. */
    expandAll() {
      let level = visible()
      while (level.length > 0 && root.querySelectorAll('[role="treeitem"]').length < EXPAND_ALL_MAX) {
        const next = []
        for (const node of level) {
          if (node.getAttribute('aria-expanded') === 'false') expand(node)
          for (const child of node.querySelectorAll(':scope > .node__group > [role="treeitem"]')) next.push(child)
          if (root.querySelectorAll('[role="treeitem"]').length >= EXPAND_ALL_MAX) break
        }
        level = next
      }
    },
    /** Closes everything but the top. */
    collapseAll() {
      const top = root.firstElementChild
      if (!top) return
      for (const node of top.querySelectorAll(':scope > .node__group > [aria-expanded="true"]')) collapse(node)
      focusNode(top, document.activeElement && root.contains(document.activeElement))
    },
    focus() {
      ;(current ?? root.firstElementChild)?.focus()
    },
  }
}
