/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Site audit: audit[/new | /<audit>[/page/<page>]].
import * as db from '../../core/db.js'
import { formatDate, formatMoney, formatNumber, t, wordsFor } from '../../core/i18n.js'
import { canRender } from '../../core/net.js'
import { dataTable, saveFile, toCsv } from '../../core/table.js'
import { badge, button, confirm, confirmCost, dialog, empty, externalLink, failure, field, h, input, notice, pageHead, progress, replace, section, segmented, stats, tabs, textarea, toast, toggle, useStyle } from '../../core/ui.js'
import { askButton } from '../reports/page.js'
import { auditPrompt, describeIssue, displayPath, isCrawlStop, issueGroups, issueInfo, issuePrompt, issuesByPage, issueTexts, linkParts, SEVERITIES } from './issues.js'
import { LIGHTHOUSE_USD, lighthouseAverages, scoreBand, SCORES, selectSample } from './lighthouse.js'
import * as A from './logic.js'

await wordsFor(import.meta.url)
useStyle(new URL('./style.css', import.meta.url).href)

const SEVERITY = { critical: ['Critical', 'danger'], warning: ['Warning', 'warning'], info: ['Notice', 'accent'] }
const STATUS = { running: ['Running', 'accent'], completed: ['Completed', 'success'], refused: ['Refused', 'warning'], failed: ['Failed', 'danger'] }
const PLURAL = { critical: 'Critical', warning: 'Warnings', info: 'Notices' }
const sevBadge = (s) => badge(t(SEVERITY[s][0]), SEVERITY[s][1])
const host = (a) => new URL(a.startUrl).hostname
const num = (key, label, extra) => ({ key, label: t(label), num: true, ...extra })
// Links built as nodes: crawled and model text never becomes HTML.
const linked = (text) => linkParts(text).map((part, i) => (i % 2 ? externalLink(part) : part))
const fixText = (text) => h('p.seo-audit-fix', h('strong', t('How to fix: ')), linked(text))

async function test(auditId, pages, what) {
  if (!(await confirmCost(what, pages.length * 2 * LIGHTHOUSE_USD))) return
  await A.requestLighthouse(auditId, pages.map((p) => ({ url: p.url, pageId: p.id }))).then(() => toast(t('Lighthouse is testing. Results come in a minute or two.')), (err) => toast(err.message, 'danger'))
}

async function copy(text, said = t('Prompt copied. Paste it into your coding agent.')) {
  await globalThis.atelier?.clipboard?.write(text)
  toast(said, 'success')
}

export default async function render(root, ctx) {
  const [id, view, pageId] = ctx.route.rest
  if (!id) return listView(root, ctx)
  if (id === 'new') return newView(root, ctx)
  return view === 'page' ? pageView(root, ctx, id, pageId) : auditView(root, ctx, id)
}

async function listView(root, ctx) {
  const newButton = button(t('New audit'), { primary: true, icon: 'plus', onclick: () => ctx.go('audit/new') })
  const head = pageHead(t('Site audit'), t('Crawl your site and check every page for SEO issues: titles, links, redirects, speed and more.'), newButton)
  const audits = await A.listAudits(ctx.project.id)
  if (!audits.length) return replace(root, head, empty('audit', t('No audits yet'), t('The crawler reads your site the way a search engine does. It is free; only Lighthouse tests cost DataForSEO credits.'), newButton))
  const s = (a, k) => a.summary?.[k] ?? null
  const table = dataTable({
    name: 'site-audits',
    rows: audits,
    search: false,
    onRow: (a) => ctx.go(`audit/${a.id}`),
    columns: [
      { key: 'site', label: t('Site'), value: (a) => `${host(a)}${a.mode === 'page' ? ` · ${t('one page')}` : ''}` },
      { key: 'startedAt', label: t('Started'), render: (a) => formatDate(a.startedAt, { time: true }) },
      { key: 'status', label: t('Status'), value: (a) => a.status, render: (a) => badge(a.status === 'running' ? t('{n} pages…', { n: a.progress?.crawled ?? 0 }) : t(STATUS[a.status][0]), STATUS[a.status][1]) },
      num('pages', 'Pages', { value: (a) => s(a, 'pages') }),
      num('health', 'Health', { value: (a) => s(a, 'health') }),
      ...SEVERITIES.map((k) => num(k, PLURAL[k], { value: (a) => s(a, k) })),
    ],
  })
  replace(root, head, table.node)
  const driver = A.startPageDriver()
  const refresh = async () => table.setRows(await A.listAudits(ctx.project.id))
  driver.listeners.add(refresh)
  return () => driver.listeners.delete(refresh)
}

