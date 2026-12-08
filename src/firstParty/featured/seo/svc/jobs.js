/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The pack's background job (contributes.jobs), which Atelier runs about every
// quarter of an hour while it is open, and soon after the app or a service
// asks (atelier.jobs.run). Each feature decides what is due itself: rank
// trackers on their schedule (queued at DataForSEO, collected once ready), AI
// prompt tracking, audits the app isn't crawling, local grid scans. Work is
// kept in IndexedDB, so a run does a slice and stops; when something is left
// it answers `again` (true: within seconds; a number: after that many seconds)
// and Atelier runs it again then. The job shares the pack's one tool-host
// queue with the companion's calls, so a run stays short.

import { sooner } from '/app/core/jobs.js'

const AREAS = [
  ['rank', () => import('/app/features/rank/logic.js'), 'runRankJobs'],
  ['ai', () => import('/app/features/ai/logic.js'), 'runAiJobs'],
  ['audit', () => import('/app/features/audit/logic.js'), 'runAuditJobs'],
  ['local', () => import('/app/features/local/logic.js'), 'runLocalJobs'],
  ['google', () => import('/app/features/google/logic.js'), 'runGoogleJobs'],
]

/** The whole run's time; each area gets what the ones before it left over. */
const BUDGET_MS = 20_000

let first = 0

export async function run() {
  const end = Date.now() + BUDGET_MS
  const said = []
  let again = false
  // Each run starts with the next area, so a busy one can't keep the others waiting.
  const order = AREAS.map((_, i) => AREAS[(first + i) % AREAS.length])
  first = (first + 1) % AREAS.length
  for (const [name, load, exported] of order) {
    if (Date.now() >= end - 1_000) {
      again = true
      break
    }
    try {
      const job = (await load())[exported]
      if (typeof job !== 'function') continue
      const out = await job({ deadline: end })
      const summary = typeof out === 'string' ? out : out?.summary
      if (summary) said.push(summary)
      again = sooner(again, out?.again)
    } catch (err) {
      said.push(`${name}: ${err?.message ?? String(err)}`)
    }
  }
  return { summary: said.join(' · ') || 'Nothing was due.', again }
}
