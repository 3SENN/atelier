/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isCommonWord, type LearnedWord, type SiteHabits } from './cleanup'

// Learning from corrections (MV-17), the pure part: what the person changed
// in a dictation right after it was typed, as word fixes ("cooper netties" →
// "Kubernetes", "figma" → "Figma") and site habits (no full stop, a small
// first letter). Only changes that sound like the word that was typed count,
// so rewriting what you meant ("Tuesday" → "Wednesday") is never learned. A
// fix is used once it has been seen twice; a habit once three dictations
// agree. The store (learnStore.ts) keeps the counts.

const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu

export interface Correction {
  /** What was typed, lower case, one to three words. */
  from: string
  /** What the person made of it. */
  to: string
}

export interface Observation {
  corrections: Correction[]
  /** +1: they took the full stop off; -1: they kept it; 0: no full stop was typed. */
  finalStop: -1 | 0 | 1
  /** +1: they made the first letter small; -1: they kept the capital; 0: it didn't start with one. */
  lowerStart: -1 | 0 | 1
}

/** The changed part of a field: `after` without what it shares with `before` at both ends. */
export function changedRegion(before: string, after: string): string {
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  let end = 0
  while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++
  return after.slice(start, after.length - end)
}

/** A rough sound of a word: consonants that sound alike count as one, vowels after the first letter go. */
export function soundKey(text: string): string {
  const s = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z]/g, '')
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/[cq]/g, 'k')
    .replace(/[bp]/g, 'p')
    .replace(/[dt]/g, 't')
    .replace(/[sz]/g, 's')
    .replace(/[vw]/g, 'f')
    .replace(/[gj]/g, 'g')
    .replace(/x/g, 'ks')
  if (!s) return ''
  return (s[0]! + s.slice(1).replace(/[aeiouyh]/g, '')).replace(/(.)\1+/g, '$1')
}

function distance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!
    prev[0] = i
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j]!
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1))
      diag = tmp
    }
  }
  return prev[b.length]!
}

/** Whether `to` sounds like `from`: a fixed spelling, not a different word. */
export function soundsAlike(from: string, to: string): boolean {
  if (from.toLowerCase() === to.toLowerCase()) return true
  const a = soundKey(from)
  const b = soundKey(to)
  if (a.length < 2 || b.length < 2) return false
  return distance(a, b) <= Math.max(1, Math.floor(Math.min(a.length, b.length) / 4))
}

const NEGATION = /^(?:not|no|never|nothing|none|nobody|nowhere|neither|nor|cannot|niet|geen|nooit|niets|niemand|nergens|noch)$|n['’]t$/i

/** How many words say "not" in a stretch. */
function negations(words: readonly string[]): number {
  return words.filter((w) => NEGATION.test(w)).length
}

/** Words with where they sit, for the diff. */
function tokens(text: string): string[] {
  return [...text.matchAll(WORD)].map((m) => m[0])
}

/** The changed stretches between two word lists (longest common subsequence); `at` is where the stretch sits in `b`. */
function diffChunks(a: readonly string[], b: readonly string[]): Array<{ from: string[]; to: string[]; at: number }> {
  const n = a.length
  const m = b.length
  // Dictations are short; a field over this is not worth diffing.
  if (n * m > 40_000) return []
  const eq = (x: string, y: string): boolean => x === y
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = eq(a[i]!, b[j]!) ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!)
  const chunks: Array<{ from: string[]; to: string[]; at: number }> = []
  let i = 0
  let j = 0
  let cur: { from: string[]; to: string[]; at: number } | null = null
  while (i < n || j < m) {
    if (i < n && j < m && eq(a[i]!, b[j]!)) {
      if (cur) chunks.push(cur)
      cur = null
      i++
      j++
    } else if (j < m && (i >= n || lcs[i]![j + 1]! >= lcs[i + 1]![j]!)) {
      cur ??= { from: [], to: [], at: j }
      cur.to.push(b[j++]!)
    } else {
      cur ??= { from: [], to: [], at: j }
      cur.from.push(a[i++]!)
    }
  }
  if (cur) chunks.push(cur)
  return chunks
}

/**
 * What one correction teaches: `typed` is the dictation as it went in,
 * `fieldBefore` the field before it, `fieldAfter` the field once the person
 * was done with it.
 */
