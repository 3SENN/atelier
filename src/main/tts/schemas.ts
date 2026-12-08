/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { z } from 'zod'
import { TTS_LANGUAGES, TTS_RATE, TTS_TEXT_MAX, type TtsServices } from '@shared/tts'

// Services.tts' arguments (the Atelier voice), spread by main/services.ts.

const language = z.enum(TTS_LANGUAGES)
const id = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)

export const TTS_SCHEMAS: { tts: { [M in keyof TtsServices['tts']]: z.ZodType<unknown[]> } } = {
  tts: {
    status: z.tuple([]),
    install: z.tuple([language]),
    cancel: z.tuple([language]),
    remove: z.tuple([language]),
    start: z.tuple([
      z.string().min(1).max(TTS_TEXT_MAX),
      z.string().min(1).max(200),
      z.string().max(64).regex(/^(?:[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{1,8}){0,4})?$/),
      z.number().finite().min(TTS_RATE.min).max(TTS_RATE.max),
    ]),
    read: z.tuple([id]),
    stop: z.tuple([id]),
  },
}
