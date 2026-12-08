/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { currentLocale } from '@shared/i18n/core'
import { TTS_SAMPLE_RATE, type TtsMark, type TtsRead, type TtsStart } from '@shared/tts'
import { sampleAt, wordAt, type Played } from './ttsTiming'

// Playing the Atelier voice (ST-16, RD-06): main makes the audio on this computer (src/main/tts/), and this plays it
// through Web Audio as it comes, a few seconds ahead, and says which word is being read. Any window can use it with
// its own way of calling Services.tts: the chrome's call(), a float's floatInvoke().

export type TtsInvoke = (method: 'start' | 'read' | 'stop', ...args: unknown[]) => Promise<unknown>

/** What can't be read with the Atelier voice: the system voice reads it instead. */
export type TtsUnavailable = Extract<TtsStart, { unavailable: string }>

export interface AtelierSpeakOptions {
  text: string
  /** The saved voice name ("atelier:en:alba"). */
  voice: string
  /** The text's language tag; '' to let main guess (a reply). */
  lang: string
  rate: number
  invoke: TtsInvoke
  /** The first audio plays; `voice` is the voice reading (another language's when the text asked for it). */
  onStart?(voice: string): void
  /** A word of `text` begins: its offset and length. */
  onWord?(index: number, length: number): void
  onEnd?(): void
  /** Reading failed; `started` says whether any audio had played. */
  onError?(message: string, started: boolean): void
  /** The Atelier voice can't read this text (its language, a missing download): nothing played. */
  onUnavailable?(why: TtsUnavailable): void
}

/** How far ahead of the playing audio to fetch more, in seconds. */
const AHEAD_SECONDS = 8

let shared: AudioContext | null = null
function audioContext(): AudioContext {
  if (!shared || shared.state === 'closed') {
    try {
      shared = new AudioContext({ sampleRate: TTS_SAMPLE_RATE, latencyHint: 'playback' })
    } catch {
      // A device that won't open at 24 kHz: the buffers are resampled instead.
      shared = new AudioContext({ latencyHint: 'playback' })
    }
  }
  if (shared.state === 'suspended') void shared.resume().catch(() => undefined)
  return shared
}

/** A language's name in the app's language ("French", "Frans"); the tag itself when it has none. */
export function languageName(tag: string): string {
  try {
    return new Intl.DisplayNames([currentLocale()], { type: 'language' }).of(tag) ?? tag
  } catch {
    return tag
  }
}

export function atelierVoiceAvailable(): boolean {
  return typeof AudioContext !== 'undefined'
}

/** Reads `text` aloud with the Atelier voice; the returned function stops it without calling any handler. */
export function speakAtelier(o: AtelierSpeakOptions): () => void {
  let live = true
  let id: number | null = null
  let ticker: ReturnType<typeof setInterval> | null = null
  let gain: GainNode | null = null
  const played: Played[] = []
  const marks: TtsMark[] = []
  let samples = 0
  let until = 0
  let started = false
  let finished = false
  let word = -1

  const stop = (): void => {
    live = false
    if (ticker) clearInterval(ticker)
    ticker = null
    gain?.disconnect()
    gain = null
    if (id !== null) void o.invoke('stop', id).catch(() => undefined)
  }

  const tick = (ctx: AudioContext): void => {
    if (!live) return
    const sample = sampleAt(played, ctx.currentTime)
    const range = sample >= 0 ? wordAt(o.text, marks, sample, o.rate) : null
    if (range && range[0] !== word) {
      word = range[0]
      o.onWord?.(range[0], range[1])
    }
    if (finished && ctx.currentTime >= until) {
      stop()
      o.onEnd?.()
    }
  }

  const play = (ctx: AudioContext, audio: Float32Array): void => {
    if (!gain) {
      gain = ctx.createGain()
      gain.connect(ctx.destination)
    }
    const buffer = ctx.createBuffer(1, audio.length, TTS_SAMPLE_RATE)
    buffer.copyToChannel(audio as Float32Array<ArrayBuffer>, 0)
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(gain)
    const at = Math.max(until, ctx.currentTime + 0.03)
    source.start(at)
    played.push({ sample: samples, time: at, length: audio.length })
    samples += audio.length
    until = at + audio.length / TTS_SAMPLE_RATE
  }

  const run = async (): Promise<void> => {
    // Nothing to say (the end of a paragraph resumed at its last word): done at once.
    if (!/[\p{L}\p{N}]/u.test(o.text)) {
      await Promise.resolve()
      if (live) {
        live = false
        o.onEnd?.()
      }
      return
    }
    const start = (await o.invoke('start', o.text, o.voice, o.lang, Math.min(2, Math.max(0.5, o.rate)))) as TtsStart
    if ('unavailable' in start) {
      if (live) o.onUnavailable?.(start)
      live = false
      return
    }
    id = start.id
    if (!live) {
      void o.invoke('stop', start.id).catch(() => undefined)
      return
    }
    const ctx = audioContext()
    ticker = setInterval(() => tick(ctx), 40)
    for (;;) {
      if (!live) return
      if (until - ctx.currentTime > AHEAD_SECONDS) {
        await new Promise((resolve) => setTimeout(resolve, 250))
        continue
      }
      const r = (await o.invoke('read', start.id)) as TtsRead
      if (!live) return
      marks.push(...r.marks)
      if (r.audio.length) {
        play(ctx, r.audio)
        if (!started) {
          started = true
          o.onStart?.(start.voice)
        }
      }
      if (r.error) {
        id = null
        stop()
        o.onError?.(r.error, started)
        return
      }
      if (r.done) {
        id = null
        finished = true
        if (!started) {
          stop()
          o.onEnd?.()
        }
        return
      }
    }
  }
  void run().catch((err: unknown) => {
    if (!live) return
    stop()
    o.onError?.(err instanceof Error ? err.message : String(err), started)
  })
  return stop
}
