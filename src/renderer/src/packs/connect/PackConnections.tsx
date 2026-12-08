/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// A pack's Connections and how far it may reach (docs/studio.md ›
// Connections), on its page and in the Studio's Connect section: each server
// it needs, where it is now, Connect… to choose; then the reach, with what the
// organisation allows and the hosts the reach leaves out.
import { useState, type ReactElement } from 'react'
import { PACK_REACHES, type PackConnectionState, type PackConnectionsView, type PackReach } from '@shared/packConnections'
import { call, errorText } from '../../api'
import { useT } from '../../i18n/useT'
import { Badge, Button, SegmentedControl, useToast } from '../../ui'
import { ConnectSheet } from './ConnectSheet'
import { useConnections } from './useConnections'

const REACH_ORDER: Record<PackReach, number> = { local: 0, private: 1, any: 2 }

export function PackConnections({ packId, draft, showEmpty = false }: { packId: string; draft: boolean; showEmpty?: boolean }): ReactElement | null {
  const t = useT()
  const { view } = useConnections(packId, draft)
  const [editing, setEditing] = useState<string | null>(null)
  if (!view) return null
  const reaches = view.connections.length > 0 || view.listed.length > 0
  if (!reaches && !showEmpty) return null
  return (
    <>
      {view.connections.length > 0 && (
        <section className="pk-block" aria-label={t('connections.title')}>
          <h4 className="pk-block__title">{t('connections.title')}</h4>
          <p className="pk-muted pk-small">{t('connections.intro', { name: view.name })}</p>
          <ul className="pk-things">
            {view.connections.map((c) => (
              <ConnectionRow key={c.id} connection={c} onEdit={() => setEditing(c.id)} />
            ))}
          </ul>
        </section>
      )}
      <ReachBlock view={view} />
      {editing && <ConnectSheet packId={packId} draft={draft} connectionId={editing} required={false} onClose={() => setEditing(null)} />}
    </>
  )
}

/** Where a filled connection is, in words. */
export function connectionPlace(c: PackConnectionState, t: ReturnType<typeof useT>): string {
  if (c.via === 'pack') return t('connections.where.pack', { name: c.servedName ?? c.servedBy ?? '' })
  if (c.via === 'local') return t('connections.where.local')
  if (c.via === 'private') return t('connections.where.private')
  if (c.via === 'internet') return t('connections.where.internet')
  return t('connections.where.unknown')
}

function ConnectionRow({ connection: c, onEdit }: { connection: PackConnectionState; onEdit(): void }): ReactElement {
  const t = useT()
  const blocked = c.blocked === 'reach' ? t('connections.blocked.reach') : c.blocked === 'insecure' ? t('connections.blocked.insecure') : c.blocked === 'waiting' ? t('connections.blocked.waiting', { name: c.servedName ?? c.servedBy ?? '' }) : c.blocked === 'resolving' ? t('connections.blocked.resolving') : null
  return (
    <li className="pk-thing pk-conn" data-connection={c.id}>
      <span className="pk-conn__text">
        <span className="pk-conn__name">
          {c.name}
          {c.required && !c.url && <Badge tone="warning">{t('connections.needed')}</Badge>}
        </span>
        {c.url ? (
          <span className="pk-conn__where">
            <code className="pk-conn__url">{c.url}</code>
            <span>{connectionPlace(c, t)}</span>
          </span>
        ) : (
          <span className="pk-thing__kind">{c.description ?? t('connections.notSet')}</span>
        )}
        {blocked && <span className="pk-conn__blocked">{blocked}</span>}
      </span>
      {c.managed ? (
        <Badge tone="neutral">{t('connections.managed')}</Badge>
      ) : (
        <Button size="sm" variant={c.url ? 'ghost' : 'secondary'} onClick={onEdit}>
          {c.url ? t('connections.change') : t('connections.connect')}
        </Button>
      )}
    </li>
  )
}

function ReachBlock({ view }: { view: PackConnectionsView }): ReactElement {
  const t = useT()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const allowed = (r: PackReach): boolean => view.policyReach === null || REACH_ORDER[r] <= REACH_ORDER[view.policyReach]
  const shown: PackReach = REACH_ORDER[view.reach] <= REACH_ORDER[view.effective] ? view.reach : view.effective
  const pick = async (reach: PackReach): Promise<void> => {
    if (reach === view.reach || busy) return
    setBusy(true)
    try {
      await call('packConnections', 'setReach', view.packId, view.draft, reach)
      toast.show({ message: t(`connections.reach.saved.${reach}`, { name: view.name }) })
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    } finally {
      setBusy(false)
    }
  }
  const hint = shown === 'local' ? t('connections.reach.localHint') : shown === 'private' ? t('connections.reach.privateHint') : t('connections.reach.anyHint')
  return (
    <section className="pk-block pk-reach" aria-label={t('connections.reach.title')}>
      <h4 className="pk-block__title">{t('connections.reach.title')}</h4>
      <SegmentedControl
        label={t('connections.reach.label', { name: view.name })}
        value={shown}
        disabled={busy}
        options={PACK_REACHES.map((r) => ({ value: r, label: t(`connections.reach.${r}`), disabled: !allowed(r) }))}
        onChange={(r) => void pick(r)}
      />
      <p className="pk-muted pk-small">{hint}</p>
      {view.policyReach && <p className="pk-small pk-reach__policy">{t(`connections.reach.policy.${view.policyReach}`)}</p>}
      {view.notReached.length > 0 && (
        <div className="pk-reach__left">
          <h5 className="pk-reach__title">{t('connections.reach.notReached')}</h5>
          <ul className="pk-things">
            {view.notReached.map((h) => (
              <li key={h.host} className="pk-thing">
                <span className="pk-thing__text">
                  <code>{h.host}</code>
                  <span className="pk-thing__kind">{t(`connections.reach.leftOut.${h.where ?? 'unknown'}`)}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
