/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const platform = vi.hoisted(() => ({
  typed: [] as string[],
  replaced: [] as string[],
  /** What the person makes of the field after each dictation (the correction watch's answer). */
  corrected: null as string | null,
  /** The field's text before the dictation. */
  value: '',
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
  readFocus: vi.fn(async () => ({ editable: true, rich: true, attrs: null, value: platform.value, before: platform.value, after: '' })),
  readPageNames: vi.fn(async () => []),
  watchField: vi.fn(async () => platform.corrected),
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

// A dictation into a field, end to end over fakes: what is typed, what a
// rewrite does with the field, and what a correction afterwards teaches.

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
beforeEach(() => {
  platform.typed.length = 0
  platform.replaced.length = 0
  platform.corrected = null
  platform.value = ''
})

interface Options {
  aiEnabled?: boolean
  learn?: boolean
  rewriteField?: boolean
  /** The quick model's rewrite; a function of the abort signal, so one can run out of time. */
  rewrite?: (signal: AbortSignal) => Promise<string>
  windowKind?: 'normal' | 'private'
}

function setup(o: Options = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'atelier-voice-'))
  dirs.push(dataDir)
  const settings = {
    aiEnabled: o.aiEnabled ?? true,
    voice: {
      target: 'field',
      sounds: false,
      chord: 'alt+space',
      voiceName: null,
      screenshot: false,
      tidy: true,
      learn: o.learn ?? true,
      rewriteField: o.rewriteField ?? false,
    },
    transcription: { locale: 'en-US' },
  }
  const float = {
    handle: () => () => undefined,
    on: () => undefined,
    open: () => undefined,
    update: () => undefined,
    send: () => undefined,
    isOpen: () => false,
    close: () => undefined,
    window: () => null,
  }
  let heard = ''
  const broker = {
    begin: async () => {
      let listener: ((e: unknown) => void) | null = null
      return {
        on: (fn: (e: unknown) => void) => {
          listener = fn
          return () => undefined
        },
        stop: async () => {
          listener?.({ type: 'final', text: heard })
        },
        cancel: () => undefined,
      }
    },
  }
  const quick = {
    ready: async () => ({ ok: true }),
    text: async ({ signal }: { signal: AbortSignal }) => (o.rewrite ? o.rewrite(signal) : ''),
  }
  const win = { kind: o.windowKind ?? 'normal' }
  const ctx = {
    float,
    dataDir,
    broadcast: () => undefined,
    quick,
    settings: { get: () => settings },
    windows: { fromWebContents: () => win, all: () => [], focused: () => null },
  }
  const rt = { broker: () => broker, changed: () => undefined, noteBlocked: () => undefined }
  const turns = new VoiceTurns(ctx as never, rt as never)
  const wc = { id: 1, isDestroyed: () => false, getURL: () => 'https://mail.example.com/compose' }
  const dictate = async (text: string): Promise<void> => {
    heard = text
    turns.start({ wc, win } as never, false)
    await settle()
    await turns.end(false)
    await settle()
  }
  return { turns, settings, dictate }
}

const settle = () => new Promise((r) => setTimeout(r, 10))

describe('the field rewrite (MV-15)', () => {
  it('leaves a field longer than the rewrite saw as it is: dictation is typed, an edit is set aside', async () => {
    platform.value = 'Notes from the meeting. '.repeat(400)
    const seen = platform.value.slice(0, 8000)
    const edit = setup({ rewriteField: true, rewrite: async () => 'Notes from the meeting.' })
    await edit.dictate('make this shorter')
    expect(platform.replaced).toEqual([])
    expect(platform.typed).toEqual([])
    expect(edit.turns.hud()).toMatchObject({ state: 'error', error: { code: 'rewrite-too-long', text: 'Make this shorter' } })
    edit.turns.dispose()

    const dictation = setup({ rewriteField: true, rewrite: async () => `${seen} See you then.` })
    await dictation.dictate('see you then')
    expect(platform.replaced).toEqual([])
    expect(platform.typed).toEqual(['See you then'])
    dictation.turns.dispose()
  })
})

describe('a rewrite out of time (MV-15)', () => {
  it('leaves the field alone and says it took too long, with the words still to copy', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      platform.value = 'Dear Anna,'
      const slow = setup({
        rewriteField: true,
        rewrite: (signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
      })
      const done = slow.dictate('see you then')
      await vi.advanceTimersByTimeAsync(13_000)
      await done
      expect(platform.replaced).toEqual([])
      expect(platform.typed).toEqual([])
      expect(slow.turns.hud()).toMatchObject({ state: 'error', error: { code: 'rewrite-slow', text: 'See you then' } })
      slow.turns.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('learning from corrections (MV-17)', () => {
  it('learns a fix seen twice', async () => {
    const { turns, dictate } = setup()
    for (let i = 0; i < 2; i++) {
      platform.corrected = 'We deploy on Kubernetes.'
      await dictate('we deploy on cooper netties')
    }
    expect(turns.learned().view().words).toEqual([{ from: 'cooper netties', to: 'Kubernetes', seen: 2, waiting: false }])
    turns.dispose()
  })

  it('learns nothing with AI off, nor once AI goes off during the watch', async () => {
    const off = setup({ aiEnabled: false })
    for (let i = 0; i < 2; i++) {
      platform.corrected = 'We deploy on Kubernetes.'
      await off.dictate('we deploy on cooper netties')
    }
    expect(off.turns.learned().view().words).toEqual([])
    off.turns.dispose()

    const during = setup()
    const { watchField } = await import('../src/main/voice/platform')
    vi.mocked(watchField).mockImplementation(async () => {
      during.settings.aiEnabled = false
      return 'We deploy on Kubernetes.'
    })
    for (let i = 0; i < 2; i++) await during.dictate('we deploy on cooper netties')
    vi.mocked(watchField).mockImplementation(async () => platform.corrected)
    expect(during.turns.learned().view().words).toEqual([])
    during.turns.dispose()
  })

  it('learns nothing in a private window', async () => {
    const { turns, dictate } = setup({ windowKind: 'private' })
    for (let i = 0; i < 2; i++) {
      platform.corrected = 'We deploy on Kubernetes.'
      await dictate('we deploy on cooper netties')
    }
    expect(turns.learned().view().words).toEqual([])
    turns.dispose()
  })
})
