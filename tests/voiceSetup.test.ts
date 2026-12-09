/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SpeechPermissions, SpeechSession, SpeechStatus } from '../src/shared/speech'
import { voiceAvailability } from '../src/shared/voice'

const hooks = vi.hoisted(() => ({
  interceptor: null as null | ((input: unknown, wc: unknown, win: unknown) => string),
  learned: [] as Array<(() => readonly unknown[]) | null>,
  /** What voice hands the launcher: the shared runtime, and the launcher itself. */
  rt: null as null | { stopHolder(holder: string): void },
  launcher: null as null | { stopListening: ReturnType<typeof vi.fn> },
}))

vi.mock('electron', () => ({
  app: { getLocale: () => 'en-US', isReady: () => false, whenReady: () => Promise.resolve(), on: () => undefined, off: () => undefined },
  BrowserWindow: { getFocusedWindow: () => ({}) },
  globalShortcut: { register: () => true, unregister: () => undefined },
  clipboard: { writeText: () => undefined },
  webContents: { getFocusedWebContents: () => null },
  shell: {},
  systemPreferences: {},
  desktopCapturer: {},
}))
vi.mock('../src/main/shortcuts', () => ({
  shortcuts: {
    addInputInterceptor: (fn: typeof hooks.interceptor) => {
      hooks.interceptor = fn
      return () => undefined
    },
  },
}))
vi.mock('../src/main/reset', () => ({ registerResetStep: () => () => undefined }))
vi.mock('../src/main/speech/tidy', () => ({
  setDictationLearned: (fn: (() => readonly unknown[]) | null) => void hooks.learned.push(fn),
}))
vi.mock('../src/main/voice/platform', () => ({ captureScreen: vi.fn(async () => ({ ok: false, reason: 'failed' })) }))
vi.mock('../src/main/voice/quickAsk', async () => {
  const { vi: v } = await import('vitest')
  return {
    QuickAsk: class {
      isOpen = false
      stopListening = v.fn(async () => undefined)
      constructor(_ctx: unknown, rt: typeof hooks.rt) {
        hooks.rt = rt
        hooks.launcher = this
      }
      payload = () => ({})
      toggle = () => undefined
      hide = () => undefined
      dispose = () => undefined
    },
  }
})
vi.mock('../src/main/decisions/uses', () => ({ dictationOnly: vi.fn(async () => false), voiceForCompanion: vi.fn(async () => false) }))

import { setupVoice } from '../src/main/voice'
import { VoiceTurns } from '../src/main/voice/turns'

// Voice's wiring around the broker: read-aloud stops when a microphone opens,
// the status says why voice can't listen (MV-01), the helper warms up before
// the first hold, and what holds the microphone can be stopped.

const dirs: string[] = []
const disposers: Array<() => void> = []
afterEach(() => {
  for (const d of disposers.splice(0)) d()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  hooks.learned.length = 0
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function setup(o: { holdToTalk?: boolean; status?: SpeechStatus } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'atelier-voice-setup-'))
  dirs.push(dataDir)
  let settings = {
    aiEnabled: true,
    voice: { holdToTalk: o.holdToTalk ?? true, launcher: false, chord: 'alt+space', readAloudModifier: 'shift', target: 'field', sounds: false, learn: false },
    transcription: { locale: 'en-US' },
  }
  let onSettings: ((next: typeof settings, previous: typeof settings) => void) | null = null
  const broadcasts: Array<Record<string, unknown>> = []
  const subs = {
    session: null as null | ((s: SpeechSession) => void),
    permissions: null as null | ((p: SpeechPermissions) => void),
    status: null as null | ((s: SpeechStatus) => void),
  }
  let speechStatus: SpeechStatus = o.status ?? { available: true, reason: null, active: null }
  const broker = {
    warm: vi.fn(),
    status: () => speechStatus,
    onSession: (fn: (s: SpeechSession) => void) => ((subs.session = fn), () => (subs.session = null)),
    onPermissions: (fn: (p: SpeechPermissions) => void) => ((subs.permissions = fn), () => (subs.permissions = null)),
    onStatus: (fn: (s: SpeechStatus) => void) => ((subs.status = fn), () => (subs.status = null)),
  }
  const ctx = {
    dataDir,
    smoke: false,
    float: { handle: () => () => undefined, on: () => undefined, window: () => null, isOpen: () => false, close: () => undefined },
    settings: {
      get: () => settings,
      on: (_e: string, fn: typeof onSettings) => void (onSettings = fn),
      off: () => undefined,
    },
    broadcast: (e: Record<string, unknown>) => void broadcasts.push(e),
  }
  const voice = setupVoice(ctx as never, { broker: () => broker as never, masker: () => ({}) as never, recorder: () => ({ status: () => ({ state: 'idle' }) }) as never })
  disposers.push(() => voice.dispose())
  const change = (voiceChange: Partial<typeof settings.voice>, ai = settings.aiEnabled): void => {
    const previous = settings
    settings = { ...settings, aiEnabled: ai, voice: { ...settings.voice, ...voiceChange } }
    onSettings?.(settings, previous)
  }
  const setStatus = (s: SpeechStatus): void => {
    speechStatus = s
    subs.status?.(s)
  }
  const session = (purpose: string, id = 's1') => {
    const s = { id, purpose, stop: vi.fn(async () => ({ durationMs: 1, audio: null })), cancel: vi.fn(), on: () => () => undefined }
    subs.session?.(s as never)
    return s
  }
  return { voice, broker, broadcasts, subs, change, setStatus, session }
}

