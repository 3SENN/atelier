/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SPEECH_START_TIMEOUT, type HelperCommand, type HelperLine, type SpeechSessionEvent, type TranscriptionSettings } from '../src/shared/speech'
import type { LogEntry } from '../src/shared/diagnostics'
import { createSpeechBroker } from '../src/main/speech/broker'
import { createFakeSpeechHelper, type FakeLine } from '../src/main/speech/fake'
import { HelperLink } from '../src/main/speech/helper'
import { log } from '../src/main/log'

// The broker's session hand-over (stop, cancel, a start the helper didn't
// answer), its restarts for Screen Recording, sleep, the time limit, the
// language list's life, and what it answers once the app has quit.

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

/** A helper that lists 'cancel' among its features (the native one from this release on). */
const CANCELS: FakeLine = { on: 'hello', lines: [{ type: 'ready', version: 2, features: ['cancel'] }] }
const NO_SCREEN: FakeLine = { on: 'permissions', lines: [{ type: 'permissions', microphone: 'granted', speech: 'granted', screen: 'denied' }] }

const tick = () => new Promise((resolve) => setTimeout(resolve, 5))
const until = async (check: () => boolean): Promise<void> => {
  for (let i = 0; i < 300 && !check(); i++) await tick()
  expect(check()).toBe(true)
}

interface Options {
  startTimeoutMs?: number
  stopTimeoutMs?: number
  endingWaitMs?: number
  maxSessionMs?: number
  now?: () => number
}

function setup(script: FakeLine[] = [], o: Options = {}) {
  const spawn = createFakeSpeechHelper(script)
  const link = new HelperLink({ path: 'fake', assumeExists: true, spawn, handshakeMs: 200, retryAfterMs: 0 })
  const broker = createSpeechBroker({
    link,
    platform: 'darwin',
    settings: () => SETTINGS,
    startTimeoutMs: o.startTimeoutMs ?? 300,
    stopTimeoutMs: o.stopTimeoutMs ?? 2_000,
    replyTimeoutMs: 300,
    endingWaitMs: o.endingWaitMs ?? 1_000,
    maxSessionMs: o.maxSessionMs,
    now: o.now,
  })
  const all = (): HelperCommand[] => spawn.last()?.commands ?? []
  const sent = (cmd: HelperCommand['cmd']): HelperCommand[] => all().filter((c) => c.cmd === cmd)
  return { broker, link, spawn, sent }
}

function collect(session: { on(fn: (e: SpeechSessionEvent) => void): () => void }): SpeechSessionEvent[] {
  const events: SpeechSessionEvent[] = []
  session.on((e) => events.push(e))
  return events
}

function logged(): { entries: LogEntry[]; off: () => void } {
  const entries: LogEntry[] = []
  const off = log.onEntry((e) => void entries.push(e))
  return { entries, off }
}

