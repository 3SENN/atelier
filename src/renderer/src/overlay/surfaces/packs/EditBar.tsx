/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useState, type ReactElement } from 'react'
import { MessageSquarePlus, PencilLine, Send, SlidersHorizontal } from 'lucide-react'
import type { EditBarProps } from '@shared/overlay/packs'
import { call, errorText } from '../../../api'
import { useT } from '../../../i18n/useT'
import { Button, SegmentedControl } from '../../../ui'
import type { SurfaceComponentProps } from '../../types'

// The edit bar (docs/studio.md › Edit mode and notes): while an app is in edit
// mode, Atelier says so under it, where the app can't draw over it. Edit or
// Notes (a draft's), the Content sheet, the notes not sent yet with Send to …,
// and Done. Main updates it as the mode and the notes change.

export function EditBar({ props, resolve }: SurfaceComponentProps<EditBarProps>): ReactElement {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (work: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await work()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  const noting = props.mode === 'note'
  const hint = noting ? t('content.bar.hintNote') : props.canAsk ? t('content.bar.hintEdit') : t('content.bar.hintEditNoAsk')
  return (
    <div className="eb-room">
      <div className="eb-bar" role="region" aria-label={t('content.bar.label')} data-mode={props.mode}>
        <div className="eb-bar__row">
          <span className="eb-bar__badge" aria-hidden>
            {noting ? <MessageSquarePlus size={14} /> : <PencilLine size={14} />}
          </span>
          <p className="eb-bar__text" role="status">
            <span className="eb-bar__title">{t(noting ? 'content.bar.noting' : 'content.bar.editing', { app: props.app })}</span>
            <span className="eb-bar__hint">{hint}</span>
          </p>
          {props.draft && props.canAsk && (
            <SegmentedControl
              size="sm"
              label={t('content.bar.label')}
              value={props.mode}
              disabled={busy}
              options={[
                { value: 'edit', label: t('content.bar.edit') },
                { value: 'note', label: t('content.bar.notes') },
              ]}
              onChange={(mode) => void run(() => call('packContent', 'setMode', props.tabId, mode))}
            />
          )}
          {!noting && props.fields > 0 && (
            <Button variant="ghost" size="sm" icon={<SlidersHorizontal size={14} />} disabled={busy} onClick={() => void run(() => call('packContent', 'openSheet', props.packId, props.draft, props.appId, null))}>
              {t('content.bar.content')}
            </Button>
          )}
          {noting && props.open > 0 && (
            <Button variant="primary" size="sm" icon={<Send size={14} />} disabled={busy} onClick={() => void run(() => call('packContent', 'sendNotes', props.packId))}>
              {t('content.bar.send', { companion: props.companion })}
              <span className="eb-bar__count">{props.open}</span>
            </Button>
          )}
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => resolve('done')}>
            {t('content.bar.done')}
          </Button>
        </div>
        {error && (
          <p className="eb-bar__error" role="alert">
            {error}
          </p>
        )}
      </div>
    </div>
  )
}
