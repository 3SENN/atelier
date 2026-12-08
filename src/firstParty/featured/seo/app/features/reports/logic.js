/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Reports and templates with OpenSEO's caps; a report is Markdown the app draws, never a page a model wrote.
import * as db from '../../core/db.js'

export const TITLE_MAX = 120
export const SUMMARY_MAX = 2500
// Lower than OpenSEO's 500 KB of HTML: a full report in Markdown is 5–20 KB.
export const BYTES_MAX = 300_000
export const PER_PROJECT_MAX = 10_000
export const TEMPLATE_MAX = 10
const LIMITS = { name: 80, description: 200, instructions: 3000 }

export const appUrl = (path) => `atelier://apps/seo#${path}`
export const reportPath = (projectId, id) => `/p/${encodeURIComponent(projectId)}/reports/${encodeURIComponent(id)}`
export const FORMAT_POINTER = 'Before writing a report, call get_report_format (seo-reports) and write the page from its answer.'

const bytesOf = (s) => new TextEncoder().encode(s).length
const count = (n) => n.toLocaleString('en-US')
const tooLong = (what, n, max) => `${what} is ${count(n)} characters; the limit is ${count(max)}.`

export function skillLabel(skill) {
  const caps = { ai: 'AI', ga4: 'GA4', seo: 'SEO', serp: 'SERP' }
  const s = String(skill ?? '').split(/[-_\s]+/).filter(Boolean).map((w) => caps[w.toLowerCase()] ?? w.toLowerCase()).join(' ')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

export function reportKind(report, templates = []) {
  const template = report.templateId && templates.find((x) => x.id === report.templateId)
  if (template) return { label: template.name, template: true }
  return report.skill ? { label: skillLabel(report.skill), template: false } : null
}

/** "Accent: #1C4ED8" in a template's instructions. */
export function templateAccent(instructions) {
  return /^\s*accent\s*(?:colou?r)?\s*:\s*(#[0-9a-f]{3}(?:[0-9a-f]{3})?)\s*$/im.exec(String(instructions ?? ''))?.[1] ?? null
}

export function markdownProblem(markdown) {
  const md = String(markdown ?? '')
  if (!md.trim()) return 'The report is empty.'
  if (/^\s*(<!doctype|<html)/i.test(md)) return 'Write the report in report Markdown as get_report_format describes, not as an HTML page.'
  const size = bytesOf(md)
  if (size > BYTES_MAX) return `The report is ${count(Math.ceil(size / 1000))} KB; the limit is ${BYTES_MAX / 1000} KB. Cut long tables into a details block or drop them.`
  // A block left open means the writing stopped early; saving it could replace a good report.
  let depth = 0
  let fence = false
  for (const line of md.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) fence = !fence
    else if (!fence && /^\s*:::\s*$/.test(line)) depth = Math.max(0, depth - 1)
    else if (!fence && /^\s*:::\s*[a-z]/i.test(line)) depth++
  }
  if (fence || depth > 0) return `A ${fence ? '```' : ':::'} block is never closed; the report stopped early. Write it whole and save again.`
  return null
}

/** Everything is checked first, so a refused save changes nothing. */
export async function saveReport({ projectId, reportId, title, summary, markdown, skill, templateId, byline, footer, createdBy = 'you' }) {
  const name = String(title ?? '').trim().replace(/\s+/g, ' ')
  const brief = String(summary ?? '').trim()
  if (!name) throw new Error('Give the report a title.')
  if (name.length > TITLE_MAX) throw new Error(`${tooLong('The title', name.length, TITLE_MAX)} Shorten it and save again.`)
  if (!brief) throw new Error('Add a summary: the verdict, the top action and the key numbers.')
  if (brief.length > SUMMARY_MAX) throw new Error(`${tooLong('The summary', brief.length, SUMMARY_MAX)} Shorten it and save again.`)
  const problem = markdownProblem(markdown)
  if (problem) throw new Error(problem)
  if (skill && String(skill).length > 60) throw new Error('skill is the name of a skill folder, such as seo-audit.')
  if (templateId && !(await getTemplate(projectId, templateId))) throw new Error(`No report template ${templateId} in this project. Call list_report_templates.`)
  const all = await db.list('report', { projectId })
  const existing = reportId ? all.find((r) => r.id === reportId) : null
  if (reportId && !existing) throw new Error(`No report ${reportId} in this project. Call list_reports, or leave reportId out to make a new one.`)
  const clash = all.find((r) => r.title.toLowerCase() === name.toLowerCase() && r.id !== existing?.id)
  if (clash) throw new Error(`A report titled “${clash.title}” exists (id ${clash.id}). Pass its reportId to replace it, or add the month to the title.`)
  if (!existing && all.length >= PER_PROJECT_MAX) throw new Error(`This project has ${count(PER_PROJECT_MAX)} reports, the limit. Delete some on the Reports page.`)
  const keep = (value, old, max) => (value != null ? String(value).trim().slice(0, max) || null : old ?? null)
  const md = String(markdown)
  const report = await db.put('report', {
    ...(existing ?? { at: Date.now(), createdBy }),
    projectId,
    title: name,
    summary: brief,
    markdown: md,
    skill: keep(skill, existing?.skill, 60),
    templateId: keep(templateId, existing?.templateId, 60),
    byline: keep(byline, existing?.byline, 200),
    footer: keep(footer, existing?.footer, 300),
    bytes: bytesOf(md),
  })
  return { report, created: !existing, currentFormat: /^\s*:::\s*verdict\b/im.test(md) }
}

export function reportMeta(r, preview = 0) {
  const summary = preview && r.summary.length > preview ? `${r.summary.slice(0, preview - 1)}…` : r.summary
  return { id: r.id, title: r.title, summary, skill: r.skill, templateId: r.templateId, createdBy: r.createdBy, bytes: r.bytes, createdAt: r.at ?? r.createdAt, updatedAt: r.updatedAt }
}

export async function listReports(projectId) {
  return (await db.list('report', { projectId })).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
}

async function own(kind, projectId, id) {
  const x = id ? await db.get(kind, String(id)) : null
  return x?.projectId === projectId ? x : null
}

export const getReport = (projectId, id) => own('report', projectId, id)
export const getTemplate = (projectId, id) => own('report-template', projectId, id)

export async function deleteReport(projectId, id) {
  if (!(await getReport(projectId, id))) throw new Error(`No report ${id} in this project. Call list_reports to see what exists.`)
  await db.remove('report', id)
}

export async function listTemplates(projectId) {
  return (await db.list('report-template', { projectId })).sort((a, b) => a.name.localeCompare(b.name))
}

export function templateProblem({ name, description, instructions }, others = []) {
  const [n, d, i] = [name, description, instructions].map((x) => String(x ?? '').trim())
  if (!n) return 'Give the template a name.'
  if (n.length > LIMITS.name) return tooLong('The name', n.length, LIMITS.name)
  if (others.some((o) => o.name.toLowerCase() === n.toLowerCase())) return 'Another template in this project has this name.'
  if (!d) return 'Say in one line when to use this template.'
  if (d.length > LIMITS.description) return `${tooLong('The description', d.length, LIMITS.description)} Say when to use it; put the detail in the instructions.`
  if (!i) return 'Say who the report is for and which sections it has.'
  if (i.length > LIMITS.instructions) return `${tooLong('The instructions', i.length, LIMITS.instructions)} A template is a brief: audience, sections, tone, sign-off.`
  return null
}

export async function saveTemplate({ projectId, templateId, name, description, instructions, createdBy = 'you' }) {
  const all = await listTemplates(projectId)
  const existing = templateId ? all.find((x) => x.id === templateId) : null
  if (templateId && !existing) throw new Error(`No report template ${templateId} in this project. Call list_report_templates, or leave templateId out to make a new one.`)
  const problem = templateProblem({ name, description, instructions }, all.filter((x) => x !== existing))
  if (problem) throw new Error(problem)
  if (!existing && all.length >= TEMPLATE_MAX) throw new Error(`A project keeps ${TEMPLATE_MAX} templates. Delete one first.`)
  const template = await db.put('report-template', { ...(existing ?? { at: Date.now(), createdBy }), projectId, name: String(name).trim(), description: String(description).trim(), instructions: String(instructions).trim() })
  return { template, created: !existing }
}

export async function deleteTemplate(projectId, id) {
  if (!(await getTemplate(projectId, id))) throw new Error(`No report template ${id} in this project. Call list_report_templates.`)
  await db.remove('report-template', id)
}

export const fileName = (title) => `${String(title).replace(/\s*[\\/:*?"<>|]+\s*/g, ' ').trim().slice(0, 80) || 'report'}.html`

export async function loadReportFormat() {
  const res = await fetch('/skills/seo-report/report-format.md').catch(() => null)
  if (!res?.ok) throw new Error('Couldn’t read the report format. Read report-format.md in the seo-report skill’s folder instead.')
  return res.text()
}
