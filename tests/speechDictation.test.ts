/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it } from 'vitest'
import type { HelperCommand, TranscriptionSettings } from '../src/shared/speech'
import type { LogEntry } from '../src/shared/diagnostics'
import { createSpeechBroker } from '../src/main/speech/broker'
import { createDictations } from '../src/main/speech/dictations'
import { createFakeSpeechHelper, type FakeLine } from '../src/main/speech/fake'
import { HelperLink } from '../src/main/speech/helper'
import { dictationLearned, setDictationLearned, tidyDictation } from '../src/main/speech/tidy'
import { captureSpeechExit } from '../src/main/diagnostics/capture'
import { log } from '../src/main/log'

// The chrome's dictation over IPC (contract 7: stop resolves once the session
// has ended, cancel works until then, main keeps the session meanwhile), its
// tidying (contract 4, MV-15) and how helper exits reach the log.

const SETTINGS: TranscriptionSettings = {
  mic: 'built-in',
  locale: null,
  secondaryLocale: null,
  vocabulary: '',
  autoSummarize: true,
  alertCalendar: true,
  alertMeetingSites: true,
  micSensitivity: 1,
  systemSensitivity: 1,
  recordAudio: false,
  recordOnly: false,
  setupDismissed: false,
  alertDesktopCalls: true,
  desktopCallsMuted: [],
  engine: 'system',
  speakers: false,
}

function setup(script: FakeLine[] = []) {
  const spawn = createFakeSpeechHelper(script)
  const link = new HelperLink({ path: 'fake', assumeExists: true, spawn, handshakeMs: 200, retryAfterMs: 0 })
  const broker = createSpeechBroker({ link, platform: 'darwin', settings: () => SETTINGS, startTimeoutMs: 300, stopTimeoutMs: 2_000, replyTimeoutMs: 300, endingWaitMs: 1_000 })
  const dictations = createDictations(broker)
  const sent = (cmd: HelperCommand['cmd']): HelperCommand[] => (spawn.last()?.commands ?? []).filter((c) => c.cmd === cmd)
  return { broker, dictations, sent }
}

describe('dictation over IPC', () => {
  it('stop resolves only once the session has ended, after its last words', async () => {
    const { broker, dictations } = setup([
      {
        on: 'stop',
        delayMs: 40,
        lines: [
          { type: 'final', session: '$session', source: 'mic', text: 'Last words.', startMs: 0, endMs: 5 },
          { type: 'stopped', session: '$session', durationMs: 5, audio: null },
        ],
      },
    ])
    const heard: string[] = []
    broker.onSession((s) => s.on((e) => heard.push(e.type)))
    const id = await dictations.start()
    await dictations.stop(id)
    expect(heard).toContain('final')
    expect(heard.at(-1)).toBe('stopped')
    expect(dictations.size).toBe(0)
    expect(broker.status().active).toBeNull()
  })

  it('keeps the session after stop, so a cancel still reaches it (the chrome gives up waiting)', async () => {
    const { dictations, sent } = setup([{ on: 'hello', lines: [{ type: 'ready', version: 2, features: ['cancel'] }] }, { on: 'stop', lines: [] }])
    const id = await dictations.start()
    const stopping = dictations.stop(id)
    expect(dictations.size).toBe(1)
    dictations.cancel(id)
    await stopping
    expect(sent('cancel')).toHaveLength(1)
    expect(dictations.size).toBe(0)
  })

  it('lets go of a session however it ended, and ignores ids it does not know', async () => {
    const { dictations } = setup()
    const id = await dictations.start()
    dictations.cancel(id)
    for (let i = 0; i < 20 && dictations.size; i++) await new Promise((r) => setTimeout(r, 5))
    expect(dictations.size).toBe(0)
    await expect(dictations.stop('unknown')).resolves.toBeUndefined()
    expect(() => dictations.cancel('unknown')).not.toThrow()
  })

  it('cancels whatever is still open when the app quits', async () => {
    const { dictations, sent } = setup([{ on: 'stop', lines: [] }])
    await dictations.start()
    dictations.dispose()
    expect(sent('stop')).toHaveLength(1)
    expect(dictations.size).toBe(0)
  })
})

describe('tidying chrome dictation (MV-15)', () => {
  afterEach(() => setDictationLearned(null))

  it('tidies as the voice key does: spoken layout, fillers, repeats, taken-back words', () => {
    expect(tidyDictation('um so the the plan is ready', { locale: 'en-US', tidy: true })).toBe('So the plan is ready')
    expect(tidyDictation('first point new line second point', { locale: 'en-GB', tidy: true })).toBe('First point\nSecond point')
    expect(tidyDictation('meet at three, no wait, four', { locale: 'en-US', tidy: true })).toBe('Meet at four')
  })

  it('follows the language listened in, and does nothing with Tidy up off', () => {
    // "er" is a filler only in English.
    expect(tidyDictation('er is een plan', { locale: 'nl-NL', tidy: true })).toBe('Er is een plan')
    expect(tidyDictation('um the the plan', { locale: 'en-US', tidy: false })).toBe('um the the plan')
  })

  it('uses words learned from corrections, and gives back the text as it was when the clean-up leaves nothing', () => {
    expect(tidyDictation('we use cooper netties', { locale: 'en-US', tidy: true, learned: [{ from: 'cooper netties', to: 'Kubernetes' }] })).toBe('We use Kubernetes')
    expect(tidyDictation(' ', { locale: 'en-US', tidy: true })).toBe(' ')
  })

  it('reads learned words from whatever the voice feature handed over, and none when it fails', () => {
    expect(dictationLearned()).toEqual([])
    setDictationLearned(() => [{ from: 'figma', to: 'Figma' }])
    expect(dictationLearned()).toEqual([{ from: 'figma', to: 'Figma' }])
    setDictationLearned(() => {
      throw new Error('unreadable')
    })
    expect(dictationLearned()).toEqual([])
  })
})

describe('helper exits in the log (DG-02)', () => {
  it('logs restarts and quitting as expected, and a helper that never answered as a warning', () => {
    const entries: LogEntry[] = []
    const off = log.onEntry((e) => void entries.push(e))
    captureSpeechExit(0, true, 'restart')
    captureSpeechExit(null, true, 'shutdown')
    captureSpeechExit(null, false, 'no-answer')
    captureSpeechExit(3, false)
    off()
    expect(entries.map((e) => [e.level, e.data?.reason ?? null])).toEqual([
      ['info', 'restart'],
      ['info', 'shutdown'],
      ['warn', 'no-answer'],
      ['warn', null],
    ])
  })
})
