/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, expect, it } from 'vitest'
import { assignSpeakers, type TimedSegment } from '../src/main/speech/speakers'
import type { SpeakerTurn } from '../src/shared/speech'

const sys = (startMs: number, endMs: number): TimedSegment => ({ source: 'system', startMs, endMs })
const mic = (startMs: number, endMs: number): TimedSegment => ({ source: 'mic', startMs, endMs })
const turn = (startMs: number, endMs: number, speaker: number): SpeakerTurn => ({ startMs, endMs, speaker })

describe('who said what (MV-20)', () => {
  it('puts the speaker who covers most of a line on it, numbered by who is heard first', () => {
    const turns = [turn(0, 4000, 7), turn(4000, 9000, 2), turn(9000, 12_000, 7)]
    expect(assignSpeakers([sys(500, 3500), sys(4200, 8800), sys(9100, 11_000)], turns)).toEqual([1, 2, 1])
  })

  it('gives microphone lines none: they are the person recording', () => {
    expect(assignSpeakers([mic(0, 1000), sys(1000, 2000)], [turn(0, 1000, 0), turn(1000, 2000, 1)])).toEqual([null, 1])
    // A recording with one voice, heard on the microphone, has no one else to name.
    expect(assignSpeakers([mic(0, 1000), sys(1000, 2000)], [turn(0, 2000, 0)])).toEqual([null, null])
  })

  it('leaves out the voice that fills the microphone lines, so an echo of the recorder is not a speaker', () => {
    // Speaker 0 is the person recording (heard on every mic line); a system line where they talk over the other voice still goes to that voice.
    const turns = [turn(0, 2000, 0), turn(2000, 3500, 0), turn(3000, 4000, 1), turn(5000, 6000, 0)]
    expect(assignSpeakers([mic(0, 2000), sys(2000, 4000), mic(5000, 6000), sys(3600, 4000)], turns)).toEqual([null, 1, null, 1])
    // Without microphone lines no voice is set aside: the first line is speaker 0's, the second the other voice's.
    expect(assignSpeakers([sys(2000, 4000), sys(3600, 4000)], turns)).toEqual([1, 2])
  })

  it('leaves a line without a speaker when no one covers enough of it', () => {
    expect(assignSpeakers([sys(0, 10_000)], [turn(0, 1000, 3)])).toEqual([null])
    expect(assignSpeakers([sys(0, 1000)], [])).toEqual([null])
  })

  it('finds a long turn that started well before the line, and copes with unsorted input', () => {
    const turns = [turn(20_000, 21_000, 6), turn(0, 60_000, 4), turn(10_000, 11_000, 5), turn(70_000, 72_000, 9)]
    expect(assignSpeakers([sys(70_500, 71_500), sys(40_000, 41_000)], turns)).toEqual([2, 1])
  })

  it('stays quick for a long meeting', () => {
    const turns: SpeakerTurn[] = []
    for (let i = 0; i < 20_000; i++) turns.push(turn(i * 600, i * 600 + 600, i % 4))
    const segments: TimedSegment[] = []
    for (let i = 0; i < 5000; i++) segments.push(sys(i * 1200, i * 1200 + 1100))
    const t0 = performance.now()
    const out = assignSpeakers(segments, turns)
    expect(performance.now() - t0).toBeLessThan(500)
    expect(out.every((n) => n !== null)).toBe(true)
  })

  it('stays quick when one turn spans the whole meeting', () => {
    const turns: SpeakerTurn[] = [turn(0, 20_000 * 600, 9)]
    for (let i = 0; i < 20_000; i++) turns.push(turn(i * 600, i * 600 + 600, i % 4))
    const segments: TimedSegment[] = []
    for (let i = 0; i < 5000; i++) segments.push(sys(i * 1200, i * 1200 + 1100))
    const t0 = performance.now()
    assignSpeakers(segments, turns)
    expect(performance.now() - t0).toBeLessThan(500)
  })
})
