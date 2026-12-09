/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// A picture of a page that something else goes with (a question to the
// companion, notes): Chromium's compositor sometimes fails a capture
// (UnknownVizError, typically for a view that isn't on screen, or a passing
// hiccup). It is tried again a few times; when it still fails, the caller
// goes on without the picture rather than failing the whole action.
import type { NativeImage, Rectangle, WebContents } from 'electron'
import { log } from './log'

export interface StillOptions {
  /** Tries in all (the first included). */
  attempts?: number
  /** The wait before the second try; each later one waits that much longer. */
  waitMs?: number
  sleep?: (ms: number) => Promise<void>
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Runs a capture, trying again when it fails; null when it never succeeds (logged with `what`). */
export async function captureStill<T>(capture: () => Promise<T>, what: string, options: StillOptions = {}): Promise<T | null> {
  const attempts = Math.max(1, options.attempts ?? 3)
  const wait = options.waitMs ?? 150
  const sleep = options.sleep ?? pause
  for (let i = 1; ; i++) {
    try {
      return await capture()
    } catch (err) {
      if (i >= attempts) {
        log.warn('capture', 'A picture of the page could not be taken; going on without it', { what, attempts, error: err instanceof Error ? err.message : String(err) })
        return null
      }
      await sleep(wait * i)
    }
  }
}

/** A page's picture (all of it, or an area), without bringing a hidden view on screen; null when it can't be taken. */
export function pageStill(wc: Pick<WebContents, 'capturePage' | 'isDestroyed'>, what: string, rect?: Rectangle, options: StillOptions = {}): Promise<NativeImage | null> {
  if (wc.isDestroyed()) return Promise.resolve(null)
  return captureStill(() => (wc.isDestroyed() ? Promise.reject(new Error('The page is gone.')) : wc.capturePage(rect, { stayHidden: true })), what, options)
}
