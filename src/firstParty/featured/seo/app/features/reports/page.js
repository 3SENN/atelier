/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Reports (#/p/<id>/reports[/<id> | /templates[/<id>|new]]): the list, one report (print, export, copy) and the templates.
import { formatAgo, formatBytes, lang, t, wordsFor } from '../../core/i18n.js'
import { dataTable, saveFile } from '../../core/table.js'
import { badge, button, confirm, empty, errorText, field, h, input, pageHead, replace, textarea, toast, useStyle } from '../../core/ui.js'
import { copyText } from '../keywords/page.js'
import * as R from './logic.js'
import { fragmentNode, keepAnchors, reportDocument, reportMeta, reportNode } from './render.js'

const json = (name) => fetch(new URL(name, import.meta.url)).then((r) => r.json())
await wordsFor(import.meta.url)
useStyle(new URL('./doc.css', import.meta.url).href)
useStyle(new URL('./style.css', import.meta.url).href)

// Prompts to start from, each with the skill that answers it, and a template example.
const { prompts: PROMPTS, example: EXAMPLE, ask } = await json('./prompts.json')
/** Questions for the companion that name the project (OpenSEO's Sam): coach, setup, report, projects, list. */
export const ASK = ask
const byLabel = (who) => (who === 'companion' ? t('Your companion') : t('You'))

// OpenSEO's Sam: the question waits in a new chat beside this tab for the person to send (atelier.companion.draft); copied where Atelier can't.
export function askCompanion(text) {
  const draft = globalThis.atelier?.companion?.draft
  return draft ? draft(text).catch((err) => toast(errorText(err), 'danger')) : copyText(text)
}
export const askButton = (text, label = t('Ask your companion'), small = true) => button(label, { small, icon: 'chat', onclick: () => askCompanion(text) })

// Prompts that name the project, each with the skill that answers it.
export function promptList(project) {
  return h('ul.seo-reports-prompts', PROMPTS.map(([prompt, note]) => h('li', h('div', h('b', t(prompt, { site: project.domain })), h('div.ax-small.seo-muted', t(note))), askButton(t(prompt, { site: project.domain }), t('Ask')))))
}

export default async function render(root, ctx) {
  const [first, second] = ctx.route.rest
  if (first === 'templates') return templatesView(root, ctx, second)
  return first ? reportView(root, ctx, first) : listView(root, ctx)
}

// Asked first, from the list's row and from the report alike (OpenSEO).
async function remove(report) {
  if (!(await confirm(t('Delete report'), t('Delete “{title}”? This can’t be undone.', { title: report.title })))) return false
  await R.deleteReport(report.projectId, report.id)
  toast(t('Report deleted'), 'success')
  return true
}

async function listView(root, ctx) {
  const { project } = ctx
  const head = pageHead(t('Reports'), t('What your companion found, written up as reports you can read, export and print.'), button(t('Templates'), { icon: 'book', onclick: () => ctx.go('reports/templates') }))
  let templates = []
  let table = null
  const draw = async () => {
    templates = await R.listTemplates(project.id)
    const reports = await R.listReports(project.id)
    if (!reports.length) {
      table = null
      return replace(root, head, h('div.seo-reports-start', empty('report', t('No reports yet'), t('Ask your companion for a report. It writes one when its research is done and saves it here.')), promptList(project)))
    }
    if (table) return table.setRows(reports)
    table = dataTable({
      name: 'reports',
      rows: reports,
      sort: { key: 'updatedAt', dir: 'desc' },
      onRow: (r) => ctx.go(`reports/${encodeURIComponent(r.id)}`),
      columns: [
        { key: 'title', label: t('Title'), wrap: true, render: (r) => h('a', { href: ctx.href('reports', encodeURIComponent(r.id)) }, r.title) },
        { key: 'kind', label: t('Type'), value: (r) => R.reportKind(r, templates)?.label ?? '', render: (r) => {
          const kind = R.reportKind(r, templates)
          return kind?.template ? badge(kind.label, 'accent') : kind?.label ?? '–'
        } },
        { key: 'createdBy', label: t('By'), value: (r) => byLabel(r.createdBy) },
        { key: 'updatedAt', label: t('Updated'), num: true, render: (r) => formatAgo(r.updatedAt) },
        { key: 'bytes', label: t('Size'), num: true, render: (r) => formatBytes(r.bytes) },
        { key: 'del', label: '', sortable: false, export: false, render: (r) => button('', { small: true, ghost: true, icon: 'trash', title: t('Delete report'), onclick: () => remove(r).then((gone) => gone && draw()) }) },
      ],
    })
    replace(root, head, table.node)
  }
  await draw()
  // The companion saves reports from its chat; coming back shows them.
  window.addEventListener('focus', draw)
  return () => window.removeEventListener('focus', draw)
}

async function reportView(root, ctx, id) {
  const { project } = ctx
  const report = await R.getReport(project.id, id)
  if (!report) return replace(root, empty('report', t('This report isn’t here'), t('It may have been deleted.'), button(t('All reports'), { onclick: () => ctx.go('reports') })))
  const template = report.templateId ? await R.getTemplate(project.id, report.templateId) : null
  const meta = reportMeta(report, project, template)
  // OpenSEO's full screen: the report over the whole app, until Esc or the button again.
  const setFull = (on) => (full.lastChild.textContent = view.classList.toggle('is-full', on) ? t('Exit full screen') : t('Full screen'))
  const full = button(t('Full screen'), { small: true, onclick: () => setFull() })
  const esc = (e) => e.key === 'Escape' && setFull(false)
  const view = h('div.seo-reports-view',
    h('div.seo-reports-bar',
      h('a.seo-reports-back', { href: ctx.href('reports') }, t('All reports')),
      h('span.seo-reports-info.ax-small', [R.reportKind(report, template ? [template] : [])?.label, byLabel(report.createdBy), t('Updated {when}', { when: formatAgo(report.updatedAt) })].filter(Boolean).join(' · ')),
      h('span.ax-spacer'),
      askButton(t(ASK.report, { title: report.title, site: project.domain }), t('Ask about it')),
      full,
      button(t('Print'), { small: true, onclick: () => window.print() }),
      button(t('Export HTML'), { small: true, icon: 'download', onclick: async () => saveFile(R.fileName(report.title), await reportDocument(report, meta, lang)) }),
      button(t('Copy Markdown'), { small: true, icon: 'copy', onclick: () => copyText(report.markdown) }),
      button('', { small: true, ghost: true, icon: 'trash', title: t('Delete report'), onclick: () => remove(report).then((gone) => gone && ctx.go('reports')) })),
    h('details.seo-reports-summary', h('summary', t('Summary')), keepAnchors(fragmentNode(report.summary))),
    keepAnchors(reportNode(report.markdown, meta)))
  replace(root, view)
  window.addEventListener('keydown', esc)
  return () => window.removeEventListener('keydown', esc)
}

async function templatesView(root, ctx, selectedId) {
  const { project } = ctx
  let templates = await R.listTemplates(project.id)
  let current = selectedId === 'new' ? null : templates.find((x) => x.id === selectedId) ?? templates[0] ?? null
  let dirty = false
  const listBox = h('nav.seo-reports-tlist')
  const editorBox = h('div.seo-reports-teditor')
  const pick = async (next) => {
    if (dirty && !(await confirm(t('Discard your changes?'), '', { label: t('Discard') }))) return
    current = next
    draw()
  }
  const reload = async (id) => {
    templates = await R.listTemplates(project.id)
    current = templates.find((x) => x.id === id) ?? templates[0] ?? null
    draw()
  }
  const draw = () => {
    replace(listBox,
      templates.map((x) => h('button.seo-reports-titem', { type: 'button', 'aria-current': current?.id === x.id ? 'true' : undefined, onclick: () => pick(x) }, h('b', x.name), h('span.ax-small', x.description))),
      button(t('New template'), { small: true, icon: 'plus', disabled: templates.length >= R.TEMPLATE_MAX, onclick: () => pick(null) }))
    replace(editorBox, editor())
  }
  const editor = () => {
    dirty = false
    const name = input({ value: current?.name ?? '', maxLength: 80 })
    const description = input({ value: current?.description ?? '', maxLength: 200 })
    const instructions = textarea({ value: current?.instructions ?? '', rows: 10, placeholder: EXAMPLE })
    const problem = h('p.seo-reports-problem.ax-small', { role: 'status' })
    const values = () => ({ name: name.value, description: description.value, instructions: instructions.value })
    const check = () => {
      dirty = Object.entries(values()).some(([k, v]) => v !== (current?.[k] ?? ''))
      problem.textContent = dirty ? (R.templateProblem(values(), templates.filter((x) => x !== current)) ?? '') : ''
    }
    for (const el of [name, description, instructions]) el.addEventListener('input', check)
    const save = async (e) => {
      e.preventDefault()
      try {
        const { template } = await R.saveTemplate({ projectId: project.id, templateId: current?.id, ...values() })
        toast(t('Template saved'), 'success')
        await reload(template.id)
      } catch (err) {
        problem.textContent = err.message
      }
    }
    const remove = async () => {
      if (!(await confirm(t('Delete template'), t('Delete “{name}”? Reports written with it are kept.', { name: current.name })))) return
      await R.deleteTemplate(project.id, current.id)
      toast(t('Template deleted'), 'success')
      await reload(null)
    }
    return h('form.ax-stack.seo-reports-tform', { onsubmit: save },
      h('h2.ax-section__title', current?.name ?? t('New template')),
      field(t('Name'), name),
      field(t('When to use it'), description, t('One line. This is what your companion reads to decide whether this template fits.')),
      field(t('Instructions'), instructions, t('Who it is for, the sections in order, the tone, the sign-off and, if you like, an accent colour.')),
      problem,
      h('div.ax-cluster', button(t('Save template'), { primary: true, type: 'submit' }), current ? button(t('Delete template'), { danger: true, ghost: true, onclick: remove }) : null))
  }
  replace(root,
    pageHead(t('Report templates'), t('Reusable briefs: who a report is for, its sections in order, its tone and sign-off. Your companion follows one when you name it.'), button(t('All reports'), { onclick: () => ctx.go('reports') })),
    h('div.seo-reports-templates', listBox, editorBox))
  draw()
}
