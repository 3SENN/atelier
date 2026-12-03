/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { siteOfHost } from '@shared/domains'
import { SETTINGS } from '@shared/settingsRegistry'
import { withoutReporting } from '../src/main/privacy'
import { farblingSeed } from '../src/main/privacy/fingerprint'
import { FORGET_DELAY_MS, SiteForgetter, originsToClear, siteAndOrigin } from '../src/main/privacy/forget'
import { canSleep, keptActive } from '../src/main/tabSleep'
import { MAX_FORGET_ORIGINS, PrivacyExceptionStore } from '../src/main/privacy/exceptions'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addKeepActive, KEEP_ACTIVE_MAX } from '../src/renderer/src/settings/sections/general/keepActive'
import { matchesLanguage } from '../src/renderer/src/settings/sections/privacy/shieldsLogic'

// Forget-on-close (PV-18), the fingerprinting seed (PV-15), reporting
// headers (PV-16), sites kept active (SS-07b) and the defaults.

describe('the site of a host', () => {
  it('is its registrable domain, forgiving typed input', () => {
    expect(siteOfHost('mail.example.com')).toBe('example.com')
    expect(siteOfHost('https://www.Example.co.uk/path?x=1')).toBe('example.co.uk')
    expect(siteOfHost('user.github.io')).toBe('user.github.io')
    expect(siteOfHost('localhost:3000')).toBe('localhost')
    expect(siteOfHost('192.168.1.10')).toBe('192.168.1.10')
    expect(siteOfHost('not a host')).toBeNull()
    expect(siteOfHost('')).toBeNull()
  })
})

describe('forget a site when it closes (PV-18)', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const setup = (marked = ['shop.example']) => {
    const cleared: { site: string; origins: string[] }[] = []
    const forgetter = new SiteForgetter({
      forgets: (_session, site) => marked.includes(site),
      clear: async (_session, site, origins) => void cleared.push({ site, origins }),
    })
    return { forgetter, cleared, session: {} }
  }

  it('clears a marked site 30 s after its last tab closes, with every origin it had', () => {
    const { forgetter, cleared, session } = setup()
    forgetter.shown(session, 't1', 'https://www.shop.example/cart')
    forgetter.shown(session, 't2', 'https://accounts.shop.example/login')
    forgetter.closed(session, 't1')
    vi.advanceTimersByTime(FORGET_DELAY_MS)
    expect(cleared).toEqual([])
    forgetter.closed(session, 't2')
    expect(forgetter.pending(session, 'shop.example')).toBe(true)
    vi.advanceTimersByTime(FORGET_DELAY_MS)
    expect(cleared).toEqual([{ site: 'shop.example', origins: ['https://www.shop.example', 'https://accounts.shop.example'] }])
  })

  it('counts navigating away as closing, and coming back in time as never having left', () => {
    const { forgetter, cleared, session } = setup()
    forgetter.shown(session, 't1', 'https://shop.example/')
    forgetter.shown(session, 't1', 'https://news.example/')
    vi.advanceTimersByTime(FORGET_DELAY_MS / 2)
    forgetter.shown(session, 't1', 'https://shop.example/again')
    vi.advanceTimersByTime(FORGET_DELAY_MS)
    expect(cleared).toEqual([])
    forgetter.shown(session, 't1', 'about:blank')
    vi.advanceTimersByTime(FORGET_DELAY_MS)
    expect(cleared.map((c) => c.site)).toEqual(['shop.example'])
  })

  it('keeps a site a tab still has: one moving between windows, or a sleeping tab’s blank page', () => {
    const { forgetter, cleared, session } = setup()
    forgetter.shown(session, 't1', 'https://shop.example/')
    // A move: closed in one window, shown again at once in the other.
    forgetter.closed(session, 't1')
    forgetter.shown(session, 't1', 'https://shop.example/', { keep: true })
    // Sleep: the new page is blank and isn't a navigation away.
    forgetter.shown(session, 't1', '', { keep: true })
    vi.advanceTimersByTime(FORGET_DELAY_MS * 2)
    expect(cleared).toEqual([])
  })

  it('leaves unmarked sites alone, and keeps each window’s session apart', () => {
    const { forgetter, cleared, session } = setup()
    const other = {}
    forgetter.shown(session, 't1', 'https://news.example/')
    forgetter.closed(session, 't1')
    forgetter.shown(other, 't9', 'https://shop.example/')
    forgetter.shown(session, 't2', 'https://shop.example/')
    forgetter.closed(session, 't2')
    vi.advanceTimersByTime(FORGET_DELAY_MS)
    // The other session still shows the site, but sessions keep their own cookies, so this one forgets it.
    expect(cleared.map((c) => c.site)).toEqual(['shop.example'])
  })

  it('records each origin a marked site uses, for clears after a restart, and what it saw before being marked', () => {
    const remembered: string[] = []
    const marked = new Set<string>()
    const forgetter = new SiteForgetter({
      forgets: (_s, site) => marked.has(site),
      remember: (_s, _site, origin) => void remembered.push(origin),
      clear: async () => undefined,
    })
    const session = {}
    forgetter.shown(session, 't1', 'https://mail.shop.example/inbox')
    expect(remembered).toEqual([])
    expect(forgetter.seenOrigins(session, 'shop.example')).toEqual(['https://mail.shop.example'])
    marked.add('shop.example')
    forgetter.shown(session, 't1', 'https://docs.shop.example/')
    forgetter.shown(session, 't1', 'https://docs.shop.example/other')
    expect(remembered).toEqual(['https://docs.shop.example'])
  })

  it('sweeps marked sites no tab shows after a start', async () => {
    const { forgetter, cleared, session } = setup(['shop.example', 'mail.example'])
    forgetter.shown(session, 't1', 'https://mail.example/')
    await forgetter.sweep(session, ['shop.example', 'mail.example'])
    expect(cleared.map((c) => c.site)).toEqual(['shop.example'])
  })

  it('clears the site’s own and www. origins over both schemes, and only web pages count', () => {
    expect(originsToClear('shop.example', ['https://a.shop.example'])).toEqual(['https://a.shop.example', 'https://shop.example', 'https://www.shop.example', 'http://shop.example', 'http://www.shop.example'])
    expect(siteAndOrigin('atelier://settings')).toBeNull()
    expect(siteAndOrigin('https://m.shop.example:8443/x')).toEqual({ site: 'shop.example', origin: 'https://m.shop.example:8443' })
  })
})

