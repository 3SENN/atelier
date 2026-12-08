/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Project settings (#/p/<id>/project-settings[/setup]): name, website and market, set up from the website, export one project, archive it.
import { get } from '../../core/db.js'
import { t, wordsFor } from '../../core/i18n.js'
import { listProjects, setArchived, updateProject } from '../../core/projects.js'
import { saveFile } from '../../core/table.js'
import { bareDomain } from '../../core/dfs.js'
import { button, confirm, errorText, field, h, input, pageHead, replace, section, toast } from '../../core/ui.js'
import { applyContextUpdates, loadContext } from '../context/logic.js'
import { exportProject } from './logic.js'
import { marketFields } from '../keywords/page.js'
import { setupView } from './page.js'

await wordsFor(import.meta.url)

const ARCHIVE = 'It leaves your projects and its scheduled checks stop. You can restore it from the Projects page.'

export default async function render(root, ctx) {
  if (ctx.route.rest[0] === 'setup') return setupView(root, ctx)
  const { project } = ctx
  const name = input({ value: project.name, maxLength: 120 })
  const site = input({ value: project.domain })
  const market = { locationCode: project.locationCode, languageCode: project.languageCode }
  // As in OpenSEO: with no brand name saved, AI visibility looks for the project name, so a rename says so first.
  let tracked = !(await loadContext(project.id)).brandName && Boolean(await get('ai-tracker', project.id))
  const note = h('p.ax-hint.seo-projects-note')
  const keepName = async () => {
    await applyContextUpdates(project.id, [{ brandName: project.name }], 'user')
    tracked = false
    name.oninput()
    toast(t('Saved'), 'success')
  }
  name.oninput = () => {
    const renamed = name.value.trim()
    replace(note, tracked && renamed && renamed !== project.name ? [t('AI visibility will look for “{name}” from now on.', { name: renamed }), ' ', button(t('Keep tracking “{name}”', { name: project.name }), { small: true, ghost: true, onclick: keepName })] : null)
  }
  const save = async (e) => {
    e.preventDefault()
    try {
      const domain = bareDomain(site.value)
      const twin = (await listProjects()).find((p) => p.domain === domain && p.id !== project.id)
      if (twin) throw new Error(t('There is already a project for {site}: “{name}”. Open that one instead.', { site: domain, name: twin.name }))
      Object.assign(project, await updateProject(project.id, { name: name.value.trim().slice(0, 120) || domain, domain, locationCode: market.locationCode, languageCode: market.languageCode }))
      name.oninput()
      toast(t('Saved'), 'success')
      ctx.refreshNav()
    } catch (err) {
      toast(errorText(err), 'danger')
    }
  }
  const archive = async () => {
    if (!(await confirm(t('Archive “{name}”?', { name: project.name }), t(ARCHIVE), { label: t('Archive project') }))) return
    await setArchived(project.id)
    toast(t('Project archived'), 'success')
    ctx.go('/')
  }
  replace(root,
    pageHead(t('Project settings'), project.domain),
    h('form.ax-stack.seo-projects-form', { onsubmit: save },
      field(t('Project name'), name), note, field(t('Website'), site, t('Changing it doesn’t move what was already collected for the old address.')), marketFields(market, { places: false }),
      h('div.ax-cluster', button(t('Save'), { primary: true, type: 'submit' }))),
    section(t('Set up from your website'), t('Draft the business overview, competitors and topics from your site, then review them.'), h('div.ax-cluster', button(t('Set up from your website'), { icon: 'globe', onclick: () => ctx.go('project-settings/setup') }))),
    section(t('Export this project'), t('Everything in this project as one file. Settings › Restore puts it back, here or on another computer.'), h('div.ax-cluster', button(t('Export'), { icon: 'download', onclick: async () => saveFile(`${project.domain}-seo.json`, JSON.stringify(await exportProject(project.id))) }))),
    section(t('Archive'), t(ARCHIVE), h('div.ax-cluster', button(t('Archive project'), { danger: true, onclick: archive }))))
}
