/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { HELPER_ERROR_CODES, decodeSpeechError, type PermissionKind, type SpeechErrorCode, type SpeechPermissions, type SpeechPurpose, type SpeechSessionEvent, type SpeechStatus } from '@shared/speech'
import { dictationErrorCopy, permissionStep, type DictationState, type ErrorCopy } from './logic'

// The dictation state machine behind useDictation (MV-07), free of React and
// IPC so every path is unit-tested. A start asks for the status, then the
// permissions, then a session, and can be called off between any two of
// them. Events count only for this machine's own session. Stop waits for the
// last words (up to 15 s, then it cancels at main and keeps what it has); the
// words are tidied (MV-15) and go to onWords, unless take() took them. A lost
// microphone ends the session with its words kept, and a session that ends
// with nothing heard says so.

/** What the machine needs from main (the speech services over IPC). */
export interface DictationPorts {
  status(): Promise<SpeechStatus>
  permissions(): Promise<SpeechPermissions>
  request(kind: PermissionKind): Promise<SpeechPermissions>
  startDictation(): Promise<string>
  /** Resolves when the session has ended, after its last words arrived. */
  stop(id: string): Promise<void>
  /** Ends the session at once, without its last words; works until it has ended, also after stop. */
  cancel(id: string): void
  /** MV-15 tidying; the raw words are used when it fails. */
  tidy(text: string): Promise<string>
}

export interface DictationError {
  code: SpeechErrorCode
  copy: ErrorCopy
}

export interface DictationView {
  state: DictationState
  /** The microphone level, 0..1, while listening. */
  level: number
  /** The words still being recognised. */
  partial: string
  /** Finished words heard so far in this session. */
  heard: string
  /** The microphone dropped out and the helper is switching to another one. */
  reconnecting: boolean
  error: DictationError | null
  /** The helper is installed and can run. */
  available: boolean
  /** Another feature holds the microphone (a meeting, the voice key, another field…); null when it's free or ours. */
  heldBy: SpeechPurpose | null
}

export interface DictationOptions {
  /** The (tidied) words of a session that ended, unless take() took them. */
  onWords?(text: string): void
  /** For a one-line input: spoken layout (new lines) becomes spaces. */
  singleLine?: boolean
}

/** How long Stop waits for the last words; the newer analyzer can take 10 s to finish. */
export const STOP_WAIT_MS = 15_000
/** After main says the session ended, how long its 'stopped' event may still be on its way. */
export const STOP_GRACE_MS = 500
/** Tidying is local and quick; past this the raw words are used. */
export const TIDY_WAIT_MS = 3_000
/** A busy answer naming our own dictation gets one more try after this. */
export const BUSY_RETRY_MS = 1_000
/** Events kept while a start waits for its session id (levels are never kept). */
const EARLY_MAX = 200
/** Our own recent session ids, so a status naming one of them isn't "someone else holds the mic". */
const OWN_MAX = 8

