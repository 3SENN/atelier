/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// SEO: keyword research, rank tracking, site audits, backlinks, local SEO,
// Search Console and Analytics, and how AI answers mention you, for your own
// sites, on your own DataForSEO account. Everything is kept on this computer
// in the pack's own storage. Its design and the data it asks for follow
// OpenSEO (github.com/every-app/open-seo, MIT); the code is the pack's own.
//
// This is the shell: the sidebar, the project picker and the router
// (#/p/<project>/<page>/<rest>?<query>). Pages live in features/ and load
// when first opened. core/ has what every page shares.
import { activeProvider, ensureKey } from './core/dfs.js'
import { t, translatePage } from './core/i18n.js'
import { getProject, listProjects, touchProject } from './core/projects.js'
import { button, failure, h, icon, loading, replace } from './core/ui.js'
import { GLOBAL_PAGES, GROUPS, PAGES } from './features/index.js'


translatePage()

const app = document.getElementById('app')
const nav = h('nav.seo-nav', { 'aria-label': t('Navigation') })
const main = h('main.seo-main', { tabIndex: -1 })
const banner = h('div.seo-banner', { hidden: true })
replace(app, h('div.seo-shell', nav, h('div.seo-content', banner, main)))

let cleanup = null
let renderToken = 0

/** Where the person is: { project, page, rest, query } from the address's hash. */
function parse() {
  const raw = location.hash.replace(/^#\/?/, '')
  const [path, qs = ''] = raw.split('?')
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent)
  const query = Object.fromEntries(new URLSearchParams(qs))
  if (parts[0] === 'p' && parts[1]) return { projectId: parts[1], page: parts[2] || 'dashboard', rest: parts.slice(3), query }
  return { projectId: null, page: parts[0] || '', rest: parts.slice(1), query }
}

/** Goes to a page: go('/p/<id>/keywords?q=shoes'), or relative to the project: go('keywords?q=…'). */
export function go(path, { replaceHistory = false } = {}) {
  let target = path
  if (!target.startsWith('/')) {
    const { projectId } = parse()
    target = projectId ? `/p/${encodeURIComponent(projectId)}/${target}` : `/${target}`
  }
  const hash = `#${target}`
  if (replaceHistory) history.replaceState(null, '', hash)
  else if (location.hash !== hash) location.hash = hash
  else void route()
  if (replaceHistory) void route()
}

/** The address of a page in the project (for links). */
export function href(projectId, page, rest = '', query = null) {
  const q = query ? `?${new URLSearchParams(query)}` : ''
  return `#/p/${encodeURIComponent(projectId)}/${page}${rest ? `/${rest}` : ''}${q}`
}

async function drawNav(project, current) {
  const projects = await listProjects()
  const picker = h('select.ax-select.seo-nav__project', { 'aria-label': t('Project'), onchange: (e) => {
    const v = e.target.value
    if (v === '__all') go('/projects')
    else if (v === '__new') go('/projects?new=1')
    else go(`/p/${encodeURIComponent(v)}`)
  } },
  projects.map((p) => h('option', { value: p.id, selected: project?.id === p.id }, p.name)),
  h('option', { value: '__sep', disabled: true }, '──────'),
  h('option', { value: '__all', selected: !project }, t('All projects')),
  h('option', { value: '__new' }, t('New project')))
  const items = []
  if (project) {
    for (const g of GROUPS) {
      const pages = PAGES.filter((p) => p.group === g.id)
      items.push(h('div.seo-nav__group', h('div.seo-nav__label', t(g.label)), pages.map((p) => h('a.seo-nav__item', { href: href(project.id, p.id), 'aria-current': current === p.id ? 'page' : undefined }, icon(p.icon), h('span', t(p.label))))))
    }
  }
  const foot = h('div.seo-nav__foot',
    h('a.seo-nav__item', { href: '#/companion', 'aria-current': current === 'companion' ? 'page' : undefined }, icon('chat'), h('span', t('Use with your companion'))),
    h('a.seo-nav__item', { href: '#/settings', 'aria-current': current === 'settings' ? 'page' : undefined }, icon('gear'), h('span', t('Settings'))),
  )
  replace(nav, h('div.seo-nav__top', h('div.seo-nav__brand', icon('trend'), h('span', t('SEO'))), picker), h('div.seo-nav__scroll', items), foot)
}

async function drawBanner() {
  const which = await activeProvider({ fresh: true }).catch(() => null)
  banner.hidden = Boolean(which)
  if (!which) replace(banner, h('div.ax-notice.ax-notice--warning.seo-banner__box', icon('key'), h('span', t('Add your DataForSEO key to get SEO data.')), button(t('Add key'), { small: true, primary: true, onclick: async () => {
    if (await ensureKey({ ask: true })) drawBanner()
  } })))
}

async function route() {
  const token = ++renderToken
  const where = parse()
  if (cleanup) {
    try {
      cleanup()
    } catch {
      // A page that fails to clean up doesn't stop the next one.
    }
    cleanup = null
  }
  let project = null
  if (where.projectId) {
    project = await getProject(where.projectId)
    if (!project || project.archivedAt) {
      replace(main, failure(new Error(t(project ? 'That project is archived. Restore it under All projects.' : 'That project is gone.'))))
      await drawNav(null, '')
      return
    }
  } else if (!where.page) {
    // The start: the project used last, else the list (which offers a new one).
    const projects = await listProjects()
    if (token !== renderToken) return
    if (projects.length) return go(`/p/${encodeURIComponent(projects[0].id)}`, { replaceHistory: true })
    return go('/projects', { replaceHistory: true })
  }
  const def = project ? PAGES.find((p) => p.id === where.page) : GLOBAL_PAGES[where.page]
  await drawNav(project, where.page)
  if (token !== renderToken) return
  if (!def) {
    replace(main, failure(new Error(t('That page doesn’t exist.'))))
    return
  }
  document.title = `${t(def.label)}${project ? ` · ${project.name}` : ''} · ${t('SEO')}`
  replace(main, loading())
  try {
    const mod = await def.load()
    if (token !== renderToken) return
    if (project) void touchProject(project.id)
    const root = h('div.seo-page')
    replace(main, root)
    const ctx = {
      project,
      route: { page: where.page, rest: where.rest, query: where.query },
      go,
      href: (page, rest, query) => href(project?.id, page, rest, query),
      refresh: () => route(),
      refreshNav: () => drawNav(project, where.page),
      refreshKey: () => drawBanner(),
    }
    const done = await mod.default(root, ctx)
    if (token === renderToken && typeof done === 'function') cleanup = done
  } catch (err) {
    if (token === renderToken) replace(main, failure(err, () => route()))
    console.error(err)
  }
  main.focus({ preventScroll: true })
}

window.addEventListener('hashchange', () => void route())
void drawBanner()
void route()

// A site audit that is running keeps crawling while the app is open, on any page; the crawler loads only then.
void import('./core/db.js')
  .then((db) => db.list('audit', { filter: (a) => a.status === 'running' && a.mode === 'site', limit: 1 }))
  .then((running) => running.length > 0 && import('./features/audit/logic.js').then((m) => m.startPageDriver()))
  .catch(() => undefined)

// The companion can open the app at a page through Atelier (atelier://apps/seo#/p/…): nothing more to do here.
