/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { setupSpeech, type SpeechSetup } from '../speech'
import type { Feature } from './types'

// The speech feature: the speech broker and the speech and transcription services.
let setup: SpeechSetup | null = null

export const speechFeature: Feature = {
  name: 'speech',
  app(ctx) {
    setup = setupSpeech(ctx)
    ctx.personal.broker = setup.broker
    return setup.services
  },
  // Dictation started from a window ends with it: a window closed (or its chrome crashed) mid-dictation never runs
  // the page's own cleanup, and would otherwise leave the microphone on and the helper busy.
  window(win) {
    const speech = setup?.services.speech
    if (!speech) return
    const started: string[] = []
    // Counts the cancels, so a start still on its way when one happens is cancelled when it lands.
    let cancels = 0
    let closed = false
    const cancelAll = (): void => {
      cancels++
      for (const id of started.splice(0)) speech.cancel(id)
    }
    win.window.once('closed', () => {
      closed = true
      cancelAll()
    })
    win.chrome.on('render-process-gone', cancelAll)
    return {
      speech: {
        startDictation: async () => {
          const before = cancels
          const id = await speech.startDictation()
          if (closed || cancels !== before) {
            // The window (or its chrome) went while the microphone was starting: nobody is left to stop it.
            speech.cancel(id)
            return id
          }
          // Cancelling one that has ended does nothing, so only the last few are kept.
          started.push(id)
          if (started.length > 8) started.shift()
          return id
        },
      },
    }
  },
  dispose() {
    setup?.dispose()
    setup = null
  },
}
