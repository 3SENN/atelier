/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useRef, useState, type ReactElement } from 'react'
import { PenLine, Play, UsersRound } from 'lucide-react'
import { formatTime } from '@shared/i18n/format'
import { UNSETTLED_STATUSES, lineLabel, type MeetingDetail, type MeetingNote } from '@shared/meetings'
import { formatBytes } from '@shared/i18n/format'
import { DIARIZE_MAX_MS } from '@shared/speech'
import { atelier, call, errorText } from '../api'
import { useT } from '../i18n/useT'
import { useEvent } from '../settings/data'
import { isWindows } from '../system/platform'
import { Button, InlineRename, cx, toast, useConfirm, useReducedMotion } from '../ui'
import { activeSegment, clock, offerModel, speakersView, transcriptGroups, voiceHue } from './logic'

// The transcript as bubbles labelled by audio source (MV-13): your
// microphone on the right, everyone else on the left, because the helper
// hears sources rather than voices. Both labels can be renamed for this
// meeting. Once the other voices are told apart (MV-20), each gets its own
// label and colour ("Speaker 2"), and those can be renamed too. With audio kept, each line can be played from, and the line
// being played is highlighted. While transcription runs, the words still
// being recognised show as captions at the end. Your typed notes sit at the
// time you wrote them, and a meeting continued after rejoining its call
// says where ("Continued at 14:32").

export interface TranscriptProps {
  meeting: MeetingDetail
  /** The audio's position, or null when it isn't playing. */
  playingMs: number | null
  onPlayFrom: ((ms: number) => void) | null
  /** Whether a line at this time has audio to play (a rejoin may not have kept any); all do when absent. */
  playable?(ms: number): boolean
}

export function SpeakerLabels({ meeting }: { meeting: MeetingDetail }): ReactElement {
  const t = useT()
  const [asking, setAsking] = useState(false)
  const rename = (source: 'mic' | 'system') => async (label: string) => {
    try {
      await call('meetings', 'renameLabel', meeting.id, source, label)
    } catch (err) {
      toast.show({ message: errorText(err), tone: 'error' })
      throw err
    }
  }
  const renameVoice = (n: number) => async (label: string) => {
    try {
      await call('meetings', 'renameSpeaker', meeting.id, n, label)
    } catch (err) {
      toast.show({ message: errorText(err), tone: 'error' })
      throw err
    }
  }
  const separate = async (): Promise<void> => {
    setAsking(true)
    try {
      await call('meetings', 'separateSpeakers', meeting.id)
    } catch (err) {
      toast.show({ message: errorText(err), tone: 'error' })
    } finally {
      setAsking(false)
    }
  }
  const speakers = meeting.speakers
  const { voices, line, offer } = speakersView(meeting, DIARIZE_MAX_MS)
  const others = meeting.segments.some((s) => s.source === 'system')
  const settled = !UNSETTLED_STATUSES.includes(meeting.status)
  return (
    <div className="mt-speakers" role="group" aria-label={t('meetings.labels.group')}>
      <span className="mt-speakers__caption">{t('meetings.labels.caption')}</span>
      <span className="mt-speaker mt-speaker--mic">
        <span className="mt-speaker__dot" aria-hidden="true" />
        <InlineRename value={meeting.labels.mic} label={t('meetings.labels.mic')} maxLength={40} onCommit={rename('mic')} />
      </span>
      <span className="mt-speaker mt-speaker--system">
        <span className="mt-speaker__dot" aria-hidden="true" />
        <InlineRename value={meeting.labels.system} label={t('meetings.labels.system')} maxLength={40} onCommit={rename('system')} />
      </span>
      {voices.length > 0 && <span className="mt-speakers__caption">{t('meetings.speakers.caption')}</span>}
      {voices.map((n) => (
        <span key={n} className={cx('mt-speaker', `mt-voice-${voiceHue(n)}`)}>
          <span className="mt-speaker__dot" aria-hidden="true" />
          <InlineRename value={speakers?.names[String(n)] ?? t('meetings.speakers.numbered', { n })} label={t('meetings.speakers.rename', { n })} maxLength={40} onCommit={renameVoice(n)} />
        </span>
      ))}
      {line === 'running' ? (
        <span className="mt-speakers__status" role="status">
          {t('meetings.speakers.running')}
        </span>
      ) : line === 'too-long' ? (
        // A stretch longer than the helper takes was passed over: say so, also beside the voices other stretches had.
        <span className="mt-speakers__status">{t('meetings.speakers.tooLong', { minutes: DIARIZE_MAX_MS / 60_000 })}</span>
      ) : line === 'none' ? (
        <span className="mt-speakers__status">{t('meetings.speakers.none')}</span>
      ) : line === 'no-recording' ? (
        // Keep audio recordings is off: there was nothing to listen to.
        <span className="mt-speakers__status">
          {t('meetings.speakers.noRecording')}{' '}
          <Button size="sm" variant="ghost" onClick={() => void call('pages', 'open', 'atelier://settings/transcription?highlight=transcription-record')}>
            {t('capture.card.settings')}
          </Button>
        </span>
      ) : null}
      {offer && (
        <Button size="sm" variant="ghost" icon={<UsersRound />} loading={asking} title={t('meetings.speakers.separateHint')} onClick={() => void separate()}>
          {t('meetings.speakers.separate')}
        </Button>
      )}
      {/* Off is never hidden: where it can run, a meeting with the others in it offers it. */}
      {!speakers && isWindows() && meeting.hasAudio && others && settled && <SpeakersOffer meetingId={meeting.id} />}
    </div>
  )
}

