/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { app, clipboard, webContents as allWebContents, type WebContents } from 'electron'
import { z } from 'zod'
import type { ChatAgentEvent, MessageAttachment, QueuedMessage } from '@shared/chats'
import { parseInternalUrl } from '@shared/url'
import { SpeechError, type SpeechSession, type SpeechSessionEvent } from '@shared/speech'
import {
  HUD_SPEECH,
  TRANSCRIPTION_FIX_ERRORS,
  learningOn,
  rescuableVoiceError,
  stoppableHolder,
  type HudAction,
  type HudPayload,
  type MicHint,
  type VoiceErrorCode,
  type VoiceSettings,
} from '@shared/voice'
import type { AppContext, WindowContext } from '../features/types'
import { mainT } from '../i18n/mainT'
import { errorMessage, log } from '../log'
import { screenAccess } from '../speech/screenAccess'
import { bringForward, fixMicBlocked, fixScreenBlocked, openInAtelier, targetWindow } from './atelierNav'
import { voiceChatTap } from './chatTap'
import { cleanDictation, languageOf, type CleanupContext } from './cleanup'
import { hearing, idleHud, reduceHud, type HudEvent } from './hud'
import { LearnStore } from './learnStore'
import { observe } from './learning'
import { captureScreen, captureTab, insertText, readFocus, readPageNames, replaceFieldText, watchField, type FocusRead, type Shot, type ShotResult } from './platform'
import {
  busyHolderOf,
  checkRewrite,
  companionChat,
  fieldShape,
  hudTarget,
  joinTranscript,
  micHint,
  ownSessionBusy,
  rewriteBudget,
  rewritePrompt,
  routeCommand,
  sameField,
  sameText,
  voiceErrorFor,
  type RouteDecision,
} from './router'
import type { VoiceRuntime } from './runtime'
import { dictationOnly, voiceForCompanion } from '../decisions/uses' // DC-09, DC-12

// One hold-to-talk turn at a time (MV-01, MV-04 to MV-06): listen through
// the broker, route the text to the focused field or the companion, preview
// the reply in the HUD, read it aloud on request, then close on a countdown.
// A dictation is cleaned up before it's typed (MV-15, MV-16), a rewrite is
// checked and timed (MV-15), corrections teach it when learning is on
// (MV-17), and a turn that heard nothing says what the microphone did (MV-18).
//
// A turn let go keeps going while the next hold listens (MV-05: commands wait
// for each other, never cancel each other): the next session starts once the
// last one has ended, and the texts are typed or sent in the order spoken.

/** Coalesces streamed reply chunks into HUD updates. */
const REPLY_FLUSH_MS = 120
const PREVIEW_MAX = 1200
/** Level samples kept per turn for the microphone hint (about a minute). */
const LEVEL_SAMPLES_MAX = 600
/** How long the page's names may still take once the keys are let go. */
const NAMES_WAIT_MS = 250
/** How long a new hold waits for the last one's session to end (its last words) before asking for the microphone anyway. */
const ENDING_WAIT_MS = 12_000
/** Between tries while the voice key's own last session still holds the microphone. */
const BUSY_RETRY_MS = 250
/** A command the chat hasn't logged in this long, and that isn't waiting in its queue, didn't get through. */
const START_WAIT_MS = 30_000
/** A reply with no news from its chat for this long is shown as it stands; the chat has the rest. */
const REPLY_QUIET_MS = 5 * 60_000

export interface KeyContext {
  wc: WebContents
  win: WindowContext | null
}

interface Turn {
  id: number
  context: KeyContext
  session: Promise<SpeechSession | null>
  /** The microphone is open (the broker's begin resolved). */
  started: boolean
  /** How the hold ended: the keys let go, or the window lost focus (a permission prompt does that); null while held. */
  released: 'keys' | 'blur' | null
  /** When the hold began, to tell whether macOS asked for a permission during it. */
  at: number
  /** Where the words go; the HUD shows it while this turn is on screen. */
  target: 'field' | 'companion'
  /** The person switched the target in the HUD, so routing leaves it alone. */
  switched: boolean
  finals: string[]
  partial: string
  failed: boolean
  cancelled: boolean
  route: Promise<RouteDecision>
  focus: FocusRead | null
  shot: Promise<ShotResult | null>
  /** The settled text, once released. */
  text: string
  /** MV-16: names on the page, read while you speak into a field. */
  names: Promise<string[]>
  /** MV-18: the microphone's levels, for a turn that hears nothing. */
  levels: Array<{ rms: number; peak: number }>
  /** Settles once this turn's session has ended (or never began). */
  ended: Promise<void>
  markEnded(): void
}

interface ReplyWatch {
  turn: number
  chatId: string | null
  text: string
  started: boolean
  markdown: string
  turnId: string | null
}

type ErrorEvent = Extract<HudEvent, { type: 'error' }>

