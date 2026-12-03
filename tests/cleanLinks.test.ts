/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest'
import type { ContextMenuParams, MenuItemConstructorOptions, OnBeforeRequestListenerDetails } from 'electron'

const clipboard = vi.hoisted(() => ({ writeText: vi.fn() }))
vi.mock('electron', () => ({ clipboard, Menu: {} }))

import { CLEAN_URL_RULES, DEBOUNCE_RULES, QUERY_FILTER_RULES } from '../src/main/privacy/braveLists'
import {
  MAX_HOPS,
  cappedReferrer,
  cleanLinkForCopy,
  cleanLinksLayer,
  debounceTarget,
  filterQuery,
  isSpeculativeNavigation,
  matchesPattern,
  queryFilterTarget,
  sanitizeUrl,
  stripParams,
  type CleanLinksContext,
  type NavigationRequest,
} from '../src/main/privacy/cleanLinks'
import type { AppContext, WindowContext } from '../src/main/features/types'
import { registerLinkMenu } from '../src/main/linkMenu'
import { pageMenuSections } from '../src/main/pageMenu'
import type { Tab } from '../src/main/tabs'
import { addressMenu } from '../src/renderer/src/components/sidebar/logic/menus'

// Clean links (PV-06 to PV-11). The query-filter cases are Brave's own, from
// brave-core components/query_filter/browser/utils_unittest.cc, run against
// the same lists (braveLists.ts); Brave's initiator is a page's origin, which
// Atelier reads from the navigation's referrer.

const nav = (url: string, initiator: string | null, redirectedFrom: string | null = null, method = 'GET', internalRedirect = false): NavigationRequest => ({ url, initiator, redirectedFrom, method, internalRedirect })

describe('Brave’s lists', () => {
  it('hold the rules Atelier applies, and every pattern parses', () => {
    expect(QUERY_FILTER_RULES[0]?.include).toEqual(['*://*/*'])
    expect(QUERY_FILTER_RULES[0]?.params).toEqual(expect.arrayContaining(['fbclid', 'gclid', 'msclkid', 'mc_eid', 'twclid', 'ttclid', 'wbraid', 'yclid']))
    // utm_* is left to Copy clean link, as in Brave.
    expect(QUERY_FILTER_RULES.flatMap((r) => r.params)).not.toContain('utm_source')
    expect(DEBOUNCE_RULES.length).toBeGreaterThan(30)
    expect(DEBOUNCE_RULES.every((r) => ['redirect', 'base64,redirect', 'regex-path'].includes(r.action))).toBe(true)
    expect(DEBOUNCE_RULES.some((r) => r.include.some((p) => p.includes('brave.software')))).toBe(false)
    expect(CLEAN_URL_RULES.flatMap((r) => r.params)).toContain('utm_source')
    for (const rule of [...QUERY_FILTER_RULES, ...DEBOUNCE_RULES, ...CLEAN_URL_RULES]) for (const p of rule.include) expect(matchesPattern(new URL('https://example.com/'), p) !== null, p).toBe(true)
  })
})

describe('match patterns', () => {
  it('follow Chromium’s: * schemes, *. subdomains and the path with its query', () => {
    expect(matchesPattern(new URL('https://www.instagram.com/p/1'), '*://*.instagram.com/*')).toBe(true)
    expect(matchesPattern(new URL('https://instagram.com/p/1'), '*://*.instagram.com/*')).toBe(true)
    expect(matchesPattern(new URL('https://notinstagram.com/p/1'), '*://*.instagram.com/*')).toBe(false)
    expect(matchesPattern(new URL('http://youtu.be/x'), '*://youtu.be/*')).toBe(true)
    expect(matchesPattern(new URL('https://buy.geni.us/Proxy.ashx?GR_URL=x'), 'https://buy.geni.us/Proxy.ashx?*')).toBe(true)
    expect(matchesPattern(new URL('http://buy.geni.us/Proxy.ashx?GR_URL=x'), 'https://buy.geni.us/Proxy.ashx?*')).toBe(false)
    expect(matchesPattern(new URL('ftp://example.com/'), '*://*/*')).toBe(false)
  })
})

