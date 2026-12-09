/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest'
import { flattenGroups, type OmniboxCompletion, type OmniboxGroup, type OmniboxRow } from '@shared/omnibox'
import { acceptSuggestion, askFirst, askHinted, commitInput, composingKey, enterAction, ghostRest, hintQuery, suggestionFor, type AskHint } from '../src/renderer/src/overlay/surfaces/address/enter'

// DC-14: the address bar's Ask row follows the decision model. A sure "ask"
// for the text in the field puts the Ask row first and Enter asks; a stale
// hint, a "search", an inline completion or a private window change nothing.

const row = (group: string, id: string, action: OmniboxRow['action']): OmniboxRow => ({ id, group, title: id, action })
const text = 'plan a weekend in porto'
const groups: OmniboxGroup[] = [
  { group: 'typed', rows: [row('typed', 'typed:search', { kind: 'navigate', url: 'https://search.example/?q=plan' })] },
  { group: 'top', rows: [row('top', 'top:porto', { kind: 'navigate', url: 'https://porto.example/' })] },
  { group: 'ask', rows: [row('ask', 'ask', { kind: 'ask', text })] },
  { group: 'suggest', rows: [row('suggest', 'suggest:porto', { kind: 'navigate', url: 'https://search.example/?q=porto' })] },
]
const ask: AskHint = { text, kind: 'ask' }

describe('the Ask row first (DC-14)', () => {
  it('moves the Ask group to the top and keeps the rest in main’s order', () => {
    expect(askFirst(groups).map((g) => g.group)).toEqual(['ask', 'typed', 'top', 'suggest'])
    expect(groups.map((g) => g.group)).toEqual(['typed', 'top', 'ask', 'suggest'])
  })

  it('leaves the order alone without an Ask row, or with it already first', () => {
    const noAsk = groups.filter((g) => g.group !== 'ask')
    expect(askFirst(noAsk)).toEqual(noAsk)
    expect(askFirst(askFirst(groups))).toEqual(askFirst(groups))
    expect(askFirst([])).toEqual([])
  })

  it('makes Enter with no row picked ask the companion, and leaves a picked row to the caller', () => {
    const rows = flattenGroups(askFirst(groups))
    expect(enterAction({ value: text, typed: text, completion: null, rowsFor: text, rows })).toEqual({ kind: 'ask', text })
    // Arrows walk the order on screen: ↓ once is the Ask row, ↓ twice the search.
    expect(rows[0]?.id).toBe('ask')
    expect(rows[1]?.id).toBe('typed:search')
    expect(enterAction({ value: text, typed: text, completion: null, rowsFor: text, rows: flattenGroups(groups) })).toEqual({ kind: 'navigate', url: 'https://search.example/?q=plan' })
  })
})

describe('when the hint stands (DC-14)', () => {
  it('stands only for an "ask" about exactly what is typed now', () => {
    expect(askHinted(ask, text)).toBe(true)
    expect(askHinted(ask, `${text} `)).toBe(true)
    expect(askHinted(null, text)).toBe(false)
    expect(askHinted({ text, kind: 'search' }, text)).toBe(false)
    // Typed on after the pause: the hint is for older text and is dropped.
    expect(askHinted(ask, `${text} in may`)).toBe(false)
    expect(askHinted(ask, 'plan a weekend')).toBe(false)
  })
})

