/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MEETING_NOTE_MAX, MEETING_NOTES_MAX, meetingTimeline, noteTime, type MeetingDetail, type MeetingNote, type TranscriptSegment } from '@shared/meetings'
import { MeetingFileStore, cleanNote, parseNotes } from '../src/main/meetings/store'
import { meetingMarkdown } from '../src/main/meetings/export'
import { meetingPromptText } from '../src/main/meetings/resolver'
import { transcriptLines } from '../src/main/meetings/summarize'
import { appendNotes, transcriptGroups } from '../src/renderer/src/meetings/logic'

// Typed notes: kept in notes.jsonl beside the transcript and read only when
// the meeting is opened, stamped with the recording's clock, shown at their
// time in the transcript, and given to the summary, the export and a chat
// marked as the person's own.

let root: string

beforeEach(() => {
  root = join(mkdtempSync(join(tmpdir(), 'atelier-notes-')), 'meetings')
})

afterEach(() => {
  rmSync(join(root, '..'), { recursive: true, force: true })
})

function store(now?: () => number): MeetingFileStore {
  const s = new MeetingFileStore(root, { labels: { you: 'You', others: 'Others' }, ...(now ? { now } : {}) })
  s.load()
  return s
}

const seg = (id: string, source: 'mic' | 'system', startMs: number, text = id): TranscriptSegment => ({ id, source, text, startMs, endMs: startMs + 900 })
const note = (id: string, atMs: number | null, createdAt = 0): MeetingNote => ({ id, text: `note ${id}`, atMs, createdAt })

describe('notes in the store', () => {
  it('appends notes to notes.jsonl, tells open pages, and reads them back after a restart', () => {
    const s = store(() => 42)
    const live = vi.fn()
    s.on('live', live)
    const m = s.create({ kind: 'meeting', title: 'Sync', locale: 'en-US', startedAt: 1, recordAudio: false })
    const a = s.addNote(m.id, '  Ask   about the budget ', 65_400)
    const b = s.addNote(m.id, 'Follow up with legal', null)
    expect(a).toMatchObject({ text: 'Ask about the budget', atMs: 65_400, createdAt: 42 })
    expect(b.atMs).toBeNull()
    expect(live).toHaveBeenCalledWith(expect.objectContaining({ id: m.id, appended: [], notes: [a] }))
    expect(readFileSync(join(root, m.id, 'notes.jsonl'), 'utf8').trim().split('\n')).toHaveLength(2)
    expect(s.get(m.id)?.notes?.map((n) => n.text)).toEqual(['Ask about the budget', 'Follow up with legal'])

    const again = store()
    expect(again.get(m.id)?.notes).toEqual([a, b])
    expect(again.noteCount(m.id)).toBe(2)
  })

  it('reads notes.jsonl only when the meeting is opened, not at start-up or for the list', () => {
    const s = store()
    const m = s.create({ kind: 'meeting', title: 'Sync', locale: 'en-US', startedAt: 1, recordAudio: false })
    s.addNote(m.id, 'one', 0)
    // Written behind the store's back: a fresh store sees it only once it reads the file.
    const fresh = store()
    appendFileSync(join(root, m.id, 'notes.jsonl'), `${JSON.stringify({ id: 'x', text: 'two', atMs: 5, createdAt: 1 })}\n`)
    expect(fresh.list()).toHaveLength(1)
    expect(fresh.get(m.id)?.notes?.map((n) => n.text)).toEqual(['one', 'two'])
    // A meeting without notes never had a file.
    const other = s.create({ kind: 'meeting', title: 'Other', locale: 'en-US', startedAt: 2, recordAudio: false })
    expect(s.get(other.id)?.notes).toEqual([])
    expect(existsSync(join(root, other.id, 'notes.jsonl'))).toBe(false)
  })

  it('caps a note’s length and how many a meeting holds, and refuses empty ones', () => {
    const s = store()
    const m = s.create({ kind: 'meeting', title: 'Sync', locale: 'en-US', startedAt: 1, recordAudio: false })
    expect(s.addNote(m.id, 'x'.repeat(MEETING_NOTE_MAX + 50), 0).text).toHaveLength(MEETING_NOTE_MAX)
    expect(() => s.addNote(m.id, '   ', 0)).toThrow()
    for (let i = 1; i < MEETING_NOTES_MAX; i++) s.addNote(m.id, `n${i}`, i)
    expect(() => s.addNote(m.id, 'one too many', 0)).toThrow(/as many notes/)
    expect(s.noteCount(m.id)).toBe(MEETING_NOTES_MAX)
    expect(() => s.addNote('99999999-9999-4999-8999-999999999999', 'x', 0)).toThrow()
  })

  it('reads a damaged notes file defensively', () => {
    const text = [JSON.stringify({ id: 'a', text: ' kept ', atMs: 10, createdAt: 3 }), JSON.stringify({ id: 'b', text: '' }), JSON.stringify({ text: 'no id', atMs: -5 }), 'not json', '{"id":"torn","te'].join('\n')
    const notes = parseNotes(text)
    expect(notes.map((n) => [n.text, n.atMs])).toEqual([['kept', 10], ['no id', null]])
    expect(typeof notes[1]?.id).toBe('string')
    expect(cleanNote(' a \n b ')).toBe('a b')
  })
})

