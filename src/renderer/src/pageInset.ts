/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Whether the page is an inset card with rounded corners rather than flush in
 * the sheet: beside a chat and in split view, and all the time with
 * Appearance › Rounded page (ST-27a), except that a window in full screen
 * keeps the page edge to edge for that setting. A full-screen page and focus
 * mode (chromeless) are always edge to edge.
 */
export function pageInset(state: { chromeless: boolean; fullScreen: boolean; roundedPage: boolean; panelOpen: boolean; split: boolean }): boolean {
  if (state.chromeless) return false
  return state.panelOpen || state.split || (state.roundedPage && !state.fullScreen)
}
