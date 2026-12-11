/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EventEmitter } from 'node:events'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { MeetingProvider } from '@shared/meetingCapture'
import {
  CONTINUE_WITHIN_MS,
  DEFAULT_MEETING_TEMPLATE,
  MEETING_LABEL_MAX,
  MEETING_SPEAKERS_MAX,
  MEETING_NOTE_MAX,
  MEETING_NOTES_MAX,
  MEETING_TITLE_MAX,
  UNSETTLED_STATUSES,
  isMeetingTemplate,
  type AudioOnlyReason,
  type ContinuationCandidate,
  type MeetingCreateInput,
  type MeetingDetail,
  type MeetingFinish,
  type MeetingKind,
  type MeetingListFilter,
  type MeetingNote,
  type MeetingNotes,
  type MeetingSpeakers,
  type MeetingStatus,
  type MeetingStore,
  type MeetingSummary,
  type MeetingTemplate,
  type MeetingWarning,
  type TranscriptSegment,
} from '@shared/meetings'
import type { SpeechErrorCode, SpeechSource } from '@shared/speech'
import { log } from '../log'
import { writeAtomic } from '../settings'

// The meetings library on disk: one folder per meeting under
// userData/meetings/<id>/ with meta.json, an append-only transcript.jsonl,
// summary.json and, when audio was kept, audio.m4a. The in-memory index is
// rebuilt from the folders at start-up, and a meeting that was still live
// when Atelier quit is recovered there (long meetings, crashes). Its audio
// may still be in the parts the helper writes while recording (hidden
// `.audio.m4a.<source>.<start>.part.aac` files); those are the recording, and
// the library has the helper put them back together (recoverable, recovered).
//
// Typed notes are appended to notes.jsonl and read only when the meeting's
// detail is first needed. A rejoin of the same call continues the meeting
// (resume): its lines follow the earlier ones on one clock, and its audio is
// kept as its own file, audio-2.m4a, audio-3.m4a…, listed in meta.parts.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SNIPPET_MAX = 160
/** Statuses where the transcript can still change; attached meetings wait for these to pass (MV-14). */
export const UNSETTLED: readonly MeetingStatus[] = UNSETTLED_STATUSES
/** A meeting can be continued from these: settled with a transcript (a summary still being written lands without ending the rejoin). */
export const CONTINUABLE: readonly MeetingStatus[] = ['transcribed', 'summarizing', 'summarized', 'summary-pending']
/** Rejoins one meeting can take; a call dropped more often than this starts a new meeting. */
export const PARTS_MAX = 50

/** A later stretch's audio file: audio-2.m4a for the first rejoin. */
export function partFile(index: number): string {
  return `audio-${index + 2}.m4a`
}

interface Meta {
  v: 1
  id: string
  kind: MeetingKind
  title: string
  /** The person renamed it; a summary title no longer replaces it. */
  titleEdited: boolean
  provider: MeetingProvider | null
  url: string | null
  locale: string
  startedAt: number
  endedAt: number | null
  durationMs: number
  status: MeetingStatus
  recordAudio: boolean
  /** Recorded as audio only, and why; null once it has a transcript. */
  audioOnly: AudioOnlyReason | null
  audioBytes: number
  labels: { mic: string; system: string }
  labelsEdited: { mic: boolean; system: boolean }
  error: SpeechErrorCode | null
  warnings: MeetingWarning[]
  /** The title it started with: a rejoin matches on it after a summary renamed the meeting. */
  startTitle: string
  /** What the notes are written for. */
  template: MeetingTemplate
  /** Stretches recorded after rejoining the same call; stretch i's audio is partFile(i). */
  parts: Array<{ at: number; offsetMs: number; audioBytes: number; audioOnly?: AudioOnlyReason | null }>
  /** MV-20: names given to the voices told apart, by number. */
  speakerNames: Record<string, string>
  /** MV-20: how many stretches (the meeting, then each rejoin) have had their voices told apart. */
  diarized: number
}

interface Entry {
  meta: Meta
  segments: TranscriptSegment[]
  live: Partial<Record<SpeechSource, string>>
  summary: MeetingNotes | null
  /** 0..1 while transcribing again from the audio. */
  progress: number | null
  transcriptBytes: number
  /** Typed notes; null until the meeting's detail is first needed (notes.jsonl isn't read before). */
  notes: MeetingNote[] | null
  /** MV-20: its voices are being told apart now (memory only). */
  separating?: boolean
  /** MV-20: the highest voice number on its lines (0: none), kept so the list never scans transcripts. */
  speakerCount: number
  /** Goes up whenever its lines change (memory only), so work done on older lines can tell. */
  rev?: number
}

const topSpeaker = (segments: readonly TranscriptSegment[]): number => segments.reduce((n, s) => Math.max(n, s.speaker ?? 0), 0)

export interface LiveChange {
  id: string
  appended: TranscriptSegment[]
  live: Partial<Record<SpeechSource, string>>
  status: MeetingStatus
  /** Notes just added. */
  notes?: MeetingNote[]
}

export interface StoreLabels {
  you: string
  others: string
}

export interface MeetingStoreOptions {
  /** Default speaker labels, in the app's language. */
  labels: StoreLabels
  /** Moves a folder to the Trash; falls back to deleting it when that fails. */
  trash?(path: string): Promise<void>
  now?(): number
  /** MV-20: whether telling speakers apart is on (Settings › Transcription), so a meeting can offer it. */
  speakersOn?(): boolean
}

