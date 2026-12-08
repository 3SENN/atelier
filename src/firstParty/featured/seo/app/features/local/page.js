/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Local SEO: businesses (local), one business (local/b/<id>), a companion's grid (local/scan/<id>). Maps results, the
// business finder, posts and Q&A are companion-only (svc/local.js), as they are OpenSEO's agent tools.
import * as db from '../../core/db.js'
import { formatAgo, formatNumber, t, wordsFor } from '../../core/i18n.js'
import { dataTable } from '../../core/table.js'
import { button, confirm, empty, h, icon, pageHead, section, segmented, toast, useStyle } from '../../core/ui.js'
import { addBusiness } from './add.js'
import { AREAS, areaLabel, areaOf, completeness, deleteBusiness, deleteScan, distanceUnit, groupChecks, heat, isActive, listBusinesses, listScans, profileChecks } from './logic.js'

// The Dutch words of every module in this folder, kept as data.
await wordsFor(import.meta.url)

export const crumb = (ctx) => h('a.seo-local-crumb', { href: ctx.href('local') }, '← ', t('Local SEO'))

export default async function render(root, ctx) {
  useStyle(new URL('./style.css', import.meta.url).href)
  const [view, id] = ctx.route.rest
  if (view === 'b' && id) return (await import('./business.js')).default(root, ctx, id)
  if (view === 'scan' && id) return (await import('./business.js')).renderScan(root, ctx, id)
  const project = ctx.project
  const unit = await distanceUnit(project)
  const [businesses, scans] = await Promise.all([listBusinesses(project.id), listScans(project.id)])
  const tracked = businesses.filter((b) => b.tracked)
  const add = async () => {
    const b = await addBusiness(ctx, unit)
    if (b) ctx.go(`local/b/${b.id}`)
  }
  const remove = async (b) => {
    if (!(await confirm(t('Delete {name}?', { name: b.title }), t('Its rankings and reviews are deleted too.')))) return
    if (!(await deleteBusiness(b.id))) return toast(t('Wait for the current check to finish.'), 'danger')
    ctx.refresh()
  }
  const trash = (onclick) => button('', { small: true, ghost: true, icon: 'trash', title: t('Delete'), onclick })
  const units = segmented([{ value: 'km', label: 'km' }, { value: 'mi', label: 'mi' }], unit, async (v) => {
    await db.setSetting('local:unit', v)
    ctx.refresh()
  }, t('Distances in'))
  root.replaceChildren(pageHead(t('Local SEO'), t('Where each business shows on Google Maps, point by point around it.'), units, button(t('Add business'), { primary: true, icon: 'plus', onclick: add })))
  if (!tracked.length) root.append(empty('pin', t('Track where you rank on Google Maps'), t('Find the listing, choose keywords and an area, then check: one search per keyword at every point of the grid.')))
  else {
    root.append(h('ul.seo-local-bizlist', tracked.map((b) => {
      const mine = scans.filter((s) => s.businessId === b.id)
      const last = groupChecks(mine).find((c) => c.status === 'done' && c.completed)
      const line = mine.some(isActive) ? t('Checking now') : last ? `${t('Checked {ago}', { ago: formatAgo(last.at) })} · ${t('In the top 3')} ${last.top3Percent ?? 0}%` : t('Not checked yet')
      const avg = last?.averageTotalRank ?? null
      const area = AREAS[areaOf(b)]
      return h('li.seo-local-biz',
        h('a.seo-local-biz__link', { href: ctx.href('local', `b/${b.id}`) },
          h('span.seo-local-glyph', { dataset: { size: b.gridSize } }, Array.from({ length: b.gridSize ** 2 }, () => h('i'))),
          h('span.seo-local-biz__main', h('strong', b.title), b.address ? h('small', b.address) : null, h('small.seo-muted', line)),
          h('span.seo-local-biz__area', area ? h('strong', t(area.name)) : null, h('small', areaLabel(b, unit))),
          avg === null ? h('span') : h('span.seo-local-rankchip', { title: t('Average position'), style: { background: heat(avg).fill, color: heat(avg).ink } }, formatNumber(avg)),
          icon('chevron')),
        trash(() => remove(b)))
    })))
  }
  const others = businesses.filter((b) => !b.tracked)
  if (others.length) {
    root.append(section(t('Other profiles'), t('Competitors and businesses you looked up.'), dataTable({
      name: 'local-profiles', compact: true, onRow: (b) => ctx.go(`local/b/${b.id}`),
      columns: [
        { key: 'title', label: t('Business') },
        { key: 'category', label: t('Category'), value: (b) => b.profile?.category ?? b.category ?? null },
        { key: 'rating', label: t('Rating'), num: true, digits: 1, value: (b) => b.profile?.rating ?? b.rating ?? null },
        { key: 'reviews', label: t('Reviews'), num: true, value: (b) => b.profile?.reviews ?? b.reviewsTotal ?? null },
        { key: 'complete', label: t('Complete'), num: true, value: (b) => (b.profile ? completeness(profileChecks(b.profile, { domain: project.domain })) : null) },
        { key: 'del', label: '', sortable: false, export: false, render: (b) => trash(() => remove(b)) },
      ],
      rows: others,
    }).node))
  }
  const loose = scans.filter((s) => !s.businessId)
  if (loose.length) {
    root.append(section(t('Grid scans'), null, dataTable({
      name: 'local-scans', compact: true, onRow: (s) => ctx.go(`local/scan/${s.id}`),
      columns: [
        { key: 'keyword', label: t('Keyword') },
        { key: 'title', label: t('Business') },
        { key: 'at', label: t('Date'), render: (s) => formatAgo(s.at), csv: (s) => new Date(s.at).toISOString() },
        { key: 'status', label: t('Status'), value: (s) => t(s.status) },
        { key: 'avg', label: t('Average position'), num: true, digits: 1, value: (s) => s.summary?.averageTotalRank ?? null },
        { key: 'del', label: '', sortable: false, export: false, render: (s) => (isActive(s) ? null : trash(async () => {
          if (!(await confirm(t('Delete'), s.keyword))) return
          await deleteScan(s.id)
          ctx.refresh()
        })) },
      ],
      rows: loose,
    }).node))
  }
}
