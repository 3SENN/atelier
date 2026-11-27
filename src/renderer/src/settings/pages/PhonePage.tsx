/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Settings › Your phone (the phone link): pair a phone with the QR code or
// the six-digit code, shown big while the window is open; the paired phones
// with when they were last seen, what each may do here, and Unpair; the
// tasks handed either way; and this computer's name, address and
// certificate as the phone sees them.
import { useEffect, useState, type ReactElement } from 'react'
import { ChevronDown, ChevronRight, Smartphone, X } from 'lucide-react'
import { type PairedPhoneView, type PhoneLinkStatus, type PhoneSwitchName, type PhoneSwitches, type PhoneTaskView } from '@shared/phoneLink'
import type { MessageKey } from '@shared/i18n/core'
import { chatUrl } from '@shared/url'
import { call, errorText } from '../../api'
import { useT } from '../../i18n/useT'
import { formatCountdown } from '../../phoneLink/PhoneLinkPrompts'
import { refreshPhoneLink, setPhoneLinkStatus, usePhoneLink } from '../../phoneLink/store'
import '../../phoneLink/phoneLink.css'
import { Button, RelativeTime, Select, StatusDot, confirm, toast } from '../../ui'
import { Card, Notice, PageHeader, PageSkeleton, Row, Section, SwitchRow, TextInput } from '../kit'

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

const run = async (action: () => Promise<PhoneLinkStatus | void>): Promise<void> => {
  try {
    const next = await action()
    if (next) setPhoneLinkStatus(next)
  } catch (err) {
    toast.show({ tone: 'error', message: errorText(err) })
  }
}

function Pairing({ status }: { status: PhoneLinkStatus }): ReactElement {
  const t = useT()
  const pairing = status.pairing
  const now = useNow(pairing !== null)
  const [starting, setStarting] = useState(false)
  if (!pairing) {
    return (
      <Section title={t('phoneLink.pair.title')} note={t('phoneLink.pair.note')}>
        <Card>
          <Row title={t('phoneLink.pair.start')} description={!status.address ? t('phoneLink.pair.noNetwork') : undefined} icon={<Smartphone size={16} />}>
            <Button
              variant="primary"
              disabled={starting}
              onClick={() => {
                setStarting(true)
                void run(() => call('phoneLink', 'openPairing')).finally(() => setStarting(false))
              }}
            >
              {t('phoneLink.pair.start')}
            </Button>
          </Row>
        </Card>
        {status.error && <Notice tone="error">{t('phoneLink.pair.failed', { message: status.error })}</Notice>}
        {!status.persistent && <Notice tone="warning">{t('phoneLink.pair.notKept')}</Notice>}
      </Section>
    )
  }
  const left = Math.max(0, Math.round((pairing.until - now) / 1000))
  return (
    <Section title={t('phoneLink.pair.title')} note={t('phoneLink.pair.note')}>
      <Card className="pl-pair">
        <div className="pl-pair__body" data-settings-anchor="phone-pairing">
          {pairing.qr && (
            <figure className="pl-pair__qr">
              <img src={pairing.qr} alt={t('phoneLink.pair.qrAlt')} width={220} height={220} draggable={false} />
              <figcaption>{t('phoneLink.pair.scan')}</figcaption>
            </figure>
          )}
          <div className="pl-pair__code">
            <p className="pl-pair__label">{t('phoneLink.pair.or')}</p>
            <p className="pl-pair__digits" aria-live="polite" data-phone-code={pairing.code}>
              <span>{pairing.code.slice(0, 3)}</span>
              <span>{pairing.code.slice(3)}</span>
            </p>
            <p className="pl-pair__meta">{pairing.address ? t('phoneLink.pair.address', { address: pairing.address }) : t('phoneLink.pair.noNetwork')}</p>
            {pairing.failures > 0 && <p className="pl-pair__meta pl-pair__meta--warn">{t('phoneLink.pair.failures', { count: pairing.failures })}</p>}
            <div className="pl-pair__actions">
              <span className="pl-pair__meta">{t('phoneLink.pair.closes', { time: formatCountdown(left) })}</span>
              <Button variant="secondary" icon={<X />} onClick={() => void run(async () => call('phoneLink', 'closePairing'))}>
                {t('phoneLink.pair.stop')}
              </Button>
            </div>
          </div>
        </div>
      </Card>
    </Section>
  )
}

