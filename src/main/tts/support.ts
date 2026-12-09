/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { TTS_LANGUAGES, type TtsLanguage, type TtsUnsupported } from '@shared/tts'
import { mainT } from '../i18n/mainT'
import { log } from '../log'

// Which computers get the Atelier voice (ST-16a). Before anything is offered for download: whether this computer can
// run it at all (ttsSupport). After a language is downloaded: whether this computer makes its speech fast enough to
// read without pauses (TtsChecker); a language that isn't goes again, and the system voice reads it.

/** Memory the voice needs, in GB: a language takes 200 to 350 MB beside the browser. */
export const TTS_MEMORY_NEED = 4
/** Processor threads it needs: it reads with two, and the browser keeps the rest. */
export const TTS_THREADS_NEED = 4
/**
 * How many times faster than it plays a computer must make speech. The reader reads at up to twice the speed, and
 * the browser, other apps and battery saving take their share while it does.
 */
export const TTS_SPEED_NEED = 3

export interface TtsHost {
  platform: string
  arch: string
  /** ONNX Runtime has a build for this platform and processor (onnxRuntimeHere). */
  runtime: boolean
  /** Atelier runs translated, as the Intel version on an Arm processor (app.runningUnderARM64Translation). */
  translated: boolean
  /** Bytes of memory (os.totalmem). */
  memory: number
  /** Processor threads (os.availableParallelism). */
  threads: number
}

/** Why this computer can't run the Atelier voice, or null when it can (its speed is checked per language later). */
export function ttsSupport(host: TtsHost): TtsUnsupported | null {
  if (!host.runtime) {
    if (host.platform === 'darwin' && host.arch === 'x64') return { reason: host.translated ? 'mac-rosetta' : 'mac-intel' }
    return { reason: 'processor', arch: host.arch }
  }
  // A "4 GB" computer reports a little less: what the firmware and graphics keep.
  const gigabytes = host.memory / 2 ** 30
  if (gigabytes < TTS_MEMORY_NEED - 0.5) return { reason: 'memory', have: Math.max(1, Math.round(gigabytes)), need: TTS_MEMORY_NEED }
  if (host.threads < TTS_THREADS_NEED) return { reason: 'threads', have: host.threads, need: TTS_THREADS_NEED }
  return null
}

/** The thread counts a speed check tries, fewest first: two, then up to half the processor's threads (four at most). */
export function ttsThreadLadder(threads: number): number[] {
  const most = Math.max(2, Math.min(4, Math.floor(threads / 2)))
  return most > 2 ? [2, most] : [2]
}

/** What tells one computer from another: a data folder moved to another computer has its languages checked again. */
export function ttsMachine(): string {
  return [process.platform, process.arch, os.availableParallelism(), os.cpus()[0]?.model.trim() ?? ''].join('|')
}

/** A language's check on this computer: fast enough or not, how fast (times real time) and with how many threads. */
export interface TtsVerdict {
  ok: boolean
  speed: number
  threads: number
}

interface ChecksFile {
  machine: string
  version: string
  languages: Partial<Record<TtsLanguage, TtsVerdict>>
}

export interface TtsCheckerOptions {
  /** Where the verdicts are kept (the data folder's voice-checks.json). */
  file: string
  /** This computer (ttsMachine): verdicts of another are dropped. */
  machine: string
  /** The voices' version: a new one is checked again. */
  version: string
  /** This computer's processor threads, for the counts to try. */
  threads: number
  /** How many times faster than it plays `language` made speech with `threads` (the helper's check). */
  measure(language: TtsLanguage, threads: number): Promise<number>
  /** A language too slow for this computer: its download goes. */
  onSlow(language: TtsLanguage, verdict: TtsVerdict): void
}

/**
 * The speed check of each downloaded language. It tries two threads, then more where the processor has them to
 * spare, and keeps the fewest that are fast enough. The verdicts last until the computer or the voices change; one
 * that failed to measure (the helper stopped) leaves none, and the language is checked again at the next start.
 */