function newView(root, ctx) {
  const form = { url: ctx.route.query.url ?? ctx.project.domain ?? '', maxPages: A.PAGE_LIMITS.standard, rate: 1, renderCheck: true }
  const set = (k) => (v) => (form[k] = v?.target ? v.target.value : v)
  const error = h('div')
  const go = async () => {
    try {
      const settings = A.normalizeSettings(form)
      if (settings.lighthouse && !(await confirmCost(t('Lighthouse tests up to 10 pages, on mobile and desktop.'), A.lighthouseMaxUsd()))) return
      const audit = await A.startAudit({ projectId: ctx.project.id, url: form.url, settings })
      ctx.go(`audit/${audit.id}`)
    } catch (err) {
      replace(error, notice(err.message, 'danger'))
    }
  }
  const js = canRender() ? [toggle(t('Render JavaScript on every page (slower)'), false, set('renderJavaScript')), toggle(t('Compare a sample of pages with their JavaScript rendered'), true, set('renderCheck'))] : []
  replace(root,
    pageHead(t('New site audit'), t('Atelier asks once for permission to read the site.')),
    h('div.seo-audit-form',
      field(t('Start address'), input({ value: form.url, placeholder: 'https://example.com', oninput: set('url') })),
      h('div.seo-grid3',
        field(t('Page limit'), input({ type: 'number', value: form.maxPages, min: A.PAGE_LIMITS.min, max: A.PAGE_LIMITS.max, oninput: set('maxPages') }), t('{min} to {max} pages.', { min: A.PAGE_LIMITS.min, max: formatNumber(A.PAGE_LIMITS.max) })),
        field(t('Pages per second'), segmented(A.RATES.map((r) => ({ value: String(r), label: formatNumber(r) })), '1', set('rate'))),
        field(t('Click depth'), input({ type: 'number', min: 0, placeholder: t('No limit'), oninput: set('maxDepth') }))),
      h('div.seo-grid2',
        field(t('Only these paths'), textarea({ rows: 3, placeholder: '/blog/', oninput: set('includePaths') }), t('One per line. * matches anything, $ ends the path.')),
        field(t('Skip these paths'), textarea({ rows: 3, placeholder: '/tag/', oninput: set('excludePaths') }))),
      ...js,
      toggle(t('Test up to 10 pages with Lighthouse, at most {cost} (DataForSEO)', { cost: formatMoney(A.lighthouseMaxUsd()) }), false, set('lighthouse')),
      toggle(t('Tell me when it is done'), false, set('notify')),
      error,
      h('div.ax-cluster', button(t('Start audit'), { primary: true, onclick: go }), button(t('Cancel'), { ghost: true, onclick: () => ctx.go('audit') }))))
}

