/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createHash, randomUUID } from 'node:crypto'
import { PACK_AUTH_ACCOUNT_PATTERN, PACK_AUTH_LIMITS, packDirectAllowed, type PackAuth, type PackAuthAccount, type PackAuthState } from '@shared/packs'
import { OAuthError, needsRefresh, refresh, signInToIssuer, type FetchFn } from '../connectors/oauth'
import type { OAuthSecret } from '../connectors/store'
import { mainT } from '../i18n/mainT'
import type { PackAppConfig } from './policy'
import type { PackSecrets } from './secrets'

// Sign-ins an app runs through Atelier (docs/apps.md › Apps for organisations):
// OAuth 2 or OpenID Connect with PKCE against the issuer the manifest (or the
// organisation's AppConfig) names, in a tab of the person's profile, with the
// loopback redirect the connectors use. The tokens stay in main, encrypted
// with the system keychain beside the packs' keys; the app's requests to the
// sign-in's hosts carry the access token, and its code never sees one.
//
// A sign-in with accounts "many" keeps one sign-in per account, apart, under
// an id Atelier makes from the ID token's subject (hashed with the pack's id,
// so two packs never share one). A request names the account whose token it
// carries; one that names none gets the first account's, and one that names
// an account the pack doesn't have gets none.

/** What Atelier keeps for one sign-in: who it is for (issuer and client), the tokens, and who signed in. */
interface StoredSignIn {
  issuer: string
  clientId: string
  secret: OAuthSecret
  user: string | null
  /** The ID token's subject: what tells one account from another (accounts "many"). */
  sub?: string | null
  /** When the account was first signed in; the oldest is the first. */
  at?: number
}

/** Where private indexes' sign-ins are kept, beside the packs' (no pack id has an @). */
export const INDEX_SIGNINS = '@indexes'

/** A private index's sign-in, from the organisation's policy: its token goes to the index's own host. */
export function indexAuth(url: string, a: { name: string | null; issuer: string; clientId: string; scopes: string[] }): EffectiveAuth {
  const host = new URL(url).hostname
  return { id: createHash('sha256').update(url).digest('hex').slice(0, 16), name: a.name ?? host, issuer: a.issuer, clientId: a.clientId, scopes: a.scopes, hosts: [host], managed: true }
}

/**
 * A pack's sign-in as it applies here: the manifest's, with the organisation's
 * issuer, client and scopes when AppConfig sets them, or the client the person
 * entered for one that asks for theirs (`client: "person"`). No clientId: the
 * person hasn't entered their client yet, and it can't sign in.
 */
export type EffectiveAuth = PackAuth & { managed: boolean; clientSecret?: string | null }

/** A client the person made at the provider for a pack's sign-in (auth.client "person"). */
export interface PersonClient {
  clientId: string
  clientSecret: string | null
}

export function effectiveAuth(auth: readonly PackAuth[] | undefined, config: PackAppConfig['auth'] | undefined, person?: (authId: string) => PersonClient | null): EffectiveAuth[] {
  return (auth ?? []).map((a) => {
    const set = config?.[a.id]
    if (set) return { ...a, issuer: set.issuer ?? a.issuer, clientId: set.clientId ?? a.clientId, scopes: set.scopes ?? a.scopes, managed: true }
    if (a.client === 'person') {
      const own = person?.(a.id) ?? null
      return { ...a, clientId: own?.clientId, clientSecret: own?.clientSecret ?? null, managed: false }
    }
    return { ...a, managed: false }
  })
}

/** Where a person's own client for a sign-in is kept, beside its tokens (a sign-in id has no colon). */
const clientKey = (authId: string): string => `client:${authId}`
/** Where the accounts of a sign-in with accounts "many" are kept: one value, by account id. */
const accountsKey = (authId: string): string => `accounts:${authId}`

