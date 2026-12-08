/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Projects (#/projects, ?new=1 opens the form) and the setup flow OpenSEO runs after one is made: read the site, review every line, save what is missing.
import { activeProvider, bareDomain } from '../../core/dfs.js'
import { formatAgo, formatMoney, t, wordsFor } from '../../core/i18n.js'
import { defaultMarket } from '../../core/markets.js'
import { deleteProject, listProjects, setArchived } from '../../core/projects.js'
import { dataTable } from '../../core/table.js'
import { badge, button, checkbox, confirm, confirmCost, dialog, errorText, field, h, input, notice, pageHead, replace, section, textarea, toast, useStyle } from '../../core/ui.js'
import { loadContext, logResearch } from '../context/logic.js'
import { marketFields } from '../keywords/page.js'
import { ASK, askCompanion } from '../reports/page.js'
import { COMPETITOR_LOOKUP_USD, createProjectChecked, marketLabel, researchWebsite, saveWebsiteSetup, spending } from './logic.js'

await wordsFor(import.meta.url)
useStyle(new URL('./style.css', import.meta.url).href)

// OpenSEO's "Have a list of websites?": a project per site in the form's market, skipping sites that have one; or your companion sets each up in its own market.
function listForm(ctx, market, done) {
  const list = textarea({ rows: 4, placeholder: 'example.com\nexample.org' })
  const problem = h('p.seo-projects-problem', { role: 'alert' })
  const addAll = async () => {
    const failed = []
    let made = 0
    for (const domain of new Set(list.value.split(/[\s,;]+/).map(bareDomain).filter(Boolean))) await createProjectChecked({ domain, ...market }).then(() => made++, (err) => failed.push(errorText(err)))
    problem.textContent = failed.join(' ')
    if (made) toast(t('Projects added: {n}', { n: made }), 'success')
    if (made && !failed.length) done()
    if (made) ctx.go('/projects')
  }
  return h('details.seo-projects-bulk', h('summary', t('Have a list of websites?')), field(t('Websites, one per line'), list), problem,
    h('div.ax-cluster', button(t('Add them all'), { onclick: addAll }), button(t('Ask your companion'), { icon: 'chat', onclick: () => askCompanion(`${t(ASK.projects)}\n\n${list.value.trim() || t(ASK.list)}`) })))
}

function projectForm(ctx, done = () => {}, from = null) {
  const site = input({ placeholder: 'example.com', required: true })
  const name = input({ placeholder: t('Optional. Defaults to the website.') })
  // As in OpenSEO, a new project starts in the market of the one used last.
  const market = from ? { locationCode: from.locationCode, languageCode: from.languageCode } : defaultMarket()
  let setup = true
  const problem = h('p.seo-projects-problem', { role: 'alert' })
  const submit = async (e) => {
    e.preventDefault()
    try {
      const p = await createProjectChecked({ domain: site.value, name: name.value, ...market })
      done()
      ctx.go(`/p/${encodeURIComponent(p.id)}/${setup ? 'project-settings/setup' : 'dashboard'}`)
    } catch (err) {
      problem.textContent = errorText(err)
    }
  }
  queueMicrotask(() => site.focus())
  return h('form.ax-stack.seo-projects-form', { onsubmit: submit },
    field(t('Website'), site), field(t('Project name'), name), marketFields(market, { places: false }),
    h('p.ax-hint', t('Search data comes from this country, in this language. You can change it later.')),
    checkbox(t('Draft the setup from the website next'), setup, (v) => (setup = v)),
    problem, h('div.ax-cluster', button(t('Create project'), { primary: true, type: 'submit' })), listForm(ctx, market, done))
}

const newProject = (ctx, from) => dialog({ title: t('New project'), actions: [], body: (close) => projectForm(ctx, () => close(true), from) })

// OpenSEO's Archived section: restore a project, or delete it for good.
async function archived(ctx) {
  const list = await listProjects({ archived: true })
  const done = (text) => (toast(text, 'success'), ctx.refresh())
  const remove = async (p) => (await confirm(t('Delete “{name}” for good?', { name: p.name }), t('Its research, trackers, audits, reports and context go with it. This can’t be undone.'), { label: t('Delete permanently') })) && deleteProject(p.id).then(() => done(t('Project deleted')))
  return list.length ? section(t('Archived'), t('Archived projects keep their data and stop scheduled checks.'), h('ul.seo-projects-picks', list.map((p) => h('li.seo-projects-archived', h('span.seo-muted', p.name, ' · ', p.domain), h('span.ax-spacer'),
    button(t('Restore'), { small: true, onclick: () => setArchived(p.id, false).then(() => done(t('Project restored'))) }), button(t('Delete'), { small: true, ghost: true, onclick: () => remove(p) }))))) : null
}

export default async function render(root, ctx) {
  const projects = await listProjects()
  if (!projects.length) return replace(root, section(t('Start with your website'), t('Add the site you want to be found for. Everything you research stays on this computer.'), projectForm(ctx)), await archived(ctx))
  const spent = (await spending()).byProject
  const table = dataTable({
    name: 'projects',
    rows: projects,
    onRow: (p) => ctx.go(`/p/${encodeURIComponent(p.id)}`),
    columns: [
      { key: 'name', label: t('Project name'), render: (p) => h('a', { href: `#/p/${encodeURIComponent(p.id)}` }, p.name) },
      { key: 'domain', label: t('Website') },
      { key: 'market', label: t('Market'), value: (p) => marketLabel(p.locationCode, p.languageCode) },
      { key: 'spent', label: t('Spent this month'), num: true, value: (p) => spent.get(p.id) ?? 0, render: (p) => formatMoney(spent.get(p.id) ?? 0) },
      { key: 'openedAt', label: t('Last opened'), num: true, render: (p) => formatAgo(p.openedAt ?? p.createdAt) },
    ],
  })
  replace(root, pageHead(t('Projects'), t('Each project is one website and the market you want it found in.'), button(t('New project'), { primary: true, icon: 'plus', onclick: () => newProject(ctx, projects[0]) })), table.node, await archived(ctx))
  if (ctx.route.query.new) {
    history.replaceState(null, '', '#/projects')
    void newProject(ctx, projects[0])
  }
}

const STEPS = [['read', 'Reading your website'], ['google', 'Checking Google for competitors'], ['write', 'Writing the draft']]

// Project settings › Set up from your website (#/p/<id>/project-settings/setup).
export async function setupView(root, ctx) {
  const { project } = ctx
  const canGoogle = !(await loadContext(project.id)).competitors?.length && Boolean(await activeProvider().catch(() => null))
  let google = false
  const body = h('div.ax-stack')
  const run = async () => {
    if (google && !(await confirmCost(t('Look up which sites rank for the same keywords as {site} on Google.', { site: project.domain }), COMPETITOR_LOOKUP_USD))) return
    const steps = h('ol.seo-projects-steps')
    const mark = (id) => {
      const at = STEPS.findIndex((s) => s[0] === id)
      replace(steps, STEPS.map(([sid, label], i) => (sid === 'google' && !google ? null : h(`li.${i < at ? 'is-done' : i === at ? 'is-active' : 'is-todo'}`, i === at ? h('span.seo-spinner') : null, t(label)))))
    }
    mark('read')
    replace(body, steps)
    try {
      review(await researchWebsite(project, { ask: true, google, onStep: mark }))
    } catch (err) {
      replace(body, notice(errorText(err), 'danger'), h('div.ax-cluster', button(t('Read again'), { onclick: run })))
    }
  }
  const review = (draft) => {
    const keep = new Set([...draft.competitors.map((c) => c.domain), ...draft.suggestedTopics.map((x) => `topic:${x.name}`), ...draft.suggestedKeywords.map((k) => `kw:${k}`)])
    const tick = (key) => (on) => (on ? keep.add(key) : keep.delete(key))
    const brand = input({ value: draft.name, maxLength: 120 })
    const overview = textarea({ value: draft.overview, rows: 8 })
    const extra = input({ placeholder: 'competitor.com' })
    const rivals = h('ul.seo-projects-picks')
    const drawRivals = () => replace(rivals, draft.competitors.map((c) => h('li', checkbox('', keep.has(c.domain), tick(c.domain)),
      h('div', h('b', c.name), ' ', h('span.seo-muted', c.domain), ' ', c.source === 'you' ? null : badge(c.source === 'google' ? t('Ranks for your keywords') : t('Suggested'), c.source === 'google' ? 'success' : undefined), c.notes ? h('div.ax-small.seo-muted', c.notes) : null))))
    drawRivals()
    const addRival = (e) => {
      e.preventDefault()
      const domain = extra.value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0]
      if (domain === project.domain) return toast(t('Your own website can’t be a competitor.'), 'danger')
      if (!domain) return
      if (!draft.competitors.some((c) => c.domain === domain)) draft.competitors.push({ name: domain, domain, notes: '', source: 'you' })
      keep.add(domain)
      extra.value = ''
      drawRivals()
    }
    const save = async () => {
      try {
        const competitors = draft.competitors.filter((c) => keep.has(c.domain))
        await saveWebsiteSetup(project.id, { name: brand.value, overview: draft.keepOverview ? '' : overview.value, competitors, suggestedTopics: draft.suggestedTopics.filter((x) => keep.has(`topic:${x.name}`)), suggestedKeywords: draft.suggestedKeywords.filter((k) => keep.has(`kw:${k}`)) })
        // Paid lookups go in the research log, so nobody buys the same one again.
        if (draft.costUsd > 0) await logResearch(project.id, `Website setup: Google competitor lookup for ${project.domain}. Verdict: kept ${competitors.map((c) => c.domain).join(', ') || 'no competitors'}.`)
        replace(body, notice(t('Setup saved'), 'success'), h('div.ax-cluster', button(t('Open the dashboard'), { primary: true, onclick: () => ctx.go('dashboard') }), button(t('Review the context'), { onclick: () => ctx.go('context') })))
      } catch (err) {
        toast(errorText(err), 'danger')
      }
    }
    replace(body,
      h('p.ax-small.seo-muted', t('Pages read: {n}', { n: draft.pagesRead.length }), draft.costUsd > 0 ? ` · ${t('This cost {cost}.', { cost: formatMoney(draft.costUsd) })}` : ''),
      field(t('Brand name'), brand, t('The name AI answers are searched for.')),
      draft.keepOverview ? notice(t('Kept: this project already has an overview. Change it on the Context page.')) : field(t('Business overview'), overview),
      section(t('Competitors'), null, draft.keepCompetitors ? notice(t('Kept: this project already has competitors. Change them on the Context page.')) : [rivals, h('form.seo-form', { onsubmit: addRival }, field(t('Add a competitor (domain)'), extra), button(t('Add'), { type: 'submit' }))]),
      draft.suggestedTopics.length ? section(t('Topics buyers ask about'), t('Saved for AI visibility, where you choose what to track. Nothing is tracked yet.'), h('ul.seo-projects-picks', draft.suggestedTopics.map((x) => h('li', checkbox('', true, tick(`topic:${x.name}`)), h('div', h('b', x.name), h('ul.ax-small.seo-muted', x.prompts.map((p) => h('li', p)))))))) : null,
      draft.suggestedKeywords.length ? section(t('Keywords'), t('Saved as starting points for keyword research.'), h('div.seo-projects-keywords', draft.suggestedKeywords.map((k) => checkbox(k, true, tick(`kw:${k}`))))) : null,
      h('div.ax-cluster', button(t('Save setup'), { primary: true, onclick: save })))
  }
  replace(body,
    canGoogle ? h('div', checkbox(t('Also check Google for sites that rank for the same keywords'), false, (v) => (google = v)), h('p.ax-hint', t('Evidence for the competitor list. About {cost} from your DataForSEO balance.', { cost: formatMoney(COMPETITOR_LOOKUP_USD) }))) : null,
    h('div.ax-cluster', button(t('Read my website'), { primary: true, icon: 'globe', onclick: run })))
  replace(root,
    h('a.seo-projects-back', { href: ctx.href('project-settings') }, t('Back to project settings')),
    pageHead(t('Set up from your website'), t('Atelier reads your homepage and a few key pages, and your model drafts what the business does, who it competes with and what buyers ask about. You review every line before anything is saved.')),
    body)
}
