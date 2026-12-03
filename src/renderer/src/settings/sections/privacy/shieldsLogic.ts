/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// PV-13: which regional filter list fits the person's language (ShieldsSections.tsx).

/** The list's language matches the first part of the UI's language tag. */
export function matchesLanguage(lang: string | undefined, uiLanguage: string): boolean {
  return Boolean(lang) && uiLanguage.toLowerCase().split('-')[0] === lang
}
