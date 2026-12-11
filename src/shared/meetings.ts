/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The meetings library: finished and live meetings and recordings,
// their transcripts, summaries and audio. Files live at
// userData/meetings/<id>/{meta.json, transcript.jsonl, summary.json, audio.m4a}
// plus notes.jsonl (typed notes) and audio-<n>.m4a (a stretch recorded after
// rejoining the same call). Meeting capture writes live meetings through MeetingStore.
import type { CaptureStatus, MeetingProvider } from './meetingCapture'
import type { SpeechErrorCode, SpeechSource } from './speech'

export type MeetingKind = 'meeting' | 'recording'

/** 'recorded': kept as audio only, with no transcript (yet). */
export type MeetingStatus = 'live' | 'finishing' | 'recorded' | 'transcribed' | 'summarizing' | 'summarized' | 'summary-pending' | 'failed'

/**
 * Why a meeting is recorded as audio only: you chose Record audio only, or
 * this Mac couldn't transcribe it (Speech Recognition is off for Atelier, the
 * language isn't supported, or its recognizer couldn't listen then: offline,
 * or Dictation off), so Atelier recorded the audio instead of failing.
 */
export type AudioOnlyReason = 'chosen' | 'speech-denied' | 'locale-unsupported' | 'recognizer-unavailable'

/** The reasons Atelier fell back to audio only (not ones you chose). */
export type AudioOnlyFallback = Exclude<AudioOnlyReason, 'chosen'>

/** The audio-only reason a failed transcription start falls back to; null when recording can't help either. */
export function audioOnlyFallback(code: SpeechErrorCode): AudioOnlyFallback | null {
  return code === 'speech-denied' || code === 'locale-unsupported' || code === 'recognizer-unavailable' ? code : null
}

/** `mic-lost`: the microphone went away mid-call and none could take over; the other side was still recorded. */
export type MeetingWarning = 'screen-missing' | 'device-fallback' | 'interrupted' | 'mic-lost'

/** Statuses whose transcript can still change; an attached meeting is held until it leaves them (MV-14). */
export const UNSETTLED_STATUSES: readonly MeetingStatus[] = ['live', 'finishing']

export interface TranscriptSegment {
  id: string
  source: SpeechSource
  text: string
  /** Audio time in ms, pauses excluded. */
  startMs: number
  endMs: number
  /** MV-20: which of the other voices said it (1, 2, …), once speakers were told apart; only on 'system' lines. */
  speaker?: number
}

/** The most voices a meeting tells apart (the helper's limit). */
export const MEETING_SPEAKERS_MAX = 63

/** MV-20: the other voices told apart in a meeting's recording. */
export interface MeetingSpeakers {
  /** How many were told apart; lines carry 1…count. */
  count: number
  /** Names the person gave them, by number. */
  names: Record<string, string>
  /** Being told apart now. */
  running: boolean
  /** Every stretch of audio has been through it (there is nothing left to tell apart). */
  done: boolean
}

/**
 * The label a line shows: the microphone's, a name given to its voice, "Speaker 2" (`numbered`, in the
 * page's language), or, for a line no voice was found for, the label of everyone else.
 */
export function lineLabel(m: { labels: { mic: string; system: string }; speakers?: MeetingSpeakers | null }, s: Pick<TranscriptSegment, 'source' | 'speaker'>, numbered: (n: number) => string): string {
  if (s.source === 'mic' || !s.speaker) return m.labels[s.source]
  return m.speakers?.names[String(s.speaker)] ?? numbered(s.speaker)
}

export interface MeetingSummary {
  id: string
  kind: MeetingKind
  title: string
  provider: MeetingProvider | null
  url: string | null
  startedAt: number
  durationMs: number
  status: MeetingStatus
  hasAudio: boolean
  sizeBytes: number
  snippet: string
  /** 0..1 while the meeting is transcribed again from its audio; null or absent otherwise. */
  progress?: number | null
  /** Speaker labels, so an open meeting page hears a rename made elsewhere. */
  labels?: { mic: string; system: string }
  /** Recorded as audio only, and why; absent or null once it has a transcript. */
  audioOnly?: AudioOnlyReason | null
  /** MV-20: the voices told apart; absent when that is off and was never done. */
  speakers?: MeetingSpeakers
}

export interface MeetingNotes {
  title: string
  summary: string
  takeaways: string[]
  decisions: string[]
  actionItems: { text: string; owner?: string }[]
  participants: string[]
}

