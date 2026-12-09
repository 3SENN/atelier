/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { BRAND_NAME } from '@shared/branding'
import { classifyField, guardOf, type FieldAttributes, type GuardKind } from '@shared/fields'
import type { SpeechErrorCode, SpeechPermissions, SpeechPurpose } from '@shared/speech'
import type { MicHint, VoiceBusyHolder, VoiceErrorCode, VoiceTarget } from '@shared/voice'

// Where a voice command goes (MV-05) and what each failure is called (MV-06).
// Pure, so routing, the queue's companion choice and the error mapping are
// unit-tested without Electron.

/** What the focused element of the keyed webContents looked like when the hold began. */
export interface FocusInfo {
  editable: boolean
  attrs: FieldAttributes | null
  /** contenteditable or a text box drawn by script (role=textbox). */
  rich: boolean
}

const TEXT_TYPES = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'number', 'password'])

/** The guard a focused field falls under; guarded fields never take dictation. */
export function focusGuard(focus: FocusInfo | null): GuardKind | null {
  if (!focus?.attrs) return null
  return guardOf(classifyField(focus.attrs))
}

/** Whether attributes read off an input describe something you can type text into. */
export function isTextInput(attrs: Pick<FieldAttributes, 'tag' | 'type'>): boolean {
  if (attrs.tag === 'textarea') return true
  if (attrs.tag !== 'input') return false
  return TEXT_TYPES.has(attrs.type.toLowerCase())
}

export type RouteDecision = { kind: 'field' } | { kind: 'companion' } | { kind: 'error'; code: 'no-field' }

/**
 * auto: the focused field when there is one, else the companion. field: the
 * focused field or no-field. A guarded field (password, card, security or
 * one-time code) is never typed into: no-field, in every mode but companion.
 */
export function routeCommand(target: VoiceTarget, focus: FocusInfo | null): RouteDecision {
  if (target === 'companion') return { kind: 'companion' }
  const editable = Boolean(focus?.editable)
  if (editable && focusGuard(focus) !== null) return { kind: 'error', code: 'no-field' }
  if (editable) return { kind: 'field' }
  return target === 'field' ? { kind: 'error', code: 'no-field' } : { kind: 'companion' }
}

/** The HUD's starting target for the route (an error still shows the field it refused). */
export function hudTarget(decision: RouteDecision): 'field' | 'companion' {
  return decision.kind === 'companion' ? 'companion' : 'field'
}

/** A failure from the broker, the quick model or an insert, as one of the HUD's errors. */
export function voiceErrorFor(err: unknown): VoiceErrorCode {
  if (err && typeof err === 'object') {
    const name = (err as { name?: unknown }).name
    if (name === 'EngineUnavailableError') return 'no-engine'
    const code = (err as { code?: unknown }).code
    if (typeof code === 'string') return voiceErrorForCode(code as SpeechErrorCode, (err as { holder?: SpeechPurpose }).holder)
  }
  return 'failed'
}

export function voiceErrorForCode(code: SpeechErrorCode, holder?: SpeechPurpose): VoiceErrorCode {
  switch (code) {
    case 'mic-denied':
    case 'speech-denied':
      return 'mic-blocked'
    case 'mic-busy':
      return 'mic-busy'
    case 'busy':
      return holder === 'meeting' ? 'another-recording' : 'mic-busy'
    case 'no-speech':
      return 'no-speech'
    case 'recording-failed':
    case 'device-missing':
      return 'recording-failed'
    // Each helper state has its own words and fix (Settings › Transcription, reinstall, try again).
    case 'helper-missing':
    case 'helper-outdated':
    case 'helper-failed':
    case 'unsupported-platform':
    case 'locale-unsupported':
    case 'recognizer-unavailable':
    case 'model-failed':
      return code
    default:
      return 'failed'
  }
}

/** Who holds the microphone on a busy error, for its own words ("Dictation is already listening"); a meeting has its own error. */
export function busyHolderOf(err: unknown): VoiceBusyHolder | undefined {
  if (!err || typeof err !== 'object') return undefined
  const { code, holder } = err as { code?: unknown; holder?: unknown }
  if (code !== 'busy' || typeof holder !== 'string' || holder === 'meeting') return undefined
  return holder as VoiceBusyHolder
}

/** A busy error from one of voice's own sessions still finishing (the last hold, or the launcher's last listen): worth trying again. */
export function ownSessionBusy(err: unknown, own: readonly SpeechPurpose[]): boolean {
  const holder = busyHolderOf(err)
  return holder !== undefined && own.includes(holder)
}