describe('tracking parameters on navigation (PV-06, Brave’s FilterQueryTrackers)', () => {
  it('strip from a cross-site navigation, by initiator or redirect source', () => {
    expect(queryFilterTarget(nav('https://test.com/?gclid=123', 'https://brave.com', 'https://brave.com'))).toBe('https://test.com/')
    // The redirect source decides over the initiator.
    expect(queryFilterTarget(nav('https://test.com/?gclid=123', 'https://test.com', 'https://brave.com'))).toBe('https://test.com/')
    expect(queryFilterTarget(nav('https://test.com/?fbclid=123', 'https://brave.com'))).toBe('https://test.com/')
    expect(queryFilterTarget(nav('https://test.com/?mkt_tok=123', null, 'https://brave.com'))).toBe('https://test.com/')
  })

  it('keep every other parameter exactly as written, in order', () => {
    expect(queryFilterTarget(nav('https://test.com/?gclid=123&unsubscribe=123', 'https://brave.com'))).toBe('https://test.com/?unsubscribe=123')
    expect(queryFilterTarget(nav('https://test.com/?gclid=123&Unsubscribe=123', null, 'https://brave.com'))).toBe('https://test.com/?Unsubscribe=123')
    expect(queryFilterTarget(nav('https://shop.test/p?b=2&fbclid=x&a=1&a=3#reviews', null))).toBe('https://shop.test/p?b=2&a=1&a=3#reviews')
    expect(queryFilterTarget(nav('https://shop.test/p?q=a%20b+c&gclid=1', null))).toBe('https://shop.test/p?q=a%20b+c')
  })

  it('leave typed and outside links filtered too: no page means no initiator', () => {
    expect(queryFilterTarget(nav('https://test.com/?fbclid=1', null))).toBe('https://test.com/')
  })

  it('leave a navigation alone when there is nothing to strip, or it isn’t a GET', () => {
    expect(queryFilterTarget(nav('https://test.com/', 'https://brave.com', 'https://brave.com'))).toBeNull()
    expect(queryFilterTarget(nav('not a url', 'https://brave.com'))).toBeNull()
    for (const method of ['POST', 'PATCH', 'HEAD', 'PUT']) expect(queryFilterTarget(nav('https://test.com/?gclid=123', 'https://brave.com', 'https://brave.com', method))).toBeNull()
  })

  it('leave same-site navigations and same-site redirects alone', () => {
    expect(queryFilterTarget(nav('https://test.com/?gclid=123', 'https://test.com'))).toBeNull()
    expect(queryFilterTarget(nav('https://test.com/?gclid=123', 'https://www.test.com/page'))).toBeNull()
    expect(queryFilterTarget(nav('https://test.com/?gclid=123', null, 'https://test.com'))).toBeNull()
    expect(queryFilterTarget(nav('https://test.com/?gclid=123', 'https://brave.com', 'https://test.com'))).toBeNull()
  })

  it('leave Atelier’s own redirects alone', () => {
    expect(queryFilterTarget(nav('https://test.com/?gclid=123', 'https://brave.com', 'https://brave.com', 'GET', true))).toBeNull()
  })

  it('never touch urldefense.com, or a parameter with no value', () => {
    const defense = 'https://urldefense.com/v3/__https://www.portainer.io/hs/preferences-center/en/direct?utm_campaign=XNF&utm_source=hs_automation&_hsenc=p2&_hsmi=26__;!!MlclJBHn!0eDf-z$'
    expect(queryFilterTarget(nav(defense, 'https://brave.com'))).toBeNull()
    expect(queryFilterTarget(nav('https://test.com/?fbclid=&a=1', null))).toBeNull()
    expect(queryFilterTarget(nav('https://test.com/?fbclid&a=1', null))).toBeNull()
  })

  it('strip a site’s own parameters only on that site', () => {
    expect(queryFilterTarget(nav('https://instagram.com/?igshid=123', 'https://brave.com'))).toBe('https://instagram.com/')
    expect(queryFilterTarget(nav('http://www.instagram.com/?igshid=123', 'https://brave.com'))).toBe('http://www.instagram.com/')
    expect(queryFilterTarget(nav('https://example.com/?igshid=123', 'https://brave.com'))).toBeNull()
    expect(queryFilterTarget(nav('https://twitter.com/?ref_src=123', 'https://brave.com'))).toBe('https://twitter.com/')
    expect(queryFilterTarget(nav('https://x.com/user/status/1?s=20&t=abc', 'https://brave.com'))).toBe('https://x.com/user/status/1')
    expect(queryFilterTarget(nav('https://www.youtube.com/watch?v=abc&si=xyz', 'https://brave.com'))).toBe('https://www.youtube.com/watch?v=abc')
    expect(queryFilterTarget(nav('https://youtu.be/abc?si=xyz', 'https://brave.com'))).toBe('https://youtu.be/abc')
    expect(queryFilterTarget(nav('https://example.com/?si=1&t=2', 'https://brave.com'))).toBeNull()
  })

  it('strip conditional parameters unless the address needs them (Brave’s ConditionalFiltering)', () => {
    expect(queryFilterTarget(nav('https://test.com/?ck_subscriber_id=123', null, 'https://brave.com'))).toBe('https://test.com/')
    expect(queryFilterTarget(nav('https://unsubscribe.com/?ck_subscriber_id=123', null, 'https://brave.com'))).toBeNull()
    expect(queryFilterTarget(nav('https://test.com/?h_sid=123', null, 'https://brave.com'))).toBe('https://test.com/')
    expect(queryFilterTarget(nav('https://test.com/email/?h_sid=123', null, 'https://brave.com'))).toBeNull()
    expect(queryFilterTarget(nav('https://test.com/?h_slt=123', null, 'https://brave.com'))).toBe('https://test.com/')
    expect(queryFilterTarget(nav('https://test.com/email/?h_slt=123', null, 'https://brave.com'))).toBeNull()
    expect(queryFilterTarget(nav('https://test.com/?mkt_tok=123', null, 'https://brave.com'))).toBe('https://test.com/')
    expect(queryFilterTarget(nav('https://Unsubscribe.com/?mkt_tok=123', null, 'https://brave.com'))).toBeNull()
    expect(queryFilterTarget(nav('https://test.com/emailWebview?mkt_tok=123', null, 'https://brave.com'))).toBeNull()
  })

  it('splits on & by hand, as Brave does', () => {
    expect(stripParams('a=1&fbclid=2&&b', new Set(['fbclid']), '')).toBe('a=1&&b')
    expect(stripParams('a=1', new Set(['fbclid']), '')).toBeNull()
    expect(filterQuery('https://test.com/?gclid=1')).toBe('https://test.com/')
  })
})

