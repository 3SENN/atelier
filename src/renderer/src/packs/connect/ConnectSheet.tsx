/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The Connect sheet (docs/studio.md › Connections): where one of a pack's
// servers is. This computer, my network, the internet (an address, with Test),
// or another pack whose app serves that kind of server. Opened from a pack's
// page, the Studio, and by an app (atelier.connections.setUp, or a required
// connection that isn't set when it opens).
import { useEffect, useId, useMemo, useState, type ReactElement } from 'react'
import { parseConnectionUrl, reachAllows, type PackAddressClass, type PackConnectionTest, type PackServerOption } from '@shared/packConnections'
import { call, errorText } from '../../api'
import { useT } from '../../i18n/useT'
import { TextInput } from '../../settings/kit'
import { Button, SegmentedControl, Sheet, Spinner, StatusDot, useToast } from '../../ui'
import { useConnections } from './useConnections'

type Place = PackAddressClass | 'pack'

export interface ConnectSheetProps {
  packId: string
  draft: boolean
  /** The connection to set; null picks the first that needs it. */
  connectionId: string | null
  /** The app can't work without it (it opened over the app). */
  required: boolean
  onClose(): void
}

export function ConnectSheet({ packId, draft, connectionId, required, onClose }: ConnectSheetProps): ReactElement | null {
  const t = useT()
  const toast = useToast()
  const fieldId = useId()
  const { view } = useConnections(packId, draft)
  const connection = useMemo(() => {
    if (!view) return null
    return view.connections.find((c) => c.id === connectionId) ?? view.connections.find((c) => c.required && !c.url) ?? view.connections.find((c) => !c.url) ?? view.connections[0] ?? null
  }, [view, connectionId])
  const [place, setPlace] = useState<Place | null>(null)
  const [address, setAddress] = useState('')
  const [server, setServer] = useState<string | null>(null)
  const [servers, setServers] = useState<PackServerOption[] | null>(null)
  const [test, setTest] = useState<PackConnectionTest | 'running' | null>(null)
  const [busy, setBusy] = useState<'save' | 'clear' | null>(null)

  // Start from what fills it now, else the suggestion, else this computer.
  useEffect(() => {
    if (!connection || place !== null) return
    const from = connection.url ?? connection.suggest
    const parsed = from ? parseConnectionUrl(from) : null
    setPlace(connection.via === 'pack' ? 'pack' : (connection.via ?? (parsed?.ok ? (parsed.literal ?? 'internet') : 'local')))
    setAddress(connection.via === 'pack' ? '' : (connection.url ?? ''))
    setServer(connection.servedBy)
  }, [connection, place])

  useEffect(() => {
    if (!connection?.kind) return
    let live = true
    call('packConnections', 'servers', connection.kind)
      .then((list) => live && setServers(list))
      .catch(() => live && setServers([]))
    return () => {
      live = false
    }
  }, [connection?.kind])

  if (!view || !connection || place === null) return null

  const parsed = address.trim() ? parseConnectionUrl(address) : null
  const literal = parsed?.ok ? parsed.literal : null
  const mismatch = place === 'local' && literal && literal !== 'local' ? t('connections.connect.mismatch.local') : place === 'private' && literal === 'internet' ? t('connections.connect.mismatch.private') : null
  const problem = parsed && !parsed.ok ? errorFor(parsed.problem, t) : null
  // A place the pack's reach leaves out: it can be set, but it isn't used until the reach allows it.
  const outside = place !== 'pack' && !reachAllows(view.effective, place) ? t(view.effective === 'local' ? 'connections.connect.outsideReach.local' : 'connections.connect.outsideReach.private', { pack: view.name }) : null
  const canSave = place === 'pack' ? server !== null : parsed?.ok === true && !mismatch
  const placeholder = place === 'local' ? t('connections.connect.placeholder.local') : place === 'private' ? t('connections.connect.placeholder.private') : t('connections.connect.placeholder.internet')
  const hint = place === 'pack' ? t('connections.connect.hint.pack', { kind: connection.kind ?? '' }) : t(`connections.connect.hint.${place}`)

  const runTest = async (): Promise<void> => {
    if (!parsed?.ok) return
    setTest('running')
    try {
      setTest(await call('packConnections', 'test', parsed.url))
    } catch (err) {
      setTest({ ok: false, status: null, where: null, error: errorText(err), ms: 0 })
    }
  }

  const save = async (clear = false): Promise<void> => {
    setBusy(clear ? 'clear' : 'save')
    try {
      const choice = clear ? null : place === 'pack' ? { pack: server as string } : { url: address.trim() }
      await call('packConnections', 'set', packId, draft, connection.id, choice)
      toast.show({ message: clear ? t('connections.connect.cleared', { name: connection.name }) : t('connections.connect.saved', { name: connection.name }) })
      onClose()
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    } finally {
      setBusy(null)
    }
  }

  const places: Place[] = connection.kind ? ['local', 'private', 'internet', 'pack'] : ['local', 'private', 'internet']
  return (
    <Sheet
      open
      onClose={onClose}
      size="md"
      className="pk-connect"
      title={t('connections.connect.title', { name: connection.name })}
      description={connection.description ?? t('connections.connect.description', { pack: view.name })}
      footer={
        connection.managed ? (
          <Button onClick={onClose}>{t('connections.connect.close')}</Button>
        ) : (
          <>
            {connection.url && (
              <Button variant="ghost" className="pk-connect__disconnect" loading={busy === 'clear'} onClick={() => void save(true)}>
                {t('connections.connect.disconnect')}
              </Button>
            )}
            <Button onClick={onClose}>{t('connections.connect.cancel')}</Button>
            <Button variant="primary" disabled={!canSave} loading={busy === 'save'} onClick={() => void save()}>
              {t('connections.connect.save')}
            </Button>
          </>
        )
      }
    >
      <div className="pk-connect__body">
        {required && <p className="pk-connect__required">{t('connections.connect.required', { pack: view.name })}</p>}
        {connection.managed ? (
          <p className="pk-small">{t('connections.connect.managedNote', { url: connection.url ?? '' })}</p>
        ) : (
          <>
            <div className="pk-connect__field">
              <span className="pk-connect__label">{t('connections.connect.place')}</span>
              <SegmentedControl
                label={t('connections.connect.place')}
                fullWidth
                value={place}
                options={places.map((p) => ({ value: p, label: t(`connections.connect.place.${p}`) }))}
                onChange={(p) => {
                  setPlace(p)
                  setTest(null)
                }}
              />
              <p className="pk-muted pk-small">{hint}</p>
            </div>
            {place === 'pack' ? (
              <PackServers servers={servers} kind={connection.kind ?? ''} value={server} onChange={setServer} />
            ) : (
              <div className="pk-connect__field">
                <label className="pk-connect__label" htmlFor={fieldId}>
                  {t('connections.connect.address')}
                </label>
                <div className="pk-connect__row">
                  <TextInput
                    id={fieldId}
                    data-autofocus
                    value={address}
                    placeholder={placeholder}
                    spellCheck={false}
                    autoComplete="off"
                    invalid={Boolean(problem || mismatch)}
                    onChange={(e) => {
                      setAddress(e.target.value)
                      setTest(null)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && canSave) void save()
                    }}
                  />
                  <Button size="sm" variant="secondary" disabled={!parsed?.ok || test === 'running'} onClick={() => void runTest()}>
                    {t('connections.connect.test')}
                  </Button>
                </div>
                {connection.suggest && connection.suggest !== address.trim() && (
                  <p className="pk-connect__suggest pk-small">
                    <span>{t('connections.connect.suggest', { url: connection.suggest })}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setAddress(connection.suggest ?? '')
                        const s = parseConnectionUrl(connection.suggest ?? '')
                        if (s.ok) setPlace(s.literal ?? place)
                        setTest(null)
                      }}
                    >
                      {t('connections.connect.useSuggestion')}
                    </Button>
                  </p>
                )}
                {(problem || mismatch) && <p className="pk-connect__problem pk-small">{problem ?? mismatch}</p>}
                <TestResult test={test} />
              </div>
            )}
            {outside && <p className="pk-connect__note pk-small">{outside}</p>}
            {connection.sockets && <p className="pk-muted pk-small">{t('connections.sockets')}</p>}
          </>
        )}
      </div>
    </Sheet>
  )
}

