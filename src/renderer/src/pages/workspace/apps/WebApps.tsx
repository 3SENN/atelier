/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Websites saved as apps (WA-01) in Workspace › Apps: the saved apps kept
// live for the launcher's menus, and the sites you visit a lot that aren't
// apps yet, as a short row under the grid, each one a click from being an
// app. They stay web addresses.
import { useEffect, useState, type ReactElement } from 'react'
import { Plus } from 'lucide-react'
import type { WebApp, WebAppSuggestion } from '@shared/webApps'
import { call, errorText, useAppEvent } from '../../../api'
import { t } from '../../../i18n/useT'
import { useSiteIcons } from '../../welcome/Connectors'
import { Spinner, toast } from '../../../ui'
import { WebAppIcon } from '../../../apps/WebAppIcon'

/** The saved web apps, kept live (null until loaded). */
export function useWebApps(): WebApp[] | null {
  const [apps, setApps] = useState<WebApp[] | null>(null)
  useEffect(() => {
    call('webApps', 'list').then(setApps, () => setApps([]))
  }, [])
  useAppEvent('web-apps', (e) => setApps(e.items))
  return apps
}

/** The sites worth saving, refreshed whenever the saved apps change. */
export function useSuggestedSites(): WebAppSuggestion[] {
  const [suggested, setSuggested] = useState<WebAppSuggestion[]>([])
  const refresh = (): void => void call('webApps', 'suggestions').then(setSuggested, () => setSuggested([]))
  useEffect(refresh, [])
  useAppEvent('web-apps', refresh)
  return suggested
}

/** At most this many suggestions show: a hint, not a second list. */
const SUGGESTIONS_SHOWN = 4

/** "Sites you use a lot": a row of sites, each saved as an app with one click. Nothing when there are none. */
export function SuggestedSites({ suggested }: { suggested: WebAppSuggestion[] }): ReactElement | null {
  const shown = suggested.slice(0, SUGGESTIONS_SHOWN)
  const icons = useSiteIcons(shown.map((s) => s.host))
  const [saving, setSaving] = useState<string | null>(null)
  if (shown.length === 0) return null
  const save = async (s: WebAppSuggestion): Promise<void> => {
    setSaving(s.url)
    try {
      const app = await call('webApps', 'saveUrl', s.url, s.title)
      toast.show({ message: t('platform.webApps.saved', { name: app.name }), tone: 'success' })
    } catch (err) {
      toast.show({ message: errorText(err), tone: 'error' })
    } finally {
      setSaving(null)
    }
  }
  return (
    <section className="al-suggest" aria-labelledby="al-suggest-title">
      <h3 className="al-suggest__title" id="al-suggest-title">
        {t('platform.webApps.suggested')}
      </h3>
      <ul className="al-suggest__list">
        {shown.map((s) => (
          <li key={s.url}>
            <button
              type="button"
              className="al-suggest__site"
              disabled={saving !== null}
              aria-busy={saving === s.url || undefined}
              title={s.host.replace(/^www\./, '')}
              aria-label={t('platform.webApps.saveNamed', { name: s.title })}
              onClick={() => void save(s)}
            >
              <span className="al-suggest__icon" aria-hidden="true">
                <WebAppIcon name={s.title} icon={icons[s.host] ?? null} />
              </span>
              <span className="al-suggest__name">{s.title}</span>
              {saving === s.url ? <Spinner size={12} /> : <Plus className="al-suggest__plus" aria-hidden />}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
