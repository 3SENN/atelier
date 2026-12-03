/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The pages as a grid of thumbnails. It is one listbox the keyboard moves
// through (arrows, Home and End; Space picks, Shift picks a run, Ctrl or ⌘
// with an arrow moves the picked pages), the mouse picks with a click,
// Shift-click and Ctrl- or ⌘-click (or the tick in a page's corner), and
// dragging puts pages somewhere else. The document itself stays in main.js:
// this draws what it is given, keeps which pages are picked, and says what the
// person did. Thumbnails are asked for only while a tile is near the screen.
import { THUMB_BOX, fitBox, gridStep, inOrder, insertionIndex, normaliseRotation, pruneSelection, selectWith } from './logic.js'
import { el, icon } from './ui.js'

const DRAG_TYPE = 'application/x-atelier-pdf-pages'
/** A page's shape before its thumbnail is drawn: A4, upright. */
const DEFAULT_SHAPE = { width: 595, height: 842 }
const ARROWS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']

/**
 * hooks: { t, onSelection(), onMove(ids, index), onCommand(name),
 * onVisible(id), onHidden(id) }. A view is { id, number, name, page (in its
 * file, from 1; null for a picture), rotate, shape ({ width, height } before
 * the thumbnail is drawn), thumb ({ url, width, height } or null) }.
 */