describe('ending sessions and the next start (contract 8)', () => {
  it('waits for a session whose stop was sent, as long as the analyzer takes to finish', async () => {
    const { broker } = setup([{ on: 'stop', delayMs: 150, lines: [{ type: 'stopped', session: '$session', durationMs: 900, audio: null }] }])
    const first = await broker.begin({ purpose: 'dictation', mode: 'dictation' })
    const stopping = first.stop()
    expect(first.stopping).toBe(true)
    // The stopping session still holds the mic, under its own purpose.
    expect(broker.status().active).toMatchObject({ id: first.id, purpose: 'dictation', ending: true })
    const next = await broker.begin({ purpose: 'voice-command', mode: 'dictation' })
    expect(broker.status().active?.ending).toBeUndefined()
    await expect(stopping).resolves.toMatchObject({ durationMs: 900 })
    expect(next.id).not.toBe(first.id)
    expect(broker.status().active).toMatchObject({ id: next.id, purpose: 'voice-command' })
  })

  it('is busy at once while a session still runs, and after the wait for one that never lets go', async () => {
    const { broker } = setup([{ on: 'stop', lines: [] }], { endingWaitMs: 60 })
    const running = await broker.begin({ purpose: 'meeting', mode: 'meeting' })
    const at = Date.now()
    await expect(broker.begin({ purpose: 'dictation', mode: 'dictation' })).rejects.toMatchObject({ code: 'busy', holder: 'meeting', message: 'Another recording is already running.' })
    expect(Date.now() - at).toBeLessThan(50)
    void running.stop()
    await expect(broker.begin({ purpose: 'dictation', mode: 'dictation' })).rejects.toMatchObject({ code: 'busy', holder: 'meeting', message: 'The last recording is still finishing.' })
    expect(Date.now() - at).toBeGreaterThanOrEqual(55)
  })

  it('lets only one of two starts waiting for the same session win', async () => {
    const { broker } = setup([{ on: 'stop', delayMs: 40, lines: [{ type: 'stopped', session: '$session', durationMs: 1, audio: null }] }])
    const first = await broker.begin({ purpose: 'dictation', mode: 'dictation' })
    void first.stop()
    const results = await Promise.allSettled([broker.begin({ purpose: 'voice-command', mode: 'dictation' }), broker.begin({ purpose: 'launcher', mode: 'dictation' })])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
    expect(lost.reason).toMatchObject({ code: 'busy' })
  })

  it('keeps a recording put together after a fatal error: the session ends with the helper\'s stopped', async () => {
    const audio = { path: '/tmp/atelier-fatal.m4a', bytes: 4096 }
    const { broker } = setup([
      CANCELS,
      {
        on: 'start',
        lines: [
          { type: 'started', session: '$session', mode: 'dictation', onDevice: true, systemAudio: false, deviceId: null, locale: 'en-US', fallbackDevice: false, engine: 'analyzer' },
          { type: 'error', session: '$session', source: 'mic', code: 'device-missing', message: 'gone', fatal: true },
          { type: 'stopped', session: '$session', durationMs: 4000, audio },
        ],
      },
    ])
    const s = await broker.begin({ purpose: 'dictation', mode: 'dictation', record: audio.path })
    await expect(s.stop()).resolves.toMatchObject({ audio })
    expect(broker.status().active).toBeNull()
  })

  it('sends cancel to a helper that has it, and stop to one that does not', async () => {
    const modern = setup([CANCELS])
    const a = await modern.broker.begin({ purpose: 'voice-command', mode: 'dictation' })
    a.cancel()
    await a.stop()
    expect(modern.sent('cancel')).toHaveLength(1)
    expect(modern.sent('stop')).toHaveLength(0)

    const older = setup()
    const b = await older.broker.begin({ purpose: 'voice-command', mode: 'dictation' })
    b.cancel()
    await b.stop()
    expect(older.sent('cancel')).toHaveLength(0)
    expect(older.sent('stop')).toHaveLength(1)
  })

  it('cancels after stop: the helper drops the rest at once and the stop resolves', async () => {
    const { broker, sent } = setup([CANCELS, { on: 'stop', lines: [] }])
    const session = await broker.begin({ purpose: 'dictation', mode: 'dictation' })
    const events = collect(session)
    const stopping = session.stop()
    session.cancel()
    await expect(stopping).resolves.toEqual({ durationMs: 1000, audio: null })
    expect(sent('stop')).toHaveLength(1)
    expect(sent('cancel')).toHaveLength(1)
    // A cancelled session's last lines are dropped.
    expect(events.some((e) => e.type === 'stopped')).toBe(false)
    expect(broker.status().active).toBeNull()
  })

  it('waits for a cancelled session, so Esc and a quick retry never meet "already listening"', async () => {
    const { broker } = setup([{ on: 'stop', delayMs: 120, lines: [{ type: 'stopped', session: '$session', durationMs: 1, audio: null }] }])
    const first = await broker.begin({ purpose: 'voice-command', mode: 'dictation' })
    first.cancel()
    await expect(broker.begin({ purpose: 'voice-command', mode: 'dictation' })).resolves.toBeTruthy()
  })
})

