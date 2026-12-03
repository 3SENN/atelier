/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Featured on Browse (PK-20): the packs that come with the browser, at the
// top, before any index is read, so they're there offline and with no index
// added. Add switches one on in a click (it ships inside the app, signed with
// it, so there's nothing to review); once added it opens from here, and where
// its files are (Open with).
import { useEffect, useState, type ReactElement } from 'react'
import { Check, Plus } from 'lucide-react'
import type { FeaturedPackView, PacksState } from '@shared/packs'
import { call, errorText } from '../api'
import { t } from '../i18n/useT'
import { Badge, Button, useToast } from '../ui'

export function FeaturedPacks({ state, search }: { state: PacksState; search: string }): ReactElement | null {
  const toast = useToast()
  const [items, setItems] = useState<FeaturedPackView[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  // Read again when the packs change: Add, Remove or a switch elsewhere moves a card's state.
  const packsKey = state.packs.map((p) => `${p.id}:${p.enabled ? 1 : 0}`).join(' ')
  useEffect(() => {
    let live = true
    void call('packs', 'featured')
      .then((list) => {
        if (live) setItems(list)
      })
      .catch(() => {
        if (live) setItems([])
      })
    return () => {
      live = false
    }
  }, [packsKey])

  const q = search.trim().toLowerCase()
  const shown = (items ?? []).filter((f) => !q || `${f.name} ${f.description} ${f.opens.join(' ')}`.toLowerCase().includes(q))
  if (shown.length === 0) return null

  const open = (f: FeaturedPackView): void => {
    const app = f.apps[0]
    if (app) void call('packs', 'openApp', f.id, app.id).catch((err: unknown) => toast.show({ tone: 'error', message: errorText(err) }))
  }

  const add = async (f: FeaturedPackView): Promise<void> => {
    setBusy(f.id)
    try {
      await call('packs', 'addFeatured', f.id)
      toast.show({ tone: 'success', message: t('packs.featured.added', { name: f.name }), ...(f.apps[0] ? { action: { label: t('packs.featured.open'), onAction: () => open(f) } } : {}) })
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="pk-section" aria-labelledby="pk-featured-title">
      <h2 className="pk-section__title" id="pk-featured-title">
        {t('packs.featured.title')}
      </h2>
      <p className="pk-muted pk-small">{t('packs.featured.subtitle')}</p>
      <ul className="pk-browse">
        {shown.map((f) => (
          <li key={f.id} className="pk-browse__card">
            <div className="pk-browse__art" style={{ background: `color-mix(in srgb, ${f.color} 28%, var(--surface-2, transparent))` }} aria-hidden />
            <div className="pk-browse__body">
              <span className="pk-item__name">{f.name}</span>
              <span className="pk-browse__meta">
                <Badge tone="accent">{t('packs.browse.kindLabel.app')}</Badge>
                <span className="pk-muted pk-small">{t(`packs.browse.category.${f.category}`)}</span>
                {f.added && f.enabled && <Badge tone="success">{t('packs.browse.installed')}</Badge>}
              </span>
              <span className="pk-item__summary pk-browse__text">{f.description}</span>
              {f.opens.length > 0 && <span className="pk-item__summary">{t('packs.featured.opens', { types: f.opens.slice(0, 6).join(', ') })}</span>}
              <div className="pk-browse__actions">
                {f.added && f.enabled ? (
                  <Button size="sm" variant="secondary" icon={<Check />} onClick={() => open(f)}>
                    {t('packs.featured.open')}
                  </Button>
                ) : (
                  <Button size="sm" variant="primary" icon={<Plus />} loading={busy === f.id} onClick={() => void add(f)}>
                    {f.added ? t('packs.featured.turnOn') : t('packs.featured.add')}
                  </Button>
                )}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
