/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useId, useState, type FormEvent, type ReactElement } from 'react'
import { Globe, Plus } from 'lucide-react'
import { siteOfHost } from '@shared/domains'
import { errorText } from '../../../api'
import { useT } from '../../../i18n/useT'
import { Button, useToast } from '../../../ui'
import { Row, TextInput } from '../../kit'
import type { SettingsPageProps } from '../../pageTypes'
import { addKeepActive } from './keepActive'

// SS-07b: "Always keep these sites active", as in Brave's performance
// settings: tabs of these sites never sleep, whatever tab sleep, the memory
// saver or the energy saver say. Sites are kept by registrable domain, so
// mail.example.com and example.com are one entry.

export function KeepActiveSites({ settings, update }: SettingsPageProps): ReactElement {
  const t = useT()
  const toast = useToast()
  const inputId = useId()
  const [draft, setDraft] = useState('')
  const sites = settings.tabSleepExceptions
  const save = (next: string[]): void => {
    update({ tabSleepExceptions: next }).catch((err: unknown) => toast.show({ tone: 'error', message: errorText(err) }))
  }
  const add = (e: FormEvent): void => {
    e.preventDefault()
    const next = addKeepActive(sites, draft)
    if (!next) {
      toast.show({ tone: 'error', message: t(siteOfHost(draft) ? 'settings.general.keepActive.duplicate' : 'settings.general.keepActive.invalid') })
      return
    }
    save(next)
    setDraft('')
  }
  return (
    <>
      <Row anchor="keep-active" title={t('settings.general.keepActive')} description={sites.length ? t('settings.general.keepActive.description') : t('settings.general.keepActive.none')} htmlFor={inputId} stack>
        <form className="sp-inline-add" onSubmit={add}>
          <TextInput id={inputId} value={draft} placeholder="example.com" spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(e) => setDraft(e.target.value)} />
          <Button size="sm" variant="secondary" type="submit" icon={<Plus />} disabled={!draft.trim()}>
            {t('settings.general.keepActive.add')}
          </Button>
        </form>
      </Row>
      {sites.map((site) => (
        <Row key={site} icon={<Globe />} title={site}>
          <Button size="sm" variant="ghost" aria-label={t('privacyPack.exception.removeLabel', { host: site })} onClick={() => save(sites.filter((s) => s !== site))}>
            {t('privacyPack.exception.remove')}
          </Button>
        </Row>
      ))}
    </>
  )
}
