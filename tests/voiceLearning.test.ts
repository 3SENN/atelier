/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { changedRegion, learnedWords, observe, remember, siteHabits, soundsAlike, LEARN_AFTER, type Learned } from '../src/main/voice/learning'
import { cleanDictation } from '../src/main/voice/cleanup'

vi.mock('../src/main/log', () => ({ log: { info: vi.fn(), warn: vi.fn(), debug: vi.fn() }, errorMessage: (e: unknown) => String(e) }))

// MV-17: learning words and habits from corrections made right after dictating.

describe('what a correction shows', () => {
  it('finds the changed part of a field', () => {
    expect(changedRegion('Hi ', 'Hi there Anna.')).toBe('there Anna.')
    expect(changedRegion('a b c', 'a b c')).toBe('')
  })

  it('tells a fixed spelling from a different word', () => {
    expect(soundsAlike('cooper netties', 'Kubernetes')).toBe(true)
    expect(soundsAlike('figma', 'Figma')).toBe(true)
    expect(soundsAlike('jon', 'John')).toBe(true)
    expect(soundsAlike('tuesday', 'Wednesday')).toBe(false)
    expect(soundsAlike('cat', 'dog')).toBe(false)
  })

  it('learns a respelled word', () => {
    const o = observe('We deploy on cooper netties.', '', 'We deploy on Kubernetes.')
    expect(o?.corrections).toEqual([{ from: 'cooper netties', to: 'Kubernetes' }])
  })

  it('keeps no fix longer than the file holds', () => {
    // Three words heard (61 characters) for one long word: the same sounds, but more than a fix keeps.
    const o = observe('We said supercalifragilistic expialidocious antidisestablishmentarian again today.', '', 'We said Supercalifragilisticexpialidociousantidisestablishmentarian again today.')
    expect(o?.corrections).toEqual([])
  })

  it('does not learn a change of mind', () => {
    const o = observe('See you on Tuesday.', '', 'See you on Wednesday.')
    expect(o?.corrections).toEqual([])
  })

  it('ignores a field rewritten from scratch', () => {
    expect(observe('Meet at the office tomorrow.', '', 'Something else entirely here now')).toBeNull()
  })

  it('reads a removed full stop and a small first letter', () => {
    expect(observe('Sounds good.', '', 'sounds good')).toMatchObject({ finalStop: 1, lowerStart: 1 })
    expect(observe('Sounds good.', '', 'Sounds good.')).toMatchObject({ finalStop: -1, lowerStart: -1 })
  })

  it('only looks at the dictation, not what was there before', () => {
    const o = observe('Thanks figma team.', 'Hello. ', 'Hello. Thanks Figma team.')
    expect(o?.corrections).toEqual([{ from: 'figma', to: 'Figma' }])
  })

  it('never learns a changed meaning: a negation put in or taken out', () => {
    expect(observe('I can come.', '', 'I can’t come.')?.corrections).toEqual([])
    expect(observe('I will not be late.', '', 'I will now be late.')?.corrections).toEqual([])
    expect(observe('Ik kom niet morgen.', '', 'Ik kom nu morgen.')?.corrections).toEqual([])
  })

  it('never learns a swap among everyday words, which depends on the sentence', () => {
    expect(observe('Put it in the box.', '', 'Put it on the box.')?.corrections).toEqual([])
    expect(observe('They left there bags.', '', 'They left their bags.')?.corrections).toEqual([])
  })

  it('never learns a capital put on a word that now starts a sentence', () => {
    // "and" became "And" because a sentence starts there, not because of how "and" is spelled.
    expect(observe('and then we go', 'Done ', 'Done. And then we go')?.corrections).toEqual([])
    expect(observe('bread and butter', '', 'Bread and butter')?.corrections).toEqual([])
    expect(observe('We need milk. bread too.', '', 'We need milk. Bread too.')?.corrections).toEqual([])
  })
})

describe('what is kept', () => {
  const empty: Learned = { words: [], sites: {} }
  const fix = { corrections: [{ from: 'cooper netties', to: 'Kubernetes' }], finalStop: 0 as const, lowerStart: 0 as const }

  it(`uses a fix once seen ${LEARN_AFTER} times`, () => {
    const once = remember(empty, fix, null, 1)
    expect(learnedWords(once)).toEqual([])
    const twice = remember(once, fix, null, 2)
    expect(learnedWords(twice)).toEqual([{ from: 'cooper netties', to: 'Kubernetes' }])
  })

  it('takes on a site habit once dictations agree', () => {
    let s = empty
    const off = { corrections: [], finalStop: 1 as const, lowerStart: 0 as const }
    for (let i = 0; i < 2; i++) s = remember(s, off, 'chat.example.com', i)
    expect(siteHabits(s, 'chat.example.com')).toBeNull()
    s = remember(s, off, 'chat.example.com', 3)
    expect(siteHabits(s, 'chat.example.com')).toEqual({ noFinalStop: true, lowerStart: false })
    expect(siteHabits(s, 'mail.example.com')).toBeNull()
    // Keeping the full stop again counts against it.
    s = remember(s, { corrections: [], finalStop: -1, lowerStart: 0 }, 'chat.example.com', 4)
    expect(siteHabits(s, 'chat.example.com')).toBeNull()
  })

  it('cleans the next dictation with what it learned', () => {
    let s = remember(empty, fix, 'chat.example.com', 1)
    s = remember(s, fix, 'chat.example.com', 2)
    expect(cleanDictation('we deploy on cooper netties.', { learned: learnedWords(s) }).text).toBe('We deploy on Kubernetes.')
  })
})

