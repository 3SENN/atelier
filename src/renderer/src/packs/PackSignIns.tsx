/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// A pack's sign-ins on its page (docs/apps.md › Apps for organisations):
// what each signs in to, where its token goes, who is signed in, and Sign in
// or Sign out. Atelier runs the sign-in in a tab and keeps the tokens in main;
// this page only ever learns the name of who signed in. A sign-in that asks
// for the person's own client (auth.client "person": Google, where each person
// makes a desktop client in their own Cloud project) takes its client ID and
// secret here first; they go to the system keychain, never to the app.
import { useState, type ReactElement } from 'react'
import type { PackSummary } from '@shared/packs'
import { call, errorText } from '../api'
import { useT } from '../i18n/useT'
import { TextInput } from '../settings/kit'
import { Badge, Button, useToast } from '../ui'

export function PackSignIns({ pack }: { pack: PackSummary }): ReactElement | null {
  const t = useT()
  if (pack.signIns.length === 0) return null
  return (
    <section className="pk-block" aria-label={t('packs.signIns.title')}>
      <h4 className="pk-block__title">{t('packs.signIns.title')}</h4>
      <p className="pk-muted pk-small">{t('packs.signIns.body')}</p>
      <ul className="pk-things">
        {pack.signIns.map((s) => (
          <SignInRow key={s.id} packId={pack.id} signIn={s} enabled={pack.enabled} />
        ))}
      </ul>
    </section>
  )
}

