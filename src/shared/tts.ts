/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MiniStatus } from './decisions'

// The Atelier voice (ST-16, RD-06): natural voices that read replies and articles aloud on this computer, from
// Kyutai's Pocket TTS models converted to ONNX (src/main/tts/). Each language is its own optional download, and
// a voice is saved in the same settings as the system's voices (voice.voiceName, readerVoice), as
// "atelier:<language>:<voice>". Text in a language the Atelier voice doesn't speak is read by the system voice,
// and Atelier says so.

/** The languages the Atelier voice speaks, in the order Settings lists them. */
export const TTS_LANGUAGES = ['en', 'nl'] as const
export type TtsLanguage = (typeof TTS_LANGUAGES)[number]

export interface TtsVoice {
  id: string
  language: TtsLanguage
  /** Shown as it is in every language: the voices are named after their speakers. */
  name: string
}

/** Every voice, the default of each language first. */
export const TTS_VOICES: readonly TtsVoice[] = [
  { id: 'alba', language: 'en', name: 'Alba' },
  { id: 'fantine', language: 'en', name: 'Fantine' },
  { id: 'marius', language: 'en', name: 'Marius' },
  { id: 'javert', language: 'en', name: 'Javert' },
  { id: 'daan', language: 'nl', name: 'Daan' },
  { id: 'alba', language: 'nl', name: 'Alba' },
]

export const TTS_PREFIX = 'atelier:'

/** What a voice says when it is picked in Settings, in its own language (it speaks no other). */
export const TTS_SAMPLES: Record<TtsLanguage, string> = {
  en: 'Hello! This is how I sound when I read a page to you.',
  nl: 'Hallo! Zo klink ik als ik je een pagina voorlees.',
}

/** The saved name of an Atelier voice: "atelier:en:alba". */
export function ttsVoiceName(voice: Pick<TtsVoice, 'id' | 'language'>): string {
  return `${TTS_PREFIX}${voice.language}:${voice.id}`
}

/** The Atelier voice a saved voice name is, or null for a system voice (or none). */
export function parseTtsVoice(name: string | null | undefined): TtsVoice | null {
  if (!name?.startsWith(TTS_PREFIX)) return null
  const [language, id] = name.slice(TTS_PREFIX.length).split(':')
  return TTS_VOICES.find((v) => v.language === language && v.id === id) ?? null
}

/** Whether a saved voice name is an Atelier voice's (one this version knows or not). */
export function isTtsVoiceName(name: string | null | undefined): boolean {
  return Boolean(name?.startsWith(TTS_PREFIX))
}

/** The first voice of a language: the one used when text in that language comes up and another language's voice is chosen. */
export function defaultTtsVoice(language: TtsLanguage): TtsVoice {
  const voice = TTS_VOICES.find((v) => v.language === language)
  if (!voice) throw new Error(`no voice for ${language}`)
  return voice
}

/** The base of a language tag ("nl-BE" → "nl"), lower case; '' for none. */
export function baseLanguage(tag: string | null | undefined): string {
  return (tag ?? '').trim().toLowerCase().split(/[-_]/)[0] ?? ''
}

/** The Atelier voice language for a language tag (an article's, a reply's, the app's), or null when there is none yet. */
export function ttsLanguageFor(tag: string | null | undefined): TtsLanguage | null {
  const base = baseLanguage(tag)
  return (TTS_LANGUAGES as readonly string[]).includes(base) ? (base as TtsLanguage) : null
}

/**
 * Who reads text in `lang` when `chosen` is the saved voice:
 * - system: a system voice was chosen (or none);
 * - atelier: this Atelier voice, the chosen one when it speaks the language, else that language's first;
 * - unsupported: an Atelier voice was chosen but it doesn't speak `lang` yet (the system voice reads it);
 * - missing: it does, but that language isn't downloaded (the system voice reads it).
 */
export type TtsChoice =
  | { kind: 'system' }
  | { kind: 'atelier'; voice: TtsVoice }
  | { kind: 'unsupported'; lang: string }
  | { kind: 'missing'; language: TtsLanguage }

export function chooseTtsVoice(chosen: string | null | undefined, lang: string, installed: (language: TtsLanguage) => boolean): TtsChoice {
  if (!isTtsVoiceName(chosen)) return { kind: 'system' }
  const language = ttsLanguageFor(lang)
  if (!language) return { kind: 'unsupported', lang: baseLanguage(lang) }
  if (!installed(language)) return { kind: 'missing', language }
  const voice = parseTtsVoice(chosen)
  return { kind: 'atelier', voice: voice && voice.language === language ? voice : defaultTtsVoice(language) }
}

