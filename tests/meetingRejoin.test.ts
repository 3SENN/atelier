/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CONTINUE_WITHIN_MS, type ContinuationCandidate, type MeetingDetail } from '@shared/meetings'
import type { TranscriptionSettings } from '@shared/speech'
import { createFakeBroker } from '../src/main/speech/fake'
import { cardStart, type CardEntry } from '../src/main/meetings/capture/cards'
import { Rejoins, continuationFor, type ContinuationStart } from '../src/main/meetings/capture/continuation'
import { Recorder } from '../src/main/meetings/capture/recorder'
import { SeenKeys } from '../src/main/meetings/capture/seen'
import { exportMeeting, meetingMarkdown, stretchPath } from '../src/main/meetings/export'
import { mediaTarget } from '../src/main/meetings/media'
import { MeetingFileStore, partFile } from '../src/main/meetings/store'
import { FileMeetingSummarizer, transcriptLines } from '../src/main/meetings/summarize'
import { audioStretches, liveReloads, partToTranscribe, rowChange, stretchAt } from '../src/renderer/src/meetings/logic'

// Rejoining a call: a start on the same call within ten minutes of the last
// one ending continues that meeting. Its lines run on after the earlier ones,
// its audio is kept as audio-2.m4a (and on), and the transcript says where
// it was continued.

const ID = '11111111-1111-4111-8111-111111111111'
const MEET = 'https://meet.google.com/abc-defg-hij'
const T0 = Date.UTC(2026, 11, 8, 14, 0)

let dataDir: string
let root: string

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'atelier-rejoin-'))
  root = join(dataDir, 'meetings')
})

afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true })
})

function store(now: () => number = () => T0): MeetingFileStore {
  const s = new MeetingFileStore(root, { labels: { you: 'You', others: 'Others' }, now })
  s.load()
  return s
}

const candidate = (over: Partial<ContinuationCandidate> = {}): ContinuationCandidate => ({ id: 'a', kind: 'meeting', title: 'Google Meet', provider: 'meet', url: MEET, status: 'summarized', endedAt: T0, audioOnly: null, ...over })
const start = (over: Partial<ContinuationStart> = {}): ContinuationStart => ({ kind: 'meeting', title: 'Google Meet', provider: 'meet', url: MEET, at: T0 + 5 * 60_000, audioOnly: null, ...over })

describe('continuationFor', () => {
  it('continues the same call within ten minutes of its end', () => {
    expect(continuationFor([candidate()], start())).toBe('a')
    expect(continuationFor([candidate()], start({ at: T0 + CONTINUE_WITHIN_MS }))).toBe('a')
    expect(continuationFor([candidate()], start({ at: T0 + CONTINUE_WITHIN_MS + 1 }))).toBeNull()
    expect(continuationFor([candidate()], start({ at: T0 - 1 }))).toBeNull()
    expect(continuationFor([], start())).toBeNull()
  })

  it('matches the same meeting behind two forms of its address, never another call', () => {
    expect(continuationFor([candidate()], start({ url: `${MEET}?authuser=1` }))).toBe('a')
    expect(continuationFor([candidate()], start({ url: 'https://meet.google.com/xyz-abcd-efg' }))).toBeNull()
    expect(continuationFor([candidate({ url: null })], start())).toBeNull()
    expect(continuationFor([candidate()], start({ url: 'https://example.com/a' }))).toBeNull()
    expect(continuationFor([candidate({ url: 'https://example.com/a' })], start({ url: 'https://example.com/a' }))).toBe('a')
  })

  it('without an address, needs the same app and the same title', () => {
    const call = candidate({ url: null, provider: 'zoom', title: 'Zoom call' })
    expect(continuationFor([call], start({ url: null, provider: 'zoom', title: '  zoom   CALL ' }))).toBe('a')
    expect(continuationFor([call], start({ url: null, provider: 'teams', title: 'Zoom call' }))).toBeNull()
    expect(continuationFor([call], start({ url: null, provider: 'zoom', title: 'Planning' }))).toBeNull()
    // Two recordings started by hand with no app behind them stay apart.
    expect(continuationFor([candidate({ url: null, provider: null, title: 'Notes' })], start({ url: null, provider: null, title: 'Notes' }))).toBeNull()
  })

  it('leaves recordings, audio only and meetings without a settled transcript alone', () => {
    expect(continuationFor([candidate()], start({ kind: 'recording' }))).toBeNull()
    expect(continuationFor([candidate({ kind: 'recording' })], start())).toBeNull()
    expect(continuationFor([candidate()], start({ audioOnly: 'chosen' }))).toBeNull()
    expect(continuationFor([candidate({ audioOnly: 'speech-denied' })], start())).toBeNull()
    for (const status of ['live', 'finishing', 'failed', 'recorded'] as const) expect(continuationFor([candidate({ status })], start()), status).toBeNull()
    for (const status of ['transcribed', 'summarizing', 'summarized', 'summary-pending'] as const) expect(continuationFor([candidate({ status })], start()), status).toBe('a')
    expect(continuationFor([candidate({ endedAt: null })], start())).toBeNull()
  })

  it('picks the most recently ended of several', () => {
    expect(continuationFor([candidate({ id: 'old', endedAt: T0 - 60_000 }), candidate({ id: 'new' }), candidate({ id: 'mid', endedAt: T0 - 1000 })], start())).toBe('new')
  })
})

