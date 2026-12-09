/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// One of Image tools' workers (processor.js starts two or three): it makes
// one picture at a time with encode.js and sends it back, so decoding and
// encoding never hold up the page. Errors come back as a code the page
// explains in words, never as an exception the worker dies of.
import { processJob } from './encode.js'

self.addEventListener('message', async (event) => {
  const { id, job } = event.data ?? {}
  try {
    self.postMessage({ id, ok: true, value: await processJob(job) })
  } catch (err) {
    self.postMessage({ id, ok: false, code: err?.code ?? 'encode', pixels: err?.pixels ?? null, message: String(err?.message ?? err) })
  }
})
