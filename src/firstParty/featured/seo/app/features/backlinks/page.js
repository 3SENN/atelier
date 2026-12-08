/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Backlinks: a site's (folder's, page's) link profile and its year, then the links, referring sites and linked pages.
import { bareDomain } from '../../core/dfs.js'
import { lineChart, stackChart } from '../../core/chart.js'
import { wordsFor, formatCompact, formatNumber, t } from '../../core/i18n.js'
import { badge, card, externalLink, field, h, select, stats, tabs, toast, toggle, useStyle } from '../../core/ui.js'
import * as K from '../keywords/logic.js'
import { syncAddress } from '../keywords/page.js'
import { lookupBar, serverList, showPart } from '../domain/page.js'
import * as B from './logic.js'

await wordsFor(import.meta.url)
const opts = (pairs) => pairs.map(([value, label]) => ({ value, label: t(label) }))
const col = (key, label, more) => ({ key, label: t(label), num: true, ...more })
const words = [['include', t('Include words'), 'text'], ['exclude', t('Exclude words'), 'text']]

export default async function render(root, ctx) {
  useStyle(new URL('../keywords/style.css', import.meta.url).href)
  const { project } = ctx
  const q = ctx.route.query
  let hideSpam = q.spam !== '0'
  const bar = lookupBar(ctx, 'backlinks', { title: t('Backlinks'), hint: t('Who links to a site, how that grew, and the pages they link to.'), run: (ask) => run(ask), extra: h('div.seo-kw-options', toggle(t('Hide spam links'), hideSpam, (v) => (hideSpam = v))) })
  root.append(...bar.node)

  async function run(ask = false) {
    let target
    try {
      target = B.backlinksTarget(bar.box.value, bar.scope || undefined)
    } catch (err) {
      return toast(err.message, 'danger')
    }
    syncAddress(ctx, 'backlinks', { q: bar.box.value.trim(), scope: bar.scope, spam: !hideSpam && '0' })
    const key = JSON.stringify({ target: target.apiTarget, scope: target.scope, path: target.path })
    const id = K.lookupId(project.id, 'backlinks', key)
    const fetch = async () => (await K.openLookup(project.id, 'backlinks', key, { label: target.displayTarget, input: { domain: bar.box.value.trim(), scope: bar.scope || undefined } }), B.backlinksOverview({ target, projectId: project.id }))
    await showPart(bar.results, id, 'overview', { what: t('Read the backlink profile of {target}', { target: target.displayTarget }), usd: 2 * K.backlinksUsd(1) + K.backlinksUsd(100), ask, fetch }, (o) => draw(id, target, o))
    bar.recent.redraw()
  }

  function draw(entryId, target, o) {
    const s = o.summary
    const day = (d) => Date.parse(`${d}T00:00:00Z`)
    const link = (url) => (url ? externalLink(url, url.replace(/^https?:\/\/(www\.)?/, '')) : '–')
    const list = (part, sort, more) => ({ entryId, part, state: { sort, order: 'desc', limit: 100, offset: 0, filters: {}, hideSpam, ...more }, what: (st) => t('Read {n} rows for {target}', { n: st.limit, target: target.displayTarget }), usd: (st) => K.backlinksUsd(st.limit), table: { name: `${part}-${bareDomain(target.displayTarget)}` } })
    const links = list('links', 'firstSeen', { mode: 'one_per_domain', linkType: '' })
    let linkList
    const set = (key) => (v) => ((links.state[key] = v), (links.state.offset = 0), linkList.load())
    Object.assign(links, {
      sorts: opts([['firstSeen', 'First seen'], ['rank', 'Link rank'], ['domainRank', 'Domain rank'], ['spamScore', 'Link spam score']]),
      extra: [field(t('Mode'), select(opts([['one_per_domain', 'One per site'], ['as_is', 'Every link']]), 'one_per_domain', set('mode'))), field(t('Link type'), select(opts([['', 'Any link'], ['dofollow', 'Follow'], ['nofollow', 'Nofollow']]), '', set('linkType')))],
      filters: [...words, ['domainFrom', t('From site'), 'text'], ['minDomainRank', t('Min domain rank'), 'num'], ['maxSpamScore', t('Max spam score'), 'num']],
      columns: () => [
        { key: 'urlFrom', label: t('From page'), wrap: true, render: (r) => link(r.urlFrom) },
        { key: 'anchor', label: t('Anchor'), wrap: true },
        { key: 'urlTo', label: t('To page'), wrap: true, render: (r) => link(r.urlTo) },
        { key: 'isDofollow', label: t('Link type'), render: (r) => badge(r.isDofollow ? 'Follow' : 'Nofollow', r.isDofollow ? 'success' : undefined), value: (r) => (r.isDofollow ? 'follow' : 'nofollow') },
        col('domainFromRank', 'Domain rank'), col('rank', 'Link rank'), col('spamScore', 'Link spam score'), { key: 'firstSeen', label: t('First seen') },
      ],
      fetch: (st) => B.backlinkRows({ ...st, filters: { ...st.filters, linkType: st.linkType }, target, projectId: project.id }),
    })
    const panes = [{ id: 'links', label: t('Backlinks'), render: (panel) => (linkList = serverList(panel, links)) }]
    // A folder has no referring-domain list (the API counts whole targets); a page has no page list.
    if (target.scope !== 'subfolder') panes.push({ id: 'domains', label: t('Referring domains'), render: (panel) => serverList(panel, {
      ...list('domains', 'backlinks'),
      sorts: opts([['backlinks', 'Backlinks'], ['rank', 'Rank'], ['referringPages', 'Linking pages'], ['spamScore', 'Link spam score'], ['firstSeen', 'First seen']]),
      filters: [...words, ['minBacklinks', t('Min backlinks'), 'num'], ['minRank', t('Min rank'), 'num']],
      columns: () => [
        { key: 'domain', label: t('Domain'), render: (r) => h('button.seo-link', { type: 'button', onclick: () => showLinksFrom(r.domain) }, r.domain), csv: (r) => r.domain },
        col('backlinks', 'Backlinks'), col('referringPages', 'Linking pages'), col('rank', 'Rank'), col('spamScore', 'Link spam score'), { key: 'firstSeen', label: t('First seen') },
      ],
      fetch: (st) => B.referringDomains({ ...st, target, projectId: project.id }),
    }) })
    if (target.scope !== 'exact_url') panes.push({ id: 'pages', label: t('Top pages'), render: (panel) => serverList(panel, {
      ...list('pages', 'backlinks'),
      sorts: opts([['backlinks', 'Backlinks'], ['referringDomains', 'Referring domains'], ['rank', 'Rank'], ['brokenBacklinks', 'Broken links']]),
      filters: [...words, ['minBacklinks', t('Min backlinks'), 'num']],
      columns: () => [{ key: 'page', label: t('Page'), wrap: true, render: (r) => link(r.page) }, col('backlinks', 'Backlinks'), col('referringDomains', 'Referring domains'), col('rank', 'Rank'), col('brokenBacklinks', 'Broken links')],
      fetch: (st) => B.topPages({ ...st, target, projectId: project.id }),
    }) })
    const tabset = tabs(panes)
    // A referring site's links: the Backlinks tab narrowed to it.
    function showLinksFrom(domain) {
      Object.assign(links.state, { offset: 0, filters: { ...links.state.filters, domainFrom: domain } })
      const made = tabset.panel('links')
      tabset.show('links')
      if (made) linkList = serverList(made, links)
    }
    const num = (label, v, compact) => v != null && { label: t(label), value: compact ? formatCompact(v) : formatNumber(v) }
    return [
      stats([num('Referring domains', s.referringDomains, true), num('Backlinks', s.backlinks, true), num('Rank', s.rank), num('Link spam score', s.backlinksSpamScore), num('Linking pages', s.referringPages, true), num('Broken links', s.brokenBacklinks, true), num('Broken pages', s.brokenPages, true), num('Site spam score', s.targetSpamScore)].filter(Boolean)),
      h('div.seo-grid2',
        o.trends.length > 1 && card(h('h3.ax-section__title', t('Growth')), lineChart({ series: [{ name: t('Referring domains'), points: o.trends.map((p) => ({ x: day(p.date), y: p.referringDomains })) }, { name: t('Backlinks'), points: o.trends.map((p) => ({ x: day(p.date), y: p.backlinks })) }], height: 200, label: t('Growth') })),
        o.newLost.length > 1 && card(h('h3.ax-section__title', t('Referring domains won and lost')), stackChart({ steps: o.newLost.map((r) => ({ x: day(r.date), values: { n: r.newReferringDomains ?? 0, l: r.lostReferringDomains ?? 0 } })), keys: [{ key: 'n', name: t('Won'), color: '#2f9e8f' }, { key: 'l', name: t('Lost'), color: '#d6457a' }], height: 200, label: t('Referring domains won and lost') }))),
      tabset.node,
    ]
  }

  if (q.q) await run(true)
}
