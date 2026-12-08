/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useState } from 'react'
import { baseLanguage, isTtsVoiceName } from '@shared/tts'
import { speakAtelier, type TtsInvoke, type TtsUnavailable } from './atelierVoice'

// Reading replies aloud (ST-16): with the Atelier voice when one is chosen (atelierVoice.ts), else with the
// system's speech synthesis, the chosen voice or the default one. Markdown is reduced to plain sentences first,
// and links to their text. A reply the Atelier voice can't read (its language, a missing download) is read by
// the system voice for that language.

/** The spoken form of a Markdown reply. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/(\*\*|__|\*|_|~~)(.+?)\1/g, '$2')
    .replace(/\s+/g, ' ')
    .trim()
}

function synth(): SpeechSynthesis | null {
  return typeof speechSynthesis === 'undefined' ? null : speechSynthesis
}

/** The system voices, kept current as macOS loads them. */
export function useVoices(): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => synth()?.getVoices() ?? [])
  useEffect(() => {
    const s = synth()
    if (!s) return
    const update = (): void => setVoices(s.getVoices())
    update()
    s.addEventListener('voiceschanged', update)
    return () => s.removeEventListener('voiceschanged', update)
  }, [])
  return voices
}

export interface SpeakHandlers {
  onStart?(): void
  onBoundary?(): void
  onEnd?(): void
  onError?(): void
  /** The Atelier voice was chosen but can't read this reply: the system voice reads it. */
  onFallback?(why: TtsUnavailable): void
}

/**
 * Speaks `text`; the returned function stops it without calling any handler. An Atelier voice needs `invoke`, the
 * window's way of calling Services.tts; without it the system voice reads.
 */
export function speak(text: string, voiceName: string | null, handlers: SpeakHandlers = {}, invoke?: TtsInvoke, lang = ''): () => void {
  if (!isTtsVoiceName(voiceName)) return speakSystem(text, voiceName, null, handlers)
  if (!invoke || typeof AudioContext === 'undefined') return speakSystem(text, null, null, handlers)
  let system: (() => void) | null = null
  const stopAtelier = speakAtelier({
    text,
    voice: voiceName as string,
    lang,
    rate: 1,
    invoke,
    onStart: () => handlers.onStart?.(),
    onWord: () => handlers.onBoundary?.(),
    onEnd: () => handlers.onEnd?.(),
    onError: (_message, started) => {
      if (started) handlers.onError?.()
      else system = speakSystem(text, null, null, handlers)
    },
    onUnavailable: (why) => {
      handlers.onFallback?.(why)
      system = speakSystem(text, null, why.lang, handlers)
    },
  })
  return () => {
    stopAtelier()
    system?.()
  }
}

/** The system voice: the one named, else one for `lang` (a language tag), else the default. */
function speakSystem(text: string, voiceName: string | null, lang: string | null, handlers: SpeakHandlers): () => void {
  const s = synth()
  if (!s || !text.trim()) {
    handlers.onError?.()
    return () => undefined
  }
  let live = true
  s.cancel()
  const utterance = new SpeechSynthesisUtterance(text)
  const voices = s.getVoices()
  const voice = voiceName ? voices.find((v) => v.name === voiceName) : lang ? (voices.find((v) => v.default && baseLanguage(v.lang) === baseLanguage(lang)) ?? voices.find((v) => baseLanguage(v.lang) === baseLanguage(lang))) : undefined
  if (voice) {
    utterance.voice = voice
    utterance.lang = voice.lang
  } else if (lang) utterance.lang = lang
  utterance.onstart = () => live && handlers.onStart?.()
  utterance.onboundary = () => live && handlers.onBoundary?.()
  utterance.onend = () => live && handlers.onEnd?.()
  utterance.onerror = () => live && handlers.onError?.()
  s.speak(utterance)
  return () => {
    live = false
    s.cancel()
  }
}
