/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Search Console's URL inspection tab: whether Google indexed each page, why
// not, and which canonical it chose. ?inspect= in the address fills the list.
import { formatDate, formatNumber, lang, t, wordsFor } from '../../core/i18n.js'
import { dataTable } from '../../core/table.js'
import { badge, button, dialog, externalLink, h, notice, progress, replace, textarea, toast } from '../../core/ui.js'
import { googleFailure } from './connect.js'
import * as G from './logic.js'

await wordsFor(import.meta.url)

const VERDICTS = { PASS: ['Indexed', 'success'], PARTIAL: ['Partly indexed', 'warning'], FAIL: ['Not indexed', 'danger'], NEUTRAL: ['Excluded'], ERROR: ['Error', 'danger'], UNKNOWN: ['Unknown'] }
const verdict = (v) => badge(t((VERDICTS[v] ?? VERDICTS.UNKNOWN)[0]), (VERDICTS[v] ?? VERDICTS.UNKNOWN)[1])
const words = (code) => (code ? t(G.codeLabel(code)) : '')

export default function render(panel, { ctx, project, refresh, pickSite }) {
  const box = textarea({ value: String(ctx.route.query.inspect ?? ''), placeholder: `https://${G.siteLabel(project.domain || 'example.com')}/`, rows: 5 })
  box.setAttribute('aria-label', t('Inspect URLs'))
  const status = h('div')
  const results = h('div')
  const run = button(t('Inspect URLs'), { primary: true, icon: 'search', onclick: () => inspect() })
  const top = button(t('Add my top 10 pages'), { small: true, onclick: async () => {
    const pages = await G.topPages(project.id, 10).catch((err) => toast(err.message, 'danger'))
    if (pages) box.value = [...new Set([...box.value.split(/\s+/).filter(Boolean), ...pages])].join('\n')
  } })

  async function inspect() {
    const urls = [...new Set(box.value.split(/\s+/).filter(Boolean))].slice(0, 100)
    if (!urls.length) return
    run.disabled = true
    const bar = progress(0, urls.length, t('Inspecting {done} of {total}…', { done: 0, total: urls.length }))
    replace(status, bar)
    try {
      const res = await G.inspectUrls(project.id, urls, { languageCode: lang === 'nl' ? 'nl' : 'en-US', onProgress: (done, total) => {
        bar.querySelector('progress').value = done
        bar.querySelector('span').textContent = t('Inspecting {done} of {total}…', { done, total })
      } })
      const rows = res.results.map(G.inspectionRow)
      replace(status, h('p.ax-small', t('{n} inspected, {indexed} indexed.', { n: formatNumber(rows.length), indexed: formatNumber(rows.filter((r) => r.verdict === 'PASS').length) })))
      replace(results, dataTable({
        columns: [
          { key: 'url', label: t('Address'), wrap: true, render: (r) => h('span', { title: r.url }, G.pagePath(r.url)) },
          { key: 'verdict', label: t('Verdict'), value: (r) => t((VERDICTS[r.verdict] ?? VERDICTS.UNKNOWN)[0]), render: (r) => verdict(r.verdict) },
          { key: 'coverage', label: t('Coverage'), wrap: true, value: (r) => r.error ?? r.coverage },
          { key: 'lastCrawl', label: t('Last crawl'), render: (r) => (r.lastCrawl ? formatDate(r.lastCrawl) : '–') },
          { key: 'canonical', label: t('Canonical'), title: t('Google chose another canonical than the page declares, and indexes that one.'), value: (r) => G.canonicalSummary(r.googleCanonical, r.userCanonical), render: (r) => (r.canonicalMismatch ? badge(t('Other canonical'), 'warning') : G.pagePath(r.googleCanonical || '')) },
          { key: 'robots', label: 'Robots', value: (r) => words(r.robots) },
          { key: 'fetch', label: 'Fetch', value: (r) => words(r.fetch) },
        ],
        rows,
        rowKey: (r) => r.url,
        filters: [{ key: 'verdict', type: 'choice' }],
        name: `url-inspection-${G.siteLabel(project.domain || 'site')}`,
        onRow: details,
      }).node)
    } catch (err) {
      replace(status, googleFailure(err, { retry: inspect, onChange: refresh, repick: pickSite }))
    }
    run.disabled = false
  }

  const details = (r) => {
    const urls = (list) => (list.length ? h('ul.seo-google-urls', list.slice(0, 20).map((u) => h('li', externalLink(u, u)))) : '–')
    const lines = [['Coverage', r.coverage], ['Last crawl', r.lastCrawl && formatDate(r.lastCrawl, { time: true })], ['Crawled as', words(r.crawledAs)], ['Canonical', G.canonicalSummary(r.googleCanonical, r.userCanonical)], ['Robots', words(r.robots)], ['Indexing', words(r.indexing)], ['Fetch', words(r.fetch)], ['Mobile usability', words(r.mobile)], ['Rich results', words(r.richResults)], ['Sitemaps', !r.error && urls(r.sitemaps)], ['Linked from', !r.error && urls(r.referringUrls)]]
    void dialog({ title: G.pagePath(r.url), wide: true, body: h('div.ax-stack',
      h('div.ax-cluster', verdict(r.verdict), externalLink(r.url, r.url)),
      r.error ? notice(r.error, 'danger') : r.canonicalMismatch ? notice(t('Google chose another canonical than the page declares, and indexes that one.'), 'warning') : null,
      h('dl.seo-google-kvs', lines.filter(([, v]) => v).map(([k, v]) => [h('dt', t(k)), h('dd', v)])),
      r.link ? externalLink(r.link, t('Open in Search Console')) : null,
    ) })
  }

  replace(panel, h('p.ax-muted', t('Whether Google indexed your pages, and why not. One address per line, up to 100.')), box, h('div.ax-cluster.seo-gap-top', run, top), status, results)
  if (box.value) void inspect()
}
