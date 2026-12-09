/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { SPEECH_HELPER_NO_START, SpeechError, type HelperCommand, type HelperLine } from '@shared/speech'
import { encodeCommand, helperVersionOk, parseHelperLine } from './protocol'

// Runs the native atelier-speech helper (protocol v2) and turns its JSON
// lines into parsed events. The helper starts on first use with a version
// handshake: an old binary is reported as outdated and never used. A helper
// that dies is started again on the spot the first time; one that keeps
// dying waits longer each time (1 s, 5 s, 30 s) until it has run for a
// minute. Ending its stdin makes it stop cleanly.

/** How long the first helper of a run has to answer `hello`: a new binary after an update, or a busy Mac, starts slowly. */
const FIRST_HANDSHAKE_MS = 15_000
/** After the first crash a helper restarts at once; each further one waits longer. */
const RESTART_DELAYS_MS: readonly number[] = [0, 1_000, 5_000, 30_000]
/** A helper that ran this long before it died counts as healthy: the next crash restarts it at once again. */
const HEALTHY_AFTER_MS = 60_000

/** What a request's timeout says unless the caller words it. */
export const HELPER_NO_ANSWER = 'The speech helper did not answer.'
/** The handshake's own timeout. */
export const HELPER_NO_START = SPEECH_HELPER_NO_START
/** Open requests of a helper that was restarted on purpose. */
export const HELPER_RESTARTED = 'The speech helper restarted.'
/** Requests made after the app shut the helper down (quitting). */
export const HELPER_SHUT_DOWN = 'The speech helper has shut down.'

/** Why Atelier ended a helper itself: a restart, the app quitting, an old binary, or no answer to `hello`. */
export type RetireReason = 'restart' | 'shutdown' | 'outdated' | 'no-answer'

/** One helper line as a v2 line, or null (kept under its original name). */
export const parseSpeechLine = parseHelperLine

/** Splits a byte stream into complete lines, keeping the unfinished tail. */
export class LineSplitter {
  #rest = ''

