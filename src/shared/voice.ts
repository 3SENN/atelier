/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Voice commands: hold-to-talk, the voice HUD and the quick-ask
// launcher.

export type VoiceChord = 'alt+space' | 'ctrl+alt+space' | 'ctrl+shift+space'
export const VOICE_CHORDS: readonly VoiceChord[] = ['alt+space', 'ctrl+alt+space', 'ctrl+shift+space']

export type ReadAloudModifier = 'shift' | 'ctrl' | 'cmd'
export const READ_ALOUD_MODIFIERS: readonly ReadAloudModifier[] = ['shift', 'ctrl', 'cmd']

export type VoiceTarget = 'auto' | 'companion' | 'field'

export interface VoiceSettings {
  holdToTalk: boolean
  chord: VoiceChord
  sounds: boolean
  /** The opt-in global launcher shortcut. */
  launcher: boolean
  screenshot: boolean
  screenshotSource: 'tab' | 'screen'
  /** Never one of the chord's own modifiers (see effectiveReadAloudModifier). */
  readAloudModifier: ReadAloudModifier
  voiceName: string | null
  target: VoiceTarget
  rewriteField: boolean
  launcherScreenshot: boolean
  /** MV-15: dictation is tidied before it's typed (fillers, taken-back words, spoken layout); off types what was heard. */
  tidy: boolean
  /** MV-17: learn words and habits from the corrections made right after dictating. Off by default: it keeps what it learns. */
  learn: boolean
}

/** The modifiers a chord holds down. */
export function chordModifiers(chord: VoiceChord): ReadAloudModifier[] {
  return chord
    .split('+')
    .filter((part) => part !== 'space' && part !== 'alt')
    .filter((part): part is ReadAloudModifier => (READ_ALOUD_MODIFIERS as readonly string[]).includes(part))
}

/** The saved read-aloud modifier, or, when the chord already holds it, the first of ctrl, shift and cmd that the chord doesn't. */
export function effectiveReadAloudModifier(chord: VoiceChord, modifier: ReadAloudModifier): ReadAloudModifier {
  const held = chordModifiers(chord)
  if (!held.includes(modifier)) return modifier
  return (['ctrl', 'shift', 'cmd'] as const).find((m) => !held.includes(m)) ?? 'cmd'
}

/**
 * ST-71: talking to Atelier is an AI feature. Hold-to-talk (to the companion or into a field, and so learning from
 * corrections) and the launcher work only while AI is on; with AI off Settings › Voice keeps only the Atelier voice.
 */
export function holdToTalkOn(s: { aiEnabled: boolean; voice: Pick<VoiceSettings, 'holdToTalk'> }): boolean {
  return s.aiEnabled && s.voice.holdToTalk
}

/** The launcher's global shortcut, under the same rule as hold-to-talk. */
export function launcherOn(s: { aiEnabled: boolean; voice: Pick<VoiceSettings, 'launcher'> }): boolean {
  return s.aiEnabled && s.voice.launcher
}

/** MV-17: whether a dictation may teach Atelier: learning is on, AI is on, and the window isn't private. */
export function learningOn(s: { aiEnabled: boolean; voice: Pick<VoiceSettings, 'learn'> }, privateWindow: boolean): boolean {
  return s.aiEnabled && s.voice.learn && !privateWindow
}

export type VoiceState = 'idle' | 'listening' | 'transcribing' | 'thinking' | 'answered' | 'speaking' | 'error'

export type VoiceErrorCode =
  | 'mic-blocked'
  | 'mic-busy'
  | 'no-speech'
  | 'recording-failed'
  | 'no-field'
  | 'insert-failed'
  | 'no-engine'
  | 'another-recording'
  /** MV-15: the model's rewrite didn't look right (it invented a link, a number or a name), so the field is unchanged. */
  | 'rewrite-unsure'
  /** MV-15: the rewrite ran out of time; without its answer dictation and an edit can't be told apart, so the field is unchanged. */
  | 'rewrite-slow'
  /** MV-15: an edit asked of a field longer than the rewrite sees, so the field is unchanged. */
  | 'rewrite-too-long'
  | 'failed'

/** Errors whose words can still be copied or sent to the companion (the HUD's Copy text and Ask). */
export function rescuableVoiceError(code: VoiceErrorCode | null | undefined): boolean {
  return code === 'no-field' || code === 'insert-failed' || code === 'rewrite-unsure' || code === 'rewrite-slow' || code === 'rewrite-too-long'
}

/** MV-18: what the levels say about a turn that heard nothing: a silent microphone, one that's too loud, or a noisy room. */
export type MicHint = 'mic-silent' | 'too-loud' | 'noisy'

