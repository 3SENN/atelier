/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// A pack's content (docs/studio.md › Edit mode and notes), read again whenever
// main says it changed (the person, an app's overlay, the draft's notes) or,
// for a draft, when its files did.
import { useCallback, useEffect, useState } from 'react'
import type { PackContentView, PackNote } from '@shared/packContent'
import { atelier, call, errorText } from '../../api'

export function useContent(packId: string | null, draft: boolean): { view: PackContentView | null; error: string | null; reload(): void; setView(view: PackContentView): void } {
  const [view, setView] = useState<PackContentView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const reload = useCallback(() => {
    if (!packId) return
    call('packContent', 'view', packId, draft)
      .then((v) => {
        setView(v)
        setError(null)
      })
      .catch((err: unknown) => setError(errorText(err)))
  }, [packId, draft])
  useEffect(() => {
    setView(null)
    reload()
    return atelier.onAppEvent((event) => {
      if ((event.type === 'packContent' && event.packId === packId) || (draft && event.type === 'studio' && event.draftId === packId)) reload()
    })
  }, [packId, draft, reload])
  return { view, error, reload, setView }
}

/** A draft's notes, read again when main says they changed. */
export function useNotes(packId: string | null): { notes: PackNote[]; setNotes(notes: PackNote[]): void } {
  const [notes, setNotes] = useState<PackNote[]>([])
  useEffect(() => {
    if (!packId) return
    const load = (): void => {
      call('packContent', 'notes', packId)
        .then(setNotes)
        .catch(() => setNotes([]))
    }
    load()
    return atelier.onAppEvent((event) => {
      if (event.type === 'packContent' && event.packId === packId) load()
    })
  }, [packId])
  return { notes, setNotes }
}