describe('bounce trackers and AMP (PV-07, PV-08)', () => {
  it('skip a redirector to the address it carries', () => {
    expect(debounceTarget('https://www.awin1.com/cread.php?awinmid=1&ued=https%3A%2F%2Fshop.example%2Fitem%3Fid%3D7')).toBe('https://shop.example/item?id=7')
    expect(debounceTarget('https://go.skimresources.com/?id=1&url=https%3A%2F%2Fnews.example%2Fa')).toBe('https://news.example/a')
    expect(debounceTarget('https://www.googleadservices.com/pagead/aclk?sa=L&adurl=https://store.example/x')).toBe('https://store.example/x')
  })

  it('decode a base64 destination', () => {
    const target = Buffer.from('https://shop.example/deal').toString('base64url')
    expect(debounceTarget(`https://abc.lt.acemlna.com/Prod/link-tracker?redirectUrl=${target}&sig=1`)).toBe('https://shop.example/deal')
    expect(debounceTarget('https://abc.lt.acemlna.com/Prod/link-tracker?redirectUrl=%%%')).toBeNull()
  })

  it('open the publisher’s page instead of an AMP viewer or cache', () => {
    expect(debounceTarget('https://www.google.com/amp/s/news.example/2026/story.amp')).toBe('https://news.example/2026/story.amp')
    expect(debounceTarget('https://news-example.cdn.ampproject.org/c/s/news.example/story')).toBe('https://news.example/story')
  })

  it('put the rule’s scheme in front of a destination without one, and refuse one that has its own', () => {
    expect(debounceTarget('https://www.shareasale.com/r.cfm?b=1&urllink=shop.example%2Fitem')).toBe('https://shop.example/item')
    expect(debounceTarget('https://www.shareasale.com/r.cfm?b=1&urllink=https%3A%2F%2Fshop.example%2Fitem')).toBeNull()
  })

  it('never skip to the tracker’s own site, an IP address, a bare name or anything but http(s)', () => {
    expect(debounceTarget('https://www.awin1.com/cread.php?ued=https%3A%2F%2Fother.awin1.com%2Fx')).toBeNull()
    expect(debounceTarget('https://www.awin1.com/cread.php?ued=http%3A%2F%2F192.168.1.1%2F')).toBeNull()
    expect(debounceTarget('https://www.awin1.com/cread.php?ued=http%3A%2F%2Fintranet%2F')).toBeNull()
    expect(debounceTarget('https://www.awin1.com/cread.php?ued=javascript%3Aalert(1)')).toBeNull()
    expect(debounceTarget('https://www.awin1.com/cread.php?other=1')).toBeNull()
    expect(debounceTarget('https://news.example/?url=https://shop.example/')).toBeNull()
  })
})

