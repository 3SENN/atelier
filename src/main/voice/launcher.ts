/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { LauncherPayload, VoiceBusyHolder, VoiceChord, VoiceErrorCode } from '@shared/voice'

// The quick-ask launcher's state machine (MV-02, MV-03): starting until the
// microphone is open, listening, then transcribing, then the text to edit
// (typing), sending and working, or an error. Pure; main keeps the screenshot
// itself and feeds this events.

export type LauncherEvent =
  | { type: 'open'; attach: boolean; screenshot: string | null; screenshotBlocked: boolean; chord: VoiceChord; sounds: boolean }
  | { type: 'shot'; screenshot: string | null; blocked: boolean; relaunch?: boolean; attach: boolean }
  | { type: 'listen' }
  /** The microphone is open. */
  | { type: 'listening' }
  /** MV-08: the microphone dropped out (on) and came back (off). */
  | { type: 'reconnecting'; on: boolean }
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string }
  | { type: 'stop' }
  | { type: 'stopped' }
  | { type: 'type' }
  | { type: 'edit'; text: string }
  | { type: 'attach'; on: boolean }
  | { type: 'send' }
  | { type: 'sent' }
  | { type: 'error'; code: VoiceErrorCode; holder?: VoiceBusyHolder }

export function closedLauncher(): LauncherPayload {
  return {
    state: 'starting',
    text: '',
    partial: '',
    screenshot: null,
    attachScreenshot: false,
    error: null,
    errorHolder: null,
    reconnecting: false,
    screenshotBlocked: false,
    screenshotRelaunch: false,
    chord: 'alt+space',
    sounds: true,
    turn: 0,
  }
}

function joined(text: string, more: string): string {
  return [text.trim(), more.trim()].filter(Boolean).join(' ')
}

/** Starting or listening: the launcher key stops it, and heard words still land. */
export function launcherHearing(state: LauncherPayload['state']): boolean {
  return state === 'starting' || state === 'listening' || state === 'transcribing'
}

export function reduceLauncher(p: LauncherPayload, e: LauncherEvent): LauncherPayload {
  switch (e.type) {
    case 'open':
      return {
        state: 'starting',
        text: '',
        partial: '',
        screenshot: e.screenshot,
        attachScreenshot: e.attach && e.screenshot !== null,
        error: null,
        errorHolder: null,
        reconnecting: false,
        screenshotBlocked: e.screenshotBlocked,
        screenshotRelaunch: false,
        chord: e.chord,
        sounds: e.sounds,
        turn: p.turn + 1,
      }
    case 'shot':
      // The capture lands after the launcher is already listening.
      return { ...p, screenshot: e.screenshot, screenshotBlocked: e.blocked, screenshotRelaunch: e.blocked && e.relaunch === true, attachScreenshot: e.attach && e.screenshot !== null }
    case 'listen':
      // Listening again adds to what is already there; the microphone opens first.
      return p.state === 'sending' || p.state === 'working' ? p : { ...p, state: 'starting', partial: '', error: null, errorHolder: null, reconnecting: false }
    case 'listening':
      return p.state === 'starting' ? { ...p, state: 'listening' } : p
    case 'reconnecting':
      return launcherHearing(p.state) || !e.on ? { ...p, reconnecting: e.on } : p
    case 'partial':
      return launcherHearing(p.state) ? { ...p, partial: e.text } : p
    case 'final':
      return launcherHearing(p.state) ? { ...p, text: joined(p.text, e.text), partial: '' } : p
    case 'stop':
      return p.state === 'listening' || p.state === 'starting' ? { ...p, state: 'transcribing' } : p
    case 'stopped':
      if (!launcherHearing(p.state)) return p
      // A partial the recogniser never finalised still counts.
      return { ...p, state: 'typing', text: joined(p.text, p.partial), partial: '', reconnecting: false }
    case 'type':
      return p.state === 'sending' || p.state === 'working' ? p : { ...p, state: 'typing', text: joined(p.text, p.partial), partial: '', error: null, errorHolder: null, reconnecting: false }
    case 'edit':
      return p.state === 'typing' || p.state === 'error' ? { ...p, state: 'typing', text: e.text, error: null, errorHolder: null } : p
    case 'attach':
      return { ...p, attachScreenshot: e.on && p.screenshot !== null }
    case 'send':
      return p.text.trim() && (p.state === 'typing' || launcherHearing(p.state)) ? { ...p, state: 'sending' } : p
    case 'sent':
      return p.state === 'sending' ? { ...p, state: 'working' } : p
    case 'error':
      // The words heard so far stay, to edit and send (MV-04's "keep the words").
      return { ...p, state: 'error', error: e.code, errorHolder: e.holder ?? null, text: joined(p.text, p.partial), partial: '', reconnecting: false }
  }
}

/** What the launcher key does: while starting or listening it stops and shows the text; at any other time it hides. */
export function launcherKeyAction(open: boolean, p: LauncherPayload): 'open' | 'stop' | 'hide' {
  if (!open) return 'open'
  return p.state === 'listening' || p.state === 'starting' ? 'stop' : 'hide'
}
