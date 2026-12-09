/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// PDF tools' worker: puts the new PDFs together (ops.js with pdf-lib) off the
// page's main thread, so a big merge never freezes the grid. Workers get no
// import map, so pdf-lib comes from the kit by path. Each job is answered by
// its id: { id, type: 'progress' | 'done' | 'error', value }; an error comes
// back as a code the page explains in words, never as an exception the
// worker dies of.
import * as PDFLib from '/__atelier/kit/1/pdf-lib/pdf-lib.esm.min.js'
import { createOps } from './ops.js'

const ops = createOps(PDFLib)

self.addEventListener('message', async (event) => {
  const job = event.data ?? {}
  const reply = (type, value, transfer = []) => self.postMessage({ id: job.id, type, value }, transfer)
  try {
    // Progress at most every 80 ms, so the messages never cost more than the work.
    let last = 0
    const onProgress = (fraction) => {
      const now = Date.now()
      if (now - last < 80 && fraction < 1) return
      last = now
      reply('progress', fraction)
    }
    const outputs = await ops.build(job.sources, job.documents, job.options, onProgress)
    reply('done', outputs, [...new Set(outputs.map((o) => o.bytes.buffer))])
  } catch (err) {
    reply('error', { code: err?.code ?? 'failed', file: err?.file ?? null, message: String(err?.message ?? err) })
  }
})
