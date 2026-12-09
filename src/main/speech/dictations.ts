/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SpeechBeginOptions } from '@shared/speech'
import type { HostSession } from './broker'

// The chrome's own dictation sessions (speech.startDictation, stop, cancel).
// Main keeps each one until it has ended, not just until it was asked to
// stop: the analyzer may take 10 s to finish after a stop, and the chrome
// gives up waiting after 15 s and cancels, which must still reach it.

export interface Dictations {
  /** Begins a dictation session; resolves to its id. */
  start(): Promise<string>
  /** Resolves when the session has ended, after its last words arrived (at once for one that has). */
  stop(id: string): Promise<void>
  /** Ends it without its last words; works until it has ended, also after stop. */
  cancel(id: string): void
  /** The sessions not ended yet. */
  readonly size: number
  /** Quitting: every one still open is cancelled. */
  dispose(): void
}

export function createDictations(broker: { begin(o: SpeechBeginOptions): Promise<HostSession> }): Dictations {
  const open = new Map<string, HostSession>()
  return {
    async start() {
      const session = await broker.begin({ purpose: 'dictation', mode: 'dictation', levels: true })
      open.set(session.id, session)
      // However it ends (stopped, cancelled, the helper failing), it is let go then and not before.
      void session.done.then(() => open.delete(session.id))
      return session.id
    },
    async stop(id) {
      const session = open.get(id)
      if (!session) return
      await session.stop()
    },
    cancel(id) {
      open.get(id)?.cancel()
    },
    get size() {
      return open.size
    },
    dispose() {
      for (const session of open.values()) session.cancel()
      open.clear()
    },
  }
}
