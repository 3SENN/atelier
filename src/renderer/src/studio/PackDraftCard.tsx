/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// create_pack's card (docs/studio.md › Opening the Studio): the new draft,
// with Open in Studio, which runs it in a tab and holds this chat beside it.
import { useState, type ReactElement } from 'react'
import { Wand2 } from 'lucide-react'
import { call, errorText } from '../api'
import type { LogCardProps } from '../chat/cards/registry'
import { useT } from '../i18n/useT'
import { Button, toast } from '../ui'
import { StudioState } from './StudioPill'
import { openStudio, useStudioData } from './useStudio'
import '../packs/packs.css'
import './studio.css'

export function PackDraftCard({ item }: LogCardProps<'pack-draft'>): ReactElement {
  const t = useT()
  const view = useStudioData(item.packId, (id) => call('studio', 'view', id))
  const [busy, setBusy] = useState(false)
  const gone = view.error !== null && view.data === null
  const open = async (): Promise<void> => {
    setBusy(true)
    try {
      await openStudio(item.packId)
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    } finally {
      setBusy(false)
    }
  }
  const name = view.data?.name ?? item.name
  return (
    <section className="pk-chat-card studio-card" role="group" aria-label={`${t('studio.card.eyebrow')}: ${name}`}>
      <div className="pk-chat-card__head">
        <Wand2 aria-hidden="true" />
        <span className="pk-chat-card__eyebrow">{t('studio.card.eyebrow')}</span>
        <span className="pk-chat-card__title">{name}</span>
        {view.data && <StudioState view={view.data} />}
      </div>
      {gone ? (
        <p className="pk-foot">{t('studio.card.gone')}</p>
      ) : (
        <>
          <p className="pk-muted pk-small">{t('studio.card.caption')}</p>
          <div className="pk-actions">
            <Button size="sm" variant="primary" loading={busy} disabled={!view.data} onClick={() => void open()}>
              {t('studio.card.open')}
            </Button>
          </div>
        </>
      )}
    </section>
  )
}
