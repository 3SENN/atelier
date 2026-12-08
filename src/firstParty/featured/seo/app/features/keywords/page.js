/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Keyword research: ideas around a seed (or a * pattern), or metrics for a list; also the research pages' shared pieces.
import { lineChart, sparkline } from '../../core/chart.js'
import { wordsFor, formatAgo, formatCompact, formatMoney, formatNumber, plural, t } from '../../core/i18n.js'
import { countries, country, languages } from '../../core/markets.js'
import { dataTable, saveFile, toCsv } from '../../core/table.js'
import { badge, button, card, confirmCost, debounce, dialog, difficulty, empty, errorText, failure, field, h, icon, input, intent, loading, notice, pageHead, replace, segmented, select, stats, textarea, toast, toggle, useStyle } from '../../core/ui.js'
import * as K from './logic.js'

await wordsFor(import.meta.url)

const dash = () => h('span.ax-muted', '–')
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s)
export const INTENT_OPTIONS = ['informational', 'navigational', 'commercial', 'transactional'].map((v) => ({ value: v, label: t(cap(v)) }))

export async function copyText(text) {
  try {
    await (globalThis.atelier?.clipboard?.write ? globalThis.atelier.clipboard.write(text) : navigator.clipboard.writeText(text))
    toast(t('Copied'))
  } catch (err) {
    toast(errorText(err), 'danger')
  }
}
// The page's state lives in the address, so reload and links keep it.
export function syncAddress(ctx, page, query) {
  const q = Object.fromEntries(Object.entries(query).filter(([, v]) => v !== '' && v != null && v !== false))
  history.replaceState(null, '', ctx.href(page, '', Object.keys(q).length ? q : null))
}

// Keyword data takes only a country's own languages.
export function marketFields(market, { onChange, places = true, anyLanguage = false, labsOnly = false } = {}) {
  const all = countries().filter((c) => !labsOnly || !c.adsOnly).sort((a, b) => a.label.localeCompare(b.label))
  const opt = (c) => h('option', { value: c.code, selected: c.code === market.locationCode }, c.label)
  let placeBox = null
  const langSel = h('select.ax-select', { onchange: (e) => ((market.languageCode = e.target.value), onChange?.()) })
  const drawLanguages = () => {
    const list = anyLanguage ? languages() : K.languageOptions(market.locationCode)
    if (!list.some((l) => l.code === market.languageCode)) market.languageCode = K.dataLanguage(market.locationCode, '')
    langSel.replaceChildren(...list.map((l) => h('option', { value: l.code, selected: l.code === market.languageCode }, l.label)))
    langSel.disabled = list.length < 2
  }
  const countrySel = h('select.ax-select', { onchange: (e) => {
    Object.assign(market, { locationCode: Number(e.target.value), languageCode: '', locationName: '' })
    if (placeBox) placeBox.value = ''
    drawLanguages()
    onChange?.()
  } }, labsOnly ? all.map(opt) : [h('optgroup', { label: t('Full keyword data') }, all.filter((c) => !c.adsOnly).map(opt)), h('optgroup', { label: t('Volume and CPC only') }, all.filter((c) => c.adsOnly).map(opt))])
  drawLanguages()
  const fields = [field(t('Country'), countrySel), field(t('Language'), langSel)]
  if (places) {
    const list = h(`datalist#seo-places-${Math.random().toString(36).slice(2, 8)}`)
    const search = debounce((q) => q.trim().length > 1 && K.searchPlaces(market.locationCode, q).then((found) => list.replaceChildren(...found.map((p) => h('option', { value: p.name }, `${K.placeLabel(p.name)} · ${t(p.type)}`))), (err) => toast(errorText(err), 'danger')), 300)
    placeBox = input({ value: market.locationName ?? '', placeholder: t('Whole country'), list: list.id, oninput: (e) => search(e.target.value), onchange: (e) => ((market.locationName = e.target.value.trim()), onChange?.()) })
    fields.push(h('div', field(t('City or region'), placeBox), list))
  }
  return h('div.seo-kw-market', fields)
}

export function historyChips(projectId, tool, onOpen) {
  const box = h('div.seo-kw-history', { hidden: true })
  const draw = async () => {
    const list = await K.listLookups(projectId, tool, 12).catch(() => [])
    box.hidden = !list.length
    box.replaceChildren(h('span.ax-small.seo-muted', t('Recent')), ...list.map((r) => h('button.seo-chip', { type: 'button', title: `${formatAgo(r.at)} · ${formatMoney(r.costUsd ?? 0)}`, onclick: () => onOpen(r) }, r.label)))
  }
  void draw()
  return Object.assign(box, { redraw: draw })
}

