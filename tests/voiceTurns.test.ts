/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SpeechError, type SpeechSessionEvent } from '../src/shared/speech'

const platform = vi.hoisted(() => ({
  typed: [] as string[],
  replaced: [] as string[],
  /** What each focus read answers, in turn; the last one repeats. */
  focus: [] as Array<Record<string, unknown> | null>,
  reads: 0,
}))

vi.mock('electron', () => ({
  app: { getLocale: () => 'en-US' },
  clipboard: { writeText: vi.fn() },
  webContents: { getFocusedWebContents: () => null },
  BrowserWindow: { getFocusedWindow: () => null },
  shell: {},
  systemPreferences: {},
  desktopCapturer: {},
}))
vi.mock('../src/main/voice/platform', () => ({
  readFocus: vi.fn(async () => {
    const i = Math.min(platform.reads++, platform.focus.length - 1)
    return platform.focus[i] ?? null
  }),
  readPageNames: vi.fn(async () => []),
  watchField: vi.fn(async () => null),
  captureScreen: vi.fn(async () => null),
  captureTab: vi.fn(async () => null),
  insertText: vi.fn(async (_wc: unknown, text: string) => void platform.typed.push(text)),
  replaceFieldText: vi.fn(async (_wc: unknown, text: string) => void platform.replaced.push(text)),
}))
vi.mock('../src/main/decisions/uses', () => ({
  dictationOnly: vi.fn(async () => false),
  voiceForCompanion: vi.fn(async () => false),
}))

import { VoiceTurns } from '../src/main/voice/turns'
import { voiceChatTap } from '../src/main/voice/chatTap'

// Hold-to-talk turns end to end over a fake broker and chat: the reply a
// command gets, a second hold while the first is finishing (MV-05), what a
// failing microphone keeps (MV-04, MV-08), and the HUD before the microphone
// is open.

const FIELD = { editable: true, rich: true, attrs: null, value: '', before: '', after: '', length: 0, path: '0/1/2' }

const dirs: string[] = []
const live: VoiceTurns[] = []
afterEach(() => {
  for (const t of live.splice(0)) t.dispose()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  vi.useRealTimers()
})
beforeEach(() => {
  platform.typed.length = 0
  platform.replaced.length = 0
  platform.focus = [FIELD]
  platform.reads = 0
})

const sleep = (ms = 10): Promise<void> => new Promise((r) => setTimeout(r, ms))

interface FakeSession {
  id: string
  purpose: string
  ended: boolean
  cancelled: boolean
  stopCalls: number
  emit(e: Partial<SpeechSessionEvent> & { type: string }): void
}

interface Options {
  target?: 'field' | 'companion' | 'auto'
  rewriteField?: boolean
  rewrite?: () => Promise<string>
  ready?: boolean
  /** How long the broker takes to open the microphone. */
  beginMs?: number
  /** How long a stop takes before the last words arrive and the session ends. */
  stopMs?: number
  /** After the session ended, how long the broker still counts it as holding the helper. */
  lingerMs?: number
  /** A begin error to throw instead (once per entry). */
  failBegin?: unknown[]
  queued?: boolean
  asked?: boolean
  /** The active tab is at work for this chat, so commands go there (and may queue). */
  tabChat?: string
}

