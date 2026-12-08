/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// ST-76: an organisation sets Settings › Features for everyone, the way Chrome's
// GenAiDefaultSettings and Firefox's GenerativeAI policy do. The values sit with
// the packs' policies (packs/policy.ts says where on each system):
//
//   AiEnabled         false: AI is off and the person can't turn it on; true: on, and can't be turned off
//   MeetingsEnabled   the same for Meetings (nothing listens for calls while it is false)
//
// A value the policy sets is shown as managed and its switch can't be moved.
// Without these values the switches are the person's, as for everyone.
import type { ManagedSettings } from '@shared/ipc'

const NAMES = { AiEnabled: 'aiEnabled', MeetingsEnabled: 'meetings' } as const

/** A switch as the registry or a profile gives it: a boolean, or 0 and 1. */
function flag(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value
  if (value === 0 || value === 1) return value === 1
  if (value === 'true' || value === 'false') return value === 'true'
  return null
}

/** The feature switches a policy sets, and what of it was ignored (in the log's words). */
export function featurePolicy(raw: Record<string, unknown>): { managed: ManagedSettings; problems: string[] } {
  const managed: ManagedSettings = {}
  const problems: string[] = []
  for (const [name, key] of Object.entries(NAMES) as Array<[keyof typeof NAMES, keyof ManagedSettings]>) {
    if (!(name in raw)) continue
    const value = flag(raw[name])
    if (value === null) problems.push(`${name}: is true or false (or 1 and 0)`)
    else managed[key] = value
  }
  return { managed, problems }
}