describe('a start the helper does not answer in time', () => {
  // The helper is still loading the model: it answers the start late, after the broker gave up on it.
  const SLOW_START: FakeLine = {
    on: 'start',
    once: true,
    delayMs: 150,
    lines: [
      { type: 'started', session: '$session', mode: 'dictation', onDevice: true, systemAudio: false, deviceId: null, locale: 'en-US', fallbackDevice: false },
      { type: 'partial', session: '$session', source: 'mic', text: 'late', startMs: 0, endMs: 10 },
    ],
  }

  it("fails with its own message, and the next start waits for the helper to let go of the first", async () => {
    // The helper ignores a stop for a session it hasn't started yet (an older helper), then starts it late.
    const { broker, sent } = setup([SLOW_START, { on: 'stop', once: true, lines: [] }], { startTimeoutMs: 60 })
    const fired: string[] = []
    broker.onSession((s) => fired.push(s.id))
    await expect(broker.begin({ purpose: 'dictation', mode: 'dictation' })).rejects.toMatchObject({ code: 'helper-failed', message: SPEECH_START_TIMEOUT })
    // Ending, not gone: it is no one's to show, but the helper may still be starting it.
    expect(broker.status().active).toBeNull()
    const next = await broker.begin({ purpose: 'dictation', mode: 'dictation' })
    // The late `started` was answered with the end again, and the second start went to a free helper.
    expect(sent('stop').length).toBeGreaterThanOrEqual(2)
    expect(fired).toEqual([next.id])
    expect(broker.status().active?.id).toBe(next.id)
  })

  it('sends cancel when the helper has it, and drops the late lines', async () => {
    const { broker, sent } = setup([CANCELS, SLOW_START], { startTimeoutMs: 60 })
    const seen: HelperLine[] = []
    broker.onLine((l) => seen.push(l))
    await expect(broker.begin({ purpose: 'dictation', mode: 'dictation' })).rejects.toMatchObject({ code: 'helper-failed' })
    expect(sent('cancel').length).toBeGreaterThanOrEqual(1)
    const next = await broker.begin({ purpose: 'dictation', mode: 'dictation' })
    const events = collect(next)
    await until(() => seen.some((l) => l.type === 'partial'))
    // The late partial belonged to the first session: it reached no one.
    expect(seen.some((l) => l.type === 'partial')).toBe(true)
    expect(events.some((e) => e.type === 'partial')).toBe(false)
  })

  it('restarts a helper that never lets go, so it cannot hold the microphone', async () => {
    // The first start is never answered (on any helper); the ones after it are.
    let starts = 0
    const HANGS_ONCE: FakeLine = {
      on: 'start',
      lines: (cmd, session) =>
        starts++ === 0 || cmd.cmd !== 'start' ? [] : [{ type: 'started', session, mode: cmd.mode, onDevice: true, systemAudio: false, deviceId: null, locale: cmd.locale, fallbackDevice: false }],
    }
    const { broker, spawn } = setup([HANGS_ONCE, { on: 'stop', lines: [] }], { startTimeoutMs: 40, endingWaitMs: 80 })
    await expect(broker.begin({ purpose: 'dictation', mode: 'dictation' })).rejects.toMatchObject({ code: 'helper-failed' })
    const first = spawn.last()
    // The next start waits, then finds a fresh helper.
    await expect(broker.begin({ purpose: 'dictation', mode: 'dictation' })).resolves.toBeTruthy()
    expect(spawn.last()).not.toBe(first)
  })

  it('frees a start given up on as soon as the helper says it failed, without waiting or a restart', async () => {
    let starts = 0
    const HANGS_ONCE: FakeLine = {
      on: 'start',
      lines: (cmd, session) =>
        starts++ === 0 || cmd.cmd !== 'start' ? [] : [{ type: 'started', session, mode: cmd.mode, onDevice: true, systemAudio: false, deviceId: null, locale: cmd.locale, fallbackDevice: false }],
    }
    // The helper's own start failure arrives after the broker gave the start up and sent cancel; no `stopped` follows.
    const FAILS_LATE: FakeLine = { on: 'cancel', once: true, lines: [{ type: 'error', session: '$session', code: 'mic-busy', message: 'taken', fatal: true }] }
    const { broker, spawn } = setup([CANCELS, HANGS_ONCE, FAILS_LATE], { startTimeoutMs: 40, endingWaitMs: 2_000 })
    await expect(broker.begin({ purpose: 'level-test', mode: 'dictation', record: '/tmp/atelier-late.m4a', transcribe: false })).rejects.toMatchObject({ code: 'helper-failed' })
    const first = spawn.last()
    const at = Date.now()
    await expect(broker.begin({ purpose: 'dictation', mode: 'dictation' })).resolves.toBeTruthy()
    expect(Date.now() - at).toBeLessThan(1_000)
    expect(spawn.last()).toBe(first)
  })

  it('frees the helper at once when the start fails for another reason', async () => {
    const { broker } = setup([{ on: 'start', once: true, lines: [{ type: 'error', session: '$session', code: 'recognizer-unavailable', message: 'offline', fatal: true }] }])
    await expect(broker.begin({ purpose: 'dictation', mode: 'dictation' })).rejects.toMatchObject({ code: 'recognizer-unavailable' })
    const at = Date.now()
    await expect(broker.begin({ purpose: 'dictation', mode: 'dictation' })).resolves.toBeTruthy()
    expect(Date.now() - at).toBeLessThan(200)
  })
})