/** The kind of meeting the notes are written for: it shapes what the summary emphasises, never its shape. */
export const MEETING_TEMPLATES = ['general', 'one-on-one', 'standup', 'sales', 'interview', 'lecture'] as const
export type MeetingTemplate = (typeof MEETING_TEMPLATES)[number]
export const DEFAULT_MEETING_TEMPLATE: MeetingTemplate = 'general'

export function isMeetingTemplate(value: unknown): value is MeetingTemplate {
  return typeof value === 'string' && (MEETING_TEMPLATES as readonly string[]).includes(value)
}

/** A note the person typed on the meeting page, during the meeting or after it. */
export interface MeetingNote {
  id: string
  text: string
  /** Audio time it was typed at (the transcript's clock, pauses excluded); null for a note added after the meeting. */
  atMs: number | null
  /** When it was written. */
  createdAt: number
}

export const MEETING_NOTE_MAX = 2000
export const MEETING_NOTES_MAX = 500

/**
 * When in the recording a note typed now belongs: the recorder's clock
 * (pauses left out, the transcript's clock) while it records this meeting;
 * null otherwise, for a note added after the meeting.
 */
export function noteTime(status: Pick<CaptureStatus, 'state' | 'meetingId' | 'elapsedMs'> | null, id: string): number | null {
  if (!status || status.meetingId !== id) return null
  return status.state === 'recording' || status.state === 'paused' || status.state === 'stopping' ? Math.max(0, Math.round(status.elapsedMs)) : null
}

/** A stretch recorded after rejoining the same call; the meeting's first stretch is the meeting itself. */
export interface MeetingPart {
  /** When it began. */
  at: number
  /** Where it begins on the transcript's clock: how long the meeting was before it. */
  offsetMs: number
}

/** A rejoin of the same call this soon after a meeting ended continues that meeting. */
export const CONTINUE_WITHIN_MS = 10 * 60_000

/** What a new start looks at to decide whether it continues a recent meeting (MeetingStore.recent). */
export interface ContinuationCandidate {
  id: string
  kind: MeetingKind
  /** The title the meeting started with (a summary may have renamed it since). */
  title: string
  /** What it is called now, for a card offering to carry on with it. */
  name?: string
  provider: MeetingProvider | null
  url: string | null
  status: MeetingStatus
  endedAt: number | null
  audioOnly: AudioOnlyReason | null
}

export interface MeetingDetail extends MeetingSummary {
  segments: TranscriptSegment[]
  live: Partial<Record<SpeechSource, string>>
  /** Speaker labels; 'You' and 'Others' until renamed. */
  labels: { mic: string; system: string }
  summary: MeetingNotes | null
  /** atelier-media://meeting/<id>/audio */
  audioUrl: string | null
  error: SpeechErrorCode | null
  warnings: MeetingWarning[]
  /** What the notes are written for; 'general' when absent. */
  template?: MeetingTemplate
  /** Typed notes, oldest first. */
  notes?: MeetingNote[]
  /**
   * Stretches recorded after rejoining the same call, with their own audio (atelier-media://meeting/<id>/audio-<n>)
   * when kept, and why one was recorded as audio only (it couldn't be transcribed then; Transcribe again does it).
   */
  parts?: Array<MeetingPart & { audioUrl: string | null; audioOnly?: AudioOnlyReason }>
  /** The language it was recorded in (BCP 47). */
  locale?: string
}

export type TimelineItem =
  | { kind: 'segment'; segment: TranscriptSegment; /** Its index in `segments`. */ index: number }
  | { kind: 'note'; note: MeetingNote }
  | { kind: 'continued'; part: MeetingPart }

/**
 * The transcript with typed notes and rejoin markers at their time, as the
 * page, the export and the summary read it. Lines stay in the order they
 * were heard; a note or marker goes before the first line that starts at or
 * after it. Notes added after the meeting come last.
 */
