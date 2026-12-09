/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ReactElement } from 'react'
import { Clock3, Sparkles } from 'lucide-react'
import { DEFAULT_MEETING_TEMPLATE, MEETING_TEMPLATES, type MeetingDetail, type MeetingTemplate } from '@shared/meetings'
import { call } from '../api'
import { useT } from '../i18n/useT'
import { Button, Select, SkeletonText } from '../ui'
import type { MessageKey } from '@shared/i18n/core'
import { TEMPLATE_LABELS, notesView, type NotesView } from './logic'

// The notes on a meeting (MV-13): the summary, takeaways, decisions, action
// items and participants. While they are being written it shows a skeleton;
// with no engine ready it says they will follow (MV-11, ST-20), above the
// notes already written; before any notes exist it offers Summarize. Beside
// the actions, the kind of meeting (General, 1:1, Stand-up…) the notes are
// written for. With AI off (ST-71) it says so and offers neither (notesView).

/** What the notes are written for; changing it writes notes that exist again. */
export function TemplatePicker({ meeting, onChange, disabled = false }: { meeting: MeetingDetail; onChange(template: MeetingTemplate): void; disabled?: boolean }): ReactElement {
  const t = useT()
  return (
    <span className="mt-template">
      <span className="mt-template__label" aria-hidden="true">
        {t('meetings.template.label')}
      </span>
      <Select
        size="sm"
        value={meeting.template ?? DEFAULT_MEETING_TEMPLATE}
        options={MEETING_TEMPLATES.map((value) => ({ value, label: t(TEMPLATE_LABELS[value]) }))}
        aria-label={t('meetings.template.label')}
        disabled={disabled}
        onChange={onChange}
      />
    </span>
  )
}

export function SummaryCard({ meeting, ai, onSummarize, onTemplate, busy }: { meeting: MeetingDetail; ai: boolean; onSummarize(): void; onTemplate(template: MeetingTemplate): void; busy: boolean }): ReactElement | null {
  const t = useT()
  const view = notesView(meeting, ai)
  if (!view) return null
  if (view.line === 'writing') {
    return (
      <section className="mt-notes mt-notes--loading" aria-busy="true" aria-label={t('meetings.detail.summary')}>
        <p className="mt-notes__status">
          <Sparkles aria-hidden="true" />
          {t('meetings.detail.writing')}
        </p>
        <SkeletonText lines={4} />
      </section>
    )
  }
  const s = view.notes ? meeting.summary : null
  const line = view.line ? (
    <p className="mt-notes__status">
      {(view.line === 'pending' || view.line === 'pending-again' || view.line === 'ai-off-pending') && <Clock3 aria-hidden="true" />}
      {t(LINES[view.line])}
    </p>
  ) : null
  const actions =
    view.summarize || view.picker || view.settings ? (
      <div className="mt-notes__actions">
        {view.settings === 'model' && (
          <Button size="sm" variant="secondary" onClick={() => void call('pages', 'open', 'atelier://settings/model')}>
            {t('meetings.detail.pendingAction')}
          </Button>
        )}
        {view.settings === 'features' && (
          <Button size="sm" variant="secondary" onClick={() => void call('pages', 'open', 'atelier://settings/features')}>
            {t('features.off.settings')}
          </Button>
        )}
        {view.summarize && (
          <Button size="sm" variant={view.summarize === 'first' ? 'primary' : 'ghost'} icon={view.summarize === 'retry' ? undefined : <Sparkles />} loading={busy} onClick={onSummarize}>
            {t(view.summarize === 'first' ? 'meetings.row.summarize' : view.summarize === 'again' ? 'meetings.row.summarizeAgain' : 'meetings.detail.tryNow')}
          </Button>
        )}
        {view.picker && <TemplatePicker meeting={meeting} onChange={onTemplate} disabled={busy} />}
      </div>
    ) : null
  if (!s) {
    return (
      <section className="mt-notes mt-notes--note" aria-label={t('meetings.detail.summary')}>
        {line}
        {actions}
      </section>
    )
  }
  return (
    <section className="mt-notes" aria-label={t('meetings.detail.summary')}>
      {line}
      {s.summary && <p className="mt-notes__summary">{s.summary}</p>}
      {s.takeaways.length > 0 && (
        <>
          <h3 className="mt-notes__heading">{t('meetings.detail.takeaways')}</h3>
          <ul className="mt-notes__list">
            {s.takeaways.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </>
      )}
      {s.decisions.length > 0 && (
        <>
          <h3 className="mt-notes__heading">{t('meetings.detail.decisions')}</h3>
          <ul className="mt-notes__list">
            {s.decisions.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </>
      )}
      {s.actionItems.length > 0 && (
        <>
          <h3 className="mt-notes__heading">{t('meetings.detail.actionItems')}</h3>
          <ul className="mt-notes__list mt-notes__list--tasks">
            {s.actionItems.map((a) => (
              <li key={a.text}>
                {a.text}
                {a.owner && <span className="mt-notes__owner">{a.owner}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      {s.participants.length > 0 && (
        <>
          <h3 className="mt-notes__heading">{t('meetings.detail.participants')}</h3>
          <ul className="mt-notes__people">
            {s.participants.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </>
      )}
      {actions}
    </section>
  )
}

const LINES: Record<NonNullable<Exclude<NotesView['line'], 'writing'>>, MessageKey> = {
  pending: 'meetings.detail.pending',
  'pending-again': 'meetings.detail.pendingAgain',
  'ai-off-pending': 'meetings.detail.aiOffPending',
  'ai-off': 'meetings.detail.aiOff',
  'none-yet': 'meetings.detail.noNotes',
}