async function auditView(root, ctx, id) {
  const [data, texts] = await Promise.all([A.loadResults(id), issueTexts()])
  if (!data) return replace(root, failure(new Error(t('That audit is gone.'))))
  const { audit, pages, issues, lighthouse } = data
  const s = audit.summary ?? {}
  const actions = [
    audit.status === 'running' ? button(t('Stop'), { onclick: () => A.stopAudit(id).then(() => toast(t('Stopping after the pages in progress.'))) }) : button(t('Run again'), { icon: 'play', onclick: () => A.rerunAudit(id).then((a) => ctx.go(`audit/${a.id}`), (err) => toast(err.message, 'danger')) }),
    issues.length ? button(t('Copy fix prompt'), { icon: 'copy', onclick: () => copy(auditPrompt({ host: host(audit), pageCount: pages.length }, issues, texts)) }) : null,
    issues.length ? button(t('Export issues'), { icon: 'download', ghost: true, onclick: () => issuesCsv(audit, issues, texts) }) : null,
    button('', { ghost: true, icon: 'trash', title: t('Delete'), onclick: async () => (await confirm(t('Delete this audit?'), t('Its pages, issues and Lighthouse results are deleted too.'))) && A.deleteAudit(id).then(() => ctx.go('audit')) }),
  ]
  const sub = [formatDate(audit.startedAt, { time: true }), audit.costUsd ? formatMoney(audit.costUsd) : null].filter(Boolean).join(' · ')
  const head = pageHead(host(audit), sub, actions)
  if (audit.status === 'running') return runningView(root, ctx, head, audit)
  const refused = audit.status === 'refused'
  // OpenSEO's notices: a crawl stop, and pages the site turned away.
  const note = (type, n) => {
    const i = issueInfo(type, texts)
    return notice(h('div', h('strong', i.title, n ? `: ${t('{n} of {total} pages', { n: formatNumber(n), total: formatNumber(pages.length) })}.` : ''), ' ', linked(n ? i.howToFix : i.explanation)), 'warning')
  }
  const notes = [
    refused ? notice(h('div', linked(A.refusalText(audit, texts))), 'warning') : null,
    audit.status === 'failed' ? notice(audit.error, 'danger') : null,
    s.stop ? note(s.stop) : null,
    s.blocked && !refused ? note('blocked-page', s.blocked) : null,
    s.rateLimited && !refused && s.stop !== 'crawl-rate-limited' ? note('rate-limited-page', s.rateLimited) : null,
    s.lighthouseError ? notice(s.lighthouseError, 'warning') : null,
    !audit.settings.renderJavaScript && canRender() && issues.some((i) => i.type === 'javascript-rendering-suspected') ? notice(t('Some pages may need JavaScript to show their content. Start a new audit with Render JavaScript on to check them.'), 'accent') : null,
  ]
  const kpis = stats([
    { label: t('Health'), value: s.health ?? '–', hint: t('Pages without critical issues or warnings') },
    { label: t('Pages crawled'), value: formatNumber(pages.length) },
    { label: t('Average response'), value: s.avgMs ? `${formatNumber(s.avgMs)} ms` : '–' },
    s.added !== undefined ? { label: t('Since the audit before'), value: `+${s.added} / −${s.fixed}`, hint: t('new / fixed') } : null,
  ].filter(Boolean))
  // OpenSEO's overview: a severity bar, its legend, and how the crawl was set.
  const overview = h('div.seo-audit-mix',
    h('div.seo-audit-mix__bar', SEVERITIES.map((k) => (s[k] ? h(`i.is-${k}`, { style: { flexGrow: s[k] } }) : null))),
    h('ul.seo-audit-mix__legend', SEVERITIES.map((k) => h(`li.is-${k}`, h('b.ax-num', formatNumber(s[k] ?? 0)), ` ${t(PLURAL[k]).toLowerCase()}`))),
    h('p.seo-audit-facts', [externalLink(audit.startUrl), ...A.auditFacts(audit)].map((f) => h('span', f))))
  const byPage = Map.groupBy(issues, (i) => i.pageId)
  const list = [
    { id: 'issues', label: t('Issues'), count: issues.length, render: (p) => issuesTab(p, ctx, audit, pages, issues, texts) },
    { id: 'pages', label: t('Pages'), count: pages.length, render: (p) => p.append(pagesTable(ctx, audit, pages, byPage).node) },
    // A page keeps its first 500 links (pageRecords), so the count needs no read.
    { id: 'links', label: t('Links'), count: pages.reduce((n, p) => n + Math.min(500, (p.internalLinks ?? 0) + (p.externalLinks ?? 0)), 0), render: (p) => linksTab(p, ctx, audit, pages) },
    { id: 'speed', label: t('Lighthouse'), count: lighthouse.length || null, render: (p) => lighthouseTab(p, ctx, audit, pages, lighthouse) },
    audit.previousId ? { id: 'changes', label: t('Changes'), render: (p) => changesTab(p, ctx, audit, pages, issues, texts) } : null,
  ].filter(Boolean)
  replace(root, head, ...notes, kpis, overview, tabs(list, { active: ctx.route.query.tab }).node)
}

