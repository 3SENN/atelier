/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest'
import { contrastRatio } from '@shared/accent'
import { PRIVATE_LOOK, PRIVATE_SHEET, profileTokens, profileVariables, windowTokens } from '@shared/profile'
import { startChatOptions } from '../src/main/ipc'
import { AD_API_FEATURES, applyPrivacySwitches } from '../src/main/privacy/adApis'
import { tabShield } from '../src/main/privacy/feature'
import { titleBarOverlayFor } from '../src/main/system/titleBar'
import { shieldCount } from '../src/renderer/src/components/address'

// Private windows (SH-32b), the pill's shield (SH-37b) and Chromium's ad APIs (PV-05).

describe('private windows', () => {
  it('make every chat they start private, whatever the call asks (CH-30)', () => {
    expect(startChatOptions({ companionId: 'c' }, true)).toEqual({ companionId: 'c', private: true })
    expect(startChatOptions({ companionId: 'c', private: false }, true)).toEqual({ companionId: 'c', private: true })
    expect(startChatOptions({ companionId: 'c' }, false)).toEqual({ companionId: 'c' })
    expect(startChatOptions({ private: true }, false)).toEqual({ private: true })
  })

  it('wear one dark violet look in either mode, readable like a profile hue', () => {
    expect(windowTokens('moss', 'light', true)).toEqual(PRIVATE_LOOK)
    expect(windowTokens('moss', 'dark', true)).toEqual(PRIVATE_LOOK)
    expect(windowTokens('moss', 'light')).toEqual(profileTokens('moss', 'light'))
    const vars = profileVariables('fig', true)
    expect(vars['--profile-ground-light']).toBe(PRIVATE_LOOK.ground)
    expect(vars['--profile-ground-dark']).toBe(PRIVATE_LOOK.ground)
    // White text on the capsule and the Private label; violet text on the private sheet and raised cards (styles.css).
    expect(contrastRatio('#ffffff', PRIVATE_LOOK.hue)).toBeGreaterThanOrEqual(4.5)
    for (const surface of [PRIVATE_SHEET, '#2a2336', PRIVATE_LOOK.ground]) expect(contrastRatio(PRIVATE_LOOK.text, surface), surface).toBeGreaterThanOrEqual(4.5)
  })

  it('stand apart from every profile’s ground', () => {
    for (const hue of ['stone', 'fig', 'moss', 'tide', 'clay', 'dusk', 'plum', 'sun', 'peony'] as const) {
      expect(PRIVATE_LOOK.ground).not.toBe(profileTokens(hue, 'dark').ground)
    }
  })

  it('colour the Windows and Linux title bar dark, on the private sheet or ground', () => {
    expect(titleBarOverlayFor({ mode: 'light', layout: 'sidebar', hue: 'stone', isPrivate: true })).toMatchObject({ color: PRIVATE_SHEET, symbolColor: '#f1efec' })
    expect(titleBarOverlayFor({ mode: 'light', layout: 'horizontal', hue: 'stone', isPrivate: true })).toMatchObject({ color: PRIVATE_LOOK.ground, symbolColor: '#f1efec' })
    expect(titleBarOverlayFor({ mode: 'light', layout: 'sidebar', hue: 'stone' })).toMatchObject({ color: '#fdfcfa', symbolColor: '#1c1a17' })
  })
})

describe('the pill’s shield (SH-37b)', () => {
  const page = { web: true, blockerLoaded: true, enabled: true, rule: 'default' as const, blocked: 0 }

  it('counts what the blocker stopped once it has stopped something', () => {
    expect(tabShield(page)).toBeNull()
    expect(tabShield({ ...page, blocked: 12 })).toEqual({ blocked: 12, off: false })
    // A site set to block counts even with blocking off elsewhere.
    expect(tabShield({ ...page, enabled: false, rule: 'block', blocked: 3 })).toEqual({ blocked: 3, off: false })
  })

  it('says blocking is off on a site allowed while it is on elsewhere', () => {
    expect(tabShield({ ...page, rule: 'allow' })).toEqual({ blocked: 0, off: true })
    // Off everywhere is the person's own choice: nothing to point out on every page.
    expect(tabShield({ ...page, enabled: false, rule: 'allow' })).toBeNull()
    expect(tabShield({ ...page, enabled: false })).toBeNull()
  })

  it('shows nothing for pages that aren’t websites or before the blocker has loaded', () => {
    expect(tabShield({ ...page, web: false, blocked: 4 })).toBeNull()
    expect(tabShield({ ...page, blockerLoaded: false, rule: 'allow' })).toBeNull()
  })

  it('keeps the count short', () => {
    expect(shieldCount(7)).toBe('7')
    expect(shieldCount(99)).toBe('99')
    expect(shieldCount(100)).toBe('99+')
  })
})

describe('Chromium’s ad APIs (PV-05)', () => {
  it('go into --disable-features beside what is there, never twice', () => {
    const switches = new Map<string, string>([['disable-features', 'FedCm,Fledge']])
    const commandLine = { getSwitchValue: (name: string) => switches.get(name) ?? '', appendSwitch: (name: string, value?: string) => void switches.set(name, value ?? '') }
    applyPrivacySwitches(commandLine)
    applyPrivacySwitches(commandLine)
    const names = (switches.get('disable-features') ?? '').split(',')
    expect(names[0]).toBe('FedCm')
    for (const name of AD_API_FEATURES) expect(names.filter((n) => n === name)).toHaveLength(1)
    expect(AD_API_FEATURES).toEqual(expect.arrayContaining(['BrowsingTopics', 'Fledge', 'AdInterestGroupAPI', 'FencedFrames']))
  })
})
