/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MessageKey } from '@shared/i18n/core'
import { meetingTimeline, type AudioOnlyReason, type MeetingDetail, type MeetingKind, type MeetingNote, type MeetingPart, type MeetingStatus, type MeetingSummary, type MeetingTemplate, type TranscriptSegment } from '@shared/meetings'

// Pure rules behind atelier://meetings: reading its address, labels for each
// status, the audio clock, which transcript line is playing, how the
// transcript groups into bubbles around typed notes and rejoin markers, and
// which stretch of audio plays a line.

export type MeetingsFilter = 'meetings' | 'recordings'

/** atelier://meetings?filter=recordings&q=<text>: the segment and search the page opens with. */
export function readMeetingsQuery(url: string): { filter: MeetingsFilter; q: string } {
  const query = url.split('?')[1]?.split('#')[0] ?? ''
  const params = new URLSearchParams(query)
  return { filter: params.get('filter') === 'recordings' ? 'recordings' : 'meetings', q: (params.get('q') ?? '').slice(0, 200) }
}

export function kindFor(filter: MeetingsFilter): MeetingKind {
  return filter === 'recordings' ? 'recording' : 'meeting'
}

/** 1:05, 12:40, 1:02:03. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

/** A status as the row shows it: a short word and a tone; null for a plain finished meeting. */
export function statusBadge(status: MeetingStatus): { label: MessageKey; tone: 'live' | 'busy' | 'warn' | 'error' | 'quiet' } | null {
  switch (status) {
    case 'live':
      return { label: 'meetings.status.live', tone: 'live' }
    case 'finishing':
      return { label: 'meetings.status.finishing', tone: 'busy' }
    case 'recorded':
      return { label: 'meetings.status.audioOnly', tone: 'quiet' }
    case 'summarizing':
      return { label: 'meetings.status.summarizing', tone: 'busy' }
    case 'summary-pending':
      return { label: 'meetings.status.pending', tone: 'warn' }
    case 'failed':
      return { label: 'meetings.status.failed', tone: 'error' }
    default:
      return null
  }
}

/**
 * Which actions a row offers (MV-12). A meeting recorded as audio only has
 * no transcript yet: it can be transcribed, played and exported as audio,
 * and has nothing to summarise, attach or export as text.
 */
/** What a meeting's row and page offer. With AI off (ST-71) nothing that needs a model: no summarising, no chats about it. */
export function rowActions(m: Pick<MeetingSummary, 'status' | 'hasAudio'>, o: { ai?: boolean } = {}): { summarize: boolean; retranscribe: boolean; attach: boolean; exportMarkdown: boolean; exportAudio: boolean; remove: boolean } {
  const ai = o.ai !== false
  const settled = m.status !== 'live' && m.status !== 'finishing'
  const recorded = m.status === 'recorded'
  return {
    summarize: ai && settled && m.status !== 'summarizing' && m.status !== 'failed' && !recorded,
    retranscribe: (m.status === 'failed' || recorded) && m.hasAudio,
    attach: ai && m.status !== 'failed' && !recorded,
    exportMarkdown: !recorded,
    exportAudio: settled && m.hasAudio,
    remove: settled,
  }
}

/**
 * What the notes card shows (MV-13, ST-71). Notes already written always show, also while new ones wait
 * for an engine. With AI off there is nothing to write them with: the card says so, and offers neither
 * Summarize nor the kind of meeting (which only steers the summary). Null: no card.
 */
export interface NotesView {
  /** The line on the card: being written, waiting for an engine (first notes or new ones), AI is off (queued or not), or none yet. */
  line: 'writing' | 'pending' | 'pending-again' | 'ai-off-pending' | 'ai-off' | 'none-yet' | null
  /** The notes written so far. */
  notes: boolean
  /** Summarize, Summarize again, or Try now (waiting for an engine). */
  summarize: 'first' | 'again' | 'retry' | null
  /** The kind-of-meeting picker. */
  picker: boolean
  /** Set up a model (waiting for an engine) or Open Settings › Features (AI is off). */
  settings: 'model' | 'features' | null
}