describe('Screen Recording restarts', () => {
  it('restarts only for a caller that needs the screen answer, never under an open request, at most every 10 s', async () => {
    let clock = 1_000_000
    const { broker, spawn } = setup([NO_SCREEN, { on: 'devices', delayMs: 80, lines: [{ type: 'devices', items: [] }] }], { now: () => clock })
    await broker.permissions()
    const first = spawn.last()
    // A request waiting for its answer: a restart now would cut it off.
    const devices = broker.devices()
    await tick()
    await broker.permissions({ screen: true })
    expect(spawn.last()).toBe(first)
    await expect(devices).resolves.toEqual([])
    await broker.permissions({ screen: true })
    const second = spawn.last()
    expect(second).not.toBe(first)
    // Within 10 s of the last restart, the helper that just started is fresh enough.
    clock += 5_000
    await broker.permissions({ screen: true })
    expect(spawn.last()).toBe(second)
    clock += 6_000
    await broker.permissions({ screen: true })
    expect(spawn.last()).not.toBe(second)
  })

  it('never restarts under a session', async () => {
    const { broker, spawn } = setup([NO_SCREEN])
    await broker.permissions()
    await broker.begin({ purpose: 'dictation', mode: 'dictation' })
    const first = spawn.last()
    await broker.permissions({ screen: true })
    expect(spawn.last()).toBe(first)
  })

  it('fails the requests of a restarted helper at once, rather than letting them time out', async () => {
    const { link } = setup([{ on: 'devices', lines: [] }])
    await link.ensure()
    const at = Date.now()
    const pending = link.request({ cmd: 'devices' }, (l): l is Extract<HelperLine, { type: 'devices' }> => l.type === 'devices', 5_000)
    await tick()
    link.recycle()
    await expect(pending).rejects.toMatchObject({ code: 'helper-failed', message: 'The speech helper restarted.' })
    expect(Date.now() - at).toBeLessThan(1_000)
  })
})

describe('sleep, the time limit and warming up', () => {
  it('stops (not cancels) dictation, voice, launcher and level-test sessions on sleep, keeping their words', async () => {
    const { broker, sent } = setup([{ on: 'stop', lines: [{ type: 'final', session: '$session', source: 'mic', text: 'Last words.', startMs: 0, endMs: 5 }, { type: 'stopped', session: '$session', durationMs: 5, audio: null }] }])
    const session = await broker.begin({ purpose: 'dictation', mode: 'dictation' })
    const events = collect(session)
    broker.suspend()
    await until(() => events.some((e) => e.type === 'stopped'))
    expect(events.map((e) => e.type)).toContain('final')
    expect(sent('stop')).toHaveLength(1)
    expect(sent('cancel')).toHaveLength(0)
    expect(broker.status().active).toBeNull()
  })

  it('leaves a session still starting to start on sleep, rather than failing it 15 s later', async () => {
    const { broker, sent } = setup([{ on: 'start', delayMs: 60, lines: [{ type: 'started', session: '$session', mode: 'dictation', onDevice: true, systemAudio: false, deviceId: null, locale: 'en-US', fallbackDevice: false }] }])
    const starting = broker.begin({ purpose: 'dictation', mode: 'dictation' })
    await until(() => broker.status().active !== null)
    broker.suspend()
    await expect(starting).resolves.toBeTruthy()
    expect(sent('stop')).toHaveLength(0)
  })

  it('leaves meetings (they pause by themselves) and file transcription alone on sleep', async () => {
    const { broker, sent } = setup()
    const meeting = await broker.begin({ purpose: 'meeting', mode: 'meeting' })
    broker.suspend()
    await tick()
    expect(sent('stop')).toHaveLength(0)
    expect(broker.status().active?.id).toBe(meeting.id)
  })

  it('stops a dictation that runs past the limit, with a log line, but never a meeting', async () => {
    const { entries, off } = logged()
    const { broker } = setup([], { maxSessionMs: 40 })
    const session = await broker.begin({ purpose: 'launcher', mode: 'dictation' })
    await until(() => broker.status().active === null)
    await expect(session.stop()).resolves.toMatchObject({ durationMs: 1000 })
    off()
    expect(entries.some((e) => e.source === 'speech' && /time limit/.test(e.message) && e.data?.purpose === 'launcher')).toBe(true)

    const meetings = setup([], { maxSessionMs: 40 })
    const meeting = await meetings.broker.begin({ purpose: 'meeting', mode: 'meeting' })
    await new Promise((r) => setTimeout(r, 80))
    expect(meetings.broker.status().active?.id).toBe(meeting.id)
    expect(meetings.sent('stop')).toHaveLength(0)
  })

  it('logs each session as it starts: purpose, mode, whether it transcribes, engine, on device, language', async () => {
    const { entries, off } = logged()
    const { broker } = setup()
    await (await broker.begin({ purpose: 'level-test', mode: 'dictation', transcribe: false })).stop()
    await (await broker.begin({ purpose: 'dictation', mode: 'dictation' })).stop()
    off()
    const starts = entries.filter((e) => e.source === 'speech' && e.message === 'session started').map((e) => e.data)
    expect(starts).toEqual([
      { purpose: 'level-test', mode: 'dictation', transcribe: false, engine: 'none', onDevice: true, locale: 'en-US' },
      { purpose: 'dictation', mode: 'dictation', transcribe: true, engine: 'analyzer', onDevice: true, locale: 'en-US' },
    ])
  })

  it('warms the helper up quietly, once', async () => {
    const { broker, link, spawn } = setup()
    expect(link.running).toBe(false)
    broker.warm()
    await until(() => link.running)
    const first = spawn.last()
    broker.warm()
    await tick()
    expect(spawn.last()).toBe(first)
    // Where there's no helper, nothing happens and nothing is thrown.
    const none = createSpeechBroker({ link: new HelperLink({ path: null }), platform: 'darwin', settings: () => SETTINGS })
    expect(() => none.warm()).not.toThrow()
  })
})

