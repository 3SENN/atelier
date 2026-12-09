/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// search_pack_files' matching (docs/studio.md › The companion's tools). The
// pattern is the model's: a regular expression that backtracks without end
// ("(a+)+$" on a long line), or a search through a large draft, would hold
// the main process, and the whole browser with it. So the lines are matched
// in a worker thread that is stopped after a few seconds, over a bounded
// amount of text.
import { Worker } from 'node:worker_threads'

export const SEARCH_LIMITS = {
  /** Hits returned; more are counted. */
  hits: 200,
  /** How long a search may take before it is stopped. */
  timeoutMs: 3_000,
  /** Text searched in all; files past it are left out and counted. */
  bytes: 32 * 1024 * 1024,
  /** A hit's line as shown. */
  lineChars: 300,
} as const

export type SearchOutcome = { ok: true; hits: string[]; more: number } | { ok: false; why: 'timeout' | 'failed'; message: string }

// Plain JavaScript, run with eval in the worker: no imports of the app's own.
const WORKER_CODE = `
const { parentPort, workerData } = require('node:worker_threads')
;(() => {
  const { pattern, flags, files, max, lineChars } = workerData
  const re = new RegExp(pattern, flags)
  const hits = []
  let more = 0
  for (const [path, text] of files) {
    const lines = text.split(/\\r?\\n/)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (!re.test(line)) continue
      if (hits.length >= max) more++
      else hits.push(path + ':' + (i + 1) + ': ' + line.trim().slice(0, lineChars))
    }
  }
  parentPort.postMessage({ hits, more })
})()
`

/**
 * Matches each line of the files (path and text, in order) against a pattern
 * that already compiled, off the main thread; stopped after `timeoutMs`.
 */
export function searchLines(files: ReadonlyArray<readonly [string, string]>, pattern: string, flags: string, options: { timeoutMs?: number } = {}): Promise<SearchOutcome> {
  const timeoutMs = options.timeoutMs ?? SEARCH_LIMITS.timeoutMs
  return new Promise((resolve) => {
    let worker: Worker
    try {
      worker = new Worker(WORKER_CODE, { eval: true, workerData: { pattern, flags, files, max: SEARCH_LIMITS.hits, lineChars: SEARCH_LIMITS.lineChars }, resourceLimits: { maxOldGenerationSizeMb: 512 } })
    } catch (err) {
      resolve({ ok: false, why: 'failed', message: err instanceof Error ? err.message : String(err) })
      return
    }
    let settled = false
    const finish = (outcome: SearchOutcome): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      void worker.terminate().catch(() => undefined)
      resolve(outcome)
    }
    const timer = setTimeout(() => finish({ ok: false, why: 'timeout', message: `stopped after ${timeoutMs / 1000} seconds` }), timeoutMs)
    worker.once('message', (m: { hits: string[]; more: number }) => finish({ ok: true, hits: m.hits, more: m.more }))
    worker.once('error', (err) => finish({ ok: false, why: 'failed', message: err instanceof Error ? err.message : String(err) }))
    worker.once('exit', (code) => finish({ ok: false, why: 'failed', message: `the search stopped (${code})` }))
  })
}