describe('Copy clean link (PV-09, Brave’s strict cleaning)', () => {
  it('drops tracking from a shared link, utm_* included, and keeps the rest', () => {
    expect(cleanLinkForCopy('https://shop.example/item?id=7&utm_source=news&utm_medium=email&fbclid=abc#top')).toBe('https://shop.example/item?id=7#top')
    expect(cleanLinkForCopy('https://www.youtube.com/watch?v=abc&si=xyz')).toBe('https://www.youtube.com/watch?v=abc')
    expect(sanitizeUrl('https://shop.example/?gclid=1&utm_campaign=x')).toBe('https://shop.example/')
  })

  it('goes past a bounce tracker to where it leads', () => {
    expect(cleanLinkForCopy('https://www.awin1.com/cread.php?ued=https%3A%2F%2Fshop.example%2Fitem%3Futm_source%3Dx')).toBe('https://shop.example/item')
  })

  it('leaves anything else as it is', () => {
    expect(cleanLinkForCopy('https://example.com/search?q=atelier')).toBe('https://example.com/search?q=atelier')
    expect(cleanLinkForCopy('mailto:someone@example.com')).toBe('mailto:someone@example.com')
  })

  it('is offered on a page’s link only when it has tracking to leave out, and copies the clean address', () => {
    const off = registerLinkMenu({ settings: { get: () => ({ searchEngine: 'google', customSearchEngines: [] }) } } as unknown as AppContext)
    try {
      const section = pageMenuSections().find((s) => s.id === 'address.links')!
      const menuFor = (linkURL: string): MenuItemConstructorOptions[] =>
        section.build({ linkURL, mediaType: 'none', srcURL: '', selectionText: '', isEditable: false } as unknown as ContextMenuParams, { id: 't1' } as Tab, { tabs: { pageFullScreen: () => false } } as unknown as WindowContext)
      const cleanItem = (items: MenuItemConstructorOptions[]) => items.find((i) => i.label === 'Copy clean link')
      const tracked = menuFor('https://shop.example/item?id=7&utm_source=news&fbclid=abc')
      expect(tracked.find((i) => i.label === 'Copy link')).toBeDefined()
      cleanItem(tracked)?.click?.({} as never, undefined, {} as never)
      expect(clipboard.writeText).toHaveBeenLastCalledWith('https://shop.example/item?id=7')
      expect(cleanItem(menuFor('https://shop.example/item?id=7'))).toBeUndefined()
    } finally {
      off()
    }
  })

  it('is in the address menu for web pages only (Copy Clean Link)', () => {
    const item = (url: string) => addressMenu({ url, showFullUrls: false, canPaste: false }).find((i) => i.id === 'copy-clean')
    expect(item('https://shop.example/item?fbclid=abc')).toMatchObject({ label: 'Copy Clean Link', enabled: true })
    expect(item('http://shop.example/')?.enabled).toBe(true)
    expect(item('atelier://settings')?.enabled).toBe(false)
    expect(item('about:blank')?.enabled).toBe(false)
    expect(item('file:///Users/me/report.pdf')?.enabled).toBe(false)
  })
})

