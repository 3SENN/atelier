/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Settings (#/settings): the data account, spending, when to ask before spending, saved answers, backup and restore, Google, language.
import * as db from '../../core/db.js'
import { account, activeProvider, KEYS } from '../../core/dfs.js'
import { formatMoney, formatNumber, t, wordsFor } from '../../core/i18n.js'
import { listProjects } from '../../core/projects.js'
import { saveFile } from '../../core/table.js'
import { button, errorText, externalLink, field, h, input, notice, pageHead, replace, section, toast, useStyle } from '../../core/ui.js'
import { featureLabel, spending } from '../projects/logic.js'

await wordsFor(import.meta.url)
useStyle(new URL('./style.css', import.meta.url).href)

const totals = (sums, label) => h('ul.seo-settings-list', [...sums].sort((a, b) => b[1] - a[1]).map(([k, v]) => h('li', h('span', label(k)), h('span.ax-num', formatMoney(v)))))

export default async function render(root, ctx) {
  const provider = await activeProvider({ fresh: true }).catch(() => null)
  const balance = h('p.seo-cost', '–')
  if (provider) account().then((a) => (balance.textContent = formatMoney(a?.balance)), (err) => (balance.textContent = errorText(err)))
  const ask = async (id) => {
    await globalThis.atelier?.secrets?.request?.(id)
    ctx.refreshKey()
    ctx.refresh()
  }
  const month = await spending()
  const names = new Map([...(await listProjects()), ...(await listProjects({ archived: true }))].map((p) => [p.id, p.name]))
  const limit = input({ type: 'number', min: 0, step: 0.01, value: localStorage.getItem('seo:askAbove') ?? '0.05', onchange: (e) => {
    localStorage.setItem('seo:askAbove', String(Math.max(0, Number(e.target.value) || 0)))
    toast(t('Saved'), 'success')
  } })
  const google = await import('../google/connect.js').then((g) => g.accountsSection(() => ctx.refresh())).catch(() => null)
  const restore = async () => {
    try {
      const [file] = (await globalThis.atelier.files.open({ accept: ['.json'] })) ?? []
      if (!file) return
      toast(t('Restored {n} records.', { n: formatNumber(await db.importAll(JSON.parse(new TextDecoder().decode(file.data)))) }), 'success')
      ctx.refreshNav()
    } catch (err) {
      toast(errorText(err), 'danger')
    }
  }
  replace(root,
    pageHead(t('Settings'), t('For every project in the SEO app.')),
    section(t('Data account'), t('Keyword, ranking, backlink and local data come from DataForSEO, with your own key. You pay them for what you use; Atelier adds nothing.'),
      notice(provider === 'dataforseo' ? t('Using your DataForSEO key.') : provider === 'treg' ? t('Using your treg token.') : t('No key yet. Add one to get SEO data.'), provider ? 'success' : 'warning'),
      h('div.ax-cluster', button(t('DataForSEO key'), { icon: 'key', primary: !provider, onclick: () => ask(KEYS.dataforseo) }), button(t('treg token instead'), { onclick: () => ask(KEYS.treg) })),
      h('p.ax-hint', t('When both are set, the DataForSEO key is used.')),
      field(t('Balance'), balance)),
    section(t('Spending this month'), t('What each lookup cost, kept on this computer.'),
      h('p.seo-cost', formatMoney(month.total)),
      h('div.seo-grid2', totals(month.byFeature, featureLabel), totals(month.byProject, (id) => names.get(id) ?? t('No project')))),
    section(t('Ask before spending'), null, field(t('Ask me first when a lookup may cost more than (USD)'), limit, t('Cheaper lookups run straight away. Set 0 to be asked every time.'))),
    section(t('Saved answers'), t('Answers are kept for a while, so asking again costs nothing.'), h('div.ax-cluster', button(t('Clear saved answers'), { onclick: () => db.cachePrune(0).then((n) => toast(t('Cleared {n}.', { n: formatNumber(n) }), 'success')) }))),
    section(t('Back up and restore'), t('Everything the SEO app keeps, in one file. Restoring adds to what is here.'),
      h('div.ax-cluster', button(t('Back up everything'), { icon: 'download', onclick: async () => saveFile(`seo-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(await db.exportAll())) }), button(t('Restore from a file'), { onclick: restore }))),
    section(t('Google'), t('Connect a project on its Search Console page; it is free.'), google),
    section(t('Language'), null, h('p', t('The SEO app follows Atelier’s language. Search data comes in each project’s own market and language.'))),
    section(t('About'), null,
      h('p', t('Based on OpenSEO by Every App, under the MIT licence.'), ' ', externalLink('https://github.com/every-app/open-seo', 'OpenSEO')),
      h('p', t('Made in the open. Report a problem or suggest a change:'), ' ', externalLink('https://github.com/3SENN/atelier-seo', 'github.com/3SENN/atelier-seo'))))
}