/** Which privacy pane a mic-blocked error opens. */
export function privacyPaneFor(code: SpeechErrorCode): 'microphone' | 'speech' {
  return code === 'speech-denied' ? 'speech' : 'microphone'
}

/** What mic-blocked is about now: the microphone, then speech recognition, whichever isn't allowed; else the error's own kind. */
export function blockedKind(p: Pick<SpeechPermissions, 'microphone' | 'speech'> | null, fallback: 'microphone' | 'speech'): 'microphone' | 'speech' {
  if (p?.microphone && p.microphone !== 'granted') return 'microphone'
  if (p?.speech && p.speech !== 'granted') return 'speech'
  return fallback
}

/**
 * Mic-blocked's fix: 'ask' when macOS never asked (Atelier isn't in that pane
 * yet, so the prompt comes first), 'retry' when both are allowed again,
 * else 'open' the pane for the one that's off.
 */
export function micFix(p: Pick<SpeechPermissions, 'microphone' | 'speech'> | null, fallback: 'microphone' | 'speech'): { kind: 'microphone' | 'speech'; action: 'ask' | 'open' | 'retry' } {
  if (p?.microphone === 'granted' && p.speech === 'granted') return { kind: fallback, action: 'retry' }
  const kind = blockedKind(p, fallback)
  return { kind, action: p?.[kind] === 'not-determined' ? 'ask' : 'open' }
}

export interface CompanionContext {
  /** The active tab shows atelier://chat/<id>. */
  chatPage: string | null
  /** The chat the last voice command went to. */
  lastVoiceChat: string | null
  /** The chat that controls the active tab. */
  tabChat: string | null
  /** Whether a surface (the side panel or a chat page) shows that chat right now. */
  isViewed(chatId: string): boolean
}

/**
 * The chat a companion command goes to: the chat page in front of you, the
 * chat the panel shows from the last command, or the chat at work in this
 * tab. Null starts a new chat for the active companion in the panel.
 */
export function companionChat(c: CompanionContext): { chatId: string; openPanel: boolean } | null {
  if (c.chatPage) return { chatId: c.chatPage, openPanel: false }
  if (c.lastVoiceChat && c.isViewed(c.lastVoiceChat)) return { chatId: c.lastVoiceChat, openPanel: true }
  if (c.tabChat) return { chatId: c.tabChat, openPanel: true }
  return null
}

/** The same message, whatever spacing or line breaks around and inside it (the chat trims what it logs). */
export function sameText(a: string, b: string): boolean {
  const squash = (s: string): string => s.replace(/\s+/g, ' ').trim()
  return squash(a) === squash(b)
}

/** A focus read, as far as telling one field from another goes. */
export interface FieldIdentity extends FocusInfo {
  value: string
  /** Where the element sits in its page (child positions up to the document); null when the read couldn't say. */
  path: string | null
}

/**
 * Whether `now` is still the field `before` was read from: the same kind of field with the same attributes, and for
 * a rewrite (`whole`, which selects all and replaces it) the same place in the page and the same text.
 */
export function sameField(before: FieldIdentity, now: FieldIdentity, whole: boolean): boolean {
  if (!now.editable || before.editable !== now.editable || before.rich !== now.rich) return false
  if (JSON.stringify(before.attrs) !== JSON.stringify(now.attrs)) return false
  if (!whole) return true
  if (before.path !== null && now.path !== null && before.path !== now.path) return false
  return before.value === now.value
}

/** Joins final pieces and the leftover partial into the turn's text. */
export function joinTranscript(finals: readonly string[], partial: string): string {
  return [...finals, partial]
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}

// ── MV-15: checking the model's rewrite before it reaches the field ──

/** How long a rewrite may take; after this the field stays as it was. */
export const REWRITE_BUDGET_MS = 12_000

/** A long field gets longer: a second more per 500 characters, up to 30 seconds. */
export function rewriteBudget(fieldLength: number): number {
  return Math.min(30_000, REWRITE_BUDGET_MS + Math.floor(Math.max(0, fieldLength) / 500) * 1000)
}

const LINE_WORD = '(?:search|zoek(?:en)?|query|q|find|vind|subject|onderwerp|title|titel|name|naam|to|cc|bcc|aan|url|address|adres|tags?|labels?|filter)'
/** A label or placeholder that names a line ("Search mail", "To", "Title of your post"): short, and the word comes first. */
const LINE_LABEL = new RegExp(`^(?:(?:your|je|jouw|uw|enter|type|voer)\\s+)?${LINE_WORD}\\b[^.!?]{0,24}$`, 'i')
/** An attribute that names one (name="subject", id="search-input", autocomplete="address-line1"): its first word. */
const LINE_ATTR = new RegExp(`^${LINE_WORD}(?:$|[^a-z])`, 'i')

