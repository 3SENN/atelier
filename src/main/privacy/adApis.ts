/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { app } from 'electron'
import { mergeFeatureList } from '../signInCompat'

// PV-05: Chromium's ad APIs are off, before Chromium reads its feature list.
// Electron leaves them on: a page sees document.browsingTopics (Topics),
// navigator.joinAdInterestGroup and runAdAuction (Protected Audience) and
// HTMLFencedFrameElement (fenced frames, which only show those auctions'
// ads). They exist to target ads from what a browser has seen, which an ad
// blocker's browser has no use for, and each one a page can see is one more
// thing to tell this browser apart by. Brave turns them off too.
//
// Verified against Electron 45 (each name alone, then together): Topics goes
// with BrowsingTopics; joinAdInterestGroup only with AdInterestGroupAPI and
// Fledge both; runAdAuction with Fledge; fenced frames with FencedFrames.
// InterestGroupStorage is the database behind interest groups. Shared
// Storage, Attribution Reporting and Private Aggregation are already off in
// Electron. An unknown name is ignored by Chromium, so a rename upstream
// leaves an API on rather than failing; the smoke test checks they are gone.
// privacy/early.ts applies it before ready.

export const AD_API_FEATURES = ['BrowsingTopics', 'Fledge', 'AdInterestGroupAPI', 'InterestGroupStorage', 'FencedFrames'] as const

/** Before ready: merges the ad API features into --disable-features, keeping what is there. */
export function applyPrivacySwitches(commandLine: Pick<Electron.CommandLine, 'getSwitchValue' | 'appendSwitch'> = app.commandLine): void {
  commandLine.appendSwitch('disable-features', mergeFeatureList(commandLine.getSwitchValue('disable-features'), AD_API_FEATURES))
}