/** The ID token's claims, read without checking its signature (see userOf). */
function claimsOf(idToken: string | null): Record<string, unknown> | null {
  const part = idToken?.split('.')[1]
  if (!part) return null
  try {
    const claims: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
    return typeof claims === 'object' && claims !== null ? (claims as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/**
 * Who signed in, from an ID token's email, username or name. The token is
 * read without checking its signature: it came straight from the token
 * endpoint over TLS (OpenID Connect Core 3.1.3.7), and Atelier only shows it.
 */
export function userOf(idToken: string | null): string | null {
  const c = claimsOf(idToken)
  if (!c) return null
  const pick = [c.email, c.preferred_username, c.name].find((v): v is string => typeof v === 'string' && v.trim() !== '')
  return pick ? pick.trim().slice(0, 120) : null
}

const subOf = (idToken: string | null): string | null => {
  const sub = claimsOf(idToken)?.sub
  return typeof sub === 'string' && sub !== '' ? sub.slice(0, 255) : null
}

/**
 * An account's id: a hash of who it is (the subject, else the user), so the
 * same account signed in again keeps its id, and another pack or sign-in sees
 * another id for the same person. Neither a token nor an email can be read from it.
 */
export function accountIdOf(packId: string, authId: string, who: { sub: string | null; user: string | null }): string {
  const key = who.sub ? `sub:${who.sub}` : who.user ? `user:${who.user.toLowerCase()}` : `new:${randomUUID()}`
  return createHash('sha256').update(`${packId}\u0000${authId}\u0000${key}`).digest('hex').slice(0, 16)
}

/** A refresh that failed only because the provider couldn't be reached keeps the sign-in for the next try. */
const unreachable = (err: unknown): boolean => err instanceof OAuthError && err.code === 'token' && err.detail === 'unreachable'

/** Signed in while there is a token that works now or can be refreshed. */
const live = (s: StoredSignIn): boolean => s.secret.refreshToken !== null || s.secret.expiresAt === null || s.secret.expiresAt > Date.now()

const isMany = (auth: PackAuth): boolean => auth.accounts === 'many'

/** A stored sign-in counts when it is for this issuer and client (a sign-in to another tenant counts for nothing). */
const isFor = (auth: EffectiveAuth, s: StoredSignIn | null): s is StoredSignIn => s !== null && auth.clientId !== undefined && s.issuer === auth.issuer && s.clientId === auth.clientId && typeof s.secret?.accessToken === 'string'

const parse = (raw: string | null): StoredSignIn | null => {
  if (!raw) return null
  try {
    const s: unknown = JSON.parse(raw)
    return typeof s === 'object' && s !== null && !Array.isArray(s) ? (s as StoredSignIn) : null
  } catch {
    return null
  }
}

/** One stored sign-in: the single one (account null), or one account of several. */
interface Held {
  account: string | null
  s: StoredSignIn
}

export class PackSignIns {
  readonly #file: PackSecrets
  readonly #fetch: FetchFn
  /** Sign-ins running now and refreshes in flight, by pack and sign-in, so a second ask joins the first. */
  readonly #signingIn = new Map<string, Promise<PackAuthState>>()
  readonly #refreshing = new Map<string, Promise<StoredSignIn | null>>()

  constructor(file: PackSecrets, fetchFn: FetchFn) {
    this.#file = file
    this.#fetch = fetchFn
  }

  /** The accounts of a sign-in with accounts "many", as kept (any issuer), by id. */
  #accountMap(packId: string, authId: string): Record<string, StoredSignIn> {
    const raw = this.#file.get(packId, accountsKey(authId))
    let map: unknown = null
    try {
      map = raw ? JSON.parse(raw) : null
    } catch {
      // A damaged value holds nothing usable.
    }
    if (typeof map !== 'object' || map === null || Array.isArray(map)) return {}
    return Object.fromEntries(Object.entries(map).filter(([id, s]) => PACK_AUTH_ACCOUNT_PATTERN.test(id) && typeof s === 'object' && s !== null))
  }

  /**
   * A sign-in's accounts (accounts "many") for this issuer and client, the
   * first signed in first. A sign-in kept from before the pack allowed several
   * becomes the first account, so nobody signs in again.
   */
  #accounts(packId: string, auth: EffectiveAuth): Array<{ account: string; s: StoredSignIn }> {
    const map = this.#accountMap(packId, auth.id)
    const single = parse(this.#file.get(packId, auth.id))
    if (single) {
      const id = accountIdOf(packId, auth.id, { sub: single.sub ?? null, user: single.user })
      map[id] ??= { ...single, at: single.at ?? 0 }
      try {
        this.#file.set(packId, accountsKey(auth.id), JSON.stringify(map))
        this.#file.clear(packId, auth.id)
      } catch {
        // Without the keychain it stays where it was; it is read the same way next time.
      }
    }
    return Object.entries(map)
      .filter((e): e is [string, StoredSignIn] => isFor(auth, e[1]))
      .map(([account, s]) => ({ account, s }))
      .sort((a, b) => (a.s.at ?? 0) - (b.s.at ?? 0))
  }

  /** The sign-in a request uses: the single one; or the named account, or the first one, of several. */
  #held(packId: string, auth: EffectiveAuth, account?: string): Held | null {
    if (!isMany(auth)) {
      const s = parse(this.#file.get(packId, auth.id))
      return isFor(auth, s) ? { account: null, s } : null
    }
    const list = this.#accounts(packId, auth)
    return (account ? list.find((a) => a.account === account) : list[0]) ?? null
  }

  /** Keeps a sign-in; `only` replaces one that is still kept and never brings back one signed out meanwhile. */
  #save(packId: string, auth: EffectiveAuth, account: string | null, s: StoredSignIn, only = false): void {
    if (account === null) {
      if (!only || this.#file.get(packId, auth.id) !== null) this.#file.set(packId, auth.id, JSON.stringify(s))
      return
    }
    const map = this.#accountMap(packId, auth.id)
    if (only && !map[account]) return
    map[account] = s
    this.#file.set(packId, accountsKey(auth.id), JSON.stringify(map))
  }

  /** Signed in while a token works now or can be refreshed; with accounts "many", while any account's does, with each account listed. */
  state(packId: string, auth: EffectiveAuth): PackAuthState {
    if (!isMany(auth)) {
      const s = this.#held(packId, auth)?.s ?? null
      const on = s !== null && live(s)
      return { signedIn: on, user: on ? s.user : null }
    }
    const accounts: PackAuthAccount[] = this.#accounts(packId, auth).map(({ account, s }) => ({ id: account, user: s.user, signedIn: live(s) }))
    const first = accounts.find((a) => a.signedIn)
    return { signedIn: first !== undefined, user: first?.user ?? null, accounts }
  }

  /**
   * The access token to send now, or null; close to expiry, a refresh starts and
   * the next request has the new one. `account` picks one of several (accounts
   * "many"; none: the first); a sign-in with one account doesn't look at it.
   */
  token(packId: string, auth: EffectiveAuth, account?: string): string | null {
    const held = this.#held(packId, auth, account)
    if (!held) return null
    const { s } = held
    if (needsRefresh(s.secret) && s.secret.refreshToken) void this.#refresh(packId, auth, held)
    return s.secret.accessToken && (s.secret.expiresAt === null || s.secret.expiresAt > Date.now()) ? s.secret.accessToken : null
  }

  /** Every access token the sign-in holds (each account's), so a request anywhere else never carries one. */
  tokens(packId: string, auth: EffectiveAuth): string[] {
    const all = isMany(auth) ? this.#accounts(packId, auth) : [this.#held(packId, auth)]
    return all.flatMap((h) => (h?.s.secret.accessToken ? [h.s.secret.accessToken] : []))
  }

  /** The state after refreshing tokens that are due (atelier.auth.status, so an app that starts after a while sends a working token). */
  async fresh(packId: string, auth: EffectiveAuth): Promise<PackAuthState> {
    const held: Held[] = isMany(auth) ? this.#accounts(packId, auth) : [this.#held(packId, auth)].filter((h): h is Held => h !== null)
    await Promise.all(held.filter(({ s }) => needsRefresh(s.secret) && s.secret.refreshToken).map((h) => this.#refresh(packId, auth, h)))
    return this.state(packId, auth)
  }

  #refresh(packId: string, auth: EffectiveAuth, { account, s }: Held): Promise<StoredSignIn | null> {
    const key = `${packId}\u0000${auth.id}\u0000${account ?? ''}`
    const running = this.#refreshing.get(key)
    if (running) return running
    const run = refresh(s.secret, this.#fetch)
      .then((secret) => {
        const next = { ...s, secret }
        this.#save(packId, auth, account, next, true)
        return next
      })
      .catch((err: unknown) => {
        if (unreachable(err)) return null
        // Refused (revoked, expired, signed out at the provider): the person signs in again. One account
        // of several stays listed with its tokens gone, so the app can say which one ended.
        if (account === null) this.#file.clear(packId, auth.id)
        else this.#save(packId, auth, account, { ...s, secret: { ...s.secret, accessToken: '', refreshToken: null, expiresAt: 0 } }, true)
        return null
      })
      .finally(() => this.#refreshing.delete(key))
    this.#refreshing.set(key, run)
    return run
  }

  /**
   * Runs the sign-in in a tab `open` shows; a second ask while one runs joins
   * it. With accounts "many" it adds an account (the provider asks which one),
   * or signs one in again under the id it had.
   */
  signIn(packId: string, auth: EffectiveAuth, open: (url: string) => () => void, signal?: AbortSignal): Promise<PackAuthState> {
    const key = `${packId}\u0000${auth.id}`
    const running = this.#signingIn.get(key)
    if (running) return running
    const clientId = auth.clientId
    if (!clientId) return Promise.reject(new Error('Enter your client ID for this sign-in on the pack’s page first.'))
    const many = isMany(auth)
    // OpenID Connect's select_account: the provider asks which account, instead of taking the one the browser is signed in with.
    const params = many ? { ...auth.params, prompt: [...new Set(['select_account', ...(auth.params?.prompt ?? '').split(' ').filter(Boolean)])].join(' ') } : auth.params
    const run = signInToIssuer({ issuer: auth.issuer, clientId, clientSecret: auth.clientSecret ?? null, params, scopes: auth.scopes ?? [], fetchFn: this.#fetch, open, signal })
      .then(({ secret, idToken }): PackAuthState => {
        const user = userOf(idToken)
        const stored: StoredSignIn = { issuer: auth.issuer, clientId, secret, user }
        if (!many) {
          this.#save(packId, auth, null, stored)
          return { signedIn: true, user }
        }
        const sub = subOf(idToken)
        const list = this.#accounts(packId, auth)
        const same = list.find((a) => (sub !== null && a.s.sub === sub) || (!a.s.sub && user !== null && a.s.user?.toLowerCase() === user.toLowerCase()))
        if (!same && list.length >= PACK_AUTH_LIMITS.accounts) throw new Error(mainT('packs.error.tooManyAccounts', { max: PACK_AUTH_LIMITS.accounts }))
        const account = same?.account ?? accountIdOf(packId, auth.id, { sub, user })
        this.#save(packId, auth, account, { ...stored, sub, at: same?.s.at ?? Date.now() })
        return { signedIn: true, user, accounts: this.state(packId, auth).accounts, account }
      })
      .finally(() => this.#signingIn.delete(key))
    this.#signingIn.set(key, run)
    return run
  }

  signingIn(packId: string, authId: string): boolean {
    return this.#signingIn.has(`${packId}\u0000${authId}`)
  }

  /** Forgets a sign-in: every account of it, or with `account` only that one. */
  signOut(packId: string, authId: string, account?: string): void {
    if (account === undefined) {
      this.#file.clear(packId, authId)
      this.#file.clear(packId, accountsKey(authId))
      return
    }
    const { [account]: gone, ...rest } = this.#accountMap(packId, authId)
    if (!gone) return
    if (Object.keys(rest).length > 0) this.#file.set(packId, accountsKey(authId), JSON.stringify(rest))
    else this.#file.clear(packId, accountsKey(authId))
  }

  /** The client the person entered for a sign-in that asks for theirs, or null. */
  client(packId: string, authId: string): PersonClient | null {
    const raw = this.#file.get(packId, clientKey(authId))
    if (!raw) return null
    try {
      const c = JSON.parse(raw) as Partial<PersonClient>
      return typeof c.clientId === 'string' && c.clientId ? { clientId: c.clientId, clientSecret: typeof c.clientSecret === 'string' && c.clientSecret ? c.clientSecret : null } : null
    } catch {
      return null
    }
  }

  /** Keeps (or with null, forgets) the person's client; a new client signs the old sign-in out (every account), since its tokens were the old client's. */
  setClient(packId: string, authId: string, client: PersonClient | null): void {
    this.signOut(packId, authId)
    if (client) this.#file.set(packId, clientKey(authId), JSON.stringify(client))
    else this.#file.clear(packId, clientKey(authId))
  }
}

/**
 * A request's headers with a sign-in's access token in Authorization to that
 * sign-in's hosts, and every token of it taken off a request anywhere else;
 * null when nothing changes. `account` picks one account of a sign-in with
 * accounts "many" (none: the first); one the pack doesn't have sends no token.
 * `sent` says a token went (for the audit log).
 */
export function withSignInHeaders(signIns: PackSignIns, packId: string, auths: readonly EffectiveAuth[], url: string, headers: Record<string, string>, account?: string): { headers: Record<string, string>; sent: boolean } | null {
  let out: Record<string, string> | null = null
  let sent = false
  for (const a of auths) {
    const at: Record<string, string> = out ?? headers
    const named = Object.keys(at).filter((k) => k.toLowerCase() === 'authorization')
    if (packDirectAllowed(a.hosts, url)) {
      const token = signIns.token(packId, a, account)
      if (!token) continue
      const signed: Record<string, string> = { ...at }
      for (const k of named) delete signed[k]
      signed.Authorization = `Bearer ${token}`
      out = signed
      sent = true
      continue
    }
    const tokens = named.length > 0 ? signIns.tokens(packId, a) : []
    const carries = (v: string | undefined): boolean => tokens.some((token) => v?.includes(token) === true)
    if (named.some((k) => carries(at[k]))) {
      const kept: Record<string, string> = { ...at }
      for (const k of named) if (carries(kept[k])) delete kept[k]
      out = kept
    }
  }
  return out ? { headers: out, sent } : null
}