function SignInRow({ packId, signIn, enabled }: { packId: string; signIn: PackSummary['signIns'][number]; enabled: boolean }): ReactElement {
  const t = useT()
  const toast = useToast()
  const [busy, setBusy] = useState(false)

  const act = async (): Promise<void> => {
    setBusy(true)
    try {
      if (signIn.signedIn) {
        await call('packs', 'signOut', packId, signIn.id)
        toast.show({ message: t('packs.signIns.signedOutToast', { name: signIn.name }) })
      } else await call('packs', 'signIn', packId, signIn.id)
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    } finally {
      setBusy(false)
    }
  }

  const needsClient = signIn.client === 'person' && !signIn.clientSet
  const accounts = signIn.accounts ?? []
  // A sign-in with more than one account (auth.accounts "many"): each account on its own line, and a way to add one.
  const add = async (): Promise<void> => {
    setBusy(true)
    try {
      await call('packs', 'signIn', packId, signIn.id)
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <li className="pk-thing pk-key">
      <span className="pk-thing__text">
        <span>{signIn.name}</span>
        <span className="pk-thing__kind">
          {t('packs.signIns.goesTo', { issuer: signIn.issuer, hosts: signIn.hosts.join(', ') })}
          {signIn.managed ? ` · ${t('packs.signIns.managed')}` : ''}
        </span>
        {signIn.many && <span className="pk-thing__kind">{t('packs.signIns.many')}</span>}
      </span>
      <span className="pk-actions">
        {signIn.many ? (
          <Button size="sm" variant={accounts.length > 0 ? 'ghost' : 'primary'} disabled={!enabled || needsClient} loading={busy} onClick={() => void add()}>
            {accounts.length > 0 ? t('packs.signIns.addAccount') : t('packs.signIns.signIn')}
          </Button>
        ) : (
          <>
            <Badge tone={signIn.signedIn ? 'success' : 'neutral'}>
              {signIn.signedIn ? (signIn.user ? t('packs.signIns.signedInAs', { user: signIn.user }) : t('packs.signIns.signedIn')) : t('packs.signIns.signedOut')}
            </Badge>
            <Button size="sm" variant={signIn.signedIn ? 'ghost' : 'primary'} disabled={!enabled || needsClient} loading={busy} onClick={() => void act()}>
              {signIn.signedIn ? t('packs.signIns.signOut') : t('packs.signIns.signIn')}
            </Button>
          </>
        )}
      </span>
      {signIn.many && accounts.map((a, i) => <AccountRow key={a.id} packId={packId} authId={signIn.id} account={a} label={a.user ?? t('packs.signIns.account', { n: i + 1 })} enabled={enabled && !needsClient} onSignIn={add} />)}
      {signIn.client === 'person' && <ClientForm packId={packId} signIn={signIn} enabled={enabled} />}
    </li>
  )
}

/** One account of a sign-in with several: who it is, whether its sign-in still works, and its own Sign out. */
function AccountRow({ packId, authId, account, label, enabled, onSignIn }: { packId: string; authId: string; account: NonNullable<PackSummary['signIns'][number]['accounts']>[number]; label: string; enabled: boolean; onSignIn: () => Promise<void> }): ReactElement {
  const t = useT()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const signOut = async (): Promise<void> => {
    setBusy(true)
    try {
      await call('packs', 'signOut', packId, authId, account.id)
      toast.show({ message: t('packs.signIns.signedOutAccountToast', { user: label }) })
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <span className="pk-key__form">
      <span className="pk-thing__text">{label}</span>
      <Badge tone={account.signedIn ? 'success' : 'warning'}>{account.signedIn ? t('packs.signIns.signedIn') : t('packs.signIns.ended')}</Badge>
      {!account.signedIn && (
        <Button size="sm" variant="primary" disabled={!enabled} onClick={() => void onSignIn()}>
          {t('packs.signIns.signInAgain')}
        </Button>
      )}
      <Button size="sm" variant="ghost" loading={busy} aria-label={`${t('packs.signIns.signOut')}: ${label}`} onClick={() => void signOut()}>
        {t('packs.signIns.signOut')}
      </Button>
    </span>
  )
}

/** The person's own client for a sign-in: its ID and (when the provider gives one) its secret. */
function ClientForm({ packId, signIn, enabled }: { packId: string; signIn: PackSummary['signIns'][number]; enabled: boolean }): ReactElement {
  const t = useT()
  const toast = useToast()
  const [open, setOpen] = useState(!signIn.clientSet)
  const [clientId, setClientId] = useState('')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState<'save' | 'clear' | null>(null)
  const run = async (what: 'save' | 'clear'): Promise<void> => {
    setBusy(what)
    try {
      await call('packs', 'setAuthClient', packId, signIn.id, what === 'save' ? clientId.trim() : null, what === 'save' ? secret.trim() || null : null)
      setClientId('')
      setSecret('')
      setOpen(what === 'clear')
      toast.show({ message: what === 'save' ? t('packs.signIns.clientSaved') : t('packs.signIns.clientRemoved') })
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    } finally {
      setBusy(null)
    }
  }
  if (!open) {
    return (
      <span className="pk-thing__kind">
        {t('packs.signIns.clientSet')}{' '}
        <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
          {t('packs.signIns.clientChange')}
        </Button>
        <Button size="sm" variant="ghost" loading={busy === 'clear'} onClick={() => void run('clear')}>
          {t('packs.signIns.clientRemove')}
        </Button>
      </span>
    )
  }
  const idField = `pk-client-${packId}-${signIn.id}`
  return (
    <form
      className="pk-key__form"
      onSubmit={(e) => {
        e.preventDefault()
        if (clientId.trim()) void run('save')
      }}
    >
      <span className="pk-thing__kind">{t('packs.signIns.clientNeeded')}</span>
      <TextInput id={idField} value={clientId} autoComplete="off" spellCheck={false} disabled={!enabled} placeholder={t('packs.signIns.clientId')} aria-label={t('packs.signIns.clientId')} onChange={(e) => setClientId(e.target.value)} />
      <TextInput type="password" value={secret} autoComplete="off" spellCheck={false} disabled={!enabled} placeholder={t('packs.signIns.clientSecret')} aria-label={t('packs.signIns.clientSecret')} onChange={(e) => setSecret(e.target.value)} />
      <Button size="sm" type="submit" variant="primary" disabled={!enabled || !clientId.trim()} loading={busy === 'save'}>
        {t('packs.keys.save')}
      </Button>
    </form>
  )
}