const SWITCH_KEYS: Record<Exclude<PhoneSwitchName, 'details'>, { title: MessageKey; description: MessageKey }> = {
  tabs: { title: 'phoneLink.switch.tabs', description: 'phoneLink.switch.tabs.description' },
  companion: { title: 'phoneLink.switch.companion', description: 'phoneLink.switch.companion.description' },
  approvals: { title: 'phoneLink.switch.approvals', description: 'phoneLink.switch.approvals.description' },
  engines: { title: 'phoneLink.switch.engines', description: 'phoneLink.switch.engines.description' },
  tasks: { title: 'phoneLink.switch.tasks', description: 'phoneLink.switch.tasks.description' },
  apps: { title: 'phoneLink.switch.apps', description: 'phoneLink.switch.apps.description' },
  sense: { title: 'phoneLink.switch.sense', description: 'phoneLink.switch.sense.description' },
}

function PhoneRow({ phone }: { phone: PairedPhoneView }): ReactElement {
  const t = useT()
  const [open, setOpen] = useState(false)
  const set = (name: PhoneSwitchName, value: boolean | PhoneSwitches['details']): void => void run(async () => call('phoneLink', 'setSwitch', phone.id, name, value))
  const unpair = async (): Promise<void> => {
    const sure = await confirm({ title: t('phoneLink.phones.unpairTitle', { phone: phone.name }), message: t('phoneLink.phones.unpairBody'), confirmLabel: t('phoneLink.phones.unpair'), destructive: true })
    if (sure) await run(() => call('phoneLink', 'unpair', phone.id))
  }
  const sub = phone.connected ? (phone.address ? t('phoneLink.phones.connectedFrom', { address: phone.address }) : t('phoneLink.phones.connected')) : phone.lastSeen ? null : t('phoneLink.phones.notSeen')
  return (
    <>
      <div className="sp-item pl-phone" data-phone-id={phone.id} data-connected={phone.connected ? '' : undefined}>
        <span className="sp-favicon" aria-hidden>
          <Smartphone size={14} />
        </span>
        <button type="button" className="sp-item__main" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="sp-item__title">
            <span className="sp-item__title-text">{phone.name}</span>
            {phone.connected && <StatusDot status="success" label={t('phoneLink.phones.connected')} size={7} />}
          </span>
          <span className="sp-item__sub">
            {sub ?? (
              <>
                {t('phoneLink.phones.lastSeen')} <RelativeTime value={phone.lastSeen ?? 0} />
              </>
            )}
          </span>
        </button>
        <div className="sp-item__actions">
          <Button size="sm" variant="ghost" icon={open ? <ChevronDown /> : <ChevronRight />} onClick={() => setOpen(!open)}>
            {t('phoneLink.phones.settings')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void unpair()}>
            {t('phoneLink.phones.unpair')}
          </Button>
        </div>
      </div>
      {open && (
        <div className="pl-phone__switches">
          {(Object.keys(SWITCH_KEYS) as Array<keyof typeof SWITCH_KEYS>).map((name) => (
            <SwitchRow key={name} label={t(SWITCH_KEYS[name].title)} description={t(SWITCH_KEYS[name].description)} checked={phone.switches[name]} onChange={(on) => set(name, on)} />
          ))}
          <Row title={t('phoneLink.switch.details')} description={t('phoneLink.switch.details.description')}>
            <Select
              aria-label={t('phoneLink.switch.details')}
              value={phone.switches.details}
              options={[
                { value: 'ask', label: t('phoneLink.details.ask') },
                { value: 'always', label: t('phoneLink.details.always') },
                { value: 'never', label: t('phoneLink.details.never') },
              ]}
              onChange={(value) => set('details', value)}
            />
          </Row>
        </div>
      )}
    </>
  )
}

const STATUS_KEYS: Record<PhoneTaskView['status'], MessageKey> = {
  running: 'phoneLink.tasks.status.running',
  done: 'phoneLink.tasks.status.done',
  needs_you: 'phoneLink.tasks.status.needsYou',
  blocked: 'phoneLink.tasks.status.blocked',
  limit: 'phoneLink.tasks.status.limit',
  stopped: 'phoneLink.tasks.status.stopped',
  failed: 'phoneLink.tasks.status.failed',
}

