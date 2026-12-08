/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Dashboard: OpenSEO's getting-started steps, each area's overview card, this month's spending and recent activity. Never a paid call.
import { activeProvider, ensureKey } from '../../core/dfs.js'
import { formatAgo, formatMoney, formatNumber, t, wordsFor } from '../../core/i18n.js'
import { listProjects } from '../../core/projects.js'
import { button, h, pageHead, replace, section, useStyle } from '../../core/ui.js'
import { loadContext, patchContext } from '../context/logic.js'
import { featureLabel, overviews, spending } from '../projects/logic.js'
import { listReports } from '../reports/logic.js'
import { ASK, askButton, promptList } from '../reports/page.js'

const json = (name) => fetch(new URL(name, import.meta.url)).then((r) => r.json())
await wordsFor(import.meta.url)
useStyle(new URL('./style.css', import.meta.url).href)
// [id, label, detail, where]; a step is done when its area has data.
const STEPS = await json('./steps.json')
const AREAS = ['keywords', 'rank', 'audit', 'ai', 'local', 'google', 'domain', 'backlinks']

function stat(s) {
  const change = typeof s.change === 'number' ? (s.change ? `${s.change > 0 ? '+' : ''}${formatNumber(s.change)}` : '') : s.change
  return h('div.seo-dashboard-stat', h('div.ax-small.seo-muted', t(s.label)), h('div.seo-dashboard-value', s.value ?? '–'), change ? h(`div.ax-small${s.tone ? `.is-${s.tone}` : ''}`, change) : null)
}

export default async function render(root, ctx) {
  const { project } = ctx
  const base = `#/p/${encodeURIComponent(project.id)}/`
  const [cards, context, reports, spent, key, projects] = await Promise.all([overviews(project.id, AREAS), loadContext(project.id), listReports(project.id), spending(project.id), activeProvider({ fresh: true }).catch(() => null), listProjects()])
  const skipped = new Set(context.setupDismissed ?? [])
  // Skipping the last two steps counts as done, as in OpenSEO.
  const done = new Set([...cards.map((c) => c.area), key && 'key', context.sections?.business_overview && 'context', (reports.length || skipped.has('companion')) && 'companion', (projects.length > 1 || skipped.has('projects')) && 'projects'])
  const skip = async (id, on) => {
    on ? skipped.add(id) : skipped.delete(id)
    await patchContext(project.id, { setupDismissed: [...skipped] })
    ctx.refresh()
  }
  const start = ([id, , , where]) => (id === 'key' ? ensureKey({ ask: true }).then(() => (ctx.refreshKey(), ctx.refresh())) : (location.hash = where.startsWith('#') ? where : `${base}${where}`))
  const todo = STEPS.filter(([id]) => !done.has(id) && !skipped.has(id))
  const later = STEPS.filter(([id]) => !done.has(id) && skipped.has(id))
  const activity = [
    ...reports.slice(0, 5).map((r) => ({ at: r.updatedAt, text: h('a', { href: `${base}reports/${encodeURIComponent(r.id)}` }, r.title), what: t('Report') })),
    ...(context.researchLog ?? []).slice(-5).map((e) => ({ at: e.at, text: e.summary, what: t('Research log') })),
  ].sort((a, b) => b.at - a.at).slice(0, 8)
  replace(root,
    pageHead(project.name, project.domain, askButton(t(ASK.coach, { site: project.domain }), undefined, false)),
    todo.length || later.length ? section(t('Getting started'), t('{done} of {all} done', { done: STEPS.length - todo.length - later.length, all: STEPS.length }),
      h('ul.seo-dashboard-steps', todo.map((s) => h('li', h('span.seo-dashboard-todo', { 'aria-hidden': 'true' }), h('div.seo-form__grow', h('b', t(s[1])), h('div.ax-small.seo-muted', t(s[2]))),
        button(t(s[0] === 'key' ? 'Add key' : 'Start'), { small: true, primary: true, onclick: () => start(s) }), button(t('Skip for now'), { small: true, ghost: true, onclick: () => skip(s[0], true) })))),
      later.length ? h('p.ax-small.seo-muted', t('Skipped:'), ' ', later.map(([id, label]) => h('button.seo-chip', { type: 'button', title: t('Put back'), onclick: () => skip(id, false) }, t(label)))) : null) : null,
    cards.length ? h('div.seo-dashboard-cards', cards.map((c) => h('section.ax-card.seo-card.seo-dashboard-card',
      h('h2.ax-section__title', h('a', { href: `${base}${c.href}` }, c.title)),
      // An area with its own card (Search Console) fills it.
      c.panel ? c.panel(h('div')) : [
        c.stats?.length ? h('div.seo-dashboard-stats', c.stats.map(stat)) : null,
        c.note ? h('p.ax-small.seo-muted', c.note) : null,
        c.updatedAt ? h('p.ax-small.seo-muted', t('Updated {when}', { when: formatAgo(c.updatedAt) })) : null]))) : null,
    h('div.seo-grid2',
      section(t('Spending this month'), t('From your DataForSEO balance, for this project.'),
        h('p.seo-cost', formatMoney(spent.total)),
        h('ul.seo-dashboard-list', [...spent.byFeature].sort((a, b) => b[1] - a[1]).map(([f, c]) => h('li', h('span', featureLabel(f)), h('span.ax-num', formatMoney(c))))),
        h('a.ax-small', { href: '#/settings' }, t('All spending'))),
      section(t('Recent activity'), null, activity.length ? h('ul.seo-dashboard-list', activity.map((a) => h('li', h('span', a.text, h('span.ax-small.seo-muted', ` · ${a.what}`)), h('span.ax-small.seo-muted', formatAgo(a.at))))) : h('p.seo-muted', t('Nothing yet.')))),
    section(t('Ask your companion'), t('In any chat, it can research, track and audit this project, and save what it finds as a report.'), promptList(project)))
}
