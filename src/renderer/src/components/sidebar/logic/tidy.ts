/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { t } from '@shared/i18n/core'
import type { TidyResult } from '@shared/services/tabs'

/** The toast Tidy up shows, and the Tidy tabs run its Undo puts back. */
export interface TidyUpReport {
  message: string
  tone: 'success' | 'info'
  undoTabs: string | null
}

/**
 * What the sidebar's Tidy up says (SH-69a): what Tidy tabs did and how many
 * quiet chats left the sidebar, in one toast with one Undo. Tidy tabs counts
 * only when this press ran it: a press that joined a run already in progress
 * (`joined`) leaves the tabs to that run's own toast and Undo. Null says
 * nothing: the run failed (an error toast says so) or was joined, and no
 * chats left.
 */
export function tidyUpReport(tabs: TidyResult | null, chats: number, chatsShown: boolean): TidyUpReport | null {
  const own = tabs && !tabs.joined ? tabs : null
  const parts = [
    ...(own && own.closed > 0 ? [t('tabs.tidy.closed', { count: own.closed })] : []),
    ...(own && own.grouped > 0 ? [t('tabs.tidy.grouped', { count: own.grouped })] : []),
    ...(own && own.folded > 0 ? [t('tabs.tidy.folded', { count: own.folded })] : []),
    ...(chats > 0 ? [t('tabs.tidy.chats', { count: chats })] : []),
  ]
  if (parts.length > 0) return { message: t('tabs.tidy.done', { parts: parts.join(', ') }), tone: 'success', undoTabs: own?.undo ?? null }
  if (!own) return null
  return { message: chatsShown ? t('tabs.tidy.nothingAll') : t('tabs.tidy.nothing'), tone: 'info', undoTabs: null }
}
