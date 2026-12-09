/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, expect, it } from 'vitest'
import type { FieldAttributes } from '../src/shared/fields'
import { checkRewrite, fieldShape, micHint, numbersIn, REWRITE_BUDGET_MS, REWRITE_FIELD_MAX, rewriteBudget, rewritePrompt } from '../src/main/voice/router'
import { reduceHud, idleHud } from '../src/main/voice/hud'

// MV-15 (the rewrite guard and budget, the field's shape) and MV-18 (what the
// levels say when nothing was heard).

const attrs = (over: Partial<FieldAttributes> = {}): FieldAttributes => ({ tag: 'input', type: 'text', autocomplete: '', name: '', id: '', placeholder: '', label: '', inputMode: '', maxLength: null, ...over })

describe('the rewrite guard', () => {
  it('lets an honest edit through', () => {
    const r = checkRewrite('We should meet on Tuesday at 3 to discuss the budget for next year.', 'make this shorter', 'Meet Tuesday at 3 about next year’s budget.')
    expect(r).toEqual({ ok: true, text: 'Meet Tuesday at 3 about next year’s budget.', append: false })
  })

  it('never replaces a field longer than the rewrite saw, and still tells dictation from an edit', () => {
    const long = 'Notes from the meeting. '.repeat(400)
    expect(long.length).toBeGreaterThan(REWRITE_FIELD_MAX)
    const seen = long.slice(0, REWRITE_FIELD_MAX)
    expect(rewritePrompt(long, 'make this shorter').prompt).toContain(seen)
    expect(rewritePrompt(long, 'make this shorter').prompt).not.toContain(long)
    // An edit of what it saw would cut off the rest of the field.
    expect(checkRewrite(long, 'make this shorter', 'Notes from the meeting.')).toEqual({ ok: false, reason: 'field-too-long', append: false })
    // What it saw with words added is dictation: typed at the caret, the field left as it is.
    expect(checkRewrite(long, 'see you then', `${seen} See you then.`)).toEqual({ ok: false, reason: 'field-too-long', append: true })
    // The page's field can be longer than the 20,000 characters read from it.
    const read = 'a'.repeat(4000)
    expect(checkRewrite(read, 'fix this', 'A'.repeat(4000), 25_000)).toMatchObject({ ok: false, reason: 'field-too-long' })
    expect(checkRewrite(read, 'fix this', 'A'.repeat(4000), 4000)).toMatchObject({ ok: true })
  })

  it('takes off quotes and code fences around the reply', () => {
    expect(checkRewrite('', 'hello there', '"Hello there."')).toMatchObject({ ok: true, text: 'Hello there.' })
    expect(checkRewrite('', 'hello there', '```\nHello there.\n```')).toMatchObject({ ok: true, text: 'Hello there.' })
    // Quotes that belong to the text stay: inner quotes, or a field that starts with one.
    expect(checkRewrite('"Hi"', 'add said bye', '"Hi" said "bye"')).toMatchObject({ ok: true, text: '"Hi" said "bye"' })
    expect(checkRewrite('"To be or not', 'finish the quote', '"To be or not to be"')).toMatchObject({ ok: true, text: '"To be or not to be"' })
  })

  it('refuses a reply that talks like an assistant', () => {
    expect(checkRewrite('', 'see you tomorrow', 'Sure! Here is the text: See you tomorrow.')).toMatchObject({ ok: false, reason: 'preamble' })
    expect(checkRewrite('', 'tot morgen', 'Natuurlijk, hier is het: Tot morgen.')).toMatchObject({ ok: false, reason: 'preamble' })
  })

  it('allows a reply that starts with "okay" when that was said', () => {
    expect(checkRewrite('', 'okay see you then', 'Okay, see you then.')).toMatchObject({ ok: true })
  })

  it('refuses an empty reply', () => {
    expect(checkRewrite('Hi', 'add thanks', '   ')).toMatchObject({ ok: false, reason: 'empty' })
  })

  it('refuses a link or address nobody said', () => {
    expect(checkRewrite('', 'send it to anna', 'Send it to anna@example.com.')).toMatchObject({ ok: false, reason: 'invented-link' })
    expect(checkRewrite('', 'details on our site', 'Details on our site: https://example.com/pricing')).toMatchObject({ ok: false, reason: 'invented-link' })
  })

  it('accepts an address that was spoken out', () => {
    expect(checkRewrite('', 'mail anna at gmail dot com', 'Mail anna@gmail.com.')).toMatchObject({ ok: true })
    expect(checkRewrite('Write to anna@gmail.com', 'make it polite', 'Please write to anna@gmail.com.')).toMatchObject({ ok: true })
  })

  it('refuses a number nobody said, in digits or words', () => {
    expect(checkRewrite('', 'we need more chairs', 'We need 12 more chairs.')).toMatchObject({ ok: false, reason: 'invented-number' })
    expect(checkRewrite('', 'we need twenty five chairs', 'We need 25 chairs.')).toMatchObject({ ok: true })
    expect(checkRewrite('', 'meet at three thirty', 'Meet at 3:30.')).toMatchObject({ ok: true })
    expect(checkRewrite('', 'we hebben vier stoelen nodig', 'We hebben 4 stoelen nodig.')).toMatchObject({ ok: true })
  })

  it('refuses dictation that lost a "not"', () => {
    const r = checkRewrite('Notes:', "I can't make it on Friday", 'Notes: I can make it on Friday.')
    expect(r).toMatchObject({ ok: false, reason: 'dropped-negation', append: true })
    expect(checkRewrite('', 'ik kom niet vrijdag', 'Ik kom vrijdag.')).toMatchObject({ ok: false, reason: 'dropped-negation' })
  })

  it('refuses dictation with a name nobody said', () => {
    expect(checkRewrite('', 'thanks for the help', 'Thanks for the help, Sarah.')).toMatchObject({ ok: false, reason: 'invented-name', append: true })
  })

  it('lets a sentence start with a capital', () => {
    expect(checkRewrite('', 'thanks. see you soon', 'Thanks. See you soon.')).toMatchObject({ ok: true })
  })

  it('says whether the reply only adds to the field', () => {
    expect(checkRewrite('Dear team,', 'thanks for today', 'Dear team, thanks for today.')).toMatchObject({ ok: true, append: true })
    expect(checkRewrite('Dear team,', 'make it formal', 'Dear colleagues,')).toMatchObject({ ok: true, append: false })
  })

  it('reads numbers in words', () => {
    const n = numbersIn('twenty five people and drie stoelen, 3.5 hours')
    for (const v of ['25', '20', '5', '3', '3.5']) expect(n.has(v)).toBe(true)
  })
})

