/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { TTS_LANGUAGES, type TtsLanguage, type TtsMark, type TtsRead } from '@shared/tts'
import type { DeviceProcess } from '../decisions/device'
import { log } from '../log'
import { TTS_FILES } from './manifest'

// The Atelier voice's helper, main side: starts it on the first read-aloud (helper.ts), keeps what it makes until
// the window reading aloud asks for it, and stops it after a quiet spell. A read-aloud the window stops asking about
// (it closed, it crashed) is dropped after a minute. It also runs each language's speed check (support.ts) there,
// between read-alouds.

/** Starts the helper with each language's folder (null: not downloaded): Electron's utility process in the app, anything with the same shape in tests. */
export type TtsSpawner = (dirs: Record<TtsLanguage, string | null>) => DeviceProcess

export interface TtsDeviceOptions {
  /** Each language's folder, read on each start (null: not downloaded). */
  dirs(): Record<TtsLanguage, string | null>
  /** The threads a language reads with (its speed check's); two by default. */
  threads?(language: TtsLanguage): number
  spawner: TtsSpawner
  idleMs?: number
  /** How long a read waits for something new before it answers with nothing. */
  waitMs?: number
  /** How long a read-aloud nobody reads lives. */
  abandonMs?: number
}

const IDLE_MS = 5 * 60_000
const WAIT_MS = 5_000
const ABANDON_MS = 60_000
/** Crashes in a row before the voice counts as unavailable until Atelier restarts. */
const CRASHES_MAX = 3

interface Job {
  audio: Float32Array[]
  marks: TtsMark[]
  done: boolean
  error: string | null
  /** Samples handed to the window so far. */
  read: number
  touched: number
  wake: (() => void) | null
}

type HelperMessage =
  | { id: number; type: 'mark'; start: number; end: number; from: number; speechEnd?: number }
  | { id: number; type: 'audio'; audio: Float32Array }
  | { id: number; type: 'done' }
  | { id: number; type: 'checked'; speed: number }
  | { id: number; type: 'error'; message: string }

/** A language's folder when its files are all there (its voices are checked when it loads), else null. */
export function ttsDir(dir: string): string | null {
  return TTS_FILES.every((f) => existsSync(join(dir, f))) ? dir : null
}

export class TtsDevice {
  readonly #o: TtsDeviceOptions
  #proc: DeviceProcess | null = null
  #procDirs = ''
  #nextId = 1
  readonly #jobs = new Map<number, Job>()
  readonly #checks = new Map<number, { resolve(speed: number): void; reject(err: Error): void }>()
  #idle: ReturnType<typeof setTimeout> | null = null
  #sweep: ReturnType<typeof setInterval> | null = null
  #crashes = 0

  constructor(options: TtsDeviceOptions) {
    this.#o = options
  }

  /** It hasn't kept crashing. */
  available(): boolean {
    return this.#crashes < CRASHES_MAX
  }

  /** Starts reading `text` in `language` with `voice` (one of that language's) at `rate`; read() gives what it makes. */
  start(text: string, language: TtsLanguage, voice: string, rate: number): number {
    const proc = this.#ensure()
    if (!proc) throw new Error('The Atelier voice is not available.')
    const id = this.#nextId++
    this.#jobs.set(id, { audio: [], marks: [], done: false, error: null, read: 0, touched: Date.now(), wake: null })
    this.#post({ id, speak: { text, language, voice, rate, threads: this.#o.threads?.(language) ?? 2 } })
    this.#touch()
    this.#startSweep()
    return id
  }

