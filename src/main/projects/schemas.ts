/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The projectFolders service's argument schemas (src/shared/projects.ts).
import { z } from 'zod'
import { PACK_ID_PATTERN } from '@shared/packs'
import { PROJECT_NAME_MAX, PROJECT_TEMPLATES } from '@shared/projects'

const packId = z.string().regex(PACK_ID_PATTERN)
const chatId = z.string().min(1).max(64)
// A full path: the folder picker gives one, and main refuses a relative one too.
const folder = z.string().trim().min(2).max(1024).refine((p) => !p.includes('\0'))

export const PROJECTS_SCHEMAS = {
  projectFolders: {
    defaultFolder: z.tuple([z.string().max(PROJECT_NAME_MAX), z.string().max(10_000)]),
    chooseFolder: z.tuple([]),
    start: z.tuple([
      z
        .object({
          description: z.string().trim().min(1).max(10_000),
          template: z.enum(PROJECT_TEMPLATES),
          name: z.string().trim().max(PROJECT_NAME_MAX).optional(),
          folder: folder.nullable().optional(),
          companionId: z.string().min(1).max(64).optional(),
        })
        .strict(),
    ]),
    forChat: z.tuple([chatId]),
    forDraft: z.tuple([packId]),
    packIt: z.tuple([packId]),
    reveal: z.tuple([packId]),
    continueInFolder: z.tuple([packId]),
  },
}