const KINDS: readonly MeetingKind[] = ['meeting', 'recording']
const STATUSES: readonly MeetingStatus[] = ['live', 'finishing', 'recorded', 'transcribed', 'summarizing', 'summarized', 'summary-pending', 'failed']
const AUDIO_ONLY: readonly AudioOnlyReason[] = ['chosen', 'speech-denied', 'locale-unsupported', 'recognizer-unavailable']
const WARNINGS: readonly MeetingWarning[] = ['screen-missing', 'device-fallback', 'interrupted', 'mic-lost']

function str(value: unknown, max: number, fallback = ''): string {
  return typeof value === 'string' ? value.slice(0, max) : fallback
}

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback
}

/** A meta.json read back defensively: a hand-edited or half-written file never takes the library down. */
export function readMeta(raw: unknown, id: string, labels: StoreLabels): Meta | null {
  if (!raw || typeof raw !== 'object') return null
  const m = raw as Record<string, unknown>
  const status = STATUSES.includes(m.status as MeetingStatus) ? (m.status as MeetingStatus) : 'failed'
  const rawLabels = (m.labels && typeof m.labels === 'object' ? m.labels : {}) as Record<string, unknown>
  const edited = (m.labelsEdited && typeof m.labelsEdited === 'object' ? m.labelsEdited : {}) as Record<string, unknown>
  const title = str(m.title, MEETING_TITLE_MAX).trim() || 'Untitled meeting'
  return {
    v: 1,
    id,
    kind: KINDS.includes(m.kind as MeetingKind) ? (m.kind as MeetingKind) : 'meeting',
    title,
    titleEdited: m.titleEdited === true,
    provider: typeof m.provider === 'string' ? (m.provider as MeetingProvider) : null,
    url: typeof m.url === 'string' ? m.url.slice(0, 2048) : null,
    locale: str(m.locale, 35, 'en-US'),
    startedAt: num(m.startedAt),
    endedAt: typeof m.endedAt === 'number' ? m.endedAt : null,
    durationMs: num(m.durationMs),
    status,
    recordAudio: m.recordAudio === true,
    audioOnly: AUDIO_ONLY.includes(m.audioOnly as AudioOnlyReason) ? (m.audioOnly as AudioOnlyReason) : null,
    audioBytes: num(m.audioBytes),
    labels: {
      mic: str(rawLabels.mic, MEETING_LABEL_MAX).trim() || labels.you,
      system: str(rawLabels.system, MEETING_LABEL_MAX).trim() || labels.others,
    },
    labelsEdited: { mic: edited.mic === true, system: edited.system === true },
    error: typeof m.error === 'string' ? (m.error as SpeechErrorCode) : null,
    warnings: Array.isArray(m.warnings) ? (m.warnings.filter((w) => WARNINGS.includes(w as MeetingWarning)) as MeetingWarning[]) : [],
    // Meetings from before templates, notes and rejoins read back as general, with one stretch.
    startTitle: str(m.startTitle, MEETING_TITLE_MAX).trim() || title,
    template: isMeetingTemplate(m.template) ? m.template : DEFAULT_MEETING_TEMPLATE,
    parts: Array.isArray(m.parts)
      ? m.parts.slice(0, PARTS_MAX).flatMap((p: unknown) => {
          if (!p || typeof p !== 'object') return []
          const part = p as Record<string, unknown>
          const audioOnly = AUDIO_ONLY.includes(part.audioOnly as AudioOnlyReason) ? (part.audioOnly as AudioOnlyReason) : null
          return [{ at: num(part.at), offsetMs: num(part.offsetMs), audioBytes: num(part.audioBytes), ...(audioOnly ? { audioOnly } : {}) }]
        })
      : [],
    speakerNames: readSpeakerNames(m.speakerNames),
    diarized: Math.floor(num(m.diarized)),
  }
}

/** Names given to voices, read back defensively: numbers 1…MEETING_SPEAKERS_MAX, short labels. */
function readSpeakerNames(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {}
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const n = Number(key)
    const name = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, MEETING_LABEL_MAX) : ''
    if (Number.isInteger(n) && n >= 1 && n <= MEETING_SPEAKERS_MAX && name) out[String(n)] = name
  }
  return out
}

/** A line's voice number as stored: 1…MEETING_SPEAKERS_MAX on a 'system' line, nothing otherwise. */
function speakerOf(source: SpeechSource, value: unknown): number | undefined {
  return source === 'system' && typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MEETING_SPEAKERS_MAX ? value : undefined
}

/** A note as typed: one line, at most MEETING_NOTE_MAX characters. */
export function cleanNote(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, MEETING_NOTE_MAX)
}

/** notes.jsonl back into notes; a torn last line is skipped, and only the first MEETING_NOTES_MAX count. */
export function parseNotes(text: string): MeetingNote[] {
  const out: MeetingNote[] = []
  for (const line of text.split('\n')) {
    if (!line.trim() || out.length >= MEETING_NOTES_MAX) continue
    try {
      const n = JSON.parse(line) as Partial<MeetingNote>
      const clean = typeof n.text === 'string' ? cleanNote(n.text) : ''
      if (!clean) continue
      const atMs = typeof n.atMs === 'number' && Number.isFinite(n.atMs) && n.atMs >= 0 ? n.atMs : null
      out.push({ id: typeof n.id === 'string' ? n.id : randomUUID(), text: clean, atMs, createdAt: num(n.createdAt) })
    } catch {
      // A partial line from an interrupted write.
    }
  }
  return out
}

