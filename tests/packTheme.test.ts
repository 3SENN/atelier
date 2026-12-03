/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest'

// Pack pages follow the browser's look (PK-21): every open pack page gets the
// mode and the accent's variables again whenever the mode, the accent or the
// companion changes, and nothing else does. Electron's theme and the open
// pages are stand-ins.

const { native, pages } = vi.hoisted(() => {
  const handlers = new Map<string, Array<() => void>>()
  const native = {
    shouldUseDarkColors: false,
    themeSource: 'system',
    on(event: string, fn: () => void) {
      handlers.set(event, [...(handlers.get(event) ?? []), fn])
      return native
    },
    off(event: string, fn: () => void) {
      handlers.set(event, (handlers.get(event) ?? []).filter((f) => f !== fn))
      return native
    },
    emit(event: string) {
      for (const fn of handlers.get(event) ?? []) fn()
    },
  }
  const pages: Array<{ url: string; sent: Array<[string, unknown]> }> = []
  return { native, pages }
})

vi.mock('electron', () => ({
  nativeTheme: native,
  webContents: { getAllWebContents: () => pages.map((p) => ({ isDestroyed: () => false, getURL: () => p.url, send: (channel: string, theme: unknown) => void p.sent.push([channel, theme]) })) },
}))

import { PACK_IPC } from '@shared/packs'
import { ThemeController } from '../src/main/theme'
import { packTheme, watchPackTheme } from '../src/main/packs/theme'

describe('pack pages follow the browser’s look (PK-21)', () => {
  it('get the look again on a mode, accent or companion change, and only pack pages do', () => {
    const source = { preference: 'system' as const, accent: 'companion' as 'companion' | 'ocean', companion: '#6a4bff' }
    const controller = new ThemeController({ preference: () => source.preference, accentChoice: () => source.accent, companionAccent: () => source.companion })
    const pack = { url: 'atelier-pack://notes/index.html', sent: [] as Array<[string, unknown]> }
    const site = { url: 'https://example.com/', sent: [] as Array<[string, unknown]> }
    pages.push(pack, site)
    const stop = watchPackTheme()
    try {
      // Another companion, with its own colour.
      source.companion = '#2e9b5a'
      controller.refresh()
      expect(pack.sent.at(-1)).toEqual([PACK_IPC.theme, expect.objectContaining({ dark: false, vars: expect.objectContaining({ '--atelier-accent': '#2e9b5a' }) })])
      // An accent of its own instead of the companion's.
      source.accent = 'ocean'
      controller.refresh()
      expect(pack.sent.at(-1)?.[1]).toMatchObject({ vars: { '--atelier-accent': '#2f6bff' } })
      // The mode.
      native.shouldUseDarkColors = true
      native.emit('updated')
      expect(pack.sent.at(-1)?.[1]).toMatchObject({ dark: true, vars: { '--atelier-accent': '#2f6bff' } })
      expect(pack.sent).toHaveLength(3)
      // Nothing changed: nothing is sent again.
      controller.refresh()
      expect(pack.sent).toHaveLength(3)
      expect(site.sent).toEqual([])
      expect(packTheme()).toEqual(pack.sent.at(-1)?.[1])
    } finally {
      stop()
    }
    // Stopped: a change reaches no page.
    source.companion = '#0f9fa8'
    source.accent = 'companion'
    controller.refresh()
    expect(pack.sent).toHaveLength(3)
  })
})