function runningView(root, ctx, head, audit) {
  const box = h('div.seo-audit-running')
  const PHASES = { discovering: 'Reading robots.txt and the sitemaps…', crawling: 'Crawling pages…', rendering: 'Comparing pages with JavaScript rendered…', finalizing: 'Checking links and duplicates…' }
  const draw = (a) => {
    const p = a.progress ?? {}
    const paused = p.pausedUntil > Date.now() ? notice(t('The site asked the crawler to slow down; it waits and carries on.'), 'warning') : null
    replace(box, h('p', t(PHASES[a.phase] ?? '')), progress(p.crawled ?? 0, Math.max(p.total ?? 0, 1), t('{n} of {total} pages', { n: formatNumber(p.crawled ?? 0), total: formatNumber(p.total ?? 0) })), paused,
      h('ul.seo-audit-recent', (p.recent ?? []).map((r) => h('li', h('span.ax-num', String(r.status)), ' ', displayPath(r.url, host(a)), r.title ? h('span.seo-muted', ` · ${r.title}`) : null))),
      h('p.ax-hint', t('The crawl carries on in the background when you close the app.')))
  }
  draw(audit)
  replace(root, head, box)
  const driver = A.startPageDriver()
  const onProgress = (a) => {
    if (a?.id !== audit.id) return
    if (a.status !== 'running') ctx.refresh()
    else draw(a)
  }
  driver.listeners.add(onProgress)
  return () => driver.listeners.delete(onProgress)
}

// OpenSEO's two ways: by issue type, or by page with the most serious first.
function issuesTab(panel, ctx, audit, pages, issues, texts) {
  if (!issues.length) return panel.append(empty('check', t('No issues found'), t('Every crawled page passed the checks.')))
  const views = { issue: byIssue(ctx, audit, pages, issues, texts) }
  const body = h('div', views.issue)
  panel.append(h('div.ax-cluster', h('span.ax-hint', t('Group by')), segmented([{ value: 'issue', label: t('Issue') }, { value: 'page', label: t('Page') }], 'issue', (v) => replace(body, (views[v] ??= byPage(ctx, audit, issues, texts))), t('Group by'))), body)
}

function byPage(ctx, audit, issues, texts) {
  return dataTable({
    name: 'issues-by-page',
    rows: issuesByPage(issues),
    onRow: (p) => p.pageId && ctx.go(`audit/${audit.id}/page/${p.pageId}`),
    columns: [
      { key: 'url', label: t('Page'), render: (p) => displayPath(p.url, host(audit)), csv: (p) => p.url },
      ...SEVERITIES.map((k) => num(k, PLURAL[k], { render: (p) => (p[k] ? badge(formatNumber(p[k]), SEVERITY[k][1]) : '') })),
      { key: 'types', label: t('Issues'), wrap: true, value: (p) => issueGroups(p.types, texts).map((g) => (g.count > 1 ? `${g.title} (${g.count})` : g.title)).join(', ') },
    ],
  }).node
}

