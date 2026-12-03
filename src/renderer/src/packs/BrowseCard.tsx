/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// One entry of a community index on Browse (docs/apps.md › The community
// index): its picture (fetched by main, so the page reaches no other site),
// washed in its colour while it loads or when it has none, its name and what
// it does, one line with what it is and who made it (and that you have it),
// and Get, Review update or Open. Get and Review update open the same review
// as every other way in, which has its version and size under Details.
import { useEffect, useState, type ReactElement } from 'react'
import type { PackIndexEntry } from '@shared/packs'
import { call } from '../api'
import { t } from '../i18n/useT'
import { Button } from '../ui'

export function BrowseCard({ entry, busy, onInstall, onOpen }: { entry: PackIndexEntry; busy: boolean; onInstall(): void; onOpen?: () => void }): ReactElement {
  const [image, setImage] = useState<string | null>(null)
  useEffect(() => {
    if (!entry.hasImage) return
    let live = true
    void call('packs', 'browseImage', entry.indexUrl, entry.id)
      .then((data) => {
        if (live) setImage(data)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [entry.indexUrl, entry.id, entry.hasImage])

  const installed = entry.installedVersion !== null
  const newer = installed && entry.installedVersion !== entry.version
  const wash = entry.color ?? 'var(--accent)'
  const line = [t(`packs.browse.kindLabel.${entry.kind}`), entry.author ? t('packs.browse.by', { author: entry.author }) : null, installed && !newer ? t('packs.browse.installed') : null].filter(Boolean).join(' · ')
  return (
    <li className="pk-browse__card">
      <div className="pk-browse__art" style={{ background: `color-mix(in srgb, ${wash} 28%, var(--surface-2, transparent))` }} aria-hidden>
        {image && <img src={image} alt="" />}
      </div>
      <div className="pk-browse__body">
        <span className="pk-browse__name">{entry.name}</span>
        <span className="pk-browse__line">{line}</span>
        {entry.description && <span className="pk-browse__text">{entry.description}</span>}
        <div className="pk-browse__actions">
          {installed && !newer ? (
            onOpen ? (
              <Button size="sm" variant="secondary" onClick={onOpen}>
                {t('packs.row.open')}
              </Button>
            ) : null
          ) : (
            <Button size="sm" variant="secondary" loading={busy} onClick={onInstall}>
              {newer ? t('packs.browse.update') : t('packs.browse.install')}
            </Button>
          )}
        </div>
      </div>
    </li>
  )
}