const EXTRA_CODES: readonly SpeechErrorCode[] = ['helper-missing', 'helper-failed', 'helper-outdated', 'unsupported-platform']

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** The error code inside an IPC rejection (the broker's SpeechError travels as its message). */
export function codeFromError(err: unknown): SpeechErrorCode {
  const text = messageOf(err)
  const decoded = decodeSpeechError(text)
  if (decoded) return decoded.code
  const codes = [...EXTRA_CODES, ...HELPER_ERROR_CODES]
  return codes.find((c) => new RegExp(`(^|[^a-z-])${c}([^a-z-]|$)`).test(text)) ?? 'failed'
}

/** The code and, for a busy error, who holds the microphone. */
export function errorFromRejection(err: unknown): { code: SpeechErrorCode; holder?: SpeechPurpose } {
  const decoded = decodeSpeechError(messageOf(err))
  if (decoded) return decoded.holder ? { code: decoded.code, holder: decoded.holder } : { code: decoded.code }
  return { code: codeFromError(err) }
}

/** Finished words and the last partial, as one line of text. */
export function joinWords(parts: readonly string[]): string {
  return parts.map((p) => p.trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim()
}

/**
 * Whether an Esc keydown throws the dictation away: only while it starts or
 * listens, and only when nothing took it first (marked handled).
 */
export function escapeCancels(e: { key: string; defaultPrevented: boolean; isComposing?: boolean }, state: DictationState): boolean {
  return e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && (state === 'starting' || state === 'listening')
}

/**
 * Whether the focused control's own open list or menu takes an Esc before
 * dictation does: the @ list or skills list of a field (aria-expanded), a
 * menu or a list box. A dialog or a note around the field doesn't: the Esc
 * stops the dictation, and the next one closes it.
 */
export function escapeForPopup(active: { tagName: string; getAttribute(name: string): string | null; closest(selector: string): unknown; isContentEditable?: boolean } | null): boolean {
  if (!active) return false
  if (active.closest('[role="menu"], [role="menubar"], [role="listbox"]')) return true
  const field = active.tagName === 'TEXTAREA' || active.tagName === 'INPUT' || active.isContentEditable === true || active.getAttribute('role') === 'combobox'
  return field && active.getAttribute('aria-expanded') === 'true'
}

/** Who gets the words when the session ends: a take() caller, and stop() callers waiting for it to be over. */
interface Delivery {
  take: ((text: string | null) => void) | null
  done: Array<() => void>
}

/** A Stop under way: the session it ends, its time limit and the grace after main's answer. */
interface Ending {
  id: string
  timer: ReturnType<typeof setTimeout>
  grace: ReturnType<typeof setTimeout> | null
}

const CLEARED = { level: 0, partial: '', heard: '', reconnecting: false } as const

export class DictationController {
  #view: DictationView = { state: 'idle', ...CLEARED, error: null, available: true, heldBy: null }
  readonly #ports: DictationPorts
  readonly #options: DictationOptions
  readonly #listeners = new Set<() => void>()
  /** Bumped by every start, cancel and end: an await that comes back to another number lost its turn. */
  #gen = 0
  #session: string | null = null
  #finals: string[] = []
  #partial = ''
  /** Events that arrived before startDictation resolved with their session's id. */
  #early: Array<{ id: string; event: SpeechSessionEvent }> = []
  #ending: Ending | null = null
  #delivery: Delivery | null = null
  #active: SpeechStatus['active'] = null
  readonly #own: string[] = []
  #disposed = false

  constructor(ports: DictationPorts, options: DictationOptions = {}) {
    this.#ports = ports
    this.#options = options
  }

  get view(): DictationView {
    return this.#view
  }

  readonly subscribe = (fn: () => void): (() => void) => {
    this.#listeners.add(fn)
    return () => this.#listeners.delete(fn)
  }

  // ── From main ──

  /** A status report: whether the helper runs, and who holds the microphone. */
  readonly status = (status: SpeechStatus): void => {
    this.#active = status.active
    this.#set({ available: status.available })
  }

  /** A 'speech-session' app event; only this machine's own dictation session counts. */
  readonly event = (id: string, purpose: SpeechPurpose, event: SpeechSessionEvent): void => {
    if (purpose !== 'dictation' || this.#disposed) return
    if (id === this.#session) this.#handle(id, event)
    else if (this.#session === null && this.#view.state === 'starting' && event.type !== 'level' && this.#early.length < EARLY_MAX) this.#early.push({ id, event })
  }

  // ── From the person ──

  readonly start = async (): Promise<void> => {
    const { state } = this.#view
    if (this.#disposed || (state !== 'idle' && state !== 'error')) return
    const gen = ++this.#gen
    this.#finals = []
    this.#partial = ''
    this.#early = []
    this.#set({ state: 'starting', ...CLEARED, error: null })
    // Esc, Cancel or leaving bumps the number; each step checks before going on, so nothing prompts after that.
    const live = (): boolean => gen === this.#gen && !this.#disposed
    try {
      const status = await this.#ports.status()
      if (!live()) return
      this.status(status)
      if (!status.available) return this.#fail(status.reason ?? 'helper-missing')
      // First use: ask for the microphone, then speech recognition; a denial explains where to fix it.
      let perms = await this.#ports.permissions()
      for (let asked = 0; ; asked++) {
        if (!live()) return
        const step = permissionStep(perms)
        if (step.kind === 'ok') break
        if (step.kind === 'denied' || asked >= 3) return this.#fail(step.what === 'microphone' ? 'mic-denied' : 'speech-denied')
        perms = await this.#ports.request(step.what)
      }
      const id = await this.#begin(live)
      if (id === null) return
      if (!live()) {
        // Called off while it started: end the session it got, so the microphone isn't left on.
        this.#ports.cancel(id)
        return
      }
      this.#session = id
      this.#own.push(id)
      if (this.#own.length > OWN_MAX) this.#own.shift()
      this.#set({ state: 'listening' })
      for (const e of this.#early.splice(0)) if (e.id === id && this.#session === id) this.#handle(id, e.event)
    } catch (err) {
      if (!live()) return
      const { code, holder } = errorFromRejection(err)
      this.#fail(code, { starting: true, ...(holder ? { holder } : {}) })
    }
  }

  /** Stops listening; the words go to onWords once the last of them arrived. Resolves when it's over. */
  readonly stop = (): Promise<void> =>
    new Promise<void>((resolve) => {
      if (this.#beginEnding()) this.#delivery?.done.push(resolve)
      else if (this.#delivery) this.#delivery.done.push(resolve)
      else resolve()
    })

  /**
   * Stops listening and hands the words to the caller instead of onWords
   * ("send what you said"); also takes the words of a Stop still finishing.
   * '' when nothing was heard, null when nothing was running (or it was cancelled).
   */
  readonly take = (): Promise<string | null> =>
    new Promise<string | null>((resolve) => {
      this.#beginEnding()
      const delivery = this.#delivery
      if (!delivery || delivery.take) return resolve(null)
      delivery.take = resolve
    })

  /** Throws the dictation away (Esc, Cancel): ends the session at once and keeps nothing. */
  readonly cancel = (): void => {
    const id = this.#session
    this.#clearEnding()
    const delivery = this.#delivery
    this.#delivery = null
    this.#session = null
    this.#finals = []
    this.#partial = ''
    this.#early = []
    this.#gen++
    if (id) this.#ports.cancel(id)
    if (!this.#disposed) this.#set({ state: 'idle', ...CLEARED, error: null })
    settle(delivery, null)
  }

  readonly dismissError = (): void => {
    if (this.#view.state === 'error') this.#set({ state: 'idle', error: null })
    else if (this.#view.error) this.#set({ error: null })
  }

  /** The field went away: a running session is cancelled and nothing more is inserted. */
  readonly dispose = (): void => {
    this.#disposed = true
    this.cancel()
  }

  /** Mounted again (React's strict mode mounts twice). */
  readonly revive = (): void => {
    this.#disposed = false
  }

  // ── Inside ──

  async #begin(live: () => boolean): Promise<string | null> {
    try {
      return await this.#ports.startDictation()
    } catch (err) {
      const { code, holder } = errorFromRejection(err)
      // The broker already waits for a session that is ending; a busy that names dictation gets one more go.
      if (code !== 'busy' || holder !== 'dictation' || !live()) throw err
      await new Promise((resolve) => setTimeout(resolve, BUSY_RETRY_MS))
      if (!live()) return null
      return this.#ports.startDictation()
    }
  }

  #handle(id: string, event: SpeechSessionEvent): void {
    switch (event.type) {
      case 'level':
        if (event.source === 'mic' && this.#view.state === 'listening' && !this.#view.reconnecting) this.#set({ level: event.rms })
        break
      case 'partial':
        this.#partial = event.text
        this.#set({ partial: event.text })
        break
      case 'final':
        if (event.text.trim()) this.#finals.push(event.text.trim())
        this.#partial = ''
        this.#set({ heard: this.#finals.join(' '), partial: '' })
        break
      case 'interrupted':
        // The helper is switching to another microphone; Stop still works meanwhile.
        // Only the microphone itself (`capture`); recognition dropping out restarts by itself, the mic still hears.
        if (event.source === 'mic' && event.capture) this.#set({ reconnecting: true, level: 0 })
        break
      case 'restored':
        if (event.source === 'mic' && event.capture) this.#set({ reconnecting: false })
        break
      case 'error':
        if (event.fatal) return this.#end({ error: event.code })
        // An older helper says the microphone is gone without ending the session: end it here, keeping the words.
        if ((event.code === 'device-missing' || event.code === 'recording-failed') && event.source !== 'system') {
          this.#ports.cancel(id)
          return this.#end({ error: event.code })
        }
        // no-speech and other notes: a session that ends with nothing heard says so then.
        break
      case 'stopped':
        this.#end({})
        break
      default:
        break
    }
  }

  /** Starts a Stop; false when there is nothing listening to stop. */
  #beginEnding(): boolean {
    const id = this.#session
    if (!id || this.#view.state !== 'listening' || this.#ending) return false
    const gen = this.#gen
    const timer = setTimeout(() => {
      if (this.#ending?.id !== id || gen !== this.#gen) return
      // The last words didn't come in time: end it at main (so the next start isn't busy) and keep what was heard.
      this.#ports.cancel(id)
      this.#end({ emptyError: 'failed' })
    }, STOP_WAIT_MS)
    this.#ending = { id, timer, grace: null }
    this.#delivery = { take: null, done: [] }
    this.#set({ state: 'transcribing', level: 0, reconnecting: false })
    this.#ports.stop(id).then(
      () => {
        const ending = this.#ending
        if (!ending || ending.id !== id || gen !== this.#gen || ending.grace) return
        // Main says it's over; its 'stopped' event normally came first, and gets a moment if it didn't.
        ending.grace = setTimeout(() => {
          if (this.#ending?.id === id && gen === this.#gen) this.#end({})
        }, STOP_GRACE_MS)
      },
      (err: unknown) => {
        if (this.#ending?.id !== id || gen !== this.#gen) return
        this.#ports.cancel(id)
        this.#end({ error: codeFromError(err) })
      },
    )
    return true
  }

  #clearEnding(): void {
    const ending = this.#ending
    this.#ending = null
    if (!ending) return
    clearTimeout(ending.timer)
    if (ending.grace) clearTimeout(ending.grace)
  }

  /**
   * The session is over (it stopped, failed, lost its microphone or ran out
   * of time). Its words are tidied and delivered; an error, or nothing heard,
   * shows with its fix.
   */
  #end({ error, emptyError = 'no-speech' }: { error?: SpeechErrorCode; emptyError?: SpeechErrorCode }): void {
    this.#clearEnding()
    const raw = joinWords([...this.#finals, this.#partial])
    const delivery = this.#delivery ?? { take: null, done: [] }
    this.#delivery = delivery
    this.#session = null
    this.#finals = []
    this.#partial = ''
    const gen = ++this.#gen
    // Words heard make a "no speech" moot; other errors still say why it stopped.
    const shown = raw ? (error === 'no-speech' ? undefined : error) : (error ?? emptyError)
    const finish = (text: string): void => {
      if (this.#delivery === delivery) this.#delivery = null
      if (gen !== this.#gen || this.#disposed) return settle(delivery, null)
      this.#set(shown ? { state: 'error', ...CLEARED, error: { code: shown, copy: dictationErrorCopy(shown) } } : { state: 'idle', ...CLEARED })
      if (delivery.take) delivery.take(text)
      else if (text) this.#options.onWords?.(text)
      settle({ take: null, done: delivery.done }, null)
    }
    if (!raw) return finish('')
    this.#set({ state: 'transcribing', level: 0, reconnecting: false })
    void this.#tidy(raw).then(finish)
  }

  async #tidy(raw: string): Promise<string> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve(raw), TIDY_WAIT_MS)
    })
    let text = raw
    try {
      const tidied = await Promise.race([this.#ports.tidy(raw), late])
      if (typeof tidied === 'string') text = tidied
    } catch {
      // Untidy words beat no words.
    } finally {
      clearTimeout(timer)
    }
    if (this.#options.singleLine) text = text.replace(/\s*\n+\s*/g, ' ').trim()
    return text.trim() ? text : ''
  }

  #fail(code: SpeechErrorCode, context: { starting?: boolean; holder?: SpeechPurpose } = {}): void {
    this.#session = null
    this.#set({ state: 'error', ...CLEARED, error: { code, copy: dictationErrorCopy(code, context) } })
  }

  #heldBy(state: DictationState): SpeechPurpose | null {
    const active = this.#active
    if (!active || (state !== 'idle' && state !== 'error') || this.#own.includes(active.id)) return null
    return active.purpose
  }

  #set(patch: Partial<DictationView>): void {
    if (this.#disposed) return
    const next: DictationView = { ...this.#view, ...patch }
    next.heldBy = this.#heldBy(next.state)
    const prev = this.#view
    if ((Object.keys(next) as Array<keyof DictationView>).every((k) => next[k] === prev[k])) return
    this.#view = next
    for (const fn of [...this.#listeners]) fn()
  }
}

function settle(delivery: Delivery | null, text: string | null): void {
  if (!delivery) return
  delivery.take?.(text)
  for (const done of delivery.done) done()
}
