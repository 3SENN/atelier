/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The companion file review's pure part (CO-14): only what the file brings
// shows, and a file that brings none of it says so in one line.
import type { CompanionImportPreview } from '@shared/companion'

export type ImportReviewPart = 'instructions' | 'skills' | 'routines' | 'model' | 'memory'

/** The parts of the review that show, in their order; empty means "just the companion". */
export function importReviewParts(preview: Pick<CompanionImportPreview, 'instructions' | 'skills' | 'routines' | 'model' | 'effort' | 'memoryFiles'>): ImportReviewPart[] {
  const parts: ImportReviewPart[] = []
  if (preview.instructions.trim()) parts.push('instructions')
  if (preview.skills.length > 0) parts.push('skills')
  if (preview.routines.length > 0) parts.push('routines')
  if (preview.model || preview.effort) parts.push('model')
  if (preview.memoryFiles > 0) parts.push('memory')
  return parts
}
