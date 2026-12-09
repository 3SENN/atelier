/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { BrowserWindow, type Input } from 'electron'
import { z } from 'zod'
import type { MessageAttachment } from '@shared/chats'
import { chatUrl } from '@shared/url'
import { LAUNCHER_ACTIONS, LAUNCHER_PRESENCE, QUICK_ASK_SIGNALS, TRANSCRIPTION_FIX_ERRORS, stoppableHolder, type LauncherPayload, type QuickAskSignal, type VoiceErrorCode } from '@shared/voice'
import { SpeechError, type SpeechSession, type SpeechSessionEvent } from '@shared/speech'
import type { AppContext } from '../features/types'
import { mainT } from '../i18n/mainT'
import { errorMessage, log } from '../log'
import { screenAccess } from '../speech/screenAccess'
import { fixMicBlocked, fixScreenBlocked, openInAtelier } from './atelierNav'
import { matchesChord } from './keys'
import { closedLauncher, launcherHearing, launcherKeyAction, reduceLauncher, type LauncherEvent } from './launcher'
import { captureScreen, type Shot } from './platform'
import { busyHolderOf, ownSessionBusy, voiceErrorFor } from './router'
import type { VoiceRuntime } from './runtime'

// The quick-ask launcher (MV-02, MV-03): a float at the bottom centre
// of the cursor's display that listens straight away, shows the words as
// they come, and sends them to a new chat in a foreground tab. Opened by the
// global shortcut (outside Atelier) or voice.launcherToggle.

/** How long "working" shows before the launcher steps aside for the chat. */
const WORKING_MS = 700
const TEXT_MAX = 20_000
/** Listening stops by itself after this long without a word, so the microphone is free for dictation, the voice key and meetings… */
export const LAUNCHER_SILENCE_MS = 8000
/** …and once the launcher has been out of focus this long. */
export const LAUNCHER_UNFOCUSED_MS = 4000
/** How long a listen keeps asking while voice's own last session (this launcher's, or the voice key's) still holds the microphone. */
const BUSY_WAIT_MS = 12_000
const BUSY_RETRY_MS = 250

export class QuickAsk {
  readonly #ctx: AppContext
  readonly #rt: VoiceRuntime
  #payload: LauncherPayload = closedLauncher()
  #open = false
  #session: SpeechSession | null = null
  #sessionSeq = 0
  #shot: Shot | null = null
  /** The app that was in front when the launcher opened, to hand focus back to. */
  #frontPid: number | null = null
  #keysWired: number | null = null
  #focusWired: number | null = null
  /** The "working" pause before the launcher hides; a launcher opened again meanwhile clears it. */
  #working: NodeJS.Timeout | null = null
  #silence: NodeJS.Timeout | null = null
  #unfocused: NodeJS.Timeout | null = null
  readonly #disposers: Array<() => void> = []
  /** DS-68: whether the chrome last heard "typing" from this launcher, so closing it puts companions back at rest. */
  #presenceTyping = false