export function notesView(m: Pick<MeetingDetail, 'status' | 'summary' | 'segments'>, ai: boolean): NotesView | null {
  if (m.status === 'live' || m.status === 'finishing' || m.status === 'recorded') return null
  const has = Boolean(m.summary)
  if (m.status === 'summarizing') return { line: 'writing', notes: false, summarize: null, picker: false, settings: null }
  if (!has && (m.status === 'failed' || m.segments.length === 0)) return null
  if (!ai) {
    const queued = m.status === 'summary-pending'
    return { line: queued ? 'ai-off-pending' : has ? null : 'ai-off', notes: has, summarize: null, picker: false, settings: queued || !has ? 'features' : null }
  }
  if (m.status === 'summary-pending') return { line: has ? 'pending-again' : 'pending', notes: has, summarize: 'retry', picker: true, settings: 'model' }
  return has ? { line: null, notes: true, summarize: 'again', picker: true, settings: null } : { line: 'none-yet', notes: false, summarize: 'first', picker: true, settings: null }
}

/**
 * How an open meeting's page follows its row in the list: unchanged, patched in place (labels, voice
 * names, "telling speakers apart", progress), or loaded again (anything only the whole meeting brings).
 */
export function rowChange(current: MeetingDetail, row: MeetingSummary): 'none' | 'patch' | 'reload' {
  // Recording switched to audio only (it couldn't be transcribed), or a transcribe made it an ordinary meeting.
  const sameAudioOnly = (row.audioOnly ?? null) === (current.audioOnly ?? null)
  // MV-20: voices told apart put numbers on the lines, which only a reload brings; a name or "running" doesn't.
  const sameVoices = (row.speakers?.count ?? 0) === (current.speakers?.count ?? 0) && (row.speakers?.done ?? false) === (current.speakers?.done ?? false)
  if (!sameAudioOnly || !sameVoices || row.title !== current.title || row.status !== current.status || row.hasAudio !== current.hasAudio || row.snippet !== current.snippet) return 'reload'
  const sameLabels = !row.labels || (row.labels.mic === current.labels.mic && row.labels.system === current.labels.system)
  const sameSpeakers = JSON.stringify(row.speakers ?? null) === JSON.stringify(current.speakers ?? null)
  return sameLabels && sameSpeakers && (row.progress ?? null) === (current.progress ?? null) ? 'none' : 'patch'
}

/**
 * A meeting's live lines arrive as events; a change of status (a rejoin making it live again, its end,
 * a summary landing) loads the meeting again, as the row that follows has the new status already and
 * what changed with it (a "Continued at" marker, the rejoin's audio) comes only with the whole meeting.
 */
export function liveReloads(current: Pick<MeetingDetail, 'status'> | null, status: MeetingStatus): boolean {
  return current !== null && current.status !== status
}

/** What the voices beside a meeting's labels show (MV-20). */
export interface SpeakersView {
  /** The voices told apart, 1…count. */
  voices: number[]
  /**
   * The line beside them: telling them apart now; none found; a stretch too long for it was passed
   * over (also when other stretches had voices); or this meeting kept no recording to tell them apart from.
   */
  line: 'running' | 'none' | 'too-long' | 'no-recording' | null
  /** Tell speakers apart: a settled meeting with the others in it and audio not all told apart yet. */
  offer: boolean
}

export function speakersView(m: Pick<MeetingDetail, 'speakers' | 'segments' | 'status' | 'hasAudio' | 'audioUrl' | 'parts' | 'durationMs' | 'startedAt'>, maxMs: number): SpeakersView {
  const speakers = m.speakers
  const voices = Array.from({ length: speakers?.count ?? 0 }, (_, i) => i + 1)
  const others = m.segments.some((s) => s.source === 'system')
  const settled = m.status !== 'live' && m.status !== 'finishing'
  if (!speakers) return { voices, line: null, offer: false }
  if (speakers.running) return { voices, line: 'running', offer: false }
  if (!others || !settled) return { voices, line: null, offer: false }
  if (!m.hasAudio) return { voices, line: voices.length === 0 ? 'no-recording' : null, offer: false }
  if (!speakers.done) return { voices, line: null, offer: true }
  const tooLong = audioStretches(m).some((s) => s.durationMs > maxMs)
  return { voices, line: tooLong ? 'too-long' : voices.length === 0 ? 'none' : null, offer: false }
}