function setup(o: Options = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'atelier-voice-turns-'))
  dirs.push(dataDir)
  const settings = {
    aiEnabled: true,
    voice: { target: o.target ?? 'field', sounds: false, chord: 'alt+space', voiceName: null, screenshot: false, tidy: true, learn: false, rewriteField: o.rewriteField ?? false },
    transcription: { locale: 'en-US' },
  }
  const floatOpen = { hud: false }
  const float = {
    handle: () => () => undefined,
    on: () => undefined,
    open: () => void (floatOpen.hud = true),
    update: () => undefined,
    send: () => undefined,
    isOpen: () => floatOpen.hud,
    close: () => void (floatOpen.hud = false),
    window: () => null,
  }
  /** The final each session hears when it stops, in the order sessions begin. */
  const heard: string[] = []
  const sessions: FakeSession[] = []
  let holder: FakeSession | null = null
  const failures = [...(o.failBegin ?? [])]
  const broker = {
    begin: vi.fn(async ({ purpose }: { purpose: string }) => {
      await sleep(o.beginMs ?? 0)
      const failure = failures.shift()
      if (failure) throw failure
      if (holder) throw new SpeechError('busy', 'held', holder.purpose as never)
      const n = sessions.length
      let listener: ((e: unknown) => void) | null = null
      let done: Promise<void> | null = null
      const finish = (s: FakeSession): void => {
        s.ended = true
        setTimeout(() => {
          if (holder === s) holder = null
        }, o.lingerMs ?? 0)
      }
      const s: FakeSession & { on(fn: (e: unknown) => void): () => void; stop(): Promise<{ durationMs: number; audio: null }>; cancel(): void; pause(): void; resume(): void } = {
        id: `s${n}`,
        purpose,
        ended: false,
        cancelled: false,
        stopCalls: 0,
        emit: (e) => listener?.(e),
        on: (fn) => {
          listener = fn
          return () => undefined
        },
        stop: async () => {
          s.stopCalls++
          done ??= (async () => {
            await sleep(o.stopMs ?? 0)
            if (!s.cancelled && heard[n]) listener?.({ type: 'final', source: 'mic', text: heard[n], startMs: 0, endMs: 1 })
            finish(s)
          })()
          await done
          return { durationMs: 1, audio: null }
        },
        cancel: () => {
          s.cancelled = true
          done ??= (async () => {
            await sleep(2)
            finish(s)
          })()
        },
        pause: () => undefined,
        resume: () => undefined,
      }
      holder = s
      sessions.push(s)
      return s
    }),
  }
  const sent: string[] = []
  const agent = {
    send: vi.fn((_chat: string, text: string) => {
      sent.push(text)
      return { queued: o.queued ?? false }
    }),
    start: vi.fn((text: string) => {
      sent.push(text)
      return 'chat1'
    }),
    view: () => ({ setup: { companionId: 'pip' } }),
    isViewed: () => true,
    privateState: () => null,
    editQueued: vi.fn(),
  }
  const quick = { ready: async () => ({ ok: o.ready ?? true }), text: vi.fn(async () => (o.rewrite ? o.rewrite() : '')) }
  const tab = o.tabChat ? { agentChatId: o.tabChat, internalUrl: '' } : null
  const win = { kind: 'normal', tabs: { active: () => tab }, send: () => undefined, window: { isDestroyed: () => false } }
  const ctx = {
    float,
    dataDir,
    broadcast: () => undefined,
    quick,
    agent,
    smoke: false,
    settings: { get: () => settings },
    windows: { fromWebContents: () => win, all: () => [], focused: () => null },
  }
  const rt = {
    broker: () => broker,
    changed: () => undefined,
    noteBlocked: vi.fn(),
    blockedPane: () => 'microphone' as const,
    recordingMeeting: () => null,
    askedSince: vi.fn(() => o.asked ?? false),
    stopHolder: vi.fn(),
  }
  const turns = new VoiceTurns(ctx as never, rt as never)
  live.push(turns)
  const wc = { id: 1, isDestroyed: () => false, getURL: () => 'https://mail.example.com/compose' }
  const key = { wc, win } as never
  /** A whole hold: keys down, the microphone opens, the words, keys up. */
  const say = async (text: string): Promise<void> => {
    heard[sessions.length] = text
    turns.start(key, false)
    await sleep()
    await turns.end(false)
    await sleep()
  }
  /** The same under fake timers. */
  const sayFaked = async (text: string): Promise<void> => {
    heard[sessions.length] = text
    turns.start(key, false)
    await vi.advanceTimersByTimeAsync(20)
    const ended = turns.end(false)
    await vi.advanceTimersByTimeAsync(20)
    await ended
  }
  return { turns, broker, sessions, heard, sent, agent, rt, key, say, sayFaked, floatOpen, quick }
}