function finished(s: MeetingFileStore, over: { url?: string | null; audio?: number } = {}): string {
  const m = s.create({ kind: 'meeting', title: 'Google Meet', url: over.url === undefined ? MEET : over.url, provider: 'meet', locale: 'en-US', startedAt: T0 - 60_000, recordAudio: true })
  s.appendSegment(m.id, { source: 'mic', text: 'First half.', startMs: 0, endMs: 50_000 })
  s.finish(m.id, { endedAt: T0, durationMs: 60_000, audio: over.audio ? { path: s.audioPathFor(m.id), bytes: over.audio } : null, status: 'transcribed' })
  return m.id
}

describe('the store continues a meeting', () => {
  it('offers recent meetings from memory and resumes one on the same clock', () => {
    const s = store(() => T0 + 5 * 60_000)
    const id = finished(s, { audio: 4096 })
    expect(s.recent(T0 + 5 * 60_000).map((c) => [c.id, c.title, c.status])).toEqual([[id, 'Google Meet', 'transcribed']])
    expect(s.recent(T0 + CONTINUE_WITHIN_MS + 1)).toEqual([])
    // A summary renaming the meeting doesn't change what a rejoin matches on.
    s.setSummary(id, { title: 'Q3 planning', summary: 's', takeaways: [], decisions: [], actionItems: [], participants: [] })
    expect(s.recent(T0 + 1)[0]).toMatchObject({ title: 'Google Meet', status: 'summarized' })

    const r = s.resume(id, T0 + 5 * 60_000)
    expect(r).toMatchObject({ offsetMs: 60_000, audioPath: join(root, id, 'audio-2.m4a'), meeting: { id, status: 'live', title: 'Q3 planning' } })
    expect(s.get(id)?.durationMs).toBe(60_000)
    // A live meeting isn't continued twice.
    expect(s.resume(id, T0 + 6 * 60_000)).toBeNull()
    s.appendSegment(id, { source: 'system', text: 'Second half.', startMs: 60_500, endMs: 62_000 })
    s.finish(id, { endedAt: T0 + 7 * 60_000, durationMs: 63_000, audio: { path: r?.audioPath ?? '', bytes: 2048 }, status: 'transcribed' })

    const d = s.get(id) as MeetingDetail
    expect(d.status).toBe('transcribed')
    expect(d.segments.map((x) => x.text)).toEqual(['First half.', 'Second half.'])
    expect(d.durationMs).toBe(63_000)
    expect(d.audioUrl).toBe(`atelier-media://meeting/${id}/audio`)
    expect(d.parts).toEqual([{ at: T0 + 5 * 60_000, offsetMs: 60_000, audioUrl: `atelier-media://meeting/${id}/audio-2` }])
    expect(d.summary?.title).toBe('Q3 planning')
    expect(s.storage().bytes).toBeGreaterThan(4096 + 2048)
    expect(s.stretches(id)).toEqual([
      { startMs: 0, endMs: 60_000, audioPath: join(root, id, 'audio.m4a') },
      { startMs: 60_000, endMs: null, audioPath: join(root, id, 'audio-2.m4a') },
    ])
    expect(JSON.parse(readFileSync(join(root, id, 'meta.json'), 'utf8')).parts).toEqual([{ at: T0 + 5 * 60_000, offsetMs: 60_000, audioBytes: 2048 }])
  })

  it('refuses to continue audio-only or unsettled meetings', () => {
    const s = store()
    const audio = s.create({ kind: 'meeting', title: 'x', locale: 'en-US', startedAt: 1, recordAudio: true, audioOnly: 'chosen' })
    s.finish(audio.id, { endedAt: 2, durationMs: 10, audio: { path: 'x', bytes: 10 }, status: 'recorded' })
    expect(s.resume(audio.id, 3)).toBeNull()
    const live = s.create({ kind: 'meeting', title: 'y', locale: 'en-US', startedAt: 1, recordAudio: false })
    expect(s.resume(live.id, 3)).toBeNull()
    expect(s.resume(ID, 3)).toBeNull()
  })

  it('keeps the earlier transcript and notes when the rejoin fails or hears nothing', () => {
    const s = store()
    const id = finished(s)
    s.setSummary(id, { title: 'Notes', summary: 's', takeaways: [], decisions: [], actionItems: [], participants: [] })
    s.resume(id, T0 + 60_000)
    s.setAudioOnly(id, 'speech-denied')
    expect(s.get(id)?.audioOnly).toBeNull()
    s.finish(id, { endedAt: T0 + 2 * 60_000, durationMs: 60_000, audio: null, status: 'failed', error: 'mic-busy' })
    expect(s.get(id)).toMatchObject({ status: 'summarized', error: null })
    expect(s.get(id)?.segments).toHaveLength(1)
    // It never got going, so the transcript says nothing about a rejoin.
    expect(s.get(id)?.parts).toEqual([])

    // One that recorded but heard nothing new keeps its marker and audio, and the notes it had.
    s.resume(id, T0 + 3 * 60_000)
    s.finish(id, { endedAt: T0 + 4 * 60_000, durationMs: 70_000, audio: { path: 'x', bytes: 5 }, status: 'transcribed' })
    expect(s.get(id)).toMatchObject({ status: 'summarized', durationMs: 70_000, parts: [{ offsetMs: 60_000 }] })
  })

  it('writes the summary again when the call was rejoined and ended while it was being written', async () => {
    const s = store()
    const id = finished(s)
    const prompts: string[] = []
    const quick = {
      ready: async () => ({ ok: true, engine: null }),
      json: async (r: { prompt: string }) => {
        prompts.push(r.prompt)
        // The first run is still writing when the call is rejoined, heard and ended again.
        if (prompts.length === 1) {
          s.resume(id, T0 + 60_000)
          s.appendSegment(id, { source: 'system', text: 'Said after the rejoin.', startMs: 61_000, endMs: 63_000 })
          s.finish(id, { endedAt: T0 + 2 * 60_000, durationMs: 64_000, audio: null, status: 'transcribed' })
        }
        return { title: `Run ${prompts.length}`, summary: 's', takeaways: [], decisions: [], actionItems: [], participants: [] }
      },
    } as unknown as ConstructorParameters<typeof FileMeetingSummarizer>[0]['quick']
    await new FileMeetingSummarizer({ store: s, quick, queuePath: join(root, 'pending.json') }).request(id)
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('Said after the rejoin.')
    expect(s.get(id)).toMatchObject({ status: 'summarized', summary: { title: 'Run 2' } })
  })

  it('keeps a summary that lands while the meeting is continued, without ending the rejoin', () => {
    const s = store()
    const id = finished(s)
    s.setStatus(id, 'summarizing')
    s.resume(id, T0 + 60_000)
    s.setSummary(id, { title: 'Early notes', summary: 's', takeaways: [], decisions: [], actionItems: [], participants: [] })
    expect(s.get(id)).toMatchObject({ status: 'live', summary: { title: 'Early notes' } })
  })

  it('keeps a failed rejoin whose helper left recording parts, so the next start puts them back together', () => {
    const s = store()
    const id = finished(s, { audio: 10 })
    const r = s.resume(id, T0 + 60_000)
    // The helper failed mid-stretch: its parts are still beside audio-2.m4a.
    writeFileSync(join(root, id, '.audio-2.m4a.mic.0.part.wav'), 'wav')
    s.finish(id, { endedAt: T0 + 2 * 60_000, durationMs: 90_000, audio: null, status: 'failed', error: 'helper-failed' })
    expect(s.get(id)).toMatchObject({ status: 'transcribed' })
    expect(s.get(id)?.parts).toHaveLength(1)
    expect(s.recoverableParts()).toEqual([{ id, path: r!.audioPath }])
    s.partRecovered(id, r!.audioPath, 300)
    expect(s.get(id)?.parts?.[0]?.audioUrl).toBe(`atelier-media://meeting/${id}/audio-2`)
    // A later rejoin records to the next file, never over these.
    expect(s.resume(id, T0 + 3 * 60_000)?.audioPath).toBe(join(root, id, 'audio-3.m4a'))
  })

  it('marks a rejoin that could only be recorded, so the page offers to transcribe it again', () => {
    const s = store()
    const id = finished(s, { audio: 10 })
    s.setSummary(id, { title: 'Notes', summary: 's', takeaways: [], decisions: [], actionItems: [], participants: [] })
    const r = s.resume(id, T0 + 60_000)
    s.setAudioOnly(id, 'locale-unsupported')
    expect(partToTranscribe(s.get(id)!)).toBeNull()
    s.finish(id, { endedAt: T0 + 2 * 60_000, durationMs: 90_000, audio: { path: r!.audioPath, bytes: 40 }, status: 'recorded' })
    // The meeting keeps its transcript and notes; only the rejoin's stretch is audio only.
    expect(s.get(id)).toMatchObject({ status: 'summarized', audioOnly: null })
    expect(partToTranscribe(s.get(id)!)).toEqual({ at: T0 + 60_000, reason: 'locale-unsupported' })
    writeFileSync(r!.audioPath, Buffer.alloc(40))
    expect(partToTranscribe(store().get(id)!)).toEqual({ at: T0 + 60_000, reason: 'locale-unsupported' })
    // Transcribing again covers every stretch with audio.
    s.replaceTranscript(id, [{ source: 'mic', text: 'First half.', startMs: 0, endMs: 50_000 }, { source: 'system', text: 'Heard now.', startMs: 61_000, endMs: 62_000 }])
    expect(partToTranscribe(s.get(id)!)).toBeNull()
    expect(s.get(id)?.parts?.[0]?.audioOnly).toBeUndefined()
  })

  it('reads a continued meeting back at start-up, and rebuilds a rejoin’s audio left in parts', () => {
    const s = store()
    const id = finished(s, { audio: 10 })
    writeFileSync(join(root, id, 'audio.m4a'), Buffer.alloc(10))
    s.resume(id, T0 + 60_000)
    s.appendSegment(id, { source: 'mic', text: 'After the crash.', startMs: 61_000, endMs: 62_000 })
    // Atelier quits hard mid-rejoin: the helper left its parts beside audio-2.m4a.
    writeFileSync(join(root, id, '.audio-2.m4a.mic.0.part.aac'), 'aac')
    const again = store()
    expect(again.get(id)).toMatchObject({ status: 'transcribed', hasAudio: true })
    expect(again.get(id)?.parts?.[0]).toMatchObject({ offsetMs: 60_000, audioUrl: null })
    expect(again.recoverable()).toEqual([])
    expect(again.recoverableParts()).toEqual([{ id, path: join(root, id, partFile(0)) }])
    again.partRecovered(id, join(root, id, 'audio-2.m4a'), 777)
    expect(again.recoverableParts()).toEqual([])
    expect(again.get(id)?.parts?.[0]?.audioUrl).toBe(`atelier-media://meeting/${id}/audio-2`)
  })
})

