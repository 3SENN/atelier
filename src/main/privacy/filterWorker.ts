/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { parentPort } from 'node:worker_threads'
import { FiltersEngine, parseFilters } from '@ghostery/adblocker'

// PV-12: builds the ad and tracker blocker's engine from downloaded lists, off
// the main thread (out/main/filterWorker.js). Parsing some 150,000 rules takes
// a second or two of CPU; here it never holds up a click, a tab or a frame.
// Main fetches the lists and hands their text over; the worker sends back the
// serialized engine, which main deserializes in a few milliseconds and swaps in.

export interface FilterBuildRequest {
  lists: string[]
  /** Your own filters (PV-13), parsed after the lists so they can override them with exceptions. */
  custom: string
  /** uBlock Origin's resources.json (scriptlets and redirect stubs), or '' to keep none. */
  resources: string
}

export type FilterBuildReply = { ok: true; bytes: Uint8Array; rules: number; customRules: number } | { ok: false; error: string }

export function buildEngine(req: FilterBuildRequest): FilterBuildReply {
  const engine = FiltersEngine.parse([...req.lists, req.custom].join('\n'))
  if (req.resources) engine.updateResources(req.resources, String(req.resources.length))
  const all = engine.getFilters()
  const own = req.custom ? parseFilters(req.custom) : { networkFilters: [], cosmeticFilters: [] }
  return {
    ok: true,
    bytes: engine.serialize(),
    rules: all.networkFilters.length + all.cosmeticFilters.length,
    customRules: own.networkFilters.length + own.cosmeticFilters.length,
  }
}

parentPort?.on('message', (req: FilterBuildRequest) => {
  let reply: FilterBuildReply
  try {
    reply = buildEngine(req)
  } catch (err) {
    reply = { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
  if (reply.ok) parentPort?.postMessage(reply, [reply.bytes.buffer as ArrayBuffer])
  else parentPort?.postMessage(reply)
})
