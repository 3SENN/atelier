/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import {
  SPEECH_START_TIMEOUT,
  SessionClock,
  SpeechError,
  clampSensitivity,
  localEngineHears,
  normalizeLocaleId,
  parseVocabulary,
  resolveLocale,
  resolveMic,
  secondLocale,
  type AudioInputDevice,
  type HelperLine,
  type PermissionKind,
  type LocalModelPaths,
  type SpeakerTurn,
  type SpeechAssets,
  type SpeechBeginOptions,
  type SpeechBroker,
  type SpeechLocale,
  type SpeechLocaleList,
  type SpeechMode,
  type SpeechPermissions,
  type SpeechPurpose,
  type SpeechSession,
  type SpeechSessionEvent,
  type SpeechStatus,
  type SpeechStopResult,
  type TranscriptionSettings,
} from '@shared/speech'
import { mainT } from '../i18n/mainT'
import { log } from '../log'
import { HELPER_SHUT_DOWN, type HelperLink } from './helper'
import type { ModelManager } from './models'
import { lineSession } from './protocol'
import { BilingualMerger } from './bilingual'

// The SpeechBroker: the one helper has one session at a time, and every
// feature that listens (dictation, voice, the launcher, meetings, the level
// test, file transcription) goes through here. A second start is refused
// with a `busy` error naming the holder. Events fan out to the session that
// owns them. The microphone, vocabulary and gains come from
// settings.transcription at each start, so changes apply from the next one.

export interface BrokerDeps {
  link: HelperLink
  platform: NodeJS.Platform
  settings(): TranscriptionSettings
  /** How long the helper has to say `started` (it never prompts, so this is short). */
  startTimeoutMs?: number
  /** How long a stop may take: the recording is merged and compressed first. */
  stopTimeoutMs?: number
  /** How long a reply to a quick question (permissions, devices) may take. */
  replyTimeoutMs?: number
  /** The language list: a cold helper waits a few seconds for the newer engine's languages. */
  localesTimeoutMs?: number
  /** How long a new start waits for a session that is ending (cancelled, or stop sent) before it counts as busy. */
  endingWaitMs?: number
  /** Dictation, the voice key, the launcher and the level test stop themselves after this long. */
  maxSessionMs?: number
  now?: () => number
  /** Whether Atelier has asked for Screen Recording (macOS can't say "never asked"; ./screenAccess). */
  screenPrompt?: { asked(): boolean; markAsked(): void }
  /** The Mac's preferred languages, in order: bilingual meetings' Automatic second language. */
  preferredLanguages?(): string[]
  /** MV-19, MV-20: Atelier's own models (./models), when this platform's helper can run them. */
  models?: Pick<ModelManager, 'speechPaths' | 'speakerPaths' | 'markFailed'>
}

/** A session as main's own speech feature sees it: when it has ended, and whether it is ending. */
export interface HostSession extends SpeechSession {
  /** Resolves when the session has ended, however it ended (stopped, cancelled, failed). */
  readonly done: Promise<SpeechStopResult>
  /** A stop or cancel was sent and the helper hasn't let go yet. */
  readonly stopping: boolean
}

/** Main-only extras the speech feature uses; other features see the SpeechBroker contract. */
export interface SpeechBrokerHost extends SpeechBroker {
  begin(o: SpeechBeginOptions): Promise<HostSession>
  permissions(o?: { screen?: boolean }): Promise<SpeechPermissions>
  warm(): void
  /** The computer is going to sleep: a dictation, voice or launcher session stops (meetings pause by themselves). */
  suspend(): void
  onStatus(fn: (status: SpeechStatus) => void): () => void
  onPermissions(fn: (permissions: SpeechPermissions) => void): () => void
  /** Each session begun, as it starts (the feature forwards chrome-owned ones to the UI). */
  onSession(fn: (session: SpeechSession, mode: SpeechMode) => void): () => void
  /** B:transcription engine: the newer engine's model for the transcription language; `install` starts installing it. */
  assets(o?: { install?: boolean }): Promise<SpeechAssets>
  /** Every model state the helper reports: an install's progress, then installed or failed. */
  onAssets(fn: (assets: SpeechAssets) => void): () => void
  /** MV-20: who spoke when in a recording; null when this helper or the speaker models can't tell. */
  diarize(path: string, speakers: number | null): Promise<SpeakerTurn[] | null>
  /** MV-19: what the running helper can do besides v2 (starts it to find out). */
  features(): Promise<ReadonlySet<string>>
  dispose(): void
}

/** MV-19: why the model failed when the helper stopped while loading it (a crash, or this computer out of memory). */
const HELPER_STOPPED_LOADING = 'The speech helper stopped while loading the model.'

/** MV-19: what Settings says of a model that failed to load (the helper's own words go to the log). */
function loadFailure(message: string): string {
  log.warn('speech', 'the speech model failed to load', { error: message })
  return message === HELPER_STOPPED_LOADING ? mainT('speech.model.error.helperStopped') : mainT('speech.model.error.load')
}

/** Telling speakers apart runs on one low-priority thread at a few times real time: the longest recording it takes (DIARIZE_MAX_MS) needs this on a slow PC. */
const DIARIZE_TIMEOUT_MS = 60 * 60_000

type Started = Extract<HelperLine, { type: 'started' }>