describe('the fingerprinting seed (PV-15)', () => {
  it('is stable for a site in a session, differs between sites and sessions, and is absent on sign-in pages', () => {
    const a = {}
    const b = {}
    const seed = farblingSeed(a, 'https://www.news.example/story')
    expect(seed).toBeTypeOf('number')
    expect(farblingSeed(a, 'https://cdn.news.example/frame')).toBe(seed)
    expect(farblingSeed(a, 'https://shop.example/')).not.toBe(seed)
    expect(farblingSeed(b, 'https://www.news.example/')).not.toBe(seed)
    expect(farblingSeed(a, 'https://accounts.google.com/signin')).toBeNull()
    expect(farblingSeed(a, 'atelier://settings')).toBeNull()
  })
})

describe('reporting headers (PV-16)', () => {
  it('are dropped, whatever their case, and other headers stay', () => {
    expect(withoutReporting({ NEL: ['{}'], 'Report-To': ['{}'], 'reporting-endpoints': ['a="x"'], 'Content-Type': ['text/html'] })).toEqual({ 'Content-Type': ['text/html'] })
    expect(withoutReporting({ 'Content-Type': ['text/html'] })).toBeNull()
  })
})

describe('sites kept active (SS-07b)', () => {
  const tab = { visible: false, pinned: false, audible: false, capturing: false, agentControlled: false, asleep: false, chromeDrawn: false, lastActiveAt: 0 }

  it('never sleep, by their whole site', () => {
    expect(keptActive('https://app.chat.example/room', ['chat.example'])).toBe(true)
    expect(keptActive('https://other.example/', ['chat.example'])).toBe(false)
    expect(keptActive('about:blank', ['chat.example'])).toBe(false)
    expect(canSleep({ ...tab, keepActive: true }, 10 * 60 * 60_000, 5)).toBe(false)
    expect(canSleep(tab, 10 * 60 * 60_000, 5)).toBe(true)
  })

  it('are added by their site once, from whatever is typed', () => {
    expect(addKeepActive([], 'https://web.whatsapp.com/')).toEqual(['whatsapp.com'])
    expect(addKeepActive(['whatsapp.com'], 'whatsapp.com')).toBeNull()
    expect(addKeepActive([], 'no spaces allowed')).toBeNull()
    expect(addKeepActive(Array.from({ length: KEEP_ACTIVE_MAX }, (_, i) => `s${i}.example`), 'one.more.example')).toBeNull()
  })

  it('take an IP address, IPv6 too, which the saved list accepts and tabs match', () => {
    const schema = SETTINGS.tabSleepExceptions.schema
    const v6 = addKeepActive([], 'http://[::1]:3000/')
    expect(v6).toEqual(['::1'])
    expect(addKeepActive([], '[2001:db8::1]')).toEqual(['2001:db8::1'])
    expect(addKeepActive([], '192.168.1.10')).toEqual(['192.168.1.10'])
    expect(schema.safeParse(v6).success).toBe(true)
    expect(schema.safeParse(['192.168.1.10', '2001:db8::1', 'chat.example']).success).toBe(true)
    expect(keptActive('http://[::1]:3000/app', ['::1'])).toBe(true)
    // Unbracketed IPv6 isn't an address anyone can type into the bar: it is refused like any other non-site.
    expect(addKeepActive([], '::1')).toBeNull()
    expect(schema.safeParse(['Chat.example']).success).toBe(false)
    expect(schema.safeParse(['a/b']).success).toBe(false)
  })
})

