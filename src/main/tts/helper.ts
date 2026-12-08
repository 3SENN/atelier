/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The Atelier voice's utility process (out/main/ttsHelper.js, started by device.ts with each language's folder as
// an argument, '' where a language isn't downloaded). Messages in: { id, speak: { text, language, voice, rate,
// threads } }, { cancel: id }, { id, consumed } as the audio is read, and { id, check: { language, dir, threads } }.
// Messages out, per id: a mark when a piece of the text starts, its audio as it is made, a mark when the piece ends,
// then done or error; for a check, checked with its speed, or error. Read-alouds and checks run one at a time, in
// order; each read-aloud stays at most half a minute ahead of what has been read, so a long reply never fills memory.
import { defaultTtsVoice, TTS_LANGUAGES, TTS_SAMPLES, type TtsLanguage } from '@shared/tts'
import { VoiceEngine } from './engine'
import { Stretch } from './stretch'

const dirs = Object.fromEntries(TTS_LANGUAGES.map((l, i) => [l, process.argv[2 + i] || null])) as Record<TtsLanguage, string | null>
/** How far ahead of what has been read the audio may get, in seconds. */
const AHEAD_SECONDS = 30
/** Two sentences of the kind an article has, timed in a speed check (after the sample, which warms the voice up). */
const CHECK_TEXT: Record<TtsLanguage, string> = {
  en: 'Reading a long article aloud takes a steady voice. This short passage checks that your computer can keep up with it, one sentence after another.',
  nl: 'Een lang artikel voorlezen vraagt om een rustige stem. Met deze korte tekst kijken we of je computer dat kan bijhouden, de ene zin na de andere.',
}
/** A timed run that takes longer than this stops there: it already shows the computer is too slow. */
const CHECK_RUN_MS = 20_000

interface Job {
  id: number
  text: string
  language: TtsLanguage
  voice: string
  rate: number
  cancelled: boolean
  /** Samples made and samples read so far (of the stretched audio). */
  made: number
  consumed: number
  /** Called when more has been read, while the job waits. */
  wake: (() => void) | null
  /** The threads the language reads with (its speed check's). */
  threads: number
}

interface Check {
  id: number
  check: { language: TtsLanguage; dir: string; threads: number }
}

/** Each language's voice, loaded with a number of threads: another number loads it again. */
const engines = new Map<TtsLanguage, { threads: number; loading: Promise<VoiceEngine> }>()
const queue: Array<Job | Check> = []
const jobs = new Map<number, Job>()
let running = false

function post(message: unknown): void {
  process.parentPort.postMessage(message)
}

async function engine(language: TtsLanguage, threads: number): Promise<VoiceEngine> {
  const dir = dirs[language]
  if (!dir) throw new Error(`The ${language} voice is not installed`)
  const loaded = engines.get(language)
  if (loaded?.threads === threads) return loaded.loading
  await drop(language)
  const loading = VoiceEngine.load(dir, { threads })
  loading.catch(() => engines.delete(language))
  engines.set(language, { threads, loading })
  return loading
}

/** Lets go of a language's voice, so two never take memory at once. */
async function drop(language: TtsLanguage): Promise<void> {
  const loaded = engines.get(language)
  engines.delete(language)
  if (loaded) await loaded.loading.then((voice) => voice.release()).catch(() => undefined)
}

process.parentPort.on('message', (event) => {
  const data = (event.data ?? {}) as {
    id?: number
    cancel?: number
    consumed?: number
    speak?: { text?: unknown; language?: unknown; voice?: unknown; rate?: unknown; threads?: unknown }
    check?: { language?: unknown; dir?: unknown; threads?: unknown }
  }
  if (typeof data.cancel === 'number') {
    const job = jobs.get(data.cancel)
    if (job) {
      job.cancelled = true
      job.wake?.()
    }
    return
  }
  if (typeof data.id !== 'number') return
  if (typeof data.consumed === 'number') {
    const job = jobs.get(data.id)
    if (job) {
      job.consumed = Math.max(job.consumed, data.consumed)
      job.wake?.()
    }
    return
  }
  const c = data.check
  if (c) {
    if (!TTS_LANGUAGES.includes(c.language as TtsLanguage) || typeof c.dir !== 'string' || !c.dir) {
      post({ id: data.id, type: 'error', message: 'bad request: a check needs a language and its folder' })
      return
    }
    queue.push({ id: data.id, check: { language: c.language as TtsLanguage, dir: c.dir, threads: threadsOf(c.threads) } })
    void next()
    return
  }
  const s = data.speak
  if (!s || typeof s.text !== 'string' || typeof s.voice !== 'string' || !TTS_LANGUAGES.includes(s.language as TtsLanguage)) {
    post({ id: data.id, type: 'error', message: 'bad request: a read-aloud needs text, a language and a voice' })
    return
  }
  const rate = typeof s.rate === 'number' && Number.isFinite(s.rate) ? Math.min(2, Math.max(0.5, s.rate)) : 1
  const job: Job = { id: data.id, text: s.text, language: s.language as TtsLanguage, voice: s.voice, rate, cancelled: false, made: 0, consumed: 0, wake: null, threads: threadsOf(s.threads) }
  jobs.set(job.id, job)
  queue.push(job)
  void next()
})

