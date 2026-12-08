/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useState, type ReactElement, type ReactNode } from 'react'
import { PenLine } from 'lucide-react'
import { MEETING_NOTE_MAX, MEETING_NOTES_MAX, type MeetingDetail, type MeetingNote } from '@shared/meetings'
import { call, errorText } from '../api'
import { useT } from '../i18n/useT'
import { TextInput } from '../settings/kit'
import { Button, toast } from '../ui'

// Typing a note on the meeting page. While the meeting records, main stamps
// it with the recording's time so it sits beside what was being said; after
// the meeting it goes at the end. Notes go into the summary, the export and
// what a chat gets, marked as yours.

export function NoteComposer({ meeting, onAdded, trailing }: { meeting: MeetingDetail; onAdded(note: MeetingNote): void; trailing?: ReactNode }): ReactElement {
  const t = useT()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const full = (meeting.notes?.length ?? 0) >= MEETING_NOTES_MAX
  const recording = meeting.status === 'live'

  const add = async (): Promise<void> => {
    const clean = text.trim()
    if (!clean || busy || full) return
    setBusy(true)
    try {
      onAdded(await call('meetings', 'addNote', meeting.id, clean.slice(0, MEETING_NOTE_MAX)))
      setText('')
    } catch (err) {
      toast.show({ message: errorText(err), tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="mt-composer"
      onSubmit={(e) => {
        e.preventDefault()
        void add()
      }}
    >
      <PenLine className="mt-composer__icon" aria-hidden="true" />
      <TextInput
        className="mt-composer__input"
        value={text}
        maxLength={MEETING_NOTE_MAX}
        disabled={full}
        placeholder={full ? t('meetings.notes.full') : t(recording ? 'meetings.notes.placeholder' : 'meetings.notes.placeholderAfter')}
        aria-label={t('meetings.notes.label')}
        onChange={(e) => setText(e.target.value)}
      />
      <Button size="sm" variant="secondary" type="submit" disabled={!text.trim() || full} loading={busy}>
        {t('meetings.notes.add')}
      </Button>
      {trailing}
    </form>
  )
}