/** A prompt is answered by a person, so a permission request waits this long. */
const PROMPT_TIMEOUT_MS = 5 * 60_000
/** Events kept for a session nobody listens to yet. */
const BACKLOG_MAX = 200
/** A start the helper didn't answer in time (it may still be starting it). */
const START_TIMEOUT = SPEECH_START_TIMEOUT
/** The analyzer may take 10 s to finish after a stop: an ending session gets this long before a new start counts as busy. */
const ENDING_WAIT_MS = 12_000
/** Sessions that listen for a moment, not a meeting: they stop themselves after this long, so a stuck one can't hold the helper. */
const MAX_SESSION_MS = 15 * 60_000
const CAPPED: ReadonlySet<SpeechPurpose> = new Set(['dictation', 'voice-command', 'launcher', 'level-test'])
/** A restart to read Screen Recording again happens at most this often. */
const SCREEN_RESTART_GAP_MS = 10_000
/** The language list is asked again after this long (a language model installed meanwhile, a newer engine that came up late). */
const LOCALES_MAX_AGE_MS = 10 * 60_000
/** What a permission check answers once the app has shut the helper down (quitting): the last report, else nothing granted. */
const QUIET_PERMISSIONS: SpeechPermissions = { microphone: 'not-determined', speech: 'not-determined', screen: 'denied' }

interface SessionControl {
  send(cmd: 'pause' | 'resume' | 'stop' | 'cancel'): void
  /** 'cancel' when the helper can drop a session at once, else 'stop'. */
  endCommand(): 'cancel' | 'stop'
  /** The session finished (stopped, failed or timed out). */
  ended(s: BrokerSession): void
  /** Something the status shows changed (a cancel). */
  changed(): void
  /** A stop got no answer: the helper is restarted. */
  stuck(): void
  stopTimeoutMs: number
}

class BrokerSession implements HostSession {
  readonly id: string
  readonly purpose: SpeechPurpose
  readonly mode: SpeechMode
  readonly clock: SessionClock
  readonly record: string | null
  #listeners = new Set<(e: SpeechSessionEvent) => void>()
  /** Events that arrive before anyone listens (the `started` line and its warnings). */
  #backlog: SpeechSessionEvent[] = []
  /** The backlog on its way to the first listener; later events queue behind it. */
  #pending: SpeechSessionEvent[] | null = null
  #result: SpeechStopResult | null = null
  readonly done: Promise<SpeechStopResult>
  #resolveDone: (r: SpeechStopResult) => void = () => undefined
  #stopSent = false
  #cancelSent = false
  /** The deadline for the helper to let go, and when it falls. */
  #deadline: NodeJS.Timeout | null = null
  #deadlineAt = Infinity
  cancelled = false
  readonly #control: SessionControl

  constructor(o: { id: string; purpose: SpeechPurpose; mode: SpeechMode; record: string | null; now: () => number; control: SessionControl }) {
    this.id = o.id
    this.purpose = o.purpose
    this.mode = o.mode
    this.record = o.record
    this.clock = new SessionClock(o.now)
    this.#control = o.control
    this.done = new Promise<SpeechStopResult>((resolve) => {
      this.#resolveDone = resolve
    })
  }

  get ended(): boolean {
    return this.#result !== null
  }