export function costNote(data, onRefresh) {
  const text = data.savedAt ? t('From your history, {ago}: free.', { ago: formatAgo(data.savedAt) }) : data.cached ? t('From the cache: no charge.') : t('Cost: {cost}', { cost: formatMoney(data.costUsd ?? 0) })
  return h('div.seo-kw-cost.ax-small.seo-muted', icon(data.savedAt ? 'clock' : 'wallet'), h('span', text), data.savedAt && onRefresh ? button(t('Refresh'), { small: true, ghost: true, onclick: onRefresh }) : null)
}

export function pager({ offset, limit, count, total, hasMore, onPage }) {
  return h('div.seo-kw-pager', h('span.ax-small.seo-muted', total != null ? t('{from}–{to} of {total}', { from: formatNumber(count ? offset + 1 : 0), to: formatNumber(offset + count), total: formatNumber(total) }) : ''), button(t('Previous'), { small: true, disabled: !offset, onclick: () => onPage(Math.max(0, offset - limit)) }), button(t('Next'), { small: true, disabled: !hasMore, onclick: () => onPage(offset + limit) }))
}

const change = (trend) => {
  const v = (trend ?? []).map((m) => m.searchVolume)
  const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length
  return v.length > 1 && avg(v.slice(0, 3)) ? avg(v.slice(-3)) / avg(v.slice(0, 3)) - 1 : null
}
export function keywordColumns({ saved } = {}) {
  return [
    { key: 'keyword', label: t('Keyword'), wrap: true, render: (r) => h('span.seo-kw-word', saved?.has(r.keyword) ? icon('bookmark', 'ax-icon seo-kw-saved') : null, r.keyword) },
    { key: 'searchVolume', label: t('Volume'), num: true },
    { key: 'trend', label: t('Trend'), title: t('Monthly searches'), search: false, value: (r) => change(r.trend), render: (r) => (r.trend?.length > 1 ? sparkline(r.trend.map((m) => m.searchVolume), { width: 64, height: 18 }) : dash()), csv: (r) => (r.trend ?? []).map((m) => m.searchVolume).join(' ') },
    { key: 'keywordDifficulty', label: t('KD'), num: true, title: t('Difficulty 0–100: how hard the top 10 is'), render: (r) => difficulty(r.keywordDifficulty) },
    { key: 'cpc', label: t('CPC'), num: true, render: (r) => (r.cpc == null ? dash() : formatMoney(r.cpc, 2)) },
    { key: 'competition', label: t('Competition'), num: true, digits: 2 },
    { key: 'intent', label: t('Intent'), render: (r) => intent(r.intent) },
  ]
}

// A local result saves only the words: saved metrics are national.
export async function saveKeywordsDialog(projectId, rows, market) {
  const used = K.tagSummary(await K.listSaved(projectId))
  const tags = input({ list: 'seo-tag-list' })
  const note = textarea({ rows: 2 })
  const ok = await dialog({
    title: plural(rows.length, 'Save {n} keyword', 'Save {n} keywords'),
    body: h('div.ax-stack', field(t('Tags'), tags, t('Separate tags with commas.')), h('datalist#seo-tag-list', used.map((x) => h('option', { value: x.tag }))), field(t('Note'), note)),
    actions: [{ label: t('Cancel'), value: false }, { label: t('Save'), primary: true, value: true }],
  })
  if (ok !== true) return null
  const res = await K.saveKeywords(projectId, market.locationName ? rows.map((r) => r.keyword) : rows, { locationCode: market.locationCode, languageCode: K.dataLanguage(market.locationCode, market.languageCode), tags: K.normalizeTags(tags.value), note: note.value.trim() || undefined })
  toast(t('Saved {n} keywords.', { n: res.saved.length }), 'success')
  return res
}

