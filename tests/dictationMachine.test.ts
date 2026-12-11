/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { parseHTML } from 'linkedom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { t } from '@shared/i18n/core'
import type { SpeechPermissions, SpeechSessionEvent, SpeechStatus } from '@shared/speech'
import { BUSY_RETRY_MS, DictationController, STOP_GRACE_MS, STOP_WAIT_MS, TIDY_WAIT_MS, codeFromError, errorFromRejection, escapeCancels, escapeForPopup, type DictationPorts } from '../src/renderer/src/chat/dictation/machine'
import { dictationErrorCopy, errorMessage, heldMessage } from '../src/renderer/src/chat/dictation/logic'

// Chrome dictation's state machine (MV-07, MV-08, MV-15): starting and its
// ways out, Stop waiting for the last words, take() for "send what you said",
// events for other sessions, a lost microphone, nothing heard, and who holds
// the microphone.

const GRANTED: SpeechPermissions = { microphone: 'granted', speech: 'granted', screen: 'granted' }
const FREE: SpeechStatus = { available: true, reason: null, active: null }

const partial = (text: string): SpeechSessionEvent => ({ type: 'partial', source: 'mic', text, startMs: 0, endMs: 1 })
const final = (text: string): SpeechSessionEvent => ({ type: 'final', source: 'mic', text, startMs: 0, endMs: 1 })
const stopped: SpeechSessionEvent = { type: 'stopped', durationMs: 1000, audio: null } as SpeechSessionEvent
const err = (code: 'device-missing' | 'recording-failed' | 'no-speech' | 'helper-failed', fatal: boolean): SpeechSessionEvent => ({ type: 'error', source: 'mic', code, message: code, fatal })