  push(chunk: string): string[] {
    const lines = (this.#rest + chunk).split('\n')
    this.#rest = lines.pop() ?? ''
    return lines.map((l) => l.trim()).filter(Boolean)
  }
}

/** Where the helper lives: next to the app when packaged, in the build folder in development. */
export function speechHelperPath(opts: { platform: NodeJS.Platform; packaged: boolean; resourcesPath: string; appPath: string }): string | null {
  // Native/speech-win; built in CI on Windows only
  if (opts.platform === 'win32') return opts.packaged ? join(opts.resourcesPath, 'atelier-speech.exe') : join(opts.appPath, 'native', 'speech-win', 'build', 'atelier-speech.exe')
  if (opts.platform !== 'darwin') return null
  return opts.packaged ? join(opts.resourcesPath, 'atelier-speech') : join(opts.appPath, 'native', 'speech', 'build', 'atelier-speech')
}

/** The parts of a child process the link uses, so tests can fake it. */
export interface HelperProcess {
  stdin: Writable
  stdout: Readable
  kill(): boolean
  once(event: 'exit', listener: (code: number | null) => void): unknown
  once(event: 'error', listener: (error: Error) => void): unknown
}

export type SpawnHelper = (path: string) => HelperProcess

/**
 * The ONNX Runtime the Windows helper's on-device engine loads (native/speech-win/NativeRuntime.cs): onnxruntime-node's,
 * which Atelier already ships for its on-device decision model, so the app carries one copy, not two. Packaged, it is
 * read from app.asar.unpacked, since a process outside Electron can't open the archive. Null when it isn't here: the
 * helper then offers no on-device engine. Looked up when the helper starts, not before.
 */
export function helperOnnxRuntime(
  arch: string = process.arch,
  resolve: (id: string) => string = createRequire(__filename).resolve,
  exists: (path: string) => boolean = existsSync,
): string | null {
  try {
    const dir = dirname(resolve('onnxruntime-node/package.json')).replace(/([\\/])app\.asar(?=[\\/])/, '$1app.asar.unpacked')
    const dll = join(dir, 'bin', 'napi-v6', 'win32', arch, 'onnxruntime.dll')
    return exists(dll) ? dll : null
  } catch {
    return null
  }
}

/** The helper's environment: Atelier's own plus, on Windows, ATELIER_ONNXRUNTIME (never one inherited from outside). */
export function helperEnv(platform: NodeJS.Platform, env: NodeJS.ProcessEnv = process.env, runtime: () => string | null = helperOnnxRuntime): NodeJS.ProcessEnv {
  if (platform !== 'win32') return env
  const { ATELIER_ONNXRUNTIME: _inherited, ...rest } = env
  const dll = runtime()
  return dll ? { ...rest, ATELIER_ONNXRUNTIME: dll } : rest
}

// windowsHide: atelier-speech.exe is a console program, which would otherwise open a window of its own.
export const spawnHelper: SpawnHelper = (path) =>
  spawn(path, [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env: helperEnv(process.platform) })

export type LinkState = 'idle' | 'starting' | 'ready' | 'missing' | 'outdated'

export interface HelperLinkOptions {
  /** The binary; null or a missing file makes the link 'missing'. */
  path: string | null
  spawn?: SpawnHelper
  /** Skips the file check (the fake helper has no file). */
  assumeExists?: boolean
  /** How long the helper has to answer `hello`. */
  handshakeMs?: number
  /** The same for the first helper of this run (15 s by default; `handshakeMs` when only that is given). */
  firstHandshakeMs?: number
  /** After a failed start, how long before trying again. */
  retryAfterMs?: number
  /** After the 1st, 2nd, 3rd… crash in a row, how long before the helper starts again (the last repeats). */
  restartDelaysMs?: readonly number[]
  /** A helper that ran this long before it died resets the crash count. */
  healthyAfterMs?: number
  now?: () => number
}

interface Waiter {
  pick(line: HelperLine): boolean
  resolve(line: HelperLine): void
  reject(error: Error): void
  timer: NodeJS.Timeout
}

export class HelperLink extends EventEmitter<{
  line: [HelperLine]
  /** The running helper ended by itself (a crash, or a request Atelier made without detaching it). */
  exit: [code: number | null, expected: boolean]
  /** A helper Atelier ended itself (restart, quit, outdated, no answer) has exited; it no longer counts as running. */
  retired: [code: number | null, reason: RetireReason]
  state: [LinkState]
}> {
  readonly #path: string | null
  readonly #spawn: SpawnHelper
  readonly #handshakeMs: number
  readonly #firstHandshakeMs: number
  readonly #retryAfterMs: number
  readonly #restartDelaysMs: readonly number[]
  readonly #healthyAfterMs: number
  readonly #now: () => number
  #child: HelperProcess | null = null
  #state: LinkState
  #starting: Promise<void> | null = null
  #failedUntil = 0
  #waiters = new Set<Waiter>()
  #disposed = false
  /** Whether the last exit was one we asked for. */
  #ending = false
  /** What the running helper added to v2 (`ready`'s features); empty until it answered. */
  #features: ReadonlySet<string> = new Set()
  /** Helpers started in this run: the first gets longer for its handshake. */
  #spawns = 0
  /** Helpers Atelier ended itself, until their exit is reported (as `retired`). */
  readonly #retiring = new Map<HelperProcess, RetireReason>()
  /** Crashes in a row since the helper last ran for a minute. */
  #crashes = 0
  /** When the running helper answered its handshake. */
  #readyAt = 0
  /** A crash's delayed restart: until it runs, ensure() waits for it rather than start a helper that keeps dying. */
  #restartPending: Promise<void> | null = null
  #restartTimer: NodeJS.Timeout | null = null
  #restartNow: (() => void) | null = null

  constructor(options: HelperLinkOptions) {
    super()
    this.#path = options.path && (options.assumeExists || existsSync(options.path)) ? options.path : null
    this.#spawn = options.spawn ?? spawnHelper
    this.#handshakeMs = options.handshakeMs ?? 5_000
    this.#firstHandshakeMs = options.firstHandshakeMs ?? options.handshakeMs ?? FIRST_HANDSHAKE_MS
    this.#retryAfterMs = options.retryAfterMs ?? 5_000
    this.#restartDelaysMs = options.restartDelaysMs?.length ? options.restartDelaysMs : RESTART_DELAYS_MS
    this.#healthyAfterMs = options.healthyAfterMs ?? HEALTHY_AFTER_MS
    this.#now = options.now ?? Date.now
    this.#state = this.#path ? 'idle' : 'missing'
  }

  get state(): LinkState {
    return this.#state
  }

  /** Whether a helper process is up and answered the handshake. */
  get running(): boolean {
    return this.#state === 'ready' && this.#child !== null
  }

  /** What the helper can do besides v2 ('local-asr', 'diarize', 'cancel'), as its last `ready` said. */
  get features(): ReadonlySet<string> {
    return this.#features
  }

  /** Requests still waiting for the helper's answer (the handshake included): a restart now would cut them off. */
  get openRequests(): number {
    return this.#waiters.size
  }

  /** Whether dispose() ran (the app is quitting). */
  get disposed(): boolean {
    return this.#disposed
  }

  /** Starts the helper if needed. Rejects SpeechError('helper-missing' | 'helper-outdated' | 'helper-failed'). */
  ensure(): Promise<void> {
    if (this.#disposed) return Promise.reject(new SpeechError('helper-failed', HELPER_SHUT_DOWN))
    if (this.#state === 'missing') return Promise.reject(new SpeechError('helper-missing', 'The speech helper is not installed.'))
    if (this.#state === 'outdated') return Promise.reject(new SpeechError('helper-outdated', 'The speech helper is out of date.'))
    if (this.running) return Promise.resolve()
    if (this.#starting) return this.#starting
    if (this.#restartPending) return this.#restartPending
    if (this.#now() < this.#failedUntil) return Promise.reject(new SpeechError('helper-failed', 'The speech helper failed to start.'))
    this.#starting = this.#start().finally(() => {
      this.#starting = null
    })
    return this.#starting
  }

  /** Writes one command; the helper must be running. */
  send(cmd: HelperCommand): void {
    if (!this.#child) throw new SpeechError('helper-failed', 'The speech helper is not running.')
    this.#child.stdin.write(encodeCommand(cmd))
  }

  /** Starts the helper if needed, sends `cmd` and resolves with the first line `pick` accepts. */
  async request<T extends HelperLine>(cmd: HelperCommand, pick: (line: HelperLine) => line is T, timeoutMs: number): Promise<T> {
    await this.ensure()
    const reply = this.waitFor(pick, timeoutMs)
    this.send(cmd)
    return reply
  }

  /** Resolves with the next line `pick` accepts; rejects on timeout (with `timeoutMessage`) or when the helper exits. */
  waitFor<T extends HelperLine>(pick: (line: HelperLine) => line is T, timeoutMs: number, timeoutMessage: string = HELPER_NO_ANSWER): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const waiter: Waiter = {
        pick,
        resolve: (line) => resolve(line as T),
        reject,
        timer: setTimeout(() => {
          this.#waiters.delete(waiter)
          reject(new SpeechError('helper-failed', timeoutMessage))
        }, timeoutMs),
      }
      waiter.timer.unref?.()
      this.#waiters.add(waiter)
    })
  }

  /**
   * Ends the running helper; the next ensure() starts a fresh one (macOS reads some grants only at launch).
   * Its open requests fail at once: the new helper never heard them.
   */
  recycle(): void {
    this.#retireCurrent('restart', HELPER_RESTARTED)
  }

  dispose(): void {
    this.#disposed = true
    // A restart still waiting runs now, and finds the link shut down: whoever waits for it hears so.
    this.#restartNow?.()
    this.#retireCurrent('shutdown', HELPER_SHUT_DOWN)
  }

  #retireCurrent(reason: RetireReason, message: string): void {
    const child = this.#child
    if (!child) return
    this.#ending = true
    this.#retire(child, reason)
    this.#rejectWaiters(message)
    child.stdin.end()
    setTimeout(() => child.kill(), 2_000).unref()
  }

  async #start(): Promise<void> {
    const path = this.#path
    if (!path) throw new SpeechError('helper-missing', 'The speech helper is not installed.')
    this.#setState('starting')
    const handshakeMs = this.#spawns++ === 0 ? this.#firstHandshakeMs : this.#handshakeMs
    let child: HelperProcess
    try {
      child = this.#spawn(path)
    } catch {
      this.#fail()
      throw new SpeechError('helper-failed', 'The speech helper could not be started.')
    }
    this.#attach(child)
    try {
      const ready = await this.waitFor((l): l is Extract<HelperLine, { type: 'ready' }> => l.type === 'ready', handshakeMs, HELPER_NO_START).catch((err: unknown) => {
        throw err instanceof SpeechError ? err : new SpeechError('helper-failed', String(err))
      })
      // A v1 helper also says `ready` (at launch, with no version): never use it.
      if (!helperVersionOk(ready.version)) {
        this.#ending = true
        this.#retire(child, 'outdated')
        child.stdin.end()
        child.kill()
        this.#setState('outdated')
        throw new SpeechError('helper-outdated', 'The speech helper is out of date.')
      }
      this.#features = new Set(ready.features ?? [])
      this.#readyAt = this.#now()
      this.#setState('ready')
    } catch (err) {
      // Restarted or shut down while it said hello: that was asked for, not a failed start.
      const retired = this.#retiring.has(child)
      if (this.#state !== 'outdated' && !retired) {
        // Still attached: it never answered. Gone already: it died during the handshake.
        this.#retire(child, 'no-answer')
        child.kill()
        this.#fail()
      } else if (retired && this.#state === 'starting') this.#setState('idle')
      throw err
    }
  }

  #attach(child: HelperProcess): void {
    this.#child = child
    this.#ending = false
    const lines = new LineSplitter()
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      if (this.#child !== child) return
      for (const raw of lines.push(chunk)) {
        const line = parseHelperLine(raw)
        if (line) this.#deliver(line)
      }
    })
    // A broken pipe surfaces as the exit below.
    child.stdin.on('error', () => {})
    child.once('error', () => {
      if (this.#child === child) this.#lost(child, null)
    })
    child.once('exit', (code) => {
      if (this.#child === child) return this.#lost(child, code)
      // One Atelier ended itself: reported as such, never as a crash.
      const reason = this.#retiring.get(child)
      if (!reason) return
      this.#retiring.delete(child)
      this.emit('retired', code, reason)
    })
    try {
      child.stdin.write(encodeCommand({ cmd: 'hello' }))
    } catch {
      // The exit or error above reports it.
    }
  }

  /** Lets go of `child` on purpose; its exit is reported as `retired` with `reason`. */
  #retire(child: HelperProcess, reason: RetireReason): void {
    if (this.#child !== child) return
    this.#retiring.set(child, reason)
    this.#detach(child)
  }

  #detach(child: HelperProcess): void {
    if (this.#child !== child) return
    this.#child = null
    if (this.#state === 'ready' || this.#state === 'starting') this.#setState('idle')
  }

  #rejectWaiters(message: string): void {
    for (const waiter of [...this.#waiters]) {
      clearTimeout(waiter.timer)
      this.#waiters.delete(waiter)
      waiter.reject(new SpeechError('helper-failed', message))
    }
  }

  #lost(child: HelperProcess, code: number | null): void {
    const expected = this.#ending
    const wasReady = this.#state === 'ready'
    this.#detach(child)
    this.#rejectWaiters('The speech helper stopped.')
    this.emit('exit', code, expected)
    // One that died during its handshake is the failed start's to handle (#start).
    if (expected || this.#disposed || !wasReady || this.#state !== 'idle' || this.#starting) return
    // A crash restarts at once the first time; one that keeps crashing waits longer each time.
    const now = this.#now()
    if (now - this.#readyAt >= this.#healthyAfterMs) this.#crashes = 0
    const delays = this.#restartDelaysMs
    const delay = delays[Math.min(this.#crashes, delays.length - 1)] ?? 0
    this.#crashes++
    if (delay <= 0) {
      void this.ensure().catch(() => undefined)
      return
    }
    const waited = new Promise<void>((resolve) => {
      this.#restartNow = resolve
      this.#restartTimer = setTimeout(resolve, delay)
      this.#restartTimer.unref?.()
    })
    this.#restartPending = waited.then(() => {
      if (this.#restartTimer) clearTimeout(this.#restartTimer)
      this.#restartTimer = null
      this.#restartNow = null
      this.#restartPending = null
      return this.ensure()
    })
    void this.#restartPending.catch(() => undefined)
  }

  #deliver(line: HelperLine): void {
    for (const waiter of [...this.#waiters]) {
      if (!waiter.pick(line)) continue
      clearTimeout(waiter.timer)
      this.#waiters.delete(waiter)
      waiter.resolve(line)
    }
    this.emit('line', line)
  }

  #fail(): void {
    this.#failedUntil = this.#now() + this.#retryAfterMs
    if (this.#state === 'starting') this.#setState('idle')
  }

  #setState(state: LinkState): void {
    if (state === this.#state) return
    this.#state = state
    this.emit('state', state)
  }
}
