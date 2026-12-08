/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The Content sheet (docs/studio.md › Edit mode and notes): one app's fields,
// from the edit bar's Content…, an image or a choice clicked in edit mode, a
// pack's page or the Studio. Changes save as they are made; the app's open
// pages show them at once.
import { useState, type ReactElement } from 'react'
import { call, errorText } from '../../api'
import { useT } from '../../i18n/useT'
import { Button, Sheet, Spinner, useToast } from '../../ui'
import { ContentFields } from './ContentFields'
import { useContent } from './useContent'
import './content.css'

export interface ContentSheetProps {
  packId: string
  draft: boolean
  appId: string | null
  fieldId: string | null
  onClose(): void
}

export function ContentSheet({ packId, draft, appId, fieldId, onClose }: ContentSheetProps): ReactElement {
  const t = useT()
  const toast = useToast()
  const { view, error, setView } = useContent(packId, draft)
  const [resetting, setResetting] = useState(false)
  const app = view ? (view.apps.find((a) => a.appId === appId) ?? view.apps[0] ?? null) : null
  const name = app?.name ?? view?.name ?? ''
  const changed = app ? app.fields.some((f) => f.changed) : false
  const resetAll = async (): Promise<void> => {
    if (!app) return
    setResetting(true)
    try {
      setView(await call('packContent', 'reset', packId, draft, app.appId, null))
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    } finally {
      setResetting(false)
    }
  }
  return (
    <Sheet
      open
      onClose={onClose}
      size="md"
      className="ct-sheet"
      title={t('content.sheet.title', { app: name })}
      description={draft ? t('content.sheet.introDraft', { app: name }) : t('content.sheet.intro', { app: name })}
      footer={
        <>
          {!draft && changed && (
            <Button variant="ghost" className="ct-sheet__reset" loading={resetting} onClick={() => void resetAll()}>
              {t('content.sheet.resetAll')}
            </Button>
          )}
          <Button variant="primary" onClick={onClose}>
            {t('content.sheet.done')}
          </Button>
        </>
      }
    >
      {error ? (
        <p className="ct-error">{error}</p>
      ) : !view ? (
        <Spinner size={16} />
      ) : !app ? (
        <p className="ct-muted">{t('content.sheet.empty', { app: view.name })}</p>
      ) : (
        <ContentFields packId={packId} draft={draft} app={app} focus={fieldId} onView={setView} />
      )}
    </Sheet>
  )
}