  constructor(ctx: AppContext, rt: VoiceRuntime) {
    this.#ctx = ctx
    this.#rt = rt
    const [submit, type, screenshot, dismiss, listen, fix] = LAUNCHER_ACTIONS
    this.#disposers.push(
      ctx.float.handle(submit, (_k, args) => this.#submit(args)),
      ctx.float.handle(type, (_k, args) => this.#type(args)),
      ctx.float.handle(screenshot, (_k, args) => this.#screenshot(args)),
      ctx.float.handle(dismiss, () => this.hide(true)),
      ctx.float.handle(listen, () => this.#listen()),
      ctx.float.handle(fix, () => this.#fix()),
      ctx.float.handle(LAUNCHER_PRESENCE, (_k, args) => this.#presence(args)),
    )
    ctx.float.on('closed', (kind) => {
      if (kind !== 'launcher' || !this.#open) return
      this.#open = false
      this.#stopSession(true)
      this.#rt.changed()
    })
  }

  get isOpen(): boolean {
    return this.#open
  }

  payload(): LauncherPayload {
    return this.#payload
  }

  /** The launcher key: open, stop listening, or hide; a running meeting's transcript opens instead. */
  toggle(): void {
    const meetingId = this.#rt.recordingMeeting()
    if (meetingId && !this.#open) {
      openInAtelier(this.#ctx, `atelier://meetings/${meetingId}`)
      return
    }
    const action = launcherKeyAction(this.#open, this.#payload)
    if (action === 'open') void this.#openLauncher()
    else if (action === 'stop') void this.stopListening()
    else this.hide(true)
  }

  hide(returnFocus: boolean): void {
    this.#clearWorking()
    if (!this.#open) return
    this.#open = false
    if (this.#presenceTyping) this.#relayPresence('idle', null)
    this.#stopSession(true)
    this.#ctx.float.close('launcher')
    const pid = this.#frontPid
    this.#frontPid = null
    if (returnFocus && pid !== null) {
      try {
        this.#rt.broker().activate(pid)
      } catch {
        // No helper: macOS picks the next app itself.
      }
    }
    this.#rt.changed()
  }

  dispose(): void {
    this.#clearWorking()
    this.#stopSession(true)
    for (const off of this.#disposers.splice(0)) off()
  }

  #clearWorking(): void {
    if (this.#working) clearTimeout(this.#working)
    this.#working = null
  }

  async #openLauncher(): Promise<void> {
    const v = this.#ctx.settings.get().voice
    // The last send's "working" pause must not close this opening.
    this.#clearWorking()
    this.#open = true
    this.#shot = null
    // Only an app outside Atelier gets focus back; inside Atelier it stays where it was.
    this.#frontPid = null
    if (!BrowserWindow.getFocusedWindow()) {
      this.#frontPid = await this.#rt
        .broker()
        .frontmost()
        .then((f) => f?.pid ?? null)
        .catch(() => null)
    }
    if (!this.#open) return
    this.#apply({ type: 'open', attach: v.launcherScreenshot, screenshot: null, screenshotBlocked: false, chord: v.chord, sounds: v.sounds })
    this.#ctx.float.open('launcher', this.#payload)
    this.#wireKeys()
    this.#rt.changed()
    const listening = this.#listen()
    // The float has content protection (or hides for the capture), so capturing after it shows never includes it.
    if (v.launcherScreenshot) await this.#capture(true)
    await listening
  }

  async #capture(attach: boolean): Promise<void> {
    const result = await captureScreen('cursor', this.#ctx.smoke, (capture) => this.#ctx.float.keepOutOf(capture))
    if (result.ok) this.#shot = result.shot
    const blocked = !result.ok && result.reason === 'screen-missing' && !this.#ctx.smoke
    // On in System Settings since launch: the chip offers a relaunch instead of the pane.
    const relaunch = blocked && (await screenAccess().status().catch(() => null)) === 'relaunch'
    if (!this.#open) return
    this.#apply({ type: 'shot', screenshot: this.#shot?.thumbnail ?? null, blocked, relaunch, attach })
  }

  /** Inside the launcher the launcher key arrives as a key event (the global shortcut is off while Atelier has focus). */
  #wireKeys(): void {
    const win = this.#ctx.float.window('launcher')
    if (!win) return
    if (this.#focusWired !== win.id) {
      this.#focusWired = win.id
      // Out of focus for a while (you went back to another app): listening stops, so the microphone is free again.
      win.on('blur', () => this.#armUnfocused())
      win.on('focus', () => this.#clearUnfocused())
    }
    if (this.#keysWired === win.webContents.id) return
    this.#keysWired = win.webContents.id
    win.webContents.on('before-input-event', (event, input: Input) => {
      const v = this.#ctx.settings.get().voice
      if (input.type !== 'keyDown' || input.isAutoRepeat || !matchesChord(input, v.chord, v.readAloudModifier)) return
      event.preventDefault()
      this.toggle()
    })
  }

  async #listen(): Promise<void> {
    if (!this.#open) return
    this.#stopSession(true)
    this.#apply({ type: 'listen' })
    const seq = ++this.#sessionSeq
    const deadline = Date.now() + BUSY_WAIT_MS
    for (;;) {
      let session: SpeechSession
      try {
        session = await this.#rt.broker().begin({ purpose: 'launcher', mode: 'dictation', levels: true })
      } catch (err) {
        if (seq !== this.#sessionSeq) return
        // Voice's own last session (this launcher's, or a hold's) is still finishing: ask again in a moment.
        if (ownSessionBusy(err, ['launcher', 'voice-command']) && Date.now() < deadline && this.#open) {
          await new Promise((resolve) => setTimeout(resolve, BUSY_RETRY_MS))
          if (seq !== this.#sessionSeq) return
          continue
        }
        log.info('voice', 'launcher could not listen', { error: errorMessage(err) })
        if (err instanceof SpeechError) this.#noteBlocked(err.code)
        const holder = busyHolderOf(err)
        this.#apply({ type: 'error', code: voiceErrorFor(err), ...(holder ? { holder } : {}) })
        return
      }
      if (seq !== this.#sessionSeq || !this.#open) {
        session.cancel()
        return
      }
      this.#session = session
      session.on((e) => this.#onSession(seq, session, e))
      // Only now is it listening (and its start tone plays): the first words aren't lost.
      this.#apply({ type: 'listening' })
      this.#armSilence()
      const win = this.#ctx.float.window('launcher')
      if (win && !win.isDestroyed() && win.isVisible() && !win.isFocused()) this.#armUnfocused()
      return
    }
  }

  /** A listening session's events; a newer listen (or a stop that cancelled it) moves `seq` on and they no longer count. */
  #onSession(seq: number, session: SpeechSession, e: SpeechSessionEvent): void {
    if (seq !== this.#sessionSeq) return
    switch (e.type) {
      case 'partial':
        this.#apply({ type: 'partial', text: e.text })
        this.#armSilence()
        return
      case 'final':
        this.#apply({ type: 'final', text: e.text })
        this.#armSilence()
        return
      case 'level':
        this.#ctx.float.send('launcher', { type: 'level', source: e.source, rms: e.rms, peak: e.peak })
        return
      case 'interrupted':
      case 'restored':
        // MV-08: the helper switches to another microphone and says so.
        // Only the microphone itself (`capture`); recognition dropping out restarts by itself.
        if (e.source === 'mic' && e.capture) this.#apply({ type: 'reconnecting', on: e.type === 'interrupted' })
        return
      case 'error':
        if (!e.fatal) {
          // An older helper reports a lost microphone this way and goes on without one: stop, keep the words, say so.
          if (e.code === 'device-missing' || e.code === 'recording-failed') void this.#micLost(seq, session)
          return
        }
        this.#session = null
        this.#clearListenTimers()
        this.#noteBlocked(e.code)
        this.#apply({ type: 'error', code: voiceErrorFor({ code: e.code }) })
        return
      default:
        return
    }
  }

  async #micLost(seq: number, session: SpeechSession): Promise<void> {
    this.#clearListenTimers()
    await session.stop().catch(() => undefined)
    if (seq !== this.#sessionSeq) return
    this.#session = null
    this.#apply({ type: 'error', code: 'recording-failed' })
  }

  /** After a stretch without a word, listening stops by itself (the text stays to edit and send). */
  #armSilence(): void {
    if (this.#silence) clearTimeout(this.#silence)
    this.#silence = setTimeout(() => {
      this.#silence = null
      if (this.#open && this.#payload.state === 'listening') void this.stopListening()
    }, LAUNCHER_SILENCE_MS)
  }

  #armUnfocused(): void {
    if (this.#unfocused || !this.#open || !launcherHearing(this.#payload.state)) return
    this.#unfocused = setTimeout(() => {
      this.#unfocused = null
      if (this.#open && launcherHearing(this.#payload.state)) void this.stopListening()
    }, LAUNCHER_UNFOCUSED_MS)
  }

  #clearUnfocused(): void {
    if (this.#unfocused) clearTimeout(this.#unfocused)
    this.#unfocused = null
  }

  #clearListenTimers(): void {
    if (this.#silence) clearTimeout(this.#silence)
    this.#silence = null
    this.#clearUnfocused()
  }

  /** Remembers which permission a mic-blocked error came from, so the fix opens that pane (as hold-to-talk does). */
  #noteBlocked(code: string): void {
    if (code === 'mic-denied' || code === 'speech-denied') this.#rt.noteBlocked(code)
  }

  /** Stops listening and shows the text to edit. The words the helper sends while it stops still land. */
  async stopListening(): Promise<void> {
    this.#clearListenTimers()
    const session = this.#session
    if (!session) {
      // Still starting: the session that opens is let go at once.
      if (!launcherHearing(this.#payload.state)) return
      this.#sessionSeq++
      this.#apply({ type: 'stop' })
      this.#apply({ type: 'stopped' })
      return
    }
    const seq = this.#sessionSeq
    this.#apply({ type: 'stop' })
    await session.stop().catch(() => undefined)
    // A newer listen, typing or closing took over meanwhile.
    if (seq !== this.#sessionSeq) return
    this.#session = null
    this.#apply({ type: 'stopped' })
  }

  #stopSession(cancel: boolean): void {
    this.#sessionSeq++
    this.#clearListenTimers()
    const session = this.#session
    this.#session = null
    if (session && cancel) session.cancel()
  }

  #type(args: unknown[]): void {
    void args
    this.#stopSession(true)
    this.#apply({ type: 'type' })
  }

  async #screenshot(args: unknown[]): Promise<void> {
    const on = z.boolean().safeParse(args[0])
    if (!on.success) return
    // The choice is remembered for next time (MV-03).
    this.#ctx.settings.update({ voice: { launcherScreenshot: on.data } })
    if (on.data && this.#payload.screenshotBlocked) await this.#fixScreen()
    else if (on.data && !this.#shot) await this.#capture(true)
    else this.#apply({ type: 'attach', on: on.data })
  }

  /** The blocked chip: macOS asks the first time (then the chip tries again), later System Settings or a relaunch. */
  async #fixScreen(): Promise<void> {
    const result = await fixScreenBlocked()
    if (result === 'opened') this.hide(false)
    else if (result !== 'relaunched' && this.#open) await this.#capture(true)
  }

  async #submit(args: unknown[]): Promise<void> {
    const parsed = z.tuple([z.string().max(TEXT_MAX), z.boolean()]).safeParse(args.slice(0, 2))
    if (!parsed.success) return
    const [text, attach] = parsed.data
    this.#stopSession(true)
    this.#apply({ type: 'type' })
    this.#apply({ type: 'edit', text })
    this.#apply({ type: 'attach', on: attach })
    this.#apply({ type: 'send' })
    if (this.#payload.state !== 'sending') return
    const ready = await this.#ctx.quick.ready().catch(() => ({ ok: false }))
    if (!ready.ok) return this.#fail('no-engine')
    const attachments: MessageAttachment[] =
      this.#payload.attachScreenshot && this.#shot ? [{ kind: 'image', mediaType: 'image/jpeg', data: this.#shot.data, label: mainT('voice.screenshot.label'), masked: false }] : []
    let chatId: string
    try {
      chatId = this.#ctx.agent.start(text.trim(), {}, attachments)
    } catch (err) {
      log.warn('voice', 'launcher send failed', { error: errorMessage(err) })
      return this.#fail('failed')
    }
    if (!openInAtelier(this.#ctx, chatUrl(chatId))) return this.#fail('failed')
    this.#apply({ type: 'sent' })
    this.#frontPid = null
    this.#clearWorking()
    this.#working = setTimeout(() => {
      this.#working = null
      this.hide(false)
    }, WORKING_MS)
  }

  /** DS-68: the launcher's composer is a presence input; every window's companions react to it. */
  #presence(args: unknown[]): void {
    const parsed = z.tuple([z.enum(QUICK_ASK_SIGNALS), z.string().regex(/^[A-Za-z0-9-]{1,64}$/).nullable()]).safeParse(args.slice(0, 2))
    if (!parsed.success || !this.#open) return
    this.#relayPresence(parsed.data[0], parsed.data[1])
  }

  #relayPresence(signal: QuickAskSignal, companionId: string | null): void {
    this.#presenceTyping = signal === 'typing'
    this.#ctx.broadcast({ type: 'quick-ask-presence', signal, companionId })
  }

  #fail(code: VoiceErrorCode): void {
    this.#apply({ type: 'error', code })
  }

  #fix(): void {
    const code = this.#payload.error
    const holder = this.#payload.errorHolder
    if (code === 'mic-busy' && stoppableHolder(holder) && holder !== 'launcher') {
      // Stop what holds the microphone (its words are kept), then listen; the broker waits for it to let go.
      this.#rt.stopHolder(holder)
      return void this.#listen()
    }
    if (code && TRANSCRIPTION_FIX_ERRORS.includes(code)) {
      openInAtelier(this.#ctx, 'atelier://settings/transcription')
      return this.hide(false)
    }
    if (code === 'mic-blocked') {
      // From the permissions as they are now: macOS asks when it never has, else the right pane opens.
      void fixMicBlocked(this.#rt.broker(), this.#rt.blockedPane()).then((result) => {
        if (result === 'retry') void this.#listen()
        else if (result === 'opened') this.hide(false)
      })
      return
    }
    if (code === 'no-engine') openInAtelier(this.#ctx, 'atelier://settings/model')
    else if (code === 'another-recording') {
      const meetingId = this.#rt.recordingMeeting()
      if (meetingId) openInAtelier(this.#ctx, `atelier://meetings/${meetingId}`)
    } else if (this.#payload.screenshotBlocked) return void this.#fixScreen()
    else return void this.#listen()
    this.hide(false)
  }

  #apply(e: LauncherEvent): void {
    const next = reduceLauncher(this.#payload, e)
    if (next === this.#payload) return
    this.#payload = next
    if (this.#open) this.#ctx.float.update('launcher', next)
  }
}