describe('defaults, as Brave’s', () => {
  it('turn the protections on and add nothing extra', () => {
    expect(SETTINGS.fingerprintProtection.default).toBe(true)
    expect(SETTINGS.dangerousSiteLists.default).toBe(true)
    expect(SETTINGS.webrtcPolicy.default).toBe('default')
    expect(SETTINGS.adblockLists.default).toEqual([])
    expect(SETTINGS.adblockCustomFilters.default).toBe('')
    expect(SETTINGS.tabSleepExceptions.default).toEqual([])
  })

  it('point out the regional list that fits the person’s language', () => {
    expect(matchesLanguage('nl', 'nl-NL')).toBe(true)
    expect(matchesLanguage('de', 'en-US')).toBe(false)
    expect(matchesLanguage(undefined, 'en')).toBe(false)
  })
})

describe('origins kept for forgotten sites (PV-18)', () => {
  it('survive a restart, only for marked sites, capped, and go once the site is cleared or unmarked', () => {
    const dir = mkdtempSync(join(tmpdir(), 'atelier-forget-'))
    try {
      const file = join(dir, 'privacy-exceptions.json')
      const store = new PrivacyExceptionStore(file)
      store.noteForgetOrigin('shop.example', 'https://mail.shop.example')
      expect(store.forgetOriginsOf('shop.example')).toEqual([])
      store.set('forget', 'shop.example', true)
      store.noteForgetOrigin('shop.example', 'https://mail.shop.example')
      store.noteForgetOrigin('shop.example', 'https://mail.shop.example/not-an-origin')
      for (let i = 0; i < MAX_FORGET_ORIGINS + 5; i++) store.noteForgetOrigin('shop.example', `https://s${i}.shop.example`)
      const again = new PrivacyExceptionStore(file)
      expect(again.forgetOriginsOf('shop.example')).toHaveLength(MAX_FORGET_ORIGINS)
      expect(again.forgetOriginsOf('shop.example')[0]).toBe('https://mail.shop.example')
      again.clearForgetOrigins('shop.example')
      expect(new PrivacyExceptionStore(file).forgetOriginsOf('shop.example')).toEqual([])
      again.noteForgetOrigin('shop.example', 'https://www.shop.example')
      again.set('forget', 'shop.example', false)
      expect(new PrivacyExceptionStore(file).forgetOriginsOf('shop.example')).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