function byIssue(ctx, audit, pages, issues, texts) {
  const byType = Map.groupBy(issues, (i) => i.type)
  const groups = issueGroups(Object.fromEntries([...byType].map(([k, v]) => [k, v.length])), texts)
  return h('div', SEVERITIES.map((sev) => {
    const mine = groups.filter((g) => g.severity === sev)
    return mine.length ? section(t(PLURAL[sev]), null, mine.map((g) => {
      const rows = byType.get(g.type)
      const body = h('div.seo-audit-issue__body')
      const open = () => {
        if (body.childElementCount) return
        const table = dataTable({ name: g.type, rows, compact: true, onRow: (i) => i.pageId && ctx.go(`audit/${audit.id}/page/${i.pageId}`), columns: [{ key: 'url', label: t('Page'), render: (i) => displayPath(i.url, host(audit)), csv: (i) => i.url }, { key: 'detail', label: t('Detail'), value: (i) => describeIssue(i.type, i.details, host(audit), texts) }] })
        const urls = [...new Set(rows.map((i) => i.url))]
        body.append(h('p', g.explanation), fixText(g.howToFix), isCrawlStop(g.type) ? null : h('div.ax-cluster',
          h('span.ax-hint', t('{n} of {total} pages', { n: formatNumber(urls.length), total: formatNumber(pages.length) })),
          button(t('Copy fix prompt'), { small: true, icon: 'copy', onclick: () => copy(issuePrompt({ host: host(audit), pageCount: pages.length }, g.type, rows, texts)) }),
          button(t('Copy URLs'), { small: true, ghost: true, onclick: () => copy(urls.join('\n'), t('URLs copied.')) }),
          askButton(t('/seo-audit Explain the “{issue}” issue on {site} ({n} pages) and how to fix it, most important pages first.', { issue: g.title, site: host(audit), n: formatNumber(urls.length) }))), table.node)
      }
      return h('details.seo-audit-issue', { ontoggle: open }, h('summary', sevBadge(g.severity), h('span.seo-audit-issue__title', g.title), h('span.ax-num.seo-muted', formatNumber(g.count))), body)
    })) : null
  }))
}

function pagesTable(ctx, audit, pages, byPage) {
  const indexability = (p) => (p.fetchClass !== 'ok' || p.status >= 300 ? t('Not a page') : !p.indexable ? 'noindex' : (p.canonical ?? p.headerCanonical ?? p.url) !== p.url ? t('Canonicalized') : t('Indexable'))
  return dataTable({
    name: 'audit-pages',
    rows: pages,
    filters: [{ key: 'status', type: 'choice' }, { key: 'indexable', type: 'choice' }, { key: 'depth', type: 'range' }, { key: 'wordCount', type: 'range' }, { key: 'ms', type: 'range' }, { key: 'imagesMissingAlt', type: 'range' }],
    onRow: (p) => ctx.go(`audit/${audit.id}/page/${p.id}`),
    columns: [
      { key: 'url', label: t('Page'), render: (p) => displayPath(p.url, host(audit)), csv: (p) => p.url },
      { key: 'status', label: t('Status'), value: (p) => (p.fetchClass === 'ok' ? `${String(p.status)[0]}xx` : p.fetchClass), render: (p) => (p.fetchClass === 'ok' ? String(p.status) : badge(p.fetchClass, 'warning')) },
      { key: 'title', label: t('Title') },
      num('depth', 'Depth'),
      num('ms', 'Response (ms)'),
      num('wordCount', 'Words'),
      num('h1Count', 'H1'),
      num('imagesMissingAlt', 'Images without alt'),
      num('inlinks', 'Inlinks'),
      num('internalLinks', 'Outlinks'),
      { key: 'indexable', label: t('Indexability'), value: indexability },
      num('issues', 'Issues', { value: (p) => byPage.get(p.id)?.length ?? 0 }),
    ],
  })
}

