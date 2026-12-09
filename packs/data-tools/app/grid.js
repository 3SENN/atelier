/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The table: a grid that draws only the rows and columns in view (plus a few
// either side), so a file of hundreds of thousands of rows scrolls like a
// short one. Every row has the same height. The header stays at the top and
// the row numbers (the row's place in the file) on the left.
//
// It is an ARIA grid with one tab stop: focus stays on the grid, and
// aria-activedescendant names the active cell, which the arrow keys, Page
// Up/Down and Home/End move. Enter on a column's header sorts by it, and
// Ctrl+C (⌘C) copies the active cell.
import { scrollTopFor, virtualWindow } from './logic.js'
import { el, icon } from './ui.js'

export const ROW_HEIGHT = 30
const HEAD_HEIGHT = 34
const COLUMN_BUFFER = 2
const CELL_CHARS = 300

let grids = 0

export function createGrid(root, { formatNumber, typeLabel, onActive, onSort, onCopy }) {
  const idBase = `grid${++grids}`
  root.setAttribute('role', 'grid')
  root.tabIndex = 0
  const head = el('div', 'grid__head')
  head.setAttribute('role', 'rowgroup')
  const headRow = el('div', 'grid__row grid__row--head')
  headRow.setAttribute('role', 'row')
  headRow.setAttribute('aria-rowindex', '1')
  const corner = el('div', 'grid__gutter')
  corner.setAttribute('aria-hidden', 'true')
  headRow.append(corner)
  head.append(headRow)
  const body = el('div', 'grid__body')
  body.setAttribute('role', 'rowgroup')
  const none = el('p', 'grid__none')
  none.hidden = true
  root.replaceChildren(head, body, none)

  let columns = []
  let rows = []
  let view = new Uint32Array(0)
  let widths = []
  let lefts = []
  let total = 0
  let gutter = 48
  let sort = null
  let active = { row: 0, col: 0 }
  let frame = 0
  const pool = []
  const headCells = []

  // ---- drawing ----

  /** The columns in view: [first, last) with a couple either side. */
  function columnRange() {
    if (columns.length === 0) return [0, 0]
    const from = root.scrollLeft + gutter
    const to = root.scrollLeft + root.clientWidth
    let lo = 0
    let hi = columns.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (lefts[mid] + widths[mid] <= from) lo = mid + 1
      else hi = mid
    }
    let last = lo
    while (last < columns.length && lefts[last] < to) last++
    return [Math.max(0, lo - COLUMN_BUFFER), Math.min(columns.length, last + COLUMN_BUFFER)]
  }

  function viewport() {
    return Math.max(ROW_HEIGHT, root.clientHeight - HEAD_HEIGHT)
  }

  function makeRow() {
    const row = el('div', 'grid__row')
    row.setAttribute('role', 'row')
    const number = el('div', 'grid__gutter')
    number.setAttribute('aria-hidden', 'true')
    row.append(number)
    body.append(row)
    return { row, number, cells: [] }
  }

  function placeCell(cell, c) {
    cell.style.left = `${lefts[c]}px`
    cell.style.width = `${widths[c]}px`
    cell.classList.toggle('is-num', columns[c].type === 'number')
  }

  function drawHead(c0, c1) {
    while (headCells.length < c1 - c0) {
      const cell = el('div', 'grid__cell grid__cell--head')
      cell.setAttribute('role', 'columnheader')
      const name = el('span', 'grid__name')
      cell.append(name, icon('arrow', 'ax-icon grid__arrow'))
      headRow.append(cell)
      headCells.push(cell)
    }
    for (let j = 0; j < headCells.length; j++) {
      const cell = headCells[j]
      const c = c0 + j
      cell.hidden = c >= c1
      if (cell.hidden) continue
      if (cell.dataset.col !== String(c)) {
        cell.dataset.col = String(c)
        cell.dataset.row = '-1'
        cell.id = `${idBase}-h-${c}`
        cell.setAttribute('aria-colindex', String(c + 1))
        cell.firstChild.textContent = columns[c].name
        cell.title = `${columns[c].name} · ${typeLabel(columns[c].type)}`
        placeCell(cell, c)
      }
      if (sort && sort.col === c) {
        cell.setAttribute('aria-sort', sort.dir === 'desc' ? 'descending' : 'ascending')
        cell.classList.add('is-sorted')
        cell.classList.toggle('is-desc', sort.dir === 'desc')
      } else {
        cell.removeAttribute('aria-sort')
        cell.classList.remove('is-sorted', 'is-desc')
      }
      cell.classList.toggle('is-active', active.row === -1 && active.col === c)
    }
  }

  function draw() {
    frame = 0
    const win = virtualWindow({ scrollTop: root.scrollTop, viewport: viewport(), rowHeight: ROW_HEIGHT, count: view.length })
    body.style.height = `${win.height}px`
    const [c0, c1] = columnRange()
    drawHead(c0, c1)
    const needed = win.last - win.first
    while (pool.length < needed) pool.push(makeRow())
    for (let i = 0; i < pool.length; i++) {
      const item = pool[i]
      const k = win.first + i
      item.row.hidden = k >= win.last
      if (item.row.hidden) continue
      const r = view[k]
      const data = rows[r]
      item.row.style.transform = `translateY(${win.offset + k * ROW_HEIGHT}px)`
      item.row.setAttribute('aria-rowindex', String(k + 2))
      item.row.classList.toggle('is-active', k === active.row)
      item.number.textContent = formatNumber(r + 1)
      while (item.cells.length < c1 - c0) {
        const cell = el('div', 'grid__cell')
        cell.setAttribute('role', 'gridcell')
        item.row.append(cell)
        item.cells.push(cell)
      }
      for (let j = 0; j < item.cells.length; j++) {
        const cell = item.cells[j]
        const c = c0 + j
        cell.hidden = c >= c1
        if (cell.hidden) continue
        if (cell.dataset.col !== String(c)) {
          cell.dataset.col = String(c)
          cell.setAttribute('aria-colindex', String(c + 1))
          placeCell(cell, c)
        }
        cell.dataset.row = String(k)
        cell.id = `${idBase}-${k}-${c}`
        const value = data[c] ?? ''
        cell.textContent = value.length > CELL_CHARS ? `${value.slice(0, CELL_CHARS)}…` : value
        cell.classList.toggle('is-active', k === active.row && c === active.col)
      }
    }
    none.hidden = view.length > 0 || columns.length === 0
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(draw)
  }

  // ---- the active cell ----

  function activeId() {
    return active.row === -1 ? `${idBase}-h-${active.col}` : `${idBase}-${active.row}-${active.col}`
  }

  /** Scrolls so the active cell is in view, moving as little as it can. */
  function reveal() {
    if (active.row >= 0) root.scrollTop = scrollTopFor(active.row, { scrollTop: root.scrollTop, viewport: viewport(), rowHeight: ROW_HEIGHT, count: view.length })
    const left = lefts[active.col] ?? 0
    const right = left + (widths[active.col] ?? 0)
    if (left < root.scrollLeft + gutter) root.scrollLeft = left - gutter
    else if (right > root.scrollLeft + root.clientWidth) root.scrollLeft = right - root.clientWidth
  }

  function setActive(row, col, { scroll = true } = {}) {
    if (columns.length === 0) return
    const r = Math.max(-1, Math.min(row, view.length - 1))
    const c = Math.max(0, Math.min(col, columns.length - 1))
    active = { row: r, col: c }
    if (scroll) reveal()
    if (frame) cancelAnimationFrame(frame)
    draw()
    // The cell exists now that it is drawn; point the grid at it.
    if (document.getElementById(activeId())) root.setAttribute('aria-activedescendant', activeId())
    else root.removeAttribute('aria-activedescendant')
    onActive?.(active)
  }

  /** Enter or a click on a header: the page decides which way (it knows about a sort still being worked out). */
  function cycleSort(col) {
    onSort?.(col)
  }

  function activeText() {
    if (active.row === -1) return columns[active.col]?.name ?? ''
    return rows[view[active.row]]?.[active.col] ?? ''
  }

  root.addEventListener('scroll', schedule, { passive: true })
  new ResizeObserver(schedule).observe(root)

  root.addEventListener('keydown', (event) => {
    if (columns.length === 0) return
    const mod = event.ctrlKey || event.metaKey
    const page = Math.max(1, Math.floor(viewport() / ROW_HEIGHT) - 1)
    const last = view.length - 1
    let row = active.row
    let col = active.col
    switch (event.key) {
      case 'ArrowDown':
        row++
        break
      case 'ArrowUp':
        row--
        break
      case 'ArrowRight':
        col++
        break
      case 'ArrowLeft':
        col--
        break
      case 'PageDown':
        row = row === -1 ? Math.min(last, page - 1) : row + page
        break
      case 'PageUp':
        row = row - page
        break
      case 'Home':
        if (mod) row = view.length > 0 ? 0 : -1
        col = 0
        break
      case 'End':
        if (mod) row = last
        col = columns.length - 1
        break
      case 'Enter':
      case ' ':
        if (active.row !== -1) return
        event.preventDefault()
        cycleSort(active.col)
        return
      case 'c':
      case 'C':
        if (!mod || event.shiftKey || event.altKey) return
        // Only when nothing in the page is selected, so copying selected text still works.
        if (String(getSelection() ?? '') !== '') return
        event.preventDefault()
        onCopy?.(activeText())
        return
      default:
        return
    }
    event.preventDefault()
    setActive(row, col)
  })

  root.addEventListener('click', (event) => {
    const cell = event.target.closest('[role="gridcell"], [role="columnheader"]')
    if (!cell || !root.contains(cell)) return
    const row = Number(cell.dataset.row)
    const col = Number(cell.dataset.col)
    setActive(row, col, { scroll: row !== -1 })
    if (row === -1) cycleSort(col)
  })

  root.addEventListener('focus', () => {
    // Coming back to the grid lands where you left it.
    if (columns.length > 0) setActive(active.row, active.col, { scroll: false })
  })

  return {
    /** New data: { columns, rows, widths }. Scrolls back to the top. */
    setData(next) {
      columns = next.columns
      rows = next.rows
      widths = next.widths
      gutter = Math.max(44, String(rows.length).length * 8 + 22)
      lefts = new Array(columns.length)
      let x = gutter
      for (let c = 0; c < columns.length; c++) {
        lefts[c] = x
        x += widths[c]
      }
      total = x
      root.style.setProperty('--gutter', `${gutter}px`)
      head.style.width = `${total}px`
      body.style.width = `${total}px`
      root.setAttribute('aria-colcount', String(columns.length))
      for (const cell of root.querySelectorAll('[data-col]')) delete cell.dataset.col
      sort = null
      active = { row: 0, col: 0 }
      root.removeAttribute('aria-activedescendant')
      root.scrollTop = 0
      root.scrollLeft = 0
    },
    /** The rows to show, in order (indices into the rows). */
    setView(order) {
      view = order
      root.setAttribute('aria-rowcount', String(view.length + 1))
      // A new order or filter starts at the top. Someone sorting from a header stays on it, so Enter sorts the other way.
      if (active.row !== -1 || document.activeElement !== root) active = { row: view.length > 0 ? 0 : -1, col: active.col }
      root.scrollTop = 0
      if (frame) cancelAnimationFrame(frame)
      draw()
      if (document.activeElement === root) setActive(active.row, active.col, { scroll: false })
      else onActive?.(active)
    },
    /** Shows a column as sorted: { col, dir } or null. */
    setSort(next) {
      sort = next
      schedule()
    },
    /** What to say when no row is shown. */
    setEmptyText(text) {
      none.textContent = text
    },
    /** Puts the active cell in a column (from the column list) and the focus on the grid. */
    focusColumn(col) {
      setActive(active.row, col)
      root.focus({ preventScroll: true })
    },
    active: () => active,
    activeText,
  }
}
