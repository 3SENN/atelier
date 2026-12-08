/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// A line diff for the Studio's Changes (docs/studio.md › Changes): Myers'
// O(ND) algorithm, which is quick when two versions differ by little, the
// usual case for one companion turn. Pure, so tests can drive it.

export interface DiffLine {
  kind: 'same' | 'added' | 'removed'
  text: string
  /** The line's number in the old version (same and removed lines). */
  old?: number
  /** The line's number in the new version (same and added lines). */
  new?: number
}

export interface DiffHunk {
  lines: DiffLine[]
}

export interface LineDiff {
  hunks: DiffHunk[]
  added: number
  removed: number
  /** The versions differ too much, or are too long, to compare line by line. */
  tooLarge: boolean
}

/** Past these, a diff says it is too large instead of working it out. */
export const DIFF_LIMITS = { lines: 20_000, edits: 4_000 } as const

const splitLines = (text: string): string[] => {
  if (text === '') return []
  const lines = text.split(/\r?\n/)
  // A final newline ends the last line; it doesn't start an empty one.
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

/** The edit script from `a` to `b`, as a list of lines in order, or null past DIFF_LIMITS.edits. */
function myers(a: readonly string[], b: readonly string[]): DiffLine[] | null {
  const n = a.length
  const m = b.length
  const max = Math.min(n + m, DIFF_LIMITS.edits)
  const offset = max + 1
  const v = new Int32Array(2 * max + 3)
  const trace: Int32Array[] = []
  let found = false
  for (let d = 0; d <= max && !found; d++) {
    trace.push(v.slice())
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && (v[offset + k - 1] ?? 0) < (v[offset + k + 1] ?? 0)) ? (v[offset + k + 1] ?? 0) : (v[offset + k - 1] ?? 0) + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x++
        y++
      }
      v[offset + k] = x
      if (x >= n && y >= m) {
        found = true
        break
      }
    }
  }
  if (!found) return null
  // Walk the trace back from the end to recover the path.
  const out: DiffLine[] = []
  let x = n
  let y = m
  for (let d = trace.length - 1; d >= 0; d--) {
    const vd = trace[d] as Int32Array
    const k = x - y
    const prevK = k === -d || (k !== d && (vd[offset + k - 1] ?? 0) < (vd[offset + k + 1] ?? 0)) ? k + 1 : k - 1
    const prevX = vd[offset + prevK] ?? 0
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) {
      out.push({ kind: 'same', text: a[x - 1] as string, old: x, new: y })
      x--
      y--
    }
    if (d > 0) {
      if (x === prevX) out.push({ kind: 'added', text: b[y - 1] as string, new: y })
      else out.push({ kind: 'removed', text: a[x - 1] as string, old: x })
    }
    x = prevX
    y = prevY
  }
  return out.reverse()
}

/** The lines that changed between two versions of a text, in hunks with `context` unchanged lines around each change. */
export function lineDiff(before: string, after: string, context = 3): LineDiff {
  const a = splitLines(before)
  const b = splitLines(after)
  if (a.length > DIFF_LIMITS.lines || b.length > DIFF_LIMITS.lines) return { hunks: [], added: 0, removed: 0, tooLarge: true }
  const script = myers(a, b)
  if (!script) return { hunks: [], added: 0, removed: 0, tooLarge: true }
  let added = 0
  let removed = 0
  const changed: number[] = []
  script.forEach((line, i) => {
    if (line.kind === 'added') added++
    if (line.kind === 'removed') removed++
    if (line.kind !== 'same') changed.push(i)
  })
  const hunks: DiffHunk[] = []
  let start = -1
  let end = -1
  const flush = (): void => {
    if (start >= 0) hunks.push({ lines: script.slice(start, end + 1) })
  }
  for (const i of changed) {
    const from = Math.max(0, i - context)
    const to = Math.min(script.length - 1, i + context)
    if (start >= 0 && from <= end + 1) end = Math.max(end, to)
    else {
      flush()
      start = from
      end = to
    }
  }
  flush()
  return { hunks, added, removed, tooLarge: false }
}

/** Whether bytes read as text (no NUL in the first 8 KB, and they decode as UTF-8), so a diff of them means something. */
export function looksLikeText(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, 8192)
  if (head.includes(0)) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(head.length < bytes.length ? bytes.subarray(0, lastCompleteChar(head)) : bytes)
    return true
  } catch {
    return false
  }
}

/** Where the last whole UTF-8 character in a cut-off buffer ends, so a character split by the cut isn't read as an error. */
function lastCompleteChar(bytes: Uint8Array): number {
  let i = bytes.length - 1
  let back = 0
  while (i >= 0 && back < 4 && ((bytes[i] as number) & 0xc0) === 0x80) {
    i--
    back++
  }
  if (i < 0) return bytes.length
  const lead = bytes[i] as number
  const need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1
  return back + 1 >= need ? bytes.length : i
}