describe('a command’s reply in the HUD (MV-04)', () => {
  it('a command that ends in “new paragraph” is sent trimmed and its reply still shows', async () => {
    const t = setup({ target: 'companion' })
    await t.say('remind me to call mom new paragraph')
    expect(t.sent).toHaveLength(1)
    const text = t.sent[0]!
    expect(text).toBe(text.trim())
    expect(t.turns.hud().state).toBe('thinking')
    voiceChatTap.event({ chatId: 'chat1', event: { type: 'user-message', id: 'u1', text } } as never)
    voiceChatTap.event({ chatId: 'chat1', event: { type: 'text-delta', turnId: 't1', text: 'Sure, I’ll remind you.' } } as never)
    voiceChatTap.event({ chatId: 'chat1', event: { type: 'status', status: 'idle' } } as never)
    expect(t.turns.hud()).toMatchObject({ state: 'answered', answer: { markdown: 'Sure, I’ll remind you.' } })
  })

  it('a command the chat fails before logging it (an attachment error) fails in the HUD, words kept', async () => {
    const t = setup({ target: 'companion' })
    await t.say('what is on this page')
    voiceChatTap.event({ chatId: 'chat1', event: { type: 'error', message: 'The screenshot could not be read.' } } as never)
    voiceChatTap.event({ chatId: 'chat1', event: { type: 'status', status: 'idle' } } as never)
    expect(t.turns.hud()).toMatchObject({ state: 'error', error: { code: 'failed', text: t.sent[0] }, chatId: 'chat1' })
  })

  it('a command that never reaches its chat fails after a while instead of thinking forever', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const t = setup({ target: 'companion' })
    await t.sayFaked('what is the weather')
    expect(t.turns.hud().state).toBe('thinking')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(t.turns.hud().state).toBe('thinking')
    await vi.advanceTimersByTimeAsync(11_000)
    expect(t.turns.hud()).toMatchObject({ state: 'error', error: { code: 'failed', text: t.sent[0] } })
  })

  it('a command waiting in the chat’s queue keeps waiting, and fails when the one ahead of it fails', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const t = setup({ target: 'companion', queued: true, tabChat: 'chat1' })
    await t.sayFaked('and then book it')
    const text = t.sent[0]!
    expect(t.agent.send).toHaveBeenCalled()
    voiceChatTap.queue('chat1', [{ id: 'q1', text }])
    // The run ahead of it ends: its status says nothing about this command.
    voiceChatTap.event({ chatId: 'chat1', event: { type: 'status', status: 'idle' } } as never)
    expect(t.turns.hud().state).toBe('thinking')
    await vi.advanceTimersByTimeAsync(31_000)
    expect(t.turns.hud().state).toBe('thinking')
    voiceChatTap.queue('chat1', [{ id: 'q1', text, failed: 'The message before it failed.' }])
    expect(t.turns.hud()).toMatchObject({ state: 'error', error: { code: 'failed', text } })
  })
})

