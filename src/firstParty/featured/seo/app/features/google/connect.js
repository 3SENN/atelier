/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// What both Google pages share: connecting the account (with the guide to the
// person's own Google Cloud desktop client, which Atelier asks for on the
// pack's page), errors with their fix, the site and property pickers, tiles.
import * as db from '../../core/db.js'
import { formatAgo, formatNumber, t, wordsFor } from '../../core/i18n.js'
import { badge, button, confirm, externalLink, h, icon, input, loading, notice, replace, toast } from '../../core/ui.js'
import { listProperties, setProperty, sortProperties } from './ga4.js'
import { accountName, apiLibraryUrl, googleStatus, PERMISSION_LABELS, saveBinding, setSite, signIn, signOut, siteLabel, siteMatches, sortSites, listSites } from './logic.js'

await wordsFor(import.meta.url)

const GUIDE_DONE = 'seo:googleSignedInOnce'

/** Stat tiles with a change against the previous period: [{ label, value, change: { better, text, title }, title }]; with onclick (returning on), a toggle. */
export function tiles(items) {
  return h('div.seo-stats', items.map((s) => h(s.onclick ? 'button.seo-stat' : 'div.seo-stat', { title: s.title, ...(s.onclick && { type: 'button', 'aria-pressed': String(s.on), onclick: (e) => e.currentTarget.setAttribute('aria-pressed', String(s.onclick())) }) }, h('span.seo-stat__label', s.label), h('span.seo-stat__value.ax-num', s.value ?? '–'), s.change ? h(`span.seo-stat__delta${s.change.better ? '.is-up' : s.change.better === false ? '.is-down' : ''}`, { title: s.change.title }, s.change.text) : null)))
}

/** A change in a table cell, coloured by direction (up is better). */
export function delta(now, before, format = (n) => formatNumber(n)) {
  if (before === null || before === undefined || now === null || now === undefined) return h('span.ax-muted', '–')
  const d = now - before
  return h(`span.seo-google-delta${d > 0 ? '.is-up' : d < 0 ? '.is-down' : ''}`, { title: `${format(before)} → ${format(now)}` }, `${d > 0 ? '+' : d < 0 ? '−' : ''}${format(Math.abs(d))}`)
}

export const updatedLine = (at) => (at ? h('span.ax-small.ax-muted', t('Updated {when}', { when: formatAgo(at) })) : null)

export async function copyText(text) {
  await navigator.clipboard.writeText(text).then(() => toast(t('Copied.'), 'success'), (err) => toast(String(err?.message ?? err), 'danger'))
}

// Reports fetched in this session, so switching tabs or coming back is instant.
const cache = new Map()
export async function cached(key, make, fresh = false) {
  const hit = cache.get(key)
  if (!fresh && hit && Date.now() - hit.at < 600_000) return hit.value
  const value = { ...(await make()), fetchedAt: Date.now() }
  cache.set(key, { at: Date.now(), value })
  if (cache.size > 60) cache.delete(cache.keys().next().value)
  return value
}
export const clearCache = () => cache.clear()

/** Signs in; resolves true once signed in. A missing client opens the guide. */
async function doSignIn(say, guideNode) {
  try {
    await signIn()
    globalThis.localStorage?.setItem(GUIDE_DONE, '1')
    toast(t('Signed in.'), 'success')
    return true
  } catch (err) {
    const text = String(err?.message ?? err)
    if (/client id/i.test(text)) {
      say(notice(t('Enter your Google client ID and secret in Atelier first: Packs › SEO › Sign-ins. The guide shows where they come from.'), 'warning'))
      if (guideNode) guideNode.open = true
    } else if (!/cancel|closed|abort/i.test(text)) say(notice(t('Signing in didn’t work: {reason}', { reason: text.slice(0, 300) }), 'danger'))
    return false
  }
}

/** The steps to the person's own Google Cloud desktop client, each with its link. */
export function guide() {
  const link = (path, text) => externalLink(`https://console.cloud.google.com/${path}`, text)
  const steps = [
    [t('Create a Google Cloud project (free, any name).'), link('projectcreate', t('New project'))],
    [t('With that project selected, open each API and press Enable.'), ...['gsc', 'ga4data', 'ga4admin'].map((api) => externalLink(apiLibraryUrl(api), { gsc: 'Search Console API', ga4data: 'Analytics Data API', ga4admin: 'Analytics Admin API' }[api]))],
    [t('In Google Auth Platform press Get started: a name, your email, audience External.'), link('auth/overview', 'Google Auth Platform')],
    [t('Under Audience press Publish app; in Testing the sign-in ends every 7 days. “Not verified” is expected for your own app.'), link('auth/audience', t('Audience'))],
    [t('Under Clients create a client of type Desktop app and copy its ID and secret.'), link('auth/clients', 'Clients')],
    [t('In Atelier open Packs › SEO, and under Sign-ins paste them at Google account. They stay in your system keychain.')],
    [t('Press Sign in with Google, pick the account with your data and tick every box. If Google warns the app isn’t verified, choose Advanced and continue.')],
  ]
  return h('details.seo-google-guide', { open: !globalThis.localStorage?.getItem(GUIDE_DONE) },
    h('summary', t('Set up your Google Cloud app')),
    h('ol.seo-google-guide__steps', steps.map(([text, ...links]) => h('li', text, links.length ? h('div.ax-cluster', links) : null))),
    h('p.ax-hint', t('Atelier only reads; it never changes anything at Google.')),
  )
}