/** The voice HUD float's payload. */
export interface HudPayload {
  state: VoiceState
  target: 'field' | 'companion'
  settled: string
  live: string
  chatId: string | null
  /** The chat's companion; '' while it is the active one (the float follows that). */
  companionId: string
  answer: { markdown: string; citations: { title: string; url: string }[] } | null
  error: { code: VoiceErrorCode; text?: string; hint?: MicHint } | null
  queued: number
  countdownMs: number | null
  readAloud: boolean
  /** Counts turns, so the HUD restarts its tones, speech and countdown ring per turn. */
  turn: number
  /** settings.voice.sounds: the HUD plays its own start, end and error tones. */
  sounds: boolean
  /** The chord, for the "hold to reply" hint. */
  chord: VoiceChord
  /** settings.voice.voiceName for read-aloud. */
  voiceName: string | null
  /** The screenshot was skipped: Screen Recording is off (or on, waiting for a relaunch), or the tab could not be captured. */
  notice: 'screen-missing' | 'screen-relaunch' | 'no-screenshot' | null
  /** The field turn's outcome: typed in, or rewritten with a quick model call. */
  inserted: 'typed' | 'rewritten' | null
  /** A previous answer is in the panel while this command waits behind it. */
  waiting: boolean
}

/** The quick-ask launcher float's payload. */
export interface LauncherPayload {
  state: 'listening' | 'transcribing' | 'typing' | 'sending' | 'working' | 'error'
  text: string
  partial: string
  /** A small JPEG data URL of the captured display, or null. */
  screenshot: string | null
  attachScreenshot: boolean
  error: VoiceErrorCode | null
  /** The screenshot could not be taken: Screen Recording is off (the chip offers to allow it). */
  screenshotBlocked: boolean
  /** It is on in System Settings but needs Atelier to restart (the chip offers Relaunch Atelier). */
  screenshotRelaunch: boolean
  chord: VoiceChord
  sounds: boolean
  /** Counts openings, so the launcher refocuses its input and replays its start tone. */
  turn: number
}

/** 'fix' runs the current error's own action: Privacy settings, Model and key, or the running meeting. */
export const HUD_ACTIONS = ['dismiss', 'open-chat', 'read-aloud', 'copy', 'cancel-queued', 'switch-target', 'hover-start', 'hover-end', 'fix'] as const
export type HudAction = (typeof HUD_ACTIONS)[number]

export interface VoiceStatus {
  enabled: boolean
  state: VoiceState
  /** Where the current turn goes, while one runs. */
  target: 'field' | 'companion' | null
  chatId: string | null
  queued: number
  launcherOpen: boolean
  speaking: boolean
}

export const IDLE_VOICE: VoiceStatus = { enabled: false, state: 'idle', target: null, chatId: null, queued: 0, launcherOpen: false, speaking: false }


/** MV-17: everything voice-learned.json keeps, for Settings › Voice: what is used, and what is still being counted. */
export interface LearnedView {
  /** Fixes: `from` as heard is typed as `to`; `waiting` while it was seen once and isn't used yet. */
  words: Array<{ from: string; to: string; seen: number; waiting: boolean }>
  /** Sites with their habits; a site whose dictations don't agree on one yet has neither. */
  sites: Array<{ host: string; noFinalStop: boolean; lowerStart: boolean }>
}

/** One learned fix, one site, or null for everything. */
export type ForgetLearned = { from: string; to: string } | { host: string } | null

export interface VoiceServices {
  voice: {
    status(): VoiceStatus
    launcherToggle(): void
    hudAction(action: HudAction): void
    /** Whether the launcher's global shortcut is registered (Settings › Voice). */
    shortcutStatus(): { registered: boolean; conflict: boolean }
    /** MV-17: the learned fixes and site habits. */
    learned(): LearnedView
    forgetLearned(what: ForgetLearned): void
  }
}

export type VoiceAppEvent =
  | { type: 'voice'; status: VoiceStatus }
  /** MV-17: the learned list changed (Settings › Voice reloads it). */
  | { type: 'voice-learned' }
  /** Sent to one window's chrome: open the side panel on this chat (a voice command went there). */
  | { type: 'voice-open-chat'; chatId: string }
  /** DS-68: quick ask's composer as a presence input: companions in every window react to it. */
  | { type: 'quick-ask-presence'; signal: QuickAskSignal; companionId: string | null }


/** The read-aloud modifiers a chord leaves free (Settings › Voice lists only these). */
export function freeReadAloudModifiers(chord: VoiceChord): ReadAloudModifier[] {
  const held = chordModifiers(chord)
  return READ_ALOUD_MODIFIERS.filter((m) => !held.includes(m))
}

/** An Electron accelerator for the chord, for the launcher's global shortcut and the shortcut sheet. */
export function chordAccelerator(chord: VoiceChord): string {
  switch (chord) {
    case 'alt+space':
      return 'Alt+Space'
    case 'ctrl+alt+space':
      return 'Control+Alt+Space'
    case 'ctrl+shift+space':
      return 'Control+Shift+Space'
  }
}

/** Float methods the voice floats call besides the voice service (FLOAT_METHODS regions). */
export const LAUNCHER_ACTIONS = ['launcher:submit', 'launcher:type', 'launcher:screenshot', 'launcher:dismiss', 'launcher:listen', 'launcher:fix'] as const
/** DS-68: the launcher's composer signals (typing, focus, send) relayed to the chrome's presence store. */
export const LAUNCHER_PRESENCE = 'launcher:presence'
export const QUICK_ASK_SIGNALS = ['typing', 'idle', 'sent'] as const
export type QuickAskSignal = (typeof QUICK_ASK_SIGNALS)[number]
export const HUD_SPEECH = 'hud:speech'
export type HudSpeechEvent = 'started' | 'boundary' | 'ended' | 'failed'