/** Two by default: several times faster than speech, and the rest of the processor stays with the browser. */
function threadsOf(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) ? Math.min(8, Math.max(1, value)) : 2
}

async function next(): Promise<void> {
  if (running) return
  running = true
  try {
    for (let item = queue.shift(); item; item = queue.shift()) {
      if ('check' in item) {
        try {
          post({ id: item.id, type: 'checked', speed: await measure(item.check) })
        } catch (err) {
          post({ id: item.id, type: 'error', message: err instanceof Error ? err.message : String(err) })
        }
        continue
      }
      const job = item
      try {
        await run(job)
        post({ id: job.id, type: 'done' })
      } catch (err) {
        post({ id: job.id, type: 'error', message: err instanceof Error ? err.message : String(err) })
      } finally {
        jobs.delete(job.id)
      }
    }
  } finally {
    running = false
  }
}

async function run(job: Job): Promise<void> {
  if (job.cancelled) return
  const voice = await engine(job.language, job.threads)
  if (!voice.hasVoice(job.voice)) throw new Error(`The ${job.language} voice has no ${job.voice}`)
  const ahead = AHEAD_SECONDS * voice.sampleRate
  const send = (audio: Float32Array): void => {
    if (!audio.length || job.cancelled) return
    job.made += audio.length
    post({ id: job.id, type: 'audio', audio })
  }
  for (const piece of voice.pieces(job.text)) {
    // Far enough ahead: wait until more has been read (or the read-aloud stops).
    while (!job.cancelled && job.made - job.consumed > ahead) await new Promise<void>((wake) => (job.wake = wake))
    job.wake = null
    if (job.cancelled) return
    const from = job.made
    post({ id: job.id, type: 'mark', start: piece.start, end: piece.end, from })
    const before = job.made
    // A stretch per piece: each is stretched whole, and its end is final before the next begins.
    const stretch = new Stretch(job.rate, voice.sampleRate)
    const made = await voice.speak(job.text, piece, job.voice, (audio) => send(stretch.push(audio)), () => job.cancelled)
    if (job.cancelled) return
    send(stretch.flush())
    const speechEnd = before + Math.round(made.speechSamples / job.rate)
    post({ id: job.id, type: 'mark', start: piece.start, end: piece.end, from, speechEnd: Math.min(speechEnd, job.made) })
  }
}

/**
 * How many times faster than it plays the language makes speech with these threads: the sample once to warm it up,
 * then the best of two timed runs of CHECK_TEXT. Loaded on its own, from the folder given (the language may have
 * just been downloaded), after the language's loaded voice is let go.
 */
async function measure({ language, dir, threads }: Check['check']): Promise<number> {
  await drop(language)
  const voice = await VoiceEngine.load(dir, { threads })
  try {
    const id = defaultTtsVoice(language).id
    await timed(voice, TTS_SAMPLES[language], id)
    let best = 0
    for (let run = 0; run < 2; run++) best = Math.max(best, await timed(voice, CHECK_TEXT[language], id))
    return best
  } finally {
    await voice.release()
  }
}

/** Reads `text` without playing it: seconds of speech per second taken. */
async function timed(voice: VoiceEngine, text: string, id: string): Promise<number> {
  const started = performance.now()
  const over = (): boolean => performance.now() - started > CHECK_RUN_MS
  let samples = 0
  for (const piece of voice.pieces(text)) {
    await voice.speak(text, piece, id, (audio) => (samples += audio.length), over)
    if (over()) break
  }
  const seconds = (performance.now() - started) / 1000
  return seconds > 0 ? samples / voice.sampleRate / seconds : 0
}
