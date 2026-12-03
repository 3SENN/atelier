/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createHmac, randomBytes } from 'node:crypto'
import { isSignInUrl } from '@shared/signInHosts'
import { siteAndOrigin } from './forget'

// PV-15: the seed of a page's fingerprinting protection (preload/page/farbling.ts),
// as Brave keys its farbling: by the top-level site, with a secret that is new
// for every session each launch. So one site sees the same values on every page
// and frame while Atelier runs (nothing breaks from values changing mid-visit),
// two sites never see the same, and a site sees new ones after a restart or in
// a private window. The secret never leaves main.

const secrets = new WeakMap<object, Buffer>()

/** The seed for pages under `topUrl` in `session`; null where protection doesn't apply (not a website, a sign-in page). */
export function farblingSeed(session: object, topUrl: string): number | null {
  if (isSignInUrl(topUrl)) return null
  const at = siteAndOrigin(topUrl)
  if (!at) return null
  let secret = secrets.get(session)
  if (!secret) {
    secret = randomBytes(32)
    secrets.set(session, secret)
  }
  return createHmac('sha256', secret).update(at.site).digest().readUInt32LE(0)
}