export class VoiceTurns {
  readonly #ctx: AppContext
  readonly #rt: VoiceRuntime
  #hud: HudPayload = idleHud()
  #hovered = false
  #countdown: NodeJS.Timeout | null = null
  #countdownKey = ''
  /** The hold in progress (keys down), or null. */
  #turn: Turn | null = null
  /** Every turn not finished yet: held, finishing its last words, or being typed or sent. */
  readonly #turns = new Map<number, Turn>()
  /** The last turn let go (or cancelled): the next hold's session starts once it has ended. */
  #ending: Promise<void> | null = null
  /** MV-05: turns are typed or sent one after another, in the order spoken. */
  #delivering: Promise<void> = Promise.resolve()
  #seq = 0
  #watch: ReplyWatch | null = null
  #watchTimer: NodeJS.Timeout | null = null
  #flush: NodeJS.Timeout | null = null
  #lastVoiceChat: string | null = null
  /** The last released turn's window and screenshot, so a command switched to the companion afterwards keeps its picture. */
  #released: { id: number; win: WindowContext | null; shot: Promise<ShotResult | null> } | null = null
  /** Texts sent by voice that still wait in a chat's queue. */
  readonly #waiting = new Map<string, string[]>()
  readonly #queues = new Map<string, QueuedMessage[]>()
  readonly #disposers: Array<() => void> = []
  /** MV-17: made on first use, so a browser that never dictates never reads the file. */
  #learned: LearnStore | null = null
  /** The last dictation (memory only, never from a private window), for Edit › Paste Last Dictation. */
  #last: string | null = null
  /** Counts correction watches: only the newest one's result is kept. */
  #watchSeq = 0
  /** Called when the last dictation appears or goes (the Edit menu's item). */
  onLastChanged: (() => void) | null = null
  /** Turns up to this one were dismissed: their text no longer goes into a field or a chat. */
  #dismissed = 0
  /** Field rewrites under way, by turn, so a dismiss can stop them. */
  readonly #rewrites = new Map<number, AbortController>()
  /** Errors of turns no longer on screen (a newer hold took the HUD), shown once the HUD is free. */
  readonly #missed: ErrorEvent[] = []

