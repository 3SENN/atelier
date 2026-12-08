/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// A pack's connections and reach (docs/studio.md › Connections), read again
// whenever main says they changed (the person, the organisation, a name that
// was looked up) or, for a draft, when its files did.
import { useCallback, useEffect, useState } from 'react'
import type { PackConnectionsView } from '@shared/packConnections'
import { atelier, call } from '../../api'

export function useConnections(packId: string | null, draft: boolean): { view: PackConnectionsView | null; error: string | null; reload(): void } {
  const [view, setView] = useState<PackConnectionsView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const reload = useCallback(() => {
    if (!packId) return
    call('packConnections', 'view', packId, draft)
      .then((v) => {
        setView(v)
        setError(null)
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
  }, [packId, draft])
  useEffect(() => {
    setView(null)
    reload()
    return atelier.onAppEvent((event) => {
      if ((event.type === 'packConnections' && event.packId === packId) || (draft && event.type === 'studio' && event.draftId === packId)) reload()
    })
  }, [packId, draft, reload])
  return { view, error, reload }
}
