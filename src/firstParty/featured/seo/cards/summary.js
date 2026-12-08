/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The new tab card: the project used last and its key numbers from each area's overview(), never a paid call.
import { t } from '/app/core/i18n.js'
import { listProjects } from '/app/core/projects.js'
import { overviews } from '/app/features/projects/logic.js'

const change = (c) => (c === undefined || c === null || c === '' ? '' : ` (${typeof c === 'number' && c > 0 ? '+' : ''}${c})`)

export async function run() {
  const [project] = await listProjects()
  if (!project) return t('Add your website in the SEO app to start.')
  const found = await overviews(project.id, ['rank', 'google', 'ai', 'audit', 'local', 'keywords'])
  const lines = found.filter((o) => o.stats?.length).slice(0, 4).map((o) => `${o.title}: ${o.stats.slice(0, 3).map((s) => `${s.label} ${s.value}${change(s.change)}`).join(', ')}`)
  return [`${project.name} · ${project.domain}`, ...(lines.length ? lines : [t('Nothing measured yet. Open the SEO app to start.')])]
}
