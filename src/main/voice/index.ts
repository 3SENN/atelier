/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { app, BrowserWindow, globalShortcut } from 'electron'
import type { MeetingRecorder } from '@shared/meetingCapture'
import type { SpeechBroker, SpeechPermissions, SpeechSession, SpeechStatus } from '@shared/speech'
import { menus, registerMenuContribution } from '@shared/menuModel'
import { chordAccelerator, holdToTalkOn, launcherOn, voiceAvailability, type HudPayload, type LauncherPayload, type VoiceServices, type VoiceStatus } from '@shared/voice'
import type { AppContext } from '../features/types'
import type { CaptureMasker } from '../features/personalRuntime'
import type { FloatManager } from '../float/manager'
import { mainT } from '../i18n/mainT'
import { errorMessage, log } from '../log'
import { registerResetStep } from '../reset'
import { shortcuts } from '../shortcuts'
import { setDictationLearned } from '../speech/tidy'
import { ChordTracker, tapText } from './keys'
import { QuickAsk } from './quickAsk'
import { RECORDING_STATES, type VoiceRuntime } from './runtime'
import { LauncherShortcut } from './shortcut'
import { smokeVoiceBroker } from './smokeSpeech'
import { VoiceTurns, type KeyContext } from './turns'

// Voice's entry point: the hold-to-talk chord through the core input
// interceptor on every Atelier webContents, the turns and the HUD, the quick-ask
// launcher and its opt-in global shortcut (registered only while no Atelier
// window has focus, never under ATELIER_SMOKE).

/** Above the core's own interceptors: the chord must be seen before any page or shortcut. */
const INTERCEPT_PRIORITY = 100
/** After launch, hold-to-talk gets the speech helper ready once things have settled. */
const WARM_AFTER_LAUNCH_MS = 3000

/** The broker's main-only events (SpeechBrokerHost), when the slot holds the real broker. */
interface BrokerEvents {
  onSession(fn: (session: SpeechSession) => void): () => void
  onPermissions(fn: (permissions: SpeechPermissions) => void): () => void
  onStatus(fn: (status: SpeechStatus) => void): () => void
}

/** Subscribes through `subscribe` when the broker has it; a stand-in slot (or a test fake) gives a no-op. */
function listen<K extends keyof BrokerEvents>(broker: SpeechBroker, key: K, fn: Parameters<BrokerEvents[K]>[0]): () => void {
  try {
    const subscribe = (broker as Partial<BrokerEvents>)[key]
    if (typeof subscribe !== 'function') return () => undefined
    const off: unknown = (subscribe as (f: typeof fn) => unknown).call(broker, fn)
    return typeof off === 'function' ? (off as () => void) : () => undefined
  } catch {
    return () => undefined
  }
}

export interface VoiceSetup {
  services: VoiceServices
  dispose(): void
}

/** The personal runtime slots voice reads; getters, so a slot filled later is still found. */
export interface VoiceDeps {
  broker(): SpeechBroker
  masker(): CaptureMasker
  recorder(): MeetingRecorder
}

/** For the smoke run: what the floats show and the status, without reaching into the windows. */
export interface VoiceProbe {
  float: FloatManager
  hud(): HudPayload
  launcher(): LauncherPayload
  status(): VoiceStatus
}

let probe: VoiceProbe | null = null

export function voiceProbe(): VoiceProbe | null {
  return probe
}

/** The broker's status, or null while its slot isn't filled. */
function safeStatus(broker: SpeechBroker): SpeechStatus | null {
  try {
    return broker.status()
  } catch {
    return null
  }
}

