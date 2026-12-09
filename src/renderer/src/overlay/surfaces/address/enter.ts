/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { OMNIBOX_GROUPS, type OmniboxAction, type OmniboxCompletion, type OmniboxGroup, type OmniboxRow } from '@shared/omnibox'
import { looksLikeAddress } from '@shared/url'

// What Enter runs in the command bar, kept apart from the component
// so the rules are tested on their own.

export interface EnterState {
  /** The field's text (a suggestion included once Tab filled it in). */
  value: string
  /** What was typed, or the suggestion Tab filled in. */
  typed: string
  completion: OmniboxCompletion | null
  /** The text the shown rows answer, or null when none have arrived. */
  rowsFor: string | null
  rows: readonly OmniboxRow[]
}

/**
 * The action for Enter with no row picked: a suggestion once Tab filled it in,
 * else the top row when it answers what is typed now. Null means the
 * rows are missing or stale (Enter came faster than they did), and the caller
 * asks main for fresh rows for the text instead.
 */
export function enterAction(state: EnterState): OmniboxAction | null {
  const { completion, value } = state
  if (completion && !completion.typo && value === completion.text) return { kind: 'navigate', url: completion.url }
  if (state.rowsFor === null || state.rowsFor !== state.typed) return null
  return state.rows[0]?.action ?? null
}

/** Where Enter (or a click) opens: ⌘ or Ctrl in a new tab behind, ⌥ in a new tab in front, else here. */
export function enterOptions(keys: { metaKey: boolean; ctrlKey: boolean; altKey: boolean }): { background?: true; newTab?: true } {
  if (keys.metaKey || keys.ctrlKey) return { background: true }
  if (keys.altKey) return { newTab: true }
  return {}
}

// ── DC-14: the Ask row follows a decision model ──
// After a pause in typing, the bar asks the new tab's search-or-ask question
// (DC-12). A sure "ask" for the text still in the field puts the Ask row
// first, so Enter with no row picked asks the companion; anything else
// leaves main's order alone.

/** What the decision model made of the typed text (the rule's "search" when it is off or unsure). */
export interface AskHint {
  text: string
  kind: 'search' | 'ask'
}

/** The text to ask about after a pause, or null: never in a private window, for an address, or under three characters (the question needs more). */
export function hintQuery(typed: string, isPrivate: boolean): string | null {
  const text = typed.trim()
  if (isPrivate || text.length < 3 || looksLikeAddress(text)) return null
  return text
}

// ── SH-35b: a suggested address waits for Tab ──
// The completion is never written into the field. It shows as grey text after
// what you typed (or, for a typo, as a hint beside the field), and only Tab
// (or → at the end of the field) fills it in. Enter without it runs what you typed.

/** The suggestion for exactly what is typed now, or null (none, an older one, or nothing left to add). */
export function suggestionFor(completion: OmniboxCompletion | null, typed: string): OmniboxCompletion | null {
  const text = typed.trim()
  if (!completion || completion.input !== text) return null
  if (completion.text.toLowerCase() === text.toLowerCase()) return null
  return completion
}

/** The grey rest drawn after the typed text: only when the suggestion goes on from it (a typo hint has none). */
export function ghostRest(completion: OmniboxCompletion | null, typed: string): string {
  const s = suggestionFor(completion, typed)
  if (!s || s.typo || typed !== typed.trimEnd()) return ''
  const text = typed.trim()
  if (!s.text.toLowerCase().startsWith(text.toLowerCase())) return ''
  return s.text.slice(text.length)
}

/**
 * What Tab writes into the field: what was typed plus the rest (your casing
 * kept), or the corrected address for a typo. `input` stays what you typed,
 * so the address you went to is remembered for that (commitInput).
 */
export function acceptSuggestion(completion: OmniboxCompletion, typed: string): OmniboxCompletion {
  const text = typed.trim()
  const full = completion.typo || !completion.text.toLowerCase().startsWith(text.toLowerCase()) ? completion.text : text + completion.text.slice(text.length)
  return { input: text, text: full, url: completion.url, typo: false }
}

/**
 * The text a commit counts as typed, for "picked for this same query"
 * (SH-35): what you typed before Tab filled a suggestion in, else what is
 * typed. So "goo", Tab, Enter keeps suggesting the same address for "goo".
 */
export function commitInput(state: Pick<EnterState, 'value' | 'typed' | 'completion'>): string {
  const { completion, value } = state
  return completion && !completion.typo && value === completion.text && completion.input !== completion.text ? completion.input : state.typed
}

/**
 * A key the input method (IME) is using while it composes text, as for
 * Chinese, Japanese or Korean: Enter, Tab and the arrows then confirm or move
 * within the composition, so the field leaves them alone. Chromium marks them
 * isComposing; keyCode 229 covers the key that ends a composition.
 */
export function composingKey(e: { isComposing: boolean; keyCode: number }): boolean {
  return e.isComposing || e.keyCode === 229
}

/** The hint stands: an "ask" for exactly what is typed now. A suggested address doesn't change it: it isn't in the field until Tab. */
export function askHinted(hint: AskHint | null, typed: string): boolean {
  return hint !== null && hint.kind === 'ask' && hint.text === typed.trim()
}

/** The Ask group first and the rest in main's order; a copy as it was when there is no Ask row. */
export function askFirst<G extends OmniboxGroup>(groups: readonly G[]): G[] {
  const at = groups.findIndex((g) => g.group === OMNIBOX_GROUPS.ask)
  if (at <= 0) return [...groups]
  return [groups[at] as G, ...groups.slice(0, at), ...groups.slice(at + 1)]
}