// Every link the crawl stored; only targets on the site were read, so a link elsewhere has no status.
async function linksTab(panel, ctx, audit, pages) {
  const { rows, total } = A.linkRows(await db.list('audit-link', { parentId: audit.id }), pages)
  const state = (l) => (l.status === null ? '' : typeof l.status !== 'number' ? t('Not read') : l.status >= 400 ? t('Broken') : l.status >= 300 ? t('Redirect') : 'OK')
  panel.append(rows.length < total ? notice(t('The table holds {n} of {total} links, broken ones first.', { n: formatNumber(rows.length), total: formatNumber(total) }), 'warning') : null, dataTable({
    name: `${host(audit)}-links`,
    rows,
    filters: [{ key: 'state', type: 'choice' }, { key: 'kind', type: 'choice' }, { key: 'nofollow', type: 'choice' }],
    onRow: (l) => ctx.go(`audit/${audit.id}/page/${l.pageId}`),
    columns: [
      { key: 'from', label: t('Source page'), render: (l) => displayPath(l.from, host(audit)) },
      { key: 'to', label: t('Link target'), render: (l) => displayPath(l.to, host(audit)) },
      { key: 'anchor', label: t('Anchor text') },
      { key: 'state', label: t('Status'), value: state, render: (l) => (l.status >= 400 ? badge(String(l.status), 'danger') : (l.status ?? '–')), csv: (l) => l.status },
      { key: 'kind', label: t('Type'), value: (l) => (l.internal ? t('Internal') : t('External')) },
      { key: 'nofollow', label: 'Nofollow', value: (l) => (l.nofollow ? 'nofollow' : '') },
    ],
  }).node)
}

const pct = (v) => (typeof v === 'number' ? h(`span.seo-audit-score.is-${scoreBand(v)}`, String(v)) : '–')

function lighthouseTab(panel, ctx, audit, pages, records) {
  const run = () => {
    const sample = selectSample(pages, audit.startUrl)
    return sample.length ? test(audit.id, sample, t('Lighthouse tests {n} pages on mobile and desktop.', { n: sample.length })) : toast(t('No page loaded well enough to test.'), 'danger')
  }
  const avg = lighthouseAverages(records)
  panel.append(
    h('div.ax-cluster', h('p.ax-hint', t('Lighthouse scores speed, accessibility, best practices and SEO for the start page and one page of each kind.')), button(t('Test with Lighthouse'), { small: true, onclick: run })),
    records.length ? stats(SCORES.map((k, i) => ({ label: t(['Performance', 'Accessibility', 'Best practices', 'SEO'][i]), value: avg[k] ?? '–' }))) : null,
    records.length ? lighthouseTable(records, audit) : null,
  )
}

function lighthouseTable(records, audit) {
  const score = (k) => ({ key: k, label: t({ performance: 'Perf.', accessibility: 'Access.', bestPractices: 'Best pr.', seo: 'SEO' }[k]), num: true, value: (r) => r.scores?.[k], render: (r) => pct(r.scores?.[k]) })
  const metric = (k, label) => ({ key: k, label, value: (r) => r.metrics?.[k]?.display ?? '' })
  return dataTable({
    name: 'lighthouse',
    rows: records,
    search: false,
    filters: [{ key: 'device', type: 'choice' }, { key: 'state', type: 'choice' }, { key: 'performance', type: 'range' }],
    onRow: (r) => r.state === 'done' && lighthouseDialog(r),
    columns: [{ key: 'url', label: t('Page'), render: (r) => displayPath(r.url, host(audit)) }, { key: 'device', label: t('Device'), value: (r) => t(r.device) }, { key: 'state', label: t('State'), value: (r) => t(r.state), render: (r) => r.error ?? t(r.state), csv: (r) => r.error ?? r.state }, ...SCORES.map(score), metric('lcp', 'LCP'), metric('cls', 'CLS'), metric('inp', 'INP'), metric('tbt', 'TBT'), metric('ttfb', 'TTFB')],
  }).node
}

