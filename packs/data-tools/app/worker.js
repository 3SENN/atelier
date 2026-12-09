/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Data tools' worker: reads big files, sorts big columns and writes JSON off
// the page's main thread, so scrolling and typing stay smooth. It runs the
// same engine the page runs for small files (logic.js), and answers each job
// by its id: { id, type: 'progress' | 'done' | 'error', value }.
import { COLLATOR_OPTIONS, createEngine } from './logic.js'

const engine = createEngine()

self.addEventListener('message', (event) => {
  const job = event.data
  const reply = (type, value, transfer = []) => self.postMessage({ id: job.id, type, value }, transfer)
  try {
    if (job.op === 'analyse') {
      // Progress at most every 80 ms, so the messages never cost more than the work.
      let last = 0
      const onProgress = (fraction) => {
        const now = Date.now()
        if (now - last < 80) return
        last = now
        reply('progress', fraction)
      }
      reply('done', engine.analyseBytes(job.bytes, { ...job.options, onProgress }))
    } else if (job.op === 'sort') {
      const sorted = engine.sort(job.values, job.kind, { numberFormat: job.numberFormat, collator: new Intl.Collator(job.lang, COLLATOR_OPTIONS) })
      reply('done', sorted, [sorted.order.buffer, sorted.rank.buffer])
    } else if (job.op === 'exportJson') {
      reply('done', engine.exportJson(job.options))
    } else if (job.op === 'document') {
      reply('done', engine.document())
    } else if (job.op === 'forget') {
      // The page read a file itself; the last document here is no longer wanted. No answer is needed.
      engine.forget()
    } else {
      reply('error', `Unknown job: ${job.op}`)
    }
  } catch (err) {
    reply('error', err && err.message ? err.message : String(err))
  }
})