describe('a second hold while the first is finishing (MV-05)', () => {
  it('the first turn’s last words and the second turn both go in, in order, without a busy microphone', async () => {
    const t = setup({ stopMs: 120 })
    t.heard.push('first sentence', 'second sentence')
    t.turns.start(t.key, false)
    await sleep()
    const first = t.turns.end(false)
    await sleep(30)
    // Pressed again while the first is still stopping: its session isn't cancelled.
    t.turns.start(t.key, false)
    expect(t.turns.hud().state).toBe('starting')
    await first
    await sleep(30)
    expect(t.sessions[0]!.cancelled).toBe(false)
    expect(t.turns.hud().state).toBe('listening')
    await t.turns.end(false)
    await sleep(20)
    expect(platform.typed.map((s) => s.trim().toLowerCase())).toEqual(['first sentence', 'second sentence'].map((s) => expect.stringContaining(s)))
    expect(t.turns.hud().error).toBeNull()
  })

  it('asks again while the voice key’s own last session still holds the microphone', async () => {
    const t = setup({ lingerMs: 400 })
    t.heard.push('one', 'two')
    await t.say('one')
    t.heard[1] = 'two'
    t.turns.start(t.key, false)
    await sleep(700)
    expect(t.broker.begin.mock.calls.length).toBeGreaterThan(2)
    expect(t.turns.hud().state).toBe('listening')
    await t.turns.end(false)
    await sleep(20)
    expect(platform.typed).toHaveLength(2)
  })

  it('a dismiss stops a turn let go before it too', async () => {
    const t = setup({ rewriteField: true, rewrite: () => new Promise((resolve) => setTimeout(() => resolve('late'), 200)) })
    t.heard.push('make it shorter')
    t.turns.start(t.key, false)
    await sleep()
    const ended = t.turns.end(false)
    await sleep(30)
    expect(t.turns.hud().state).toBe('thinking')
    t.turns.action('dismiss')
    await ended
    await sleep(250)
    expect(platform.replaced).toEqual([])
    expect(platform.typed).toEqual([])
  })

  it('an older turn’s error waits until the HUD is free', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    // The first goes to a field that isn't there any more; the second is held meanwhile.
    platform.focus = [{ ...FIELD, editable: false }, FIELD]
    const t = setup({ target: 'field', stopMs: 50 })
    t.heard.push('lost words', 'kept words')
    t.turns.start(t.key, false)
    await vi.advanceTimersByTimeAsync(10)
    const first = t.turns.end(false)
    t.turns.start(t.key, false)
    await vi.advanceTimersByTimeAsync(100)
    await first
    expect(t.turns.hud().state).toBe('listening')
    const second = t.turns.end(false)
    await vi.advanceTimersByTimeAsync(100)
    await second
    expect(t.turns.hud().state).toBe('answered')
    await vi.advanceTimersByTimeAsync(3000)
    expect(t.turns.hud()).toMatchObject({ state: 'error', error: { code: 'no-field', text: expect.stringMatching(/lost words/i) } })
  })

  it('an error that waited goes with the HUD it waited for, not into a later turn', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    platform.focus = [{ ...FIELD, editable: false }, FIELD, FIELD]
    const t = setup({ target: 'field', stopMs: 50 })
    t.heard.push('lost words', 'kept words', 'later words')
    t.turns.start(t.key, false)
    await vi.advanceTimersByTimeAsync(10)
    const first = t.turns.end(false)
    t.turns.start(t.key, false)
    await vi.advanceTimersByTimeAsync(100)
    await first
    const second = t.turns.end(false)
    await vi.advanceTimersByTimeAsync(100)
    await second
    expect(t.turns.hud().state).toBe('answered')
    // Closed before its countdown ran out: the waiting error goes with it.
    t.turns.close()
    t.turns.start(t.key, false)
    await vi.advanceTimersByTimeAsync(10)
    const third = t.turns.end(false)
    await vi.advanceTimersByTimeAsync(100)
    await third
    await vi.advanceTimersByTimeAsync(5000)
    expect(t.turns.hud().error).toBeNull()
    expect(t.turns.hud().state).toBe('idle')
  })
})

describe('the microphone failing during a hold (MV-04, MV-08)', () => {
  it('a fatal error keeps what was heard, to copy or ask', async () => {
    const t = setup({ target: 'field' })
    t.turns.start(t.key, false)
    await sleep()
    t.sessions[0]!.emit({ type: 'partial', source: 'mic', text: 'book a table for', startMs: 0, endMs: 1 })
    t.sessions[0]!.emit({ type: 'error', code: 'helper-failed', message: 'The speech helper has shut down.', fatal: true })
    expect(t.turns.hud()).toMatchObject({ state: 'error', error: { code: 'helper-failed', text: expect.stringMatching(/book a table for/i) } })
    await t.turns.end(false)
    // Ask sends the words to the companion.
    t.turns.action('switch-target')
    await sleep()
    expect(t.sent).toEqual([expect.stringMatching(/book a table for/i)])
  })

  it('says it reconnects while the helper switches microphones, and goes back when restored', async () => {
    const t = setup()
    t.turns.start(t.key, false)
    await sleep()
    t.sessions[0]!.emit({ type: 'interrupted', source: 'mic', capture: true })
    expect(t.turns.hud()).toMatchObject({ state: 'listening', reconnecting: true })
    t.sessions[0]!.emit({ type: 'restored', source: 'mic', capture: true })
    expect(t.turns.hud().reconnecting).toBe(false)
  })

  it('an older helper’s non-fatal lost microphone ends the turn and keeps the words', async () => {
    const t = setup()
    t.heard.push('and the last bit')
    t.turns.start(t.key, false)
    await sleep()
    t.sessions[0]!.emit({ type: 'final', source: 'mic', text: 'the first part', startMs: 0, endMs: 1 })
    t.sessions[0]!.emit({ type: 'error', code: 'device-missing', message: 'No microphone.', fatal: false })
    await sleep(20)
    expect(t.sessions[0]!.stopCalls).toBeGreaterThan(0)
    expect(t.turns.hud()).toMatchObject({ state: 'error', error: { code: 'recording-failed', text: expect.stringMatching(/the first part and the last bit/i) } })
    await t.turns.end(false)
    expect(platform.typed).toEqual([])
  })
})