describe('the learned file', () => {
  let dir = ''
  afterEach(() => {
    vi.useRealTimers()
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = ''
  })

  it('reads nothing until asked, writes once after a burst, and forgets', async () => {
    vi.useFakeTimers()
    dir = mkdtempSync(join(tmpdir(), 'atelier-learn-'))
    const { LearnStore } = await import('../src/main/voice/learnStore')
    const store = new LearnStore(dir)
    const file = join(dir, 'voice-learned.json')
    const fix = { corrections: [{ from: 'figma', to: 'Figma' }], finalStop: 0 as const, lowerStart: 0 as const }
    store.add(fix, null)
    store.add(fix, null)
    expect(existsSync(file)).toBe(false)
    vi.advanceTimersByTime(5000)
    expect(JSON.parse(readFileSync(file, 'utf8')).words).toHaveLength(1)
    expect(store.view().words).toEqual([{ from: 'figma', to: 'Figma', seen: 2, waiting: false }])
    expect(store.vocabulary()).toEqual(['Figma'])

    const again = new LearnStore(dir)
    expect(again.words()).toEqual([{ from: 'figma', to: 'Figma' }])

    again.forget({ from: 'figma', to: 'Figma' })
    again.flush()
    expect(existsSync(file)).toBe(false)
  })

  it('lists everything it keeps, what is still being counted too, so all of it can be forgotten', async () => {
    vi.useFakeTimers()
    dir = mkdtempSync(join(tmpdir(), 'atelier-learn-'))
    const { LearnStore } = await import('../src/main/voice/learnStore')
    const store = new LearnStore(dir)
    // A fix seen once, and a site where one dictation kept its full stop: kept in the file, not used.
    store.add({ corrections: [{ from: 'kuber netties', to: 'Kubernetes' }], finalStop: -1, lowerStart: 0 }, 'mail.example.com')
    store.add({ corrections: [{ from: 'figma', to: 'Figma' }], finalStop: 0, lowerStart: 0 }, null)
    store.add({ corrections: [{ from: 'figma', to: 'Figma' }], finalStop: 0, lowerStart: 0 }, null)
    store.flush()
    expect(store.view()).toEqual({
      words: [
        { from: 'figma', to: 'Figma', seen: 2, waiting: false },
        { from: 'kuber netties', to: 'Kubernetes', seen: 1, waiting: true },
      ],
      sites: [{ host: 'mail.example.com', noFinalStop: false, lowerStart: false }],
    })
    store.forget({ host: 'mail.example.com' })
    store.forget({ from: 'kuber netties', to: 'Kubernetes' })
    store.flush()
    expect(JSON.parse(readFileSync(join(dir, 'voice-learned.json'), 'utf8'))).toEqual({ words: [{ from: 'figma', to: 'Figma', seen: 2, learnedAt: expect.any(Number) }], sites: {} })
  })

  it('is deleted by Reset Atelier', async () => {
    vi.useFakeTimers()
    dir = mkdtempSync(join(tmpdir(), 'atelier-learn-'))
    const { LearnStore } = await import('../src/main/voice/learnStore')
    const store = new LearnStore(dir)
    store.add({ corrections: [{ from: 'figma', to: 'Figma' }], finalStop: 0, lowerStart: 0 }, null)
    store.flush()
    const file = join(dir, 'voice-learned.json')
    expect(store.wipe(true)).toEqual([file])
    expect(existsSync(file)).toBe(true)
    expect(store.wipe(false)).toEqual([file])
    expect(existsSync(file)).toBe(false)
    expect(store.words()).toEqual([])
  })

  it('takes what is learned but not yet saved with it on a reset, so no save writes it back', async () => {
    vi.useFakeTimers()
    dir = mkdtempSync(join(tmpdir(), 'atelier-learn-'))
    const { LearnStore } = await import('../src/main/voice/learnStore')
    const store = new LearnStore(dir)
    const file = join(dir, 'voice-learned.json')
    const fix = { corrections: [{ from: 'figma', to: 'Figma' }], finalStop: 0 as const, lowerStart: 0 as const }
    store.add(fix, null)
    store.add(fix, null)
    // Within the save delay: no file yet, but the save is waiting.
    expect(existsSync(file)).toBe(false)
    expect(store.wipe(false)).toEqual([file])
    vi.advanceTimersByTime(10_000)
    store.flush()
    expect(existsSync(file)).toBe(false)
    expect(store.words()).toEqual([])
  })

  it('drops only the entries of the file that don\'t fit, never the rest with them', async () => {
    dir = mkdtempSync(join(tmpdir(), 'atelier-learn-'))
    const { writeFileSync } = await import('node:fs')
    const good = { from: 'figma', to: 'Figma', seen: 20_000, learnedAt: 1 }
    writeFileSync(join(dir, 'voice-learned.json'), JSON.stringify({ words: [good, { from: 'x'.repeat(120), to: 'X', seen: 2, learnedAt: 1 }], sites: {} }))
    const { LearnStore } = await import('../src/main/voice/learnStore')
    expect(new LearnStore(dir).words()).toEqual([{ from: 'figma', to: 'Figma' }])
  })

  it('survives a broken file', async () => {
    dir = mkdtempSync(join(tmpdir(), 'atelier-learn-'))
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(dir, 'voice-learned.json'), '{ not json')
    const { LearnStore } = await import('../src/main/voice/learnStore')
    expect(new LearnStore(dir).view()).toEqual({ words: [], sites: [] })
  })
})