export function observe(typed: string, fieldBefore: string, fieldAfter: string): Observation | null {
  const region = changedRegion(fieldBefore, fieldAfter).trim()
  const sent = typed.trim()
  if (!region || !sent) return null
  const a = tokens(sent)
  const b = tokens(region)
  // Most of the dictation must still be there; otherwise they wrote something else.
  const kept = a.filter((w) => b.includes(w)).length
  if (a.length === 0 || kept / a.length < 0.5) return null
  // Where each word of the region starts, to see whether a changed word opens a sentence.
  const starts = [...region.matchAll(WORD)].map((m) => m.index ?? 0)
  const corrections: Correction[] = []
  for (const c of diffChunks(a, b)) {
    if (c.from.length < 1 || c.from.length > 3 || c.to.length < 1 || c.to.length > 3) continue
    const from = c.from.join(' ')
    const to = c.to.join(' ')
    // What the file keeps is short (learnStore.ts reads up to 80 characters a side).
    if (from === to || from.length > 60 || to.length > 60 || !/\p{L}/u.test(to)) continue
    if (!soundsAlike(from, to)) continue
    // A changed meaning is never a spelling: a negation put in or taken out ("can" → "can't", "not" → "now")…
    if (negations(c.from) !== negations(c.to)) continue
    // …nor a swap among everyday words ("in" → "on", "there" → "their"), which depends on the sentence.
    if (c.from.every(isCommonWord)) continue
    // A capital put on a word that now starts a sentence is grammar, not how the word is spelled.
    if (from.toLowerCase() === to.toLowerCase() && (c.at === 0 || /[.!?…]\s*$/.test(region.slice(0, starts[c.at] ?? 0)))) continue
    corrections.push({ from: from.toLowerCase(), to })
  }
  const endedWithStop = /\.$/.test(sent)
  const finalStop: Observation['finalStop'] = endedWithStop ? (/\.$/.test(region) ? -1 : region.endsWith(sent.slice(-12, -1).trim()) || tokens(region).at(-1) === a.at(-1) ? 1 : 0) : 0
  const first = a[0] ?? ''
  const regionFirst = b[0] ?? ''
  const lowerStart: Observation['lowerStart'] = /^\p{Lu}\p{Ll}/u.test(first) ? (regionFirst === first ? -1 : regionFirst === first.toLowerCase() ? 1 : 0) : 0
  return { corrections, finalStop, lowerStart }
}

// ── what is kept ──

export interface LearnedEntry extends Correction {
  /** Times this fix was seen. */
  seen: number
  /** When it reached two and is used; null while it waits. */
  learnedAt: number | null
}

export interface HabitVotes {
  stop: number
  lower: number
}

export interface Learned {
  words: LearnedEntry[]
  sites: Record<string, HabitVotes>
}

export const LEARNED_MAX_WORDS = 500
export const LEARNED_MAX_SITES = 200
/** A fix is used once seen this many times. */
export const LEARN_AFTER = 2
/** A habit holds once dictations agree this many times more than they disagree. */
export const HABIT_AFTER = 3

/** Adds what one correction taught; `host` is the site's host (never the address). */
export function remember(state: Learned, o: Observation, host: string | null, now: number): Learned {
  const words = [...state.words]
  for (const c of o.corrections) {
    const i = words.findIndex((w) => w.from === c.from && w.to === c.to)
    if (i >= 0) {
      const w = words[i]!
      const seen = w.seen + 1
      words[i] = { ...w, seen, learnedAt: w.learnedAt ?? (seen >= LEARN_AFTER ? now : null) }
    } else {
      words.push({ ...c, seen: 1, learnedAt: LEARN_AFTER <= 1 ? now : null })
    }
  }
  // The oldest waiting fixes go first when it's full; learned ones stay longest.
  while (words.length > LEARNED_MAX_WORDS) {
    const waiting = words.findIndex((w) => w.learnedAt === null)
    words.splice(waiting >= 0 ? waiting : 0, 1)
  }
  const sites = { ...state.sites }
  if (host && (o.finalStop !== 0 || o.lowerStart !== 0)) {
    const v = sites[host] ?? { stop: 0, lower: 0 }
    const clamp = (n: number): number => Math.max(-5, Math.min(5, n))
    sites[host] = { stop: clamp(v.stop + o.finalStop), lower: clamp(v.lower + o.lowerStart) }
    const hosts = Object.keys(sites)
    if (hosts.length > LEARNED_MAX_SITES) delete sites[hosts[0]!]
  }
  return { words, sites }
}

/** The fixes in use, for the clean-up and the recognizer's word hints. */
export function learnedWords(state: Learned): LearnedWord[] {
  return state.words.filter((w) => w.learnedAt !== null).map((w) => ({ from: w.from, to: w.to }))
}

/** A site's habits, once they hold. */
export function siteHabits(state: Learned, host: string | null): SiteHabits | null {
  const v = host ? state.sites[host] : undefined
  if (!v) return null
  const habits = { noFinalStop: v.stop >= HABIT_AFTER, lowerStart: v.lower >= HABIT_AFTER }
  return habits.noFinalStop || habits.lowerStart ? habits : null
}
