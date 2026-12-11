/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Links out of a pack's pages (docs/apps.md › Links out). One decision for
// atelier.open(url) and for a page's own <a target="_blank"> links and
// window.open, which the sandbox turns into a new Atelier tab instead of a
// window of the pack's:
//   - only http and https, never with a user name or password in it;
//   - a host the pack may already send requests to (permissions.network, a
//     connection) opens as atelier.open always did; a page's own link to it
//     also needs a click;
//   - any other public website opens only with permissions.links "any",
//     which the review card shows, and only right after a click or key in
//     the page (the person asked for it: an address can carry what the pack
//     read);
//   - a draft (test_pack, the Studio) opens nothing: its log says what would.
// The bridge adds the reach check, 5 tabs a minute and the opening itself.

import type { HandlerDetails, WebContents } from 'electron'
import { packFetchAllowed, publicHostProblem, type PackPermissions } from '@shared/packs'
import { gestures, isGestureInput } from '../popupBlocker'
import type { PackMode } from './sandbox'

/** The one value permissions.links takes: links to any website open in a new tab, from a click. */
export const PACK_LINKS_ANY = 'any' as const

/** How a link asks: atelier.open(url), or a page's own target=_blank link or window.open. */
export type PackLinkVia = 'open' | 'window'

export type PackLinkDecision =
  /** `named`: on a host the pack may send requests to, so the reach check applies. */
  | { action: 'open'; href: string; named: boolean }
  /** A draft's link: nothing opens; the log (and test_pack's result) says it would. */
  | { action: 'would-open'; href: string; named: boolean }
  | { action: 'refuse'; why: string }

export interface PackLinkAsk {
  url: string
  via: PackLinkVia
  /** permissions.links. */
  links: PackPermissions['links']
  /** Where the pack may send requests: permissions.network and its connections' origins. */
  network: readonly string[]
  /** A draft under test or in the Studio. */
  trial: boolean
  /** Whether the person just clicked or typed in the page; called only when it matters, since it may use the gesture up. */
  gesture: () => boolean
}

/** An address a link may open: its href, or why not. */
export function packLinkAddress(raw: string): { ok: true; url: URL } | { ok: false; why: string } {
  const text = String(raw ?? '').trim()
  if (!/^https?:\/\//i.test(text)) return { ok: false, why: 'Only http and https addresses open.' }
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return { ok: false, why: 'That address is not valid.' }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, why: 'Only http and https addresses open.' }
  if (!url.hostname) return { ok: false, why: 'That address is not valid.' }
  if (url.username || url.password) return { ok: false, why: 'A link can’t carry a user name or password.' }
  return { ok: true, url }
}

/** Whether a link may open, and how: the checks that need no lookup (the bridge adds the reach check for a named host). */
export function decidePackLink(a: PackLinkAsk): PackLinkDecision {
  const address = packLinkAddress(a.url)
  if (!address.ok) return { action: 'refuse', why: address.why }
  const href = address.url.href
  // An address can carry what a pack read, so without the links permission it opens only where the pack may already send requests.
  const named = packFetchAllowed(a.network, href)
  if (!named) {
    if (a.links !== PACK_LINKS_ANY) return { action: 'refuse', why: 'A pack opens only addresses on hosts in its network permission, or any website with permissions.links "any".' }
    const problem = publicHostProblem(address.url.hostname)
    if (problem) return { action: 'refuse', why: `${address.url.hostname} ${problem}: permissions.links opens public websites only; name it in permissions.network.` }
  }
  // A page's own link opens a tab only when the person clicked it (as a pop-up blocker would); so does any website atelier.open names.
  if ((a.via === 'window' || !named) && !a.gesture()) return { action: 'refuse', why: 'A link opens only right after a click or key press in the page.' }
  return a.trial ? { action: 'would-open', href, named } : { action: 'open', href, named }
}

/**
 * A pack page's window.open or target=_blank link, as setWindowOpenHandler
 * hands it over. The sandbox always denies the window itself; when this says
 * open, the bridge opens the address in a new tab.
 */
export function decidePackWindowOpen(details: Pick<HandlerDetails, 'url'>, pack: { mode: PackMode; permissions: Pick<PackPermissions, 'network' | 'links'>; origins?: readonly string[] }, gesture: () => boolean): PackLinkDecision {
  return decidePackLink({ url: details.url, via: 'window', links: pack.permissions.links, network: [...pack.permissions.network, ...(pack.origins ?? [])], trial: pack.mode !== 'installed', gesture })
}

/** What a test run's log says for a link it didn't open (test_pack lists these lines). */
export const wouldOpenLine = (href: string): string => `would open ${href}`

/** Log lines about links, for test_pack's result: what would open and what was refused. */
export function linkLogLines(messages: readonly string[]): string[] {
  return messages.filter((m) => m.startsWith('would open ') || /^(open|link) refused: /.test(m))
}

const watched = new WeakSet<WebContents>()

/** Notes each real click, key and tap in a pack's page, so a link can tell it was asked for (popupBlocker's clock). */
export function watchPackGestures(contents: WebContents): void {
  if (watched.has(contents) || contents.isDestroyed()) return
  watched.add(contents)
  const id = contents.id
  contents.on('input-event', (_event, input) => {
    if (isGestureInput(input.type, 'key' in input ? String(input.key) : undefined)) gestures.note(id)
  })
  contents.once('destroyed', () => gestures.forget(id))
}

/** Whether the person just clicked or typed in this page; uses the gesture up, so one click opens one tab. */
export const packLinkGesture = (contents: WebContents): boolean => typeof contents.id === 'number' && gestures.consume(contents.id)

/**
 * The sandbox's window-open handler for a pack's page: the window is always
 * denied, and `link` gets the address to open as a tab (or not). Watches the
 * page's clicks for the gesture check too.
 */
export function hardenPackLinks(contents: WebContents, link: (details: HandlerDetails) => void): void {
  watchPackGestures(contents)
  contents.setWindowOpenHandler((details) => {
    try {
      link(details)
    } catch {
      // The link stays closed; the bridge logs why.
    }
    return { action: 'deny' }
  })
}
