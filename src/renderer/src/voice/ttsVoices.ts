/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useEffect, useState } from 'react'
import { parseTtsVoice, TTS_LANGUAGES, TTS_VOICES, ttsVoiceName, type TtsLanguage, type TtsStatus, type TtsUnsupported } from '@shared/tts'
import { call } from '../api'
import type { T } from '../i18n/useT'
import { languageName, type TtsInvoke, type TtsUnavailable } from './atelierVoice'

export { languageName }

// The Atelier voice in the chrome's voice lists and settings: its download status, the voices of the languages
// downloaded, and what to say when the system voice reads instead.

/** Services.tts from the chrome. */
export const chromeTts: TtsInvoke = (method, ...args) => (call as unknown as (s: string, m: string, ...a: unknown[]) => Promise<unknown>)('tts', method, ...args)

/** The download status, read again every second while a language downloads or is checked. */
export function useTtsStatus(): { status: TtsStatus | null; reload(): void } {
  const [status, setStatus] = useState<TtsStatus | null>(null)
  const reload = useCallback(() => {
    void call('tts', 'status')
      .then(setStatus)
      .catch(() => undefined)
  }, [])
  useEffect(reload, [reload])
  const busy = status ? TTS_LANGUAGES.some((l) => ttsBusy(status, l)) : false
  useEffect(() => {
    if (!busy) return
    const timer = setInterval(reload, 1_000)
    return () => clearInterval(timer)
  }, [busy, reload])
  return { status, reload }
}

export function ttsReady(status: TtsStatus | null, language: TtsLanguage): boolean {
  return status?.languages[language].state === 'ready'
}

/** A language is downloading, or being checked on this computer once downloaded. */
export function ttsBusy(status: TtsStatus | null, language: TtsLanguage): boolean {
  const state = status?.languages[language].state
  return state === 'downloading' || state === 'checking'
}

/** A language can be downloaded: this computer can run the voice, and the language isn't one it is too slow for. */
export function ttsCanDownload(status: TtsStatus | null, language: TtsLanguage): boolean {
  const state = status?.languages[language].state
  return Boolean(status && !status.unsupported && (state === 'absent' || state === 'failed'))
}

/** This computer can't run a language's voices: the voice not at all, or too slowly for that language. */
export function ttsNotHere(status: TtsStatus | null, language: TtsLanguage): boolean {
  return Boolean(status?.unsupported) || status?.languages[language].state === 'slow'
}

/** The Atelier voices to offer in a voice list: those of the languages downloaded, and the saved one whatever its state. */
export function ttsVoiceOptions(status: TtsStatus | null, saved: string | null, t: T): Array<{ value: string; label: string }> {
  const savedVoice = parseTtsVoice(saved)
  return TTS_VOICES.filter((v) => ttsReady(status, v.language) || (savedVoice?.id === v.id && savedVoice.language === v.language)).map((v) => ({
    value: ttsVoiceName(v),
    label: t(ttsReady(status, v.language) ? 'tts.voiceOption' : ttsNotHere(status, v.language) ? 'tts.voiceOptionNotHere' : 'tts.voiceOptionMissing', {
      name: v.name,
      language: languageName(v.language),
    }),
  }))
}

/** Why this computer can't run the Atelier voice, as Settings › Voice says it (after tts.settings.unsupported.title). */
export function ttsUnsupportedText(why: TtsUnsupported, t: T): string {
  switch (why.reason) {
    case 'mac-intel':
      return t('tts.settings.unsupported.macIntel')
    case 'mac-rosetta':
      return t('tts.settings.unsupported.macRosetta')
    case 'processor':
      return t('tts.settings.unsupported.processor', { arch: why.arch })
    case 'memory':
      return t('tts.settings.unsupported.memory', { have: why.have, need: why.need })
    case 'threads':
      return t('tts.settings.unsupported.threads', { have: why.have, need: why.need })
  }
}

/** What the reader says when the system voice reads instead of the chosen Atelier voice. */
export function ttsNotice(why: TtsUnavailable, t: T): string {
  switch (why.unavailable) {
    case 'missing':
      return t('tts.notice.missing', { language: languageName(why.language ?? why.lang) })
    case 'unsupported':
      return why.lang ? t('tts.notice.unsupported', { language: languageName(why.lang) }) : t('tts.notice.unsupportedUnknown')
    case 'device':
      return t('tts.notice.device')
    case 'slow':
      return t('tts.notice.slow', { language: languageName(why.language ?? why.lang) })
    default:
      return t('tts.notice.runtime')
  }
}

/** A language's download size in whole MB. */
export function ttsSize(status: TtsStatus | null, language: TtsLanguage): number | null {
  const s = status?.languages[language]
  return s && (s.state === 'absent' || s.state === 'failed' || s.state === 'downloading' || s.state === 'slow') ? Math.round(s.total / 1e6) : null
}
