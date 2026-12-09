/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Convert and save: the open data as CSV, TSV, JSON or JSON Lines, copied
// or saved through Atelier's save dialog. A table is written in the order
// shown, and with a filter on, only the rows that match (unless the person
// says otherwise). Big tables are written a piece at a time, so the page
// stays responsive and shows how far it is. JSON read from a file is written
// from the file's own records, so nesting survives.
import { MAX_BYTES, jsonPreview, suggestName, tableChunks } from './logic.js'
import { errorText, segmented } from './ui.js'

const PREVIEW_ROWS = 20
const PREVIEW_CHARS = 4000
/** The most text Atelier's clipboard bridge takes at once. */
const CLIPBOARD_MAX = 100_000
const SAVED = 'data-tools:convert'

export function createConverter(dialog, { t, formatNumber, work, copyText, saveFile, notify }) {
  const $ = (id) => dialog.querySelector(`#${id}`)
  const options = { target: 'csv', delimiter: ',', guard: true, bom: false, layout: 'pretty', typed: true, onlyShown: true }
  try {
    Object.assign(options, JSON.parse(localStorage.getItem(SAVED) || '{}'), { target: 'csv' })
  } catch {
    // Storage may be off; the defaults do.
  }
  let ctx = null
  let busy = false
  // Every preview and every copy or save gets its own number; one that is no longer current stops.
  let seq = 0
  let previewToken = 0
  let actToken = 0

  const remember = () => {
    try {
      const { delimiter, guard, bom, layout, typed } = options
      localStorage.setItem(SAVED, JSON.stringify({ delimiter, guard, bom, layout, typed }))
    } catch {
      // Not remembered: fine.
    }
  }
  const changed = () => {
    remember()
    update()
  }

  const target = segmented($('target'), (value) => {
    options.target = value
    changed()
  })
  const layout = segmented($('layout'), (value) => {
    options.layout = value
    changed()
  })
  const bind = (id, key, read = (input) => input.checked) => {
    $(id).addEventListener('change', (event) => {
      options[key] = read(event.target)
      changed()
    })
  }
  bind('opt-delimiter', 'delimiter', (input) => input.value)
  bind('opt-guard', 'guard')
  bind('opt-bom', 'bom')
  bind('opt-typed', 'typed')
  bind('opt-shown', 'onlyShown')
  $('convert-copy').addEventListener('click', () => void act('copy'))
  $('convert-save').addEventListener('click', () => void act('save'))
  dialog.addEventListener('close', () => {
    // Anything still being written for this dialog is no longer wanted.
    previewToken = actToken = ++seq
  })

  const json = () => options.target === 'json' || options.target === 'jsonl'
  const jsonLayout = () => (options.target === 'jsonl' ? 'lines' : options.layout)

  function note(text, tone = '') {
    const out = $('convert-note')
    out.textContent = text
    out.className = `convert__note ax-small${tone ? ` convert__note--${tone}` : ''}`
  }

  /** The rows to write, in order: the ones shown when filtered (and asked), else every row in the order shown. */
  function orderFor() {
    if (ctx.filtered && options.onlyShown) return ctx.view
    return ctx.order
  }

  function rowsOut() {
    const order = orderFor()
    return order ? order.length : ctx.table.rows.length
  }

  function defaultTarget() {
    if (ctx.kind === 'tree') return 'json'
    if (ctx.table.format === 'csv' || ctx.table.format === 'jsonl') return 'json'
    return 'csv'
  }

  /** Waits for the next turn, so the page can draw between pieces. */
  const breathe = () => new Promise((resolve) => setTimeout(resolve, 0))

  /** Joins the pieces, letting the page draw between them; stops early past maxChars (copying has a limit). */
  async function collect(chunks, total, rowsPerChunk, token, onProgress, maxChars = Infinity) {
    const parts = []
    let size = 0
    let last = performance.now()
    for (const chunk of chunks) {
      parts.push(chunk)
      size += chunk.length
      if (size > maxChars) throw Object.assign(new Error('Too much to copy.'), { tooBig: true })
      if (performance.now() - last > 24) {
        onProgress?.(Math.min(1, (parts.length * rowsPerChunk) / Math.max(1, total)))
        await breathe()
        if (token !== actToken && token !== previewToken) throw Object.assign(new Error('Stopped.'), { stopped: true })
        last = performance.now()
      }
    }
    return parts.join('')
  }

  /** The output as text; with a limit, only its first rows (for the preview). */
  async function build({ limit = Infinity, forCopy = false, token = actToken, onProgress = null } = {}) {
    if (ctx.kind === 'tree') {
      const l = jsonLayout()
      if (limit !== Infinity) {
        const preview = jsonPreview(ctx.value, { layout: l, limit: PREVIEW_CHARS })
        return { text: preview.text, partial: !preview.complete }
      }
      if (l === 'lines') return { text: `${ctx.value.map((v) => JSON.stringify(v) ?? 'null').join('\n')}\n` }
      return { text: l === 'pretty' ? `${JSON.stringify(ctx.value, null, 2)}\n` : JSON.stringify(ctx.value) }
    }
    let order = orderFor()
    const total = order ? order.length : ctx.table.rows.length
    const partial = total > limit
    if (partial) order = order ? order.subarray(0, limit) : Uint32Array.from({ length: limit }, (_, i) => i)
    const count = order ? order.length : total
    if (json() && ctx.jsonSource) return { text: await work.exportJson({ order, layout: jsonLayout() }), partial }
    const chunks = tableChunks(ctx.table, {
      target: options.target,
      order,
      delimiter: options.delimiter,
      guard: options.guard,
      bom: options.bom && !forCopy && limit === Infinity,
      header: json() || ctx.table.header !== false,
      layout: options.layout,
      typed: options.typed,
    })
    return { text: await collect(chunks, count, json() ? 2000 : 5000, token, onProgress, forCopy ? CLIPBOARD_MAX : Infinity), partial }
  }

  async function preview() {
    const token = (previewToken = ++seq)
    const out = $('convert-preview')
    out.setAttribute('aria-busy', 'true')
    let shown
    let hint = ''
    try {
      const { text, partial } = await build({ limit: PREVIEW_ROWS, token })
      shown = text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}…` : text
      if (partial) hint = ctx.kind === 'tree' ? t('The start of it.') : t('The first {n} rows.', { n: formatNumber(PREVIEW_ROWS) })
    } catch (err) {
      if (err && err.stopped) return
      shown = errorText(err)
    }
    if (token !== previewToken) return
    out.textContent = shown
    out.removeAttribute('aria-busy')
    $('convert-preview-hint').textContent = hint
  }

  function update() {
    const tree = ctx.kind === 'tree'
    const tabular = options.target === 'csv' || options.target === 'tsv'
    $('opt-text').hidden = !tabular
    $('opt-delimiter-field').hidden = options.target !== 'csv'
    $('opt-layout-field').hidden = options.target !== 'json'
    $('opt-typed-field').hidden = tree || !json() || ctx.jsonSource
    $('opt-shown-field').hidden = tree || !ctx.filtered
    $('opt-delimiter').value = options.delimiter
    $('opt-guard').checked = options.guard
    $('opt-bom').checked = options.bom
    $('opt-typed').checked = options.typed
    $('opt-shown').checked = options.onlyShown
    layout.set(options.layout)
    if (tree) $('convert-source').textContent = t('From {name}.', { name: ctx.label })
    else {
      const rows = rowsOut()
      const parts = [t(rows === 1 ? '{n} row' : '{n} rows', { n: formatNumber(rows) }), t(ctx.table.columns.length === 1 ? '{n} column' : '{n} columns', { n: formatNumber(ctx.table.columns.length) })]
      $('convert-source').textContent = `${t('From {name}: {what}.', { name: ctx.label, what: parts.join(', ') })}${ctx.order ? ` ${t('In the order shown.')}` : ''}`
    }
    $('opt-shown-label').textContent = ctx.filtered ? t('Only the {n} rows that match the filter', { n: formatNumber(ctx.view.length) }) : ''
    note('')
    void preview()
  }

  function setBusy(on) {
    busy = on
    for (const id of ['convert-copy', 'convert-save']) $(id).disabled = on
    $('convert-progress').hidden = !on
    $('convert-progress').value = 0
  }

  async function act(kind) {
    if (busy || !ctx) return
    const token = (actToken = ++seq)
    setBusy(true)
    note(t('Getting it ready…'))
    try {
      const { text } = await build({ forCopy: kind === 'copy', token, onProgress: (p) => ($('convert-progress').value = p) })
      if (token !== actToken) return
      if (kind === 'copy') {
        if (text.length > CLIPBOARD_MAX) throw Object.assign(new Error('Too much to copy.'), { tooBig: true })
        await copyText(text)
        note(t('Copied.'), 'success')
        return
      }
      if (text.length > MAX_BYTES) {
        note(t('This comes to more than 50 MB, the most Data tools can save at once. Filter the rows, or pick a more compact format.'), 'danger')
        return
      }
      const name = suggestName(ctx.name, options.target, { layout: options.layout })
      note(t('Choose where to save it…'))
      const saved = await saveFile(name, text)
      if (token !== actToken) return
      if (saved && saved.saved) {
        dialog.close()
        notify(t('Saved {name}.', { name: saved.name || name }))
      } else note('')
    } catch (err) {
      if (err && err.tooBig) note(t('That’s too much to copy at once: the clipboard takes up to {max} characters. Save it as a file instead.', { max: formatNumber(CLIPBOARD_MAX) }), 'danger')
      else if (!(err && err.stopped)) note(errorText(err), 'danger')
    } finally {
      if (token === actToken || !dialog.open) setBusy(false)
    }
  }

  return {
    /**
     * Opens the dialog for what's shown: { kind: 'table', table, order, view,
     * filtered, jsonSource, name, label } or { kind: 'tree', value, name, label }.
     */
    open(context) {
      ctx = context
      const tree = ctx.kind === 'tree'
      for (const button of $('target').querySelectorAll('[role="radio"]')) {
        const value = button.dataset.value
        button.hidden = tree && !(value === 'json' || (value === 'jsonl' && Array.isArray(ctx.value)))
      }
      options.target = defaultTarget()
      target.set(options.target)
      setBusy(false)
      update()
      dialog.showModal()
    },
  }
}