describe('the mux layer', () => {
  type Seen = { kind: string; from: string; to: string }
  const setup = (over: Partial<CleanLinksContext> = {}) => {
    const seen: Seen[] = []
    const layer = cleanLinksLayer({
      enabled: () => true,
      protectionsDown: () => false,
      isTabNavigation: () => true,
      onClean: (kind, from, to) => seen.push({ kind, from, to }),
      ...over,
    })
    // The initiator is the origin that started the navigation (Chromium's initiatorOrigin); none for a typed address.
    const request = (id: number, url: string, initiator = '', extra: Partial<OnBeforeRequestListenerDetails> = {}) =>
      layer.onBeforeRequest({ id, url, referrer: '', ...(initiator ? { initiatorOrigin: new URL(initiator).origin } : {}), method: 'GET', resourceType: 'mainFrame', webContentsId: 1, timestamp: 0, uploadData: [], ...extra } as unknown as OnBeforeRequestListenerDetails)
    return { request, seen }
  }

  it('strips a cross-site click once, then lets its own redirect through', () => {
    const { request, seen } = setup()
    expect(request(1, 'https://shop.example/?fbclid=abc&id=2', 'https://social.example/feed')).toEqual({ redirectURL: 'https://shop.example/?id=2' })
    expect(request(1, 'https://shop.example/?id=2')).toBeNull()
    expect(seen).toEqual([{ kind: 'params', from: 'https://shop.example/?fbclid=abc&id=2', to: 'https://shop.example/?id=2' }])
  })

  it('judges same-site by the initiator, not the referrer: a rel=noreferrer link on the same site keeps its parameters', () => {
    const { request } = setup()
    // Referrer empty (rel=noreferrer, a no-referrer policy or an https to http downgrade), initiator the page's origin.
    expect(request(13, 'https://www.youtube.com/watch?v=abc&si=xyz', '', { initiatorOrigin: 'https://www.youtube.com' } as Partial<OnBeforeRequestListenerDetails>)).toBeNull()
    // An opaque initiator (a sandboxed frame, a data: page) is never the same site.
    expect(request(14, 'https://shop.example/?fbclid=1', '', { initiatorOrigin: 'null' } as Partial<OnBeforeRequestListenerDetails>)).toEqual({ redirectURL: 'https://shop.example/' })
  })

  it('keeps parameters a site passes along itself, by link or by redirect', () => {
    const { request } = setup()
    expect(request(2, 'https://shop.example/a?gclid=1', 'https://shop.example/')).toBeNull()
    expect(request(3, 'https://shop.example/start', 'https://social.example/')).toBeNull()
    expect(request(3, 'https://shop.example/landing?gclid=1')).toBeNull()
  })

  it('strips what a cross-site server redirect adds', () => {
    const { request } = setup()
    expect(request(4, 'https://short.example/x', 'https://social.example/')).toBeNull()
    expect(request(4, 'https://shop.example/?gclid=9')).toEqual({ redirectURL: 'https://shop.example/' })
  })

  it('skips a bounce tracker, then strips the destination’s parameters as a cross-site redirect', () => {
    const { request, seen } = setup()
    const tracker = 'https://www.awin1.com/cread.php?ued=https%3A%2F%2Fshop.example%2F%3Ffbclid%3D1%26id%3D3'
    expect(request(5, tracker, 'https://blog.example/')).toEqual({ redirectURL: 'https://shop.example/?fbclid=1&id=3' })
    expect(request(5, 'https://shop.example/?fbclid=1&id=3')).toEqual({ redirectURL: 'https://shop.example/?id=3' })
    expect(request(5, 'https://shop.example/?id=3')).toBeNull()
    expect(seen.map((s) => s.kind)).toEqual(['bounce', 'params'])
  })

  it('stops skipping after MAX_HOPS in one navigation', () => {
    const { request } = setup()
    const tracker = (n: number) => `https://www.awin1.com/cread.php?ued=${encodeURIComponent(`https://hop${n}.example/?x=${n}`)}`
    let skips = 0
    for (let n = 0; n < MAX_HOPS + 3; n++) if (request(6, tracker(n))) skips++
    expect(skips).toBe(MAX_HOPS)
  })

  it('does nothing when switched off, on sign-in pages, with protections down, or outside a tab’s own page', () => {
    const url = 'https://shop.example/?fbclid=abc'
    expect(setup({ enabled: () => false }).request(7, url)).toBeNull()
    expect(setup({ protectionsDown: () => true }).request(8, url)).toBeNull()
    expect(setup({ isTabNavigation: () => false }).request(9, url)).toBeNull()
    expect(setup().request(10, 'https://accounts.google.com/o/oauth2/v2/auth?gclid=1&client_id=x')).toBeNull()
    expect(setup().request(11, url, '', { resourceType: 'subFrame' } as Partial<OnBeforeRequestListenerDetails>)).toBeNull()
    expect(setup().request(12, url, '', { method: 'POST' } as Partial<OnBeforeRequestListenerDetails>)).toBeNull()
  })
})