/** transcript.jsonl back into segments; a torn last line (a crash mid-write) is skipped. */
export function parseTranscript(text: string): TranscriptSegment[] {
  const out: TranscriptSegment[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const s = JSON.parse(line) as Partial<TranscriptSegment>
      if ((s.source === 'mic' || s.source === 'system') && typeof s.text === 'string' && typeof s.startMs === 'number' && typeof s.endMs === 'number') {
        const speaker = speakerOf(s.source, s.speaker)
        out.push({ id: typeof s.id === 'string' ? s.id : randomUUID(), source: s.source, text: s.text, startMs: s.startMs, endMs: s.endMs, ...(speaker ? { speaker } : {}) })
      }
    } catch {
      // A partial line from an interrupted write.
    }
  }
  return out
}

/**
 * Recording parts a session never merged into its file (a crash, a force
 * quit, a failed merge): AAC on macOS, WAV from Windows' helper. The first
 * group is the file they belong to: audio.m4a, or a rejoin's audio-2.m4a.
 */
const PART = /^\.(audio(?:-\d+)?\.m4a)\..+\.part\.(?:aac|m4a|wav)$/i

/** The audio files in `dir` that have recording parts left beside them. */
function leftParts(dir: string): Set<string> {
  const files = new Set<string>()
  try {
    for (const name of readdirSync(dir)) {
      const file = PART.exec(name)?.[1]
      if (file) files.add(file.toLowerCase())
    }
  } catch {
    // An unreadable folder has nothing to put back together.
  }
  return files
}

/**
 * The settled status after a crash: what was saved is kept. An
 * audio-only meeting is its audio; one whose audio is still in parts waits
 * as 'finishing' until they are put back together (recovered).
 */
export function recoveredStatus(status: MeetingStatus, segments: number, pending: boolean, audio: { only: boolean; kept: boolean; parts?: boolean } = { only: false, kept: false }): MeetingStatus {
  if (status === 'live' || status === 'finishing') {
    if (segments > 0) return 'transcribed'
    if (audio.parts) return 'finishing'
    return audio.only && audio.kept ? 'recorded' : 'failed'
  }
  if (status === 'summarizing') return pending ? 'summary-pending' : 'transcribed'
  return status
}