  /** What is new since the last read; waits a few seconds when nothing is. An unknown id reads as done. */
  async read(id: number): Promise<TtsRead> {
    const job = this.#jobs.get(id)
    if (!job) return { audio: new Float32Array(0), marks: [], done: true, error: null }
    job.touched = Date.now()
    if (!job.audio.length && !job.marks.length && !job.done) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, this.#o.waitMs ?? WAIT_MS)
        function done(): void {
          clearTimeout(timer)
          resolve()
        }
        job.wake = done
      })
      job.wake = null
    }
    const audio = concat(job.audio.splice(0))
    const marks = job.marks.splice(0)
    job.read += audio.length
    job.touched = Date.now()
    if (job.done) this.#jobs.delete(id)
    else if (audio.length) this.#post({ id, consumed: job.read })
    this.#touch()
    return { audio, marks, done: job.done, error: job.error }
  }

  /**
   * How many times faster than it plays `language` (its files in `dir`) makes speech with `threads`, timed in the
   * helper after what is being read. Fails when the helper can't start or stops.
   */
  check(language: TtsLanguage, dir: string, threads: number): Promise<number> {
    const proc = this.#ensure()
    if (!proc) return Promise.reject(new Error('The Atelier voice is not available.'))
    const id = this.#nextId++
    return new Promise<number>((resolve, reject) => {
      this.#checks.set(id, { resolve, reject })
      this.#post({ id, check: { language, dir, threads } })
      this.#touch()
    })
  }

  stop(id: number): void {
    const job = this.#jobs.get(id)
    if (!job) return
    this.#jobs.delete(id)
    job.wake?.()
    this.#post({ cancel: id })
  }

  /** Stops the helper now (read-alouds end with an error); the next starts it again. Before a language's folder is swapped or removed. */
  restart(): void {
    this.#stop('The Atelier voice was stopped.')
  }

  /** Stops the helper when nothing is being read, and says whether it did (memory is short: resourceSaver.ts). */
  releaseIdle(): boolean {
    if (!this.#proc || this.#busy()) return false
    this.#stop('The Atelier voice was stopped.')
    return true
  }

  dispose(): void {
    this.#stop('Atelier is quitting.')
  }

  #post(message: unknown): void {
    try {
      this.#proc?.postMessage(message)
    } catch {
      // Gone: its exit ends the read-alouds.
    }
  }

  #ensure(): DeviceProcess | null {
    const dirs = this.#o.dirs()
    const key = JSON.stringify(dirs)
    // A language was downloaded or removed since the helper started: a new one picks that up, once nothing is being read.
    if (this.#proc && key !== this.#procDirs && !this.#busy()) this.#stop('The Atelier voice was restarted.')
    if (this.#proc) return this.#proc
    if (this.#crashes >= CRASHES_MAX || TTS_LANGUAGES.every((l) => !dirs[l])) return null
    let proc: DeviceProcess
    try {
      proc = this.#o.spawner(dirs)
    } catch (err) {
      log.warn('tts', 'Could not start the Atelier voice', { error: err instanceof Error ? err.message : String(err) })
      this.#crashes = CRASHES_MAX
      return null
    }
    this.#proc = proc
    this.#procDirs = key
    proc.on('message', (message) => this.#read(message))
    proc.once('exit', () => {
      if (this.#proc !== proc) return
      this.#proc = null
      const reading = [...this.#jobs.values()].some((j) => !j.done)
      if (reading) this.#crashes++
      this.#fail('The Atelier voice stopped.')
    })
    return proc
  }

  #read(message: unknown): void {
    const m = message as HelperMessage
    if (!m || typeof m !== 'object' || typeof m.id !== 'number') return
    const check = this.#checks.get(m.id)
    if (check) {
      this.#checks.delete(m.id)
      if (m.type === 'checked' && typeof m.speed === 'number' && Number.isFinite(m.speed)) check.resolve(m.speed)
      else check.reject(new Error(m.type === 'error' ? m.message : 'The speed check gave no answer.'))
      return
    }
    const job = this.#jobs.get(m.id)
    if (!job) return
    if (m.type === 'audio') {
      if (m.audio instanceof Float32Array) job.audio.push(m.audio)
      else if (ArrayBuffer.isView(m.audio)) job.audio.push(new Float32Array((m.audio as ArrayBufferView).buffer.slice(0)))
    } else if (m.type === 'mark') job.marks.push({ start: m.start, end: m.end, from: m.from, speechEnd: typeof m.speechEnd === 'number' ? m.speechEnd : null })
    else if (m.type === 'done') {
      job.done = true
      this.#crashes = 0
    } else if (m.type === 'error') {
      job.done = true
      job.error = m.message
    }
    job.wake?.()
  }

  #fail(error: string): void {
    for (const check of this.#checks.values()) check.reject(new Error(error))
    this.#checks.clear()
    for (const job of this.#jobs.values()) {
      if (job.done) continue
      job.done = true
      job.error = error
      job.wake?.()
    }
  }

  /** Read-alouds nobody has asked about for a minute are stopped. */
  #startSweep(): void {
    if (this.#sweep) return
    this.#sweep = setInterval(() => {
      const old = Date.now() - (this.#o.abandonMs ?? ABANDON_MS)
      for (const [id, job] of this.#jobs) if (job.touched < old) this.stop(id)
      if (this.#jobs.size === 0 && this.#sweep) {
        clearInterval(this.#sweep)
        this.#sweep = null
      }
    }, 10_000)
    this.#sweep.unref?.()
  }

  #touch(): void {
    if (this.#idle) clearTimeout(this.#idle)
    this.#idle = setTimeout(() => {
      if (!this.#busy()) this.#stop(null)
      else this.#touch()
    }, this.#o.idleMs ?? IDLE_MS)
    this.#idle.unref?.()
  }

  /** Something is being read or checked. */
  #busy(): boolean {
    return this.#jobs.size > 0 || this.#checks.size > 0
  }

  #stop(error: string | null): void {
    if (this.#idle) clearTimeout(this.#idle)
    this.#idle = null
    const proc = this.#proc
    this.#proc = null
    if (error) this.#fail(error)
    try {
      proc?.kill()
    } catch {
      // Already gone.
    }
  }
}

function concat(parts: Float32Array[]): Float32Array {
  if (parts.length === 1) return parts[0] as Float32Array
  const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}
