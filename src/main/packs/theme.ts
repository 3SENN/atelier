/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { nativeTheme, webContents } from 'electron'
import { accentVariables } from '@shared/accent'
import { PACK_IPC, PACK_SCHEME, type PackPageTheme } from '@shared/packs'
import { currentTheme, themeEvents } from '../theme'

// Every pack page follows the browser's look without asking (PK-21): the
// preload sets the accent's variables (the ones the kit's ui.css reads) and
// the mode on <html> before the page's own scripts run, and again whenever
// the person changes the theme, the accent or the companion. A pack that links
// ui.css looks like the rest of the browser in its colours, live, with no code.

/** The theme a pack page gets: the mode and the accent's CSS variables. */
export function packTheme(): PackPageTheme {
  const state = currentTheme()
  const dark = state ? state.mode === 'dark' : nativeTheme.shouldUseDarkColors
  const accent = state?.accent && /^#[0-9a-f]{6}$/i.test(state.accent) ? state.accent : null
  const vars = accent ? { ...accentVariables(accent), '--atelier-accent': accent } : {}
  return { dark, vars }
}

/** Pushes theme changes to every open pack page and tool host; returns the stop. */
export function watchPackTheme(): () => void {
  let last = JSON.stringify(packTheme())
  const push = (): void => {
    const theme = packTheme()
    const key = JSON.stringify(theme)
    if (key === last) return
    last = key
    for (const wc of webContents.getAllWebContents()) {
      if (wc.isDestroyed() || !wc.getURL().startsWith(`${PACK_SCHEME}:`)) continue
      wc.send(PACK_IPC.theme, theme)
    }
  }
  themeEvents.on('changed', push)
  nativeTheme.on('updated', push)
  return () => {
    themeEvents.off('changed', push)
    nativeTheme.off('updated', push)
  }
}
