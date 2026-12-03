/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { applyPrivacySwitches } from './adApis'

// Before ready (Chromium reads its feature list at start-up): Chromium's ad
// APIs off (PV-05, adApis.ts).
applyPrivacySwitches()
