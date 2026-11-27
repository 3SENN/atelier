/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// What a phone asks here before it happens (the phone link): a task it wants
// to hand over, Your details for a form on it, or, when your companion wants
// it, where the phone is. One question at a time, oldest first; one nobody
// answers before the phone gives up counts as no (main decides that).
import { useEffect, useState, type ReactElement } from 'react'
import type { PhoneLinkAsk, PhoneLinkAskAnswer } from '@shared/phoneLink'
import { call, errorText } from '../api'
import { useT } from '../i18n/useT'
import { Button, Dialog, toast } from '../ui'
import { usePhoneAsks } from './store'
import './phoneLink.css'

function useSecondsLeft(until: number | undefined): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!until) return
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [until])
  return until ? Math.max(0, Math.round((until - now) / 1000)) : 0
}

export function formatCountdown(seconds: number): string {
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

export function PhoneLinkPrompts(): ReactElement | null {
  const t = useT()
  const asks = usePhoneAsks()
  const ask: PhoneLinkAsk | undefined = asks[0]
  const left = useSecondsLeft(ask?.until)
  if (!ask) return null

  const answer = (a: PhoneLinkAskAnswer): void => {
    void call('phoneLink', 'answer', ask.id, a).catch((err: unknown) => toast.show({ tone: 'error', message: errorText(err) }))
  }
  const phone = ask.phoneName
  const title = ask.kind === 'task' ? t('phoneLink.ask.task.title', { phone }) : ask.kind === 'details' ? t('phoneLink.ask.details.title', { phone }) : t('phoneLink.ask.location.title', { phone })
  const footer =
    ask.kind === 'details' ? (
      <>
        <Button variant="ghost" onClick={() => answer('deny')}>
          {t('phoneLink.ask.deny')}
        </Button>
        <Button variant="secondary" onClick={() => answer('always')}>
          {t('phoneLink.ask.details.always')}
        </Button>
        <Button variant="primary" data-autofocus onClick={() => answer('once')}>
          {t('phoneLink.ask.details.once')}
        </Button>
      </>
    ) : (
      <>
        <Button variant="ghost" onClick={() => answer('deny')}>
          {t('phoneLink.ask.deny')}
        </Button>
        <Button variant="primary" data-autofocus onClick={() => answer('once')}>
          {ask.kind === 'task' ? t('phoneLink.ask.task.start') : t('phoneLink.ask.allow')}
        </Button>
      </>
    )
  return (
    <Dialog open onClose={() => answer('deny')} title={title} size="md" role="alertdialog" footer={footer} className="pl-ask">
      <div className="pl-ask__body" data-phone-ask={ask.kind}>
        {ask.kind === 'task' && (
          <>
            <p className="pl-ask__quote">{ask.title}</p>
            {ask.detail && ask.detail !== ask.title && <p className="pl-ask__detail">{ask.detail}</p>}
            {ask.host && <p className="pl-ask__detail">{t('phoneLink.ask.details.on', { host: ask.host })}</p>}
            <p className="pl-ask__note">{t('phoneLink.ask.task.body')}</p>
          </>
        )}
        {ask.kind === 'details' && (
          <>
            <p className="pl-ask__quote">{t('phoneLink.ask.details.for', { reason: ask.title })}</p>
            {ask.host && <p className="pl-ask__detail">{t('phoneLink.ask.details.on', { host: ask.host })}</p>}
            <p className="pl-ask__note">{t('phoneLink.ask.details.body')}</p>
          </>
        )}
        {ask.kind === 'location' && (
          <>
            <p className="pl-ask__quote">{ask.title}</p>
            <p className="pl-ask__note">{t('phoneLink.ask.location.body')}</p>
          </>
        )}
        <p className="pl-ask__closes" aria-live="off">
          {t('phoneLink.ask.closes', { time: formatCountdown(left) })}
        </p>
      </div>
    </Dialog>
  )
}
