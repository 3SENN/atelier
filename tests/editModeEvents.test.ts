/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest'
import { editModeHandling } from '../src/preload/editModeEvents'

// While edit mode is on, the app hears none of the person's events (docs/studio.md › Edit mode).

const real = (type: string, over: Partial<{ onLayer: boolean; inEditedText: boolean }> = {}) => ({ type, trusted: true, onLayer: false, inEditedText: false, ...over })

describe('edit mode and the page’s events', () => {
  it('keeps clicks, keys, moves and the wheel from the app', () => {
    expect(editModeHandling(real('click'), 'edit')).toEqual({ stop: true, prevent: true })
    // A game's arrow keys don't move it, but focus and scrolling still work.
    expect(editModeHandling(real('keydown'), 'edit')).toEqual({ stop: true, prevent: false })
    expect(editModeHandling(real('keyup'), 'note')).toEqual({ stop: true, prevent: false })
    expect(editModeHandling(real('pointermove'), 'edit')).toEqual({ stop: true, prevent: false })
    expect(editModeHandling(real('mouseover'), 'edit')).toEqual({ stop: true, prevent: false })
    expect(editModeHandling(real('wheel'), 'edit')).toEqual({ stop: true, prevent: false })
  })

  it('lets the text being edited keep its caret, and Atelier’s layer its own events', () => {
    expect(editModeHandling(real('click', { inEditedText: true }), 'edit')).toEqual({ stop: true, prevent: false })
    expect(editModeHandling(real('keydown', { inEditedText: true }), 'edit')).toEqual({ stop: true, prevent: false })
    expect(editModeHandling(real('keydown', { onLayer: true }), 'note')).toEqual({ stop: false, prevent: false })
    expect(editModeHandling(real('click', { onLayer: true }), 'edit')).toEqual({ stop: false, prevent: false })
  })

  it('changes nothing with edit mode off, for events the page made up, or for others', () => {
    expect(editModeHandling(real('keydown'), 'off')).toEqual({ stop: false, prevent: false })
    expect(editModeHandling({ ...real('click'), trusted: false }, 'edit')).toEqual({ stop: false, prevent: false })
    expect(editModeHandling(real('focus'), 'edit')).toEqual({ stop: false, prevent: false })
  })
})
