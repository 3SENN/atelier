/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Saved keywords: the project's list with tags and notes, imports, tag management and paid refreshes (asked first).
import { formatAgo, formatDate, plural, t, wordsFor } from '../../core/i18n.js'
import { country } from '../../core/markets.js'
import { dataTable } from '../../core/table.js'
import { button, checkbox, confirm, confirmCost, dialog, empty, failure, field, h, input, loading, pageHead, replace, textarea, toast, useStyle } from '../../core/ui.js'
import * as K from './logic.js'
import { INTENT_OPTIONS, copyText, keywordColumns, keywordDetail, marketFields } from './page.js'

await wordsFor(import.meta.url)

export default async function render(root, ctx) {
  useStyle(new URL('./style.css', import.meta.url).href)
  const { project } = ctx
  const body = h('div')
  const detail = h('div.seo-kw-detail')
  const ask = (title, fields, label = t('Save')) => dialog({ title, body: h('div.ax-stack', fields), actions: [{ label: t('Cancel'), value: false }, { label, primary: true, value: true }] }).then((v) => v === true)
  const tagBox = (value = '') => input({ value, placeholder: 'blog, pricing' })
  root.append(pageHead(t('Saved keywords'), t('Keywords you keep for this project, with tags and notes.'),
    button(t('Import'), { icon: 'download', onclick: () => importDialog() }),
    button(t('Manage tags'), { icon: 'filter', onclick: () => tagManager() }),
    button(t('Refresh metrics'), { icon: 'bolt', onclick: async () => refresh(await K.listSaved(project.id)) }),
  ), detail, body)

  async function draw() {
    let rows
    try {
      rows = await K.listSaved(project.id)
    } catch (err) {
      return replace(body, failure(err, draw))
    }
    if (!rows.length) return replace(body, empty('bookmark', t('No saved keywords yet'), null, button(t('Open keyword research'), { primary: true, onclick: () => ctx.go('keywords') })))
    const day = (at) => (at ? new Date(at).toISOString().slice(0, 10) : '')
    const tags = K.tagSummary(rows)
    const table = dataTable({
      columns: [
        ...keywordColumns(),
        { key: 'tags', label: t('Tags'), value: (r) => r.tags ?? [], render: (r) => h('span.seo-kw-tags', (r.tags ?? []).map((x) => h(`span.seo-kw-tag.seo-kw-tag--${K.tagTone(x)}`, x))), csv: (r) => (r.tags ?? []).join(', ') },
        { key: 'note', label: t('Note'), wrap: true },
        { key: 'market', label: t('Market'), value: (r) => `${country(r.locationCode)?.iso ?? r.locationCode} · ${r.languageCode}` },
        { key: 'at', label: t('Saved'), num: true, render: (r) => formatDate(r.at, { short: true }), csv: (r) => day(r.at) },
        { key: 'metricsAt', label: t('Updated'), num: true, render: (r) => (r.metricsAt ? formatAgo(r.metricsAt) : '–'), csv: (r) => day(r.metricsAt) },
      ],
      rows,
      selectable: true,
      filters: [...(tags.length ? [{ key: 'tags', type: 'choice', options: tags.map((x) => ({ value: x.tag, label: `${x.tag} (${x.count})` })) }] : []), { key: 'searchVolume', type: 'range' }, { key: 'keywordDifficulty', type: 'range' }, { key: 'intent', type: 'choice', options: INTENT_OPTIONS }],
      name: 'saved-keywords',
      sort: { key: 'at', dir: 'desc' },
      rowKey: (r) => r.id,
      onRow: (r) => edit(r),
      actions: [
        { label: t('Add tags'), icon: 'plus', run: (sel) => retag(sel, 'addTags') },
        { label: t('Remove tags'), run: (sel) => retag(sel, 'removeTags') },
        { label: t('Refresh metrics'), icon: 'bolt', run: refresh },
        { label: t('Copy'), icon: 'copy', clear: false, run: (sel) => copyText(sel.map((r) => r.keyword).join('\n')) },
        { label: t('Track rankings'), icon: 'trend', run: (sel) => (location.hash = K.trackHref(project.id, sel.map((r) => r.keyword))) },
        { label: t('Delete'), icon: 'trash', run: async (sel) => (await confirm(t('Delete {n} keywords?', { n: sel.length }), t('Rank tracking isn’t affected.'))) && K.removeSaved(sel.map((r) => r.id)).then(() => (replace(detail), draw())) },
      ],
    })
    replace(body, table.node)
  }

  async function edit(row) {
    replace(detail, keywordDetail(row, button(t('Top results'), { small: true, icon: 'globe', onclick: () => ctx.go(`serp?${new URLSearchParams({ q: row.keyword, loc: row.locationCode, lang: row.languageCode })}`) })))
    const tags = tagBox((row.tags ?? []).join(', '))
    const note = textarea({ value: row.note ?? '', rows: 3 })
    if (await ask(t('Edit keyword'), [h('strong', row.keyword), field(t('Tags'), tags, t('Separate tags with commas.')), field(t('Note'), note)])) await K.updateSaved([row.id], { tags: K.normalizeTags(tags.value), note: note.value.trim() }).then(draw)
  }

  async function retag(rows, how) {
    const box = tagBox()
    if ((await ask(how === 'addTags' ? t('Add tags') : t('Remove tags'), [field(t('Tags'), box, t('Separate tags with commas.'))], t('Apply'))) && K.normalizeTags(box.value).length) await K.updateSaved(rows.map((r) => r.id), { [how]: K.normalizeTags(box.value) }).then(draw)
  }

  async function refresh(rows) {
    if (!rows.length) return
    const byCountry = Map.groupBy(rows, (r) => r.locationCode)
    if (!(await confirmCost(t('Refresh metrics for {n} keywords', { n: rows.length }), [...byCountry].reduce((n, [loc, list]) => n + K.metricsUsd(list.length, loc), 0)))) return
    replace(body, loading())
    try {
      toast(t('Updated {n} keywords.', { n: (await K.refreshSaved(rows, { projectId: project.id })).updated }), 'success')
    } catch (err) {
      toast(err.message, 'danger')
    }
    void draw()
  }

  async function importDialog() {
    const market = { locationCode: project.locationCode, languageCode: K.dataLanguage(project.locationCode, project.languageCode) }
    const area = textarea({ rows: 8 })
    const file = h('input', { type: 'file', accept: '.csv,.txt,.tsv', onchange: async (e) => (area.value = K.parseImport(await e.target.files[0].text()).join('\n')) })
    const tags = tagBox()
    let metrics = false
    if (!(await ask(t('Import keywords'), [field(t('Keywords'), area, t('One per line, or a CSV (its first column).')), file, marketFields(market, { places: false }), field(t('Tags'), tags), checkbox(t('Get their metrics now'), false, (v) => (metrics = v))], t('Import')))) return
    const keywords = K.parseImport(area.value)
    if (!keywords.length) return
    const res = await K.saveKeywords(project.id, keywords, { ...market, tags: K.normalizeTags(tags.value), source: 'import' })
    toast(t('Saved {n} keywords.', { n: res.saved.length }), 'success')
    await (metrics ? refresh(res.saved) : draw())
  }

  async function tagManager() {
    const list = h('div.seo-kw-taglist')
    const drawTags = async () => {
      const tags = K.tagSummary(await K.listSaved(project.id))
      const change = (from, to) => K.renameTag(project.id, from, to).then(() => (drawTags(), draw()))
      replace(list, ...tags.map((x) => h('div.seo-kw-tagrow', h(`span.seo-kw-tag.seo-kw-tag--${x.tone}`, x.tag), h('span.ax-small.seo-muted', plural(x.count, '{n} keyword', '{n} keywords')), h('span.ax-spacer'),
        button(t('Rename'), { small: true, onclick: async () => {
          const box = tagBox(x.tag)
          if ((await ask(t('Rename'), [field(t('Tags'), box)])) && K.normalizeTags(box.value).length) await change(x.tag, K.normalizeTags(box.value)[0])
        } }),
        button(t('Delete'), { small: true, danger: true, onclick: async () => (await confirm(t('Delete'), t('Delete the tag “{tag}”? The keywords stay.', { tag: x.tag }))) && change(x.tag, '') }),
      )))
    }
    void drawTags()
    await dialog({ title: t('Manage tags'), body: list })
  }

  replace(body, loading())
  await draw()
}
