/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Reaching the person's own sites: a site audit reads pages, checks links,
// robots.txt and sitemaps; IndexNow checks the key file. Atelier never lets
// a pack connect to a site on its own: the pack asks for each site by name
// (atelier.permissions.request, "optionalPermissions.anyHost"), the person
// says yes or no, and can take it back on the pack's page. Pages go through
// Atelier (atelier.fetch), without the person's cookies or sign-ins, and
// never to this computer or the local network. atelier.render opens a page
// in a hidden, sign-in-free window to read it as a browser shows it, for
// sites that build their pages with JavaScript.
import { t } from './i18n.js'

const bridge = () => globalThis.atelier ?? null

/** The host of a URL or a bare domain, lowercased; '' when it isn't one. */
export function hostOf(urlOrHost) {
  try {
    return new URL(/^https?:\/\//i.test(urlOrHost) ? urlOrHost : `https://${urlOrHost}`).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/** The hosts a site answers on: example.com and www.example.com go together. */
export function siteHosts(domain) {
  const host = hostOf(domain)
  if (!host) return []
  const bare = host.replace(/^www\./, '')
  return [...new Set([bare, `www.${bare}`])]
}

/** Whether the pack may already read these hosts (no question asked). */
export async function canReach(hosts) {
  const a = bridge()
  if (!a?.permissions?.has) return false
  const answer = await a.permissions.has({ network: hosts }).catch(() => null)
  return Boolean(answer?.granted)
}

/**
 * Asks the person to let the pack read a site (both example.com and
 * www.example.com). Resolves true when it may; false when they said no.
 */
export async function askForSite(domain) {
  const hosts = siteHosts(domain)
  if (hosts.length === 0) throw new Error(t('Enter a domain such as example.com.'))
  if (await canReach(hosts)) return true
  const a = bridge()
  if (!a?.permissions?.request) throw new Error(t('This version of Atelier can’t read other sites for a pack yet. Update Atelier.'))
  const answer = await a.permissions.request({ network: hosts })
  return Boolean(answer?.granted)
}

/**
 * Reads one address on a site the pack may reach, through Atelier: no
 * cookies, redirects not followed (the answer says where it goes), a time
 * limit. Resolves { status, headers, body, url, ms }.
 */
export async function siteFetch(url, { method = 'GET', headers = {}, timeout = 20_000, follow = false, body } = {}) {
  const a = bridge()
  if (!a?.fetch) throw new Error(t('This page can’t reach other sites.'))
  const started = performance.now()
  const res = await a.fetch(url, { method, headers, timeout, redirect: follow ? 'follow' : 'manual', ...(body === undefined ? {} : { body }) })
  return { status: res.status, headers: res.headers ?? {}, body: res.body ?? '', url: res.url ?? url, ms: res.ms ?? Math.round(performance.now() - started) }
}

/** Whether this Atelier can render pages with JavaScript for the pack. */
export function canRender() {
  return typeof bridge()?.render === 'function'
}

/**
 * Opens a page in a hidden window without sign-ins and reads it once it has
 * settled: { url, status, title, html, ms }.
 */
export async function renderPage(url, { timeout = 30_000, mobile = false } = {}) {
  if (!canRender()) throw new Error(t('This version of Atelier can’t render pages for a pack yet.'))
  return bridge().render(url, { timeout, device: mobile ? 'mobile' : 'desktop' })
}