function deferred<T>(): { promise: Promise<T>; resolve(value: T): void; reject(err: unknown): void } {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function harness(over: Partial<DictationPorts> = {}, options: { singleLine?: boolean } = {}) {
  const log: string[] = []
  const stops: Array<ReturnType<typeof deferred<void>>> = []
  const ports: DictationPorts = {
    status: async () => FREE,
    permissions: async () => GRANTED,
    request: async (kind) => {
      log.push(`request:${kind}`)
      return GRANTED
    },
    startDictation: async () => 's1',
    stop: (id) => {
      log.push(`stop:${id}`)
      const d = deferred<void>()
      stops.push(d)
      return d.promise
    },
    cancel: (id) => void log.push(`cancel:${id}`),
    tidy: async (text) => text,
    ...over,
  }
  const words: string[] = []
  const m = new DictationController(ports, { onWords: (text) => void words.push(text), ...options })
  return { m, log, stops, words }
}

/** Lets pending promise callbacks run (fake timers don't). */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

async function listening(h: ReturnType<typeof harness>, id = 's1'): Promise<void> {
  await h.m.start()
  expect(h.m.view.state).toBe('listening')
  h.m.event(id, 'dictation', { type: 'started', engine: 'analyzer', onDevice: true, systemAudio: false } as SpeechSessionEvent)
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('Stop and the words (MV-07)', () => {
  it('stop with words: waits for the last of them, tidies them and gives them to onWords once', async () => {
    const h = harness({ tidy: async (text) => text.replace(/\bum\b ?/g, '') })
    await listening(h)
    h.m.event('s1', 'dictation', final('hello um world'))
    h.m.event('s1', 'dictation', partial('and more'))
    expect(h.m.view.heard).toBe('hello um world')
    expect(h.m.view.partial).toBe('and more')
    const done = h.m.stop()
    expect(h.m.view.state).toBe('transcribing')
    expect(h.log).toContain('stop:s1')
    // The analyzer finishes the last sentence after Stop, then the session ends.
    h.m.event('s1', 'dictation', final('and more'))
    h.m.event('s1', 'dictation', stopped)
    h.stops[0]?.resolve()
    await done
    expect(h.words).toEqual(['hello world and more'])
    expect(h.m.view.state).toBe('idle')
    expect(h.m.view.error).toBeNull()
  })

  it('take() hands the words to the caller instead of onWords; a second take finds nothing to stop', async () => {
    const h = harness()
    await listening(h)
    h.m.event('s1', 'dictation', final('send this'))
    const first = h.m.take()
    const second = h.m.take()
    h.m.event('s1', 'dictation', stopped)
    expect(await first).toBe('send this')
    expect(await second).toBeNull()
    expect(h.words).toEqual([])
  })

  it('take() joins a Stop that is still finishing, so its words go to the caller', async () => {
    const h = harness()
    await listening(h)
    h.m.event('s1', 'dictation', final('late words'))
    const stop = h.m.stop()
    const taken = h.m.take()
    h.m.event('s1', 'dictation', stopped)
    await stop
    expect(await taken).toBe('late words')
    expect(h.words).toEqual([])
  })

  it('stop timeout: gives up after 15 s, cancels at main and keeps the finals and the last partial', async () => {
    const h = harness()
    await listening(h)
    h.m.event('s1', 'dictation', final('first part'))
    h.m.event('s1', 'dictation', partial('second'))
    const done = h.m.stop()
    await vi.advanceTimersByTimeAsync(STOP_WAIT_MS - 1)
    expect(h.m.view.state).toBe('transcribing')
    expect(h.log).not.toContain('cancel:s1')
    await vi.advanceTimersByTimeAsync(1)
    await done
    expect(h.log).toContain('cancel:s1')
    expect(h.words).toEqual(['first part second'])
    expect(h.m.view.state).toBe('idle')
    // A final that arrives after giving up is ignored cleanly.
    h.m.event('s1', 'dictation', final('too late'))
    h.m.event('s1', 'dictation', stopped)
    await flush()
    expect(h.words).toEqual(['first part second'])
    expect(h.m.view.state).toBe('idle')
  })

  it('a stop timeout with nothing heard says it failed, with Try again', async () => {
    const h = harness()
    await listening(h)
    void h.m.stop()
    await vi.advanceTimersByTimeAsync(STOP_WAIT_MS)
    expect(h.m.view.state).toBe('error')
    expect(h.m.view.error?.code).toBe('failed')
    expect(h.m.view.error?.copy.action).toEqual({ kind: 'retry' })
  })

  it('main answering before its stopped event: a short grace, then it ends with the words', async () => {
    const h = harness()
    await listening(h)
    h.m.event('s1', 'dictation', final('words'))
    const done = h.m.stop()
    h.stops[0]?.resolve()
    await flush()
    expect(h.m.view.state).toBe('transcribing')
    await vi.advanceTimersByTimeAsync(STOP_GRACE_MS)
    await done
    expect(h.words).toEqual(['words'])
  })

  it('a stop that fails keeps the words and shows the error', async () => {
    const h = harness()
    await listening(h)
    h.m.event('s1', 'dictation', final('kept'))
    const done = h.m.stop()
    h.stops[0]?.reject(new Error("Error invoking remote method 'ui:invoke': Error: [speech:helper-failed] The speech helper has shut down."))
    await done
    expect(h.words).toEqual(['kept'])
    expect(h.m.view.error?.code).toBe('helper-failed')
    expect(h.m.view.error?.copy.message).toBe('meetings.dictation.error.failed')
  })

  it('tidying that fails or hangs falls back to the raw words; one-line fields get spaces for new lines', async () => {
    const failing = harness({ tidy: async () => Promise.reject(new Error('no')) })
    await listening(failing)
    failing.m.event('s1', 'dictation', final('raw words'))
    failing.m.event('s1', 'dictation', stopped)
    await flush()
    expect(failing.words).toEqual(['raw words'])

    const hanging = harness({ tidy: () => new Promise<string>(() => undefined) })
    await listening(hanging)
    hanging.m.event('s1', 'dictation', final('still here'))
    hanging.m.event('s1', 'dictation', stopped)
    expect(hanging.m.view.state).toBe('transcribing')
    await vi.advanceTimersByTimeAsync(TIDY_WAIT_MS)
    expect(hanging.words).toEqual(['still here'])

    const line = harness({ tidy: async () => 'first\nsecond\n' }, { singleLine: true })
    await listening(line)
    line.m.event('s1', 'dictation', final('first new line second new line'))
    line.m.event('s1', 'dictation', stopped)
    await flush()
    expect(line.words).toEqual(['first second'])
  })

  it('words tidied away entirely ("scratch that") insert nothing and show no error', async () => {
    const h = harness({ tidy: async () => '' })
    await listening(h)
    h.m.event('s1', 'dictation', final('scratch that'))
    const taken = h.m.take()
    h.m.event('s1', 'dictation', stopped)
    expect(await taken).toBe('')
    expect(h.words).toEqual([])
    expect(h.m.view.state).toBe('idle')
  })
})

describe('starting and its ways out', () => {
  it('cancel while starting: no prompt after it, and the session it gets is cancelled', async () => {
    const perms = deferred<SpeechPermissions>()
    const begin = deferred<string>()
    const h = harness({ permissions: () => perms.promise, startDictation: () => begin.promise })
    const started = h.m.start()
    expect(h.m.view.state).toBe('starting')
    h.m.cancel()
    expect(h.m.view.state).toBe('idle')
    // The permission answer comes back after Cancel: nothing is asked.
    perms.resolve({ ...GRANTED, microphone: 'not-determined' })
    await started
    expect(h.log.filter((l) => l.startsWith('request'))).toEqual([])
    expect(h.m.view.state).toBe('idle')

    // Cancelled while startDictation was on its way: its session is ended at once.
    const h2 = harness({ startDictation: () => begin.promise })
    const again = h2.m.start()
    await flush()
    h2.m.cancel()
    begin.resolve('late')
    await again
    expect(h2.log).toContain('cancel:late')
    expect(h2.m.view.state).toBe('idle')
  })

  it('leaving while starting (dispose) cancels the session when it lands and inserts nothing', async () => {
    const begin = deferred<string>()
    const h = harness({ startDictation: () => begin.promise })
    const started = h.m.start()
    await flush()
    h.m.dispose()
    begin.resolve('s9')
    await started
    expect(h.log).toContain('cancel:s9')
    h.m.event('s9', 'dictation', final('nobody here'))
    h.m.event('s9', 'dictation', stopped)
    await flush()
    expect(h.words).toEqual([])
  })

  it('asks for the microphone first, and a denial explains where to fix it', async () => {
    const requests: string[] = []
    const h = harness({
      permissions: async () => ({ ...GRANTED, microphone: 'not-determined', speech: 'not-determined' }),
      request: async (kind) => {
        requests.push(kind)
        return kind === 'microphone' ? { ...GRANTED, speech: 'not-determined' } : { ...GRANTED, speech: 'denied' }
      },
    })
    await h.m.start()
    expect(requests).toEqual(['microphone', 'speech'])
    expect(h.m.view.error?.code).toBe('speech-denied')
    expect(h.m.view.error?.copy.action).toEqual({ kind: 'privacy', what: 'speech' })
  })

  it('a start that fails says it couldn’t start, with Try again, and the next try clears it', async () => {
    let fail = true
    const h = harness({
      startDictation: async () => {
        if (fail) throw new Error("Error invoking remote method 'ui:invoke': Error: [speech:helper-failed] The speech helper did not answer.")
        return 's2'
      },
    })
    await h.m.start()
    expect(h.m.view.state).toBe('error')
    expect(h.m.view.error?.copy).toEqual({ message: 'meetings.dictation.error.startFailed', action: { kind: 'retry' } })
    fail = false
    const retry = h.m.start()
    expect(h.m.view.error).toBeNull()
    expect(h.m.view.state).toBe('starting')
    await retry
    expect(h.m.view.state).toBe('listening')
  })

  it('a missing helper says so without trying', async () => {
    const h = harness({ status: async () => ({ available: false, reason: 'helper-outdated', active: null }) })
    await h.m.start()
    expect(h.m.view.available).toBe(false)
    expect(h.m.view.error?.code).toBe('helper-outdated')
  })
})

describe('the busy holder', () => {
  it('a busy error names who holds the microphone', async () => {
    const h = harness({ startDictation: async () => Promise.reject(new Error("Error invoking remote method 'ui:invoke': Error: [speech:busy:meeting] A meeting is recording.")) })
    await h.m.start()
    const error = h.m.view.error
    expect(error?.code).toBe('busy')
    expect(error?.copy.holder).toBe('meeting')
    expect(error?.copy.action).toEqual({ kind: 'retry' })
    expect(error && errorMessage(error.copy, t)).toContain(t('speech.holder.meeting'))
    // Without a holder the general sentence stays.
    expect(errorMessage(dictationErrorCopy('busy'), t)).toBe(t('meetings.dictation.error.busy'))
  })

  it('busy from our own dictation still ending: stays "starting" and tries once more', async () => {
    let tries = 0
    const h = harness({
      startDictation: async () => {
        tries++
        if (tries === 1) throw new Error('[speech:busy:dictation] Already listening.')
        return 's3'
      },
    })
    const started = h.m.start()
    await flush()
    expect(h.m.view.state).toBe('starting')
    expect(h.m.view.error).toBeNull()
    await vi.advanceTimersByTimeAsync(BUSY_RETRY_MS)
    await started
    expect(tries).toBe(2)
    expect(h.m.view.state).toBe('listening')
  })

  it('a second busy from dictation is shown, not retried forever', async () => {
    let tries = 0
    const h = harness({
      startDictation: async () => {
        tries++
        throw new Error('[speech:busy:dictation] Already listening.')
      },
    })
    const started = h.m.start()
    await vi.advanceTimersByTimeAsync(BUSY_RETRY_MS)
    await started
    expect(tries).toBe(2)
    expect(h.m.view.error?.copy.holder).toBe('dictation')
  })

  it('the status names who holds the microphone, but never this field’s own session', async () => {
    const h = harness()
    h.m.status({ available: true, reason: null, active: { id: 'm1', purpose: 'meeting', mode: 'meeting' } })
    expect(h.m.view.heldBy).toBe('meeting')
    expect(heldMessage(h.m.view.heldBy, t)).toContain(t('speech.holder.meeting'))
    h.m.status(FREE)
    expect(h.m.view.heldBy).toBeNull()
    expect(heldMessage(null, t)).toBeNull()
    await listening(h)
    h.m.event('s1', 'dictation', stopped)
    await flush()
    // A late status still naming our session that just ended isn't "someone else".
    h.m.status({ available: true, reason: null, active: { id: 's1', purpose: 'dictation', mode: 'dictation' } })
    expect(h.m.view.heldBy).toBeNull()
  })
})

describe('session events', () => {
  it('events for an old or another session are ignored; early events for the new one are replayed', async () => {
    const begin = deferred<string>()
    const h = harness({ startDictation: () => begin.promise })
    const started = h.m.start()
    await flush()
    // While starting: the old session's last events, and the new session's first words, before its id is known.
    h.m.event('old', 'dictation', final('from before'))
    h.m.event('old', 'dictation', stopped)
    h.m.event('s5', 'dictation', final('early words'))
    h.m.event('s5', 'meeting', final('a meeting'))
    begin.resolve('s5')
    await started
    expect(h.m.view.state).toBe('listening')
    expect(h.m.view.heard).toBe('early words')
    // Another field's session while listening.
    h.m.event('other', 'dictation', final('not mine'))
    h.m.event('other', 'dictation', stopped)
    expect(h.m.view.heard).toBe('early words')
    expect(h.m.view.state).toBe('listening')
  })

  it('interrupted shows reconnecting (Stop still works), restored listens again', async () => {
    const h = harness()
    await listening(h)
    h.m.event('s1', 'dictation', { type: 'level', source: 'mic', rms: 0.4, peak: 0.5 })
    expect(h.m.view.level).toBe(0.4)
    h.m.event('s1', 'dictation', { type: 'interrupted', source: 'mic', capture: true })
    expect(h.m.view.reconnecting).toBe(true)
    expect(h.m.view.level).toBe(0)
    expect(h.m.view.state).toBe('listening')
    h.m.event('s1', 'dictation', { type: 'restored', source: 'mic', capture: true })
    expect(h.m.view.reconnecting).toBe(false)
    expect(h.m.view.state).toBe('listening')
  })

  it('recognition dropping out (no capture flag) is not a microphone reconnecting: the meter keeps going', async () => {
    const h = harness()
    await listening(h)
    h.m.event('s1', 'dictation', { type: 'interrupted', source: 'mic' })
    expect(h.m.view.reconnecting).toBe(false)
    h.m.event('s1', 'dictation', { type: 'level', source: 'mic', rms: 0.3, peak: 0.4 })
    expect(h.m.view.level).toBe(0.3)
  })

  it('a non-fatal device-missing (an older helper) ends the session, keeps the words and shows the error', async () => {
    const h = harness()
    await listening(h)
    h.m.event('s1', 'dictation', final('before the plug came out'))
    h.m.event('s1', 'dictation', partial('and this'))
    h.m.event('s1', 'dictation', err('device-missing', false))
    await flush()
    expect(h.log).toContain('cancel:s1')
    expect(h.words).toEqual(['before the plug came out and this'])
    expect(h.m.view.state).toBe('error')
    expect(h.m.view.error?.code).toBe('device-missing')
    // The same for a capture that stopped by itself.
    const r = harness()
    await listening(r)
    r.m.event('s1', 'dictation', err('recording-failed', false))
    await flush()
    expect(r.log).toContain('cancel:s1')
    expect(r.m.view.error?.code).toBe('recording-failed')
  })

  it('a fatal error keeps the words heard before it', async () => {
    const h = harness()
    await listening(h)
    h.m.event('s1', 'dictation', final('saved'))
    h.m.event('s1', 'dictation', err('helper-failed', true))
    await flush()
    expect(h.words).toEqual(['saved'])
    expect(h.m.view.error?.code).toBe('helper-failed')
  })

  it('no-speech: an empty Stop says nothing was heard, with Try again', async () => {
    const h = harness()
    await listening(h)
    const taken = h.m.take()
    h.m.event('s1', 'dictation', err('no-speech', false))
    h.m.event('s1', 'dictation', stopped)
    expect(await taken).toBe('')
    expect(h.m.view.state).toBe('error')
    expect(h.m.view.error?.code).toBe('no-speech')
    expect(h.m.view.error?.copy).toEqual({ message: 'meetings.dictation.error.noSpeech', action: { kind: 'retry' } })
    h.m.dismissError()
    expect(h.m.view.state).toBe('idle')
  })

  it('a no-speech note mid-session is moot once words were heard', async () => {
    const h = harness()
    await listening(h)
    h.m.event('s1', 'dictation', err('no-speech', false))
    h.m.event('s1', 'dictation', final('then I spoke'))
    void h.m.stop()
    h.m.event('s1', 'dictation', stopped)
    await flush()
    expect(h.words).toEqual(['then I spoke'])
    expect(h.m.view.error).toBeNull()
  })

  it('cancel while listening ends it at main and keeps nothing', async () => {
    const h = harness()
    await listening(h)
    h.m.event('s1', 'dictation', final('thrown away'))
    const taken = h.m.take()
    h.m.cancel()
    expect(await taken).toBeNull()
    expect(h.log).toContain('cancel:s1')
    h.m.event('s1', 'dictation', stopped)
    await flush()
    expect(h.words).toEqual([])
    expect(h.m.view.state).toBe('idle')
  })
})

describe('Esc and error codes', () => {
  it('Esc cancels only while starting or listening, and only when nothing else took it', () => {
    const esc = { key: 'Escape', defaultPrevented: false }
    expect(escapeCancels(esc, 'listening')).toBe(true)
    expect(escapeCancels(esc, 'starting')).toBe(true)
    expect(escapeCancels(esc, 'transcribing')).toBe(false)
    expect(escapeCancels(esc, 'idle')).toBe(false)
    // The @ list or a dialog closed on it first.
    expect(escapeCancels({ ...esc, defaultPrevented: true }, 'listening')).toBe(false)
    expect(escapeCancels({ ...esc, isComposing: true }, 'listening')).toBe(false)
    expect(escapeCancels({ key: 'Enter', defaultPrevented: false }, 'listening')).toBe(false)
  })

  it('leaves an Esc to the field’s own open list or a menu, never to a dialog or note around it', () => {
    const { document } = parseHTML(`<div role="dialog"><textarea id="open" aria-expanded="true"></textarea><textarea id="shut" aria-expanded="false"></textarea><button id="disclosure" aria-expanded="true">More</button></div>
      <div role="menu"><div id="item" role="menuitem">Copy</div></div><ul role="listbox"><li id="option" role="option">Pip</li></ul><input id="combo" role="combobox" aria-expanded="true">`)
    const at = (id: string): Element => document.getElementById(id) as Element
    expect(escapeForPopup(at('open'))).toBe(true)
    expect(escapeForPopup(at('item'))).toBe(true)
    expect(escapeForPopup(at('option'))).toBe(true)
    expect(escapeForPopup(at('combo'))).toBe(true)
    // In a dialog with no list open, or on a disclosure button: the Esc stops the dictation.
    expect(escapeForPopup(at('shut'))).toBe(false)
    expect(escapeForPopup(at('disclosure'))).toBe(false)
    expect(escapeForPopup(null)).toBe(false)
  })

  it('reads codes and holders out of IPC errors', () => {
    expect(codeFromError(new Error("Error invoking remote method 'ui:invoke': Error: [speech:mic-busy] Another app."))).toBe('mic-busy')
    expect(codeFromError(new Error('helper-outdated'))).toBe('helper-outdated')
    expect(codeFromError(new Error('something else'))).toBe('failed')
    expect(errorFromRejection(new Error('[speech:busy:voice-command] Busy.'))).toEqual({ code: 'busy', holder: 'voice-command' })
    expect(errorFromRejection(new Error('[speech:recognizer-unavailable] Offline.'))).toEqual({ code: 'recognizer-unavailable' })
  })

  it('start failures read as "couldn’t start"; the same codes mid-session read as stopped', () => {
    for (const code of ['failed', 'helper-failed', 'invalid', 'model-failed', 'recording-failed'] as const) {
      expect(dictationErrorCopy(code, { starting: true }).message).toBe('meetings.dictation.error.startFailed')
      expect(dictationErrorCopy(code).message).toBe('meetings.dictation.error.failed')
    }
    expect(dictationErrorCopy('mic-denied', { starting: true }).message).toBe('meetings.dictation.error.micDenied')
    expect(dictationErrorCopy('recognizer-unavailable').action).toEqual({ kind: 'retry' })
  })
})