describe('the recorder continues a rejoined call', () => {
  const settings: TranscriptionSettings = {
    mic: 'built-in', locale: null, secondaryLocale: null, vocabulary: '', autoSummarize: false, alertCalendar: true, alertMeetingSites: true,
    micSensitivity: 1, systemSensitivity: 1, recordAudio: true, recordOnly: false, setupDismissed: false, alertDesktopCalls: true, desktopCallsMuted: [], engine: 'system', speakers: false,
  }

  it('appends the new lines after the earlier ones and records to the next audio file', async () => {
    let now = T0
    const s = store(() => now)
    const broker = createFakeBroker({ stopResult: { durationMs: 1000, audio: { path: 'x', bytes: 100 } } })
    const recorder = new Recorder({
      broker,
      store: s,
      summarizer: { request: async () => undefined, pending: () => [] },
      transcription: () => settings,
      systemLocale: () => 'en-GB',
      appInView: () => true,
      notify: () => undefined,
      transcribed: () => undefined,
      now: () => now,
    })
    try {
      const first = await recorder.start({ kind: 'meeting', url: MEET })
      broker.emit({ type: 'final', source: 'mic', text: 'Can you hear me?', startMs: 0, endMs: 1500 })
      now += 90_000
      await recorder.stop()
      expect(s.get(first)).toMatchObject({ status: 'transcribed', durationMs: 90_000 })

      // The connection dropped; back in four minutes.
      now += 4 * 60_000
      const again = await recorder.start({ kind: 'meeting', url: MEET })
      expect(again).toBe(first)
      expect(broker.sessions[1]?.options.record).toBe(join(root, first, 'audio-2.m4a'))
      broker.emit({ type: 'final', source: 'system', text: 'You dropped for a bit.', startMs: 0, endMs: 2000 })
      now += 30_000
      expect(recorder.status().elapsedMs).toBe(120_000)
      await recorder.stop()

      const d = s.get(first) as MeetingDetail
      expect(d.segments.map((x) => [x.text, x.startMs])).toEqual([['Can you hear me?', 0], ['You dropped for a bit.', 90_000]])
      expect(d.durationMs).toBe(120_000)
      expect(d.parts?.[0]).toMatchObject({ offsetMs: 90_000, at: T0 + 90_000 + 4 * 60_000 })
      expect(s.list()).toHaveLength(1)
      expect(transcriptLines(d)).toEqual(['[0:00] You: Can you hear me?', '[1:30] (the call was rejoined here; the meeting goes on)', '[1:30] Others: You dropped for a bit.'])

      // Eleven minutes later it's a new meeting, and so is another call.
      now += 11 * 60_000
      const later = await recorder.start({ kind: 'meeting', url: MEET })
      expect(later).not.toBe(first)
      await recorder.stop()
      const other = await recorder.start({ kind: 'meeting', url: 'https://meet.google.com/xyz-abcd-efg' })
      expect(other).not.toBe(later)
      await recorder.stop()
    } finally {
      recorder.dispose()
    }
  })

  it('asks for no new summary when a rejoin added nothing, and for one when it added a note', async () => {
    let now = T0
    const s = store(() => now)
    const id = finished(s)
    s.setSummary(id, { title: 'Planning', summary: 's', takeaways: [], decisions: [], actionItems: [], participants: [] })
    const broker = createFakeBroker({ stopResult: { durationMs: 1000, audio: { path: 'x', bytes: 100 } } })
    const requested: string[] = []
    const recorder = new Recorder({
      broker,
      store: s,
      summarizer: { request: async (m: string) => void requested.push(m), pending: () => [] },
      transcription: () => ({ ...settings, autoSummarize: true }),
      systemLocale: () => 'en-GB',
      appInView: () => true,
      notify: () => undefined,
      transcribed: () => undefined,
      now: () => now,
    })
    try {
      now += 60_000
      expect(await recorder.start({ kind: 'meeting', url: MEET })).toBe(id)
      now += 20_000
      await recorder.stop()
      await new Promise((r) => setTimeout(r, 0))
      expect(s.get(id)?.status).toBe('summarized')
      expect(requested).toEqual([])
      expect(recorder.wrapUp()).toMatchObject({ phase: 'ready', summarized: true })

      now += 60_000
      expect(await recorder.start({ kind: 'meeting', url: MEET })).toBe(id)
      s.addNote(id, 'Ask Sam about the budget', recorder.status().elapsedMs)
      await recorder.stop()
      await new Promise((r) => setTimeout(r, 0))
      expect(requested).toEqual([id])
    } finally {
      recorder.dispose()
    }
  })
})

