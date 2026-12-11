/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useState, useSyncExternalStore } from 'react'
import { atelier, call } from '../../api'
import { useLatest } from '../../ui'
import { DictationController, escapeCancels, escapeForPopup, type DictationError, type DictationPorts, type DictationView } from './machine'

// Dictation over the speech helper (MV-07), for any text field in the
// chrome: the composer, the new tab's ask field, the rating note and setup.
// The first use asks for microphone and speech recognition; a denial comes
// back as an error that says how to fix it. Events arrive as 'speech-session'
// app events; the rules live in machine.ts, this hook wires them to main and
// React.

export { codeFromError } from './machine'
export type { DictationError } from './machine'

export interface Dictation extends DictationView {
  start(): Promise<void>
  /** Stops listening; the (tidied) words go to onFinal once the last of them arrived. Resolves when it's over. */
  stop(): Promise<void>
  /**
   * Stops listening and hands the words to the caller instead of onFinal
   * ("send what you said"): '' when nothing was heard, null when nothing was
   * running (a second Enter) or it was cancelled.
   */
  take(): Promise<string | null>
  /** Stops without keeping anything (Esc, Cancel). */
  cancel(): void
  dismissError(): void
}

const ports: DictationPorts = {
  status: () => call('speech', 'status'),
  permissions: () => call('speech', 'permissions'),
  request: (kind) => call('speech', 'request', kind),
  startDictation: () => call('speech', 'startDictation'),
  stop: (id) => call('speech', 'stop', id),
  cancel: (id) => void Promise.resolve(call('speech', 'cancel', id)).catch(() => undefined),
  tidy: (text) => call('speech', 'tidy', text),
}

/**
 * `onFinal` gets the words of every session that ends (Stop, a failure that
 * kept words, the session ending by itself), unless take() took them.
 * `singleLine` is for an input: spoken new lines become spaces.
 */
export function useDictation(onFinal?: (text: string) => void, options: { singleLine?: boolean } = {}): Dictation {
  const final = useLatest(onFinal)
  const [machine] = useState(() => new DictationController(ports, { onWords: (text) => final.current?.(text), ...(options.singleLine ? { singleLine: true } : {}) }))
  const view = useSyncExternalStore(machine.subscribe, () => machine.view)

  useEffect(
    () =>
      atelier.onAppEvent((e) => {
        if (e.type === 'speech-status') machine.status(e.status)
        else if (e.type === 'speech-session') machine.event(e.id, e.purpose, e.event)
      }),
    [machine],
  )

  useEffect(() => {
    void Promise.resolve(call('speech', 'status')).then(machine.status, () => machine.status({ available: false, reason: 'helper-missing', active: null }))
  }, [machine])

  // Leaving with a session running cancels it, also one still starting; nothing more is inserted.
  useEffect(() => {
    machine.revive()
    return machine.dispose
  }, [machine])

  // A window closed or reloaded never runs React's cleanup: the page going away cancels it too, so the
  // microphone isn't left on for a page that is gone (main also cancels a closed window's dictations).
  useEffect(() => {
    const leave = (): void => machine.dispose()
    window.addEventListener('pagehide', leave)
    return () => window.removeEventListener('pagehide', leave)
  }, [machine])

  // Esc while starting or listening throws the dictation away (the draft is untouched). It listens first, on the
  // window's capture, so a dialog, sheet or note around the field stays open; only the field's own open list or
  // a menu takes the Esc before it (escapeForPopup), and the next Esc stops the dictation.
  const active = view.state === 'starting' || view.state === 'listening'
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent): void => {
      if (!escapeCancels(e, machine.view.state) || escapeForPopup(document.activeElement)) return
      e.preventDefault()
      e.stopPropagation()
      machine.cancel()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [active, machine])

  return { ...view, start: machine.start, stop: machine.stop, take: machine.take, cancel: machine.cancel, dismissError: machine.dismissError }
}

/** Runs an error's fix: open the right Privacy pane, Settings › Transcription, or try again. */
export function runErrorAction(error: DictationError, retry: () => void): void {
  const action = error.copy.action
  if (!action) return
  if (action.kind === 'privacy') void call('speech', 'openPrivacySettings', action.what).catch(() => undefined)
  else if (action.kind === 'settings') void call('pages', 'open', 'atelier://settings/transcription').catch(() => undefined)
  else retry()
}