/** How a dictation fits the field: one line in an input; no full stop in a search, subject, title or address line. */
export function fieldShape(focus: Pick<FocusInfo, 'rich' | 'attrs'> | null): { singleLine: boolean; noFinalStop: boolean } {
  const attrs = focus?.attrs ?? null
  const singleLine = Boolean(focus && !focus.rich && attrs?.tag === 'input')
  if (!singleLine || !attrs) return { singleLine, noFinalStop: false }
  const type = attrs.type.toLowerCase()
  const named = [attrs.label, attrs.placeholder].some((t) => LINE_LABEL.test(t.trim())) || [attrs.name, attrs.id, attrs.autocomplete].some((t) => LINE_ATTR.test(t.trim()))
  return { singleLine, noFinalStop: type === 'search' || type === 'email' || type === 'url' || type === 'tel' || named }
}

export type RewriteCheck =
  | { ok: true; text: string; append: boolean }
  | { ok: false; reason: 'empty' | 'preamble' | 'invented-link' | 'invented-number' | 'invented-name' | 'dropped-negation' | 'field-too-long'; append: boolean }

/** How much of the field the rewrite sees; a longer field is never replaced by it. */
export const REWRITE_FIELD_MAX = 8000

const PREAMBLE = /^(?:sure|certainly|of course|okay|ok|here(?:'s|’s| is| are)|i(?:'ve|’ve| have) (?:rewritten|updated)|natuurlijk|zeker|prima|hier is|hierbij)\b[\s,:!.-]/i
const LINK = /\b(?:https?:\/\/\S+|www\.\S+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+|[\w-]+(?:\.[\w-]+)*\.(?:com|nl|org|net|io|be|de|eu|dev|app|ai)\b)/gi
const NEGATIONS = /\b(?:not|never|no|nobody|nothing|none|cannot|can't|can’t|won't|won’t|don't|don’t|doesn't|doesn’t|didn't|didn’t|isn't|isn’t|aren't|aren’t|wasn't|wasn’t|niet|nooit|geen|niemand|niets|nee)\b|n['’]t\b/gi

const SMALL_NUMBERS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, thousand: 1000,
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  nul: 0, een: 1, één: 1, twee: 2, drie: 3, vier: 4, vijf: 5, zes: 6, zeven: 7, acht: 8, negen: 9, tien: 10, elf: 11, twaalf: 12, dertien: 13, veertien: 14, vijftien: 15, zestien: 16, zeventien: 17, achttien: 18, negentien: 19,
  twintig: 20, dertig: 30, veertig: 40, vijftig: 50, zestig: 60, zeventig: 70, tachtig: 80, negentig: 90, honderd: 100, duizend: 1000,
}

/** Every number the text says, in digits or in words ("twenty five" counts as 25, and as 20 and 5). */
export function numbersIn(text: string): Set<string> {
  const out = new Set<string>()
  for (const m of text.matchAll(/\d+(?:[.,:]\d+)*/g)) {
    out.add(m[0])
    for (const part of m[0].split(/[.,:]/)) out.add(String(Number(part)))
  }
  const words = text.toLowerCase().match(/[\p{L}]+/gu) ?? []
  for (let i = 0; i < words.length; i++) {
    const n = SMALL_NUMBERS[words[i]!]
    if (n === undefined) continue
    out.add(String(n))
    const next = SMALL_NUMBERS[words[i + 1] ?? '']
    if (n >= 20 && n < 100 && next !== undefined && next < 10) out.add(String(n + next))
    if (n < 10 && next === 100) out.add(String(n * 100))
  }
  return out
}

/**
 * A rewrite without the fence or quotes a model may wrap it in. Quotes go only when they wrap the whole
 * text, the field didn't start with one itself, and none sit inside ("Hi" said "bye" stays as it is).
 */
