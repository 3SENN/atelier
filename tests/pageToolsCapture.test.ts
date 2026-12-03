/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, expect, it, vi } from 'vitest'

// The colour picker's main side (PT-03): the still the loupe reads, what a
// pick copies (hex, or rgb() on Shift-click) and the toast. The overlay,
// clipboard and toasts are stand-ins; the loupe itself is the overlay's.

const { clipboard, toast } = vi.hoisted(() => ({ clipboard: { writeText: vi.fn() }, toast: vi.fn() }))

vi.mock('electron', () => ({ clipboard, nativeImage: { createFromBitmap: vi.fn() } }))
vi.mock('../src/main/pageTools/feedback', () => ({ toast, savedToast: vi.fn(), saveTarget: vi.fn(async () => null), copyPng: vi.fn(async () => undefined) }))
vi.mock('../src/main/siteOverlay', () => ({ paneAnchor: () => ({ kind: 'rect', rect: { x: 0, y: 0, width: 400, height: 200 } }) }))
vi.mock('../src/main/log', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))

import type { PageCaptureProps } from '@shared/overlay/pageTools'
import type { WindowContext } from '../src/main/features/types'
import { mainT } from '../src/main/i18n/mainT'
import { openPageCapture } from '../src/main/pageTools/capture'
import type { Tab } from '../src/main/tabs'

const still = {
  isEmpty: () => false,
  getSize: () => ({ width: 4, height: 2 }),
  getScaleFactors: () => [1],
  toBitmap: () => Buffer.alloc(4 * 2 * 4),
  toDataURL: () => 'data:image/png;base64,AAAA',
  toJPEG: () => Buffer.from([1, 2, 3]),
}
const tab = { id: 't1', view: { webContents: { isDestroyed: () => false, capturePage: async () => still, getURL: () => 'https://example.com/' } } } as unknown as Tab

function windowAnswering(result: unknown): { win: WindowContext; open: ReturnType<typeof vi.fn> } {
  const open = vi.fn(async () => result)
  const win = { tabs: { isChromeDrawn: () => false, contentBounds: () => ({ x: 0, y: 0, width: 400, height: 200 }) }, chrome: { capturePage: async () => still }, overlay: { open } } as unknown as WindowContext
  return { win, open }
}

beforeEach(() => {
  clipboard.writeText.mockClear()
  toast.mockClear()
})

describe('the colour picker (PT-03)', () => {
  it('opens the loupe over a lossless still of the tab', async () => {
    const { win, open } = windowAnswering({})
    await openPageCapture(win, tab, 'color')
    expect(open).toHaveBeenCalledWith('page-capture', expect.anything(), { mode: 'color', image: 'data:image/png;base64,AAAA', width: 4, height: 2, fullPage: true } satisfies PageCaptureProps, { tabId: 't1' })
    // A screenshot's still only has to look right.
    const shot = windowAnswering({})
    await openPageCapture(shot.win, tab, 'screenshot')
    expect((shot.open.mock.calls[0] as unknown[])[2]).toMatchObject({ mode: 'screenshot', image: expect.stringMatching(/^data:image\/jpeg;base64,/) })
    // Esc: nothing copied.
    expect(clipboard.writeText).not.toHaveBeenCalled()
  })

  it('copies a click as hex and a Shift-click as rgb(), with a toast', async () => {
    await openPageCapture(windowAnswering({ value: { color: '#FF8000' } }).win, tab, 'color')
    expect(clipboard.writeText).toHaveBeenLastCalledWith('#ff8000')
    expect(toast).toHaveBeenLastCalledWith(expect.anything(), mainT('pageTools.color.copied', { color: '#ff8000' }), 'success', 't1')
    await openPageCapture(windowAnswering({ value: { color: 'rgb(255, 128, 0)' } }).win, tab, 'color')
    expect(clipboard.writeText).toHaveBeenLastCalledWith('rgb(255, 128, 0)')
  })

  it('copies nothing that isn’t a colour', async () => {
    for (const color of ['javascript:alert(1)', '#ff80', 'rgb(1,2,3)', 'hsl(0, 0%, 0%)']) await openPageCapture(windowAnswering({ value: { color } }).win, tab, 'color')
    expect(clipboard.writeText).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
  })
})