/** Common short words of the languages read aloud most, for a guess at a reply's language. */
const MARKERS: Record<string, readonly string[]> = {
  en: ['the', 'and', 'is', 'are', 'you', 'that', 'this', 'with', 'for', 'not', 'it', 'of', 'to', 'was', 'have', 'what', 'can', 'your', 'be', 'on'],
  nl: ['de', 'het', 'een', 'en', 'is', 'van', 'dat', 'je', 'niet', 'met', 'voor', 'op', 'zijn', 'ik', 'wat', 'kan', 'ook', 'maar', 'deze', 'naar'],
  de: ['der', 'die', 'das', 'und', 'ist', 'nicht', 'ich', 'mit', 'sie', 'ein', 'eine', 'zu', 'auf', 'für', 'auch', 'sich', 'dem', 'den', 'wir', 'kann'],
  fr: ['le', 'la', 'les', 'et', 'est', 'des', 'une', 'un', 'que', 'pas', 'pour', 'dans', 'vous', 'je', 'il', 'sur', 'avec', 'ce', 'qui', 'du'],
  es: ['el', 'la', 'los', 'las', 'y', 'es', 'que', 'en', 'un', 'una', 'para', 'con', 'no', 'por', 'se', 'del', 'su', 'como', 'pero', 'lo'],
  it: ['il', 'la', 'di', 'che', 'e', 'è', 'un', 'una', 'per', 'non', 'con', 'sono', 'del', 'della', 'gli', 'le', 'questo', 'anche', 'come', 'ma'],
  pt: ['o', 'a', 'os', 'as', 'e', 'é', 'que', 'de', 'um', 'uma', 'para', 'com', 'não', 'do', 'da', 'em', 'por', 'se', 'mas', 'você'],
}

/**
 * A guess at the language of a reply, from its common short words: a language tag, or `fallback` when the text is
 * too short or too mixed to tell. Enough to keep an English voice from reading French; never used where a page says
 * its own language.
 */
export function guessLanguage(text: string, fallback: string): string {
  const words = text.toLowerCase().match(/\p{L}+/gu)?.slice(0, 400) ?? []
  if (words.length < 4) return fallback
  const scores = Object.entries(MARKERS).map(([lang, list]) => [lang, words.filter((w) => list.includes(w)).length] as const)
  scores.sort((a, b) => b[1] - a[1])
  const [best, second] = scores
  if (!best || best[1] < 2 || (second && best[1] < second[1] * 1.5)) return fallback
  return best[0]
}

/**
 * Why this computer can't run the Atelier voice at all, so no language is offered (src/main/tts/support.ts):
 * - mac-intel: a Mac with an Intel processor (ONNX Runtime has no build for it);
 * - mac-rosetta: the Intel version of Atelier on an Apple silicon Mac (the Apple silicon version can);
 * - processor: no build for this processor (`arch`);
 * - memory, threads: less memory (GB) or fewer processor threads than the voice needs beside the browser.
 */
export type TtsUnsupported =
  | { reason: 'mac-intel' }
  | { reason: 'mac-rosetta' }
  | { reason: 'processor'; arch: string }
  | { reason: 'memory'; have: number; need: number }
  | { reason: 'threads'; have: number; need: number }

/**
 * A language's state: its download's (MiniStatus), or two of the voice's own once it is downloaded:
 * - checking: Atelier is measuring whether this computer makes its speech fast enough;
 * - slow: it doesn't (`speed` times real time, `need` needed), so the download was removed and the system voice
 *   reads that language; `total` is the download's size, for trying again.
 */
export type TtsLanguageStatus = MiniStatus | { state: 'checking' } | { state: 'slow'; speed: number; need: number; total: number }

/** What Settings › Voice shows for each language's download, and whether this computer can run the voices at all. */
export interface TtsStatus {
  /** Null when this computer can run the voice; else why not, and no language can be downloaded. */
  unsupported: TtsUnsupported | null
  languages: Record<TtsLanguage, TtsLanguageStatus>
  /** The version each language downloads ("v0.1"). */
  version: string
}

/** A piece of a read-aloud: what text the audio so far covers, and new audio. */
export interface TtsMark {
  /** The part of the text this stretch of audio reads (UTF-16 offsets into the text given to start). */
  start: number
  end: number
  /** Where it begins and where its speech ends, in samples of this read-aloud's audio. */
  from: number
  /** Null until the stretch is finished. */
  speechEnd: number | null
}

export interface TtsRead {
  /** 24 kHz mono samples that follow the ones read before. */
  audio: Float32Array
  /** Every stretch started or finished since the last read, in order. */
  marks: TtsMark[]
  done: boolean
  error: string | null
}

export const TTS_SAMPLE_RATE = 24_000

/**
 * What start gives back: a read-aloud to read from, or why the system voice should read this instead: the choice's
 * reasons (chooseTtsVoice), device (this computer can't run the voice), slow (too slow for this language), or
 * runtime (the voice couldn't start).
 */
export type TtsStart =
  | { id: number; voice: string }
  | { unavailable: Exclude<TtsChoice['kind'], 'atelier'> | 'device' | 'slow' | 'runtime'; lang: string; language: TtsLanguage | null }

/** Read-aloud speeds the Atelier voice takes (the reader's range). */
export const TTS_RATE = { min: 0.5, max: 2 } as const
/** The longest text one read-aloud takes (a reply or a paragraph is far less). */
export const TTS_TEXT_MAX = 100_000

export interface TtsServices {
  tts: {
    status(): Promise<TtsStatus>
    install(language: TtsLanguage): Promise<TtsStatus>
    cancel(language: TtsLanguage): Promise<TtsStatus>
    remove(language: TtsLanguage): Promise<TtsStatus>
    /** Starts reading `text` (in `lang`, a language tag; '' to guess) with the saved voice name `voice` at `rate`. */
    start(text: string, voice: string, lang: string, rate: number): Promise<TtsStart>
    /** What is new since the last read: waits up to a few seconds for something when nothing is. */
    read(id: number): Promise<TtsRead>
    stop(id: number): Promise<void>
  }
}
