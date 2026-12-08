/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The data table every result in the pack is shown in: sort by a column,
// search the text, narrow by number ranges and choices, pick rows for an
// action, and export what's shown as CSV or JSON. Long results show 100 rows
// at a time, so a 10,000-row crawl stays quick.
//
//   const table = dataTable({
//     columns: [{ key: 'keyword', label: t('Keyword') }, { key: 'volume', label: t('Volume'), num: true }],
//     rows, selectable: true, filters: [{ key: 'volume', type: 'range' }], name: 'keywords',
//     actions: [{ label: t('Save'), run: (selected) => … }],
//   })
//   parent.append(table.node); table.setRows(next)
//
// A column: { key, label, num?, value?(row), render?(row), csv?(row), sortable?, hidden?, width?, title? }.
// value() is what sorts, filters and exports (default row[key]); render() is what shows.
import { formatNumber, plural, t } from './i18n.js'
import { button, debounce, h, icon, toast } from './ui.js'

const PAGE = 100

/** A cell's text in a CSV: quoted when needed, and never a spreadsheet formula. */
function csvCell(value) {
  if (value === null || value === undefined) return ''
  let text = typeof value === 'object' ? JSON.stringify(value) : String(value)
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** Rows as CSV text with a header line. */
export function toCsv(columns, rows) {
  const cols = columns.filter((c) => c.export !== false)
  const lines = [cols.map((c) => csvCell(c.label)).join(',')]
  for (const row of rows) lines.push(cols.map((c) => csvCell(c.csv ? c.csv(row) : c.value ? c.value(row) : row[c.key])).join(','))
  return lines.join('\r\n')
}

/** Saves text as a file where the person says (atelier.files.save). */
export async function saveFile(name, text) {
  const files = globalThis.atelier?.files
  if (!files?.save) {
    toast(t('Saving isn’t available here.'), 'danger')
    return false
  }
  const saved = await files.save(name, text)
  if (saved?.saved) toast(t('Saved {name}.', { name: saved.name ?? name }), 'success')
  return Boolean(saved?.saved)
}

const valueOf = (col, row) => (col.value ? col.value(row) : row[col.key])

function compare(a, b) {
  const an = a === null || a === undefined || a === ''
  const bn = b === null || b === undefined || b === ''
  if (an || bn) return an && bn ? 0 : an ? 1 : -1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' })
}

export function dataTable({ columns, rows = [], selectable = false, filters = [], search = true, name = 'export', actions = [], empty = t('No results'), sort = null, rowKey = (r, i) => r.id ?? r.key ?? i, onRow = null, compact = false, toolbar = [] }) {
  const state = {
    rows,
    sort: sort ?? null,
    query: '',
    ranges: {},
    choices: {},
    shown: PAGE,
    selected: new Set(),
    view: [],
  }
  const visible = () => columns.filter((c) => !c.hidden)

  const tbody = h('tbody')
  const thead = h('thead')
  const count = h('span.seo-table__count.ax-small')
  const more = button(t('Show more'), { small: true, onclick: () => {
    state.shown += PAGE
    draw()
  } })
  const selectedBar = h('div.seo-table__selected', { hidden: true })
  const filterBar = h('div.seo-table__filters')

  const apply = () => {
    const q = state.query.trim().toLowerCase()
    const textCols = columns.filter((c) => c.search !== false)
    let out = state.rows.filter((row) => {
      for (const [key, [min, max]] of Object.entries(state.ranges)) {
        const col = columns.find((c) => c.key === key)
        const v = Number(valueOf(col, row))
        if (min !== '' && min !== null && !(v >= Number(min))) return false
        if (max !== '' && max !== null && !(v <= Number(max))) return false
      }
      for (const [key, set] of Object.entries(state.choices)) {
        if (set.size === 0) continue
        const col = columns.find((c) => c.key === key)
        const v = valueOf(col, row)
        const values = Array.isArray(v) ? v : [v]
        if (!values.some((x) => set.has(String(x)))) return false
      }
      if (!q) return true
      return textCols.some((c) => {
        const v = valueOf(c, row)
        return v !== null && v !== undefined && String(v).toLowerCase().includes(q)
      })
    })
    if (state.sort) {
      const col = columns.find((c) => c.key === state.sort.key)
      if (col) {
        const dir = state.sort.dir === 'desc' ? -1 : 1
        out = out.map((row, i) => ({ row, i, v: valueOf(col, row) })).sort((a, b) => {
          const c = compare(a.v, b.v)
          // Empty cells last either way; ties keep their order.
          if (a.v === null || a.v === undefined || a.v === '' || b.v === null || b.v === undefined || b.v === '') return c || a.i - b.i
          return c * dir || a.i - b.i
        }).map((x) => x.row)
      }
    }
    state.view = out
  }

  const drawHead = () => {
    const tr = h('tr')
    if (selectable) {
      const all = h('input', { type: 'checkbox', 'aria-label': t('Select all'), onchange: (e) => {
        state.selected = e.target.checked ? new Set(state.view.map(rowKey)) : new Set()
        draw()
      } })
      all.checked = state.view.length > 0 && state.view.every((r, i) => state.selected.has(rowKey(r, i)))
      tr.append(h('th.seo-table__check', all))
    }
    for (const col of visible()) {
      const sortable = col.sortable !== false
      const on = state.sort?.key === col.key
      const th = h(`th${col.num ? '.is-num' : ''}`, { scope: 'col', style: col.width ? { width: col.width } : null, title: col.title, 'aria-sort': on ? (state.sort.dir === 'desc' ? 'descending' : 'ascending') : undefined })
      if (sortable) {
        th.append(
          h('button.seo-table__sort', { type: 'button', onclick: () => {
            state.sort = on ? { key: col.key, dir: state.sort.dir === 'desc' ? 'asc' : 'desc' } : { key: col.key, dir: col.num ? 'desc' : 'asc' }
            state.shown = PAGE
            apply()
            draw()
          } }, col.label, on ? icon(state.sort.dir === 'desc' ? 'down' : 'up', 'ax-icon seo-table__arrow') : null),
        )
      } else th.append(col.label)
      tr.append(th)
    }
    thead.replaceChildren(tr)
  }

  const drawBody = () => {
    const frag = document.createDocumentFragment()
    const slice = state.view.slice(0, state.shown)
    slice.forEach((row, i) => {
      const key = rowKey(row, i)
      const tr = h(`tr${onRow ? '.is-clickable' : ''}`, onRow ? { onclick: (e) => {
        if (e.target.closest('a,button,input,label,select')) return
        onRow(row)
      } } : null)
      if (selectable) {
        tr.append(h('td.seo-table__check', h('input', { type: 'checkbox', checked: state.selected.has(key), 'aria-label': t('Select row'), onchange: (e) => {
          if (e.target.checked) state.selected.add(key)
          else state.selected.delete(key)
          drawSelected()
          drawHead()
        } })))
      }
      for (const col of visible()) {
        let content
        if (col.render) content = col.render(row)
        else {
          const v = valueOf(col, row)
          content = v === null || v === undefined || v === '' ? h('span.ax-muted', '–') : col.num && typeof v === 'number' ? formatNumber(v, { maximumFractionDigits: col.digits ?? 2 }) : String(v)
        }
        tr.append(h(`td${col.num ? '.is-num.ax-num' : ''}${col.wrap ? '.is-wrap' : ''}`, content))
      }
      frag.append(tr)
    })
    if (slice.length === 0) {
      frag.append(h('tr', h('td.seo-table__empty', { colSpan: visible().length + (selectable ? 1 : 0) }, state.rows.length === 0 ? empty : t('No rows match.'))))
    }
    tbody.replaceChildren(frag)
    more.hidden = state.view.length <= state.shown
    count.textContent = state.view.length === state.rows.length ? plural(state.rows.length, '{n} row', '{n} rows') : t('{shown} of {total} rows', { shown: formatNumber(state.view.length), total: formatNumber(state.rows.length) })
  }

  const selectedRows = () => state.rows.filter((r, i) => state.selected.has(rowKey(r, i)))

  const drawSelected = () => {
    const n = state.selected.size
    selectedBar.hidden = !selectable || n === 0
    if (selectedBar.hidden) return
    selectedBar.replaceChildren(
      h('span.ax-small', plural(n, '{n} selected', '{n} selected')),
      ...actions.map((a) => button(a.label, { small: true, primary: a.primary, icon: a.icon, onclick: async () => {
        await a.run(selectedRows())
        if (a.clear !== false) {
          state.selected.clear()
          draw()
        }
      } })),
      button(t('Clear'), { small: true, ghost: true, onclick: () => {
        state.selected.clear()
        draw()
      } }),
    )
  }

  const draw = () => {
    drawHead()
    drawBody()
    drawSelected()
  }

  // The filters: a text search, ranges and choices.
  const onQuery = debounce((value) => {
    state.query = value
    state.shown = PAGE
    apply()
    draw()
  }, 150)
  if (search) {
    filterBar.append(h('div.seo-search', icon('search', 'ax-icon seo-search__icon'), h('input.ax-input.seo-search__input', { type: 'search', placeholder: t('Filter'), 'aria-label': t('Filter'), oninput: (e) => onQuery(e.target.value) })))
  }
  for (const f of filters) {
    const col = columns.find((c) => c.key === f.key)
    const label = f.label ?? col?.label ?? f.key
    if (f.type === 'range') {
      const set = debounce(() => {
        state.ranges[f.key] = [minBox.value, maxBox.value]
        state.shown = PAGE
        apply()
        draw()
      }, 200)
      const minBox = h('input.ax-input.ax-input--num.seo-range__box', { type: 'number', placeholder: t('Min'), 'aria-label': `${label} ${t('Min')}`, oninput: set })
      const maxBox = h('input.ax-input.ax-input--num.seo-range__box', { type: 'number', placeholder: t('Max'), 'aria-label': `${label} ${t('Max')}`, oninput: set })
      filterBar.append(h('div.seo-range', h('span.ax-small', label), minBox, maxBox))
    } else if (f.type === 'choice') {
      const options = f.options ?? [...new Set(state.rows.flatMap((r) => {
        const v = valueOf(col, r)
        return Array.isArray(v) ? v : [v]
      }).filter((v) => v !== null && v !== undefined && v !== ''))].map((v) => ({ value: String(v), label: String(v) }))
      const chosen = new Set()
      state.choices[f.key] = chosen
      const group = h('div.seo-choices', { role: 'group', 'aria-label': label }, h('span.ax-small', label))
      for (const o of options) {
        group.append(h('button.seo-chip', { type: 'button', 'aria-pressed': 'false', onclick: (e) => {
          const b = e.currentTarget
          if (chosen.has(o.value)) chosen.delete(o.value)
          else chosen.add(o.value)
          b.setAttribute('aria-pressed', String(chosen.has(o.value)))
          state.shown = PAGE
          apply()
          draw()
        } }, o.label))
      }
      filterBar.append(group)
    }
  }

  const exportMenu = h('div.seo-table__export',
    button(t('Export CSV'), { small: true, ghost: true, icon: 'download', onclick: () => saveFile(`${name}.csv`, toCsv(visible(), state.view)) }),
    button(t('Export JSON'), { small: true, ghost: true, onclick: () => saveFile(`${name}.json`, JSON.stringify(state.view, null, 2)) }),
  )

  const node = h(`div.seo-table${compact ? '.seo-table--compact' : ''}`,
    h('div.seo-table__bar', filterBar, h('span.ax-spacer'), toolbar, count, exportMenu),
    selectedBar,
    h('div.seo-table__scroll', h('table.ax-table', thead, tbody)),
    h('div.seo-table__more', more),
  )

  apply()
  draw()

  return {
    node,
    /** New rows (a new search's results); keeps the sort and filters, clears what was picked. */
    setRows(next) {
      state.rows = next
      state.selected.clear()
      state.shown = PAGE
      apply()
      draw()
    },
    /** The rows shown after filters, in their order. */
    view: () => state.view,
    selected: selectedRows,
    redraw: draw,
  }
}