export function keywordActions(ctx, getMarket, columns, onSaved) {
  return [
    { label: t('Save'), primary: true, icon: 'bookmark', run: async (rows) => (await saveKeywordsDialog(ctx.project.id, rows, getMarket())) && onSaved?.() },
    { label: t('Copy'), icon: 'copy', clear: false, run: (rows) => copyText(rows.map((r) => r.keyword).join('\n')) },
    { label: t('Track rankings'), icon: 'trend', run: (rows) => (location.hash = K.trackHref(ctx.project.id, rows.map((r) => r.keyword))) },
    { label: t('Export selected'), icon: 'download', clear: false, run: (rows) => saveFile('keywords.csv', toCsv(columns(), rows)) },
  ]
}

export function keywordDetail(row, ...actions) {
  const trend = row.trend ?? []
  return card(
    h('div.seo-kw-detail__head', h('h2.ax-title', row.keyword), h('span.ax-spacer'), actions),
    stats([
      { label: t('Volume'), value: formatNumber(row.searchVolume) },
      { label: t('Difficulty'), value: row.keywordDifficulty == null ? '–' : String(Math.round(row.keywordDifficulty)) },
      { label: t('CPC'), value: formatMoney(row.cpc, 2) },
      { label: t('Competition'), value: formatNumber(row.competition, { maximumFractionDigits: 2 }) },
      { label: t('Intent'), value: row.intent ? t(cap(row.intent)) : '–' },
      { label: t('Results'), value: formatCompact(row.results) },
    ]),
    trend.length > 1 ? lineChart({ series: [{ name: t('Monthly searches'), points: trend.map((m) => ({ x: Date.UTC(m.year, m.month - 1, 1), y: m.searchVolume })) }], height: 150, area: true, label: t('Monthly searches') }) : null,
    row.serpFeatures?.length ? h('div.seo-kw-feature-row', row.serpFeatures.filter((x) => x !== 'organic').map((f) => badge(K.featureName(f)))) : null,
  )
}

