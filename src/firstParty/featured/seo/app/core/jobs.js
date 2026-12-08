/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// What a feature's background job answers when work is left (svc/jobs.js):
// `again: true` runs it again within seconds, a number after that many
// seconds (Atelier waits at most the job's own interval), false when nothing
// is waiting.

/** The sooner of two `again` answers: true, else the fewest seconds, else false. */
export function sooner(a, b) {
  if (a === true || b === true) return true
  const waits = [a, b].filter((x) => typeof x === 'number' && Number.isFinite(x) && x > 0)
  return waits.length > 0 ? Math.min(...waits) : false
}

/** `again` for work due at a time: within seconds when it's due, else the seconds until then; false for none. */
export function againAt(at) {
  if (typeof at !== 'number' || Number.isNaN(at) || at === Infinity) return false
  const seconds = Math.ceil((at - Date.now()) / 1000)
  return seconds <= 5 ? true : seconds
}