/** The card that connects the Google account. */
export function connectPanel({ onDone, status } = {}) {
  const said = h('div')
  const steps = guide()
  const go = button(t('Sign in with Google'), { primary: true, icon: 'google', onclick: async () => {
    go.disabled = true
    replace(said)
    if (await doSignIn((n) => replace(said, n), steps)) onDone?.()
    go.disabled = false
  } })
  return h('section.ax-card.seo-card',
    h('div.seo-google-connect__head', icon('google', 'ax-icon seo-google-connect__icon'), h('div', h('h2.ax-section__title', t('Connect your Google account')), h('p.ax-muted', t('Search Console and Analytics read your own Google data, free. Atelier signs in as your own Google Cloud app, which you set up once in about ten minutes.')))),
    status && !status.available ? notice(t('Update Atelier to sign in to Google.'), 'warning') : go,
    said,
    steps,
  )
}

/** How many projects read Google as an account. Ones from before accounts used the first: that is written down, so removing it never moves them to another. */
async function usersOf(id, first) {
  const all = await db.list('google-binding')
  const pin = (x) => x && { ...x, account: x.account || first }
  for (const b of all) if (first && [b.gsc, b.ga4].some((x) => x && !x.account)) await saveBinding(b.projectId, (o) => ({ gsc: pin(o.gsc), ga4: pin(o.ga4) }))
  return all.filter((b) => [b.gsc, b.ga4].some((x) => x && (x.account || first) === id)).length
}

/** The Google accounts (the one `using` names in the summary): each with its state and Remove, and Add another. */
export function accountLine(status, { onChange, using, open = false } = {}) {
  const say = h('div')
  const list = status.accounts
  const add = async () => {
    replace(say)
    if (await doSignIn((n) => replace(say, n))) onChange?.()
  }
  const remove = async (a, i) => {
    const n = await usersOf(a.id, list[0]?.id)
    const name = accountName(a, i)
    if (!(await confirm(t('Remove {name}?', { name }), n ? t('{n} project(s) read Google as this account. They stop updating until you sign in with it again or pick again.', { n }) : t('No project uses it.'), { label: t('Remove') }))) return
    await signOut(a.id || undefined)
    toast(t('Removed {name}.', { name }), 'success')
    onChange?.()
  }
  const shown = list.find((a) => a.id === using) ?? (list.length === 1 ? list[0] : null)
  return h('details.seo-google-account.ax-small', { open },
    h('summary', icon('google'), h('span', shown ? accountName(shown, list.indexOf(shown)) : t('{n} Google accounts', { n: list.length }))),
    h('ul.seo-google-account__list', list.map((a, i) => h('li', h('span', accountName(a, i)), a.signedIn ? null : [badge(t('Sign-in ended'), 'warning'), button(t('Sign in again'), { small: true, primary: true, onclick: add })], button(t('Remove'), { small: true, ghost: true, onclick: () => remove(a, i) })))),
    button(list.length ? t('Add another Google account') : t('Sign in with Google'), { small: true, icon: 'google', onclick: add }),
    say,
  )
}

/** Settings' Google part: every account, with add and remove. */
export const accountsSection = async (onChange) => accountLine(await googleStatus(), { onChange, open: true })

/** A Google failure with its fix: sign in again, the Cloud page that turns an API on, pick again, or retry. */
export function googleFailure(err, { retry, onChange, repick } = {}) {
  const code = err?.code
  const say = h('div')
  // Signing in again with the same account keeps its place (and asks for every permission again).
  const again = ['signed_out', 'scope', 'gone'].includes(code)
  return notice([
    h('strong', err?.message ?? String(err)),
    err?.fix ? h('p', err.fix) : null,
    h('div.ax-cluster.seo-gap-top',
      again ? button(t('Sign in again'), { small: true, primary: true, icon: 'google', onclick: async () => {
        if (await doSignIn((n) => replace(say, n))) onChange?.()
      } }) : null,
      err?.link ? externalLink(err.link, t('Open the fix')) : null,
      repick && ['not_found', 'no_access', 'not_connected', 'gone'].includes(code) ? button(t('Pick again'), { small: true, onclick: repick }) : null,
      retry && !again ? button(t('Retry'), { small: true, onclick: retry }) : null),
    say,
  ], ['rate_limited', 'unavailable'].includes(code) ? 'warning' : 'danger')
}