/**
 * A rejoin's stretch that could only be recorded, not transcribed (MV-23): the first one that kept its
 * audio, so the page can say so and offer Transcribe again. Null while the meeting is busy.
 */
export function partToTranscribe(m: Pick<MeetingDetail, 'parts' | 'status'>): { at: number; reason: AudioOnlyReason } | null {
  if (m.status === 'live' || m.status === 'finishing' || m.status === 'summarizing' || m.status === 'recorded') return null
  const part = m.parts?.find((p) => p.audioOnly && p.audioUrl)
  return part?.audioOnly ? { at: part.at, reason: part.audioOnly } : null
}

export interface ModelOfferSteps {
  /** The model's state and download size now; null where this computer can't run it. */
  model(): Promise<{ state: string; bytes: number } | null>
  /** Asks once, with the size, before anything downloads. */
  confirm(bytes: number): Promise<boolean>
  /** Downloads it; resolves when done or cancelled, rejects when it failed. */
  download(): Promise<void>
  /** Turns its setting on: only once the model is here. */
  enable(): Promise<unknown>
  downloading?(): void
}

/**
 * A model offered on a meeting's page (Tell speakers apart, Transcribe on this computer): asks with its
 * size, downloads it, and turns its setting on only once it's here, so a download that failed or was
 * cancelled leaves the setting as it was. 'ready': on, and the page goes on with it.
 */
export async function offerModel(steps: ModelOfferSteps): Promise<'unavailable' | 'declined' | 'missing' | 'ready'> {
  const model = await steps.model()
  if (!model) return 'unavailable'
  if (model.state !== 'ready') {
    if (!(await steps.confirm(model.bytes))) return 'declined'
    steps.downloading?.()
    await steps.download()
    // Cancelled from Settings: nothing to turn on yet.
    if ((await steps.model())?.state !== 'ready') return 'missing'
  }
  await steps.enable()
  return 'ready'
}

/** The transcribe action's label: the first time for audio only, again after a failure. */
export function transcribeLabel(status: MeetingStatus): MessageKey {
  return status === 'recorded' ? 'meetings.row.transcribe' : 'meetings.row.retranscribe'
}

