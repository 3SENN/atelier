/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { siteOfHost } from '@shared/domains'

// SS-07b: the "Always keep these sites active" list's rules (KeepActiveSites.tsx).

export const KEEP_ACTIVE_MAX = 200

/** The list with a typed site added (its registrable domain), or null when it isn't a site, is already there or the list is full. */
export function addKeepActive(list: readonly string[], typed: string): string[] | null {
  const site = siteOfHost(typed)
  if (!site || list.includes(site) || list.length >= KEEP_ACTIVE_MAX) return null
  return [...list, site].sort()
}
