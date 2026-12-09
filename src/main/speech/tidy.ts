/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { cleanDictation, languageOf, type LearnedWord } from '../voice/cleanup'

// MV-15 for the chrome's own dictation (speech.tidy): the dictated text is
// tidied the way the voice key tidies it (spoken layout, fillers, repeats,
// taken-back words, spoken addresses, words learned from corrections), on
// this computer and without a model. The chrome places it at the caret
// itself, so no field context is applied here.

export interface TidyOptions {
  /** The language listened in (settings.transcription.locale, else the app's). */
  locale: string | null
  /** Settings › Voice › Tidy up dictation; off applies none of the clean-up. */
  tidy: boolean
  /** MV-17: fixes learned from corrections, when learning is on. */
  learned?: readonly LearnedWord[]
}

/** The dictated text tidied; the text as it was when the clean-up leaves nothing (only fillers, say). */
export function tidyDictation(text: string, o: TidyOptions): string {
  const cleaned = cleanDictation(text, { language: languageOf(o.locale), learned: o.learned ?? [] }, { tidy: o.tidy })
  return cleaned.text || text
}

// The learned fixes live with the voice feature (voice-learned.json, read only when needed). It hands a reader
// over here, so the chrome's dictation uses the same fixes without the speech feature reaching into voice.
let learnedSource: (() => readonly LearnedWord[]) | null = null

/** The voice feature's reader of the fixes learned from corrections; null takes it away. */
export function setDictationLearned(fn: (() => readonly LearnedWord[]) | null): void {
  learnedSource = fn
}

/** The learned fixes, or none when nothing handed a reader over (or it failed). */
export function dictationLearned(): readonly LearnedWord[] {
  try {
    return learnedSource?.() ?? []
  } catch {
    return []
  }
}
