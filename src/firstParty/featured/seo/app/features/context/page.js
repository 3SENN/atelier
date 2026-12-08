/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Context (#/p/<id>/context): the memory the companion and every skill read before research. Prose saves together; lists save at once.
import { formatAgo, formatDate, formatNumber, t, wordsFor } from '../../core/i18n.js'
import { button, confirm, empty, errorText, field, h, input, pageHead, replace, section, select, textarea, toast, useStyle } from '../../core/ui.js'
import { ASK, askButton } from '../reports/page.js'
import { applyContextUpdates, getContext, KEY_PAGE_ROLES, PROSE_MAX, SECTION_KEYS, SECTION_LABELS } from './logic.js'

await wordsFor(import.meta.url)
useStyle(new URL('../projects/style.css', import.meta.url).href)

const HINTS = {
  business_overview: 'What you offer, to whom, where, and the stage the site is in.',
  current_goal: 'What SEO should achieve, how you measure it, and by when.',
  positioning: 'Who it is for, the problem it solves, why people choose you over others.',
  writing_preferences: 'Voice, words to avoid, topics you don’t want to target.',
}
const ROLE_LABELS = { money: 'Money page', hub: 'Topic hub', spoke: 'Supporting page', other: 'Other' }
const by = (who) => (who === 'companion' ? t('your companion') : t('you'))

export default async function render(root, ctx) {
  const { project } = ctx
  let view
  let showAll = false
  const drafts = new Map()
  const dock = h('div.seo-context-dock', { hidden: true }, h('span', t('Unsaved changes')), h('span.ax-spacer'), button(t('Discard'), { small: true, onclick: () => draw(true) }), button(t('Save'), { small: true, primary: true, onclick: () => save() }))
  const change = async (ops, done = t('Saved'), prose = false) => {
    // Lists save at once and redraw, which would drop unsaved prose.
    if (!prose && drafts.size) return toast(t('Save or discard your changes first.'), 'danger')
    try {
      view = await applyContextUpdates(project.id, ops)
      toast(done, 'success')
      draw()
    } catch (err) {
      toast(errorText(err).replace(/^updates\[\d+\] was refused \(nothing in this batch was saved\): /, ''), 'danger')
    }
  }
  // As in OpenSEO: a row goes only once you say so, and shows who changed it last.
  const trash = (op, what) => button('', { small: true, ghost: true, icon: 'trash', title: t('Remove'), onclick: async () => (await confirm(t('Remove'), what, { label: t('Remove') })) && change([op], t('Removed')) })
  const stamp = (x) => (x.updatedAt ? h('div.ax-small.seo-muted', t('Updated {when} by {who}', { when: formatAgo(x.updatedAt), who: by(x.updatedBy) })) : null)
  const picks = (rows, row, none) => (rows.length ? h('ul.seo-projects-picks', rows.map(row)) : h('p.seo-muted', t(none ?? 'None yet.')))
  const adder = (op, done, ...fields) => h('form.seo-form', { onsubmit: (e) => {
    e.preventDefault()
    const next = op()
    if (next) change(next, done)
  } }, fields, button(t('Add'), { type: 'submit', icon: 'plus' }))
  const save = () => {
    const ops = [...drafts.entries()].map(([key, d]) => (key === 'brand' ? { brandName: d.content } : key.startsWith('custom:') ? { customSection: key.slice(7), title: d.title, content: d.content } : { section: key, content: d.content }))
    if (ops.length) change(ops, t('Saved'), true)
  }
  const draft = (key, base) => (e) => {
    drafts.set(key, { ...(drafts.get(key) ?? base), [e.target.dataset.field ?? 'content']: e.target.value })
    dock.hidden = false
  }
  const prose = (key, label, hint, s, title) => {
    const n = h('span')
    const count = (v) => {
      n.textContent = `${formatNumber(v.length)} / ${formatNumber(PROSE_MAX)}`
      n.classList.toggle('is-over', v.length > PROSE_MAX)
    }
    count(s?.content ?? '')
    const area = textarea({ value: s?.content ?? '', rows: 5, placeholder: t(hint ?? ''), oninput: (e) => {
      count(e.target.value)
      draft(key, { title, content: s?.content ?? '' })(e)
    } })
    return h('div.seo-context-section', field(label, area), h('div.seo-context-meta', n, s ? h('span', t('Updated {when} by {who}', { when: formatAgo(s.updatedAt), who: by(s.updatedBy) })) : h('span', t('Not written yet'))))
  }
  const draw = async (fresh = false) => {
    if (fresh || !view) view = await getContext(project.id, { logLimit: 200 })
    drafts.clear()
    dock.hidden = true
    const sections = Object.fromEntries(view.sections.map((s) => [s.key, s]))
    const brand = input({ value: view.brandName ?? '', placeholder: project.name, maxLength: 120, oninput: draft('brand', {}) })
    const newCustom = input({ placeholder: t('Section title, e.g. Launch plan') })
    const newText = textarea({ rows: 3 })
    const rival = { domain: input({ placeholder: 'competitor.com' }), name: input({ placeholder: t('Name') }), notes: input({ placeholder: t('Why they matter') }) }
    const roles = KEY_PAGE_ROLES.map((r) => ({ value: r, label: t(ROLE_LABELS[r]) }))
    const page = { url: input({ placeholder: `https://${project.domain}/pricing` }), role: select(roles, 'money'), topic: input({ placeholder: t('Topic it targets') }), notes: input() }
    // Edit, as in OpenSEO: the row fills the form below, where a blank field clears and a new domain or address replaces the row.
    const was = {}
    const edit = (form, row, key) => button(t('Edit'), { small: true, ghost: true, onclick: () => {
      for (const k in form) form[k].value = row[k] ?? ''
      was[key] = row[key]
      form[key].form.querySelector('[type=submit] span').textContent = t('Save')
      form[key].focus()
    } })
    const ops = (form, key, remove, add) => [...(was[key] && form[key].value.trim() !== was[key] ? [{ [remove]: [was[key]] }] : []), { [add]: [Object.fromEntries(Object.entries(form).map(([k, el]) => [k, el.value]))] }]
    const log = showAll ? view.researchLog : view.researchLog.slice(0, 20)
    replace(root,
      pageHead(t('Context'), t('What your companion and every skill know about this business. They read it before any research, so they don’t ask twice.'), askButton(t(ASK.setup, { site: project.domain }), undefined, false), button(t('Set up from your website'), { icon: 'globe', onclick: () => ctx.go('project-settings/setup') })),
      section(t('Business'), null,
        field(t('Brand name'), brand, t('The name AI answers are searched for. Empty uses the project name.')),
        SECTION_KEYS.map((k) => prose(k, t(SECTION_LABELS[k]), HINTS[k], sections[k]))),
      section(t('Your own sections'), t('Anything that doesn’t fit above, such as a launch plan or pricing notes.'),
        view.customSections.map((c) => h('div', prose(`custom:${c.slug}`, c.title ?? c.slug, null, c, c.title), button(t('Delete section'), { small: true, ghost: true, icon: 'trash', onclick: async () => (await confirm(t('Delete section'), c.title ?? c.slug)) && change([{ deleteCustomSection: c.slug }]) }))),
        adder(() => {
          const slug = newCustom.value.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
          return slug && [{ customSection: slug, title: newCustom.value.trim(), content: newText.value }]
        }, t('Section added'), field(t('New section'), newCustom), h('div.seo-form__grow', field(t('Text'), newText)))),
      section(`${t('Competitors')} (${view.competitors.length})`, t('The businesses you compete with in search. Competitor research and link prospecting start here.'),
        picks(view.competitors, (c) => h('li', h('div.seo-form__grow', h('b', c.name ?? c.domain), ' ', h('span.seo-muted', c.domain), c.notes ? h('div.ax-small.seo-muted', c.notes) : null, stamp(c)), edit(rival, c, 'domain'), trash({ removeCompetitors: [c.domain] }, c.domain)), 'Add the sites you compete with, or ask your companion to find them from your rankings.'),
        adder(() => ops(rival, 'domain', 'removeCompetitors', 'addCompetitors'), t('Saved'), field(t('Domain'), rival.domain), field(t('Name'), rival.name), h('div.seo-form__grow', field(t('Notes'), rival.notes)))),
      section(`${t('Key pages')} (${view.keyPages.length})`, t('The pages that matter most: where people buy, topic hubs and the pages that support them. A shortlist of 10 to 30, not every page.'),
        picks(view.keyPages, (p) => h('li',
          h('div.seo-form__grow', h('b', p.url), p.topic || p.notes ? h('div.ax-small.seo-muted', [p.topic, p.notes].filter(Boolean).join(' · ')) : null, stamp(p)),
          select(roles, p.role, (r) => change([{ addKeyPages: [{ url: p.url, role: r }] }])),
          edit(page, p, 'url'),
          trash({ removeKeyPages: [p.url] }, p.url)), 'Add the handful of pages that have to rank.'),
        adder(() => ops(page, 'url', 'removeKeyPages', 'addKeyPages'), t('Saved'), h('div.seo-form__grow', field(t('Page address'), page.url)), field(t('Role'), page.role), field(t('Topic'), page.topic), field(t('Notes'), page.notes))),
      section(t('Research log'), t('Research already bought, with its verdict, so nobody buys it again. Lines older than 90 days drop off.'),
        log.length ? h('ul.seo-context-log', log.map((e) => h('li', h('time', { title: formatDate(e.at, { time: true }) }, e.entryDate), h('p', e.summary, h('span.ax-small.seo-muted', ` · ${by(e.createdBy)}`)), trash({ removeResearchLog: [e.id] }, e.summary)))) : empty('book', t('Nothing logged yet'), t('Your companion adds a line each time it spends money on research.')),
        view.researchLog.length > 20 && !showAll ? button(t('Show all {n}', { n: view.researchLog.length }), { small: true, onclick: () => ((showAll = true), draw()) }) : null),
      dock)
  }
  const onKey = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 's' && drafts.size) {
      e.preventDefault()
      save()
    }
  }
  // The companion writes here from its chat: coming back shows its changes, unless mid-edit.
  const onFocus = () => drafts.size || draw(true)
  await draw(true)
  window.addEventListener('keydown', onKey)
  window.addEventListener('focus', onFocus)
  return () => {
    window.removeEventListener('keydown', onKey)
    window.removeEventListener('focus', onFocus)
  }
}