/**
 * Tell speakers apart while it is off: asks once (with the download's size),
 * turns it on, downloads the speaker models and tells this meeting's voices
 * apart. Nothing is asked of the helper before the click.
 */
function SpeakersOffer({ meetingId }: { meetingId: string }): ReactElement | null {
  const t = useT()
  const confirm = useConfirm()
  const [phase, setPhase] = useState<'idle' | 'checking' | 'downloading' | 'unavailable'>('idle')
  const [percent, setPercent] = useState(0)
  useEvent('speech-model', (e) => {
    if (e.model.id === 'speakers' && e.model.state === 'downloading') setPercent(Math.round((e.model.fraction ?? 0) * 100))
  })
  if (phase === 'unavailable') return null
  const start = async (): Promise<void> => {
    setPhase('checking')
    try {
      const outcome = await offerModel({
        model: async () => {
          const engine = await call('transcription', 'localEngine')
          const model = engine.models.find((m) => m.id === 'speakers')
          return engine.diarize && model ? model : null
        },
        confirm: (bytes) => confirm({ title: t('meetings.speakers.offerTitle'), message: t('meetings.speakers.offerMessage', { size: formatBytes(bytes) }), confirmLabel: t('meetings.speakers.offerConfirm') }),
        downloading: () => setPhase('downloading'),
        download: () => call('transcription', 'downloadModel', 'speakers'),
        // Only once the models are here: a download that failed or was cancelled leaves it off.
        enable: () => atelier.settings.set({ transcription: { speakers: true } }),
      })
      if (outcome === 'unavailable') {
        setPhase('unavailable')
        toast.show({ message: t('meetings.speakers.notHere') })
        return
      }
      if (outcome !== 'ready') {
        setPhase('idle')
        return
      }
      // The setting is on now: the meeting's own Tell speakers apart and its progress take over from here.
      await call('meetings', 'separateSpeakers', meetingId)
    } catch (err) {
      toast.show({ message: errorText(err), tone: 'error' })
      setPhase('idle')
    }
  }
  const busy = phase === 'checking' || phase === 'downloading'
  return (
    <Button size="sm" variant="ghost" icon={<UsersRound />} loading={busy} title={t('meetings.speakers.separateHint')} onClick={() => void start()}>
      {phase === 'downloading' ? t('meetings.speakers.downloading', { percent }) : t('meetings.speakers.separate')}
    </Button>
  )
}