describe('a suggested address waits for Tab (SH-35b)', () => {
  const inline: OmniboxCompletion = { input: 'weather', text: 'weather.com', url: 'https://weather.com/', typo: false }

  it('suggests only for exactly what is typed now', () => {
    expect(suggestionFor(inline, 'weather')).toBe(inline)
    expect(suggestionFor(inline, ' weather ')).toBe(inline)
    expect(suggestionFor(inline, 'weath')).toBeNull()
    expect(suggestionFor(inline, 'weather.com')).toBeNull()
    expect(suggestionFor(null, 'weather')).toBeNull()
  })

  it('draws the rest in grey after the typed text, never for a typo or after a space', () => {
    expect(ghostRest(inline, 'weather')).toBe('.com')
    expect(ghostRest({ ...inline, input: 'Weather' }, 'Weather')).toBe('.com')
    expect(ghostRest(inline, 'weather ')).toBe('')
    expect(ghostRest({ ...inline, typo: true }, 'weather')).toBe('')
  })

  it('fills in on Tab, keeping your casing, and Enter then opens its address', () => {
    const filled = acceptSuggestion({ ...inline, input: 'Weather' }, 'Weather')
    expect(filled).toEqual({ input: 'Weather', text: 'Weather.com', url: 'https://weather.com/', typo: false })
    expect(enterAction({ value: filled.text, typed: filled.text, completion: filled, rowsFor: null, rows: [] })).toEqual({ kind: 'navigate', url: 'https://weather.com/' })
    // Once filled in, the suggestion and its hint are gone.
    expect(suggestionFor(filled, filled.text)).toBeNull()
    expect(ghostRest(filled, filled.text)).toBe('')
    const typo = { input: 'githbu', text: 'github.com', url: 'https://github.com/', typo: true }
    expect(acceptSuggestion(typo, 'githbu').text).toBe('github.com')
  })

  it('remembers the pick for what you typed, not for the address Tab filled in', () => {
    // "weath", Tab, Enter: the next "weath" should suggest weather.com again.
    const filled = acceptSuggestion({ ...inline, input: 'weath' }, 'weath')
    expect(commitInput({ value: filled.text, typed: filled.text, completion: filled })).toBe('weath')
    // A typo filled in is remembered for the typo.
    const typo = acceptSuggestion({ input: 'githbu', text: 'github.com', url: 'https://github.com/', typo: true }, 'githbu')
    expect(commitInput({ value: typo.text, typed: typo.text, completion: typo })).toBe('githbu')
    // Typed on after Tab, or never filled in: what is typed.
    expect(commitInput({ value: 'weather.com/radar', typed: 'weather.com/radar', completion: filled })).toBe('weather.com/radar')
    expect(commitInput({ value: 'weath', typed: 'weath', completion: inline })).toBe('weath')
    expect(commitInput({ value: 'weather.com', typed: 'weather.com', completion: null })).toBe('weather.com')
  })

  it('leaves keys to an input method that is composing', () => {
    expect(composingKey({ isComposing: true, keyCode: 9 })).toBe(true)
    expect(composingKey({ isComposing: false, keyCode: 229 })).toBe(true)
    expect(composingKey({ isComposing: false, keyCode: 9 })).toBe(false)
    expect(composingKey({ isComposing: false, keyCode: 13 })).toBe(false)
  })

  it('leaves Enter on what you typed while the suggestion only shows', () => {
    const rows = [{ id: 'typed:weather', group: 'typed', title: 'weather', action: { kind: 'navigate', url: 'https://search.example/?q=weather' } } as OmniboxRow]
    expect(enterAction({ value: 'weather', typed: 'weather', completion: inline, rowsFor: 'weather', rows })).toEqual({ kind: 'navigate', url: 'https://search.example/?q=weather' })
    // A sure "ask" stands beside a suggestion: the address isn't in the field until Tab.
    expect(askHinted({ text: 'weather', kind: 'ask' }, 'weather')).toBe(true)
  })
})

describe('what is asked about (DC-14)', () => {
  it('asks about plain text, trimmed', () => {
    expect(hintQuery('  how tall is the eiffel tower ', false)).toBe('how tall is the eiffel tower')
  })

  it('never asks in a private window, for an address, or for under three characters', () => {
    expect(hintQuery(text, true)).toBeNull()
    expect(hintQuery('example.com', false)).toBeNull()
    expect(hintQuery('https://example.com/a?b=1', false)).toBeNull()
    expect(hintQuery('localhost:3000', false)).toBeNull()
    expect(hintQuery('hi', false)).toBeNull()
    expect(hintQuery('   ', false)).toBeNull()
  })
})
