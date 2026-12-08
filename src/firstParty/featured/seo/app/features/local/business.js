/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// One business (local/b/<id>): rankings by keyword and check, its Google profile and reviews (themes and reply drafts
// from Atelier's AI, which the person posts themselves); and a grid the companion ran alone (local/scan/<id>).
// Queued work is collected every few seconds while the page is open, and by the background job when it isn't.
import { barChart, sparkline } from '../../core/chart.js'
import * as db from '../../core/db.js'
import { formatAgo, formatDate, formatMoney, formatNumber, formatPercent, lang, plural, t, wordsFor } from '../../core/i18n.js'
import { dataTable } from '../../core/table.js'
import { badge, button, checkbox, confirm, confirmCost, dialog, empty, errorText, externalLink, failure, field, h, icon, notice, pageHead, progress, rankChange, replace, section, select, stats, tabs, textarea, toast } from '../../core/ui.js'
import { estimateText, trackDialog } from './add.js'
import { scanView, slug } from './grid.js'
import * as L from './logic.js'
import { crumb } from './page.js'

await wordsFor(import.meta.url)

const STARS = (n) => (n ? '★'.repeat(Math.max(0, Math.min(5, Math.round(n)))) : '–')
const spent = (out) => toast(out.cached ? t('From the cache, no cost.') : t('Spent {cost}.', { cost: formatMoney(out.cost ?? 0) }), 'success')
const tags = (list) => h('div.seo-local-tags', list.map((x) => h('span.seo-local-tag', x)))
const sameGrid = (a, b) => a && b && a.gridSize === b.gridSize && a.spacingKm === b.spacingKm && L.distanceKm(a.center, b.center) < 0.05
const choose = (label, options, value, set) => field(t(label), select(options.map((o) => (Array.isArray(o) ? { value: o[0], label: t(o[1]) } : { value: o, label: String(o) })), value, set))

/** Runs work() every 5 s while it says there is more. */
function poller(work) {
  let timer = 0
  let alive = true
  const run = async () => {
    timer = 0
    if (alive && (await work().catch(() => true)) && alive) timer = setTimeout(run, 5000)
  }
  return { start: () => alive && !timer && (timer = setTimeout(run, 1500)), stop: () => ((alive = false), clearTimeout(timer)) }
}

