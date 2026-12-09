/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SpeechError } from '../src/shared/speech'

const nav = vi.hoisted(() => ({ opened: [] as string[] }))

vi.mock('electron', () => ({
  app: { getLocale: () => 'en-US' },
  // Atelier has focus, so no other app is asked for.
  BrowserWindow: { getFocusedWindow: () => ({}) },
  shell: {},
}))
vi.mock('../src/main/voice/platform', () => ({
  captureScreen: vi.fn(async () => ({ ok: false, reason: 'failed' })),
}))
vi.mock('../src/main/speech/screenAccess', () => ({
  screenAccess: () => ({ status: async () => 'granted' }),
}))
vi.mock('../src/main/voice/atelierNav', () => ({
  openInAtelier: vi.fn((_ctx: unknown, url: string) => {
    nav.opened.push(url)
    return {}
  }),
  fixMicBlocked: vi.fn(async () => 'opened'),
  fixScreenBlocked: vi.fn(async () => 'opened'),
}))

import { LAUNCHER_SILENCE_MS, LAUNCHER_UNFOCUSED_MS, QuickAsk } from '../src/main/voice/quickAsk'

// The quick-ask launcher over a fake broker: words that arrive while it stops
// (MV-02), listening that ends by itself, a reopen during "working", a
// microphone that drops out (MV-08) and a microphone someone else holds.

interface Options {
  /** How long the broker takes to open the microphone. */
  beginMs?: number
  /** How long a stop takes; the last words arrive just before it ends. */
  stopMs?: number
  /** Begin errors to throw first, one per begin. */
  failBegin?: unknown[]
}

type Listener = (e: unknown) => void

function setup(o: Options = {}) {
  const handlers = new Map<string, (key: string, args: unknown[]) => unknown>()
  const updates: Array<Record<string, unknown>> = []
  const winEvents = new Map<string, () => void>()
  const win = {
    id: 7,
    on: (event: string, fn: () => void) => void winEvents.set(event, fn),
    isDestroyed: () => false,
    isVisible: () => true,
    isFocused: () => true,
    webContents: { id: 8, on: () => undefined },
  }
  const float = {
    handle: (name: string, fn: (key: string, args: unknown[]) => unknown) => {
      handlers.set(name, fn)
      return () => undefined
    },
    on: () => undefined,
    open: () => undefined,
    close: vi.fn(),
    update: (_kind: string, p: Record<string, unknown>) => void updates.push(p),
    send: () => undefined,
    window: () => win,
    keepOutOf: async (fn: () => Promise<unknown>) => fn(),
  }
  const settings = { voice: { launcherScreenshot: false, chord: 'alt+space', sounds: false, readAloudModifier: 'shift' } }
  const failures = [...(o.failBegin ?? [])]
  /** The last words each session hears as it stops, by begin order. */
  const lastWords: string[] = []
  const sessions: Array<{ emit: Listener; stopCalls: number; cancelled: boolean }> = []
  const broker = {
    begin: vi.fn(async () => {
      await new Promise((r) => setTimeout(r, o.beginMs ?? 0))
      const failure = failures.shift()
      if (failure) throw failure
      const n = sessions.length
      let listener: Listener | null = null
      const s = {
        stopCalls: 0,
        cancelled: false,
        emit: (e: unknown) => listener?.(e),
        on: (fn: Listener) => {
          listener = fn
          return () => undefined
        },
        stop: async () => {
          s.stopCalls++
          await new Promise((r) => setTimeout(r, o.stopMs ?? 0))
          if (lastWords[n]) listener?.({ type: 'final', source: 'mic', text: lastWords[n], startMs: 0, endMs: 1 })
          return { durationMs: 1, audio: null }
        },
        cancel: () => void (s.cancelled = true),
      }
      sessions.push(s)
      return s
    }),
    frontmost: async () => null,
    activate: () => undefined,
  }
  const agent = { start: vi.fn(() => 'chat1') }
  const ctx = {
    float,
    settings: { get: () => settings, update: () => undefined },
    smoke: false,
    quick: { ready: async () => ({ ok: true }) },
    agent,
    broadcast: () => undefined,
  }
  const rt = {
    broker: () => broker,
    changed: () => undefined,
    noteBlocked: vi.fn(),
    blockedPane: () => 'microphone' as const,
    recordingMeeting: () => null,
    askedSince: () => false,
    stopHolder: vi.fn(),
  }
  const quick = new QuickAsk(ctx as never, rt as never)
  live.push(quick)
  const act = (name: string, ...args: unknown[]) => handlers.get(`launcher:${name}`)?.('launcher', args)
  return { quick, broker, sessions, lastWords, rt, win, winEvents, float, act, agent, updates }
}

const live: QuickAsk[] = []
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  nav.opened.length = 0
})
afterEach(() => {
  for (const q of live.splice(0)) q.dispose()
  vi.useRealTimers()
})

const tick = (ms = 10) => vi.advanceTimersByTimeAsync(ms)

describe('the launcher before the microphone is open (MV-02)', () => {
  it('says “starting” until the microphone is open, then listening', async () => {
    const t = setup({ beginMs: 300 })
    t.quick.toggle()
    await tick(100)
    expect(t.quick.payload().state).toBe('starting')
    await tick(300)
    expect(t.quick.payload().state).toBe('listening')
  })

  it('the launcher key while starting stops quietly, and the session that opens late is let go', async () => {
    const t = setup({ beginMs: 300 })
    t.quick.toggle()
    await tick(100)
    t.quick.toggle()
    expect(t.quick.payload().state).toBe('typing')
    await tick(300)
    expect(t.sessions[0]?.cancelled).toBe(true)
    expect(t.quick.payload().state).toBe('typing')
  })
})

