/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The voice models' tokenizer: SentencePiece's unigram model with byte fallback, read from the tokenizer.json each
// language ships with. @huggingface/tokenizers (the decision models') has no byte fallback for unigram models, so a
// character missing from the vocabulary (every digit in the Dutch one, most accents and symbols) would become
// <unk>. Here it is spelled out as its UTF-8 bytes, as SentencePiece does, which is what the model was trained on.
// tests/ttsTokenizer.test.ts checks this against Kyutai's own tokenizers.

export interface TokenizerJson {
  model?: { type?: string; unk_id?: number | null; byte_fallback?: boolean; vocab?: unknown }
  added_tokens?: Array<{ content?: string; special?: boolean }>
}

/** SentencePiece's space, which starts every word. */
const SPACE = '▁'
/** How much less likely than the rarest piece an unknown character is (SentencePiece's kUnkPenalty). */
const UNK_PENALTY = 10
const BYTE = /^<0x([0-9A-F]{2})>$/

export class VoiceTokenizer {
  readonly #ids = new Map<string, number>()
  readonly #scores: number[] = []
  readonly #pieces: string[] = []
  /** The id of each byte's piece (<0x41>), -1 where there is none. */
  readonly #bytes = new Array<number>(256).fill(-1)
  readonly #unk: number
  readonly #unkScore: number
  /** The longest piece, in characters. */
  #longest = 1

  constructor(json: TokenizerJson) {
    const model = json.model
    if (model?.type !== 'Unigram' || !Array.isArray(model.vocab)) throw new Error('The voice tokenizer is not a unigram model')
    const special = new Set((json.added_tokens ?? []).filter((t) => t.special).map((t) => t.content))
    let min = Infinity
    model.vocab.forEach((entry: unknown, id: number) => {
      if (!Array.isArray(entry) || typeof entry[0] !== 'string' || typeof entry[1] !== 'number') throw new Error('The voice tokenizer has a malformed piece')
      const [piece, score] = entry as [string, number]
      this.#pieces.push(piece)
      this.#scores.push(score)
      min = Math.min(min, score)
      const byte = BYTE.exec(piece)
      // Byte pieces and control pieces are never matched against text, as in SentencePiece.
      if (byte?.[1]) this.#bytes[parseInt(byte[1], 16)] = id
      else if (!special.has(piece) && !this.#ids.has(piece)) {
        this.#ids.set(piece, id)
        this.#longest = Math.max(this.#longest, [...piece].length)
      }
    })
    this.#unk = model.unk_id ?? 0
    this.#unkScore = min - UNK_PENALTY
  }

  /** The ids of `text`, as Kyutai's models read it: a space before the first word, every space as ▁. */
  encode(text: string): number[] {
    if (!text) return []
    const ids: number[] = []
    for (const word of words(SPACE + text.replaceAll(' ', SPACE))) this.#viterbi(word, ids)
    return ids
  }

  /** The text of `ids` (for tests and logs). */
  decode(ids: readonly number[]): string {
    const bytes: number[] = []
    for (const id of ids) {
      const piece = this.#pieces[id] ?? ''
      const byte = BYTE.exec(piece)
      if (byte?.[1]) bytes.push(parseInt(byte[1], 16))
      else bytes.push(...new TextEncoder().encode(piece))
    }
    return new TextDecoder().decode(Uint8Array.from(bytes)).replaceAll(SPACE, ' ').replace(/^ /, '')
  }

  /** The most likely pieces of one word (SentencePiece's unigram Viterbi), appended to `out`. */
  #viterbi(word: string, out: number[]): void {
    const chars = [...word]
    const n = chars.length
    const best = new Float64Array(n + 1).fill(-Infinity)
    const from = new Int32Array(n + 1).fill(-1)
    const piece = new Int32Array(n + 1).fill(-1)
    best[0] = 0
    for (let i = 0; i < n; i++) {
      const base = best[i] ?? -Infinity
      if (base === -Infinity) continue
      let single = false
      let s = ''
      for (let len = 1; len <= this.#longest && i + len <= n; len++) {
        s += chars[i + len - 1]
        const id = this.#ids.get(s)
        if (id === undefined) continue
        if (len === 1) single = true
        const score = base + (this.#scores[id] ?? 0)
        if (score > (best[i + len] ?? -Infinity)) {
          best[i + len] = score
          from[i + len] = i
          piece[i + len] = id
        }
      }
      // A character no piece starts with is unknown: spelled out as its bytes below.
      if (!single) {
        const score = base + this.#unkScore
        if (score > (best[i + 1] ?? -Infinity)) {
          best[i + 1] = score
          from[i + 1] = i
          piece[i + 1] = -1
        }
      }
    }
    const path: Array<[number, number, number]> = []
    for (let end = n; end > 0; end = from[end] ?? 0) path.push([from[end] ?? 0, end, piece[end] ?? -1])
    for (const [start, end, id] of path.reverse()) {
      if (id >= 0) {
        out.push(id)
        continue
      }
      for (const byte of new TextEncoder().encode(chars.slice(start, end).join(''))) {
        const b = this.#bytes[byte] ?? -1
        out.push(b >= 0 ? b : this.#unk)
      }
    }
  }
}

/** Words as SentencePiece splits them: each starts at a ▁ (runs of spaces give words that are only ▁). */
function words(text: string): string[] {
  const out: string[] = []
  let current = ''
  for (const c of text) {
    if (c === SPACE && current) {
      out.push(current)
      current = ''
    }
    current += c
  }
  if (current) out.push(current)
  return out
}