function lighthouseDialog(r) {
  // Lighthouse writes Markdown links: their text only.
  const plain = (s) => String(s ?? '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  const METRICS = { fcp: 'First Contentful Paint', lcp: 'Largest Contentful Paint', tbt: 'Total Blocking Time', cls: 'Cumulative Layout Shift', si: 'Speed Index', inp: 'Interaction to Next Paint', ttfb: 'Server response time' }
  const CATEGORY = { performance: 'Performance', accessibility: 'Accessibility', 'best-practices': 'Best practices', seo: 'SEO' }
  // What fixing it would save, as OpenSEO shows it.
  const saves = (i) => [i.impactMs && `${formatNumber(Math.round(i.impactMs))} ms`, i.impactBytes && `${formatNumber(Math.round(i.impactBytes / 1024))} KB`].filter(Boolean).join(' · ')
  const of = (c) => (c === 'all' ? r.issues : r.issues.filter((i) => i.category === c))
  const list = h('div', issueList(r.issues))
  const csv = [['category', 'Category'], ['severity', 'Severity'], ['title', 'Issue'], ['displayValue', 'Value'], ['impactMs', 'Savings (ms)'], ['impactBytes', 'Savings (bytes)'], ['description', 'Description'], ['items', 'Items']].map(([key, label]) => ({ key, label }))
  void dialog({
    title: `${r.url} · ${t(r.device)}`,
    wide: true,
    body: h('div.ax-stack',
      h('dl.ax-pairs', Object.entries(METRICS).map(([k, label]) => h('div', h('dt', label), h('dd', r.metrics?.[k]?.display ?? '–')))),
      h('div.ax-cluster', h('h3', t('Opportunities')), r.issues.length ? button(t('Export CSV'), { small: true, ghost: true, icon: 'download', onclick: () => saveFile(`lighthouse-${r.device}.csv`, toCsv(csv, r.issues.map((i) => ({ ...i, items: i.items.join('\n') })))) }) : null),
      // A tab per category, as in OpenSEO.
      r.issues.length ? segmented([['all', t('All')], ...Object.entries(CATEGORY).map(([c, label]) => [c, t(label)])].map(([value, label]) => ({ value, label: `${label} (${of(value).length})` })), 'all', (c) => replace(list, issueList(of(c))), t('Category')) : null,
      list),
  })
  function issueList(issues) {
    return issues.length ? h('ul.seo-audit-list', issues.map((i) => h('li', sevBadge(i.severity), ' ', h('strong', plain(i.title)), [t(CATEGORY[i.category] ?? ''), plain(i.displayValue), saves(i) && t('saves {amount}', { amount: saves(i) })].filter(Boolean).map((x) => ` · ${x}`), h('p.ax-hint', plain(i.description)),
      i.items.length ? h('details', h('summary', t('Affected items ({n})', { n: i.items.length })), h('ul.seo-audit-list', i.items.map((x) => h('li', h('code', x))))) : null))) : h('p', t('Nothing to improve.'))
  }
}

async function changesTab(panel, ctx, audit, pages, issues, texts) {
  const diff = await A.compareWithPrevious(audit, issues, pages)
  if (!diff) return panel.append(h('p', t('The audit before is gone.')))
  const table = (rows, name) => dataTable({ name, rows, compact: true, columns: [{ key: 'issue', label: t('Issue'), value: (i) => issueInfo(i.type, texts).title }, { key: 'url', label: t('Page'), render: (i) => displayPath(i.url, host(audit)), csv: (i) => i.url }, { key: 'detail', label: t('Detail'), value: (i) => describeIssue(i.type, i.details, host(audit), texts) }] }).node
  panel.append(h('p.ax-hint', t('Compared with the audit of {date}.', { date: formatDate(diff.previous.startedAt) })), section(t('New issues ({n})', { n: diff.added.length }), null, table(diff.added, 'new-issues')), section(t('Fixed issues ({n})', { n: diff.fixed.length }), null, table(diff.fixed, 'fixed-issues')))
}

async function pageView(root, ctx, auditId, pageId) {
  const [audit, page, texts] = await Promise.all([db.get('audit', auditId), db.get('audit-page', pageId), issueTexts()])
  if (!audit || !page) return replace(root, failure(new Error(t('That page is not in this audit.'))))
  const [issues, linkRecs, records] = await Promise.all(['audit-issue', 'audit-link', 'lighthouse'].map((kind) => db.list(kind, { parentId: auditId })))
  const mine = issues.filter((i) => i.pageId === pageId || i.details?.targetUrl === page.url)
  const out = linkRecs.find((r) => r.id === pageId)
  // Links are stored as paths on their page's own host: compare in that form, not by parsing every link.
  const { host: pageHost, pathname, search } = new URL(page.url)
  const inbound = linkRecs.filter((r) => r.links.some((l) => l[0] === page.url || (l[0] === pathname + search && new URL(r.from).host === pageHost))).map((r) => r.from)
  const pair = (label, value) => (value === null || value === undefined || value === '' ? null : h('div', h('dt', t(label)), h('dd', String(value))))
  const lighthouse = records.filter((r) => r.pageId === pageId)
  replace(root,
    pageHead(displayPath(page.url, host(audit)), h('span', externalLink(page.url), ` · ${page.status || page.fetchClass}`), button(t('Back to the audit'), { ghost: true, onclick: () => ctx.go(`audit/${auditId}`) })),
    section(t('Issues'), null, mine.length ? h('ul.seo-audit-list', mine.map((i) => {
      const info = issueInfo(i.type, texts)
      return h('li', sevBadge(info.severity), ' ', h('strong', info.title), h('div', describeIssue(i.type, i.details, host(audit), texts) ?? ''), fixText(info.howToFix))
    })) : h('p', t('No issues on this page.'))),
    section(t('Details'), null, h('dl.ax-pairs',
      pair('Title', page.title && `${page.title} (${page.title.length})`), pair('Meta description', page.metaDescription && `${page.metaDescription} (${page.metaDescription.length})`), pair('H1', page.h1),
      pair('Canonical', page.canonical ?? page.headerCanonical), pair('Robots', [page.robotsMeta, page.xRobotsTag].filter(Boolean).join(' · ')), pair('Redirects to', page.redirectUrl),
      pair('Response time', `${formatNumber(page.ms)} ms`), pair('Click depth', page.depth), pair('In the sitemap', page.inSitemap ? t('Yes') : t('No')), pair('Words', page.wordCount),
      pair('Headings H1–H6', page.headings?.join(' / ')), pair('Images without alt', page.images ? `${page.imagesMissingAlt} / ${page.images}` : null), pair('Structured data', page.structuredData ? t('Yes') : null),
      pair('Open Graph title', page.ogTitle), pair('Open Graph description', page.ogDescription), pair('Open Graph image', page.ogImage),
      pair('Language versions (hreflang)', page.hreflang?.map(([lang, url]) => `${lang}: ${displayPath(url, host(audit))}`).join(', ')),
      pair('With JavaScript', page.renderCheck && (page.renderCheck.error ?? t('{words} words, {links} internal links', { words: page.renderCheck.words, links: page.renderCheck.links }))), pair('Error', page.error))),
    section(t('Links on this page ({n})', { n: out?.links.length ?? 0 }), null, out ? dataTable({ name: 'links-out', compact: true, rows: out.links.map((l, i) => ({ id: i, ...A.readLink(out, l) })), columns: [{ key: 'to', label: t('Link target') }, { key: 'anchor', label: t('Anchor text') }, { key: 'nofollow', label: 'Nofollow', value: (l) => (l.nofollow ? 'nofollow' : '') }] }).node : null),
    section(t('Linked from ({n})', { n: inbound.length }), null, h('ul.seo-audit-list', inbound.slice(0, 200).map((u) => h('li', displayPath(u, host(audit)))))),
    section(t('Lighthouse'), null, button(t('Test this page'), { small: true, onclick: () => test(auditId, [page], t('Lighthouse tests this page on mobile and desktop.')) }), lighthouse.length ? lighthouseTable(lighthouse, audit) : null),
  )
}

function issuesCsv(audit, issues, texts) {
  const columns = [{ key: 'type', label: 'Issue', value: (i) => issueInfo(i.type, texts).english }, { key: 'severity', label: 'Severity' }, { key: 'url', label: 'Page' }, { key: 'detail', label: 'Detail', value: (i) => describeIssue(i.type, i.details, host(audit), texts, { english: true }) }]
  return saveFile(`${host(audit)}-issues.csv`, toCsv(columns, issues))
}
