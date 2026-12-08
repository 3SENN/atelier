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
    expect(store.view().words).toEqual([{ from: 'figma', to: 'Figma', seen: 2 }])
    expect(store.vocabulary()).toEqual(['Figma'])

    const again = new LearnStore(dir)
    expect(again.words()).toEqual([{ from: 'figma', to: 'Figma' }])

    again.forget({ from: 'figma', to: 'Figma' })
    again.flush()
    expect(existsSync(file)).toBe(false)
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

  it('survives a broken file', async () => {
    dir = mkdtempSync(join(tmpdir(), 'atelier-learn-'))
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(dir, 'voice-learned.json'), '{ not json')
    const { LearnStore } = await import('../src/main/voice/learnStore')
    expect(new LearnStore(dir).view()).toEqual({ words: [], sites: [] })
  })
})
