/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Packs' overlay surfaces: Atelier's bar over an app whose web server runs
// (atelier.server, docs/packs.md › A web server of its own), and the edit bar
// over an app in edit mode (docs/studio.md › Edit mode and notes).

export const PACKS_SURFACES = ['server-bar', 'edit-bar'] as const

export type PacksSurfaceId = (typeof PACKS_SURFACES)[number]

export interface ServerBarProps {
  tabId: string
  /** The app's name. */
  app: string
  /** Shared on the Wi-Fi, or on this computer only. */
  lan: boolean
  /** Open sockets. */
  connections: number
  /** The first time on the Wi-Fi on a Mac: macOS will ask about incoming connections. */
  hint: boolean
}

export interface EditBarProps {
  tabId: string
  packId: string
  appId: string
  /** The app's name. */
  app: string
  /** A draft in the Studio (notes are for its companion), or an installed pack (the person's own content). */
  draft: boolean
  mode: 'edit' | 'note'
  /** Notes not sent yet. */
  open: number
  /** The companion who builds, for Send to… */
  companion: string
  /** Content fields the app has (Content… needs one). */
  fields: number
  /** Whether "Ask …" is offered on the app. */
  canAsk: boolean
}

export type PacksSurfaceProps = {
  'server-bar': ServerBarProps
  'edit-bar': EditBarProps
}
