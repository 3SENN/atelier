/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { z } from 'zod'
import { PHONE_SWITCH_NAMES, type PhoneLinkServices } from '@shared/phoneLink'

// Services.phoneLink's arguments (Settings › Your phone), spread by main/services.ts.

const phoneId = z.string().regex(/^[a-z0-9]{8,32}$/)

export const PHONE_LINK_SCHEMAS: {
  phoneLink: {
    [M in keyof PhoneLinkServices['phoneLink']]: z.ZodType<unknown[]>
  }
} = {
  phoneLink: {
    status: z.tuple([]),
    openPairing: z.tuple([]),
    closePairing: z.tuple([]),
    unpair: z.tuple([phoneId]),
    setSwitch: z.tuple([phoneId, z.enum(PHONE_SWITCH_NAMES), z.union([z.boolean(), z.enum(['ask', 'always', 'never'])])]),
    asks: z.tuple([]),
    answer: z.tuple([z.string().regex(/^k\d{1,12}$/), z.enum(['once', 'always', 'deny'])]),
    sendTab: z.tuple([z.string().min(1).max(200).nullable()]),
    sendTask: z.tuple([z.string().trim().min(1).max(4_000), z.string().max(4_096).nullable()]),
    stopTask: z.tuple([z.string().min(1).max(40)]),
  },
}
