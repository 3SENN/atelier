/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Text for the Atelier voice: what Kyutai's Pocket TTS does to a prompt (prepare_text_prompt in text_chunking.py),
// and the split into the short pieces it reads one at a time. The model is trained on single sentences of up to
// about 50 tokens; longer ones skip words. Unlike Kyutai's split, which works on the prepared text, this one keeps
// where each piece is in the text it was given, so the reader can mark the word being read.

/** A language's text settings, from its config.json. */
export interface TextConfig {
  pad_short: boolean
  remove_semicolons: boolean
  terminal_punctuation: boolean
  capitalize: boolean
  replace: Record<string, string>
}

const TERMINAL = '.!?…'
const WEAK = ',;:-–—'
const CLOSERS = '"\'”’)]»'

const splitWords = (text: string): string[] => text.split(/\s+/).filter(Boolean)

/**
 * The text as the model reads it, and how many frames to keep after it says it is done (more for a few words, whose
 * end it calls early); null when nothing is left to say.
 */
export function prepareText(raw: string, config: TextConfig): { text: string; framesAfterEos: number } | null {
  let text = raw.trim()
  if (Object.keys(config.replace).length) {
    text = splitWords(Array.from(text, (c) => config.replace[c] ?? c).join('')).join(' ')
    // A deleted quote leaves '"Hi?", she said' as 'Hi?, she said': keep the sentence mark only.
    text = text.replace(/([.!?…])\s*[,;:]/g, '$1')
  }
  text = text.replace(/[\r\n]/g, ' ').replace(/ {2}/g, ' ')
  if (!/[\p{L}\p{N}]/u.test(text)) return null
  if (config.remove_semicolons) text = text.replaceAll(';', ',')
  const framesAfterEos = splitWords(text).length <= 4 ? 3 : 1
  if (config.capitalize) {
    const first = String.fromCodePoint(text.codePointAt(0) ?? 32)
    text = first.toUpperCase() + text.slice(first.length)
  }
  if (config.terminal_punctuation) text = terminalPunctuation(text)
  if (config.pad_short && splitWords(text).length < 5) text = ' '.repeat(8) + text
  return { text, framesAfterEos }
}

/** Ends the text with a sentence mark: the model reads a last word without one badly (Kyutai's _ensure_terminal_punctuation). */
function terminalPunctuation(text: string): string {
  let end = text.length
  while (end > 0 && (CLOSERS + ' ').includes(text[end - 1] ?? '')) end--
  const core = text.slice(0, end)
  const closers = text.slice(end).trim()
  if (!core || TERMINAL.includes(core[core.length - 1] ?? '')) return text
  if (WEAK.includes(core[core.length - 1] ?? '')) {
    let cut = core.length
    while (cut > 0 && (WEAK + ' ').includes(core[cut - 1] ?? '')) cut--
    return `${core.slice(0, cut)}.${closers}`
  }
  return `${text}.`
}

/** A piece of the text the model reads at once: [start, end) in the text it came from. */
export interface TextPiece {
  start: number
  end: number
}

/** The most tokens in one piece (Kyutai's MAX_TOKEN_PER_CHUNK). */
export const PIECE_TOKENS = 50

/**
 * The text in pieces of at most `max` tokens (by `count`, which counts a stretch of text): sentences, joined while
 * they fit; a longer sentence at its commas, semicolons and colons; a clause still too long at spaces. Pieces with
 * nothing to say (only marks) are left out.
 */
export function splitText(text: string, count: (text: string) => number, max = PIECE_TOKENS): TextPiece[] {
  const sized: Array<TextPiece & { tokens: number }> = []
  for (const sentence of spans(text, /[.!?…]+["'”’)\]»]*(?=\s)|\n/g)) {
    const tokens = count(text.slice(sentence.start, sentence.end))
    if (tokens <= max) {
      sized.push({ ...sentence, tokens })
      continue
    }
    for (const clause of spans(text, /[,;:](?=\s)/g, sentence)) {
      const n = count(text.slice(clause.start, clause.end))
      if (n <= max) sized.push({ ...clause, tokens: n })
      else sized.push(...byWords(text, clause, count, max))
    }
  }
  const pieces: Array<TextPiece & { tokens: number }> = []
  for (const s of sized) {
    if (!/[\p{L}\p{N}]/u.test(text.slice(s.start, s.end))) continue
    const last = pieces[pieces.length - 1]
    // Only sentences on one line join: a new line is a heading, a list item or a new paragraph.
    if (last && last.tokens + s.tokens <= max && !text.slice(last.end, s.start).includes('\n')) {
      last.end = s.end
      last.tokens += s.tokens
    } else pieces.push({ ...s })
  }
  return pieces.map(({ start, end }) => ({ start, end }))
}

/** The stretches of `within` between the ends of `boundary`'s matches, trimmed of spaces, empty ones left out. */
function spans(text: string, boundary: RegExp, within: TextPiece = { start: 0, end: text.length }): TextPiece[] {
  const slice = text.slice(within.start, within.end)
  const cuts = [0, ...Array.from(slice.matchAll(boundary), (m) => (m.index ?? 0) + m[0].length), slice.length]
  const out: TextPiece[] = []
  for (let i = 0; i + 1 < cuts.length; i++) {
    let a = cuts[i] ?? 0
    let b = cuts[i + 1] ?? 0
    while (a < b && /\s/.test(slice[a] ?? '')) a++
    while (b > a && /\s/.test(slice[b - 1] ?? '')) b--
    if (b > a) out.push({ start: within.start + a, end: within.start + b })
  }
  return out
}

/** A clause cut at spaces into pieces of at most `max` tokens (a single longer word stays whole). */
function byWords(text: string, clause: TextPiece, count: (text: string) => number, max: number): Array<TextPiece & { tokens: number }> {
  const out: Array<TextPiece & { tokens: number }> = []
  for (const m of text.slice(clause.start, clause.end).matchAll(/\S+/g)) {
    const start = clause.start + (m.index ?? 0)
    const end = start + m[0].length
    const tokens = count(m[0])
    const last = out[out.length - 1]
    if (last && last.tokens + tokens <= max) {
      last.end = end
      last.tokens += tokens
    } else out.push({ start, end, tokens })
  }
  return out
}