describe('stopping keeps the last words (MV-02)', () => {
  it('a final that arrives while the launcher stops still lands in the text', async () => {
    const t = setup({ stopMs: 200 })
    t.lastWords[0] = 'and the weather tomorrow'
    t.quick.toggle()
    await tick()
    t.sessions[0]!.emit({ type: 'final', source: 'mic', text: 'what is on my calendar', startMs: 0, endMs: 1 })
    t.quick.toggle()
    expect(t.quick.payload().state).toBe('transcribing')
    await tick(250)
    expect(t.quick.payload()).toMatchObject({ state: 'typing', text: 'what is on my calendar and the weather tomorrow' })
  })
})

describe('listening ends by itself', () => {
  it('after a stretch without a word, and each word starts the wait again', async () => {
    const t = setup()
    t.quick.toggle()
    await tick()
    await tick(LAUNCHER_SILENCE_MS - 1000)
    t.sessions[0]!.emit({ type: 'partial', source: 'mic', text: 'open the' })
    await tick(LAUNCHER_SILENCE_MS - 1000)
    expect(t.quick.payload().state).toBe('listening')
    await tick(1500)
    expect(t.sessions[0]!.stopCalls).toBe(1)
    expect(t.quick.payload()).toMatchObject({ state: 'typing', text: 'open the' })
  })

  it('after the launcher was out of focus a few seconds; coming back in time keeps it listening', async () => {
    const t = setup()
    t.quick.toggle()
    await tick()
    t.winEvents.get('blur')?.()
    await tick(LAUNCHER_UNFOCUSED_MS - 1000)
    t.winEvents.get('focus')?.()
    await tick(2000)
    expect(t.quick.payload().state).toBe('listening')
    t.winEvents.get('blur')?.()
    await tick(LAUNCHER_UNFOCUSED_MS + 10)
    expect(t.sessions[0]!.stopCalls).toBe(1)
    expect(t.quick.payload().state).toBe('typing')
  })
})

describe('a reopen during “working”', () => {
  it('the last send’s pause doesn’t close a launcher opened again within it', async () => {
    const t = setup()
    t.quick.toggle()
    await tick()
    await t.act('submit', 'what is new', false)
    expect(t.quick.payload().state).toBe('working')
    await tick(300)
    expect(t.quick.isOpen).toBe(true)
    // Its own key hides it, then it opens again before the pause is over.
    t.quick.hide(false)
    t.quick.toggle()
    await tick(1000)
    expect(t.quick.isOpen).toBe(true)
    expect(t.quick.payload().state).toBe('listening')
  })

  it('without a reopen it steps aside for the chat', async () => {
    const t = setup()
    t.quick.toggle()
    await tick()
    await t.act('submit', 'what is new', false)
    await tick(800)
    expect(t.quick.isOpen).toBe(false)
  })
})

describe('a microphone that drops out (MV-08)', () => {
  it('shows reconnecting while the helper switches, then goes on', async () => {
    const t = setup()
    t.quick.toggle()
    await tick()
    t.sessions[0]!.emit({ type: 'interrupted', source: 'mic', capture: true })
    expect(t.quick.payload()).toMatchObject({ state: 'listening', reconnecting: true })
    t.sessions[0]!.emit({ type: 'restored', source: 'mic', capture: true })
    expect(t.quick.payload().reconnecting).toBe(false)
  })

  it('an older helper’s non-fatal lost microphone stops it, and the words stay to send', async () => {
    const t = setup()
    t.quick.toggle()
    await tick()
    t.sessions[0]!.emit({ type: 'final', source: 'mic', text: 'book a table', startMs: 0, endMs: 1 })
    t.sessions[0]!.emit({ type: 'error', code: 'device-missing', message: 'gone', fatal: false })
    await tick()
    expect(t.sessions[0]!.stopCalls).toBe(1)
    expect(t.quick.payload()).toMatchObject({ state: 'error', error: 'recording-failed', text: 'book a table' })
  })

  it('a fatal error keeps the words too', async () => {
    const t = setup()
    t.quick.toggle()
    await tick()
    t.sessions[0]!.emit({ type: 'partial', source: 'mic', text: 'remind me' })
    t.sessions[0]!.emit({ type: 'error', code: 'recognizer-unavailable', message: 'offline', fatal: true })
    expect(t.quick.payload()).toMatchObject({ state: 'error', error: 'recognizer-unavailable', text: 'remind me' })
    t.act('fix')
    expect(nav.opened).toContain('atelier://settings/transcription')
  })
})

describe('a microphone someone else holds', () => {
  it('waits for its own last session to let go instead of failing', async () => {
    const t = setup({ failBegin: [new SpeechError('busy', 'held', 'launcher'), new SpeechError('busy', 'held', 'voice-command')] })
    t.quick.toggle()
    await tick(600)
    expect(t.broker.begin).toHaveBeenCalledTimes(3)
    expect(t.quick.payload().state).toBe('listening')
  })

  it('names dictation as the holder, and its fix stops dictation and listens', async () => {
    const t = setup({ failBegin: [new SpeechError('busy', 'held', 'dictation')] })
    t.quick.toggle()
    await tick()
    expect(t.quick.payload()).toMatchObject({ state: 'error', error: 'mic-busy', errorHolder: 'dictation' })
    t.act('fix')
    expect(t.rt.stopHolder).toHaveBeenCalledWith('dictation')
    await tick()
    expect(t.quick.payload().state).toBe('listening')
  })

  it('a meeting keeps its own message', async () => {
    const t = setup({ failBegin: [new SpeechError('busy', 'held', 'meeting')] })
    t.quick.toggle()
    await tick()
    expect(t.quick.payload()).toMatchObject({ state: 'error', error: 'another-recording', errorHolder: null })
  })
})