describe('the language list', () => {
  it('is asked again when a new helper is ready, and after ten minutes', async () => {
    let clock = 0
    const { broker, link, sent } = setup([], { now: () => clock })
    await broker.locales()
    await broker.locales()
    expect(sent('locales')).toHaveLength(1)
    clock += 11 * 60_000
    await broker.locales()
    expect(sent('locales')).toHaveLength(2)
    // A restart is never reported as an exit, but the new helper's list may differ.
    link.recycle()
    await broker.locales()
    expect(sent('locales')).toHaveLength(1)
  })

  it('gets longer to answer than other questions (a cold helper waits for the newer engine)', async () => {
    const { broker } = setup([{ on: 'locales', delayMs: 500, lines: [{ type: 'locales', system: 'en-US', items: [{ id: 'en-US', name: 'English', onDevice: true }] }] }])
    // replyTimeoutMs is 300 here; the list has 10 s.
    await expect(broker.locales()).resolves.toMatchObject({ system: 'en-US' })
  })
})

describe('after the app has shut the helper down (quitting)', () => {
  it('answers questions quietly from what it knows, and refuses new sessions', async () => {
    const { broker, spawn } = setup([NO_SCREEN])
    const before = await broker.permissions()
    const list = await broker.locales()
    broker.dispose()
    const spawned = spawn.last()
    await expect(broker.permissions()).resolves.toEqual(before)
    await expect(broker.permissions({ screen: true })).resolves.toEqual(before)
    await expect(broker.request('microphone')).resolves.toEqual(before)
    await expect(broker.devices()).resolves.toEqual([])
    await expect(broker.locales()).resolves.toEqual(list)
    await expect(broker.assets()).resolves.toMatchObject({ state: 'unavailable' })
    await expect(broker.features()).resolves.toEqual(new Set())
    await expect(broker.diarize('/x.m4a', null)).resolves.toBeNull()
    expect(broker.status()).toMatchObject({ available: true })
    await expect(broker.begin({ purpose: 'dictation', mode: 'dictation' })).rejects.toMatchObject({ code: 'helper-failed' })
    broker.warm()
    expect(spawn.last()).toBe(spawned)
  })

  it('answers a permission check with nothing granted when it never had a report', async () => {
    const { broker } = setup()
    broker.dispose()
    await expect(broker.permissions()).resolves.toEqual({ microphone: 'not-determined', speech: 'not-determined', screen: 'denied' })
  })
})

describe('a cancelled recording', () => {
  it('is deleted once the helper lets go of it, also when the start was given up on', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'atelier-speech-fix-'))
    const record = join(dir, 'audio.m4a')
    const { broker } = setup([{ on: 'start', lines: [] }, { on: 'stop', delayMs: 30, lines: [{ type: 'stopped', session: '$session', durationMs: 1, audio: null }] }], { startTimeoutMs: 40 })
    const begun = broker.begin({ purpose: 'meeting', mode: 'meeting', record })
    writeFileSync(record, 'abc')
    await expect(begun).rejects.toMatchObject({ code: 'helper-failed' })
    await until(() => !existsSync(record))
  })
})