describe('rejoining from the app’s own starts', () => {
  const settings: TranscriptionSettings = {
    mic: 'built-in', locale: null, secondaryLocale: null, vocabulary: '', autoSummarize: false, alertCalendar: true, alertMeetingSites: true,
    micSensitivity: 1, systemSensitivity: 1, recordAudio: true, recordOnly: false, setupDismissed: false, alertDesktopCalls: true, desktopCallsMuted: [], engine: 'system', speakers: false,
  }
  const GRANTED = { microphone: 'granted', speech: 'granted', screen: 'granted' } as const
  const cardSettings = { meetingCards: { all: false, kinds: [], sites: [] }, transcription: settings }

  // The capture feature's steps (capture/index.ts): a navigation asks Rejoins for the site card and
  // marks its key seen; Take notes starts what cardStart says; Start in Meetings goes through startFor.
  function app() {
    let now = T0
    const s = store(() => now)
    const broker = createFakeBroker({ stopResult: { durationMs: 1000, audio: { path: 'x', bytes: 100 } } })
    const recorder = new Recorder({
      broker,
      store: s,
      summarizer: { request: async () => undefined, pending: () => [] },
      transcription: () => settings,
      systemLocale: () => 'en-GB',
      appInView: () => true,
      notify: () => undefined,
      transcribed: () => undefined,
      now: () => now,
    })
    const seen = new SeenKeys(null)
    const rejoins = new Rejoins({ recent: (t) => s.recent(t), now: () => now })
    const navigate = (url: string, tabId = 'tab-1'): CardEntry | null => {
      const card = rejoins.siteCard({ url, agentControlled: false, recording: recorder.isLive(), available: true, permissions: GRANTED, seen: (k) => seen.has(k, now), settings: cardSettings })
      if (!card) return null
      seen.add(card.key, { now })
      return { id: 'card', payload: card.payload, tabId, url, key: card.key }
    }
    const takeNotes = (entry: CardEntry): Promise<string> => recorder.start(cardStart(entry))
    const talk = (text: string): void => broker.emit({ type: 'final', source: 'system', text, startMs: 0, endMs: 1000 })
    return { s, recorder, rejoins, navigate, takeNotes, talk, wait: (ms: number) => void (now += ms) }
  }

  it('offers the card again on a rejoined call, and taking notes carries on with the meeting', async () => {
    const a = app()
    try {
      const card = a.navigate(MEET)
      expect(card?.payload).toMatchObject({ mode: 'site' })
      expect(card?.payload.continues).toBeUndefined()
      const id = await a.takeNotes(card!)
      a.talk('Shall we start?')
      a.wait(60_000)
      await a.recorder.stop()

      // Back in the call three minutes later: the card is offered again, to carry on.
      a.wait(3 * 60_000)
      const again = a.navigate(MEET)
      expect(again?.payload).toMatchObject({ mode: 'site', continues: 'Google Meet' })
      expect(await a.takeNotes(again!)).toBe(id)
      a.talk('Sorry, I dropped.')
      a.wait(30_000)
      await a.recorder.stop()
      expect(a.s.list()).toHaveLength(1)
      expect(a.s.get(id)?.segments.map((x) => x.text)).toEqual(['Shall we start?', 'Sorry, I dropped.'])

      // Moving around the call doesn't ask again for the same end, and a call long gone gets no card.
      a.wait(60_000)
      a.navigate(MEET)
      expect(a.navigate(MEET)).toBeNull()
      a.wait(11 * 60_000)
      expect(a.navigate(MEET)).toBeNull()
    } finally {
      a.recorder.dispose()
    }
  })

  it('offers to carry on with a desktop app’s call of the same title, once, under the name it has now', () => {
    const s = store(() => T0 + 2 * 60_000)
    const m = s.create({ kind: 'meeting', title: 'Zoom call', url: null, provider: 'zoom', locale: 'en-US', startedAt: T0 - 60_000, recordAudio: true })
    s.appendSegment(m.id, { source: 'mic', text: 'Hello.', startMs: 0, endMs: 1000 })
    s.finish(m.id, { endedAt: T0, durationMs: 60_000, audio: null, status: 'transcribed' })
    s.setSummary(m.id, { title: 'Budget review', summary: 's', takeaways: [], decisions: [], actionItems: [], participants: [] })
    const rejoins = new Rejoins({ recent: (t) => s.recent(t), now: () => T0 + 2 * 60_000 })
    const card = (callId: string, title = 'Zoom call') =>
      rejoins.appCard({ app: 'zoom', callId, title, recording: false, available: true, permissions: GRANTED, seen: () => false, settings: cardSettings })?.payload
    expect(card('c1', 'Teams call')).toMatchObject({ mode: 'app' })
    expect(card('c1', 'Teams call')?.continues).toBeUndefined()
    expect(card('c2')).toMatchObject({ mode: 'app', continues: 'Budget review' })
    expect(card('c3')?.continues).toBeUndefined()
  })

  it('asks for missing permissions once on a rejoined call, not on every move around it', () => {
    const s = store()
    finished(s)
    const rejoins = new Rejoins({ recent: (t) => s.recent(t), now: () => T0 + 2 * 60_000 })
    // The call had its card before: only carrying on gets past that.
    const navigate = () =>
      rejoins.siteCard({ url: MEET, agentControlled: false, recording: false, available: true, permissions: { ...GRANTED, screen: 'denied' }, seen: () => true, settings: cardSettings })?.payload ?? null
    expect(navigate()).toMatchObject({ mode: 'permissions', missing: ['screen'] })
    expect(navigate()).toBeNull()
  })

  it('Start in Meetings carries on with the call open in a tab, and starts anew without one', async () => {
    const a = app()
    try {
      const id = await a.takeNotes(a.navigate(MEET)!)
      a.talk('First part.')
      a.wait(60_000)
      await a.recorder.stop()

      a.wait(2 * 60_000)
      const tabs = [{ id: 'tab-0', url: 'https://example.com/' }, { id: 'tab-1', url: `${MEET}?authuser=0` }]
      const options = a.rejoins.startFor({ kind: 'meeting' }, tabs)
      expect(options).toMatchObject({ kind: 'meeting', tabId: 'tab-1', url: `${MEET}?authuser=0` })
      expect(await a.recorder.start(options)).toBe(id)
      await a.recorder.stop()

      // A voice recording, or no call open, is a new one.
      expect(a.rejoins.startFor({ kind: 'recording' }, tabs)).toEqual({ kind: 'recording' })
      a.wait(60_000)
      const fresh = await a.recorder.start(a.rejoins.startFor({ kind: 'meeting' }, [{ id: 'tab-0', url: 'https://example.com/' }]))
      expect(fresh).not.toBe(id)
      await a.recorder.stop()
    } finally {
      a.recorder.dispose()
    }
  })
})