/** The transcript line playing at `ms`: the last one that has started. -1 before the first. */
export function activeSegment(segments: readonly Pick<TranscriptSegment, 'startMs' | 'endMs'>[], ms: number): number {
  let lo = 0
  let hi = segments.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if ((segments[mid]?.startMs ?? Infinity) <= ms) {
      found = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return found
}

export interface TranscriptRun {
  source: TranscriptSegment['source']
  /** MV-20: the voice among the others, when they were told apart. */
  speaker?: number
  /** Index of the first segment in the run. */
  start: number
  segments: TranscriptSegment[]
}

/** How many hues the voices take turns with (meetings.css has one class per hue). */
export const VOICE_HUES = 7

/** The hue class number (1…VOICE_HUES) for a voice. */
export function voiceHue(speaker: number): number {
  return ((Math.max(1, Math.floor(speaker)) - 1) % VOICE_HUES) + 1
}

const sameVoice = (run: TranscriptRun, s: TranscriptSegment): boolean => run.source === s.source && run.speaker === s.speaker

const newRun = (s: TranscriptSegment, start: number): TranscriptRun => ({ source: s.source, ...(s.speaker ? { speaker: s.speaker } : {}), start, segments: [s] })

/** Consecutive lines from the same source (and voice, once told apart) share one label, like a chat. */
export function transcriptRuns(segments: readonly TranscriptSegment[]): TranscriptRun[] {
  const runs: TranscriptRun[] = []
  segments.forEach((s, i) => {
    const last = runs[runs.length - 1]
    if (last && sameVoice(last, s)) last.segments.push(s)
    else runs.push(newRun(s, i))
  })
  return runs
}

/** Merges a live update into a detail's segments, skipping any already there. */
export function appendSegments(current: readonly TranscriptSegment[], appended: readonly TranscriptSegment[]): TranscriptSegment[] {
  if (appended.length === 0) return [...current]
  const seen = new Set(current.map((s) => s.id))
  return [...current, ...appended.filter((s) => !seen.has(s.id))]
}

/** Merges new typed notes into a detail's, skipping any already there (the page's own reply and the live event both bring it). */
export function appendNotes(current: readonly MeetingNote[], added: readonly MeetingNote[]): MeetingNote[] {
  const seen = new Set(current.map((n) => n.id))
  return [...current, ...added.filter((n) => !seen.has(n.id))]
}

export type TranscriptGroup = { kind: 'run'; run: TranscriptRun } | { kind: 'note'; note: MeetingNote } | { kind: 'continued'; part: MeetingPart }

/** The transcript's bubbles with typed notes and "Continued at" markers at their time; a note or marker splits a run. */
export function transcriptGroups(segments: readonly TranscriptSegment[], notes: readonly MeetingNote[] = [], parts: readonly MeetingPart[] = []): TranscriptGroup[] {
  const groups: TranscriptGroup[] = []
  for (const item of meetingTimeline(segments, notes, parts)) {
    if (item.kind === 'note') groups.push({ kind: 'note', note: item.note })
    else if (item.kind === 'continued') groups.push({ kind: 'continued', part: item.part })
    else {
      const last = groups[groups.length - 1]
      if (last?.kind === 'run' && sameVoice(last.run, item.segment)) last.run.segments.push(item.segment)
      else groups.push({ kind: 'run', run: newRun(item.segment, item.index) })
    }
  }
  return groups
}

export interface AudioStretch {
  src: string
  /** Where it starts on the transcript's clock. */
  offsetMs: number
  /** Where the next stretch starts; null for the last one. */
  endMs: number | null
  durationMs: number
  /** When it was recorded. */
  at: number
}

/** The meeting's audio, one player per stretch that kept it: the meeting itself, then each rejoin. */
export function audioStretches(m: Pick<MeetingDetail, 'audioUrl' | 'parts' | 'durationMs' | 'startedAt'>): AudioStretch[] {
  const starts = [{ src: m.audioUrl, offsetMs: 0, at: m.startedAt }, ...(m.parts ?? []).map((p) => ({ src: p.audioUrl, offsetMs: p.offsetMs, at: p.at }))]
  return starts.flatMap((s, i) => {
    if (!s.src) return []
    const endMs = starts[i + 1]?.offsetMs ?? null
    return [{ src: s.src, offsetMs: s.offsetMs, endMs, at: s.at, durationMs: Math.max(0, (endMs ?? m.durationMs) - s.offsetMs) }]
  })
}

/** The player (index into `stretches`) whose audio holds `ms`; -1 when its stretch kept no audio. */
export function stretchAt(stretches: readonly Pick<AudioStretch, 'offsetMs' | 'endMs'>[], ms: number): number {
  return stretches.findIndex((s) => ms >= s.offsetMs && (s.endMs === null || ms < s.endMs))
}

/** The template picker's choices, in the order shown. */
export const TEMPLATE_LABELS: Record<MeetingTemplate, MessageKey> = {
  general: 'meetings.template.general',
  'one-on-one': 'meetings.template.one-on-one',
  standup: 'meetings.template.standup',
  sales: 'meetings.template.sales',
  interview: 'meetings.template.interview',
  lecture: 'meetings.template.lecture',
}

/** A size for humans: 820 KB, 14.2 MB. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}
