/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest'
import type { SurfacePolicy } from '@shared/overlay'
import { SHADOW_BLEED, shadowBleed, shadowRoom } from '@shared/overlayLayout'

// OV-01a with the real surface policies: a surface that stays over a page in
// use (it ignores outside clicks and doesn't block the page) gets only the
// small room, so a page click beside it is held at most that far.

// The renderer modules read window.atelier when they load.
vi.hoisted(() => {
  const g = globalThis as { window?: unknown }
  g.window ??= { atelier: { invoke: () => Promise.resolve(), onAppEvent: () => () => undefined, overlay: {}, initial: {} } }
})

type Map = Record<string, { policy: SurfacePolicy } | undefined>

// Renderer code (TSX), outside the node project's type graph, so each map loads by a computed path.
async function load(dir: string, name: string): Promise<Map> {
  const path = `../src/renderer/src/overlay/surfaces/${dir}`
  return ((await import(/* @vite-ignore */ path)) as Record<string, Map>)[name]!
}

const maps = await Promise.all([
  load('address', 'ADDRESS_SURFACE_MAP'),
  load('sites', 'SITES_SURFACE_MAP'),
  load('chat', 'CHAT_SURFACE_MAP'),
  load('autofill', 'AUTOFILL_SURFACE_MAP'),
  load('updates', 'UPDATES_SURFACE_MAP'),
  load('diagnostics', 'DIAGNOSTICS_SURFACE_MAP'),
  load('packs', 'PACKS_SURFACE_MAP'),
])
const surfaces: Map = Object.assign({}, ...maps)
const policyOf = (id: string): SurfacePolicy => {
  const module = surfaces[id]
  if (!module) throw new Error(`no surface ${id}`)
  return module.policy
}

describe('the shadow room of surfaces over the page (OV-01a)', () => {
  it('gives the find bar, a permission prompt, the agent notice and the autofill offer the small room', () => {
    for (const id of ['find-bar', 'permission-prompt', 'agent-notice', 'save-login', 'password-import-hint', 'whats-new', 'crash-notice', 'server-bar', 'sharing-bar']) {
      expect([id, shadowRoom(policyOf(id))]).toEqual([id, 'hint'])
      expect(shadowBleed(policyOf(id))).toBe(SHADOW_BLEED.hint)
    }
  })

  it('keeps the menu room for popovers that close on an outside click', () => {
    for (const id of ['zoom-popover', 'site-info', 'command-bar']) expect([id, shadowRoom(policyOf(id))]).toEqual([id, 'menu'])
  })

  it('never gives more than the small room to a fixed surface that leaves the page in use', () => {
    const overPage = Object.entries(surfaces).filter(([, m]) => m && m.policy.size === 'fixed' && m.policy.outsideClick === 'ignore' && !m.policy.blocksPage)
    expect(overPage.length).toBeGreaterThan(5)
    for (const [id, m] of overPage) expect([id, shadowBleed(m!.policy)]).toEqual([id, SHADOW_BLEED.hint])
  })
})
