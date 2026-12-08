/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The Atelier voice (ST-16, RD-06): its voices in the voice lists, its downloads in Settings › Voice, and what the
// reader and the voice HUD say when the system voice reads instead.
export const tts = {
  'tts.voiceOption': '{name} · {brand} voice ({language})',
  'tts.voiceOptionMissing': '{name} · {brand} voice ({language}, not downloaded)',
  'tts.voiceOptionNotHere': '{name} · {brand} voice ({language}, not supported on this computer)',
  'tts.settings.section': '{brand} voice',
  'tts.settings.note': 'Natural voices that read replies and articles aloud on this computer. Nothing you read is sent anywhere. After a download, {brand} checks that this computer is fast enough for it. Choose one of them as the voice for replies here, and for articles in Settings › Appearance › Reader.',
  'tts.settings.voices': '{size} MB · {voices}',
  'tts.settings.download': 'Download ({size} MB)',
  'tts.settings.downloading': '{received} of {total} MB',
  'tts.settings.cancel': 'Stop',
  'tts.settings.remove': 'Remove',
  'tts.settings.ready': 'Downloaded',
  'tts.settings.failed': 'The download didn’t finish: {error}',
  'tts.settings.checking': 'Checking this computer…',
  'tts.settings.slowBadge': 'Too slow on this computer',
  'tts.settings.slow': 'This computer made speech at {speed}× real time, and the voice needs {need}× to read without pauses. The download was removed, and {language} is read with your system’s voice.',
  'tts.settings.retry': 'Try again ({size} MB)',
  'tts.settings.unsupported.title': 'The {brand} voice isn’t supported on this computer.',
  'tts.settings.unsupported.macIntel': 'It needs a Mac with Apple silicon, and this Mac has an Intel processor. Read aloud keeps working with your system’s voices.',
  'tts.settings.unsupported.macRosetta': 'This is the Intel version of {brand}, running on a Mac with Apple silicon. Install {brand} for Apple silicon to use it. Until then, read aloud uses your system’s voices.',
  'tts.settings.unsupported.processor': 'There’s no version of it for this computer’s processor ({arch}). Read aloud keeps working with your system’s voices.',
  'tts.settings.unsupported.memory': 'It needs at least {need} GB of memory, and this computer has {have} GB. Read aloud keeps working with your system’s voices.',
  'tts.settings.unsupported.threads': 'It needs a processor with at least {need} threads, and this computer’s has {have}. Read aloud keeps working with your system’s voices.',
  'tts.settings.unavailable': 'The {brand} voice can’t run on this computer. Read aloud uses your system’s voices.',
  'tts.settings.appLanguage': 'The {brand} voice isn’t available in {language} yet. Read aloud uses your system’s voices.',
  'tts.settings.otherLanguages': 'Replies in a language the {brand} voice doesn’t speak yet are read by your system’s voice.',
  'tts.notice.unsupported': 'The {brand} voice isn’t available in {language} yet. Reading with your system’s voice.',
  'tts.notice.unsupportedUnknown': 'The {brand} voice isn’t available in this language yet. Reading with your system’s voice.',
  'tts.notice.missing': 'The {brand} voice for {language} isn’t downloaded. Reading with your system’s voice.',
  'tts.notice.device': 'The {brand} voice isn’t supported on this computer. Reading with your system’s voice.',
  'tts.notice.slow': 'This computer is too slow for the {brand} voice in {language}. Reading with your system’s voice.',
  'tts.notice.runtime': 'The {brand} voice couldn’t start. Reading with your system’s voice.',
  'tts.notice.download': 'Download ({size} MB)',
  'tts.offer': '{brand} voice',
  'tts.offer.title': 'Download a natural voice that reads on this computer ({size} MB)',
  'tts.hud.system': 'Reading with your system’s voice: the {brand} voice isn’t available in {language} yet.',
} as const