function errorFor(problem: 'invalid' | 'scheme' | 'credentials' | 'ipv6' | 'query' | 'insecure', t: ReturnType<typeof useT>): string {
  return t(`connections.connect.problem.${problem}`)
}

function TestResult({ test }: { test: PackConnectionTest | 'running' | null }): ReactElement | null {
  const t = useT()
  if (test === null) return null
  if (test === 'running') return <p className="pk-connect__test pk-small" role="status"><Spinner size={12} /></p>
  return (
    <p className={`pk-connect__test pk-small pk-connect__test--${test.ok ? 'ok' : 'bad'}`} role="status">
      <StatusDot status={test.ok ? 'success' : 'error'} label="" pulse={false} />
      {test.ok ? t(`connections.connect.testOk.${test.where ?? 'internet'}`, { status: test.status ?? 0, ms: test.ms }) : t('connections.connect.testFailed', { reason: test.error ?? '' })}
    </p>
  )
}

function PackServers({ servers, kind, value, onChange }: { servers: PackServerOption[] | null; kind: string; value: string | null; onChange(id: string): void }): ReactElement {
  const t = useT()
  if (servers === null) return <Spinner size={14} />
  if (servers.length === 0) return <p className="pk-muted pk-small">{t('connections.connect.noPacks', { kind })}</p>
  return (
    <div className="pk-connect__packs" role="radiogroup" aria-label={t('connections.connect.pick')}>
      {servers.map((s) => (
        <label key={s.packId} className="pk-connect__pack">
          <input type="radio" name="pk-connect-pack" checked={value === s.packId} onChange={() => onChange(s.packId)} />
          <span className="pk-connect__packName">{s.name}</span>
          <span className="pk-thing__kind">{s.running ? t('connections.connect.serving') : t('connections.connect.notServing')}</span>
        </label>
      ))}
    </div>
  )
}
