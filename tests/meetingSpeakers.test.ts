/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { lineLabel, type TranscriptSegment } from '@shared/meetings'
import { DIARIZE_MAX_MS, type SpeakerTurn } from '@shared/speech'
import { meetingMarkdown } from '../src/main/meetings/export'
import { createSpeakerSeparation, separateSpeakers } from '../src/main/meetings/speakers'
import { MeetingFileStore } from '../src/main/meetings/store'
import { FileMeetingSummarizer } from '../src/main/meetings/summarize'
import { offerModel, speakersView, transcriptGroups, transcriptRuns, voiceHue } from '../src/renderer/src/meetings/logic'

// Who said what (MV-20) in the meetings library: the helper's turns go on
// the others' lines per stretch of audio, numbering on after a rejoin; the
// names given stay; lines that changed while it ran are left alone; and a
// summary waits for it, briefly.

const T0 = Date.UTC(2026, 11, 8, 14, 0)
let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'atelier-speakers-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function store(o: { speakersOn?: () => boolean } = {}): MeetingFileStore {
  const s = new MeetingFileStore(root, { labels: { you: 'You', others: 'Others' }, now: () => T0, ...o })
  s.load()
  return s
}

/** A finished meeting with its audio: you, then two others. */
function meeting(s: MeetingFileStore, o: { durationMs?: number; audio?: boolean } = {}): string {
  const m = s.create({ kind: 'meeting', title: 'Planning', locale: 'en-US', startedAt: T0 - 60_000, recordAudio: true })
  s.appendSegment(m.id, { source: 'mic', text: 'Morning all.', startMs: 0, endMs: 2_000 })
  s.appendSegment(m.id, { source: 'system', text: 'Hi there.', startMs: 2_000, endMs: 4_000 })
  s.appendSegment(m.id, { source: 'system', text: 'Shall we start?', startMs: 4_000, endMs: 6_000 })
  s.finish(m.id, { endedAt: T0, durationMs: o.durationMs ?? 6_000, audio: o.audio === false ? null : { path: s.audioPathFor(m.id), bytes: 100 }, status: 'transcribed' })
  return m.id
}

/** The helper's answer for that meeting: your voice, then two others. */
const TURNS: SpeakerTurn[] = [
  { startMs: 0, endMs: 2_000, speaker: 0 },
  { startMs: 2_000, endMs: 4_000, speaker: 1 },
  { startMs: 4_000, endMs: 6_000, speaker: 2 },
]

function broker(answer: (path: string) => SpeakerTurn[] | null | Promise<SpeakerTurn[] | null> = () => TURNS) {
  const paths: string[] = []
  return {
    paths,
    diarize: async (path: string) => {
      paths.push(path)
      return answer(path)
    },
  }
}

const speakersOf = (s: MeetingFileStore, id: string): Array<number | undefined> => s.get(id)!.segments.map((x) => x.speaker)