describe('the rewrite budget', () => {
  it('grows with the field, up to half a minute', () => {
    expect(rewriteBudget(0)).toBe(REWRITE_BUDGET_MS)
    expect(rewriteBudget(1000)).toBe(REWRITE_BUDGET_MS + 2000)
    expect(rewriteBudget(1_000_000)).toBe(30_000)
  })
})

describe('the field’s shape', () => {
  it('keeps text areas and editors to many lines', () => {
    expect(fieldShape({ rich: true, attrs: null })).toEqual({ singleLine: false, noFinalStop: false })
    expect(fieldShape({ rich: false, attrs: attrs({ tag: 'textarea' }) })).toEqual({ singleLine: false, noFinalStop: false })
    expect(fieldShape(null)).toEqual({ singleLine: false, noFinalStop: false })
  })

  it('puts no full stop in a search, subject or address line', () => {
    expect(fieldShape({ rich: false, attrs: attrs({ type: 'search' }) })).toEqual({ singleLine: true, noFinalStop: true })
    expect(fieldShape({ rich: false, attrs: attrs({ name: 'q' }) })).toEqual({ singleLine: true, noFinalStop: true })
    expect(fieldShape({ rich: false, attrs: attrs({ placeholder: 'Subject' }) })).toEqual({ singleLine: true, noFinalStop: true })
    expect(fieldShape({ rich: false, attrs: attrs({ label: 'Onderwerp' }) })).toEqual({ singleLine: true, noFinalStop: true })
  })

  it('keeps the full stop in other one-line fields', () => {
    expect(fieldShape({ rich: false, attrs: attrs({ placeholder: 'Write a message' }) })).toEqual({ singleLine: true, noFinalStop: false })
    // A hint word inside a sentence doesn't make it a line.
    expect(fieldShape({ rich: false, attrs: attrs({ placeholder: 'Add a comment to this post' }) })).toEqual({ singleLine: true, noFinalStop: false })
    expect(fieldShape({ rich: false, attrs: attrs({ label: 'Tell us what you want to find out' }) })).toEqual({ singleLine: true, noFinalStop: false })
    expect(fieldShape({ rich: false, attrs: attrs({ id: 'comment-to-post', name: 'quantity' }) })).toEqual({ singleLine: true, noFinalStop: false })
  })

  it('reads a line from a short label or the first word of an attribute', () => {
    for (const a of [{ placeholder: 'Search mail' }, { label: 'To' }, { placeholder: 'Title of your post' }, { label: 'Your name' }, { id: 'search-input' }, { autocomplete: 'address-line1' }, { name: 'to' }]) {
      expect(fieldShape({ rich: false, attrs: attrs(a) }), JSON.stringify(a)).toEqual({ singleLine: true, noFinalStop: true })
    }
  })
})

describe('the microphone hint', () => {
  const samples = (n: number, rms: number, peak: number): Array<{ rms: number; peak: number }> => Array.from({ length: n }, () => ({ rms, peak }))

  it('needs a few samples', () => {
    expect(micHint(samples(3, 0, 0))).toBeNull()
  })

  it('names a microphone that sent silence', () => {
    expect(micHint(samples(20, 0, 0.001))).toBe('mic-silent')
  })

  it('names a microphone that clips', () => {
    expect(micHint([...samples(10, 0.3, 1), ...samples(10, 0.1, 0.4)])).toBe('too-loud')
  })

  it('names a noisy room', () => {
    expect(micHint(samples(30, 0.08, 0.3))).toBe('noisy')
  })

  it('says nothing about an ordinary quiet room', () => {
    expect(micHint([...samples(20, 0.005, 0.02), ...samples(5, 0.06, 0.3)])).toBeNull()
  })

  it('reaches the HUD as the error’s hint', () => {
    const listening = reduceHud(idleHud(), { type: 'start', target: 'field', readAloud: false, sounds: false, chord: 'alt+space', voiceName: null })
    const p = reduceHud(listening, { type: 'error', code: 'no-speech', hint: 'mic-silent' })
    expect(p.error).toEqual({ code: 'no-speech', hint: 'mic-silent' })
    expect(reduceHud(listening, { type: 'error', code: 'no-speech' }).error).toEqual({ code: 'no-speech' })
  })
})