describe('an open meeting page follows a rejoin', () => {
  it('loads the meeting again when the rejoin begins and ends, so its marker and audio show', () => {
    const s = store()
    const id = finished(s, { audio: 10 })
    s.setSummary(id, { title: 'Notes', summary: 's', takeaways: [], decisions: [], actionItems: [], participants: [] })
    // The page as useMeetingDetail keeps it: live events patch it, a new status loads it again.
    let page = s.get(id) as MeetingDetail
    const reloads: string[] = []
    s.on('live', (c) => {
      if (c.id !== id) return
      if (liveReloads(page, c.status)) reloads.push(c.status)
      page = { ...page, status: c.status, segments: [...page.segments, ...c.appended] }
    })

    s.resume(id, T0 + 60_000)
    // The list row that follows has nothing the page doesn't already show: only the live event can tell.
    expect(rowChange(page, s.list()[0]!)).toBe('none')
    expect(reloads).toEqual(['live'])
    page = s.get(id) as MeetingDetail
    expect(page.parts).toHaveLength(1)

    s.appendSegment(id, { source: 'system', text: 'Welcome back.', startMs: 61_000, endMs: 62_000 })
    expect(reloads).toEqual(['live'])
    s.finish(id, { endedAt: T0 + 2 * 60_000, durationMs: 90_000, audio: { path: 'x', bytes: 20 }, status: 'transcribed' })
    expect(reloads).toEqual(['live', 'transcribed'])
    page = s.get(id) as MeetingDetail
    expect(page.parts?.[0]?.audioUrl).toBe(`atelier-media://meeting/${id}/audio-2`)
  })
})