export function createPages(list, { scroller, marker, t, onSelection, onMove, onCommand, onVisible, onHidden }) {
  const tiles = new Map()
  let order = []
  let selected = new Set()
  let anchor = null
  let focus = null
  let dragging = null
  let dragRects = []
  let dropAt = null

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const id = Number(entry.target.dataset.id)
        if (entry.isIntersecting) onVisible(id)
        else onHidden(id)
      }
    },
    { root: scroller, rootMargin: '480px 0px' },
  )

  function makeTile(id) {
    const li = el('li', 'tile')
    li.id = `page-${id}`
    li.dataset.id = String(id)
    li.setAttribute('role', 'option')
    li.draggable = true
    const frame = el('div', 'tile__frame')
    const sheet = el('div', 'tile__sheet')
    const img = el('img', 'tile__img')
    img.alt = ''
    img.decoding = 'async'
    img.draggable = false
    img.hidden = true
    const check = el('span', 'tile__check')
    check.append(icon('check', 'tile__tick'))
    sheet.append(img, check)
    frame.append(sheet)
    const caption = el('div', 'tile__caption')
    const num = el('span', 'tile__num ax-num')
    const from = el('span', 'tile__from')
    caption.append(num, from)
    li.append(frame, caption)
    observer.observe(li)
    return { li, sheet, img, num, from }
  }

  const TURNS = { 90: 'turned right', 180: 'upside down', 270: 'turned left' }

  function paint(tile, view) {
    const turn = normaliseRotation(view.rotate)
    tile.num.textContent = String(view.number)
    tile.from.textContent = view.page ? t('{name} · p. {n}', { name: view.name, n: view.page }) : view.name
    tile.from.title = view.name
    const shape = view.thumb ?? view.shape ?? DEFAULT_SHAPE
    const sideways = turn === 90 || turn === 270
    const fit = fitBox(sideways ? shape.height : shape.width, sideways ? shape.width : shape.height, THUMB_BOX.width, THUMB_BOX.height)
    tile.sheet.style.width = `${fit.width}px`
    tile.sheet.style.height = `${fit.height}px`
    tile.img.style.width = `${sideways ? fit.height : fit.width}px`
    tile.img.style.height = `${sideways ? fit.width : fit.height}px`
    tile.img.style.transform = `translate(-50%, -50%) rotate(${turn}deg)`
    if (view.thumb && tile.img.getAttribute('src') !== view.thumb.url) tile.img.src = view.thumb.url
    tile.img.hidden = !view.thumb
    tile.sheet.classList.toggle('is-loading', !view.thumb)
    const where = view.page ? t('{name}, page {n}', { name: view.name, n: view.page }) : view.name
    tile.li.setAttribute('aria-label', [t('Page {n}', { n: view.number }), where, TURNS[turn] ? t(TURNS[turn]) : ''].filter(Boolean).join(', '))
  }

  function paintSelection() {
    for (const [id, tile] of tiles) {
      tile.li.setAttribute('aria-selected', String(selected.has(id)))
      tile.li.classList.toggle('is-focus', id === focus)
    }
    if (focus !== null) list.setAttribute('aria-activedescendant', `page-${focus}`)
    else list.removeAttribute('aria-activedescendant')
  }

  function reveal(id) {
    tiles.get(id)?.li.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  /** Changes what is picked (and where the focus is), and says so. */
  function select(next, focusId = focus, scroll = true) {
    selected = next.selected
    anchor = next.anchor
    focus = focusId
    paintSelection()
    if (scroll && focus !== null) reveal(focus)
    onSelection()
  }

  function moveFocus(id) {
    focus = id
    paintSelection()
    reveal(id)
    onSelection()
  }

  /** How many tiles fit in a row now. */
  function columns() {
    const first = list.firstElementChild
    if (!first) return 1
    let n = 0
    for (const child of list.children) {
      if (child.offsetTop !== first.offsetTop) break
      n++
    }
    return Math.max(1, n)
  }

  // ---- the mouse ----

  list.addEventListener('click', (event) => {
    const li = event.target.closest('.tile')
    if (!li) {
      if (selected.size > 0) select({ selected: new Set(), anchor: null }, focus, false)
      return
    }
    const id = Number(li.dataset.id)
    const onTick = Boolean(event.target.closest('.tile__check'))
    const toggle = onTick || event.ctrlKey || event.metaKey
    select(selectWith(order, { selected, anchor }, id, { toggle, range: event.shiftKey && !onTick }), id, false)
    list.focus({ preventScroll: true })
  })

  list.addEventListener('focus', () => {
    if (focus !== null || order.length === 0) return
    focus = inOrder(order, selected)[0] ?? order[0]
    paintSelection()
  })

  // ---- the keyboard ----

  list.addEventListener('keydown', (event) => {
    if (order.length === 0) return
    const command = event.ctrlKey || event.metaKey
    const key = event.key
    if (ARROWS.includes(key)) {
      event.preventDefault()
      if (command && !event.shiftKey && !event.altKey) {
        onCommand({ ArrowLeft: 'earlier', ArrowUp: 'earlier', ArrowRight: 'later', ArrowDown: 'later', Home: 'first', End: 'last' }[key])
        return
      }
      const at = focus === null ? -1 : order.indexOf(focus)
      const id = order[at < 0 ? 0 : gridStep(at, key, columns(), order.length)]
      if (event.shiftKey) select(selectWith(order, { selected, anchor: anchor ?? focus ?? id }, id, { range: true }), id)
      else moveFocus(id)
      return
    }
    if (key === ' ' || key === 'Enter') {
      event.preventDefault()
      if (focus === null) return moveFocus(order[0])
      const how = key === 'Enter' ? {} : event.shiftKey ? { range: true } : { toggle: true }
      select(selectWith(order, { selected, anchor }, focus, how), focus)
      return
    }
    if (command && key.toLowerCase() === 'a') {
      event.preventDefault()
      select({ selected: new Set(order), anchor: order[0] }, focus, false)
    } else if (key === 'Escape' && selected.size > 0) {
      event.preventDefault()
      select({ selected: new Set(), anchor: null }, focus, false)
    } else if (key === 'Delete' || key === 'Backspace') {
      event.preventDefault()
      onCommand('delete')
    } else if (!command && !event.altKey && key.toLowerCase() === 'r') {
      event.preventDefault()
      onCommand(event.shiftKey ? 'left' : 'right')
    }
  })

  // ---- dragging pages to another place ----

  function hideMarker() {
    marker.hidden = true
    dropAt = null
  }

  /** The line between tiles where the dragged pages would go. */
  function showMarker(index, y) {
    const before = dragRects[index]
    const after = dragRects[index - 1]
    const useBefore = Boolean(before) && (!after || Math.abs(before.top - after.top) < 1 || y >= before.top)
    const r = useBefore ? before : after
    if (!r) return hideMarker()
    const gap = parseFloat(getComputedStyle(list).columnGap) || 12
    const x = (useBefore ? r.left - gap / 2 : r.left + r.width + gap / 2) + list.offsetLeft
    marker.style.transform = `translate(${Math.round(x)}px, ${Math.round(r.top + list.offsetTop)}px)`
    marker.style.height = `${Math.round(r.height)}px`
    marker.hidden = false
  }

  function endDrag() {
    for (const id of dragging ?? []) tiles.get(id)?.li.classList.remove('is-dragging')
    dragging = null
    dragRects = []
    hideMarker()
  }

  list.addEventListener('dragstart', (event) => {
    const li = event.target.closest?.('.tile')
    if (!li) return
    const id = Number(li.dataset.id)
    if (!selected.has(id)) select({ selected: new Set([id]), anchor: id }, id, false)
    dragging = inOrder(order, selected)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData(DRAG_TYPE, dragging.join(','))
    for (const d of dragging) tiles.get(d)?.li.classList.add('is-dragging')
    const box = list.getBoundingClientRect()
    dragRects = order.map((pid) => {
      const r = tiles.get(pid).li.getBoundingClientRect()
      return { left: r.left - box.left, top: r.top - box.top, width: r.width, height: r.height }
    })
  })

  scroller.addEventListener('dragover', (event) => {
    if (!dragging) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const box = list.getBoundingClientRect()
    const y = event.clientY - box.top
    dropAt = insertionIndex(dragRects, event.clientX - box.left, y)
    showMarker(dropAt, y)
  })

  scroller.addEventListener('dragleave', (event) => {
    if (dragging && !scroller.contains(event.relatedTarget)) hideMarker()
  })

  scroller.addEventListener('drop', (event) => {
    if (!dragging) return
    event.preventDefault()
    const ids = dragging
    const index = dropAt
    endDrag()
    if (index !== null) onMove(ids, index)
  })

  list.addEventListener('dragend', endDrag)

  return {
    /** Draws the pages, in order: new tiles are made, gone ones removed, the rest moved where they belong. */
    update(views) {
      const keep = new Set(views.map((v) => v.id))
      for (const [id, tile] of tiles) {
        if (keep.has(id)) continue
        observer.unobserve(tile.li)
        tile.li.remove()
        tiles.delete(id)
      }
      let previous = null
      for (const view of views) {
        let tile = tiles.get(view.id)
        if (!tile) tiles.set(view.id, (tile = makeTile(view.id)))
        paint(tile, view)
        const expected = previous ? previous.nextSibling : list.firstChild
        if (expected !== tile.li) list.insertBefore(tile.li, expected)
        previous = tile.li
      }
      order = views.map((v) => v.id)
      selected = pruneSelection(order, selected)
      if (focus !== null && !keep.has(focus)) focus = null
      if (anchor !== null && !keep.has(anchor)) anchor = null
      paintSelection()
    },
    /** Draws one page again (its thumbnail arrived). */
    repaint(view) {
      const tile = tiles.get(view.id)
      if (tile) paint(tile, view)
    },
    /** The picked pages, in order. */
    selection: () => inOrder(order, selected),
    /** What a command works on: the picked pages, or the page with the focus when none are picked. */
    targets() {
      const picked = inOrder(order, selected)
      return picked.length > 0 ? picked : focus !== null && order.includes(focus) ? [focus] : []
    },
    focused: () => focus,
    /** Picks pages (after Undo, a move or a delete), with the focus on one of them. */
    setSelection(ids, focusId = null, scroll = true) {
      const next = new Set(ids.filter((id) => order.includes(id)))
      const target = focusId !== null && order.includes(focusId) ? focusId : (inOrder(order, next)[0] ?? null)
      select({ selected: next, anchor: inOrder(order, next)[0] ?? null }, target, scroll)
    },
    focusList: () => list.focus({ preventScroll: true }),
    /** Whether a drag over the page is pages being moved, not files coming in. */
    isMoving: (event) => [...(event.dataTransfer?.types ?? [])].includes(DRAG_TYPE),
  }
}