describe('when a note is stamped', () => {
  it('uses the recorder’s clock while it records this meeting, and none afterwards', () => {
    expect(noteTime({ state: 'recording', meetingId: 'm', elapsedMs: 61_234.6 }, 'm')).toBe(61_235)
    expect(noteTime({ state: 'paused', meetingId: 'm', elapsedMs: 5000 }, 'm')).toBe(5000)
    expect(noteTime({ state: 'stopping', meetingId: 'm', elapsedMs: 9000 }, 'm')).toBe(9000)
    expect(noteTime({ state: 'recording', meetingId: 'other', elapsedMs: 5000 }, 'm')).toBeNull()
    expect(noteTime({ state: 'processing', meetingId: 'm', elapsedMs: 9000 }, 'm')).toBeNull()
    expect(noteTime({ state: 'idle', meetingId: null, elapsedMs: 0 }, 'm')).toBeNull()
    expect(noteTime(null, 'm')).toBeNull()
  })
})

describe('the timeline', () => {
  it('puts notes and rejoin markers before the first line at or after them, and afterthoughts last', () => {
    const segments = [seg('a', 'mic', 0), seg('b', 'system', 10_000), seg('c', 'mic', 20_000)]
    const items = meetingTimeline(segments, [note('late', null, 9), note('mid', 15_000), note('early', 0), note('later', null, 2), note('end', 99_000)], [{ at: 1, offsetMs: 20_000 }])
    expect(items.map((i) => (i.kind === 'segment' ? i.segment.id : i.kind === 'note' ? i.note.id : 'continued'))).toEqual(['early', 'a', 'b', 'mid', 'continued', 'c', 'end', 'later', 'late'])
    const first = items.find((i) => i.kind === 'segment' && i.segment.id === 'c')
    expect(first).toMatchObject({ index: 2 })
    expect(meetingTimeline(segments).map((i) => i.kind)).toEqual(['segment', 'segment', 'segment'])
  })

  it('splits the transcript’s bubbles around a note, keeping each line’s index', () => {
    const segments = [seg('a', 'mic', 0), seg('b', 'mic', 1000), seg('c', 'mic', 5000), seg('d', 'system', 6000)]
    const groups = transcriptGroups(segments, [note('n', 3000)])
    expect(groups.map((g) => (g.kind === 'run' ? `${g.run.source}@${g.run.start}:${g.run.segments.length}` : g.kind))).toEqual(['mic@0:2', 'note', 'mic@2:1', 'system@3:1'])
    expect(appendNotes([note('a', 1)], [note('a', 1), note('b', 2)]).map((n) => n.id)).toEqual(['a', 'b'])
  })
})

describe('notes in what the meeting becomes', () => {
  const detail: MeetingDetail = {
    id: '11111111-1111-4111-8111-111111111111',
    kind: 'meeting',
    title: 'Budget',
    provider: null,
    url: null,
    startedAt: Date.UTC(2026, 9, 1, 9, 0),
    durationMs: 125_000,
    status: 'transcribed',
    hasAudio: false,
    sizeBytes: 0,
    snippet: '',
    segments: [seg('1', 'mic', 0, 'Shall we start?'), seg('2', 'system', 65_000, 'The budget is tight.')],
    live: {},
    labels: { mic: 'Robin', system: 'Team' },
    summary: null,
    audioUrl: null,
    error: null,
    warnings: [],
    notes: [{ id: 'n1', text: 'Push back on the budget', atMs: 66_000, createdAt: 1 }, { id: 'n2', text: 'Email Sam', atMs: null, createdAt: 2 }],
  }

  it('marks them in the summary’s transcript at their time', () => {
    expect(transcriptLines(detail)).toEqual(['[0:00] Robin: Shall we start?', '[1:05] Team: The budget is tight.', '[1:06] [Note] Push back on the budget', '[after the meeting] [Note] Email Sam'])
  })

  it('lists them in the Markdown export', () => {
    const md = meetingMarkdown(detail, 'en-GB')
    expect(md).toContain('## Your notes\n\n- [1:06] Push back on the budget\n- _Added afterwards_ Email Sam')
    expect(md.indexOf('## Your notes')).toBeLessThan(md.indexOf('## Transcript'))
  })

  it('gives a chat them above the transcript, so cutting a long transcript never cuts them', () => {
    const text = meetingPromptText(detail)
    expect(text).toContain('The person’s own notes, typed during or after the meeting (these matter most to them):\n- [1:06] Push back on the budget\n- [after the meeting] Email Sam')
    expect(text).not.toContain('[Note]')
    const long = { ...detail, segments: Array.from({ length: 200 }, (_, i) => seg(String(i), 'system', i * 1000, `line ${i} ${'x'.repeat(40)}`)) }
    const cut = meetingPromptText(long, 2000)
    expect(cut).toContain('left out')
    expect(cut).toContain('Push back on the budget')
    expect(meetingPromptText({ ...detail, notes: [] })).not.toContain('own notes')
  })
})
