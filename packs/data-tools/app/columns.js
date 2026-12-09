/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The column list beside the table: each column's type and what's in it
// (filled, empty and unique cells; for numbers the smallest, largest,
// average and sum; for dates the earliest and latest). The stats are worked
// out once, from every row, when the file is read. A column's name jumps to
// it in the table.
import { el } from './ui.js'

/** At most this many columns are listed; a wider file says how many more it has. */
const LISTED = 400

export function renderColumns(list, columns, { t, formatNumber, formatValue, typeLabel, onPick }) {
  const items = []
  for (let c = 0; c < Math.min(columns.length, LISTED); c++) {
    const column = columns[c]
    const s = column.stats
    const item = el('li', 'col')
    item.dataset.col = String(c)
    const name = el('button', 'col__name')
    name.type = 'button'
    name.append(el('span', 'col__label', column.name), el('span', `ax-badge col__type col__type--${column.type}`, typeLabel(column.type)))
    name.addEventListener('click', () => onPick(c))
    const pairs = el('dl', 'ax-pairs col__stats')
    const pair = (label, value) => {
      const row = el('div')
      row.append(el('dt', '', label), el('dd', '', value))
      pairs.append(row)
    }
    pair(t('Filled'), formatNumber(s.count))
    pair(t('Empty'), formatNumber(s.empty))
    pair(t('Unique'), s.uniqueCapped ? `${formatNumber(s.unique)}+` : formatNumber(s.unique))
    if (column.type === 'number' && s.min !== undefined) {
      pair(t('Smallest'), formatValue(s.min))
      pair(t('Largest'), formatValue(s.max))
      pair(t('Average'), formatValue(s.mean))
      pair(t('Sum'), formatValue(s.sum))
    } else if (column.type === 'date' && s.min !== undefined) {
      pair(t('Earliest'), s.min)
      pair(t('Latest'), s.max)
    } else if (column.type === 'boolean') {
      pair(t('True'), formatNumber(s.trues))
      pair(t('False'), formatNumber(s.falses))
    }
    item.append(name, pairs)
    items.push(item)
  }
  if (columns.length > LISTED) items.push(el('li', 'col col--more ax-muted ax-small', t('And {n} more columns.', { n: formatNumber(columns.length - LISTED) })))
  list.replaceChildren(...items)
}

/** Marks the column the table's active cell is in, and brings it into view in the list. */
export function markColumn(list, col) {
  for (const item of list.querySelectorAll('.col[aria-current]')) item.removeAttribute('aria-current')
  const item = list.querySelector(`.col[data-col="${col}"]`)
  if (!item) return
  item.setAttribute('aria-current', 'true')
  item.scrollIntoView({ block: 'nearest' })
}
