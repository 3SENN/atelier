/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { atelier } from './api'

// SH-32b: whether this renderer belongs to a private window. A window's kind
// never changes, so the initial state answers for its whole life. main.tsx
// puts it on <html data-window-kind> before the first paint, which gives the
// window its private look (styles.css) from its first frame.

export function isPrivateWindow(): boolean {
  return atelier.initial?.window?.kind === 'private'
}