export default async function renderBusiness(root, ctx, id) {
  const project = ctx.project
  let b = await db.get('business', id)
  if (!b || b.projectId !== project.id) return void replace(root, crumb(ctx), failure(new Error(t('That business is gone.'))))
  const unit = await L.distanceUnit(project)
  const panels = {}
  const sel = { keyword: ctx.route.query.keyword ?? null, scanId: null, compareId: null }
  const o = { depth: 50, sortBy: 'newest', otherSources: false }
  const head = h('div')
  const meter = h('div')
  let shown = null
  const reload = async () => (b = (await db.get('business', b.id)) ?? b)
  const redraw = (key) => panels[key] && Promise.resolve().then(() => draws[key](panels[key])).catch((err) => replace(panels[key], failure(err)))
  const active = async () => (await L.listScans(project.id, { businessId: b.id })).filter(L.isActive)

  const poll = poller(async () => {
    const running = await active()
    let more = false
    if (running.length) {
      const res = await L.collectScans({ scanIds: running.map((s) => s.id), deadline: Date.now() + 4000 })
      more = res.pending > 0
      if (!more) redraw('rankings')
      else if (shown && running.some((s) => s.id === shown.scan.id)) {
        shown.scan = await db.get('local-scan', shown.scan.id)
        shown.view.update(shown.scan, await L.scanPoints(shown.scan.id))
      }
      await drawMeter()
    }
    const before = Object.keys(b.pending ?? {})
    if (before.length) {
      b = await L.collectBusinessTasks(b)
      for (const kind of before.filter((k) => !b.pending?.[k])) redraw(kind)
      more ||= Object.keys(b.pending ?? {}).length > 0
    }
    return more
  })

  async function drawMeter() {
    const running = await active()
    const total = running.reduce((n, s) => n + s.gridSize ** 2, 0)
    const done = running.reduce((n, s) => n + (s.summary?.completed ?? 0) + (s.summary?.failed ?? 0), 0)
    replace(meter, running.length ? Object.assign(progress(done, total, t('Checking {done} of {total} searches', { done, total })), { title: L.takes(L.checkEstimate(running[0], running.length)) }) : '')
  }

  async function check(keywords) {
    const e = L.checkEstimate(b, keywords?.length ?? b.keywords.length)
    if (!(await confirmCost(`${t('Check {k} from {p} points around {name}.', { k: plural(e.keywords, '{n} keyword', '{n} keywords'), p: e.points, name: b.title })} ${L.takes(e)}`, e.costUsd))) return
    try {
      const out = await L.startCheck(b.id, { keywords })
      if (!out.already) toast(`${t('Check started. Spent {cost}.', { cost: formatMoney(out.cost) })} ${L.takes(e)}`, 'success')
      Object.assign(sel, { scanId: null, compareId: null })
    } catch (err) {
      toast(errorText(err), 'danger')
    }
    await reload()
    drawHead()
    redraw('rankings')
    await drawMeter()
    poll.start()
  }

  function drawHead() {
    const sub = [b.address, b.tracked ? L.areaLabel(b, unit) : null, b.tracked ? t('Mobile searches') : null].filter(Boolean).join(' · ')
    const edit = async () => (await trackDialog(ctx, b, unit, t('Edit tracking'))) && (await reload(), drawHead(), redraw('rankings'))
    replace(head, pageHead(b.title, sub, ...(b.tracked
      ? [button(t('Edit tracking'), { onclick: edit }), button(t('Check rankings'), { primary: true, icon: 'play', onclick: () => check() })]
      : [Number.isFinite(b.latitude) ? button(t('Track this business'), { primary: true, icon: 'pin', onclick: async () => (await trackDialog(ctx, b, unit)) && ctx.refresh() }) : null])))
  }

  async function drawRankings(panel) {
    shown?.view.destroy()
    shown = null
    const scans = await L.listScans(project.id, { businessId: b.id })
    if (!scans.length) return void replace(panel, empty('map', t('No rankings yet'), estimateText(b.keywords?.length ?? 0, b.gridSize), b.tracked ? button(t('Check rankings'), { primary: true, icon: 'play', onclick: () => check() }) : null))
    const latest = L.latestByKeyword(scans)
    const keywords = [...new Set([...(b.keywords ?? []), ...latest.keys()])]
    if (!latest.has(sel.keyword)) sel.keyword = keywords.find((k) => latest.has(k))
    const mine = scans.filter((s) => s.keyword === sel.keyword)
    const scan = mine.find((s) => s.id === sel.scanId) ?? latest.get(sel.keyword)
    const comparable = mine.filter((s) => s.at < scan.at && s.summary?.completed && sameGrid(s, scan))
    const earlier = sel.compareId === 'none' ? null : (comparable.find((s) => s.id === sel.compareId) ?? comparable[0] ?? null)
    const [points, earlierPoints] = await Promise.all([L.scanPoints(scan.id), earlier && L.scanPoints(earlier.id)])
    const view = scanView(scan, points, { unit, earlier: earlierPoints, earlierSummary: earlier?.summary, storefront: { lat: b.latitude, lng: b.longitude, title: b.title } })
    shown = { scan, view }
    const pick = (changes) => (Object.assign(sel, changes), redraw('rankings'))
    const at = (s) => formatDate(s.at, { time: true })
    const when = (s) => `${at(s)}${s.status === 'completed' ? '' : ` · ${t(s.status)}`}`
    const failed = sel.scanId ? null : L.failedNewest(mine, scan)
    replace(panel,
      h('div.seo-form.seo-local-controls',
        choose('Keyword', [...latest.keys()], sel.keyword, (v) => pick({ keyword: v, scanId: null, compareId: null })),
        field(t('Scan'), select(mine.map((s) => ({ value: s.id, label: when(s) })), scan.id, (v) => pick({ scanId: v, compareId: null }))),
        field(t('Compare with'), select([{ value: 'none', label: '–' }, ...comparable.map((s) => ({ value: s.id, label: when(s) }))], earlier?.id ?? 'none', (v) => pick({ compareId: v }))),
        b.tracked && b.keywords.includes(sel.keyword) ? button(t('Check this keyword'), { icon: 'play', onclick: () => check([sel.keyword]) }) : null),
      failed ? notice(`${failed.error ?? t('The check on {time} returned no rankings.', { time: at(failed) })} ${t('These results are from {time}.', { time: at(scan) })}`, 'warning') : null,
      view.node, keywordTables(scans, keywords, pick, scan.id))
  }

  function keywordTables(scans, keywords, pick, open) {
    const rows = keywords.map((k) => {
      const done = scans.filter((s) => s.keyword === k && s.summary?.completed)
      const before = done.find((s, i) => i > 0 && sameGrid(s, done[0]))
      return { key: k, keyword: k, avg: done[0]?.summary.averageTotalRank ?? null, found: done[0]?.summary.averageRank ?? null, top3: done[0]?.summary.top3Percent ?? null, before: before?.summary.averageTotalRank ?? null, at: done[0]?.at ?? null, trend: done.slice(0, 12).reverse().map((s) => s.summary.averageTotalRank) }
    })
    const checks = L.groupChecks(scans).filter((c) => c.status !== 'running').slice(0, 8)
    const scanOf = (c, k) => c.scans.find((s) => s.keyword === k)
    const avg = (s) => (s?.summary?.completed ? s.summary.averageTotalRank : null)
    // A history cell opens that check on the map.
    const show = (s) => pick({ keyword: s.keyword, scanId: s.id, compareId: null }).then(() => panels.rankings.scrollIntoView({ behavior: 'smooth' }))
    const note = (k, n = L.keywordNote(scans, k)) => n && h('span.seo-local-note', { title: n.title, 'data-bad': n.bad }, n.text)
    return h('div.ax-stack',
      section(t('Keywords'), null, dataTable({
        name: slug(`local-keywords-${b.title}`), compact: true, search: false, sort: { key: 'avg', dir: 'asc' }, onRow: (r) => r.at && pick({ keyword: r.keyword, scanId: null, compareId: null }),
        columns: [
          { key: 'keyword', label: t('Keyword'), render: (r) => [r.keyword, note(r.keyword)] },
          { key: 'avg', label: t('Average position'), num: true, render: (r) => (r.avg === null ? '–' : rankChange(r.before, r.avg)) },
          { key: 'found', label: t('Average rank'), num: true, digits: 1 },
          { key: 'top3', label: t('In the top 3'), num: true, render: (r) => (r.top3 === null ? '–' : `${r.top3}%`) },
          { key: 'trend', label: t('Trend'), sortable: false, export: false, render: (r) => sparkline(r.trend, { invert: true }) },
          { key: 'at', label: t('Last checked'), render: (r) => (r.at ? formatAgo(r.at) : '–'), csv: (r) => (r.at ? new Date(r.at).toISOString() : '') },
        ],
        rows,
      }).node),
      checks.length > 1 ? section(t('History (average position per check)'), null, dataTable({
        name: slug(`local-history-${b.title}`), compact: true, search: false,
        columns: [{ key: 'keyword', label: t('Keyword') }, ...checks.map((c) => ({ key: c.checkId, label: formatDate(c.at, { short: true }), num: true, value: (r) => avg(scanOf(c, r.keyword)), render: (r, s = scanOf(c, r.keyword)) => (s
          ? h('button.seo-local-hcell', { type: 'button', title: t('Open on the map'), 'aria-pressed': String(s.id === open), 'data-bad': s.status === 'failed', onclick: () => show(s) }, s.status === 'failed' ? t('Failed') : formatNumber(avg(s)))
          : '–') }))],
        rows: keywords.map((k) => ({ key: k, keyword: k })),
      }).node) : null)
  }

  // ---- reviews: a queued fetch, collected by the poll above or the job ----
  async function drawReviews(panel) {
    const reviews = (await db.list('review', { parentId: b.id })).sort((x, y) => (y.time ?? 0) - (x.time ?? 0))
    const pending = Boolean(b.pending?.reviews)
    const go = button(t('Fetch'), { primary: !b.reviewsAt, icon: 'download', disabled: pending, onclick: async () => {
      if (!(await confirmCost(t('Fetch {what} of {name}.', { what: plural(o.depth, '{n} review', '{n} reviews'), name: b.title }), L.costOf.reviews(o.depth, o.otherSources)))) return
      go.disabled = true
      try {
        const out = await L.requestReviews(b, project, o)
        await reload()
        toast(t('Queued. Spent {cost}.', { cost: formatMoney(out.cost) }), 'success')
        poll.start()
      } catch (err) {
        toast(errorText(err), 'danger')
      }
      redraw('reviews')
    } })
    const bar = [
      h('div.seo-form.seo-local-controls',
        choose('How many', [20, 50, 100, 200], o.depth, (v) => (o.depth = Number(v))),
        choose('Order', [['newest', 'Newest first'], ['highest_rating', 'Highest rated'], ['lowest_rating', 'Lowest rated'], ['relevant', 'Most relevant']], o.sortBy, (v) => (o.sortBy = v)),
        checkbox(t('Include other review sites'), o.otherSources, (v) => (o.otherSources = v)),
        go, h('small.seo-muted', b.reviewsAt ? t('Fetched {ago}', { ago: formatAgo(b.reviewsAt) }) : t('Not fetched yet'))),
      pending ? notice(t('Collecting from Google, usually within a minute. You can leave this page.')) : null,
      b.reviewsError ? notice(b.reviewsError, 'danger') : null,
    ]
    if (!reviews.length) return void replace(panel, ...bar)
    const rs = L.reviewStats(reviews)
    const dist = b.profile?.distribution ?? rs.distribution
    const rating = b.profile?.rating ?? b.rating
    replace(panel, ...bar,
      stats([
        { label: t('Rating'), value: rating ? `${formatNumber(rating)} ★` : '–', hint: plural(b.profile?.reviews ?? b.reviewsTotal ?? rs.count, '{n} review', '{n} reviews') },
        { label: t('Last 30 days'), value: formatNumber(rs.last30), hint: t('of {n} fetched', { n: rs.count }) },
        { label: t('Owner replied'), value: formatPercent(rs.responseRate, 0) },
        { label: t('Reply time'), value: rs.medianReplyDays === null ? '–' : t('{n} days (median)', { n: formatNumber(rs.medianReplyDays) }) },
        { label: t('Low ratings unanswered'), value: formatNumber(rs.unansweredLow), hint: '1–3 ★' },
      ]),
      h('div.seo-local-cols',
        section(t('Rating'), null, barChart({ horizontal: true, format: formatNumber, bars: [5, 4, 3, 2, 1].map((s) => ({ label: `${s} ★`, value: dist[s] ?? 0, color: L.heat([16, 10, 6, 3, 1][s - 1]).fill })) })),
        section(t('Words customers use'), null, tags(L.reviewKeywords(reviews).map((w) => `${w.term} · ${w.count}`)))),
      themes(reviews),
      section(t('Reviews'), null, dataTable({
        name: slug(`local-reviews-${b.title}`), filters: [{ key: 'rating', type: 'choice' }, { key: 'reply', type: 'choice' }],
        columns: [
          { key: 'time', label: t('When'), render: (r) => (r.time ? formatDate(r.time) : (r.timeAgo ?? '–')), csv: (r) => (r.time ? new Date(r.time).toISOString() : r.timeAgo) },
          { key: 'rating', label: t('Rating'), num: true, render: (r) => h('span.seo-local-stars', STARS(r.rating)) },
          { key: 'author', label: t('Author'), render: (r) => [r.author ?? '–', r.localGuide ? h('small.seo-muted', ' · Local Guide') : null] },
          { key: 'text', label: t('Review'), wrap: true, render: (r) => h('span.seo-local-clip', { title: r.text }, r.text || '–') },
          { key: 'reply', label: t('Reply'), value: (r) => t(r.reply ? 'Replied' : 'Unanswered'), render: (r) => (r.reply ? badge(t('Replied'), 'success') : badge(t('Unanswered'), r.rating <= 3 ? 'warning' : undefined)) },
          ...(reviews.some((r) => r.source !== 'Google') ? [{ key: 'source', label: t('Source') }] : []),
          { key: 'act', label: '', sortable: false, export: false, render: (r) => button(t('Draft reply'), { small: true, ghost: true, icon: 'sparkle', onclick: () => draftReply(r) }) },
        ],
        rows: reviews,
      }).node))
  }

  function themes(reviews) {
    const box = h('div')
    const draw = (th = b.themes) => replace(box, ...(th ? [
      h('p.seo-local-prose', th.summary, h('small.seo-muted', ` (${plural(th.count, '{n} review', '{n} reviews')}, ${formatAgo(th.at)})`)),
      h('div.seo-local-cols', [['Praise', th.praise], ['Complaints', th.complaints]].map(([label, list]) => h('div', h('h4', t(label)), h('ul', (list ?? []).map((x) => h('li', h('strong', x.theme), x.mentions ? ` · ${x.mentions}` : '', x.quote ? h('q.seo-muted', ` ${x.quote}`) : null)))))),
      th.suggestions?.length ? h('div', h('h4', t('What to do')), h('ul', th.suggestions.map((s) => h('li', s)))) : null,
    ] : []))
    const go = button(t('Summarise with AI'), { icon: 'sparkle', onclick: async () => {
      go.disabled = true
      try {
        const { prompt, options } = L.themesRequest(b, reviews, lang)
        const out = await globalThis.atelier.ai.json(prompt, options)
        b = await db.update('business', b.id, (x) => ({ ...x, themes: { at: Date.now(), count: reviews.length, summary: String(out?.summary ?? ''), praise: out?.praise ?? [], complaints: out?.complaints ?? [], suggestions: out?.suggestions ?? [] } }))
        draw()
      } catch (err) {
        toast(errorText(err), 'danger')
      }
      go.disabled = false
    } })
    draw()
    return section(t('Themes'), null, h('div', go), box)
  }

  async function draftReply(r) {
    const box = textarea({ value: r.draft ?? '', rows: 7 })
    const keep = async () => (r.draft = (await db.update('review', r.id, (x) => ({ ...x, draft: box.value })))?.draft)
    const write = async () => {
      gen.disabled = true
      box.placeholder = t('Writing…')
      try {
        const { prompt, options } = L.replyRequest(b, r)
        box.value = String((await globalThis.atelier.ai.ask(prompt, options)) ?? '').trim()
        await keep()
      } catch (err) {
        toast(errorText(err), 'danger')
      }
      gen.disabled = false
    }
    const gen = button(t('Write again'), { icon: 'sparkle', onclick: write })
    if (!r.draft) void write()
    await dialog({ title: t('Draft reply'), actions: [], body: (close) => h('div.ax-stack',
      h('blockquote.seo-local-quote', h('span.seo-local-stars', STARS(r.rating)), ' ', r.text || '–'), box, h('p.ax-hint', t('Atelier never posts replies. Copy the draft and post it in Google Business Profile.')),
      h('div.ax-dialog__actions', button(t('Close'), { onclick: () => close(null) }), gen, button(t('Copy'), { primary: true, icon: 'copy', onclick: async () => {
        await globalThis.atelier?.clipboard?.write(box.value)
        toast(t('Copied'), 'success')
      } }))) })
    if (box.value !== (r.draft ?? '')) await keep()
  }

  function drawProfile(panel) {
    const p = b.profile
    const go = button(t('Fetch'), { primary: !p, icon: 'download', onclick: async () => {
      if (!(await confirmCost(t('Fetch {what} of {name}.', { what: t('Profile'), name: b.title }), L.costOf.profile()))) return
      go.disabled = true
      try {
        const out = await L.fetchProfile({ ...L.businessQuery(b, project), projectId: project.id, fresh: Boolean(p) })
        if (out.profile) b = (await L.saveProfile(project.id, out.profile)) ?? b
        out.profile ? spent(out) : toast(t('Google has no profile for this business.'), 'warning')
      } catch (err) {
        toast(errorText(err), 'danger')
      }
      drawHead()
      redraw('profile')
    } })
    const bar = h('div.seo-form.seo-local-controls', go, h('small.seo-muted', p ? t('Fetched {ago}', { ago: formatAgo(b.profileAt) }) : t('Not fetched yet')), p?.checkUrl ? externalLink(p.checkUrl, t('Open on Google')) : null)
    if (!p) return void replace(panel, bar)
    const checks = L.profileChecks(p, { domain: project.domain })
    const row = (label, value) => (value ? [h('dt', t(label)), h('dd', value)] : null)
    const groups = (o, off) => Object.entries(o).filter(([, v]) => v.length).map(([g, v]) => h('div', h('h4', g.replace(/_/g, ' ')), tags(v.map((x) => (off ? '✕ ' : '') + x.replace(/_/g, ' ')))))
    replace(panel, bar,
      stats([
        { label: t('Profile complete'), value: `${L.completeness(checks)}%` },
        { label: t('Rating'), value: p.rating === null ? '–' : `${formatNumber(p.rating)} ★` },
        { label: t('Reviews'), value: formatNumber(p.reviews) },
        { label: t('Photos'), value: formatNumber(p.photos) },
      ]),
      section(t('What the profile has'), null, h('ul.seo-local-checks', checks.map((c) => h(`li.${c.ok ? 'is-ok' : 'is-miss'}`, icon(c.ok ? 'check' : 'alert'), h('span', h('strong', c.label), c.detail ? h('small', ` ${c.detail}`) : null))))),
      h('div.seo-local-cols',
        section(t('Details'), null, h('dl.seo-local-facts',
          row('Category', [p.category, ...p.categories].filter(Boolean).join(', ')), row('Address', p.address), row('Phone', p.phone),
          row('Website', p.url && externalLink(p.url, p.domain ?? p.url)), row('Status', p.status?.replace(/_/g, ' ')), row('Claimed', p.claimed === null ? null : t(p.claimed ? 'Yes' : 'No')),
          row('CID', p.cid), row('Place ID', p.placeId)), p.description ? h('p.seo-local-prose', p.description) : null),
        p.hours ? section(t('Opening hours'), null, h('dl.seo-local-facts', Object.entries(p.hours).flatMap(([d, slots], i) => [h('dt', new Intl.DateTimeFormat(lang, { weekday: 'long', timeZone: 'UTC' }).format(Date.UTC(2024, 0, 1 + i))), h('dd', slots.join(', ') || t('Closed'))]))) : null),
      Object.keys(p.attributes).length ? section(t('Attributes'), null, groups(p.attributes), Object.keys(p.missing).length ? [h('h4', t('Not offered')), groups(p.missing, true)] : null) : null,
      p.topics.length ? section(t('Topics in reviews'), null, tags(p.topics.map(([k, n]) => `${k} · ${n}`))) : null,
      p.links.length || p.alsoSearch.length ? section(t('Links and similar places'), null, h('ul.seo-local-links',
        p.links.map((l) => h('li', externalLink(l.url, l.title ?? l.type ?? l.url))),
        p.alsoSearch.map((x) => h('li', x.cid ? externalLink(`https://www.google.com/maps?cid=${encodeURIComponent(x.cid)}`, x.title) : x.title, x.rating ? ` · ${x.rating} ★` : '')))) : null)
  }

  const draws = { rankings: drawRankings, profile: drawProfile, reviews: drawReviews }
  const list = [b.tracked || (await L.listScans(project.id, { businessId: b.id })).length ? 'rankings' : null, 'profile', 'reviews'].filter(Boolean)
  const labels = { rankings: 'Rankings', profile: 'Profile', reviews: 'Reviews' }
  const set = tabs(list.map((key) => ({ id: key, label: t(labels[key]), render: (panel) => ((panels[key] = panel), redraw(key)) })), {
    active: list.includes(ctx.route.query.tab) ? ctx.route.query.tab : list[0],
    onChange: (tab) => history.replaceState(null, '', ctx.href('local', `b/${b.id}`, { tab })),
  })
  drawHead()
  replace(root, crumb(ctx), head, meter, set.node)
  await drawMeter()
  poll.start()
  return () => {
    poll.stop()
    shown?.view.destroy()
  }
}

