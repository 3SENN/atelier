/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The Studio pill in a Creator chat's header (docs/studio.md › The Studio
// bar): the draft's name and how it is, opening the Studio sheet.
import type { ReactElement } from 'react'
import { Wand2 } from 'lucide-react'
import type { StudioDraftView } from '@shared/studio'
import { useT } from '../i18n/useT'
import { StatusDot, cx } from '../ui'
import { openStudioSheet, useStudioSheet } from './useStudio'

type Tone = 'ready' | 'problem' | 'idle'

/** How the draft is, in a word or two, with a tone for its dot. */
export function studioState(view: StudioDraftView, t: ReturnType<typeof useT>): { tone: Tone; label: string; hint: string } {
  if (view.problems.length > 0) {
    return { tone: 'problem', label: t('studio.state.problems', { count: view.problems.length }), hint: view.running ? t('studio.state.oldVersionHint') : t('studio.state.notRunning') }
  }
  if (view.lastCheck && !view.lastCheck.ok) return { tone: 'problem', label: t('studio.state.checksFailed'), hint: t('studio.state.runningHint') }
  if (!view.running && view.showable) return { tone: 'idle', label: t('studio.state.notRunning'), hint: t('studio.state.runningHint') }
  return { tone: 'ready', label: t('studio.state.ready'), hint: t('studio.state.runningHint') }
}

export function StudioState({ view }: { view: StudioDraftView }): ReactElement {
  const t = useT()
  const state = studioState(view, t)
  return (
    <span className={cx('studio-state', `studio-state--${state.tone}`)} title={state.hint}>
      <StatusDot status={state.tone === 'problem' ? 'error' : state.tone === 'ready' ? 'success' : 'idle'} label="" pulse={false} />
      {state.label}
    </span>
  )
}

/** The pill: Draft, the name, the state; it opens the Studio sheet. */
export function StudioPill({ chatId, view }: { chatId: string; view: StudioDraftView }): ReactElement {
  const t = useT()
  const sheet = useStudioSheet()
  const open = sheet.chatId === chatId
  return (
    <button
      type="button"
      className="studio-pill"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={t('studio.bar.label', { name: view.name })}
      onClick={() => openStudioSheet(chatId, view.problems.length > 0 || (view.lastCheck && !view.lastCheck.ok) ? 'checks' : undefined)}
    >
      <Wand2 aria-hidden="true" className="studio-pill__icon" />
      <span className="studio-pill__eyebrow">{t('studio.bar.draft')}</span>
      <span className="studio-pill__name">{view.name}</span>
      <StudioState view={view} />
    </button>
  )
}