  get stopping(): boolean {
    return !this.ended && (this.#stopSent || this.#cancelSent)
  }

  on(fn: (e: SpeechSessionEvent) => void): () => void {
    this.#listeners.add(fn)
    if (this.#backlog.length && !this.#pending) {
      this.#pending = this.#backlog
      this.#backlog = []
      // After on() returns, so the caller has its unsubscribe first.
      queueMicrotask(() => {
        const pending = this.#pending ?? []
        this.#pending = null
        for (const event of pending) this.#dispatch(event)
      })
    }
    return () => this.#listeners.delete(fn)
  }

  emit(event: SpeechSessionEvent): void {
    if (this.cancelled) return
    if (this.#pending) {
      this.#pending.push(event)
      return
    }
    if (!this.#listeners.size) {
      if (this.#backlog.length < BACKLOG_MAX) this.#backlog.push(event)
      return
    }
    this.#dispatch(event)
  }

  #dispatch(event: SpeechSessionEvent): void {
    if (this.cancelled) return
    for (const fn of [...this.#listeners]) {
      try {
        fn(event)
      } catch {
        // One listener's failure never starves the others.
      }
    }
  }

  /** Lets recognition finish, then resolves with the result; after a cancel it only waits for the end. */
  stop(): Promise<SpeechStopResult> {
    if (this.#result) return Promise.resolve(this.#result)
    if (!this.cancelled) this.#end('stop')
    return this.done
  }

  /**
   * Sends `stop` (recognition finishes) or the cancel command (`cancel` where the helper has it: it drops the
   * session at once), each once, with a deadline: a helper that never says `stopped` is restarted.
   */
  #end(how: 'stop' | 'cancel', deadlineMs = this.#control.stopTimeoutMs): void {
    const cmd = how === 'stop' ? 'stop' : this.#control.endCommand()
    if (cmd === 'cancel' ? this.#cancelSent : this.#stopSent || this.#cancelSent) return
    if (cmd === 'cancel') this.#cancelSent = true
    else this.#stopSent = true
    this.#control.send(cmd)
    this.#arm(deadlineMs)
    // The status says it's ending, so a meeting start knows to wait for it rather than refuse.
    this.#control.changed()
  }

  /** Sets the deadline, or brings it forward. */
  #arm(ms: number): void {
    const at = Date.now() + ms
    if (at >= this.#deadlineAt) return
    if (this.#deadline) clearTimeout(this.#deadline)
    this.#deadlineAt = at
    this.#deadline = setTimeout(() => {
      if (this.ended) return
      this.finish({ durationMs: this.clock.elapsed(), audio: null })
      this.#control.stuck()
    }, ms)
    this.#deadline.unref?.()
  }

  /** The helper is ending the session by itself (a fatal error) and will say `stopped`: it counts as ending until then. */
  awaitEnd(): void {
    if (this.ended || this.#stopSent || this.#cancelSent) return
    this.#stopSent = true
    this.#arm(this.#control.stopTimeoutMs)
    this.#control.changed()
  }

  /** The helper said `started` for a session that is already ending (a start it answered late): it hears the end again. */
  restarted(): void {
    if (this.ended) return
    if (this.#cancelSent) this.#control.send('cancel')
    else if (this.#stopSent) this.#control.send('stop')
  }

  /**
   * A start the helper didn't answer in time: it may still be starting it. The session ends as a cancel (its
   * lines are dropped and its recording deleted) and stays the active one until the helper lets go, at most
   * `deadlineMs`; then the helper is restarted, so a late start can't hold the microphone.
   */
  abandon(deadlineMs: number): void {
    if (this.ended) return
    this.cancelled = true
    this.#backlog = []
    this.#end('cancel', deadlineMs)
    this.#control.changed()
  }

  pause(): void {
    if (this.ended || this.clock.paused) return
    this.#control.send('pause')
  }

  resume(): void {
    if (this.ended || !this.clock.paused) return
    this.#control.send('resume')
  }

  /** Ends the session without its last words; works until it has ended, also after stop. */
  cancel(): void {
    if (this.ended || this.cancelled) return
    this.cancelled = true
    this.#backlog = []
    this.#end('cancel')
    this.#control.changed()
  }

  /** Ends the session once; later stops resolve with the same result. */
  finish(result: SpeechStopResult): void {
    if (this.#result) return
    this.#result = result
    if (this.#deadline) clearTimeout(this.#deadline)
    this.#deadline = null
    this.#resolveDone(result)
    this.#control.ended(this)
  }
}

export function createSpeechBroker(deps: BrokerDeps): SpeechBrokerHost {
  const { link } = deps
  const now = deps.now ?? Date.now
  const startTimeoutMs = deps.startTimeoutMs ?? 15_000
  const stopTimeoutMs = deps.stopTimeoutMs ?? 120_000
  const replyTimeoutMs = deps.replyTimeoutMs ?? 5_000
  const localesTimeoutMs = deps.localesTimeoutMs ?? 10_000
  const endingWaitMs = deps.endingWaitMs ?? ENDING_WAIT_MS
  const maxSessionMs = deps.maxSessionMs ?? MAX_SESSION_MS
  /** Merging a long call's parts back together takes a while (about 45 s for two hours of both sides). */
  const recoverTimeoutMs = 300_000
  const statusListeners = new Set<(s: SpeechStatus) => void>()
  const permissionListeners = new Set<(p: SpeechPermissions) => void>()
  const sessionListeners = new Set<(s: SpeechSession, mode: SpeechMode) => void>()
  const lineListeners = new Set<(line: HelperLine) => void>()
  /** The helper's one session; a cancelled one stays here until the helper lets go of it. */
  let active: BrokerSession | null = null
  let lastPermissions: SpeechPermissions | null = null
  let requesting = 0
  /** The language list and when it was asked; dropped when its helper goes or a new one is ready. */
  let locales: { list: SpeechLocaleList; at: number } | null = null
  /** The last list any helper gave, kept for the quiet answers after dispose. */
  let knownLocales: SpeechLocaleList | null = null
  /** When the helper was last restarted to read Screen Recording again. */
  let lastScreenRestart = -Infinity
  /** Sessions that stop themselves after maxSessionMs. */
  const caps = new WeakMap<BrokerSession, NodeJS.Timeout>()
  // Bilingual sessions: their lines go through a merger that keeps, per stretch, the language that fits.
  const mergers = new WeakMap<BrokerSession, BilingualMerger>()
  // Only the macOS helper listens in two languages; Windows' (native/speech-win) hears one, and a file's lines
  // would wait in a merger for a second language that never comes.
  const bilingual = deps.platform === 'darwin'
  const tickers = new WeakMap<BrokerSession, NodeJS.Timeout>()
  const stopMerging = (s: BrokerSession): void => {
    const ticker = tickers.get(s)
    if (ticker) clearInterval(ticker)
    tickers.delete(s)
  }
  let lastStatus = ''

  function status(): SpeechStatus {
    // macOS and Windows each have a helper (native/speech, native/speech-win); Linux has none.
    const reason: SpeechStatus['reason'] =
      deps.platform !== 'darwin' && deps.platform !== 'win32' ? 'unsupported-platform' : link.state === 'missing' ? 'helper-missing' : link.state === 'outdated' ? 'helper-outdated' : null
    const shown = active && !active.cancelled ? active : null
    return { available: reason === null, reason, active: shown ? { id: shown.id, purpose: shown.purpose, mode: shown.mode, ...(shown.stopping ? { ending: true } : {}) } : null }
  }

  function emitStatus(): void {
    const next = status()
    const key = JSON.stringify(next)
    if (key === lastStatus) return
    lastStatus = key
    for (const fn of statusListeners) fn(next)
  }

  function notePermissions(p: SpeechPermissions): SpeechPermissions {
    lastPermissions = p
    for (const fn of permissionListeners) fn(p)
    return p
  }

  function unavailable(): SpeechError | null {
    const s = status()
    return s.reason ? new SpeechError(s.reason, s.reason === 'unsupported-platform' ? 'Speech recognition needs macOS or Windows.' : `Speech recognition is not available (${s.reason}).`) : null
  }

  function send(cmd: 'pause' | 'resume' | 'stop' | 'cancel'): void {
    try {
      link.send({ cmd })
    } catch {
      // The helper is gone; its exit ends the session.
    }
  }

  function ended(s: BrokerSession): void {
    if (active === s) active = null
    const cap = caps.get(s)
    if (cap) clearTimeout(cap)
    caps.delete(s)
    // A cancelled recording is thrown away.
    if (s.cancelled && s.record) void rm(s.record, { force: true }).catch(() => undefined)
    emitStatus()
  }

  function newSession(o: { purpose: SpeechPurpose; mode: SpeechMode; record: string | null }): BrokerSession {
    return new BrokerSession({
      id: randomUUID(),
      ...o,
      now,
      control: { send, endCommand: () => (link.features.has('cancel') ? 'cancel' : 'stop'), ended, changed: emitStatus, stuck: () => link.recycle(), stopTimeoutMs },
    })
  }

  /**
   * Makes the next session, or refuses while the helper is unavailable or held (SpeechError 'busy' names the
   * holder). A session that is ending (cancelled, or its stop sent) gets up to endingWaitMs to let go first:
   * the analyzer may take 10 s to finish. Only one still running is busy at once. The new session becomes the
   * active one in the same step as the check, so two starts waiting for the same session can't both win.
   */
  async function claim(o: { purpose: SpeechPurpose; mode: SpeechMode; record: string | null }): Promise<BrokerSession> {
    if (link.disposed) throw new SpeechError('helper-failed', HELPER_SHUT_DOWN)
    const blocked = unavailable()
    if (blocked) throw blocked
    const ending = active?.stopping ? active : null
    if (ending) {
      let timer: NodeJS.Timeout | undefined
      const waited = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, endingWaitMs)
      })
      await Promise.race([ending.done, waited])
      clearTimeout(timer)
    }
    if (active) throw new SpeechError('busy', active.stopping ? 'The last recording is still finishing.' : 'Another recording is already running.', active.purpose)
    const s = newSession(o)
    active = s
    return s
  }

  /**
   * macOS reads Screen Recording when a process starts: an idle helper that saw it off is restarted, so a grant
   * made in System Settings since counts. Only when nothing would be cut off (no other session, no request
   * waiting for an answer), and at most every 10 s. `own`: the session asking (a meeting starting).
   */
  function freshForScreen(own: BrokerSession | null = null): void {
    if (lastPermissions?.screen !== 'denied' || !link.running || link.openRequests > 0) return
    if (active && active !== own) return
    if (now() - lastScreenRestart < SCREEN_RESTART_GAP_MS) return
    lastScreenRestart = now()
    log.info('speech', 'The speech helper restarts to read Screen Recording again')
    link.recycle()
  }

  /**
   * MV-19: sessions started with Atelier's own model that it hasn't loaded yet. A `model-failed` for one
   * is the broker's to handle (it starts again on the system's engine, under the same id), so it neither
   * reaches the session's listeners nor ends it.
   */
  const modelPending = new Map<BrokerSession, (message: string) => void>()

  // Lines for the active session fan out to it; every line goes to onLine listeners (for the `lid` lines).
  link.on('line', (line) => {
    for (const fn of lineListeners) fn(line)
    const s = active
    if (!s || lineSession(line) !== s.id) return
    // A start answered after it was given up (or a stop sent before it began): the helper hears the end again.
    if (line.type === 'started' && s.stopping) s.restarted()
    if (line.type === 'error' && line.code === 'model-failed') {
      const onFail = modelPending.get(s)
      if (onFail) {
        modelPending.delete(s)
        onFail(line.message)
        return
      }
    }
    const { session: _session, ...event } = line as Extract<HelperLine, { session: string }>
    const merger = mergers.get(s)
    for (const e of merger ? merger.push(event as SpeechSessionEvent, now()) : [event as SpeechSessionEvent]) {
      if (e.type === 'paused') s.clock.pause()
      if (e.type === 'resumed') s.clock.resume()
      s.emit(e)
      if (e.type === 'stopped') {
        stopMerging(s)
        s.finish({ durationMs: e.durationMs, audio: e.audio })
      } else if (e.type === 'error' && e.fatal) {
        stopMerging(s)
        // A helper with `cancel` still puts a recording together after a fatal error and says `stopped` with it:
        // a session that records waits for that, so a meeting cut off by a lost microphone keeps its audio.
        // A cancelled one (a start given up on included) is thrown away, so it ends now.
        if (s.record && !s.cancelled && link.features.has('cancel')) s.awaitEnd()
        else s.finish({ durationMs: s.clock.elapsed(), audio: null })
      }
    }
  })

  /** Bilingual from here on: the helper listens in both languages. Live sessions settle waiting lines every second. */
  function merge(s: BrokerSession, primary: string, secondary: string, live: boolean): void {
    mergers.set(s, new BilingualMerger(primary, secondary, live ? {} : { settleMs: null }))
    if (!live) return
    const ticker = setInterval(() => {
      const merger = mergers.get(s)
      if (!merger || active !== s) return stopMerging(s)
      for (const e of merger.settle(now())) s.emit(e)
    }, 1_000)
    ticker.unref?.()
    tickers.set(s, ticker)
  }

  // The helper died: the session ends with helper-failed (the link restarts it once). One that died while loading
  // Atelier's own model (MV-19) failed to load it: the broker starts the session again on the system's engine.
  link.on('exit', () => {
    locales = null
    const s = active
    const onFail = s ? modelPending.get(s) : undefined
    if (s && onFail) {
      modelPending.delete(s)
      onFail(HELPER_STOPPED_LOADING)
    } else if (s) {
      s.emit({ type: 'error', code: 'helper-failed', message: 'The speech helper stopped unexpectedly.', fatal: true })
      s.finish({ durationMs: s.clock.elapsed(), audio: null })
    }
    emitStatus()
  })
  link.on('state', (state) => {
    // A new helper may offer other languages (a newer engine that came up, a model installed meanwhile): the list
    // goes with the helper that gave it (a restart is never reported as an exit) and is asked of the next one.
    if (state !== 'starting') locales = null
    emitStatus()
  })

  // ── B:transcription engine ── the newer engine's language models (Models.swift).
  const assetListeners = new Set<(a: SpeechAssets) => void>()
  link.on('line', (line) => {
    if (line.type !== 'assets') return
    const a: SpeechAssets = { locale: normalizeLocaleId(line.locale), state: line.state, fraction: line.fraction }
    // A model now on this Mac changes which languages count as on-device, so the list is asked again.
    if (a.state === 'installed') locales = null
    for (const fn of assetListeners) fn(a)
  })

  /** The model state for the transcription language; a helper without the newer engine (or too old to know `prepare`) says unavailable. */
  async function assets(o: { install?: boolean } = {}): Promise<SpeechAssets> {
    const settings = deps.settings()
    const fallback = normalizeLocaleId(settings.locale ?? 'en-US')
    if (unavailable() || link.disposed) return { locale: fallback, state: 'unavailable', fraction: null }
    let locale: string
    try {
      locale = await pickLocale(null, settings)
    } catch (err) {
      if (err instanceof SpeechError && err.code === 'locale-unsupported') return { locale: fallback, state: 'unsupported', fraction: null }
      throw err
    }
    const want = locale.toLowerCase()
    try {
      const line = await link.request(
        { cmd: 'prepare', locale, install: o.install ?? false },
        (l): l is Extract<HelperLine, { type: 'assets' }> => l.type === 'assets' && normalizeLocaleId(l.locale).toLowerCase() === want,
        replyTimeoutMs,
      )
      return { locale, state: line.state, fraction: line.fraction }
    } catch {
      return { locale, state: 'unavailable', fraction: null }
    }
  }

  // Desktop calls: the watch outlives helper restarts (a crash, or the
  // recycle that rereads Screen Recording), so it is sent again on each ready.
  let watching: string[] | null = null
  let disposed = false
  function sendWatch(): void {
    try {
      link.send({ cmd: 'watch-calls', apps: watching })
    } catch {
      // Not running: the next ready sends it.
    }
  }
  let rewatch: ReturnType<typeof setTimeout> | null = null
  /** Brings a stopped helper back while the watch is on; a failed start tries again later. */
  function keepWatching(delayMs = 2_000): void {
    if (!watching || disposed || rewatch) return
    rewatch = setTimeout(() => {
      rewatch = null
      if (!watching || disposed || link.running || unavailable()) return
      link.ensure().catch(() => keepWatching(30_000))
    }, delayMs)
    rewatch.unref?.()
  }
  link.on('state', (state) => {
    if (state === 'ready' && watching) sendWatch()
    else if (state === 'idle') keepWatching()
  })
  function watchCalls(apps: string[] | null): void {
    const next = apps && apps.length > 0 ? apps.slice(0, 256) : null
    if (JSON.stringify(next) === JSON.stringify(watching)) return
    const was = watching
    watching = next
    if (deps.platform !== 'darwin' || unavailable()) return
    if (link.running) {
      if (next || was) sendWatch()
    } else if (next) {
      // The ready line sends it.
      void link.ensure().catch(() => undefined)
    }
  }

  async function loadLocales(): Promise<{ system: string; items: SpeechLocale[] }> {
    if (locales && now() - locales.at < LOCALES_MAX_AGE_MS) return locales.list
    const line = await link.request({ cmd: 'locales' }, (l): l is Extract<HelperLine, { type: 'locales' }> => l.type === 'locales', localesTimeoutMs)
    const list = { system: normalizeLocaleId(line.system), items: line.items.map((l) => ({ ...l, id: normalizeLocaleId(l.id) })), preferred: (deps.preferredLanguages?.() ?? []).map(normalizeLocaleId) }
    locales = { list, at: now() }
    knownLocales = list
    return list
  }

  async function loadDevices(): Promise<AudioInputDevice[]> {
    const line = await link.request({ cmd: 'devices' }, (l): l is Extract<HelperLine, { type: 'devices' }> => l.type === 'devices', replyTimeoutMs)
    return line.items
  }

  /**
   * The locale to listen in: the caller's, then settings, then the system language. `model`: Atelier's own model
   * will hear it (MV-19), which knows its 25 languages whatever the system's engine offers.
   */
  async function pickLocale(requested: string | null | undefined, settings: TranscriptionSettings, model: LocalModelPaths | null = null): Promise<string> {
    const list = await loadLocales()
    const wanted = requested ?? settings.locale ?? list.system
    // A chosen language must be offered as is; the system language falls back to its nearest variant (en-NL → en-GB).
    const found = resolveLocale(requested ?? settings.locale ?? null, list)
    if (!found && model && localEngineHears(wanted)) return normalizeLocaleId(wanted)
    if (!found && list.items.length) throw new SpeechError('locale-unsupported', `Speech recognition doesn't support ${wanted}.`)
    return found?.id ?? normalizeLocaleId(wanted)
  }

  async function begin(o: SpeechBeginOptions): Promise<HostSession> {
    const s = await claim({ purpose: o.purpose, mode: o.mode, record: o.record ?? null })
    const meeting = o.purpose === 'meeting' && o.mode === 'meeting'
    // A meeting records the other side through Screen Recording: a helper that saw it off starts afresh, so a grant made since counts.
    if (meeting) freshForScreen(s)
    const transcribe = o.transcribe ?? true
    /** The helper didn't answer the start in time: the session stays, ending, until it lets go (abandon). */
    let abandoned = false
    try {
      await link.ensure()
      const p = await askUndecided(transcribe ? ['microphone', 'speech'] : ['microphone'])
      // The other side of a call needs Screen Recording: the first meeting asks (you just started it). The
      // grant lands after this helper started, so this one records the microphone only and warns.
      if (meeting && p?.screen === 'denied' && deps.screenPrompt && !deps.screenPrompt.asked()) await request('screen').catch(() => null)
      const settings = deps.settings()
      // MV-19: Atelier's own model, when chosen, downloaded and the helper can run it. It hears its own languages,
      // the ones the system's engine lacks included, one at a time: a bilingual meeting stays on the system's engine.
      const own = transcribe ? await localModel(settings) : null
      // Recording without transcribing (Record audio only, the mic test) works in any language.
      const [devices, locale] = await Promise.all([loadDevices(), transcribe ? pickLocale(o.locale, settings, own) : Promise.resolve(normalizeLocaleId(o.locale ?? settings.locale ?? 'en-US'))])
      const mic = resolveMic(settings.mic, devices)
      // Meetings listen in a second language too (Settings › Transcription: Automatic takes the Mac's next language).
      const secondary = meeting && transcribe && bilingual ? (secondLocale(settings.secondaryLocale, locale, await loadLocales())?.id ?? null) : null
      const model = secondary ? null : own
      const startWith = async (withModel: LocalModelPaths | null): Promise<Started> => {
        // A model that can't load answers `model-failed` (fatal or not) instead of `started`.
        const started = link.waitFor(
          (l): l is Started | Extract<HelperLine, { type: 'error' }> => (l.type === 'started' || (l.type === 'error' && (l.fatal || (withModel !== null && l.code === 'model-failed')))) && lineSession(l) === s.id,
          startTimeoutMs,
          START_TIMEOUT,
        )
        // A `model-failed` line, or the helper stopping before it answered, is the model failing to load.
        let loadFailed: string | null = null
        if (withModel) modelPending.set(s, (message) => void (loadFailed = message))
        link.send({
          cmd: 'start',
          session: s.id,
          mode: o.mode,
          locale,
          deviceId: mic.deviceId,
          contextualStrings: transcribe ? parseVocabulary([settings.vocabulary, ...(o.vocabulary ?? [])].join('\n')) : [],
          micGain: clampSensitivity(settings.micSensitivity),
          systemGain: clampSensitivity(settings.systemSensitivity),
          transcribe,
          levels: o.levels ?? false,
          record: o.record ? { path: o.record } : null,
          ...(o.mode === 'meeting' && o.apps?.length ? { apps: o.apps.slice(0, 32) } : {}),
          ...(secondary ? { secondaryLocale: secondary } : {}),
          ...(withModel ? { model: withModel } : {}),
        })
        const line = await started
          .catch((err: unknown) => {
            if (loadFailed !== null) throw new SpeechError('model-failed', loadFailed)
            // No answer in time, but the helper may still be starting it: it is told to drop it, and the next
            // start waits for it to let go rather than meeting "another session is running".
            if (err instanceof SpeechError && err.message === START_TIMEOUT && link.running) {
              abandoned = true
              s.abandon(endingWaitMs)
            }
            throw err
          })
          .finally(() => modelPending.delete(s))
        if (line.type === 'error') throw new SpeechError(line.code, line.message)
        return line
      }
      const line = await startWith(model).catch(async (err: unknown) => {
        // A model that won't load: the system's engine takes over, now and until it's downloaded again.
        if (!model || !(err instanceof SpeechError) || err.code !== 'model-failed') throw err
        deps.models?.markFailed('speech', loadFailure(err.message))
        // A helper that stopped while loading it is started again first.
        await link.ensure()
        return startWith(null)
      })
      if (line.secondaryLocale) merge(s, locale, normalizeLocaleId(line.secondaryLocale), true)
      s.clock.start()
      // Which engine listened, for diagnostics; a session that only records (the mic test) has none.
      log.info('speech', 'session started', {
        purpose: o.purpose,
        mode: o.mode,
        transcribe,
        engine: transcribe ? (line.engine ?? 'recognizer') : 'none',
        onDevice: line.onDevice,
        locale: line.locale || locale,
      })
      if (CAPPED.has(o.purpose) && !s.ended) {
        const cap = setTimeout(() => {
          if (s.ended || s.stopping) return
          log.info('speech', 'A session reached its time limit and stopped', { purpose: s.purpose, minutes: Math.round(maxSessionMs / 60_000) })
          void s.stop()
        }, maxSessionMs)
        cap.unref?.()
        caps.set(s, cap)
      }
      if (line.fallbackDevice || mic.fallback) s.emit({ type: 'warning', code: 'device-fallback' })
      if (o.mode === 'meeting' && !line.systemAudio) s.emit({ type: 'warning', code: 'screen-missing' })
      for (const fn of sessionListeners) fn(s, o.mode)
      emitStatus()
      return s
    } catch (err) {
      // Any other failure frees the helper now: it never had the session, or it said why it couldn't start it.
      if (!abandoned) s.finish({ durationMs: 0, audio: null })
      emitStatus()
      throw err instanceof SpeechError ? err : new SpeechError('failed', err instanceof Error ? err.message : String(err))
    }
  }

  /** MV-19: the model's files when the local engine is chosen, downloaded, and this helper can run it. */
  async function localModel(settings: TranscriptionSettings): Promise<LocalModelPaths | null> {
    if (settings.engine !== 'local' || !deps.models || !link.features.has('local-asr')) return null
    return deps.models.speechPaths().catch(() => null)
  }

  /** MV-20: who spoke when in a recording; null when this helper or the models can't tell. Runs beside any session. */
  async function diarize(path: string, speakers: number | null): Promise<SpeakerTurn[] | null> {
    if (unavailable() || !deps.models || link.disposed) return null
    await link.ensure()
    if (!link.features.has('diarize')) return null
    const files = await deps.models.speakerPaths()
    if (!files) return null
    const id = randomUUID()
    const line = await link.request(
      { cmd: 'diarize', id, path, segmentation: files.segmentation, embedding: files.embedding, speakers },
      (l): l is Extract<HelperLine, { type: 'diarized' }> => l.type === 'diarized' && l.id === id,
      DIARIZE_TIMEOUT_MS,
    )
    if (line.error) throw new SpeechError('failed', line.error)
    return line.turns
  }

  async function transcribeFile(path: string, onEvent: (e: SpeechSessionEvent) => void): Promise<void> {
    const s = await claim({ purpose: 'file', mode: 'dictation', record: null })
    emitStatus()
    try {
      await link.ensure()
      await askUndecided(['speech'])
      const settings = deps.settings()
      // MV-19: Atelier's own model hears one language (its own, the ones the system's engine lacks included), and
      // says `model-failed` before any line when it can't load.
      const own = await localModel(settings)
      const locale = await pickLocale(null, settings, own)
      const list = await loadLocales()
      // A recording is heard once per language when a second one is set; what fits wins per stretch.
      const secondary = bilingual ? (secondLocale(settings.secondaryLocale, locale, list)?.id ?? null) : null
      const model = secondary ? null : own
      const run = (withModel: LocalModelPaths | null): Promise<void> =>
        new Promise<void>((resolve, reject) => {
          let drain: NodeJS.Timeout | null = null
          // The model says `model-failed` before any other line when it can't load; the broker hears it, not the session.
          if (withModel) {
            modelPending.set(s, (message) => {
              off()
              reject(new SpeechError('model-failed', message))
            })
          }
          const off = s.on((e) => {
            // Any line means the model loaded.
            modelPending.delete(s)
            onEvent(e)
            if (e.type === 'error' && e.fatal) reject(new SpeechError(e.code, e.message))
            if (e.type === 'stopped') resolve()
            // A helper that reports it is done but never says `stopped` still finishes.
            if (e.type === 'progress' && e.fraction >= 1 && !drain) {
              drain = setTimeout(() => {
                s.finish({ durationMs: s.clock.elapsed(), audio: null })
                resolve()
              }, 3_000)
              drain.unref?.()
            }
          })
          link.send({ cmd: 'transcribe', session: s.id, path, locale, contextualStrings: parseVocabulary(settings.vocabulary), ...(secondary ? { secondaryLocale: secondary } : {}), ...(withModel ? { model: withModel } : {}) })
        })
      s.clock.start()
      log.info('speech', 'session started', { purpose: 'file', mode: 'dictation', transcribe: true, engine: model ? 'local' : 'system', locale })
      if (secondary) merge(s, locale, secondary, false)
      await run(model).catch(async (err: unknown) => {
        if (!model || !(err instanceof SpeechError) || err.code !== 'model-failed') throw err
        deps.models?.markFailed('speech', loadFailure(err.message))
        await link.ensure()
        return run(null)
      })
    } catch (err) {
      s.finish({ durationMs: 0, audio: null })
      throw err instanceof SpeechError ? err : new SpeechError('failed', err instanceof Error ? err.message : String(err))
    } finally {
      modelPending.delete(s)
      if (active === s) {
        active = null
        emitStatus()
      }
    }
  }

  /**
   * The helper's permission report. `screen`: the caller needs a fresh Screen Recording answer, so an idle
   * helper that saw it off may restart first (freshForScreen); every other check (the chrome's polls, each
   * dictation start) asks the running helper as it is.
   */
  async function permissions(o: { screen?: boolean } = {}): Promise<SpeechPermissions> {
    // While a prompt is up, its answer is what counts; a poll gets the last report.
    if (requesting && lastPermissions) return lastPermissions
    if (o.screen) freshForScreen()
    const line = await link.request({ cmd: 'permissions' }, (l): l is Extract<HelperLine, { type: 'permissions' }> => l.type === 'permissions', replyTimeoutMs)
    const { type: _type, ...p } = line
    return notePermissions(p)
  }

  async function request(kind: PermissionKind): Promise<SpeechPermissions> {
    // macOS prompts for Screen Recording only once and can't say whether it has: main keeps that.
    if (kind === 'screen') deps.screenPrompt?.markAsked()
    requesting++
    try {
      const line = await link.request({ cmd: 'request', what: kind }, (l): l is Extract<HelperLine, { type: 'permissions' }> => l.type === 'permissions', PROMPT_TIMEOUT_MS)
      const { type: _type, ...p } = line
      return notePermissions(p)
    } finally {
      requesting--
    }
  }

  /** Asks for each of `kinds` macOS hasn't asked about yet, in order. Every begin is something you did, so the prompt is in context; a denial is the helper's to report. */
  async function askUndecided(kinds: readonly PermissionKind[]): Promise<SpeechPermissions | null> {
    let p = await permissions().catch(() => null)
    for (const kind of kinds) {
      if (p?.[kind] === 'not-determined') p = await request(kind).catch(() => p)
    }
    return p
  }

  async function authenticate(reason: string): Promise<'ok' | 'cancelled' | 'unavailable'> {
    if (unavailable()) return 'unavailable'
    const id = randomUUID()
    try {
      const line = await link.request({ cmd: 'authenticate', id, reason }, (l): l is Extract<HelperLine, { type: 'auth' }> => l.type === 'auth' && l.id === id, PROMPT_TIMEOUT_MS)
      return line.result
    } catch {
      return 'unavailable'
    }
  }

  async function frontmost(): Promise<{ pid: number } | null> {
    if (unavailable()) return null
    try {
      const line = await link.request({ cmd: 'frontmost' }, (l): l is Extract<HelperLine, { type: 'frontmost' }> => l.type === 'frontmost', 2_000)
      return line.pid === null ? null : { pid: line.pid }
    } catch {
      return null
    }
  }

  // After dispose (quitting) the questions the chrome and Settings ask are answered quietly, from what is known,
  // so a call that comes in on the way out isn't logged as a failure.
  const quietPermissions = (): SpeechPermissions => lastPermissions ?? QUIET_PERMISSIONS
  const NO_LOCALES: SpeechLocaleList = { system: 'en-US', items: [] }

  return {
    status,
    begin,
    permissions: async (o) => {
      if (link.disposed) return quietPermissions()
      const blocked = unavailable()
      if (blocked) throw blocked
      return permissions(o)
    },
    request: async (kind) => {
      if (link.disposed) return quietPermissions()
      const blocked = unavailable()
      if (blocked) throw blocked
      return request(kind)
    },
    devices: async () => (unavailable() || link.disposed ? [] : loadDevices()),
    locales: async () => (unavailable() ? NO_LOCALES : link.disposed ? (knownLocales ?? NO_LOCALES) : loadLocales()),
    warm: () => {
      // Hold-to-talk warming up: the helper starts now, so the next begin doesn't wait for it. Nothing is reported.
      if (link.disposed || unavailable() || link.running) return
      void link.ensure().catch(() => undefined)
    },
    suspend: () => {
      // Sleep: a session that listens for a moment would sit "listening" to nothing after wake, so it stops and
      // keeps its words. Meetings pause by themselves (native/lid.ts) and a file goes on.
      const s = active
      // One still starting is left to start: stopped now, the helper would give the start up and begin would only
      // hear of it from its timeout. It was just started by you, and listens after wake.
      if (!s || s.ended || s.stopping || !s.clock.started || s.purpose === 'meeting' || s.purpose === 'file') return
      log.info('speech', 'The computer is going to sleep: the session stops', { purpose: s.purpose })
      void s.stop()
    },
    transcribeFile,
    recoverRecording: async (path) => {
      const blocked = unavailable()
      if (blocked) throw blocked
      await link.ensure()
      const id = randomUUID()
      const line = await link.request({ cmd: 'recover', id, path }, (l): l is Extract<HelperLine, { type: 'recovered' }> => l.type === 'recovered' && l.id === id, recoverTimeoutMs)
      return { audio: line.audio, durationMs: line.durationMs, ...(line.error ? { error: line.error } : {}) }
    },
    authenticate,
    frontmost,
    activate: (pid) => {
      if (unavailable()) return
      void link
        .ensure()
        .then(() => link.send({ cmd: 'activate', pid }))
        .catch(() => undefined)
    },
    onLine: (fn) => {
      lineListeners.add(fn)
      return () => lineListeners.delete(fn)
    },
    watchCalls,
    onStatus: (fn) => {
      statusListeners.add(fn)
      return () => statusListeners.delete(fn)
    },
    onPermissions: (fn) => {
      permissionListeners.add(fn)
      return () => permissionListeners.delete(fn)
    },
    onSession: (fn) => {
      sessionListeners.add(fn)
      return () => sessionListeners.delete(fn)
    },
    assets,
    onAssets: (fn) => {
      assetListeners.add(fn)
      return () => assetListeners.delete(fn)
    },
    diarize,
    features: async () => {
      if (unavailable() || link.disposed) return new Set<string>()
      await link.ensure().catch(() => undefined)
      return link.features
    },
    dispose: () => {
      disposed = true
      watching = null
      if (rewatch) clearTimeout(rewatch)
      active?.cancel()
      link.dispose()
    },
  }
}