function stripWrapping(s: string, field: string): string {
  let out = s.trim().replace(/^```[\w-]*\n?|\n?```$/g, '').trim()
  const m = /^(["“'])([\s\S]*)(["”'])$/.exec(out)
  if (m && !/^["“'‘]/.test(field.trim()) && !(m[1] === "'" ? /'/ : /["“”]/).test(m[2]!)) out = m[2]!
  return out.trim()
}

/**
 * Whether a rewrite is safe to put in the field (Resonant's fact guard). Any
 * rewrite may not start like an assistant, add a link or address, or add a
 * number nobody said. A rewrite that only adds to the field is dictation,
 * so it also may not drop a "not" or name someone who wasn't said. A field
 * longer than the rewrite saw (`length`, REWRITE_FIELD_MAX) is never
 * replaced: the rewrite only says whether what was said is dictation.
 */
export function checkRewrite(field: string, spoken: string, out: string, length = field.length): RewriteCheck {
  const whole = Math.max(length, field.length) <= REWRITE_FIELD_MAX
  const seen = field.slice(0, REWRITE_FIELD_MAX)
  const text = stripWrapping(out, seen)
  const base = seen.trim()
  const append = base.length > 0 ? text.startsWith(base) : true
  if (!whole) return { ok: false, reason: 'field-too-long', append }
  if (!text) return { ok: false, reason: 'empty', append }
  if (PREAMBLE.test(text) && !PREAMBLE.test(spoken.trim()) && !PREAMBLE.test(base)) return { ok: false, reason: 'preamble', append }
  const known = `${field}\n${spoken}`.toLowerCase()
  for (const m of text.matchAll(LINK)) {
    const link = m[0].toLowerCase().replace(/[.,;:!?)]+$/, '')
    if (!known.includes(link)) {
      // A spoken address ("anna at gmail dot com") written as one is fine.
      const spokenForm = link.replace(/@/g, ' at ').replace(/\./g, ' dot ').replace(/\s+/g, ' ')
      if (!known.replace(/\s+/g, ' ').includes(spokenForm)) return { ok: false, reason: 'invented-link', append }
    }
  }
  const said = numbersIn(`${field}\n${spoken}`)
  for (const m of text.matchAll(/\d+(?:[.,:]\d+)*/g)) {
    const parts = m[0].split(/[.,:]/).map((p) => String(Number(p)))
    if (!said.has(m[0]) && !parts.every((p) => said.has(p))) return { ok: false, reason: 'invented-number', append }
  }
  if (append) {
    const added = text.slice(base.length)
    const negations = (s: string): number => (s.match(NEGATIONS) ?? []).length
    if (negations(added) < negations(spoken)) return { ok: false, reason: 'dropped-negation', append }
    // A capitalised word mid-sentence that nobody said is a name the model made up.
    const saidWords = new Set(`${field} ${spoken}`.toLowerCase().match(/[\p{L}'’]+/gu) ?? [])
    for (const m of added.matchAll(/[\p{L}'’]+/gu)) {
      if (!/^\p{Lu}\p{Ll}/u.test(m[0])) continue
      const lead = added.slice(0, m.index).trimEnd()
      if (lead === '' || /[.!?…:"“\n]$/.test(lead)) continue
      if (!saidWords.has(m[0].toLowerCase())) return { ok: false, reason: 'invented-name', append }
    }
  }
  return { ok: true, text, append }
}

// ── MV-18: what the microphone's levels say when nothing was heard ──

/**
 * A turn that heard nothing, read from its level samples (about ten a
 * second): a microphone that sent silence, one so loud it clips, or a room
 * so loud there's no quiet moment. Null when nothing stands out.
 */
export function micHint(samples: ReadonlyArray<{ rms: number; peak: number }>): MicHint | null {
  if (samples.length < 5) return null
  const peaks = samples.map((s) => s.peak)
  if (Math.max(...peaks) < 0.002) return 'mic-silent'
  const clipped = peaks.filter((p) => p >= 0.99).length
  if (clipped >= 3 && clipped / samples.length >= 0.15) return 'too-loud'
  const rms = samples.map((s) => s.rms).sort((a, b) => a - b)
  const at = (q: number): number => rms[Math.min(rms.length - 1, Math.floor(q * rms.length))]!
  if (at(0.5) >= 0.05 && at(0.1) >= 0.03) return 'noisy'
  return null
}

/** The field-rewrite prompt for the quick model. */
export function rewritePrompt(current: string, spoken: string): { system: string; prompt: string } {
  return {
    system:
      `You edit the text of one form field for the person using ${BRAND_NAME}. They spoke a request out loud. If it asks for a change to the field (rewrite, shorten, translate, fix, add to it), make that change. Otherwise treat it as text to put in the field, cleaned up with sensible punctuation. Reply with the complete new text of the field and nothing else: no quotes, no notes.`,
    prompt: `Current text of the field:\n<field>\n${current.slice(0, REWRITE_FIELD_MAX)}\n</field>\n\nWhat they said:\n<spoken>\n${spoken.slice(0, 2000)}\n</spoken>`,
  }
}
