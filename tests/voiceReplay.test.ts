/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cleanDictation, type CleanupContext, type LearnedWord, type SiteHabits } from '../src/main/voice/cleanup'

// MV-15: the clean-up replayed on real-sounding dictations
// (tests/fixtures/dictation/replay.json). Every case must come out exactly;
// the score line in the output says how far the raw text was from what's
// wanted before and after, so a change that helps shows as a number.

interface ReplayCase {
  id: string
  raw: string
  want: string
  language?: string
  learned?: LearnedWord[]
  names?: string[]
  habits?: SiteHabits
  singleLine?: boolean
  noFinalStop?: boolean
  before?: string
  after?: string
}

const set = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'dictation', 'replay.json'), 'utf8')) as { cases: ReplayCase[] }

/** Word edit distance between two texts (case and punctuation count, as typed). */
function wordDistance(a: string, b: string): number {
  const x = a.trim().split(/\s+/).filter(Boolean)
  const y = b.trim().split(/\s+/).filter(Boolean)
  const row = Array.from({ length: y.length + 1 }, (_, j) => j)
  for (let i = 1; i <= x.length; i++) {
    let diag = row[0]!
    row[0] = i
    for (let j = 1; j <= y.length; j++) {
      const up = row[j]!
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, diag + (x[i - 1] === y[j - 1] ? 0 : 1))
      diag = up
    }
  }
  return row[y.length]!
}

const run = (c: ReplayCase): string => {
  const ctx: Partial<CleanupContext> = {
    language: c.language ?? 'en',
    learned: c.learned ?? [],
    names: c.names ?? [],
    habits: c.habits ?? null,
    singleLine: c.singleLine ?? false,
    noFinalStop: c.noFinalStop ?? false,
    before: c.before ?? null,
    after: c.after ?? null,
  }
  return cleanDictation(c.raw, ctx).text
}

describe('the dictation replay set', () => {
  it('has cases', () => {
    expect(set.cases.length).toBeGreaterThanOrEqual(25)
    expect(new Set(set.cases.map((c) => c.id)).size).toBe(set.cases.length)
  })

  for (const c of set.cases) {
    it(c.id, () => {
      expect(run(c)).toBe(c.want)
    })
  }

  it('scores better than typing what was heard', () => {
    let before = 0
    let after = 0
    for (const c of set.cases) {
      before += wordDistance(c.raw, c.want)
      after += wordDistance(run(c), c.want)
    }
    console.info(`dictation replay: ${set.cases.length} cases, word edits to reach what's wanted: ${before} as heard, ${after} cleaned`)
    expect(after).toBeLessThan(before)
  })
})
