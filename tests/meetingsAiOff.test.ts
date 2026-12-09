/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { MeetingDetail, MeetingNotes } from '../src/shared/meetings'
import type { TranscriptionSettings } from '../src/shared/speech'
import { createFakeBroker } from '../src/main/speech/fake'
import { Recorder } from '../src/main/meetings/capture/recorder'
import { MeetingFileStore } from '../src/main/meetings/store'
import { notesView, rowActions } from '../src/renderer/src/meetings/logic'

// Meetings with AI off (ST-71): nothing on their pages or wrap-up needs a
// model, notes already written stay in view, and the pages say why new ones wait.

const NOTES: MeetingNotes = { title: 'Planning', summary: 's', takeaways: [], decisions: [], actionItems: [], participants: [] }
const LINE = [{ id: 'a', source: 'mic' as const, text: 'Hello', startMs: 0, endMs: 1000 }]
const meeting = (over: Partial<MeetingDetail>): Pick<MeetingDetail, 'status' | 'summary' | 'segments'> => ({ status: 'transcribed', summary: null, segments: LINE, ...over })

describe('a meeting’s page with AI off', () => {
  it('offers no summarising and no chat about it', () => {
    expect(rowActions({ status: 'summarized', hasAudio: true }, { ai: false })).toMatchObject({ summarize: false, attach: false, exportMarkdown: true, exportAudio: true, remove: true })
    expect(rowActions({ status: 'transcribed', hasAudio: false }, { ai: false })).toMatchObject({ summarize: false, attach: false })
    expect(rowActions({ status: 'summarized', hasAudio: true })).toMatchObject({ summarize: true, attach: true })
  })

  it('keeps notes already written in view, with no Summarize again or kind of meeting', () => {
    expect(notesView(meeting({ status: 'summarized', summary: NOTES }), false)).toEqual({ line: null, notes: true, summarize: null, picker: false, settings: null })
    expect(notesView(meeting({ status: 'summarized', summary: NOTES }), true)).toEqual({ line: null, notes: true, summarize: 'again', picker: true, settings: null })
  })

  it('says notes wait for AI instead of asking for a model, and that none are written while it is off', () => {
    expect(notesView(meeting({ status: 'summary-pending' }), false)).toEqual({ line: 'ai-off-pending', notes: false, summarize: null, picker: false, settings: 'features' })
    expect(notesView(meeting({ status: 'transcribed' }), false)).toEqual({ line: 'ai-off', notes: false, summarize: null, picker: false, settings: 'features' })
    expect(notesView(meeting({ status: 'summary-pending' }), true)).toEqual({ line: 'pending', notes: false, summarize: 'retry', picker: true, settings: 'model' })
  })

  it('keeps the notes in view while new ones wait for an engine (a new kind of meeting asked for them)', () => {
    expect(notesView(meeting({ status: 'summary-pending', summary: NOTES }), true)).toMatchObject({ line: 'pending-again', notes: true })
    expect(notesView(meeting({ status: 'summary-pending', summary: NOTES }), false)).toMatchObject({ line: 'ai-off-pending', notes: true })
  })

  it('has no notes card while it records or as audio only', () => {
    expect(notesView(meeting({ status: 'live' }), true)).toBeNull()
    expect(notesView(meeting({ status: 'recorded', segments: [] }), false)).toBeNull()
    expect(notesView(meeting({ status: 'failed', segments: [] }), true)).toBeNull()
  })
})

describe('the wrap-up with AI off', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'atelier-ai-off-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const settings: TranscriptionSettings = {
    mic: 'built-in', locale: null, secondaryLocale: null, vocabulary: '', autoSummarize: true, alertCalendar: true, alertMeetingSites: true,
    micSensitivity: 1, systemSensitivity: 1, recordAudio: false, recordOnly: false, setupDismissed: false, alertDesktopCalls: true, desktopCallsMuted: [], engine: 'system', speakers: false,
  }

  async function wrapUpWith(aiOff: boolean) {
    const store = new MeetingFileStore(join(dir, String(aiOff)), { labels: { you: 'You', others: 'Others' } })
    store.load()
    const broker = createFakeBroker({ stopResult: { durationMs: 1000, audio: null } })
    // No engine to write notes with: the summary waits in the queue.
    const summarizer = { request: async (id: string) => store.setStatus(id, 'summary-pending'), pending: () => [] }
    const recorder = new Recorder({ broker, store, summarizer, transcription: () => settings, systemLocale: () => 'en-GB', appInView: () => true, notify: () => undefined, transcribed: () => undefined, aiOff: () => aiOff })
    try {
      await recorder.start({ kind: 'meeting', title: 'Planning' })
      broker.emit({ type: 'final', source: 'mic', text: 'Hello there.', startMs: 0, endMs: 1000 })
      await recorder.stop()
      await new Promise((r) => setTimeout(r, 0))
      return recorder.wrapUp()
    } finally {
      recorder.dispose()
    }
  }

  it('says AI is off rather than asking for a key, and offers no chat', async () => {
    expect(await wrapUpWith(true)).toMatchObject({ phase: 'no-engine', aiOff: true })
    const on = await wrapUpWith(false)
    expect(on).toMatchObject({ phase: 'no-engine' })
    expect(on?.aiOff).toBeUndefined()
  })
})