describe('referrers (PV-10)', () => {
  it('carry only the origin to another origin, and nothing from https to http', () => {
    expect(cappedReferrer({ Referer: 'https://news.example/2026/story?id=1' }, 'https://cdn.example/img.png')).toEqual({ Referer: 'https://news.example/' })
    expect(cappedReferrer({ Referer: 'https://news.example/a' }, 'https://sub.news.example/x')).toEqual({ Referer: 'https://news.example/' })
    expect(cappedReferrer({ Referer: 'https://news.example/a', Accept: '*/*' }, 'http://plain.example/')).toEqual({ Accept: '*/*' })
  })

  it('leave same-origin referrers, already-capped ones and requests without one alone', () => {
    expect(cappedReferrer({ Referer: 'https://news.example/a?b=1' }, 'https://news.example/c')).toBeNull()
    expect(cappedReferrer({ Referer: 'https://news.example/' }, 'https://cdn.example/x')).toBeNull()
    expect(cappedReferrer({ Accept: '*/*' }, 'https://cdn.example/x')).toBeNull()
  })
})

describe('speculative loads (PV-11)', () => {
  it('are the page loads speculation rules ask for, not a page’s own prefetched files', () => {
    expect(isSpeculativeNavigation({ resourceType: 'mainFrame', requestHeaders: { 'Sec-Purpose': 'prefetch' } })).toBe(true)
    expect(isSpeculativeNavigation({ resourceType: 'mainFrame', requestHeaders: { 'sec-purpose': 'prefetch;prerender' } })).toBe(true)
    expect(isSpeculativeNavigation({ resourceType: 'other', requestHeaders: { 'Sec-Purpose': 'prefetch' } })).toBe(false)
    expect(isSpeculativeNavigation({ resourceType: 'mainFrame', requestHeaders: {} })).toBe(false)
  })
})