export default async function render(root, ctx) {
  useStyle(new URL('./style.css', import.meta.url).href)
  const { project } = ctx
  const q = ctx.route.query
  const market = { locationCode: Number(q.loc) || project.locationCode, languageCode: '', locationName: q.place || '' }
  market.languageCode = K.dataLanguage(market.locationCode, q.lang || project.languageCode)
  const opts = { mode: q.mode || 'auto', limit: Number(q.limit) || 150, clickstream: q.cs === '1', group: q.group === '1' }
  // Search Console sends several queries in ?q=, one per line: they fill the list for the person to run.
  const many = (q.list ?? (q.q?.includes('\n') ? q.q : '')).split(/[|\n]/).filter(Boolean)
  let view = q.list !== undefined || many.length ? 'list' : 'ideas'
  let savedSet = new Set()
  const loadSaved = async () => (savedSet = new Set((await K.listSaved(project.id, { locationCode: market.locationCode })).map((r) => r.keyword)))
  const results = h('div.seo-kw-results')
  const start = h('div')
  const kwInput = input({ value: many.length ? '' : q.q ?? '', placeholder: 'running shoes, best * for dogs' })
  kwInput.addEventListener('keydown', (e) => e.key === 'Enter' && runIdeas())
  const listBox = textarea({ value: many.join('\n'), rows: 6 })
  const modeSel = select([['auto', 'Auto'], ['suggestions', 'Phrase matches'], ['ideas', 'Category ideas'], ['related', 'Related searches']].map(([value, label]) => ({ value, label: t(label) })), opts.mode, (v) => (opts.mode = v))
  const limitSel = select(K.LIMITS.map((n) => ({ value: n, label: String(n) })), opts.limit, (v) => (opts.limit = Number(v)))
  const forms = {
    ideas: h('div.seo-form', h('div.seo-form__grow', field(t('Seed keyword'), kwInput)), field(t('Source'), modeSel), field(t('Results'), limitSel), button(t('Search'), { primary: true, icon: 'search', onclick: () => runIdeas() })),
    list: h('div.seo-form', h('div.seo-form__grow', field(t('Keywords'), listBox, t('One per line, up to 1,000.'))), button(t('Get metrics'), { primary: true, icon: 'search', onclick: () => runList() })),
  }
  const recent = { ideas: historyChips(project.id, 'keywords', (r) => openEntry(r)), list: historyChips(project.id, 'metrics', (r) => openEntry(r)) }
  const formBox = h('div.seo-kw-forms')
  const drawForms = () => formBox.replaceChildren(forms[view], marketFields(market, { onChange: loadSaved }), h('div.seo-kw-options', toggle(t('Clickstream volumes (twice the price)'), opts.clickstream, (v) => (opts.clickstream = v)), view === 'ideas' ? toggle(t('Group close variants'), opts.group, (v) => (opts.group = v)) : null), recent[view])
  root.append(pageHead(t('Keyword research'), t('Find what people search for, with volume, difficulty and intent.')), segmented([{ value: 'ideas', label: t('Find ideas') }, { value: 'list', label: t('Check a list') }], view, (v) => ((view = v), drawForms(), replace(results)), t('Keyword research')), formBox, start, results)
  drawForms()
  await loadSaved()
  const label = (first) => K.lookupLabel(first, market.locationCode, market.locationName)

  // Asks before paying unless the lookup already keeps its rows.
  // A run the address started (not a click) always asks first.
  async function lookup(tool, input, key, { fresh, ask, what, usd, label: name, fetch, show, again }) {
    if ((fresh || !(await K.hasPart(project.id, tool, key, 'rows'))) && !(await confirmCost(what, usd, { always: ask }))) return
    replace(start)
    replace(results, loading())
    try {
      const entry = await K.openLookup(project.id, tool, key, { label: name, input })
      const data = await K.lookupPart(entry.id, 'rows', fetch, { fresh })
      recent[tool === 'metrics' ? 'list' : 'ideas'].redraw()
      show(data)
    } catch (err) {
      replace(results, failure(err, again))
    }
  }

  function runIdeas({ fresh = false, ask = false } = {}) {
    const seed = K.normKeyword(kwInput.value)
    const problem = seed ? K.wildcardError(seed, market.locationCode) : t('Type a keyword to research.')
    if (problem) return toast(problem, 'danger')
    const input = { keyword: seed, locationCode: market.locationCode, languageCode: market.languageCode, locationName: market.locationName || undefined, mode: opts.mode, limit: opts.limit, clickstream: opts.clickstream, group: opts.group }
    syncAddress(ctx, 'keywords', { q: seed, loc: market.locationCode, lang: market.languageCode, place: market.locationName, mode: opts.mode !== 'auto' && opts.mode, limit: opts.limit !== 150 && opts.limit, cs: opts.clickstream && '1', group: opts.group && '1' })
    return lookup('keywords', input, JSON.stringify(input), { fresh, ask, what: t('Research keywords around “{seed}”', { seed }), usd: K.researchUsd({ ...input, local: Boolean(input.locationName) }), label: label(seed), fetch: () => K.researchKeywords({ ...input, projectId: project.id }), show: (data) => drawRows(data, seed, () => runIdeas({ fresh: true })), again: () => runIdeas({ fresh }) })
  }

  function runList({ fresh = false, ask = false } = {}) {
    const keywords = K.parseImport(listBox.value, 1000)
    if (!keywords.length) return toast(t('Type a keyword to research.'))
    const input = { keywords, locationCode: market.locationCode, languageCode: market.languageCode, locationName: market.locationName || undefined, clickstream: opts.clickstream }
    syncAddress(ctx, 'keywords', { list: keywords.length <= 50 ? keywords.join('|') : '', loc: market.locationCode, lang: market.languageCode, place: market.locationName })
    return lookup('metrics', input, JSON.stringify({ ...input, keywords: [...keywords].sort() }), { fresh, ask, what: t('Get metrics for {n} keywords', { n: keywords.length }), usd: K.metricsUsd(keywords.length, market.locationCode, { local: Boolean(input.locationName), clickstream: opts.clickstream }), label: label(`${keywords[0]}${keywords.length > 1 ? ` +${keywords.length - 1}` : ''}`), fetch: () => K.keywordMetrics({ ...input, projectId: project.id }), show: (data) => drawRows({ ...data, locationCode: input.locationCode, locationName: input.locationName }, null, () => runList({ fresh: true })), again: () => runList({ fresh }) })
  }

  function openEntry(r, ask) {
    const i = r.input ?? {}
    Object.assign(market, { locationCode: i.locationCode ?? market.locationCode, languageCode: i.languageCode ?? market.languageCode, locationName: i.locationName ?? '' })
    Object.assign(opts, { clickstream: Boolean(i.clickstream), mode: i.mode ?? 'auto', limit: i.limit ?? 150, group: Boolean(i.group) })
    view = r.tool === 'metrics' ? 'list' : 'ideas'
    listBox.value = (i.keywords ?? []).join('\n')
    kwInput.value = i.keyword ?? ''
    modeSel.value = opts.mode
    limitSel.value = String(opts.limit)
    drawForms()
    return view === 'list' ? runList({ ask }) : runIdeas({ ask })
  }

  function drawRows(data, seed, onRefresh) {
    const rows = data.rows ?? []
    const local = data.locationName ? { ...market, locationCode: data.locationCode, locationName: data.locationName } : market
    const missing = rows.filter((r) => r.searchVolume == null).length
    const notes = [
      (data.source === 'google_ads' || (!seed && country(data.locationCode)?.adsOnly)) && notice(t('These numbers come from Google Ads: no difficulty or intent for this country.')),
      data.usedFallback && notice(t('Few close matches, so related searches were added.')),
      data.locationName && notice(t('Volume, CPC and competition are for {place}; difficulty and intent are national.', { place: K.placeLabel(data.locationName) })),
      !seed && missing > 0 && notice(t('{n} keywords have no volume: Google knows too little about them.', { n: missing })),
      costNote(data, onRefresh),
    ]
    if (!rows.length) return replace(results, ...notes, empty('search', t('No keywords found')))
    const detail = h('div.seo-kw-detail')
    const showDetail = (row) => replace(detail, keywordDetail(row,
      button(t('Top results'), { small: true, icon: 'globe', onclick: () => ctx.go(`serp?${new URLSearchParams({ q: row.keyword, loc: local.locationCode, lang: market.languageCode, ...(data.locationName ? { place: data.locationName } : {}) })}`) }),
      row.keyword !== seed && button(t('Research this'), { small: true, icon: 'search', onclick: () => ((view = 'ideas'), (kwInput.value = row.keyword), drawForms(), runIdeas()) }),
      button(t('Save'), { small: true, icon: 'bookmark', onclick: async () => (await saveKeywordsDialog(project.id, [row], local)) && redraw() }),
    ))
    const columns = () => keywordColumns({ saved: savedSet })
    const redraw = () => loadSaved().then(() => table.redraw())
    const words = { include: '', exclude: '' }
    const reapply = debounce(() => {
      const [inc, exc] = [K.filterTerms(words.include), K.filterTerms(words.exclude)]
      table.setRows(rows.filter((r) => (!inc.length || inc.some((w) => r.keyword.includes(w))) && !exc.some((w) => r.keyword.includes(w))))
    }, 200)
    const wordBox = (key) => h('input.ax-input.seo-kw-words', { type: 'search', placeholder: t(key === 'include' ? 'Include words' : 'Exclude words'), 'aria-label': t(key === 'include' ? 'Include words' : 'Exclude words'), oninput: (e) => ((words[key] = e.target.value), reapply()) })
    const table = dataTable({
      columns: columns(),
      rows,
      selectable: true,
      filters: [{ key: 'searchVolume', type: 'range' }, { key: 'keywordDifficulty', type: 'range' }, { key: 'cpc', type: 'range' }, { key: 'intent', type: 'choice', options: INTENT_OPTIONS }],
      name: seed ? `keywords-${seed.replace(/[^a-z0-9]+/gi, '-')}` : 'keyword-metrics',
      actions: keywordActions(ctx, () => local, columns, redraw),
      sort: seed ? { key: 'searchVolume', dir: 'desc' } : null,
      rowKey: (r) => r.keyword,
      onRow: (row) => (showDetail(row), detail.scrollIntoView({ block: 'nearest', behavior: 'smooth' })),
      toolbar: [wordBox('include'), wordBox('exclude')],
    })
    showDetail(rows.find((r) => r.keyword === seed) ?? rows[0])
    replace(results, ...notes, detail, table.node)
  }

  async function drawStart() {
    const { suggestions } = await K.suggestedSeeds(project.id).catch(() => ({ suggestions: [] }))
    if (suggestions.length) replace(start, h('div.seo-kw-history', h('span.ax-small.seo-muted', t('Ideas to start from')), suggestions.map((s) => h('button.seo-chip', { type: 'button', onclick: () => ((kwInput.value = s.keyword), runIdeas()) }, s.keyword))))
  }

  const entry = q.h ? (await K.listLookups(project.id)).find((r) => r.id === q.h) : null
  if (entry) await openEntry(entry, true)
  else if (q.q && !many.length) await runIdeas({ ask: true })
  else void drawStart()
}
