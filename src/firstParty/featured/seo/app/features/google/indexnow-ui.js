/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Search Console's IndexNow tab: the key file (made, saved, checked on the
// site), submissions and their log. Needs no Google sign-in; ?urls= fills
// the list.
import { formatDate, t, wordsFor } from '../../core/i18n.js'
import { askForSite } from '../../core/net.js'
import { dataTable, saveFile } from '../../core/table.js'
import { badge, button, dialog, empty, externalLink, h, loading, notice, replace, section, textarea, toast } from '../../core/ui.js'
import { copyText } from './connect.js'
import * as G from './logic.js'

await wordsFor(import.meta.url)

const KEY_STATES = { found: ['Found', 'success'], missing: ['Missing', 'danger'], wrong_content: ['Wrong content', 'danger'], redirects: ['Redirects', 'warning'], moved: ['Redirects'], unreachable: ['Couldn’t tell (bot check, error or timeout); the file may be fine.'], unknown: ['Couldn’t tell (bot check, error or timeout); the file may be fine.'] }

export default async function render(panel, { ctx, project }) {
  const domain = project.domain
  if (!domain) return replace(panel, empty('globe', 'IndexNow', t('Add the project’s website in Project settings first.'), button(t('Project settings'), { primary: true, onclick: () => ctx.go('project-settings') })))
  const site = G.siteLabel(domain)
  const setupBox = h('div')
  const logBox = h('div')
  const result = h('div')
  const list = textarea({ value: String(ctx.route.query.urls ?? ''), placeholder: `https://${site}/`, rows: 5 })
  list.setAttribute('aria-label', 'IndexNow')

  const drawSetup = async () => {
    const rec = await G.indexNowSetup(project.id)
    if (!rec?.key) return replace(setupBox, h('p', t('A key file at the root of your site proves it’s yours.')), button(t('Create my key'), { primary: true, icon: 'key', onclick: () => G.ensureIndexNowKey(project.id).then(drawSetup) }))
    const file = `${rec.key}.txt`
    const check = button(t('Check the key file'), { small: true, onclick: async () => {
      check.disabled = true
      if (await askForSite(domain).catch(() => false)) await G.checkKeyFiles(project.id, domain)
      else toast(t('Atelier wasn’t allowed to read the site.'), 'danger')
      void drawSetup()
    } })
    replace(setupBox,
      h('div.seo-google-key', h('code', rec.key)),
      h('p', t('Put {file} at the root of your site so it opens at {url}, containing only the key.', { file, url: `https://${site}/${file}` })),
      h('div.ax-cluster', button(t('Save the key file'), { small: true, icon: 'download', onclick: () => saveFile(file, rec.key) }), button(t('Copy the key'), { small: true, ghost: true, icon: 'copy', onclick: () => copyText(rec.key) }), check, externalLink(`https://${site}/${file}`, file)),
      h('ul.seo-google-hosts', Object.entries(rec.hosts ?? {}).map(([host, s]) => {
        const [label, tone] = KEY_STATES[s.status] ?? KEY_STATES.unknown
        const why = G.keyFileProblem(s.status, host) ?? (s.status === 'moved' ? t('Forwards to the other host: fine when your pages are there.') : null)
        return h('li', h('strong', host), ' ', tone || s.status === 'moved' ? badge(t(label), tone) : h('span.ax-small', t(label)), ' ', h('span.ax-small.ax-muted', formatDate(s.at, { time: true })), why ? h('div.ax-small', why) : null)
      })),
    )
  }

  const drawLog = async () => {
    const state = (r) => t(r.status === 'submitted' ? 'Submitted' : 'Failed')
    replace(logBox, dataTable({
      columns: [
        { key: 'at', label: t('When'), render: (r) => formatDate(r.at, { time: true }), csv: (r) => new Date(r.at).toISOString() },
        { key: 'host', label: t('Host') },
        { key: 'urlCount', label: 'URLs', num: true },
        { key: 'status', label: t('Status'), value: state, render: (r) => badge(state(r), r.status === 'submitted' ? 'success' : 'danger') },
        { key: 'message', label: t('Message'), wrap: true },
      ],
      rows: (await G.indexNowSetup(project.id))?.log ?? [],
      rowKey: (r, i) => `${r.at}-${i}`,
      sort: { key: 'at', dir: 'desc' },
      name: `indexnow-log-${site}`,
      onRow: (r) => dialog({ title: r.host, body: h('div', h('ul.seo-google-urls', (r.urls ?? []).map((u) => h('li', externalLink(u, u)))), r.urlCount > (r.urls ?? []).length ? h('p.ax-hint', t('The first 20 are kept.')) : null) }),
    }).node)
  }

  const send = button(t('Submit'), { primary: true, icon: 'bolt', onclick: async () => {
    const urls = [...new Set(list.value.split(/\s+/).filter(Boolean))]
    if (!urls.length) return
    send.disabled = true
    replace(result, loading())
    try {
      const res = await G.submitIndexNow(project.id, domain, urls)
      replace(result,
        res.keyCreated ? notice(t('A new key was made: put its file on your site.'), 'warning') : null,
        res.hosts.map((x) => notice([h('strong', x.host), ' ', x.message], x.status === 'submitted' ? 'success' : 'danger')),
        res.skipped.length ? notice(t('Not on {domain}, skipped: {urls}', { domain: site, urls: res.skipped.slice(0, 5).join(', ') }), 'warning') : null,
      )
      if (res.hosts.some((x) => x.status === 'submitted')) list.value = ''
      void drawSetup()
      void drawLog()
    } catch (err) {
      replace(result, notice(err.message, 'danger'))
    }
    send.disabled = false
  } })

  replace(panel,
    h('p.ax-muted', t('IndexNow tells Bing, Yandex, Seznam, Naver and others that a page is new or changed, so they crawl it soon. Google doesn’t use it. Free.')),
    section(t('Key file'), null, setupBox),
    section(t('Submit'), t('New or changed pages on {domain}, one per line, up to 10,000.', { domain: site }), list, h('div.ax-cluster.seo-gap-top', send), result),
    section(t('Log'), null, logBox),
  )
  await Promise.all([drawSetup(), drawLog()])
}
