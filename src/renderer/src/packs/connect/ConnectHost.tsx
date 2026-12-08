/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The Connect sheet an app asks for (docs/studio.md › Connections): main
// sends this window a packConnect event when an app calls
// atelier.connections.setUp, or opens without a connection it needs. Closing
// it tells main, so the app's setUp answers.
import { useEffect, useState, type ReactElement } from 'react'
import { atelier, call } from '../../api'
import { ConnectSheet } from './ConnectSheet'

interface Asked {
  packId: string
  draft: boolean
  connectionId: string | null
  required: boolean
}

export function ConnectHost(): ReactElement | null {
  const [asked, setAsked] = useState<Asked | null>(null)
  useEffect(
    () =>
      atelier.onAppEvent((event) => {
        if (event.type === 'packConnect') setAsked({ packId: event.packId, draft: event.draft, connectionId: event.connectionId, required: event.required })
      }),
    [],
  )
  if (!asked) return null
  return (
    <ConnectSheet
      key={`${asked.packId}:${asked.connectionId ?? '*'}`}
      packId={asked.packId}
      draft={asked.draft}
      connectionId={asked.connectionId}
      required={asked.required}
      onClose={() => {
        void call('packConnections', 'closed', asked.packId).catch(() => undefined)
        setAsked(null)
      }}
    />
  )
}