describe('words that didn’t get through can be copied (MV-04)', () => {
  it('no model ready keeps the words', async () => {
    const t = setup({ target: 'companion', ready: false })
    await t.say('summarise this page')
    expect(t.turns.hud()).toMatchObject({ state: 'error', error: { code: 'no-engine', text: expect.stringMatching(/summarise this page/i) } })
  })

  it('a send that throws keeps the words, and Ask tries again', async () => {
    const t = setup({ target: 'companion' })
    t.agent.start.mockImplementationOnce(() => {
      throw new Error('boom')
    })
    await t.say('open my calendar')
    expect(t.turns.hud()).toMatchObject({ state: 'error', error: { code: 'failed', text: expect.stringMatching(/open my calendar/i) } })
    t.turns.action('switch-target')
    await sleep()
    expect(t.turns.hud().state).toBe('thinking')
  })
})

describe('a slow rewrite and a field that lost focus (MV-15)', () => {
  it('doesn’t replace a field that changed while the rewrite ran', async () => {
    platform.focus = [{ ...FIELD, value: 'Dear Anna,' }, { ...FIELD, value: 'Dear Anna, I typed this meanwhile' }]
    const t = setup({ rewriteField: true, rewrite: async () => 'Dear Anna, see you then.' })
    await t.say('see you then')
    expect(platform.replaced).toEqual([])
    expect(t.turns.hud()).toMatchObject({ state: 'error', error: { code: 'insert-failed', text: 'Dear Anna, see you then.' } })
  })

  it('doesn’t replace a different field that has focus now', async () => {
    platform.focus = [{ ...FIELD, value: 'Hi' }, { ...FIELD, value: 'Hi', path: '0/1/9' }]
    const t = setup({ rewriteField: true, rewrite: async () => 'Hi there.' })
    await t.say('there')
    expect(platform.replaced).toEqual([])
    expect(t.turns.hud().error?.code).toBe('insert-failed')
  })

  it('replaces the field when it still has focus and its text', async () => {
    platform.focus = [{ ...FIELD, value: 'Hi' }]
    const t = setup({ rewriteField: true, rewrite: async () => 'Hi there.' })
    await t.say('there')
    expect(platform.replaced).toEqual(['Hi there.'])
  })
})

describe('before the microphone is open (MV-04)', () => {
  it('says it is starting, and listens (with its tone) once the broker’s begin resolves', async () => {
    const t = setup({ beginMs: 60 })
    t.turns.start(t.key, false)
    expect(t.turns.hud().state).toBe('starting')
    await sleep(80)
    expect(t.turns.hud().state).toBe('listening')
  })

  it('a hold let go before the microphone opened ends quietly, its session cancelled', async () => {
    const t = setup({ beginMs: 60 })
    t.turns.start(t.key, false)
    await sleep(10)
    await t.turns.end(false)
    await sleep(80)
    expect(t.sessions[0]!.cancelled).toBe(true)
    expect(t.turns.hud().state).toBe('idle')
    expect(t.floatOpen.hud).toBe(false)
  })

  it('after a permission prompt ended the hold, says it’s allowed now', async () => {
    const t = setup({ beginMs: 60, asked: true })
    t.turns.start(t.key, false)
    await sleep(10)
    await t.turns.end(false, 'blur')
    await sleep(80)
    expect(t.turns.hud()).toMatchObject({ state: 'answered', info: 'allowed' })
  })
})

describe('busy and helper errors (MV-06)', () => {
  it('names who holds the microphone, and Stop stops it', async () => {
    const t = setup({ failBegin: [new SpeechError('busy', 'held', 'dictation')] })
    t.turns.start(t.key, false)
    await sleep()
    expect(t.turns.hud()).toMatchObject({ state: 'error', error: { code: 'mic-busy', holder: 'dictation' } })
    t.turns.action('fix')
    expect(t.rt.stopHolder).toHaveBeenCalledWith('dictation')
  })

  it('gives each helper state its own error', async () => {
    const t = setup({ failBegin: [new SpeechError('recognizer-unavailable', 'offline')] })
    t.turns.start(t.key, false)
    await sleep()
    expect(t.turns.hud().error?.code).toBe('recognizer-unavailable')
  })
})
