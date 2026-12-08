/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The Content sheet edit mode asks for (docs/studio.md › Edit mode and notes):
// main sends this window a packContentOpen event when the edit bar's Content…
// is pressed, or a field the page can't edit in place is clicked.
import { useEffect, useState, type ReactElement } from 'react'
import { atelier } from '../../api'
import { ContentSheet } from './ContentSheet'

interface Asked {
  packId: string
  draft: boolean
  appId: string
  fieldId: string | null
  at: number
}

export function ContentHost(): ReactElement | null {
  const [asked, setAsked] = useState<Asked | null>(null)
  useEffect(
    () =>
      atelier.onAppEvent((event) => {
        if (event.type === 'packContentOpen') setAsked({ packId: event.packId, draft: event.draft, appId: event.appId, fieldId: event.fieldId, at: Date.now() })
      }),
    [],
  )
  if (!asked) return null
  return <ContentSheet key={`${asked.packId}:${asked.appId}:${asked.at}`} packId={asked.packId} draft={asked.draft} appId={asked.appId} fieldId={asked.fieldId} onClose={() => setAsked(null)} />
}
