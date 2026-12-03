/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LoadStage } from '@shared/tabs'
import { AddressSurfaces, PROGRESS_FADE_MS } from '../src/main/addressSurfaces'
import type { WindowContext } from '../src/main/features/types'
import type { Tab } from '../src/main/tabs'

// The page-progress bar (DS-28): it shows while a website loads and fades
// out once it finished. A load that ends on a page the chrome draws (about:blank,
// an Atelier page, an error page) must close it too, or it stays open for good.

function fakeWindow(drawn: () => boolean) {
  const open: { instanceId: string; surface: string }[] = []
  let next = 0
  const overlay = {
    attached: true,
    open: (surface: string) => {
      open.push({ instanceId: `i${++next}`, surface })
      return new Promise(() => undefined)
    },
    update: vi.fn(),
    close: (id: string) => {
      const at = open.findIndex((s) => s.instanceId === id)
      if (at >= 0) open.splice(at, 1)
    },
    openSurfaces: () => open,
  }
  const win = {
    window: { isDestroyed: () => false },
    overlay,
    tabs: { isChromeDrawn: () => drawn(), active: () => null },
  } as unknown as WindowContext
  return { win, bars: () => open.filter((s) => s.surface === 'page-progress').length }
}

const tab = { id: 't1' } as Tab
const info = (loadStage: LoadStage) => ({ loadStage, loadStartedAt: loadStage === 'finished' || loadStage === 'idle' ? null : 1 })

describe('the page-progress bar', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows while a website loads and fades out once it finished', () => {
    const { win, bars } = fakeWindow(() => false)
    const surfaces = new AddressSurfaces(win, () => undefined)
    surfaces.load(tab, info('started'))
    expect(bars()).toBe(1)
    surfaces.load(tab, info('finished'))
    expect(bars()).toBe(1)
    vi.advanceTimersByTime(PROGRESS_FADE_MS)
    expect(bars()).toBe(0)
  })

  it('closes when a load from a website ends on about:blank', () => {
    let drawn = false
    const { win, bars } = fakeWindow(() => drawn)
    const surfaces = new AddressSurfaces(win, () => undefined)
    // did-start-loading fires while the old page's address is still http.
    surfaces.load(tab, info('started'))
    expect(bars()).toBe(1)
    drawn = true
    surfaces.load(tab, info('finished'))
    expect(bars()).toBe(0)
    vi.advanceTimersByTime(PROGRESS_FADE_MS * 4)
    expect(bars()).toBe(0)
  })

  it('closes when a load fails into the error page the chrome draws', () => {
    let drawn = false
    const { win, bars } = fakeWindow(() => drawn)
    const surfaces = new AddressSurfaces(win, () => undefined)
    surfaces.load(tab, info('started'))
    surfaces.load(tab, info('response'))
    expect(bars()).toBe(1)
    // The failed load covers the tab with the error page before it stops.
    drawn = true
    surfaces.load(tab, info('finished'))
    expect(bars()).toBe(0)
    // Retry from the error page: no bar while the chrome still draws it, one once the website loads.
    surfaces.load(tab, info('started'))
    expect(bars()).toBe(0)
    drawn = false
    surfaces.load(tab, info('response'))
    expect(bars()).toBe(1)
  })
})