/** Lowercased words a query must all find, so "budget q3" matches either order. */
export function queryWords(query: string | undefined): string[] {
  return (query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
}

export function matchesQuery(haystack: string, words: readonly string[]): boolean {
  return words.every((w) => haystack.includes(w))
}

function snippetOf(entry: Entry): string {
  const text = entry.summary?.summary?.trim() || entry.segments.map((s) => s.text).join(' ').trim()
  return text.length > SNIPPET_MAX ? `${text.slice(0, SNIPPET_MAX - 1).trimEnd()}…` : text
}

function searchText(entry: Entry): string {
  const s = entry.summary
  const parts = [entry.meta.title, s?.summary ?? '', ...(s?.takeaways ?? []), ...(s?.decisions ?? []), ...(s?.actionItems.map((a) => a.text) ?? []), ...entry.segments.map((x) => x.text)]
  return parts.join('\n').toLowerCase()
}

export class MeetingFileStore extends EventEmitter<{ changed: [id: string]; live: [change: LiveChange]; finished: [id: string] }> implements MeetingStore {
  readonly root: string
  readonly #opts: MeetingStoreOptions
  readonly #entries = new Map<string, Entry>()
  /** Search text per meeting, rebuilt lazily after a change. */
  readonly #search = new Map<string, string>()
  /** Meetings with recording parts left to put back together; `#waiting` ones settle when that's done. */
  readonly #leftBehind = new Set<string>()
  readonly #waiting = new Set<string>()
  /** A rejoin's audio left in parts (its transcript already stands): meeting id and the file to rebuild. */
  readonly #leftBehindParts: Array<{ id: string; path: string }> = []

  constructor(root: string, opts: MeetingStoreOptions) {
    super()
    this.root = root
    this.#opts = opts
    this.setMaxListeners(50)
  }

  /**
   * Rebuilds the index from the folders. `pending` lists meetings the
   * summarizer still owes a summary, so a crash mid-summary resumes there.
   */
  load(pending: readonly string[] = []): void {
    this.#entries.clear()
    this.#search.clear()
    this.#leftBehind.clear()
    this.#waiting.clear()
    this.#leftBehindParts.length = 0
    mkdirSync(this.root, { recursive: true })
    let names: string[] = []
    try {
      names = readdirSync(this.root)
    } catch (err) {
      log.warn('meetings', 'Reading the meetings folder failed', { error: String(err) })
    }
    for (const id of names) {
      if (!UUID.test(id)) continue
      const dir = join(this.root, id)
      let meta: Meta | null = null
      try {
        meta = readMeta(JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')), id, this.#opts.labels)
      } catch {
        meta = null
      }
      if (!meta) continue
      let segments: TranscriptSegment[] = []
      let transcriptBytes = 0
      try {
        const text = readFileSync(join(dir, 'transcript.jsonl'), 'utf8')
        transcriptBytes = Buffer.byteLength(text)
        segments = parseTranscript(text)
      } catch {
        segments = []
      }
      let summary: MeetingNotes | null = null
      try {
        summary = JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8')) as MeetingNotes
      } catch {
        summary = null
      }
      const audio = join(dir, 'audio.m4a')
      // Parts left behind are the recording: an audio.m4a beside them may be half written (merged again once they're put together).
      const left = leftParts(dir)
      const parts = left.has('audio.m4a')
      meta.audioBytes = !parts && existsSync(audio) ? statSync(audio).size : 0
      meta.parts.forEach((part, i) => {
        const path = join(dir, partFile(i))
        const unmerged = left.has(partFile(i))
        part.audioBytes = !unmerged && existsSync(path) ? statSync(path).size : 0
        if (unmerged) this.#leftBehindParts.push({ id, path })
      })
      const before = meta.status
      const recovered = recoveredStatus(before, segments.length, pending.includes(id), { only: meta.audioOnly !== null, kept: meta.audioBytes > 0, parts })
      if (parts) {
        this.#leftBehind.add(id)
        if (recovered === 'finishing') this.#waiting.add(id)
      }
      if (recovered !== before) {
        log.info('meetings', 'Recovered a meeting left unfinished', { id, from: meta.status, to: recovered })
        if (meta.status === 'live' || meta.status === 'finishing') {
          meta.durationMs = Math.max(meta.durationMs, segments.at(-1)?.endMs ?? 0)
          meta.endedAt ??= meta.startedAt + meta.durationMs
          if (recovered === 'failed') meta.error ??= meta.audioOnly ? 'recording-failed' : 'helper-failed'
        }
        meta.status = recovered
      }
      // A transcript left half-rewritten by a crashed retranscribe is dropped; the original stays.
      rmSync(join(dir, 'transcript.next.jsonl'), { force: true })
      const entry: Entry = { meta, segments, live: {}, summary, progress: null, transcriptBytes, notes: null, speakerCount: topSpeaker(segments) }
      this.#entries.set(id, entry)
      if (recovered !== before) this.#writeMeta(entry)
    }
  }


  create(i: MeetingCreateInput): MeetingSummary {
    const id = randomUUID()
    const title = i.title.trim().slice(0, MEETING_TITLE_MAX) || 'Untitled meeting'
    const meta: Meta = {
      v: 1,
      id,
      kind: i.kind,
      title,
      titleEdited: false,
      provider: i.provider ?? null,
      url: i.url ?? null,
      locale: i.locale,
      startedAt: i.startedAt,
      endedAt: null,
      durationMs: 0,
      status: 'live',
      recordAudio: i.recordAudio || Boolean(i.audioOnly),
      audioOnly: i.audioOnly ?? null,
      audioBytes: 0,
      labels: { mic: this.#opts.labels.you, system: this.#opts.labels.others },
      labelsEdited: { mic: false, system: false },
      error: null,
      warnings: [],
      startTitle: title,
      template: DEFAULT_MEETING_TEMPLATE,
      parts: [],
      speakerNames: {},
      diarized: 0,
    }
    mkdirSync(join(this.root, id), { recursive: true })
    const entry: Entry = { meta, segments: [], live: {}, summary: null, progress: null, transcriptBytes: 0, notes: [], speakerCount: 0 }
    this.#entries.set(id, entry)
    this.#writeMeta(entry)
    this.#changed(id)
    return this.#summary(entry)
  }

  audioPathFor(id: string): string {
    if (!UUID.test(id)) throw new Error('Not a meeting id.')
    return join(this.root, id, 'audio.m4a')
  }

  appendSegment(id: string, s: Omit<TranscriptSegment, 'id'>): void {
    const entry = this.#entries.get(id)
    if (!entry) return
    const text = s.text.trim()
    if (!text) return
    const segment: TranscriptSegment = { id: randomUUID(), source: s.source, text, startMs: s.startMs, endMs: s.endMs }
    const line = `${JSON.stringify(segment)}\n`
    appendFileSync(join(this.root, id, 'transcript.jsonl'), line, { mode: 0o600 })
    entry.transcriptBytes += Buffer.byteLength(line)
    entry.segments.push(segment)
    entry.rev = (entry.rev ?? 0) + 1
    // The final replaces that source's partial.
    delete entry.live[s.source]
    entry.meta.durationMs = Math.max(entry.meta.durationMs, s.endMs)
    this.#search.delete(id)
    this.emit('live', { id, appended: [segment], live: { ...entry.live }, status: entry.meta.status })
    this.#changed(id)
  }

  setLive(id: string, live: Partial<Record<SpeechSource, string>>): void {
    const entry = this.#entries.get(id)
    if (!entry) return
    entry.live = { ...live }
    this.emit('live', { id, appended: [], live: { ...entry.live }, status: entry.meta.status })
  }

  warn(id: string, w: MeetingWarning): void {
    const entry = this.#entries.get(id)
    if (!entry || entry.meta.warnings.includes(w)) return
    entry.meta.warnings.push(w)
    this.#writeMeta(entry)
    this.#changed(id)
  }

  setAudioOnly(id: string, reason: AudioOnlyReason): void {
    const entry = this.#entries.get(id)
    if (!entry) return
    // A rejoin that can only record keeps the meeting's transcript: its own stretch is the one recorded
    // as audio only, and the page offers to transcribe it once that's possible.
    const part = entry.meta.parts.at(-1)
    if (part) {
      if (part.audioOnly === reason) return
      part.audioOnly = reason
      this.#writeMeta(entry)
      this.#changed(id)
      return
    }
    if (entry.meta.audioOnly === reason) return
    entry.meta.audioOnly = reason
    entry.meta.recordAudio = true
    this.#writeMeta(entry)
    this.#changed(id)
  }

  finish(id: string, r: MeetingFinish): void {
    const entry = this.#entries.get(id)
    if (!entry) return
    const meta = entry.meta
    // After a rejoin, the stretch that just ended is the last part, with its own audio file.
    const part = meta.parts.at(-1)
    meta.endedAt = r.endedAt
    meta.durationMs = Math.max(r.durationMs, entry.segments.at(-1)?.endMs ?? 0, part?.offsetMs ?? 0)
    if (part) part.audioBytes = r.audio?.bytes ?? 0
    else meta.audioBytes = r.audio?.bytes ?? 0
    let status: MeetingStatus = r.status
    if (part && entry.segments.length > 0) {
      // A rejoin that failed or could only record leaves the earlier transcript standing; one that heard nothing new keeps its notes.
      const heard = entry.segments.some((s) => s.startMs >= part.offsetMs)
      status = !heard && entry.summary ? 'summarized' : 'transcribed'
      // One that never got going (its session couldn't start) leaves no trace. One whose helper failed
      // after recording some of it left those parts: it stays, and the next start puts them back together
      // (dropping it would leave them orphaned, and a later rejoin would record over the same file).
      const file = partFile(meta.parts.length - 1)
      const left = !heard && r.status === 'failed' && !r.audio && leftParts(join(this.root, id)).has(file)
      if (left) this.#leftBehindParts.push({ id, path: join(this.root, id, file) })
      if (!heard && r.status === 'failed' && !r.audio && !left) meta.parts.pop()
      // MV-20: a stretch with no lines has no voices to tell apart: done once the stretches before it are.
      else if (!heard && meta.diarized === meta.parts.length) meta.diarized = meta.parts.length + 1
    }
    // Nothing heard at all is a failure the page can explain, not an empty meeting; an audio-only one without its audio is too.
    const empty = (status === 'transcribed' && entry.segments.length === 0) || (status === 'recorded' && meta.audioBytes === 0)
    meta.status = empty ? 'failed' : status
    meta.error = meta.status === 'failed' ? (r.error ?? (r.status === 'recorded' ? 'recording-failed' : entry.segments.length === 0 ? 'no-speech' : 'failed')) : null
    entry.live = {}
    this.#writeMeta(entry)
    this.emit('live', { id, appended: [], live: {}, status: meta.status })
    this.#changed(id)
    if (meta.status === 'transcribed') this.emit('finished', id)
  }

  /** Meetings with recording parts left to put back together (the library asks the helper at start-up). */
  recoverable(): string[] {
    return [...this.#leftBehind]
  }

  /**
   * The helper put a recording left in parts back together (`audio`), or
   * couldn't (null; the parts stay for the next start). A meeting that was
   * waiting for it settles: transcribed with its transcript, recorded when
   * audio only, failed otherwise; an audio-only one that failed for want of
   * its audio is recorded once it has it.
   */
  recovered(id: string, audio: { bytes: number; durationMs: number } | null): void {
    this.#leftBehind.delete(id)
    const waiting = this.#waiting.delete(id)
    const entry = this.#entries.get(id)
    if (!entry) return
    const meta = entry.meta
    if (audio && audio.bytes > 0) {
      meta.audioBytes = audio.bytes
      meta.recordAudio = true
      meta.durationMs = Math.max(meta.durationMs, Math.round(audio.durationMs))
    }
    const kept = meta.audioBytes > 0
    if (waiting) {
      meta.status = entry.segments.length > 0 ? 'transcribed' : meta.audioOnly && kept ? 'recorded' : 'failed'
      meta.error = meta.status === 'failed' ? (meta.audioOnly ? 'recording-failed' : 'helper-failed') : null
      meta.endedAt ??= meta.startedAt + meta.durationMs
    } else if (meta.status === 'failed' && meta.audioOnly && kept) {
      meta.status = 'recorded'
      meta.error = null
    }
    this.#writeMeta(entry)
    this.emit('live', { id, appended: [], live: {}, status: meta.status })
    this.#changed(id)
  }

  /** Rejoins whose audio was left in parts (their transcript already stands): the library has the helper rebuild each file. */
  recoverableParts(): Array<{ id: string; path: string }> {
    return this.#leftBehindParts.map((p) => ({ ...p }))
  }

  /** A rejoin's audio was put back together (`bytes`), or couldn't be (null; the parts stay for the next start). */
  partRecovered(id: string, path: string, bytes: number | null): void {
    const at = this.#leftBehindParts.findIndex((p) => p.id === id && p.path === path)
    if (at >= 0) this.#leftBehindParts.splice(at, 1)
    const entry = this.#entries.get(id)
    const index = entry?.meta.parts.findIndex((_, i) => join(this.root, id, partFile(i)) === path) ?? -1
    const part = entry?.meta.parts[index]
    if (!entry || !part || !bytes) return
    part.audioBytes = bytes
    this.#writeMeta(entry)
    this.#changed(id)
  }

  // ── rejoining the same call ──

  /** Meetings that ended within CONTINUE_WITHIN_MS of `now`: what a new start could continue (from memory, nothing read). */
  recent(now: number): ContinuationCandidate[] {
    const out: ContinuationCandidate[] = []
    for (const { meta: m } of this.#entries.values()) {
      if (m.endedAt === null || now - m.endedAt > CONTINUE_WITHIN_MS || m.endedAt > now) continue
      out.push({ id: m.id, kind: m.kind, title: m.startTitle, name: m.title, provider: m.provider, url: m.url, status: m.status, endedAt: m.endedAt, audioOnly: m.audioOnly })
    }
    return out
  }

  /**
   * Makes a finished meeting live again for a rejoin of the same call. The
   * new stretch starts where the meeting ended on its clock (`offsetMs`) and
   * records its audio to its own file; the earlier audio, transcript and
   * notes stay as they are.
   */
  resume(id: string, at: number): { meeting: MeetingSummary; offsetMs: number; audioPath: string } | null {
    const entry = this.#entries.get(id)
    if (!entry) return null
    const meta = entry.meta
    if (!CONTINUABLE.includes(meta.status) || meta.audioOnly || meta.parts.length >= PARTS_MAX || entry.segments.length === 0) return null
    const offsetMs = Math.max(meta.durationMs, entry.segments.at(-1)?.endMs ?? 0)
    meta.parts.push({ at, offsetMs, audioBytes: 0 })
    meta.status = 'live'
    meta.endedAt = null
    meta.error = null
    meta.durationMs = offsetMs
    this.#writeMeta(entry)
    this.emit('live', { id, appended: [], live: {}, status: 'live' })
    this.#changed(id)
    return { meeting: this.#summary(entry), offsetMs, audioPath: join(this.root, id, partFile(meta.parts.length - 1)) }
  }

  /** The meeting's stretches on the transcript's clock, each with the audio file it kept (null when none). */
  stretches(id: string): Array<{ startMs: number; endMs: number | null; audioPath: string | null }> {
    const m = this.#require(id).meta
    const starts = [0, ...m.parts.map((p) => p.offsetMs)]
    return starts.map((startMs, i) => {
      const bytes = i === 0 ? m.audioBytes : (m.parts[i - 1]?.audioBytes ?? 0)
      return { startMs, endMs: starts[i + 1] ?? null, audioPath: bytes > 0 ? (i === 0 ? this.audioPathFor(id) : join(this.root, id, partFile(i - 1))) : null }
    })
  }

  // ── who said what (MV-20) ──

  /** How many stretches have had their voices told apart (the next one to do is this index). */
  diarizedCount(id: string): number {
    return this.#require(id).meta.diarized
  }

  /** The transcript's revision now: setSpeakers takes it back to know the lines are still the ones it matched. */
  transcriptRev(id: string): number {
    return this.#require(id).rev ?? 0
  }

  setSeparating(id: string, on: boolean): void {
    const entry = this.#entries.get(id)
    if (!entry || Boolean(entry.separating) === on) return
    entry.separating = on
    this.#changed(id)
  }

  /**
   * Puts a voice on each line (null: none) and marks `diarized` stretches done. `rev` is the
   * transcript's revision when the voices were matched: a transcript that changed since (a rejoin, a
   * transcribe again) is left alone, and false says so.
   */
  setSpeakers(id: string, speakers: ReadonlyArray<number | null>, diarized: number, rev: number): boolean {
    const entry = this.#entries.get(id)
    if (!entry || (entry.rev ?? 0) !== rev || speakers.length !== entry.segments.length) return false
    const segments = entry.segments.map((s, i): TranscriptSegment => {
      const { speaker: _old, ...rest } = s
      const n = speakerOf(s.source, speakers[i])
      return n ? { ...rest, speaker: n } : rest
    })
    const body = segments.map((s) => JSON.stringify(s)).join('\n') + (segments.length ? '\n' : '')
    const dir = join(this.root, id)
    writeAtomic(join(dir, 'transcript.next.jsonl'), body)
    renameSync(join(dir, 'transcript.next.jsonl'), join(dir, 'transcript.jsonl'))
    entry.segments = segments
    entry.rev = (entry.rev ?? 0) + 1
    entry.transcriptBytes = Buffer.byteLength(body)
    entry.speakerCount = topSpeaker(segments)
    entry.meta.diarized = Math.max(0, Math.floor(diarized))
    this.#writeMeta(entry)
    this.#changed(id)
    return true
  }

  renameSpeaker(id: string, speaker: number, label: string): void {
    const entry = this.#require(id)
    if (!Number.isInteger(speaker) || speaker < 1 || speaker > MEETING_SPEAKERS_MAX) throw new Error('No such speaker.')
    const clean = label.replace(/\s+/g, ' ').trim().slice(0, MEETING_LABEL_MAX)
    if (!clean) throw new Error('A label can’t be empty.')
    entry.meta.speakerNames = { ...entry.meta.speakerNames, [String(speaker)]: clean }
    this.#search.delete(id)
    this.#writeMeta(entry)
    this.#changed(id)
  }

  // ── templates and typed notes ──

  setTemplate(id: string, template: MeetingTemplate): void {
    const entry = this.#require(id)
    if (!isMeetingTemplate(template)) throw new Error('Unknown template.')
    if (entry.meta.template === template) return
    entry.meta.template = template
    this.#writeMeta(entry)
    this.#changed(id)
  }

  /** How many notes the meeting has (reads notes.jsonl the first time). */
  noteCount(id: string): number {
    return this.#notes(this.#require(id)).length
  }

  /** Appends a typed note; `atMs` is the recording's time, or null for a note added after the meeting. */
  addNote(id: string, text: string, atMs: number | null): MeetingNote {
    const entry = this.#require(id)
    const clean = cleanNote(text)
    if (!clean) throw new Error('A note can’t be empty.')
    const notes = this.#notes(entry)
    if (notes.length >= MEETING_NOTES_MAX) throw new Error('This meeting has as many notes as it can hold.')
    const note: MeetingNote = { id: randomUUID(), text: clean, atMs: atMs === null || !Number.isFinite(atMs) ? null : Math.max(0, Math.round(atMs)), createdAt: this.#opts.now?.() ?? Date.now() }
    appendFileSync(join(this.root, id, 'notes.jsonl'), `${JSON.stringify(note)}\n`, { mode: 0o600 })
    notes.push(note)
    // Open pages hear it with the live lines; nothing in the list row changes.
    this.emit('live', { id, appended: [], live: { ...entry.live }, status: entry.meta.status, notes: [{ ...note }] })
    return { ...note }
  }

  /** Marks a stopping recording; the recorder calls finish() once the audio is merged. */
  setFinishing(id: string): void {
    this.setStatus(id, 'finishing')
  }

  get(id: string): MeetingDetail | null {
    const entry = this.#entries.get(id)
    return entry ? this.#detail(entry) : null
  }

  // ── the library ──

  list(f: MeetingListFilter = {}): MeetingSummary[] {
    const words = queryWords(f.query)
    const out: MeetingSummary[] = []
    for (const entry of this.#entries.values()) {
      if (f.kind && entry.meta.kind !== f.kind) continue
      if (words.length > 0 && !matchesQuery(this.#searchText(entry), words)) continue
      out.push(this.#summary(entry))
    }
    // Live first, then newest.
    return out.sort((a, b) => Number(b.status === 'live') - Number(a.status === 'live') || b.startedAt - a.startedAt)
  }

  has(id: string): boolean {
    return this.#entries.has(id)
  }

  status(id: string): MeetingStatus | null {
    return this.#entries.get(id)?.meta.status ?? null
  }

  setStatus(id: string, status: MeetingStatus, error: SpeechErrorCode | null = null): void {
    const entry = this.#entries.get(id)
    if (!entry || entry.meta.status === status) return
    entry.meta.status = status
    if (status === 'failed') entry.meta.error = error ?? entry.meta.error ?? 'failed'
    else entry.meta.error = null
    this.#writeMeta(entry)
    this.emit('live', { id, appended: [], live: { ...entry.live }, status })
    this.#changed(id)
  }

  setProgress(id: string, fraction: number | null): void {
    const entry = this.#entries.get(id)
    if (!entry) return
    entry.progress = fraction === null ? null : Math.max(0, Math.min(1, fraction))
    this.#changed(id)
  }

  rename(id: string, title: string): void {
    const entry = this.#require(id)
    const clean = title.replace(/\s+/g, ' ').trim().slice(0, MEETING_TITLE_MAX)
    if (!clean) throw new Error('Give the meeting a name.')
    entry.meta.title = clean
    entry.meta.titleEdited = true
    this.#search.delete(id)
    this.#writeMeta(entry)
    this.#changed(id)
  }

  renameLabel(id: string, source: SpeechSource, label: string): void {
    const entry = this.#require(id)
    const clean = label.replace(/\s+/g, ' ').trim().slice(0, MEETING_LABEL_MAX)
    if (!clean) throw new Error('A label can’t be empty.')
    entry.meta.labels[source] = clean
    entry.meta.labelsEdited[source] = true
    this.#writeMeta(entry)
    this.#changed(id)
  }

  /** Saves a summary; its title and speaker names apply only where the person hasn't chosen their own. */
  setSummary(id: string, notes: MeetingNotes, labels?: Partial<Record<SpeechSource, string>>): void {
    const entry = this.#entries.get(id)
    if (!entry) return
    entry.summary = notes
    writeAtomic(join(this.root, id, 'summary.json'), JSON.stringify(notes, null, 2))
    if (!entry.meta.titleEdited && notes.title.trim()) entry.meta.title = notes.title.trim().slice(0, MEETING_TITLE_MAX)
    for (const source of ['mic', 'system'] as const) {
      const next = labels?.[source]?.trim()
      if (next && !entry.meta.labelsEdited[source]) entry.meta.labels[source] = next.slice(0, MEETING_LABEL_MAX)
    }
    // Rejoined while these were written: they're kept, the meeting stays live, and its end writes them again.
    const continued = UNSETTLED.includes(entry.meta.status)
    if (!continued) {
      entry.meta.status = 'summarized'
      entry.meta.error = null
    }
    this.#search.delete(id)
    this.#writeMeta(entry)
    if (!continued) this.emit('live', { id, appended: [], live: {}, status: 'summarized' })
    this.#changed(id)
  }

  /** Replaces the transcript with one transcribed again from the audio (written aside first, then swapped). */
  replaceTranscript(id: string, segments: ReadonlyArray<Omit<TranscriptSegment, 'id'>>): void {
    const entry = this.#require(id)
    const kept = segments.filter((s) => s.text.trim()).map((s): TranscriptSegment => ({ id: randomUUID(), source: s.source, text: s.text.trim(), startMs: s.startMs, endMs: s.endMs }))
    const body = kept.map((s) => JSON.stringify(s)).join('\n') + (kept.length ? '\n' : '')
    const dir = join(this.root, id)
    writeAtomic(join(dir, 'transcript.next.jsonl'), body)
    renameSync(join(dir, 'transcript.next.jsonl'), join(dir, 'transcript.jsonl'))
    entry.segments = kept
    entry.rev = (entry.rev ?? 0) + 1
    entry.transcriptBytes = Buffer.byteLength(body)
    entry.meta.durationMs = Math.max(entry.meta.durationMs, kept.at(-1)?.endMs ?? 0)
    // Transcribed now: no longer audio only, nor any rejoin's stretch. The new lines have no voices yet (the names given stay).
    entry.meta.audioOnly = null
    for (const part of entry.meta.parts) delete part.audioOnly
    entry.meta.diarized = 0
    entry.speakerCount = 0
    this.#search.delete(id)
  }

  /** Moves the meeting's folder to the Trash. A live meeting must be stopped first. */
  async remove(id: string): Promise<void> {
    const entry = this.#require(id)
    if (UNSETTLED.includes(entry.meta.status)) throw new Error('Stop the recording before deleting it.')
    this.#entries.delete(id)
    this.#search.delete(id)
    this.#changed(id)
    const dir = join(this.root, id)
    try {
      if (this.#opts.trash) await this.#opts.trash(dir)
      else rmSync(dir, { recursive: true, force: true })
    } catch (err) {
      log.warn('meetings', 'Moving a meeting to the Trash failed; deleting it instead', { id, error: String(err) })
      rmSync(dir, { recursive: true, force: true })
    }
  }

  /** Bytes on disk for every meeting (ST-53), and how many there are. */
  storage(): { bytes: number; count: number } {
    let bytes = 0
    for (const entry of this.#entries.values()) bytes += this.#size(entry)
    return { bytes, count: this.#entries.size }
  }

  #require(id: string): Entry {
    const entry = this.#entries.get(id)
    if (!entry) throw new Error('That meeting no longer exists.')
    return entry
  }

  #searchText(entry: Entry): string {
    let text = this.#search.get(entry.meta.id)
    if (text === undefined) {
      text = searchText(entry)
      this.#search.set(entry.meta.id, text)
    }
    return text
  }

  #size(entry: Entry): number {
    // meta.json and summary.json are a few KB at most; the audio and transcript dominate.
    return entry.meta.audioBytes + entry.meta.parts.reduce((sum, p) => sum + p.audioBytes, 0) + entry.transcriptBytes + 2048
  }

  #notes(entry: Entry): MeetingNote[] {
    if (entry.notes === null) {
      let text = ''
      try {
        text = readFileSync(join(this.root, entry.meta.id, 'notes.jsonl'), 'utf8')
      } catch {
        text = ''
      }
      entry.notes = parseNotes(text)
    }
    return entry.notes
  }

  #summary(entry: Entry): MeetingSummary {
    const m = entry.meta
    const now = this.#opts.now?.() ?? Date.now()
    // While a rejoin records, the clock runs on from where the meeting ended, not from its first start.
    const part = m.parts.at(-1)
    const running = part ? part.offsetMs + Math.max(0, now - part.at) : now - m.startedAt
    return {
      id: m.id,
      kind: m.kind,
      title: m.title,
      provider: m.provider,
      url: m.url,
      startedAt: m.startedAt,
      durationMs: m.status === 'live' ? Math.max(m.durationMs, running) : m.durationMs,
      status: m.status,
      hasAudio: m.audioBytes > 0 || m.parts.some((p) => p.audioBytes > 0),
      sizeBytes: this.#size(entry),
      snippet: snippetOf(entry),
      progress: entry.progress,
      labels: { ...m.labels },
      audioOnly: m.audioOnly,
      ...this.#speakers(entry),
    }
  }

  /** MV-20: the voices told apart, when there are any, it's running, or it's on and could be done. */
  #speakers(entry: Entry): { speakers?: MeetingSpeakers } {
    const m = entry.meta
    const running = Boolean(entry.separating)
    if (entry.speakerCount === 0 && !running && !this.#opts.speakersOn?.()) return {}
    return { speakers: { count: entry.speakerCount, names: { ...m.speakerNames }, running, done: m.diarized >= 1 + m.parts.length } }
  }

  #detail(entry: Entry): MeetingDetail {
    const summary = this.#summary(entry)
    const id = entry.meta.id
    return {
      ...summary,
      segments: entry.segments.map((s) => ({ ...s })),
      live: { ...entry.live },
      labels: { ...entry.meta.labels },
      summary: entry.summary,
      audioUrl: entry.meta.audioBytes > 0 ? `atelier-media://meeting/${id}/audio` : null,
      error: entry.meta.error,
      warnings: [...entry.meta.warnings],
      template: entry.meta.template,
      locale: entry.meta.locale,
      notes: this.#notes(entry).map((n) => ({ ...n })),
      parts: entry.meta.parts.map((p, i) => ({ at: p.at, offsetMs: p.offsetMs, audioUrl: p.audioBytes > 0 ? `atelier-media://meeting/${id}/audio-${i + 2}` : null, ...(p.audioOnly ? { audioOnly: p.audioOnly } : {}) })),
    }
  }

  #writeMeta(entry: Entry): void {
    try {
      writeAtomic(join(this.root, entry.meta.id, 'meta.json'), JSON.stringify(entry.meta, null, 2))
    } catch (err) {
      log.error('meetings', 'Saving a meeting failed', { id: entry.meta.id, error: String(err) })
    }
  }

  #changed(id: string): void {
    this.emit('changed', id)
  }
}
