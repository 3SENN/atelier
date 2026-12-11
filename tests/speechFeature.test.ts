/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'

// The speech services, faked: a start that lands when the test says so.
const speech = {
  pending: [] as Array<(id: string) => void>,
  cancelled: [] as string[],
  startDictation(): Promise<string> {
    return new Promise((resolve) => speech.pending.push(resolve))
  },
  cancel(id: string): void {
    speech.cancelled.push(id)
  },
}
vi.mock('../src/main/speech', () => ({ setupSpeech: () => ({ broker: {}, services: { speech }, dispose() {} }) }))

const { speechFeature } = await import('../src/main/features/speech')

function windowWith(): { win: { window: EventEmitter; chrome: EventEmitter }; start(): Promise<string> } {
  speechFeature.app?.({ personal: {} } as never)
  const win = { window: new EventEmitter(), chrome: new EventEmitter() }
  const parts = speechFeature.window?.(win as never) as { speech: { startDictation(): Promise<string> } }
  return { win, start: () => parts.speech.startDictation() }
}

describe('dictation started from a window', () => {
  it('ends with the window, even when the window closes while the microphone is starting', async () => {
    speech.pending = []
    speech.cancelled = []
    const { win, start } = windowWith()
    const first = start()
    speech.pending.shift()?.('d1')
    await first
    const second = start()
    win.window.emit('closed')
    expect(speech.cancelled).toEqual(['d1'])
    speech.pending.shift()?.('d2')
    await second
    expect(speech.cancelled).toEqual(['d1', 'd2'])
  })

  it('cancels a start that lands after the chrome crashed, and starts again once it is back', async () => {
    speech.pending = []
    speech.cancelled = []
    const { win, start } = windowWith()
    const lost = start()
    win.chrome.emit('render-process-gone')
    speech.pending.shift()?.('d3')
    await lost
    expect(speech.cancelled).toEqual(['d3'])
    const again = start()
    speech.pending.shift()?.('d4')
    await again
    win.window.emit('closed')
    expect(speech.cancelled).toEqual(['d3', 'd4'])
  })
})
