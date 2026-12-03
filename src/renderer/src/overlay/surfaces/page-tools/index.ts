/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { z } from 'zod'
import type { PageCaptureProps } from '@shared/overlay/pageTools'
import type { SurfaceMap, SurfaceModule } from '../../types'
import { PageCapture } from './PageCapture'

// The page tools' surface (PT-02, PT-03): modal over its tab's pane only, so the
// rest of the window stays usable; a tab switch closes it (the still would be stale).

/** A screenshot of a large display as a data URL, with room to spare. */
const MAX_IMAGE_CHARS = 64 * 1024 * 1024

export const pageCapture: SurfaceModule<PageCaptureProps> = {
  component: PageCapture,
  props: z
    .object({
      mode: z.enum(['screenshot', 'color']),
      image: z.string().max(MAX_IMAGE_CHARS).regex(/^data:image\/(png|jpeg);base64,/),
      width: z.number().int().min(1).max(32_768),
      height: z.number().int().min(1).max(32_768),
      fullPage: z.boolean(),
    })
    .strict(),
  policy: { tier: 'interactive', size: 'fill-tab', outsideClick: 'ignore', blocksPage: true, onTabSwitch: 'close', layer: 'modal', focus: true, exitMs: 0 },
}

export const PAGE_TOOLS_SURFACE_MAP: SurfaceMap = {
  'page-capture': pageCapture as unknown as SurfaceModule<never>,
}
