/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useRef, useState } from 'react'
import { IDLE_CAPTURE, type CaptureStatus } from '@shared/meetingCapture'
import type { MeetingDetail, MeetingKind, MeetingSummary } from '@shared/meetings'
import { atelier, call, errorText } from '../api'
import { useEvent } from '../settings/data'
import { appendNotes, appendSegments } from './logic'

// Live data for atelier://meetings: the list (kept in step with 'meetings'),
// one meeting (with 'meeting-live' lines and typed notes as they arrive) and
// the recorder's status for the live row and the start pill.

export interface ListState {
  items: MeetingSummary[] | null
  error: string | null
  reload(): Promise<void>
}

/** The list for one kind and search; a search goes back to main, which also looks through transcripts. */
export function useMeetingList(kind: MeetingKind, query: string): ListState {
  const [items, setItems] = useState<MeetingSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const generation = useRef(0)
  const q = query.trim()

  const load = async (): Promise<void> => {
    const mine = ++generation.current
    try {
      const next = await call('meetings', 'list', { kind, ...(q ? { query: q } : {}) })
      if (mine !== generation.current) return
      setItems(next)
      setError(null)
    } catch (err) {
      if (mine === generation.current) setError(errorText(err))
    }
  }

  // Search as you type, a beat after the last key; the old rows stay until the new ones arrive.
  useEffect(() => {
    const timer = setTimeout(() => void load(), q ? 180 : 0)
    return () => clearTimeout(timer)
  }, [kind, q])

  const refresh = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEvent('meetings', (e) => {
    if (!q) {
      generation.current++
      setItems(e.items.filter((m) => m.kind === kind))
      setError(null)
      return
    }
    if (refresh.current) clearTimeout(refresh.current)
    refresh.current = setTimeout(() => void load(), 250)
  })
  useEffect(() => () => {
    if (refresh.current) clearTimeout(refresh.current)
  }, [])

  return { items, error, reload: load }
}

export interface DetailState {
  meeting: MeetingDetail | null
  error: string | null
  /** The meeting was deleted while open. */
  gone: boolean
  reload(): Promise<void>
  /** Applies a change the page just made (a note, a template) before main's echo arrives. */
  patch(fn: (m: MeetingDetail) => MeetingDetail): void
}

export function useMeetingDetail(id: string): DetailState {
  const [meeting, setMeeting] = useState<MeetingDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [gone, setGone] = useState(false)
  const latest = useRef<MeetingDetail | null>(null)
  latest.current = meeting

  const load = async (): Promise<void> => {
    try {
      const next = await call('meetings', 'get', id)
      setMeeting(next)
      setError(null)
      setGone(false)
    } catch (err) {
      setError(errorText(err))
    }
  }

  useEffect(() => {
    setMeeting(null)
    setGone(false)
    void load()
  }, [id])

  useEvent('meeting-live', (e) => {
    if (e.id !== id) return
    setMeeting((m) => (m ? { ...m, segments: appendSegments(m.segments, e.appended), live: e.live, status: e.status, ...(e.notes ? { notes: appendNotes(m.notes ?? [], e.notes) } : {}) } : m))
  })

  // Titles, summaries, labels and progress come with the list; reload when this meeting's row changed.
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEvent('meetings', (e) => {
    const row = e.items.find((m) => m.id === id)
    const current = latest.current
    if (!row) {
      if (current) setGone(true)
      return
    }
    if (!current) return
    // Recording switched to audio only (this Mac couldn't transcribe), or a transcribe made it an ordinary meeting.
    const sameAudioOnly = (row.audioOnly ?? null) === (current.audioOnly ?? null)
    // MV-20: voices told apart put numbers on the lines, which only a reload brings; a name or "running" doesn't.
    const sameVoices = (row.speakers?.count ?? 0) === (current.speakers?.count ?? 0) && (row.speakers?.done ?? false) === (current.speakers?.done ?? false)
    if (sameAudioOnly && sameVoices && row.title === current.title && row.status === current.status && row.hasAudio === current.hasAudio && row.snippet === current.snippet) {
      // Labels, voice names and progress alone need no full reload.
      const sameLabels = !row.labels || (row.labels.mic === current.labels.mic && row.labels.system === current.labels.system)
      const sameSpeakers = JSON.stringify(row.speakers ?? null) === JSON.stringify(current.speakers ?? null)
      if (sameLabels && sameSpeakers && (row.progress ?? null) === (current.progress ?? null)) return
      const { speakers: _old, ...rest } = current
      setMeeting({ ...rest, labels: row.labels ? { ...row.labels } : current.labels, progress: row.progress ?? null, ...(row.speakers ? { speakers: row.speakers } : {}) })
      return
    }
    if (reloadTimer.current) clearTimeout(reloadTimer.current)
    reloadTimer.current = setTimeout(() => void load(), 120)
  })
  useEffect(() => () => {
    if (reloadTimer.current) clearTimeout(reloadTimer.current)
  }, [])

  const patch = (fn: (m: MeetingDetail) => MeetingDetail): void => setMeeting((m) => (m ? fn(m) : m))
  return { meeting, error, gone, reload: load, patch }
}

/** The recorder's status, live. */
export function useCaptureStatus(): CaptureStatus {
  const [status, setStatus] = useState<CaptureStatus>(IDLE_CAPTURE)
  useEffect(() => {
    let alive = true
    void call('meetingCapture', 'status').then((s) => alive && setStatus(s), () => undefined)
    const off = atelier.onAppEvent((e) => {
      if (e.type === 'meeting-capture') setStatus(e.status)
    })
    return () => {
      alive = false
      off()
    }
  }, [])
  return status
}