  constructor(ctx: AppContext, rt: VoiceRuntime) {
    this.#ctx = ctx
    this.#rt = rt
    this.#disposers.push(
      voiceChatTap.onEvent((e) => this.#onChatEvent(e)),
      voiceChatTap.onQueue((chatId, queued) => this.#onQueue(chatId, queued)),
      ctx.float.handle(HUD_SPEECH, (_kind, args) => this.#onSpeech(args)),
    )
    ctx.float.on('closed', (kind) => {
      // A hidden HUD gets no mouseleave: a pointer that was on it (the close button) must not pause the next one's countdown.
      if (kind === 'voice-hud') this.#hovered = false
      if (kind === 'voice-hud' && this.#hud.state !== 'idle' && !hearing(this.#hud.state)) this.#set({ ...this.#hud, state: 'idle', countdownMs: null }, false)
    })
  }

  hud(): HudPayload {
    return this.#hud
  }

  get speaking(): boolean {
    return this.#hud.state === 'speaking'
  }

  get busy(): boolean {
    return this.#turns.size > 0
  }

  // ── the chord ──

  start(context: KeyContext, readAloud: boolean): void {
    const v = this.#ctx.settings.get().voice
    // A hold whose key-up never came ends here. One already let go isn't touched: it finishes and still goes out.
    this.#cancelTurn()
    this.#setWatch(null)
    const id = ++this.#seq
    const provisional = v.target === 'field' ? 'field' : 'companion'
    if (!this.#ctx.float.isOpen('voice-hud')) this.#hovered = false
    this.#apply({ type: 'start', target: provisional, readAloud, sounds: v.sounds, chord: v.chord, voiceName: v.voiceName })
    this.#ctx.float.open('voice-hud', this.#hud)
    const win = context.win ?? this.#ctx.windows.fromWebContents(context.wc.id) ?? targetWindow(this.#ctx)
    const learning = learningOn(this.#ctx.settings.get(), win?.kind === 'private')
    let markEnded = (): void => undefined
    const ended = new Promise<void>((resolve) => (markEnded = resolve))
    const turn: Turn = {
      id,
      context: { wc: context.wc, win },
      session: Promise.resolve(null),
      started: false,
      released: null,
      at: Date.now(),
      target: provisional,
      switched: false,
      finals: [],
      partial: '',
      failed: false,
      cancelled: false,
      route: Promise.resolve({ kind: 'companion' }),
      focus: null,
      shot: Promise.resolve(null),
      text: '',
      names: Promise.resolve([]),
      levels: [],
      ended,
      markEnded,
    }
    this.#turn = turn
    this.#turns.set(id, turn)
    turn.session = this.#begin(turn, learning ? this.#learnStore().vocabulary() : [], this.#ending)
    turn.route = readFocus(context.wc).then((focus) => {
      turn.focus = focus
      const decision = routeCommand(v.target, focus)
      // While you speak: the page's names, only when the text is going into one of its fields.
      if (decision.kind === 'field' && v.tidy && !turn.cancelled) turn.names = readPageNames(context.wc)
      if (!turn.switched) this.#retarget(turn, hudTarget(decision))
      return decision
    })
    turn.shot = v.screenshot ? this.#screenshot(turn, v, win) : Promise.resolve(null)
    this.#rt.changed()
  }

  readAloud(): void {
    this.#apply({ type: 'read-aloud-on' })
  }

  /** The keys were let go (or the window lost focus): the turn finishes its last words, then goes out. */
  async end(readAloud: boolean, why: 'release' | 'blur' = 'release'): Promise<void> {
    const turn = this.#turn
    if (!turn) return
    this.#turn = null
    turn.released = why === 'blur' ? 'blur' : 'keys'
    this.#ending = turn.ended
    if (readAloud) this.#applyFor(turn.id, { type: 'read-aloud-on' })
    this.#applyFor(turn.id, { type: 'release' })
    this.#rt.changed()
    // Let go before the microphone opened: #begin cancels the session once it opens (or reports why it couldn't).
    if (!turn.started) return
    const session = await turn.session
    if (session) await session.stop().catch((err: unknown) => log.warn('voice', 'stop failed', { error: errorMessage(err) }))
    turn.markEnded()
    if (turn.cancelled || turn.failed) return this.#forget(turn)
    turn.text = joinTranscript(turn.finals, turn.partial)
    this.#released = { id: turn.id, win: turn.context.win, shot: turn.shot }
    if (!turn.text) {
      this.#forget(turn)
      return this.#error(turn.id, 'no-speech', undefined, undefined, micHint(turn.levels) ?? undefined)
    }
    // MV-05: a turn let go while the last one is still being typed or sent goes out after it.
    const delivery = this.#delivering.then(() => this.#deliver(turn)).finally(() => this.#forget(turn))
    this.#delivering = delivery.catch(() => undefined)
    return delivery
  }

  async #deliver(turn: Turn): Promise<void> {
    if (!this.#live(turn.id)) return
    // MV-15: what was said, tidied (fillers, taken-back words); a field gets its own fit below.
    const said = this.#clean(turn.text, { learned: this.#learning(turn.context.win)?.words() ?? [] }).text || turn.text
    this.#remember(said, turn.context.win)
    const decision = await turn.route
    if (!this.#live(turn.id)) return
    // DC-12: in auto mode a request for the companion ("open my calendar") leaves the focused field alone when a decision model is sure.
    if (turn.target === 'field' && decision.kind === 'field' && !turn.switched && this.#ctx.settings.get().voice.target === 'auto' && turn.focus) {
      const attrs = turn.focus.attrs
      const forCompanion = await voiceForCompanion(turn.text, { label: attrs?.label || attrs?.placeholder || attrs?.name || '', value: turn.focus.value }, turn.context.win?.kind === 'private')
      if (!this.#live(turn.id)) return
      if (forCompanion && turn.target === 'field') this.#retarget(turn, 'companion')
    }
    if (turn.target === 'field') {
      if (decision.kind !== 'field') return this.#error(turn.id, 'no-field', said)
      return this.#toField(turn, said)
    }
    return this.#toCompanion(turn.id, said, turn.context.win, await turn.shot)
  }

  /** Edit › Paste Last Dictation: types the last dictation into whatever has focus. */
  pasteLast(): void {
    const text = this.#last
    if (!text) return
    const wc = allWebContents.getFocusedWebContents() ?? targetWindow(this.#ctx)?.tabs.active()?.view.webContents ?? null
    if (!wc || wc.isDestroyed()) return
    void insertText(wc, text).catch((err: unknown) => log.info('voice', 'paste last dictation failed', { error: errorMessage(err) }))
  }

  get hasLast(): boolean {
    return this.#last !== null
  }

  /** MV-17: the learned list, for Settings › Voice (reads the file the first time). */
  learned(): LearnStore {
    return this.#learnStore()
  }

  #learnStore(): LearnStore {
    if (!this.#learned) {
      this.#learned = new LearnStore(this.#ctx.dataDir)
      this.#learned.onChange(() => this.#ctx.broadcast({ type: 'voice-learned' }))
    }
    return this.#learned
  }

  #remember(text: string, win: WindowContext | null): void {
    // A private window's words stay there.
    if (win?.kind === 'private') return
    const had = this.#last !== null
    this.#last = text
    if (!had) this.onLastChanged?.()
  }

  /** The language listened in, for the clean-up's language rules. */
  #language(): string {
    return languageOf(this.#ctx.settings.get().transcription.locale ?? app.getLocale())
  }

  #clean(text: string, ctx: Partial<CleanupContext>): { text: string; stages: string[] } {
    return cleanDictation(text, { language: this.#language(), ...ctx }, { tidy: this.#ctx.settings.get().voice.tidy })
  }

  /** What a turn heard so far, tidied: the words an error keeps for Copy text and Ask. */
  #heard(turn: Turn): string {
    const text = joinTranscript(turn.finals, turn.partial)
    if (!text) return ''
    return this.#clean(text, { learned: this.#learning(turn.context.win)?.words() ?? [] }).text.trim() || text
  }

  /** Esc, a new hold, a microphone opening anywhere, or dismiss: speech stops at once. */
  stopSpeech(): boolean {
    if (this.#hud.state !== 'speaking') return false
    this.#apply({ type: 'speech-ended' })
    return true
  }

  action(action: HudAction): void {
    switch (action) {
      case 'dismiss':
        // Nothing of this turn, nor of one let go before it and still on its way, reaches a field or a chat any more.
        this.#dismissed = this.#seq
        for (const abort of this.#rewrites.values()) abort.abort()
        this.#cancelTurn()
        for (const turn of [...this.#turns.values()]) this.#drop(turn)
        this.close()
        return
      case 'open-chat': {
        const chatId = this.#hud.chatId
        if (!chatId) return
        const win = targetWindow(this.#ctx)
        if (win) {
          win.send({ type: 'voice-open-chat', chatId })
          bringForward(win)
        } else openInAtelier(this.#ctx, `atelier://chat/${chatId}`)
        this.close()
        return
      }
      case 'read-aloud':
        this.#apply({ type: 'speak' })
        return
      case 'copy':
        clipboard.writeText(this.#hud.error?.text ?? this.#hud.settled)
        return
      case 'cancel-queued':
        this.#cancelQueued()
        return
      case 'switch-target':
        this.#switchTarget()
        return
      case 'hover-start':
      case 'hover-end':
        this.#hovered = action === 'hover-start'
        this.#apply({ type: 'hover', on: this.#hovered })
        return
      case 'fix':
        this.#fix()
        return
    }
  }

  /** The HUD goes away; errors that waited for it go too, so none turns up turns later. */
  close(): void {
    this.#missed.length = 0
    this.#clearCountdown()
    this.#setWatch(null)
    this.#hovered = false
    if (this.#hud.state !== 'idle') this.#set({ ...this.#hud, state: 'idle', countdownMs: null })
    this.#ctx.float.close('voice-hud')
  }

  dispose(): void {
    for (const abort of this.#rewrites.values()) abort.abort()
    this.#cancelTurn()
    for (const turn of [...this.#turns.values()]) this.#drop(turn)
    this.#clearCountdown()
    this.#setWatch(null)
    if (this.#flush) clearTimeout(this.#flush)
    this.#watchSeq++
    this.#learned?.flush()
    this.#last = null
    for (const off of this.#disposers.splice(0)) off()
  }

  // ── listening ──

  async #begin(turn: Turn, vocabulary: string[], after: Promise<void> | null): Promise<SpeechSession | null> {
    // One session at a time: the last hold's last words come in first.
    if (after) await settleWithin(after, ENDING_WAIT_MS)
    const deadline = Date.now() + ENDING_WAIT_MS
    for (;;) {
      if (turn.cancelled) {
        turn.markEnded()
        return null
      }
      let session: SpeechSession
      try {
        session = await this.#rt.broker().begin({ purpose: 'voice-command', mode: 'dictation', levels: true, ...(vocabulary.length ? { vocabulary } : {}) })
      } catch (err) {
        // The voice key's own last session is still finishing: wait a moment and ask again.
        if (ownSessionBusy(err, ['voice-command']) && Date.now() < deadline && !turn.cancelled) {
          await sleep(BUSY_RETRY_MS)
          continue
        }
        turn.markEnded()
        if (!turn.cancelled) {
          turn.failed = true
          this.#forget(turn)
          this.#error(turn.id, voiceErrorFor(err), undefined, err)
        }
        return null
      }
      // Dismissed, or let go before the microphone opened: nothing was heard, so the session goes at once.
      if (turn.cancelled || turn.released) {
        session.cancel()
        void settleWithin(session.stop(), ENDING_WAIT_MS).then(() => turn.markEnded())
        if (!turn.cancelled) this.#abandoned(turn)
        return null
      }
      turn.started = true
      session.on((e) => this.#onSession(turn, e))
      // Only now does the HUD say it listens (and play its start tone): the first words aren't lost.
      this.#applyFor(turn.id, { type: 'listening' })
      return session
    }
  }

  /** A hold let go before the microphone opened. After macOS asked for a permission (its prompt ended the hold), say it can listen now. */
  #abandoned(turn: Turn): void {
    this.#forget(turn)
    if (this.#hud.turn !== turn.id) return
    if (this.#rt.askedSince(turn.at)) {
      this.#apply({ type: 'allowed' })
      if (!this.#ctx.float.isOpen('voice-hud')) this.#ctx.float.open('voice-hud', this.#hud)
      return
    }
    // A quick press: nothing to say, unless an older turn's error waited for the HUD.
    if (!this.#showMissed()) this.close()
  }

  #onSession(turn: Turn, e: SpeechSessionEvent): void {
    if (turn.cancelled) return
    const shown = this.#hud.turn === turn.id
    switch (e.type) {
      case 'partial':
        turn.partial = e.text
        if (shown) this.#apply({ type: 'partial', text: e.text })
        return
      case 'final':
        turn.finals.push(e.text)
        turn.partial = ''
        if (shown) this.#apply({ type: 'final', text: e.text })
        return
      case 'level':
        if (shown) this.#ctx.float.send('voice-hud', { type: 'level', source: e.source, rms: e.rms, peak: e.peak })
        if (e.source === 'mic' && turn.levels.length < LEVEL_SAMPLES_MAX) turn.levels.push({ rms: e.rms, peak: e.peak })
        return
      case 'interrupted':
      case 'restored':
        // MV-08: the helper switches to another microphone and says so; the turn goes on.
        // Only the microphone itself (`capture`); recognition dropping out restarts by itself.
        if (e.source === 'mic' && e.capture && shown) this.#apply({ type: 'reconnecting', on: e.type === 'interrupted' })
        return
      case 'error': {
        const err = new SpeechError(e.code, e.message)
        if (!e.fatal) {
          // An older helper reports a lost microphone this way and goes on without one: end the turn, keep the words.
          if (e.code === 'device-missing' || e.code === 'recording-failed') this.#micLost(turn, err)
          return
        }
        if (turn.failed) return
        turn.failed = true
        // MV-04: what was heard before it failed can still be copied or sent.
        this.#error(turn.id, voiceErrorFor(err), this.#heard(turn) || undefined, err)
        return
      }
      default:
        return
    }
  }

  /** The microphone went away under an older helper: stop for the last words, then show them with the error. */
  #micLost(turn: Turn, err: SpeechError): void {
    if (turn.failed || turn.cancelled) return
    turn.failed = true
    void turn.session
      .then((s) => (s ? settleWithin(s.stop(), ENDING_WAIT_MS) : undefined))
      .then(() => {
        turn.markEnded()
        if (turn.cancelled) return
        this.#error(turn.id, 'recording-failed', this.#heard(turn) || undefined, err)
      })
  }

  /** Ends the hold in progress (its key-up never came, or it was dismissed); a turn already let go isn't touched. */
  #cancelTurn(): void {
    const turn = this.#turn
    if (!turn) return
    this.#turn = null
    this.#ending = turn.ended
    this.#drop(turn)
  }

  /** Nothing of `turn` goes out; its session ends at once. */
  #drop(turn: Turn): void {
    if (turn.cancelled) return
    turn.cancelled = true
    this.#forget(turn)
    this.#rewrites.get(turn.id)?.abort()
    void turn.session
      .then((s) => {
        if (!s) return
        s.cancel()
        return settleWithin(s.stop(), ENDING_WAIT_MS)
      })
      .then(() => turn.markEnded())
    this.#rt.changed()
  }

  #forget(turn: Turn): void {
    this.#turns.delete(turn.id)
  }

  async #screenshot(turn: Turn, v: VoiceSettings, win: WindowContext | null): Promise<ShotResult | null> {
    let result: ShotResult
    if (v.screenshotSource === 'screen') {
      const bounds = win && !win.window.isDestroyed() ? win.window.getBounds() : 'cursor'
      result = await captureScreen(bounds, this.#ctx.smoke, (capture) => this.#ctx.float.keepOutOf(capture))
    } else {
      const tab = win?.tabs.active() ?? null
      // atelier:// pages and the new tab are Atelier's own: nothing to show the model.
      if (!tab || win?.tabs.isChromeDrawn(tab)) return null
      result = await captureTab(this.#rt.masker(), tab.id)
    }
    if (!result.ok && !turn.cancelled) {
      // Allowed in System Settings since launch: only a relaunch lets this process capture.
      const relaunch = result.reason === 'screen-missing' && !this.#ctx.smoke && (await screenAccess().status().catch(() => null)) === 'relaunch'
      this.#applyFor(turn.id, { type: 'notice', notice: relaunch ? 'screen-relaunch' : result.reason })
    }
    return result
  }

  // ── routing ──

  /** Where a turn goes, mirrored in the HUD while it shows that turn. */
  #retarget(turn: Turn, target: 'field' | 'companion'): void {
    turn.target = target
    this.#applyFor(turn.id, { type: 'target', target })
  }

  async #toField(turn: Turn, said: string): Promise<void> {
    const v = this.#ctx.settings.get().voice
    const wc = turn.context.wc
    const focus = turn.focus
    const store = this.#learning(turn.context.win)
    const host = hostOf(wc)
    // MV-15, MV-16: tidied, with the page's names and what was learned, and fitted to the text around the caret.
    const names = v.tidy ? await Promise.race([turn.names, new Promise<string[]>((resolve) => setTimeout(() => resolve([]), NAMES_WAIT_MS))]) : []
    if (!this.#live(turn.id)) return
    const cleaned = this.#clean(turn.text, {
      before: focus?.before ?? null,
      after: focus?.after ?? null,
      ...fieldShape(focus),
      names,
      learned: store?.words() ?? [],
      habits: store?.habits(host) ?? null,
    })
    if (cleaned.stages.length) log.debug('voice', 'dictation cleaned', { stages: cleaned.stages.join(',') })
    const typed = cleaned.text || said
    // DC-09: plain dictation skips the rewrite when a decision model is sure; edit requests still wait on the companion.
    const dictated = v.rewriteField && focus ? await dictationOnly(turn.text, focus.value, turn.context.win?.kind === 'private') : false
    if (!this.#live(turn.id)) return
    if (v.rewriteField && focus && !dictated) return this.#rewrite(turn, focus, said, typed)
    try {
      // Time has passed since the hold began: the words go only into the field they were spoken for.
      if (!(await this.#stillFocused(wc, focus, false))) return this.#error(turn.id, 'insert-failed', said)
      if (!this.#live(turn.id)) return
      await insertText(wc, typed)
      this.#applyFor(turn.id, { type: 'inserted', how: 'typed', text: typed.trim() })
      this.#remember(typed.trim(), turn.context.win)
    } catch (err) {
      return this.#error(turn.id, 'insert-failed', said, err)
    }
    if (store && focus) this.#watchCorrections(wc, store, typed, focus.value, host)
  }

  /** MV-15: the model rewrites the field, within a time budget; a rewrite that adds what wasn't said never reaches it. */
  async #rewrite(turn: Turn, focus: FocusRead, said: string, typed: string): Promise<void> {
    const wc = turn.context.wc
    this.#applyFor(turn.id, { type: 'rewriting' })
    const abort = new AbortController()
    this.#rewrites.set(turn.id, abort)
    const timer = setTimeout(() => abort.abort(), rewriteBudget(focus.value.length))
    let out: string
    try {
      const { system, prompt } = rewritePrompt(focus.value, said)
      out = await this.#ctx.quick.text({ system, prompt, maxTokens: 2000, signal: abort.signal })
    } catch (err) {
      // Dismissed: nothing to say.
      if (!this.#live(turn.id)) return
      // Out of time: the field stays as it was, and what you said can still be copied or sent.
      if (abort.signal.aborted) return this.#error(turn.id, 'rewrite-slow', said, err)
      return this.#error(turn.id, voiceErrorFor(err), said, err)
    } finally {
      clearTimeout(timer)
      if (this.#rewrites.get(turn.id) === abort) this.#rewrites.delete(turn.id)
    }
    if (!this.#live(turn.id)) return
    const check = checkRewrite(focus.value, said, out, focus.length)
    try {
      if (check.ok) {
        // The rewrite took a while: it replaces the field only while that field has focus and still holds what it had.
        if (!(await this.#stillFocused(wc, focus, true))) return this.#error(turn.id, 'insert-failed', check.text)
        if (!this.#live(turn.id)) return
        await replaceFieldText(wc, check.text)
        this.#applyFor(turn.id, { type: 'inserted', how: 'rewritten', text: check.text })
        return
      }
      log.info('voice', 'rewrite set aside', { reason: check.reason })
      // Dictation the model got wrong is typed as it was said; an edit it got wrong leaves the field alone.
      if (!check.append) return this.#error(turn.id, check.reason === 'field-too-long' ? 'rewrite-too-long' : 'rewrite-unsure', said)
      if (!(await this.#stillFocused(wc, focus, false))) return this.#error(turn.id, 'insert-failed', said)
      if (!this.#live(turn.id)) return
      await insertText(wc, typed)
      this.#applyFor(turn.id, { type: 'inserted', how: 'typed', text: typed.trim() })
    } catch (err) {
      this.#error(turn.id, 'insert-failed', said, err)
    }
  }

  /**
   * Whether the field the hold began in still has focus: the same field, and for a rewrite (`whole`) the same text,
   * since select-all then replaces it. A read that fails counts as moved for a rewrite only.
   */
  async #stillFocused(wc: WebContents, before: FocusRead | null, whole: boolean): Promise<boolean> {
    if (!before) return true
    const now = await readFocus(wc)
    if (!now) return !whole
    return sameField(before, now, whole)
  }

  /** Whether turn `id` may still type or send: it wasn't dismissed. */
  #live(id: number): boolean {
    return id > this.#dismissed
  }

  /** The learning store when learning (and AI) is on and the window isn't private; null otherwise. */
  #learning(win: WindowContext | null): LearnStore | null {
    return learningOn(this.#ctx.settings.get(), win?.kind === 'private') ? this.#learnStore() : null
  }

  /** MV-17: after a dictation, what the person changes in the field (only while learning is on). */
  #watchCorrections(wc: WebContents, store: LearnStore, typed: string, fieldBefore: string, host: string | null): void {
    const seq = ++this.#watchSeq
    void watchField(wc, typed).then((after) => {
      // A newer dictation's watch has the field now; learning (or AI) may have been turned off meanwhile.
      if (seq !== this.#watchSeq || after === null || !learningOn(this.#ctx.settings.get(), false)) return
      const o = observe(typed, fieldBefore, after)
      if (o) store.add(o, host)
    })
  }

  async #toCompanion(id: number, said: string, win: WindowContext | null, shot: ShotResult | null): Promise<void> {
    // The chat logs the text trimmed ("… new paragraph" leaves line breaks at the end): the reply is matched on the same.
    const text = said.trim()
    const ready = await this.#ctx.quick.ready().catch(() => ({ ok: false }))
    if (!this.#live(id)) return
    if (!ready.ok) return this.#error(id, 'no-engine', text)
    const attachments: MessageAttachment[] = shot?.ok ? [this.#attachment(shot.shot)] : []
    const tab = win?.tabs.active() ?? null
    const route = parseInternalUrl(tab?.internalUrl ?? '')
    // CH-30, SH-32b: in a private window a voice turn goes to a private chat only, so nothing from it reaches a saved one.
    const inPrivate = win?.kind === 'private'
    const last = this.#lastVoiceChat
    const target = companionChat({
      chatPage: route?.page === 'chat' ? route.id : null,
      lastVoiceChat: inPrivate && last && this.#ctx.agent.privateState(last) === null ? null : last,
      tabChat: tab?.agentChatId ?? null,
      isViewed: (chat) => this.#ctx.agent.isViewed(chat),
    })
    // A turn no longer on screen (a newer hold has the HUD) still goes to the chat; only the HUD's turn is followed.
    const watching = this.#hud.turn === id
    if (watching) this.#setWatch({ turn: id, chatId: target?.chatId ?? null, text, started: false, markdown: '', turnId: null })
    let chatId: string
    let queued = false
    try {
      if (target) {
        chatId = target.chatId
        queued = this.#ctx.agent.send(chatId, text, attachments).queued
      } else {
        chatId = this.#ctx.agent.start(text, inPrivate ? { private: true } : {}, attachments)
      }
    } catch (err) {
      if (watching) this.#setWatch(null)
      return this.#error(id, 'failed', text, err)
    }
    const watch = watching && this.#watch?.turn === id ? this.#watch : null
    if (watch) watch.chatId = chatId
    this.#lastVoiceChat = chatId
    if (queued) this.#waiting.set(chatId, [...(this.#waiting.get(chatId) ?? []), text])
    if ((!target || target.openPanel) && win) win.send({ type: 'voice-open-chat', chatId })
    if (!watch) return
    let companionId = ''
    try {
      companionId = this.#ctx.agent.view(chatId).setup.companionId
    } catch {
      // The float shows the active companion.
    }
    this.#apply({ type: 'sent', chatId, companionId, queued: queued ? Math.max(1, this.#queues.get(chatId)?.length ?? 1) : 0 })
    if (watch.started) this.#apply({ type: 'reply-started' })
    this.#armWatch()
  }

  #attachment(shot: Shot): MessageAttachment {
    return { kind: 'image', mediaType: 'image/jpeg', data: shot.data, label: mainT('voice.screenshot.label'), masked: true }
  }

  // ── the reply (from the chat's own events) ──

  #onChatEvent({ chatId, event }: ChatAgentEvent): void {
    const watch = this.#watch
    if (!watch || this.#hud.turn !== watch.turn) return
    if (!watch.started) {
      if (event.type === 'user-message' && sameText(event.text, watch.text) && (watch.chatId === null || watch.chatId === chatId)) {
        watch.started = true
        watch.chatId = chatId
        this.#dropWaiting(chatId, watch.text)
        if (this.#hud.chatId) this.#apply({ type: 'reply-started' })
        this.#armWatch()
        return
      }
      if (watch.chatId === null || chatId !== watch.chatId) return
      this.#armWatch()
      // Failed before the chat logged it (an attachment it couldn't read, AI turned off): the words can be copied or sent again.
      // While it waits in the queue, the run ahead of it is what these events are about.
      const failed = event.type === 'error' || (event.type === 'status' && event.status === 'idle')
      if (failed && !this.#waitingIn(chatId, watch.text)) {
        this.#setWatch(null)
        this.#error(watch.turn, 'failed', watch.text, event.type === 'error' ? new Error(event.message) : undefined)
      }
      return
    }
    if (chatId !== watch.chatId) return
    this.#armWatch()
    switch (event.type) {
      case 'text-delta':
        if (watch.turnId && watch.turnId !== event.turnId && watch.markdown) watch.markdown += '\n\n'
        watch.turnId = event.turnId
        watch.markdown += event.text
        this.#scheduleFlush()
        return
      case 'source':
        this.#apply({ type: 'citation', title: event.title, url: event.url })
        return
      case 'error':
        this.#setWatch(null)
        this.#error(watch.turn, 'failed', undefined, new Error(event.message))
        return
      case 'status':
        if (event.status === 'running') return
        if (event.status === 'awaiting-approval') watch.markdown += `${watch.markdown ? '\n\n' : ''}_${mainT('voice.hud.needsYou')}_`
        this.#finishReply()
        return
      case 'stopped':
        this.#finishReply()
        return
      default:
        return
    }
  }

  #setWatch(watch: ReplyWatch | null): void {
    this.#watch = watch
    if (!watch && this.#watchTimer) {
      clearTimeout(this.#watchTimer)
      this.#watchTimer = null
    }
  }

  /** The safety net: a command that never reaches its chat fails, and a reply whose chat goes quiet is shown as it stands. */
  #armWatch(): void {
    if (this.#watchTimer) clearTimeout(this.#watchTimer)
    this.#watchTimer = null
    const watch = this.#watch
    if (!watch) return
    this.#watchTimer = setTimeout(() => this.#watchQuiet(watch), watch.started ? REPLY_QUIET_MS : START_WAIT_MS)
  }

  #watchQuiet(watch: ReplyWatch): void {
    this.#watchTimer = null
    if (this.#watch !== watch || this.#hud.turn !== watch.turn) return
    if (watch.started) return this.#finishReply()
    // MV-05: still waiting behind the command before it.
    if (watch.chatId && this.#waitingIn(watch.chatId, watch.text)) return this.#armWatch()
    log.info('voice', 'a command never reached its chat')
    this.#setWatch(null)
    this.#error(watch.turn, 'failed', watch.text)
  }

  #waitingIn(chatId: string, text: string): boolean {
    return (this.#waiting.get(chatId) ?? []).some((t) => sameText(t, text))
  }

  #scheduleFlush(): void {
    if (this.#flush) return
    this.#flush = setTimeout(() => {
      this.#flush = null
      const watch = this.#watch
      if (watch) this.#apply({ type: 'reply', markdown: preview(watch.markdown) })
    }, REPLY_FLUSH_MS)
  }

  #finishReply(): void {
    const watch = this.#watch
    if (!watch) return
    if (this.#flush) clearTimeout(this.#flush)
    this.#flush = null
    this.#setWatch(null)
    this.#apply({ type: 'reply', markdown: preview(watch.markdown) })
    this.#apply({ type: 'reply-done' })
  }

  #onQueue(chatId: string, queued: QueuedMessage[]): void {
    this.#queues.set(chatId, queued)
    const mine = this.#waiting.get(chatId)
    if (mine) {
      const still = mine.filter((text) => queued.some((q) => q.text === text))
      if (still.length) this.#waiting.set(chatId, still)
      else this.#waiting.delete(chatId)
    }
    // The command ahead of this one failed, so the chat holds the queue: say so instead of waiting on.
    const watch = this.#watch
    if (watch && !watch.started && watch.chatId === chatId && this.#hud.turn === watch.turn) {
      const held = queued.find((q) => sameText(q.text, watch.text))
      if (held?.failed) {
        this.#setWatch(null)
        this.#error(watch.turn, 'failed', watch.text, new Error(held.failed))
        return
      }
    }
    if (this.#hud.chatId === chatId && this.#hud.state === 'thinking') this.#apply({ type: 'queued', count: queued.length })
  }

  #dropWaiting(chatId: string, text: string): void {
    const mine = this.#waiting.get(chatId)
    if (!mine) return
    const i = mine.findIndex((t) => sameText(t, text))
    if (i >= 0) mine.splice(i, 1)
    if (!mine.length) this.#waiting.delete(chatId)
  }

  /** Cancel removes the voice commands still waiting in this chat's queue. */
  #cancelQueued(): void {
    const chatId = this.#hud.chatId
    if (!chatId) return
    const mine = this.#waiting.get(chatId) ?? []
    for (const q of this.#queues.get(chatId) ?? []) {
      if (!mine.includes(q.text)) continue
      try {
        this.#ctx.agent.editQueued(chatId, q.id, null)
      } catch (err) {
        log.warn('voice', 'cancel queued failed', { error: errorMessage(err) })
      }
    }
    this.#waiting.delete(chatId)
    this.#setWatch(null)
    this.close()
  }

  #switchTarget(): void {
    const p = this.#hud
    if (hearing(p.state)) {
      const target = p.target === 'field' ? 'companion' : 'field'
      const turn = this.#turns.get(p.turn)
      if (turn) {
        turn.switched = true
        this.#retarget(turn, target)
      } else this.#apply({ type: 'target', target })
      return
    }
    // A command that could not be typed or sent (no field, failed insert, a rewrite set aside, a lost microphone) can still go to the companion.
    if (p.state === 'error' && p.error?.text && rescuableVoiceError(p.error.code)) {
      const released = this.#released?.id === p.turn ? this.#released : null
      const win = released?.win ?? targetWindow(this.#ctx)
      const text = p.error.text
      this.#set({ ...p, state: 'transcribing', target: 'companion', settled: text, error: null, countdownMs: null })
      void (released?.shot ?? Promise.resolve(null)).then((shot) => this.#toCompanion(p.turn, text, win, shot))
    }
  }

  #fix(): void {
    const error = this.#hud.error
    const code = error?.code
    // Asks macOS when it never has, else opens the pane for what is off now; holding the keys again retries.
    if (code === 'mic-blocked') void fixMicBlocked(this.#rt.broker(), this.#rt.blockedPane())
    else if (code === 'no-engine') openInAtelier(this.#ctx, 'atelier://settings/model')
    else if (code === 'another-recording') {
      const meetingId = this.#rt.recordingMeeting()
      if (meetingId) openInAtelier(this.#ctx, `atelier://meetings/${meetingId}`)
    } else if (code === 'mic-busy' && stoppableHolder(error?.holder)) this.#rt.stopHolder(error.holder)
    else if (code && TRANSCRIPTION_FIX_ERRORS.includes(code)) openInAtelier(this.#ctx, 'atelier://settings/transcription')
    else if (!code && (this.#hud.notice === 'screen-missing' || this.#hud.notice === 'screen-relaunch')) void fixScreenBlocked()
    this.close()
  }

  #onSpeech(args: unknown[]): void {
    const parsed = z.enum(['started', 'boundary', 'ended', 'failed']).safeParse(args[0])
    if (!parsed.success) return
    if (parsed.data === 'ended' || parsed.data === 'failed') this.#apply({ type: 'speech-ended' })
  }

  // ── payload plumbing ──

  /** Turn `id` failed. On screen it shows now; a turn a newer hold has taken the HUD from shows once the HUD is free. */
  #error(id: number, code: VoiceErrorCode, text?: string, err?: unknown, hint?: MicHint): void {
    if (err) log.info('voice', 'turn failed', { code, error: errorMessage(err) })
    if (err instanceof SpeechError && (err.code === 'mic-denied' || err.code === 'speech-denied')) this.#rt.noteBlocked(err.code)
    const holder = code === 'mic-busy' ? busyHolderOf(err) : undefined
    const e: ErrorEvent = { type: 'error', code, ...(text ? { text } : {}), ...(hint ? { hint } : {}), ...(holder ? { holder } : {}) }
    if (this.#hud.turn !== id && this.#hud.state !== 'idle') {
      this.#missed.push(e)
      return
    }
    this.#apply(e)
    if (!this.#ctx.float.isOpen('voice-hud')) this.#ctx.float.open('voice-hud', this.#hud)
  }

  /** The next error a newer turn kept off the HUD, once that turn is done showing; false when there is none. */
  #showMissed(): boolean {
    const next = this.#missed.shift()
    if (!next) return false
    this.#apply(next)
    if (!this.#ctx.float.isOpen('voice-hud')) this.#ctx.float.open('voice-hud', this.#hud)
    return true
  }

  /** Applies `e` while the HUD shows turn `id`; a turn no longer on screen changes nothing there. */
  #applyFor(id: number, e: HudEvent): void {
    if (this.#hud.turn === id) this.#apply(e)
  }

  #apply(e: HudEvent): void {
    this.#set(reduceHud(this.#hud, e, this.#hovered))
  }

  #set(next: HudPayload, push = true): void {
    const was = this.#hud
    this.#hud = next
    if (push) this.#ctx.float.update('voice-hud', next)
    this.#syncCountdown()
    if (was.state !== next.state || was.queued !== next.queued || was.chatId !== next.chatId || was.target !== next.target) this.#rt.changed()
  }

  #syncCountdown(): void {
    const p = this.#hud
    const key = p.countdownMs === null ? '' : `${p.turn}:${p.state}:${p.countdownMs}`
    if (key === this.#countdownKey) return
    this.#clearCountdown()
    this.#countdownKey = key
    if (p.countdownMs === null) return
    this.#countdown = setTimeout(() => {
      this.#countdown = null
      this.#countdownKey = ''
      if (!this.#showMissed()) this.close()
    }, p.countdownMs)
  }

  #clearCountdown(): void {
    if (this.#countdown) clearTimeout(this.#countdown)
    this.#countdown = null
    this.#countdownKey = ''
  }
}

/** `p` settled, or `ms` passed: whichever comes first (never rejects). */
function settleWithin(p: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  return Promise.race([
    p.then(
      () => undefined,
      () => undefined,
    ),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms)
    }),
  ]).finally(() => clearTimeout(timer))
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** The site a field is on, for its habits (MV-17): http(s) hosts only, never the address. */
function hostOf(wc: WebContents): string | null {
  try {
    const url = new URL(wc.getURL())
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.host : null
  } catch {
    return null
  }
}

/** The HUD previews the start of a long reply; the chat has the rest. */
function preview(markdown: string): string {
  const text = markdown.trim()
  if (text.length <= PREVIEW_MAX) return text
  const cut = text.slice(0, PREVIEW_MAX)
  const end = Math.max(cut.lastIndexOf('\n\n'), cut.lastIndexOf('. '))
  return `${(end > PREVIEW_MAX / 2 ? cut.slice(0, end + 1) : cut).trimEnd()} …`
}
