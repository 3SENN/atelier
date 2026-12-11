/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest'
import { addLinkGate, packAddLinkId, packsPageUrl } from '../src/shared/packs'

describe('the website’s Add link (PK-24)', () => {
  it('reads the pack id from the site’s /add/ page', () => {
    expect(packAddLinkId('https://atelierbrowser.eu/add/?pack=pdf-tools')).toBe('pdf-tools')
    expect(packAddLinkId('https://atelierbrowser.eu/add?pack=seo')).toBe('seo')
    expect(packAddLinkId('https://www.atelierbrowser.eu/add/index.html?pack=atelier-worlds')).toBe('atelier-worlds')
    expect(packAddLinkId('https://atelierbrowser.eu/add/?utm=x&pack=data-tools#top')).toBe('data-tools')
  })

  it('takes nothing else', () => {
    for (const url of [
      'http://atelierbrowser.eu/add/?pack=pdf-tools',
      'https://atelierbrowser.eu:8443/add/?pack=pdf-tools',
      'https://evil.atelierbrowser.eu/add/?pack=pdf-tools',
      'https://atelierbrowser.eu.example.com/add/?pack=pdf-tools',
      'https://atelierbrowser.eu/add/more?pack=pdf-tools',
      'https://atelierbrowser.eu/packs/?pack=pdf-tools',
      'https://atelierbrowser.eu/add/',
      'https://atelierbrowser.eu/add/?pack=',
      'https://atelierbrowser.eu/add/?pack=../etc',
      'https://atelierbrowser.eu/add/?pack=PDF%20tools',
      'atelier://packs?add=pdf-tools',
      'not a url'
    ]) expect(packAddLinkId(url), url).toBeNull()
  })

  it('opens the Packs page’s review address', () => {
    expect(packsPageUrl({ add: 'pdf-tools' })).toBe('atelier://packs?add=pdf-tools')
  })

  it('lets a page open one Add link review every few seconds, whatever pack it names', () => {
    const allow = addLinkGate(3000)
    expect(allow(1, 0)).toBe(true)
    expect(allow(1, 10)).toBe(false)
    expect(allow(1, 2999)).toBe(false)
    expect(allow(2, 20)).toBe(true)
    expect(allow(1, 3000)).toBe(true)
  })
})