describe('a microphone that opens stops what Atelier reads aloud', () => {
  it('stops the reply and tells the reader to pause, for every purpose but a file', () => {
    const stop = vi.spyOn(VoiceTurns.prototype, 'stopSpeech')
    const t = setup()
    t.session('dictation')
    expect(stop).toHaveBeenCalledTimes(1)
    expect(t.broadcasts).toContainEqual({ type: 'voice-mic-open', purpose: 'dictation' })
    t.session('file', 's2')
    expect(stop).toHaveBeenCalledTimes(1)
    expect(t.broadcasts.filter((b) => b.type === 'voice-mic-open')).toHaveLength(1)
  })
})

describe('whether voice can listen (MV-01)', () => {
  it('reads the helper’s status and the permissions', () => {
    expect(voiceAvailability(null, null)).toEqual({ available: true, unavailable: null })
    expect(voiceAvailability({ available: false, reason: 'helper-outdated' }, null)).toEqual({ available: false, unavailable: 'helper-outdated' })
    expect(voiceAvailability({ available: true, reason: null }, { microphone: 'denied', speech: 'granted' })).toEqual({ available: false, unavailable: 'permission-denied' })
    // Never asked isn't denied: the first hold asks.
    expect(voiceAvailability({ available: true, reason: null }, { microphone: 'not-determined', speech: 'not-determined' })).toEqual({ available: true, unavailable: null })
  })

  it('the status follows a missing helper and a denied permission, and says so', () => {
    const t = setup({ status: { available: false, reason: 'helper-missing', active: null } })
    expect(t.voice.services.voice.status()).toMatchObject({ enabled: false, available: false, unavailable: 'helper-missing' })
    t.setStatus({ available: true, reason: null, active: null })
    expect(t.voice.services.voice.status()).toMatchObject({ enabled: true, available: true, unavailable: null })
    expect(t.broadcasts.filter((b) => b.type === 'voice').at(-1)).toMatchObject({ status: { enabled: true } })
    t.subs.permissions?.({ microphone: 'denied', speech: 'granted', screen: 'granted' } as SpeechPermissions)
    expect(t.voice.services.voice.status()).toMatchObject({ enabled: false, unavailable: 'permission-denied' })
    expect(t.broadcasts.filter((b) => b.type === 'voice').at(-1)).toMatchObject({ status: { enabled: false, unavailable: 'permission-denied' } })
  })
})

describe('the helper gets ready before the first hold', () => {
  it('on the chord’s key-down, before the hold time', () => {
    const t = setup()
    const wc = { id: 1, isDestroyed: () => false }
    hooks.interceptor?.({ type: 'keyDown', key: ' ', code: 'Space', alt: true, shift: false, control: false, meta: false, isAutoRepeat: false }, wc, {})
    expect(t.broker.warm).toHaveBeenCalledTimes(1)
  })

  it('when hold-to-talk is turned on', () => {
    const t = setup({ holdToTalk: false })
    t.change({ holdToTalk: true })
    expect(t.broker.warm).toHaveBeenCalledTimes(1)
  })

  it('a few seconds after launch, if hold-to-talk is on', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const on = setup()
    await vi.advanceTimersByTimeAsync(2900)
    expect(on.broker.warm).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    expect(on.broker.warm).toHaveBeenCalledTimes(1)
    on.voice.dispose()
    // Voice is set up once per app; the second one stands for a launch with hold-to-talk off.
    disposers.length = 0
    const off = setup({ holdToTalk: false })
    await vi.advanceTimersByTimeAsync(3100)
    expect(off.broker.warm).not.toHaveBeenCalled()
  })
})

describe('stopping what holds the microphone', () => {
  it('stops the session that holds it now, so its words are kept, and only for the holder named', () => {
    const t = setup()
    const old = t.session('dictation', 'old')
    const now = t.session('dictation', 'now')
    t.setStatus({ available: true, reason: null, active: { id: 'now', purpose: 'dictation', mode: 'dictation' } })
    hooks.rt?.stopHolder('level-test')
    expect(now.stop).not.toHaveBeenCalled()
    hooks.rt?.stopHolder('dictation')
    expect(now.stop).toHaveBeenCalledTimes(1)
    expect(now.cancel).not.toHaveBeenCalled()
    expect(old.stop).not.toHaveBeenCalled()
  })

  it('a session that already let go isn’t stopped again', () => {
    const t = setup()
    const s = t.session('level-test', 'test')
    t.setStatus({ available: true, reason: null, active: null })
    hooks.rt?.stopHolder('level-test')
    expect(s.stop).not.toHaveBeenCalled()
  })

  it('the launcher stops listening and keeps its text', () => {
    setup()
    hooks.rt?.stopHolder('launcher')
    expect(hooks.launcher?.stopListening).toHaveBeenCalledTimes(1)
  })
})

describe('dictation spells words the way voice learned them', () => {
  it('hands the learned words to speech.tidy, and takes them back on dispose', () => {
    const t = setup()
    const reader = hooks.learned[0]
    expect(typeof reader).toBe('function')
    expect(reader?.()).toEqual([])
    t.voice.dispose()
    expect(hooks.learned.at(-1)).toBeNull()
  })
})
