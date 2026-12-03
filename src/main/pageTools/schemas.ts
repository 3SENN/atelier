/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { z } from 'zod'
import type { OpenWithServices } from '@shared/openWith'

// Argument schemas for Services.openWith (PT-04). main/services.ts spreads them.
const subject = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('download'), id: z.string().min(1).max(200) }).strict(),
  z.object({ kind: z.literal('viewer'), token: z.string().min(1).max(200) }).strict(),
  z.object({ kind: z.literal('library'), id: z.string().min(1).max(200) }).strict(),
])

export const OPEN_WITH_SCHEMAS: { openWith: { [M in keyof OpenWithServices['openWith']]: z.ZodType<unknown[]> } } = {
  openWith: {
    targets: z.tuple([subject]),
    open: z.tuple([subject, z.string().min(1).max(200)]),
  },
}