describe('a continued meeting’s audio and export', () => {
  it('serves each stretch’s audio from its own address, confined to the meeting', () => {
    expect(mediaTarget(`atelier-media://meeting/${ID}/audio-2`, dataDir)).toBe(join(dataDir, 'meetings', ID, 'audio-2.m4a'))
    expect(mediaTarget(`atelier-media://meeting/${ID}/audio-12`, dataDir)).toBe(join(dataDir, 'meetings', ID, 'audio-12.m4a'))
    for (const bad of ['audio-1', 'audio-0', 'audio-02', 'audio-x', 'audio-1000', 'audio-2/../../x']) expect(mediaTarget(`atelier-media://meeting/${ID}/${bad}`, dataDir), bad).toBeNull()
  })

  it('exports every stretch’s audio beside the chosen file', async () => {
    const s = store()
    const id = finished(s, { audio: 3 })
    writeFileSync(join(root, id, 'audio.m4a'), 'one')
    s.resume(id, T0 + 60_000)
    writeFileSync(join(root, id, 'audio-2.m4a'), 'two')
    s.finish(id, { endedAt: T0 + 2 * 60_000, durationMs: 90_000, audio: { path: join(root, id, 'audio-2.m4a'), bytes: 3 }, status: 'transcribed' })
    const out = join(dataDir, 'out')
    mkdirSync(out)
    const path = await exportMeeting(s.get(id) as MeetingDetail, 'audio', {
      downloads: out,
      save: async (o) => o.defaultPath,
      audioPath: (mid) => s.audioPathFor(mid),
      audioFiles: (mid) => s.stretches(mid).flatMap((x) => (x.audioPath ? [x.audioPath] : [])),
    })
    expect(path).toBe(join(out, 'Google Meet.m4a'))
    expect(readFileSync(join(out, 'Google Meet.m4a'), 'utf8')).toBe('one')
    expect(readFileSync(join(out, 'Google Meet-2.m4a'), 'utf8')).toBe('two')
    expect(stretchPath('C:\\a.b\\Plan', 2)).toBe('C:\\a.b\\Plan-3')
  })

  it('marks where it was continued in the Markdown', () => {
    const s = store()
    const id = finished(s)
    s.resume(id, T0 + 60_000)
    s.appendSegment(id, { source: 'system', text: 'Back again.', startMs: 61_000, endMs: 62_000 })
    s.finish(id, { endedAt: T0 + 2 * 60_000, durationMs: 62_000, audio: null, status: 'transcribed' })
    const md = meetingMarkdown(s.get(id) as MeetingDetail, 'en-GB')
    expect(md).toMatch(/\*\*You\*\* \[0:00\]: First half\.\n\n_Continued at [^_]+_\n\n\*\*Others\*\* \[1:01\]: Back again\./)
    expect(existsSync(join(root, id, 'audio-2.m4a'))).toBe(false)
  })

  it('gives the page one player per stretch that kept audio, and finds the one for a line', () => {
    const m = { audioUrl: 'a1', startedAt: 1, durationMs: 200, parts: [{ at: 2, offsetMs: 100, audioUrl: null }, { at: 3, offsetMs: 150, audioUrl: 'a3' }] }
    const stretches = audioStretches(m)
    expect(stretches).toEqual([
      { src: 'a1', offsetMs: 0, endMs: 100, at: 1, durationMs: 100 },
      { src: 'a3', offsetMs: 150, endMs: null, at: 3, durationMs: 50 },
    ])
    expect(stretchAt(stretches, 50)).toBe(0)
    expect(stretchAt(stretches, 120)).toBe(-1)
    expect(stretchAt(stretches, 199)).toBe(1)
    expect(audioStretches({ audioUrl: null, startedAt: 1, durationMs: 5 })).toEqual([])
  })
})