export function meetingTimeline(segments: readonly TranscriptSegment[], notes: readonly MeetingNote[] = [], parts: readonly MeetingPart[] = []): TimelineItem[] {
  const timed: Array<{ at: number; rank: number; item: TimelineItem }> = [
    ...parts.map((part) => ({ at: part.offsetMs, rank: 0, item: { kind: 'continued' as const, part } })),
    ...notes.flatMap((note) => (note.atMs === null ? [] : [{ at: note.atMs, rank: 1, item: { kind: 'note' as const, note } }])),
  ].sort((a, b) => a.at - b.at || a.rank - b.rank)
  const out: TimelineItem[] = []
  let next = 0
  const until = (ms: number): void => {
    for (let t = timed[next]; t && t.at <= ms; t = timed[++next]) out.push(t.item)
  }
  segments.forEach((segment, index) => {
    until(segment.startMs)
    out.push({ kind: 'segment', segment, index })
  })
  until(Infinity)
  for (const note of notes.filter((n) => n.atMs === null).sort((a, b) => a.createdAt - b.createdAt)) out.push({ kind: 'note', note })
  return out
}

export interface MeetingListFilter {
  query?: string
  kind?: MeetingKind
}

// ── main-side interfaces (implemented in src/main/meetings/**) ──

export interface MeetingCreateInput {
  kind: MeetingKind
  title: string
  url?: string | null
  provider?: MeetingProvider | null
  locale: string
  startedAt: number
  recordAudio: boolean
  /** Record audio only (the audio is always kept). */
  audioOnly?: AudioOnlyReason | null
}

export interface MeetingFinish {
  endedAt: number
  durationMs: number
  audio: { path: string; bytes: number } | null
  /** 'recorded' for audio only; without audio it becomes a failure. */
  status: 'recorded' | 'transcribed' | 'failed'
  error?: SpeechErrorCode
}

export interface MeetingStore {
  create(i: MeetingCreateInput): MeetingSummary
  audioPathFor(id: string): string
  appendSegment(id: string, s: Omit<TranscriptSegment, 'id'>): void
  setLive(id: string, live: Partial<Record<SpeechSource, string>>): void
  warn(id: string, w: MeetingWarning): void
  /** A meeting that couldn't be transcribed records audio only from the start (it keeps the audio). */
  setAudioOnly(id: string, reason: AudioOnlyReason): void
  finish(id: string, r: MeetingFinish): void
  get(id: string): MeetingDetail | null
  on(event: 'changed', fn: (id: string) => void): unknown
  /** Meetings that ended within CONTINUE_WITHIN_MS of `now`, from memory: what a new start could continue. */
  recent?(now: number): ContinuationCandidate[]
  /**
   * Makes a finished meeting live again for a rejoin of the same call: later
   * lines go after `offsetMs` and its audio to `audioPath`. Null when it can't
   * be continued (any more).
   */
  resume?(id: string, at: number): { meeting: MeetingSummary; offsetMs: number; audioPath: string } | null
}

export interface MeetingSummarizer {
  request(id: string, o?: { companionId?: string }): Promise<void>
  pending(): string[]
}

export interface MeetingResolver {
  /** The text a chat gets for an attached meeting; `ready` is false until the transcript is final (MV-14). */
  forPrompt(id: string): Promise<{ title: string; text: string; ready: boolean }>
}


export interface MeetingsServices {
  meetings: {
    list(f?: MeetingListFilter): MeetingSummary[]
    get(id: string): MeetingDetail
    rename(id: string, title: string): void
    renameLabel(id: string, source: SpeechSource, label: string): void
    summarize(id: string): Promise<void>
    retranscribe(id: string): Promise<void>
    /** Saves through a save dialog; resolves to the path, or null when cancelled. */
    exportFile(id: string, format: 'markdown' | 'audio'): Promise<string | null>
    remove(id: string): void
    storage(): { bytes: number; count: number }
    /** Starts a chat about the meeting; resolves to its id. */
    discuss(id: string, companionId?: string): Promise<string>
    /** Sets what the notes are written for; the page then writes them again. */
    setTemplate(id: string, template: MeetingTemplate): void
    /** Adds a typed note, stamped with the recording's time while this meeting is being recorded. */
    addNote(id: string, text: string): MeetingNote
    /** MV-20: names one of the voices told apart. */
    renameSpeaker(id: string, speaker: number, label: string): void
    /** MV-20: tells the other voices apart in the recording now; resolves to how many were found. */
    separateSpeakers(id: string): Promise<number>
  }
}

export type MeetingsAppEvent =
  | { type: 'meetings'; items: MeetingSummary[] }
  | { type: 'meeting-live'; id: string; appended: TranscriptSegment[]; live: Partial<Record<SpeechSource, string>>; status: MeetingStatus; notes?: MeetingNote[] }

export const MEETING_TITLE_MAX = 200
export const MEETING_LABEL_MAX = 40
