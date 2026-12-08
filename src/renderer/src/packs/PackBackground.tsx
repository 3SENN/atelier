/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// What a pack does on its own on its page: its background jobs (how often,
// what each last did, Run now) and the websites the person let it reach
// (optionalPermissions.anyHost), each with Take back.
import { useState, type ReactElement } from 'react'
import type { PackSummary } from '@shared/packs'
import { call, errorText } from '../api'
import { useT } from '../i18n/useT'
import { Badge, Button, RelativeTime, useToast } from '../ui'

export function PackJobs({ pack }: { pack: PackSummary }): ReactElement | null {
  const t = useT()
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)
  if (pack.jobs.length === 0) return null
  const run = async (jobId: string): Promise<void> => {
    setBusy(jobId)
    try {
      await call('packs', 'runJob', pack.id, jobId)
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    } finally {
      setBusy(null)
    }
  }
  return (
    <section className="pk-block" aria-label={t('packs.detail.jobs')}>
      <h4 className="pk-block__title">{t('packs.detail.jobs')}</h4>
      <ul className="pk-things">
        {pack.jobs.map((j) => (
          <li key={j.id} className="pk-thing">
            <span className="pk-thing__text">
              <span>{j.name}</span>
              <span className="pk-thing__kind">{t('packs.detail.jobEvery', { minutes: j.every })}</span>
              <span className="pk-thing__kind">
                {j.lastRunAt === null ? (
                  t('packs.detail.jobNever')
                ) : (
                  <>
                    <RelativeTime value={j.lastRunAt} /> · {j.lastError ? t('packs.detail.jobError', { error: j.lastError }) : (j.lastSummary ?? '')}
                  </>
                )}
              </span>
            </span>
            <span className="pk-actions">
              {j.running && <Badge tone="neutral">{t('packs.detail.jobRunning')}</Badge>}
              <Button size="sm" variant="ghost" disabled={!pack.enabled || j.running} loading={busy === j.id} onClick={() => void run(j.id)}>
                {t('packs.detail.jobRun')}
              </Button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function PackWebsites({ pack }: { pack: PackSummary }): ReactElement | null {
  const t = useT()
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)
  if (pack.grantedHosts.length === 0) return null
  const revoke = async (host: string): Promise<void> => {
    setBusy(host)
    try {
      await call('packs', 'revokeHost', pack.id, host)
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    } finally {
      setBusy(null)
    }
  }
  return (
    <section className="pk-block" aria-label={t('packs.detail.websites')}>
      <h4 className="pk-block__title">{t('packs.detail.websites')}</h4>
      <p className="pk-muted pk-small">{t('packs.detail.websitesBody')}</p>
      <ul className="pk-things">
        {pack.grantedHosts.map((host) => (
          <li key={host} className="pk-thing">
            <span className="pk-thing__text">
              <span>{host}</span>
            </span>
            <span className="pk-actions">
              <Button size="sm" variant="ghost" loading={busy === host} onClick={() => void revoke(host)}>
                {t('packs.detail.revokeGranted')}
              </Button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