export function setupVoice(ctx: AppContext, deps: VoiceDeps): VoiceSetup {
  let blocked: 'microphone' | 'speech' = 'microphone'
  let lastStatus = ''
  // Under smoke the fake helper hears nothing: the checks queue words through voiceSmoke.
  const broker = ctx.smoke ? (): SpeechBroker => smokeVoiceBroker(deps.broker()) : deps.broker
  // MV-01: the last permissions the speech side reported, so voice reports itself unavailable with the reason.
  let permissions: SpeechPermissions | null = null
  /** When macOS last asked (or had yet to ask) for the microphone or speech recognition; a prompt can end a hold. */
  let askedAt = 0
  /** The session that has the microphone now, so voice can stop dictation or the mic test that holds it. */
  let holding: SpeechSession | null = null
  const rt: VoiceRuntime = {
    broker,
    masker: deps.masker,
    recorder: deps.recorder,
    recordingMeeting: () => {
      try {
        const status = deps.recorder().status()
        return RECORDING_STATES.has(status.state) ? status.meetingId : null
      } catch {
        return null
      }
    },
    noteBlocked: (code) => {
      blocked = code === 'speech-denied' ? 'speech' : 'microphone'
    },
    blockedPane: () => blocked,
    askedSince: (at) => askedAt >= at,
    stopHolder: (holder) => {
      if (holder === 'launcher') return void launcher.stopListening()
      // Stopped, not cancelled: dictation keeps its words, the mic test its recording.
      const active = safeStatus(deps.broker())?.active ?? null
      if (holding && active && holding.id === active.id && active.purpose === holder) void holding.stop().catch(() => undefined)
    },
    changed: () => {
      const s = status()
      const key = JSON.stringify(s)
      if (key === lastStatus) return
      lastStatus = key
      ctx.broadcast({ type: 'voice', status: s })
    },
  }

  const turns = new VoiceTurns(ctx, rt)
  const launcher = new QuickAsk(ctx, rt)

  // Edit › Paste Last Dictation: the last dictation again, wherever the caret is now.
  const removePasteLast = registerMenuContribution({
    id: 'voice:edit',
    target: 'edit',
    after: 'paste-match-style',
    build: () => (holdToTalkOn(ctx.settings.get()) ? [{ id: 'voice:paste-last', label: mainT('voice.menu.pasteLast'), enabled: turns.hasLast }] : []),
    run: (itemId) => {
      if (itemId === 'voice:paste-last') turns.pasteLast()
    },
  })
  turns.onLastChanged = () => menus.invalidate()
  // MV-15, MV-17: the chrome's dictation (speech.tidy) spells words the way corrections taught the voice key.
  setDictationLearned(() => turns.learned().words())
  // MV-17: Reset Atelier forgets what dictation learned.
  const removeResetStep = registerResetStep({
    id: 'voice-learned',
    order: 31,
    label: mainT('voice.reset.learned'),
    run: async ({ dryRun }) => ({ removed: turns.learned().wipe(dryRun) }),
  })

  function status(): VoiceStatus {
    const hud = turns.hud()
    const can = voiceAvailability(safeStatus(deps.broker()), permissions)
    return {
      enabled: holdToTalkOn(ctx.settings.get()) && can.available,
      available: can.available,
      unavailable: can.unavailable,
      state: hud.state,
      target: hud.state === 'idle' ? null : hud.target,
      chatId: hud.chatId,
      queued: hud.queued,
      launcherOpen: launcher.isOpen,
      speaking: hud.state === 'speaking',
    }
  }

  // The helper starts before the first hold needs it, so the first words aren't spent waiting for it.
  const warm = (): void => {
    try {
      deps.broker().warm?.()
    } catch {
      // The speech slot isn't filled (yet): the hold starts the helper itself.
    }
  }

  // Any microphone session (dictation, a hold, the launcher, a meeting, the mic test): the reply read aloud stops and
  // the reader pauses, so the speakers aren't heard as speech.
  const offSessions = listen(deps.broker(), 'onSession', (session) => {
    holding = session
    if (session.purpose === 'file') return
    turns.stopSpeech()
    ctx.broadcast({ type: 'voice-mic-open', purpose: session.purpose })
  })
  const offPermissions = listen(deps.broker(), 'onPermissions', (p) => {
    const undecided = p.microphone === 'not-determined' || p.speech === 'not-determined'
    const wasUndecided = permissions !== null && (permissions.microphone === 'not-determined' || permissions.speech === 'not-determined')
    if (undecided || wasUndecided) askedAt = Date.now()
    permissions = p
    if (p.microphone === 'granted' && p.speech === 'granted') blocked = 'microphone'
    rt.changed()
  })
  // The helper found missing or outdated, or back: the status follows.
  const offStatus = listen(deps.broker(), 'onStatus', () => rt.changed())

  // ── the chord ──
  const tracker = new ChordTracker<KeyContext>({
    pressed: () => warm(),
    start: (context, readAloud) => turns.start(context, readAloud),
    readAloud: () => turns.readAloud(),
    end: (_context, readAloud, why) => void turns.end(readAloud, why).catch((err: unknown) => log.warn('voice', 'turn failed', { error: errorMessage(err) })),
    tap: (context) => {
      const text = tapText(ctx.settings.get().voice.chord)
      if (text && !context.wc.isDestroyed()) void context.wc.insertText(text).catch(() => undefined)
    },
  })

  const isLauncherWindow = (id: number): boolean => ctx.float.window('launcher')?.webContents.id === id
  const removeInterceptor = shortcuts.addInputInterceptor(
    (input, wc, win) => {
      // Esc in any Atelier surface stops a reply being read aloud.
      if (input.type === 'keyDown' && input.key === 'Escape' && turns.stopSpeech()) return 'handled'
      // The launcher handles its own key (QuickAsk); a hold there would fight it.
      if (isLauncherWindow(wc.id)) return 'pass'
      const all = ctx.settings.get()
      const v = all.voice
      // ST-71: with AI off the chord types as usual.
      if (!holdToTalkOn(all) && tracker.phase === 'idle') return 'pass'
      return tracker.input(input, v.chord, v.readAloudModifier, { wc, win })
    },
    { priority: INTERCEPT_PRIORITY },
  )

  // ── the launcher's global shortcut ──
  const shortcut = new LauncherShortcut({
    backend: {
      register: (accelerator, fn) => globalShortcut.register(accelerator, fn),
      unregister: (accelerator) => globalShortcut.unregister(accelerator),
    },
    wanted: () => {
      const all = ctx.settings.get()
      return { on: launcherOn(all), accelerator: chordAccelerator(all.voice.chord) }
    },
    atelierFocused: () => BrowserWindow.getFocusedWindow() !== null,
    onPress: () => launcher.toggle(),
    smoke: ctx.smoke,
    onChange: () => rt.changed(),
  })
  // Focus moves between Atelier windows blur one and focus the next: decide once both have run.
  let pending: NodeJS.Immediate | null = null
  const reconcile = (): void => {
    if (pending) return
    pending = setImmediate(() => {
      pending = null
      shortcut.reconcile()
    })
  }
  const onBlur = (): void => {
    tracker.blur()
    reconcile()
  }
  app.on('browser-window-focus', reconcile)
  app.on('browser-window-blur', onBlur)
  const onSettings = (next: ReturnType<typeof ctx.settings.get>, previous: ReturnType<typeof ctx.settings.get>): void => {
    const a = next.voice
    const b = previous.voice
    // ST-71: turning AI off ends a voice turn or the launcher under way; nothing of it reaches a field or a chat
    // (a turn still being typed or sent behind a closed HUD included).
    if (previous.aiEnabled && !next.aiEnabled) {
      turns.action('dismiss')
      launcher.hide(false)
    }
    if (launcherOn(next) !== launcherOn(previous) || a.chord !== b.chord) {
      // Turning the switch on while in Atelier tries the keys once, so Settings can show a conflict straight away.
      if (launcherOn(next)) shortcut.probe()
      else shortcut.reconcile()
    }
    if (!holdToTalkOn(next) && holdToTalkOn(previous)) tracker.blur()
    if (holdToTalkOn(next) && !holdToTalkOn(previous)) warm()
    if (holdToTalkOn(next) !== holdToTalkOn(previous)) {
      rt.changed()
      menus.invalidate()
    }
  }
  ctx.settings.on('changed', onSettings)
  if (app.isReady()) reconcile()
  else void app.whenReady().then(reconcile)
  // Hold-to-talk on at launch: the helper gets ready in the background.
  let disposed = false
  let warmTimer: NodeJS.Timeout | null = null
  void app.whenReady().then(() => {
    if (disposed || !holdToTalkOn(ctx.settings.get())) return
    warmTimer = setTimeout(() => {
      warmTimer = null
      if (holdToTalkOn(ctx.settings.get())) warm()
    }, WARM_AFTER_LAUNCH_MS)
    warmTimer.unref?.()
  })

  probe = { float: ctx.float, hud: () => turns.hud(), launcher: () => launcher.payload(), status }

  return {
    services: {
      voice: {
        status,
        // ST-71: with AI off the launcher only closes.
        launcherToggle: () => (ctx.settings.get().aiEnabled || launcher.isOpen ? launcher.toggle() : undefined),
        hudAction: (action) => turns.action(action),
        shortcutStatus: () => shortcut.status(),
        learned: () => turns.learned().view(),
        forgetLearned: (what) => turns.learned().forget(what),
      },
    },
    dispose: () => {
      disposed = true
      if (warmTimer) clearTimeout(warmTimer)
      offSessions()
      offPermissions()
      offStatus()
      holding = null
      removeInterceptor()
      removePasteLast()
      removeResetStep()
      turns.onLastChanged = null
      setDictationLearned(null)
      app.off('browser-window-focus', reconcile)
      app.off('browser-window-blur', onBlur)
      ctx.settings.off('changed', onSettings)
      if (pending) clearImmediate(pending)
      shortcut.dispose()
      turns.dispose()
      launcher.dispose()
      probe = null
    },
  }
}