/** A grid the companion ran without a tracked business; one of a tracked business opens on its page. */
export async function renderScan(root, ctx, id) {
  let scan = await db.get('local-scan', id)
  if (!scan || scan.projectId !== ctx.project.id) return void replace(root, crumb(ctx), failure(new Error(t('That business is gone.'))))
  if (scan.businessId && (await db.get('business', scan.businessId))) return void ctx.go(`local/b/${scan.businessId}?keyword=${encodeURIComponent(scan.keyword)}`, { replaceHistory: true })
  const unit = await L.distanceUnit(ctx.project)
  const known = await L.findBusiness(ctx.project.id, scan.target)
  const view = scanView(scan, await L.scanPoints(id), { unit, storefront: known && { lat: known.latitude, lng: known.longitude, title: known.title } })
  const track = async () => {
    const m = scan.matched ?? {}
    const b = await trackDialog(ctx, { ...known, title: known?.title ?? m.title ?? scan.title, cid: scan.target.cid ?? m.cid, placeId: scan.target.placeId ?? m.placeId, keywords: [...(known?.keywords ?? []), scan.keyword], gridSize: scan.gridSize, spacingKm: scan.spacingKm, center: scan.center, tracked: false, id: undefined }, unit)
    if (b) ctx.go(`local/b/${b.id}`)
  }
  const del = async () => {
    if (L.isActive(scan) || !(await confirm(t('Delete this scan?'), scan.keyword))) return
    await L.deleteScan(scan.id)
    ctx.go('local')
  }
  replace(root, crumb(ctx), pageHead(`${t('Grid scan')}: ${scan.keyword}`, [scan.title, L.areaLabel(scan, unit), formatDate(scan.at, { time: true })].filter(Boolean).join(' · '),
    !known?.tracked && (scan.target.cid || scan.target.placeId || scan.matched) ? button(t('Track this business'), { icon: 'pin', onclick: track }) : null,
    button('', { ghost: true, icon: 'trash', title: t('Delete'), onclick: del })), view.node)
  const poll = poller(async () => {
    const res = await L.collectScans({ scanIds: [scan.id], deadline: Date.now() + 4000 })
    scan = await db.get('local-scan', scan.id)
    view.update(scan, await L.scanPoints(scan.id))
    return res.pending > 0
  })
  if (L.isActive(scan)) poll.start()
  return () => {
    poll.stop()
    view.destroy()
  }
}
