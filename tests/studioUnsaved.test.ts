/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest'
import { moveUnsavedEdit, setUnsavedEdit, subscribeUnsaved, unsavedEdit, unsavedPaths, unsavedVersion } from '../src/renderer/src/studio/unsaved'

// The Studio's Files keeps what you typed outside the file's view (docs/studio.md
// › Files): picking another file, another section or closing the sheet loses nothing.

describe('edits not saved yet', () => {
  it('outlive the view, per draft and file, until saved or discarded', () => {
    const heard = vi.fn()
    const off = subscribeUnsaved(heard)
    const before = unsavedVersion()
    setUnsavedEdit('notes', 'app/main.js', { base: 'a', text: 'ab' })
    setUnsavedEdit('other', 'app/main.js', { base: 'x', text: 'xy' })
    expect(unsavedEdit('notes', 'app/main.js')).toEqual({ base: 'a', text: 'ab' })
    expect(unsavedPaths('notes')).toEqual(['app/main.js'])
    expect(unsavedVersion()).toBeGreaterThan(before)
    expect(heard).toHaveBeenCalledTimes(2)
    // The same edit again is no change.
    setUnsavedEdit('notes', 'app/main.js', { base: 'a', text: 'ab' })
    expect(heard).toHaveBeenCalledTimes(2)
    // Typed back to how it was: nothing to save.
    setUnsavedEdit('notes', 'app/main.js', { base: 'a', text: 'a' })
    expect(unsavedEdit('notes', 'app/main.js')).toBeNull()
    expect(unsavedPaths('other')).toEqual(['app/main.js'])
    setUnsavedEdit('other', 'app/main.js', null)
    expect(unsavedPaths('other')).toEqual([])
    off()
  })

  it('moves with a file renamed in the Studio', () => {
    setUnsavedEdit('notes', 'a.js', { base: '', text: 'let a' })
    moveUnsavedEdit('notes', 'a.js', 'lib/a.js')
    expect(unsavedEdit('notes', 'a.js')).toBeNull()
    expect(unsavedEdit('notes', 'lib/a.js')).toEqual({ base: '', text: 'let a' })
    setUnsavedEdit('notes', 'lib/a.js', null)
  })
})
