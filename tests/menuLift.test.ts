/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { liftedZIndex } from '../src/renderer/src/ui/lift'

// A menu opened from inside a sheet or dialog (the Studio's ⋯ menu) draws
// above that layer. Popovers and the kit menus share one rule.

class FakeElement {
  constructor(
    public zIndex = 'auto',
    public parentElement: FakeElement | null = null,
  ) {}
}

beforeEach(() => {
  vi.stubGlobal('Element', FakeElement)
  vi.stubGlobal('getComputedStyle', (el: FakeElement & { vars?: Record<string, string> }) => ({
    zIndex: el.zIndex,
    getPropertyValue: (name: string) => el.vars?.[name] ?? '',
  }))
  vi.stubGlobal('document', { documentElement: Object.assign(new FakeElement(), { vars: { '--z-popover': ' 900' } }) })
})

afterEach(() => vi.unstubAllGlobals())

describe('liftedZIndex', () => {
  it('lifts above a modal that holds the anchor', () => {
    const modal = new FakeElement('1000', new FakeElement())
    const button = new FakeElement('auto', new FakeElement('2', modal))
    expect(liftedZIndex(button)).toBe(1001)
  })

  it('keeps the default level in the window itself', () => {
    const button = new FakeElement('auto', new FakeElement('10', new FakeElement()))
    expect(liftedZIndex(button)).toBeNull()
  })

  it('keeps the default level for a point or nothing', () => {
    expect(liftedZIndex({ x: 4, y: 8 })).toBeNull()
    expect(liftedZIndex(null)).toBeNull()
  })
})