function Tasks({ status }: { status: PhoneLinkStatus }): ReactElement | null {
  const t = useT()
  const [goal, setGoal] = useState('')
  const [sending, setSending] = useState(false)
  const connected = status.phones.find((p) => p.connected && p.switches.tasks)
  if (status.tasks.length === 0 && !connected) return null
  const send = (): void => {
    const text = goal.trim()
    if (!text) return
    setSending(true)
    void run(async () => {
      await call('phoneLink', 'sendTask', text, null)
      setGoal('')
      await refreshPhoneLink()
    }).finally(() => setSending(false))
  }
  return (
    <Section title={t('phoneLink.tasks.title')}>
      <Card>
        {connected && (
          <Row title={t('phoneLink.tasks.send')} stack>
            <form
              className="pl-task-form"
              onSubmit={(e) => {
                e.preventDefault()
                send()
              }}
            >
              <TextInput value={goal} placeholder={t('phoneLink.tasks.placeholder')} aria-label={t('phoneLink.tasks.send')} maxLength={4000} onChange={(e) => setGoal(e.target.value)} />
              <Button type="submit" variant="primary" disabled={sending || !goal.trim()}>
                {t('phoneLink.tasks.sendButton')}
              </Button>
            </form>
          </Row>
        )}
        {status.tasks.map((task) => (
          <div key={task.id} className="sp-item" data-phone-task={task.status}>
            <span className="sp-item__main">
              <span className="sp-item__title">
                <span className="sp-item__title-text">{task.title}</span>
              </span>
              <span className="sp-item__sub sp-item__sub--wrap">
                {[task.place === 'here' ? t('phoneLink.tasks.fromPhone', { phone: task.phoneName }) : t('phoneLink.tasks.onPhone', { phone: task.phoneName }), t(STATUS_KEYS[task.status]), task.note].filter(Boolean).join(' · ')}
              </span>
            </span>
            <div className="sp-item__actions">
              {task.chatId && (
                <Button size="sm" variant="ghost" onClick={() => void call('pages', 'open', chatUrl(task.chatId as string))}>
                  {t('phoneLink.tasks.open')}
                </Button>
              )}
              {task.status === 'running' && (
                <Button size="sm" variant="ghost" onClick={() => void run(async () => call('phoneLink', 'stopTask', task.id))}>
                  {t('phoneLink.tasks.stop')}
                </Button>
              )}
            </div>
          </div>
        ))}
      </Card>
    </Section>
  )
}

export function PhonePage(): ReactElement {
  const t = useT()
  const status = usePhoneLink()
  useEffect(() => void refreshPhoneLink(), [])
  const header = <PageHeader title={t('phoneLink.title')} description={t('phoneLink.description')} />
  if (!status) {
    return (
      <>
        {header}
        <PageSkeleton label={t('settings.kit.loading')} rows={3} />
      </>
    )
  }
  return (
    <>
      {header}
      <Pairing status={status} />
      <Section title={t('phoneLink.phones.title')}>
        <Card>{status.phones.length === 0 ? <Row title={t('phoneLink.phones.none')} /> : status.phones.map((phone) => <PhoneRow key={phone.id} phone={phone} />)}</Card>
      </Section>
      <Tasks status={status} />
      <Section title={t('phoneLink.computer.title')}>
        <Card>
          <Row title={t('phoneLink.computer.name')}>
            <span className="pl-value">{status.computer.name}</span>
          </Row>
          <Row title={t('phoneLink.computer.address')} description={!status.running ? t('phoneLink.computer.idle') : status.bonjour === 'on' ? t('phoneLink.computer.found') : t('phoneLink.computer.typed')}>
            {status.address && status.port ? <span className="pl-value pl-value--mono">{`${status.address}:${status.port}`}</span> : null}
          </Row>
          {status.fingerprint && (
            <Row title={t('phoneLink.computer.fingerprint')} description={t('phoneLink.computer.fingerprint.description')} stack>
              <code className="pl-fingerprint">{status.fingerprint}</code>
            </Row>
          )}
        </Card>
      </Section>
    </>
  )
}
