/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ReactElement } from 'react'
import { Archive, Eye, EyeOff, Trash2 } from 'lucide-react'
import type { MessageKey } from '@shared/i18n/core'
import { useT } from '../../i18n/useT'

// SH-32b: what a private window does, on its new tab, in place of the ideas
// card and pack cards: what is gone when it closes, what stays, and who can
// still see what you do. Every line holds for Atelier's private windows: an
// in-memory partition per window (cookies, site data, cache), no history,
// closed tabs or restore, site settings in memory only, third-party cookies
// blocked, chats always private, and no activity memory, quick decisions or
// packs. Downloads and bookmarks are written as in any window.

const GONE: readonly MessageKey[] = ['tabs.newTab.private.gone.pages', 'tabs.newTab.private.gone.cookies', 'tabs.newTab.private.gone.sites', 'tabs.newTab.private.gone.chats']
const KEPT: readonly MessageKey[] = ['tabs.newTab.private.kept.downloads', 'tabs.newTab.private.kept.bookmarks']
const SEEN: readonly MessageKey[] = ['tabs.newTab.private.seen.sites', 'tabs.newTab.private.seen.network']
const COLUMNS = [
  { heading: 'tabs.newTab.private.gone', Icon: Trash2, keys: GONE },
  { heading: 'tabs.newTab.private.kept', Icon: Archive, keys: KEPT },
  { heading: 'tabs.newTab.private.seen', Icon: Eye, keys: SEEN },
] as const satisfies readonly { heading: MessageKey; Icon: typeof Eye; keys: readonly MessageKey[] }[]

export function PrivateWindowCard(): ReactElement {
  const t = useT()
  const list = (keys: readonly MessageKey[]): ReactElement => (
    <ul className="nt-private__list">
      {keys.map((key) => (
        <li key={key}>{t(key)}</li>
      ))}
    </ul>
  )
  return (
    <section className="nt-private" aria-labelledby="nt-private-title">
      <header className="nt-private__head">
        <span className="nt-private__badge" aria-hidden="true">
          <EyeOff />
        </span>
        <div className="nt-private__intro">
          <h2 id="nt-private-title" className="nt-private__title">
            {t('tabs.newTab.private.title')}
          </h2>
          <p className="nt-private__lead">{t('tabs.newTab.private.lead')}</p>
        </div>
      </header>
      {/* Three short columns, as Brave's three cards: what goes, what stays, who still sees. */}
      <div className="nt-private__cols">
        {COLUMNS.map(({ heading, Icon, keys }) => (
          <div key={heading} className="nt-private__col">
            <h3 className="nt-private__heading">
              <Icon aria-hidden="true" />
              {t(heading)}
            </h3>
            {list(keys)}
          </div>
        ))}
      </div>
      <p className="nt-private__foot">{t('tabs.newTab.private.protections')}</p>
    </section>
  )
}