export function Transcript({ meeting, playingMs, onPlayFrom, playable }: TranscriptProps): ReactElement {
  const t = useT()
  const reduced = useReducedMotion()
  const numbered = (n: number): string => t('meetings.speakers.numbered', { n })
  const groups = transcriptGroups(meeting.segments, meeting.notes ?? [], meeting.parts ?? [])
  const active = playingMs === null ? -1 : activeSegment(meeting.segments, playingMs)
  const activeEl = useRef<HTMLLIElement | null>(null)

  // Keep the line being played in view, without yanking the page around.
  useEffect(() => {
    if (active >= 0) activeEl.current?.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' })
  }, [active])

  const liveSources = (['mic', 'system'] as const).filter((s) => meeting.live[s]?.trim())
  const empty = meeting.segments.length === 0 && liveSources.length === 0
  const emptyText = <p className="mt-transcript__empty">{meeting.status === 'live' ? t('meetings.detail.waitingForWords') : t('meetings.detail.noTranscript')}</p>
  if (empty && groups.length === 0) return emptyText
  return (
    <>
      {empty && emptyText}
      <ol className="mt-transcript" aria-label={t('meetings.detail.transcript')}>
        {groups.map((group) => {
          if (group.kind === 'note') return <TypedNote key={group.note.id} note={group.note} />
          if (group.kind === 'continued') {
            return (
              <li key={`continued-${group.part.at}`} className="mt-continued">
                <span>{t('meetings.continued', { time: formatTime(group.part.at) })}</span>
              </li>
            )
          }
          const run = group.run
          return (
            <li key={run.segments[0]?.id ?? run.start} className={cx('mt-run', `mt-run--${run.source}`, run.speaker ? `mt-voice-${voiceHue(run.speaker)}` : null)}>
              <span className="mt-run__label">{lineLabel(meeting, run, numbered)}</span>
              <ol className="mt-run__lines">
                {run.segments.map((s, i) => {
                  const index = run.start + i
                  const on = index === active
                  return (
                    <li key={s.id} ref={on ? activeEl : undefined} className={cx('mt-line', on && 'mt-line--active')} aria-current={on || undefined}>
                      <span className="mt-line__bubble">{s.text}</span>
                      {onPlayFrom && (playable?.(s.startMs) ?? true) ? (
                        <button type="button" className="mt-line__time mt-tabular" aria-label={t('meetings.detail.playFrom', { time: clock(s.startMs) })} onClick={() => onPlayFrom(s.startMs)}>
                          <Play aria-hidden="true" />
                          {clock(s.startMs)}
                        </button>
                      ) : (
                        <span className="mt-line__time mt-tabular">{clock(s.startMs)}</span>
                      )}
                    </li>
                  )
                })}
              </ol>
            </li>
          )
        })}
        {/* Captions for the words still being recognised. */}
        {liveSources.map((source) => (
          <li key={`live-${source}`} className={cx('mt-run', `mt-run--${source}`, 'mt-run--live')} aria-live="polite">
            <span className="mt-run__label">{meeting.labels[source]}</span>
            <ol className="mt-run__lines">
              <li className="mt-line mt-line--live">
                <span className="mt-line__bubble">{meeting.live[source]}</span>
              </li>
            </ol>
          </li>
        ))}
      </ol>
    </>
  )
}

/** A note you typed, at the time you typed it (or at the end, when added afterwards). */
function TypedNote({ note }: { note: MeetingNote }): ReactElement {
  const t = useT()
  return (
    <li className="mt-typed">
      <span className="mt-typed__label">
        <PenLine aria-hidden="true" />
        {t('meetings.notes.yours')}
        <span className="mt-typed__time mt-tabular">{note.atMs === null ? t('meetings.notes.after') : clock(note.atMs)}</span>
      </span>
      <p className="mt-typed__text">{note.text}</p>
    </li>
  )
}
