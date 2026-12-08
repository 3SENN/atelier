/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// A playtest's pictures in the chat (docs/studio.md › Checks, BS-09): what
// test_pack saw, under the step that took them. The log carries only the
// run's id; the pictures are read from the draft's kept runs, so a long chat
// stays small, and they go when the draft does.
import { useEffect, useState, type ReactElement } from 'react'
import { Clapperboard } from 'lucide-react'
import type { StudioRun } from '@shared/studio'
import { call } from '../api'
import type { LogCardProps } from '../chat/cards/registry'
import { useT } from '../i18n/useT'
import { StatusDot, cx } from '../ui'
import '../packs/packs.css'
import './studio.css'

export function PackTestedCard({ item }: LogCardProps<'pack-tested'>): ReactElement {
  const t = useT()
  // undefined while it loads; null once the run is gone.
  const [run, setRun] = useState<StudioRun | null | undefined>(undefined)
  const [picked, setPicked] = useState<number | null>(null)
  useEffect(() => {
    let live = true
    call('studio', 'frames', item.packId, item.run)
      .then((value) => live && setRun(value))
      .catch(() => live && setRun(null))
    return () => {
      live = false
    }
  }, [item.packId, item.run])

  const title = item.app ? t('studio.tested.played', { name: item.app }) : t('studio.tested.drawn', { name: item.name })
  const frames = run?.frames ?? []
  const big = picked !== null ? frames[picked] : undefined
  return (
    <section className="pk-chat-card studio-tested" role="group" aria-label={`${t('studio.tested.eyebrow')}: ${title}`}>
      <div className="pk-chat-card__head">
        <Clapperboard aria-hidden="true" />
        <span className="pk-chat-card__eyebrow">{t('studio.tested.eyebrow')}</span>
        <span className="pk-chat-card__title">{title}</span>
        <span className={cx('studio-state', !item.ok && 'studio-state--problem')}>
          <StatusDot status={item.ok ? 'success' : 'error'} label="" pulse={false} />
          {item.ok ? t('studio.tested.ok') : t('studio.tested.problems')}
        </span>
      </div>
      {run === undefined ? (
        <ul className="studio-tested__strip" aria-busy="true" aria-label={t('studio.tested.loading')}>
          {Array.from({ length: Math.min(item.count, 8) }, (_, i) => (
            <li key={i} className="studio-tested__thumb studio-tested__thumb--empty" />
          ))}
        </ul>
      ) : frames.length === 0 ? (
        <p className="pk-foot">{t('studio.tested.gone')}</p>
      ) : (
        <>
          <ul className="studio-tested__strip" aria-label={t('studio.tested.pictures', { count: frames.length })}>
            {frames.map((frame, i) => (
              <li key={`${i}:${frame.label}`}>
                <button type="button" className="studio-tested__thumb" aria-pressed={picked === i} title={frame.label} onClick={() => setPicked(picked === i ? null : i)}>
                  <img src={frame.src} alt={frame.label} draggable={false} />
                  <span>{frame.label}</span>
                </button>
              </li>
            ))}
          </ul>
          {big && (
            <figure className="studio-tested__big">
              <img src={big.src} alt={big.label} />
              <figcaption>{big.label}</figcaption>
            </figure>
          )}
        </>
      )}
    </section>
  )
}
