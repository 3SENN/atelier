/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// create_pack's card (docs/studio.md › Opening the Studio): the new draft,
// with Open in Studio, which runs it in a tab and holds this chat beside it.
// While the companion is still building it, on screen, the card opens the
// Studio by itself once, so the app takes shape beside the chat.
import { useEffect, useState, type ReactElement } from 'react'
import { Wand2 } from 'lucide-react'
import { call, errorText } from '../api'
import type { LogCardProps } from '../chat/cards/registry'
import { useChat } from '../chat/store'
import { useT } from '../i18n/useT'
import { Button, toast } from '../ui'
import { StudioState } from './StudioPill'
import { openStudio, useStudioData } from './useStudio'
import '../packs/packs.css'
import './studio.css'

/** Drafts this window already opened by itself: each only once, so closing its tab is respected. */
const opened = new Set<string>()

export function PackDraftCard({ item, chatId }: LogCardProps<'pack-draft'>): ReactElement {
  const t = useT()
  const view = useStudioData(item.packId, (id) => call('studio', 'view', id))
  const [busy, setBusy] = useState(false)
  const gone = view.error !== null && view.data === null
  const chat = useChat(chatId)
  const building = chat.runStartedAt !== null
  const newest = chat.log.items.findLast((entry) => entry.kind === 'pack-draft')?.id === item.id
  const showable = view.data !== null && view.data.showable && view.data.problems.length === 0
  useEffect(() => {
    if (!building || !newest || !showable || opened.has(item.packId) || document.visibilityState !== 'visible') return
    opened.add(item.packId)
    void openStudio(item.packId).catch(() => undefined)
  }, [building, newest, showable, item.packId])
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
