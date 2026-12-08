---
name: seo-report
description: Write and save an SEO report in the SEO app as one readable page. Use when a skill has finished its research, and whenever the person asks for a report, check-in or summary, or names a report template.
---

# SEO report

## Goal

Turn finished research into one report, saved to the project with `save_report` (service `seo-reports`), so the person can open it in the SEO app, read it on any screen, print it, or export it as a file to send.

Every SEO skill that produces a recommendation delivers through this skill. Chat gets the link, the verdict, and the leading recommendation with its expected benefit, if there is one. The report gets everything else.

Saving, reading and exporting reports is free. The research before it is what costs DataForSEO credits.

## Before you write

1. Get the format: call `use_app` with service `seo-reports`, method `get_report_format`, once, before drafting. It returns the report's shape (verdict, moves, data), the writing rules, the copy-cleaning pass, the title rules, the report Markdown and a starter report to copy. Follow it exactly. If the call fails, read `report-format.md` in this skill's folder: it is the same text.
2. Check what exists. `get_project_context` (service `seo-projects`) lists the project's recent reports. If one already covers the same subject for the same period, you are correcting your own run: pass its `reportId` to `save_report` and replace it. A new month, a new competitor, or a different skill is a new report. Titles are unique within a project, so a second report under a taken title needs its month added. `list_reports` pages through older reports when the recent ones are not enough.
3. To revise an existing report, work from its summary. `get_report` returns the Markdown only with `includeMarkdown: true`. Fetch it only when you need to edit a specific passage; if what comes back looks cut off (it is shorter than the `bytes` the call reports), send the person to the app instead of saving over it.
4. When the person names a report template, or asks for the kind of report one describes, `list_report_templates` gives its full instructions; follow them as the format says and pass its `templateId` to `save_report`.

Call `get_report_format` in the same turn as your last research calls; it depends on none of them, and it is freshest in mind when you draft.

## Saving

Call `save_report` with `project`, `title`, `summary`, `markdown`, `skill` (the folder name of the skill you are running, such as `seo-audit`), and `reportId` when you replace a report. The answer has the report's `url` in the SEO app.

## Sharing

OpenSEO's public share links have no equivalent here: everything stays on the person's computer. When the person wants to send a report, call `export_report` with the `reportId`; it hands back a self-contained HTML file (no scripts, nothing loaded from elsewhere) they can attach, upload or print to PDF. Only export when they ask for a file.

## Guardrails

- Do not paste the report body into chat, and do not offer to write it to a local file instead. The report lives in the project.
- Do not save a report into a project you were not asked about. `save_report` takes the project the skill is already working in.
