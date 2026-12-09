/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp', isPackaged: false } }))

import { captureStill, pageStill } from '../src/main/pageStill'

// A picture that goes with something (edit mode's Ask, notes): a compositor
// hiccup is tried again, and one that lasts leaves the picture out.

const noWait = { sleep: async () => undefined }

describe('a page’s picture', () => {
  it('tries again after a passing failure', async () => {
    let calls = 0
    const capture = vi.fn(async () => {
      if (++calls < 3) throw new Error('UnknownVizError')
      return 'image'
    })
    expect(await captureStill(capture, 'test', noWait)).toBe('image')
    expect(capture).toHaveBeenCalledTimes(3)
  })

  it('gives up with null when it keeps failing', async () => {
    const capture = vi.fn(async () => {
      throw new Error('UnknownVizError')
    })
    expect(await captureStill(capture, 'test', { ...noWait, attempts: 4 })).toBeNull()
    expect(capture).toHaveBeenCalledTimes(4)
  })

  it('keeps a hidden view hidden, and takes nothing of a page that is gone', async () => {
    const wc = { isDestroyed: () => false, capturePage: vi.fn(async () => ({ isEmpty: () => false })) }
    const rect = { x: 1, y: 2, width: 30, height: 40 }
    expect(await pageStill(wc as never, 'test', rect, noWait)).not.toBeNull()
    expect(wc.capturePage).toHaveBeenCalledWith(rect, { stayHidden: true })
    const gone = { isDestroyed: () => true, capturePage: vi.fn() }
    expect(await pageStill(gone as never, 'test', undefined, noWait)).toBeNull()
    expect(gone.capturePage).not.toHaveBeenCalled()
  })
})
