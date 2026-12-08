/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// seo-reports: OpenSEO's report tools; its public share link becomes export_report, a self-contained HTML file. All free.
import { lang } from '/app/core/i18n.js'
import { resolveProject } from '/app/features/projects/logic.js'
import * as R from '/app/features/reports/logic.js'
import { reportDocument, reportMeta } from '/app/features/reports/render.js'

const url = (projectId, id) => R.appUrl(R.reportPath(projectId, id))

async function reportOf(projectId, id) {
  const report = await R.getReport(projectId, id)
  if (!report) throw new Error(`No report ${id ?? ''} in this project. Call list_reports to see what exists.`)
  return report
}

export async function get_report_format() {
  return { format: await R.loadReportFormat() }
}

export async function save_report(input = {}) {
  const project = await resolveProject(input.project)
  const { report, created, currentFormat } = await R.saveReport({ ...input, projectId: project.id, createdBy: 'companion' })
  const notice = currentFormat ? {} : { notice: 'This report has no :::verdict block, so it does not follow the current format. Call get_report_format before the next one.' }
  return { reportId: report.id, title: report.title, created, bytes: report.bytes, url: url(project.id, report.id), ...notice }
}

export async function get_report(input = {}) {
  const project = await resolveProject(input.project)
  const r = await reportOf(project.id, input.reportId)
  return { report: { ...R.reportMeta(r), url: url(project.id, r.id), ...(input.includeMarkdown ? { markdown: r.markdown } : {}) } }
}

export async function list_reports(input = {}) {
  const project = await resolveProject(input.project)
  const all = await R.listReports(project.id)
  const limit = Math.min(Math.max(1, Math.floor(input.limit ?? 20)), 50)
  const offset = Math.max(0, Math.floor(input.offset ?? 0))
  const page = all.slice(offset, offset + limit)
  return { project: project.name, reports: page.map((r) => R.reportMeta(r, 300)), totalCount: all.length, rowCount: page.length, remaining: Math.max(0, all.length - offset - page.length) }
}

export async function delete_report(input = {}) {
  const project = await resolveProject(input.project)
  await R.deleteReport(project.id, input.reportId)
  return { reportId: input.reportId, deleted: true }
}

export async function list_report_templates(input = {}) {
  const project = await resolveProject(input.project)
  const all = await R.listTemplates(project.id)
  return { project: project.name, templates: all.map(({ id, name, description, instructions, createdBy, updatedAt }) => ({ id, name, description, instructions, createdBy, updatedAt })) }
}

export async function save_report_template(input = {}) {
  const project = await resolveProject(input.project)
  const { template, created } = await R.saveTemplate({ ...input, projectId: project.id, createdBy: 'companion' })
  return { templateId: template.id, name: template.name, created, url: R.appUrl(`/p/${encodeURIComponent(project.id)}/reports/templates/${encodeURIComponent(template.id)}`) }
}

export async function delete_report_template(input = {}) {
  const project = await resolveProject(input.project)
  await R.deleteTemplate(project.id, input.templateId)
  return { templateId: input.templateId, deleted: true }
}

export async function export_report(input = {}) {
  const project = await resolveProject(input.project)
  const report = await reportOf(project.id, input.reportId)
  const template = await R.getTemplate(project.id, report.templateId)
  const html = await reportDocument(report, reportMeta(report, project, template), lang)
  const name = R.fileName(report.title)
  const files = globalThis.atelier?.files
  // A file handed back with the answer reaches the chat; an older Atelier can only ask where to save it.
  if (files?.output) return { file: await files.output(name, html, 'text/html'), name }
  if (!files?.save) throw new Error('This version of Atelier can’t hand back files. Export the report from the Reports page in the SEO app.')
  const saved = await files.save(name, html)
  return { saved: Boolean(saved?.saved), name: saved?.name ?? name }
}