describe('the store', () => {
  it('puts voices on the others’ lines only, and reads them back', () => {
    const s = store()
    const id = meeting(s)
    expect(s.get(id)?.speakers).toBeUndefined()
    // A number for the microphone's line is dropped: that is you.
    expect(s.setSpeakers(id, [3, 1, 2], 1, s.transcriptRev(id))).toBe(true)
    expect(speakersOf(s, id)).toEqual([undefined, 1, 2])
    expect(s.get(id)?.speakers).toEqual({ count: 2, names: {}, running: false, done: true })
    const again = store()
    expect(speakersOf(again, id)).toEqual([undefined, 1, 2])
    expect(again.list()[0]?.speakers).toMatchObject({ count: 2, done: true })
  })

  it('leaves lines that changed since the voices were matched alone', () => {
    const s = store()
    const id = meeting(s)
    const rev = s.transcriptRev(id)
    s.appendSegment(id, { source: 'system', text: 'One more.', startMs: 6_000, endMs: 7_000 })
    expect(s.setSpeakers(id, [null, 1, 2, 1], 1, rev)).toBe(false)
    // The same number of lines after a transcribe again is still a different transcript.
    const before = s.transcriptRev(id)
    s.replaceTranscript(id, [{ source: 'mic', text: 'a', startMs: 0, endMs: 1 }, { source: 'system', text: 'b', startMs: 1, endMs: 2 }, { source: 'system', text: 'c', startMs: 2, endMs: 3 }, { source: 'system', text: 'd', startMs: 3, endMs: 4 }])
    expect(s.setSpeakers(id, [null, 1, 2, 1], 1, before)).toBe(false)
    expect(speakersOf(s, id).every((x) => x === undefined)).toBe(true)
  })

  it('offers it on every meeting while it is on, and starts over after a transcribe again', () => {
    let on = true
    const s = store({ speakersOn: () => on })
    const id = meeting(s)
    expect(s.get(id)?.speakers).toEqual({ count: 0, names: {}, running: false, done: false })
    s.setSeparating(id, true)
    expect(s.get(id)?.speakers?.running).toBe(true)
    s.setSeparating(id, false)
    s.setSpeakers(id, [null, 1, 2], 1, s.transcriptRev(id))
    s.renameSpeaker(id, 2, '  Ana  ')
    s.replaceTranscript(id, [{ source: 'system', text: 'Again.', startMs: 0, endMs: 1_000 }])
    s.setStatus(id, 'transcribed')
    // The names given stay for the next run.
    expect(s.get(id)?.speakers).toEqual({ count: 0, names: { '2': 'Ana' }, running: false, done: false })
    on = false
    expect(s.get(id)?.speakers).toBeUndefined()
  })

  it('names a voice, and refuses one it can’t hold', () => {
    const s = store()
    const id = meeting(s)
    s.setSpeakers(id, [null, 1, 2], 1, s.transcriptRev(id))
    s.renameSpeaker(id, 1, ' Robin   de Vries ')
    expect(store().get(id)?.speakers?.names).toEqual({ '1': 'Robin de Vries' })
    expect(() => s.renameSpeaker(id, 0, 'x')).toThrow()
    expect(() => s.renameSpeaker(id, 64, 'x')).toThrow()
    expect(() => s.renameSpeaker(id, 1, '   ')).toThrow()
  })

  it('reads damaged voices and names back defensively', () => {
    const s = store()
    const id = meeting(s)
    const metaPath = join(root, id, 'meta.json')
    const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as Record<string, unknown>
    writeFileSync(metaPath, JSON.stringify({ ...meta, speakerNames: { '1': 'Ana', '0': 'x', '99': 'y', two: 'z', '3': 42 }, diarized: 'many' }))
    const lines: Array<Partial<TranscriptSegment>> = [
      { id: 'a', source: 'mic', text: 'Mine.', startMs: 0, endMs: 1, speaker: 1 },
      { id: 'b', source: 'system', text: 'Theirs.', startMs: 1, endMs: 2, speaker: 99 },
      { id: 'c', source: 'system', text: 'Also theirs.', startMs: 2, endMs: 3, speaker: 2 },
    ]
    writeFileSync(join(root, id, 'transcript.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
    const again = store()
    expect(speakersOf(again, id)).toEqual([undefined, undefined, 2])
    expect(again.get(id)?.speakers).toEqual({ count: 2, names: { '1': 'Ana' }, running: false, done: false })
  })
})

describe('separateSpeakers', () => {
  it('numbers the others by who is heard first, leaving you out', async () => {
    const s = store()
    const id = meeting(s)
    const b = broker()
    expect(await separateSpeakers(s, b, id)).toBe(2)
    expect(speakersOf(s, id)).toEqual([undefined, 1, 2])
    expect(b.paths).toEqual([s.audioPathFor(id)])
    // Done: a second run has nothing to do.
    expect(await separateSpeakers(s, b, id)).toBe(2)
    expect(b.paths).toHaveLength(1)
  })

  it('after a rejoin, does only the new stretch and numbers on after the earlier voices', async () => {
    const s = store()
    const id = meeting(s)
    const b = broker((path) => (path === s.audioPathFor(id) ? TURNS : [{ startMs: 0, endMs: 3_000, speaker: 0 }]))
    await separateSpeakers(s, b, id)
    const r = s.resume(id, T0 + 60_000)
    s.appendSegment(id, { source: 'system', text: 'Sorry, I dropped.', startMs: 6_500, endMs: 9_000 })
    s.finish(id, { endedAt: T0 + 2 * 60_000, durationMs: 9_000, audio: { path: r!.audioPath, bytes: 50 }, status: 'transcribed' })
    expect(s.get(id)?.speakers?.done).toBe(false)
    expect(await separateSpeakers(s, b, id)).toBe(3)
    expect(b.paths).toEqual([s.audioPathFor(id), r!.audioPath])
    expect(speakersOf(s, id)).toEqual([undefined, 1, 2, 3])
    expect(s.get(id)?.speakers?.done).toBe(true)
  })

  it('marks a meeting without the others done without asking the helper', async () => {
    const s = store({ speakersOn: () => true })
    const m = s.create({ kind: 'recording', title: 'Memo', locale: 'en-US', startedAt: T0, recordAudio: true })
    s.appendSegment(m.id, { source: 'mic', text: 'Just me.', startMs: 0, endMs: 1_000 })
    s.finish(m.id, { endedAt: T0, durationMs: 1_000, audio: { path: s.audioPathFor(m.id), bytes: 10 }, status: 'transcribed' })
    const b = broker()
    expect(await separateSpeakers(s, b, m.id)).toBe(0)
    expect(b.paths).toEqual([])
    expect(s.get(m.id)?.speakers).toMatchObject({ count: 0, done: true })
  })

  it('says why when the helper or its models can’t, and writes nothing', async () => {
    const s = store()
    const id = meeting(s)
    await expect(separateSpeakers(s, broker(() => null), id)).rejects.toThrow(/speaker models/)
    await expect(separateSpeakers(s, broker(() => Promise.reject(new Error('boom'))), id)).rejects.toThrow(/couldn’t be told apart/)
    await expect(separateSpeakers(s, {}, id)).rejects.toThrow(/speaker models/)
    expect(speakersOf(s, id).every((x) => x === undefined)).toBe(true)
    expect(s.diarizedCount(id)).toBe(0)
  })

  it('passes over a stretch longer than the helper takes, and says so', async () => {
    const s = store()
    const id = meeting(s, { durationMs: DIARIZE_MAX_MS + 1 })
    const b = broker()
    await expect(separateSpeakers(s, b, id)).rejects.toThrow(/up to 90 minutes/)
    expect(b.paths).toEqual([])
    expect(s.get(id)?.speakers).toBeUndefined()
    expect(s.diarizedCount(id)).toBe(1)
  })

  it('leaves lines that changed while it ran alone', async () => {
    const s = store()
    const id = meeting(s)
    const b = broker(() => {
      s.appendSegment(id, { source: 'system', text: 'Late line.', startMs: 6_000, endMs: 7_000 })
      return TURNS
    })
    expect(await separateSpeakers(s, b, id)).toBeNull()
    expect(speakersOf(s, id).every((x) => x === undefined)).toBe(true)
  })
})

describe('what the page says beside the voices', () => {
  it('says a meeting that kept no recording can’t have its voices told apart, instead of finding none', async () => {
    const s = store({ speakersOn: () => true })
    const id = meeting(s, { audio: false })
    const b = broker()
    // After the meeting (Keep audio recordings off): nothing to listen to, and nothing marked done.
    const sep = createSpeakerSeparation(s, b, () => true)
    sep.after(id)
    expect(await separateSpeakers(s, b, id)).toBe(0)
    expect(b.paths).toEqual([])
    expect(s.diarizedCount(id)).toBe(0)
    expect(speakersView(s.get(id)!, DIARIZE_MAX_MS)).toEqual({ voices: [], line: 'no-recording', offer: false })
  })

  it('says a stretch was too long to tell apart even when another stretch had voices', async () => {
    const s = store({ speakersOn: () => true })
    const id = meeting(s, { durationMs: DIARIZE_MAX_MS + 60_000 })
    const r = s.resume(id, T0 + 60_000)
    s.appendSegment(id, { source: 'system', text: 'Back again.', startMs: DIARIZE_MAX_MS + 61_000, endMs: DIARIZE_MAX_MS + 63_000 })
    s.finish(id, { endedAt: T0 + 2 * 60_000, durationMs: DIARIZE_MAX_MS + 64_000, audio: { path: r!.audioPath, bytes: 50 }, status: 'transcribed' })
    const b = broker(() => [{ startMs: 0, endMs: 3_000, speaker: 0 }])
    await expect(separateSpeakers(s, b, id)).rejects.toThrow(/up to 90 minutes/)
    expect(speakersOf(s, id)).toEqual([undefined, undefined, undefined, 1])
    expect(speakersView(s.get(id)!, DIARIZE_MAX_MS)).toEqual({ voices: [1], line: 'too-long', offer: false })
  })

  it('offers nothing more after a rejoin that heard nothing', async () => {
    const s = store({ speakersOn: () => true })
    const id = meeting(s)
    await separateSpeakers(s, broker(), id)
    s.setSummary(id, { title: 'Planning', summary: 's', takeaways: [], decisions: [], actionItems: [], participants: [] })
    const r = s.resume(id, T0 + 60_000)
    s.finish(id, { endedAt: T0 + 2 * 60_000, durationMs: 20_000, audio: { path: r!.audioPath, bytes: 50 }, status: 'transcribed' })
    expect(s.get(id)).toMatchObject({ status: 'summarized', speakers: { count: 2, done: true } })
    expect(speakersView(s.get(id)!, DIARIZE_MAX_MS)).toMatchObject({ voices: [1, 2], line: null, offer: false })
    // One whose earlier stretch wasn't told apart yet still offers it.
    const other = meeting(s)
    s.setSummary(other, { title: 'Other', summary: 's', takeaways: [], decisions: [], actionItems: [], participants: [] })
    const r2 = s.resume(other, T0 + 60_000)
    s.finish(other, { endedAt: T0 + 2 * 60_000, durationMs: 20_000, audio: { path: r2!.audioPath, bytes: 50 }, status: 'transcribed' })
    expect(speakersView(s.get(other)!, DIARIZE_MAX_MS).offer).toBe(true)
  })
})

describe('offering the speaker models on a meeting’s page', () => {
  function steps(o: { state?: string; after?: string; fail?: boolean; yes?: boolean; here?: boolean } = {}) {
    const did: string[] = []
    let state = o.state ?? 'absent'
    return {
      did,
      steps: {
        model: async () => (o.here === false ? null : { state, bytes: 40_000_000 }),
        confirm: async (bytes: number) => {
          did.push(`confirm ${bytes}`)
          return o.yes !== false
        },
        download: async () => {
          did.push('download')
          if (o.fail) throw new Error('The download failed.')
          state = o.after ?? 'ready'
        },
        enable: async () => void did.push('enable'),
      },
    }
  }

  it('turns the setting on only once the models are here', async () => {
    const ok = steps()
    expect(await offerModel(ok.steps)).toBe('ready')
    expect(ok.did).toEqual(['confirm 40000000', 'download', 'enable'])
  })

  it('leaves the setting off when the download fails or is cancelled', async () => {
    const failed = steps({ fail: true })
    await expect(offerModel(failed.steps)).rejects.toThrow(/failed/)
    expect(failed.did).toEqual(['confirm 40000000', 'download'])
    const cancelled = steps({ after: 'absent' })
    expect(await offerModel(cancelled.steps)).toBe('missing')
    expect(cancelled.did).not.toContain('enable')
  })

  it('asks nothing when they are here already, and downloads nothing when declined or unavailable', async () => {
    const here = steps({ state: 'ready' })
    expect(await offerModel(here.steps)).toBe('ready')
    expect(here.did).toEqual(['enable'])
    const no = steps({ yes: false })
    expect(await offerModel(no.steps)).toBe('declined')
    expect(no.did).toEqual(['confirm 40000000'])
    expect(await offerModel(steps({ here: false }).steps)).toBe('unavailable')
  })
})

describe('createSpeakerSeparation', () => {
  it('runs once per meeting at a time and tells the page while it runs', async () => {
    const s = store({ speakersOn: () => true })
    const id = meeting(s)
    let release: (turns: SpeakerTurn[]) => void = () => undefined
    const b = broker(() => new Promise<SpeakerTurn[]>((resolve) => (release = resolve)))
    const sep = createSpeakerSeparation(s, b, () => true)
    const first = sep.run(id)
    const second = sep.run(id)
    expect(second).toBe(first)
    expect(s.get(id)?.speakers?.running).toBe(true)
    await Promise.resolve()
    release(TURNS)
    expect(await first).toBe(2)
    expect(s.get(id)?.speakers).toMatchObject({ count: 2, running: false, done: true })
    expect(b.paths).toHaveLength(1)
  })

  it('matches again when the lines changed under it and the meeting has settled', async () => {
    const s = store()
    const id = meeting(s)
    let calls = 0
    const b = broker(() => {
      calls++
      if (calls === 1) s.replaceTranscript(id, [{ source: 'mic', text: 'Morning.', startMs: 0, endMs: 2_000 }, { source: 'system', text: 'Hi.', startMs: 2_000, endMs: 4_000 }])
      return TURNS
    })
    expect(await createSpeakerSeparation(s, b, () => true).run(id)).toBe(1)
    expect(calls).toBe(2)
    expect(speakersOf(s, id)).toEqual([undefined, 1])
  })

  it('stops when the meeting is live again: its end starts a new run', async () => {
    const s = store()
    const id = meeting(s)
    const b = broker(() => {
      s.resume(id, T0 + 60_000)
      s.appendSegment(id, { source: 'system', text: 'Back again.', startMs: 6_500, endMs: 8_000 })
      return TURNS
    })
    expect(await createSpeakerSeparation(s, b, () => true).run(id)).toBe(0)
    expect(b.paths).toHaveLength(1)
    expect(s.diarizedCount(id)).toBe(0)
  })

  it('runs after a meeting only when it is on, and only logs a failure', async () => {
    const s = store()
    const id = meeting(s)
    const off = broker()
    createSpeakerSeparation(s, off, () => false).after(id)
    expect(off.paths).toEqual([])
    const failing = broker(() => null)
    const sep = createSpeakerSeparation(s, failing, () => true)
    sep.after(id)
    await sep.wait(id, 1_000)
    expect(failing.paths).toHaveLength(1)
    expect(s.get(id)?.speakers).toBeUndefined()
  })

  it('lets a summary wait for it, but not past the limit', async () => {
    const s = store()
    const id = meeting(s)
    const sep = createSpeakerSeparation(s, broker(() => new Promise<SpeakerTurn[]>(() => undefined)), () => true)
    await sep.wait(id, 10) // nothing running: no wait
    void sep.run(id)
    const started = Date.now()
    await sep.wait(id, 30)
    expect(Date.now() - started).toBeLessThan(1_000)
  })
})

describe('labels', () => {
  const m = { labels: { mic: 'You', system: 'Others' }, speakers: { count: 2, names: { '2': 'Ana' }, running: false, done: true } }
  const numbered = (n: number): string => `Speaker ${n}`

  it('uses the name given, then the number, then the source', () => {
    expect(lineLabel(m, { source: 'mic' }, numbered)).toBe('You')
    expect(lineLabel(m, { source: 'system' }, numbered)).toBe('Others')
    expect(lineLabel(m, { source: 'system', speaker: 1 }, numbered)).toBe('Speaker 1')
    expect(lineLabel(m, { source: 'system', speaker: 2 }, numbered)).toBe('Ana')
    expect(lineLabel({ labels: m.labels }, { source: 'system', speaker: 2 }, numbered)).toBe('Speaker 2')
  })

  it('gives the summary and the export the voices', async () => {
    const s = store()
    const id = meeting(s)
    const prompts: string[] = []
    const quick = {
      ready: async () => ({ ok: true, engine: null }),
      json: async (r: { prompt: string }) => {
        prompts.push(r.prompt)
        return { title: 'Planning', summary: 's', takeaways: [], decisions: [], actionItems: [], participants: [] }
      },
    } as unknown as ConstructorParameters<typeof FileMeetingSummarizer>[0]['quick']
    // The summary waits for the voices before it reads the transcript.
    const beforeSummary = async (mid: string): Promise<void> => {
      await separateSpeakers(s, broker(), mid)
      s.renameSpeaker(mid, 2, 'Ana')
    }
    await new FileMeetingSummarizer({ store: s, quick, queuePath: join(root, 'pending.json'), beforeSummary }).request(id)
    expect(prompts[0]).toContain('Speaker 1')
    expect(prompts[0]).toContain('Ana')
    const md = meetingMarkdown(s.get(id)!)
    expect(md).toContain('Speaker 1')
    expect(md).toContain('Ana')
  })
})

describe('the transcript on the page', () => {
  const seg = (id: string, source: 'mic' | 'system', startMs: number, speaker?: number): TranscriptSegment => ({ id, source, text: id, startMs, endMs: startMs + 500, ...(speaker ? { speaker } : {}) })

  it('starts a new bubble group when the voice changes', () => {
    const segments = [seg('a', 'system', 0, 1), seg('b', 'system', 1_000, 1), seg('c', 'system', 2_000, 2), seg('d', 'system', 3_000), seg('e', 'mic', 4_000)]
    expect(transcriptRuns(segments).map((r) => [r.source, r.speaker, r.segments.length])).toEqual([
      ['system', 1, 2],
      ['system', 2, 1],
      ['system', undefined, 1],
      ['mic', undefined, 1],
    ])
    const groups = transcriptGroups(segments)
    expect(groups.map((g) => (g.kind === 'run' ? g.run.start : -1))).toEqual([0, 2, 3, 4])
  })

  it('takes turns with seven hues', () => {
    expect([1, 2, 7, 8, 15].map(voiceHue)).toEqual([1, 2, 7, 1, 1])
  })
})