export class TtsChecker {
  readonly #o: TtsCheckerOptions
  readonly #file: ChecksFile
  readonly #running = new Map<TtsLanguage, Promise<TtsVerdict | null>>()

  constructor(options: TtsCheckerOptions) {
    this.#o = options
    this.#file = { machine: options.machine, version: options.version, languages: {} }
    try {
      const saved = JSON.parse(readFileSync(options.file, 'utf8')) as Partial<ChecksFile>
      if (saved.machine === options.machine && saved.version === options.version && saved.languages && typeof saved.languages === 'object') {
        for (const l of TTS_LANGUAGES) {
          const v = saved.languages[l]
          if (v && typeof v.ok === 'boolean' && typeof v.speed === 'number' && typeof v.threads === 'number') this.#file.languages[l] = { ok: v.ok, speed: v.speed, threads: v.threads }
        }
      }
    } catch {
      // None yet, or unreadable: every language is checked again.
    }
  }

  verdict(language: TtsLanguage): TtsVerdict | null {
    return this.#file.languages[language] ?? null
  }

  checking(language: TtsLanguage): boolean {
    return this.#running.has(language)
  }

  /** The threads `language` reads with: the check's, else two. */
  threads(language: TtsLanguage): number {
    const v = this.verdict(language)
    return v?.ok ? v.threads : 2
  }

  /** Drops `language`'s verdict, before it is downloaded again. */
  forget(language: TtsLanguage): void {
    if (!(language in this.#file.languages)) return
    delete this.#file.languages[language]
    this.#save()
  }

  /** Checks `language` (once at a time) and says how it did; null when it couldn't be measured. */
  check(language: TtsLanguage): Promise<TtsVerdict | null> {
    let running = this.#running.get(language)
    if (!running) {
      running = this.#run(language).finally(() => this.#running.delete(language))
      this.#running.set(language, running)
    }
    return running
  }

  async #run(language: TtsLanguage): Promise<TtsVerdict | null> {
    let best = { speed: 0, threads: 2 }
    try {
      for (const threads of ttsThreadLadder(this.#o.threads)) {
        const speed = await this.#o.measure(language, threads)
        if (speed > best.speed) best = { speed, threads }
        if (speed >= TTS_SPEED_NEED) break
      }
    } catch (err) {
      log.warn('tts', 'The Atelier voice could not be checked', { language, error: err instanceof Error ? err.message : String(err) })
      return null
    }
    // Rounded down, so a computer just short of the need never reads as having it.
    const verdict: TtsVerdict = { ok: best.speed >= TTS_SPEED_NEED, speed: Math.floor(best.speed * 10) / 10, threads: best.threads }
    this.#file.languages[language] = verdict
    this.#save()
    log.info('tts', 'Atelier voice checked', { language, ...verdict })
    if (!verdict.ok) this.#o.onSlow(language, verdict)
    return verdict
  }

  /** Reset Atelier: every verdict goes, with the file, and each language is checked again after its next download. */
  clear(): void {
    for (const l of TTS_LANGUAGES) delete this.#file.languages[l]
    rmSync(this.#o.file, { force: true })
  }

  #save(): void {
    try {
      writeFileSync(this.#o.file, JSON.stringify(this.#file))
    } catch (err) {
      log.warn('tts', 'The Atelier voice checks could not be saved', { error: err instanceof Error ? err.message : String(err) })
    }
  }
}

/**
 * What a failed download of the Atelier voice says in Settings, in the app's language. The installer it shares with
 * the decision models words its failures in English (a full disk, a checksum, a server's answer, else a dropped
 * connection); those words go to the log.
 */
export function ttsDownloadError(raw: string): string {
  const disk = /disk space \((\d+) MB needed\)/.exec(raw)
  if (disk) return mainT('tts.error.disk', { size: Number(disk[1]) })
  if (/checksum/.test(raw)) return mainT('tts.error.checksum')
  const http = /HTTP (\d{3})/.exec(raw)
  if (http) return mainT('tts.error.http', { status: Number(http[1]) })
  return mainT('tts.error.interrupted')
}