/** How an account's list went, as OpenSEO says it: sign-in ended, the API turned off, couldn't load, or nothing there. */
function accountState(g, none, retry, add) {
  const code = g.err?.code
  if (code === 'signed_out' || code === 'scope') return [badge(t('Sign-in ended'), 'warning'), button(t('Sign in again'), { small: true, onclick: add })]
  if (code === 'api_disabled') return [badge(g.err.message, 'warning'), externalLink(g.err.link, t('Open the fix'))]
  if (g.err) return [badge(t('Couldn’t load'), 'danger'), button(t('Retry'), { small: true, onclick: retry })]
  return g.items.length ? null : badge(none, 'neutral')
}

/** A list to pick one from, grouped by Google account, with a search box once it is long; row(item) gives { title, sub, match, disabled }. */
function picker({ title, hint, load, row, choose, none, emptyText, emptyLink, onChange }) {
  const body = h('div', loading())
  const say = h('div')
  const add = async () => (await doSignIn((n) => replace(say, n))) && draw()
  const draw = async () => {
    replace(body, loading())
    const groups = await Promise.all((await googleStatus()).accounts.map(async (a, i) => {
      const g = { a, name: accountName(a, i) }
      if (!a.signedIn) return { ...g, err: { code: 'signed_out' } }
      return load(a.id).then((items) => ({ ...g, items: items.map((item) => ({ ...row(item), item })) }), (err) => ({ ...g, err }))
    }))
    const count = groups.reduce((n, g) => n + (g.items?.length ?? 0), 0)
    if (!count && groups.every((g) => g.items)) return replace(body, notice([h('strong', t('Nothing here yet')), h('p', emptyText), h('div.ax-cluster', emptyLink, button(t('Look again'), { small: true, onclick: draw }), button(t('Add another Google account'), { small: true, onclick: add }))]), say)
    const list = h('div')
    const fill = (q = '') => replace(list, groups.map((g) => {
      const rows = (g.items ?? []).filter((r) => !q || `${r.title} ${r.sub}`.toLowerCase().includes(q))
      return h('div.seo-google-picker__group', h('div.seo-google-picker__account.ax-cluster', icon('google'), h('strong', g.name), accountState(g, none, draw, add)), rows.length ? h('ul.seo-google-picker__list', rows.map((r) => {
        const pick = button(t('Use this'), { small: true, primary: r.match, disabled: r.disabled, onclick: async () => {
          pick.disabled = true
          await choose(r.item, g.a.id).catch((err) => replace(body, googleFailure(err, { retry: draw, onChange })))
        } })
        return h('li.seo-google-picker__item', h('div.seo-google-picker__text', h('strong', r.title), h('span.ax-small.ax-muted', r.sub)), h('div.ax-cluster', r.match ? badge(t('Matches this project'), 'success') : null, pick))
      })) : null)
    }))
    const find = count > 8 ? input({ type: 'search', placeholder: t('Find'), oninput: (e) => fill(e.target.value.trim().toLowerCase()) }) : null
    fill()
    replace(body, find, list, button(t('Add another Google account'), { small: true, icon: 'google', onclick: add }), say)
  }
  void draw()
  return h('section.ax-card.seo-card', h('h2.ax-section__title', title), hint ? h('p.ax-muted', hint) : null, body)
}

/** Picks the project's Search Console site; ones matching its domain first, unverified ones disabled. */
export function sitePicker(project, { onPicked, onChange }) {
  return picker({
    title: t('Pick the Search Console site for {name}', { name: project.name }),
    hint: t('A domain property covers every page; a URL prefix only the addresses that start with it.'),
    load: async (account) => sortSites(await listSites(account), project.domain),
    row: (s) => ({ item: s, title: siteLabel(s.siteUrl), sub: `${t(s.siteUrl.startsWith('sc-domain:') ? 'Domain property' : 'URL prefix')} · ${t(PERMISSION_LABELS[s.permissionLevel] ?? s.permissionLevel)}`, match: siteMatches(s.siteUrl, project.domain), disabled: !s.selectable }),
    choose: async (s, account) => {
      await setSite(project.id, s.siteUrl, account)
      toast(t('Connected: {name}', { name: siteLabel(s.siteUrl) }), 'success')
      onPicked?.()
    },
    none: t('No websites found'),
    emptyText: t('Add and verify your site in Search Console, or sign in with the account that has it.'),
    emptyLink: externalLink('https://search.google.com/search-console', 'Search Console'),
    onChange,
  })
}

/** Picks the project's Google Analytics 4 property; names mentioning its domain first. */
export function propertyPicker(project, { onPicked, onChange }) {
  return picker({
    title: t('Pick the Analytics property for {name}', { name: project.name }),
    load: async (account) => sortProperties(await listProperties(account), project.domain),
    row: (p) => ({ item: p, title: p.displayName || p.propertyId, sub: `${p.accountDisplayName} · ${p.propertyId.slice(11)}`, match: false }),
    choose: async (p, account) => {
      await setProperty(project.id, p.propertyId, account)
      toast(t('Connected: {name}', { name: p.displayName }), 'success')
      onPicked?.()
    },
    none: t('No properties found'),
    emptyText: t('Ask for viewer access to your Google Analytics 4 property, or sign in with the account that has it.'),
    emptyLink: externalLink('https://analytics.google.com/', 'Google Analytics'),
    onChange,
  })
}
