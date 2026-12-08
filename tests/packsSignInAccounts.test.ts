/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false, getAppPath: () => tmpdir(), on: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false },
  ipcMain: { handle: vi.fn(), on: vi.fn(), off: vi.fn(), removeHandler: vi.fn() },
  session: { fromPartition: () => ({}) },
  BrowserWindow: Object.assign(vi.fn(), { getFocusedWindow: () => null, getAllWindows: () => [] }),
  clipboard: { writeText: vi.fn() },
  dialog: {},
  shell: {},
  nativeTheme: { on: vi.fn(), shouldUseDarkColors: false },
  Notification: Object.assign(vi.fn(), { isSupported: () => false }),
  net: {},
  protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() },
  webContents: { getAllWebContents: () => [] },
}))

import type { WebContents } from 'electron'
import { NO_PACK_PERMISSIONS, PACK_API, PACK_AUTH_LIMITS, PACK_MANIFEST_FILE, describePackPermissions, permissionDiff, type PackApp, type PackAuth, type PackManifest } from '@shared/packs'
import { EN as en } from '@shared/i18n/en'
import { NL as nl } from '@shared/i18n/nl'
import type { FetchFn } from '../src/main/connectors/oauth'
import { createBridge, type BridgeDeps, type PackContext } from '../src/main/packs/bridge'
import { validatePack, type PackFiles } from '../src/main/packs/manifest'
import { PACKS_SCHEMAS } from '../src/main/packs/schemas'
import { PackSecrets, type SecretCipher } from '../src/main/packs/secrets'
import { PackSignIns, accountIdOf, effectiveAuth, withSignInHeaders, type EffectiveAuth } from '../src/main/packs/signIns'

// A sign-in with more than one account (auth.accounts "many", docs/apps.md ›
// Apps for organisations): what the manifest and the review say, each account
// kept apart under an id Atelier makes, a request naming the account whose
// token it carries (and no other pack's, and none for an account it doesn't
// have), one account signed out alone, and a single sign-in from before
// becoming the first account without signing in again.

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'atelier-pack-accounts-test-'))
  dirs.push(d)
  return d
}

const ISSUER = 'https://accounts.example'
const app = (over: Partial<PackApp> = {}): PackApp => ({ id: 'main', name: 'SEO', root: 'app', entry: 'index.html', build: 'kit', kind: 'tool', ...over })
const GOOGLE: PackAuth = { id: 'google', name: 'Google account', issuer: ISSUER, clientId: 'seo', scopes: ['openid', 'email', 'read'], hosts: ['api.example'], accounts: 'many' }
const manifest = (over: Partial<PackManifest> = {}): PackManifest => ({
  format: 'atelier-pack',
  manifestVersion: 2,
  id: 'seo',
  name: 'SEO',
  version: '1.0.0',
  description: 'Search numbers.',
  contributes: { apps: [app()] },
  permissions: { ...NO_PACK_PERMISSIONS, network: ['api.example', 'other.example'] },
  auth: [GOOGLE],
  ...over,
})
const files = (m: PackManifest): PackFiles =>
  new Map([
    [PACK_MANIFEST_FILE, Buffer.from(JSON.stringify(m))],
    ['app/index.html', Buffer.from('<!doctype html><script type="module" src="./main.js"></script>')],
    ['app/main.js', Buffer.from('export {}\n')],
  ])
const problems = (m: PackManifest): string => {
  const check = validatePack(files(m))
  return check.ok ? '' : check.problems.join('\n')
}

describe('the manifest: auth.accounts', () => {
  it('takes "many" with the openid scope, and "one" or nothing as before', () => {
    expect(problems(manifest())).toBe('')
    expect(problems(manifest({ auth: [{ ...GOOGLE, accounts: 'one' }] }))).toBe('')
    expect(problems(manifest({ auth: [{ ...GOOGLE, accounts: undefined }] }))).toBe('')
  })

  it('refuses another value, and "many" without a way to tell the accounts apart', () => {
    expect(problems(manifest({ auth: [{ ...GOOGLE, accounts: 'all' as 'many' }] }))).toMatch(/auth\.0\.accounts/)
    expect(problems(manifest({ auth: [{ ...GOOGLE, scopes: ['email'] }] }))).toMatch(/"many" needs the "openid" scope/)
  })

  it('says on the review that it may sign in to more than one account, and asks again when an update starts to', () => {
    const lines = describePackPermissions(manifest())
    expect(lines.find((l) => l.kind === 'signIn')).toMatchObject({ key: 'packs.perm.signInMany', vars: { issuers: 'accounts.example', hosts: 'api.example' } })
    const single = manifest({ auth: [{ ...GOOGLE, accounts: undefined }] })
    expect(describePackPermissions(single).find((l) => l.kind === 'signIn')?.key).toBe('packs.perm.signIn')
    expect(permissionDiff(single, manifest()).some((g) => g.kind === 'signIn')).toBe(true)
    // A pack that never asks for more than one keeps the grant it had.
    expect(permissionDiff(single, manifest({ auth: [{ ...GOOGLE, accounts: 'one' }] }))).toEqual([])
    expect(en['packs.perm.signInMany']).toMatch(/more than one account/)
    expect(nl['packs.perm.signInMany']).toMatch(/meer dan één account/)
  })

  it('documents the account option and signing out one account', () => {
    expect(PACK_API.find((a) => a.op === 'auth.signOut')?.call).toBe('atelier.auth.signOut(id, account?)')
    expect(PACK_API.find((a) => a.op === 'fetch')?.call).toMatch(/account/)
  })
})

describe('several accounts of one sign-in', () => {
  const cipher: SecretCipher = {
    available: () => true,
    encrypt: (text) => Buffer.from(Buffer.from(text, 'utf8').map((b) => b ^ 0x5a)),
    decrypt: (data) => Buffer.from(data.map((b) => b ^ 0x5a)).toString('utf8'),
  }
  const jwt = (claims: object): string => ['eyJhbGciOiJSUzI1NiJ9', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.')

  /** A stand-in provider: each sign-in is the next person in `who`; refreshes can be refused. */
  function provider(who: Array<{ sub?: string; email?: string }>, opts: { refuseRefresh?: boolean } = {}): FetchFn {
    let issued = 0
    let signIns = 0
    const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    return async (url, init) => {
      if (url === `${ISSUER}/.well-known/oauth-authorization-server`) return json({}, 404)
      if (url === `${ISSUER}/.well-known/openid-configuration`) return json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token` })
      if (url === `${ISSUER}/token`) {
        const body = new URLSearchParams(String(init?.body))
        if (body.get('grant_type') === 'refresh_token') {
          if (opts.refuseRefresh) return json({ error: 'invalid_grant' }, 400)
          issued++
          return json({ access_token: `access-${issued}`, refresh_token: body.get('refresh_token'), expires_in: 3600, token_type: 'Bearer' })
        }
        issued++
        const person = who[signIns++] ?? {}
        return json({ access_token: `access-${issued}`, refresh_token: `refresh-${issued}`, expires_in: 3600, id_token: jwt(person), token_type: 'Bearer' })
      }
      return json({}, 404)
    }
  }
  const browser = (seen: string[] = []) => (url: string): (() => void) => {
    seen.push(url)
    const u = new URL(url)
    const back = new URL(u.searchParams.get('redirect_uri') as string)
    back.searchParams.set('code', 'the-code')
    back.searchParams.set('state', u.searchParams.get('state') as string)
    void fetch(back).catch(() => undefined)
    return () => undefined
  }
  const authOf = (a: PackAuth = GOOGLE): EffectiveAuth => {
    const [e] = effectiveAuth([a], undefined)
    if (!e) throw new Error('no auth')
    return e
  }
  const setup = (who: Array<{ sub?: string; email?: string }>, opts: { refuseRefresh?: boolean } = {}) => {
    const file = join(tmp(), 'pack-signins.bin')
    const store = new PackSecrets(file, cipher)
    return { file, store, signIns: new PackSignIns(store, provider(who, opts)) }
  }
  const ANA = { sub: '111', email: 'ana@agency.example' }
  const BO = { sub: '222', email: 'bo@client.example' }

  it('adds accounts, keeps each apart, and lists them first-signed-in first', async () => {
    const { file, signIns } = setup([ANA, BO])
    const auth = authOf()
    const opened: string[] = []
    const first = await signIns.signIn('seo', auth, browser(opened))
    const second = await signIns.signIn('seo', auth, browser(opened))
    expect(first.account).toMatch(/^[a-f0-9]{16}$/)
    expect(second.account).not.toBe(first.account)
    expect(second).toMatchObject({ signedIn: true, user: 'bo@client.example' })
    // Adding an account asks the provider which one, beside the manifest's own prompt.
    expect(new URL(opened[0] as string).searchParams.get('prompt')).toBe('select_account')

    const state = signIns.state('seo', auth)
    expect(state.signedIn).toBe(true)
    expect(state.accounts).toEqual([
      { id: first.account, user: 'ana@agency.example', signedIn: true },
      { id: second.account, user: 'bo@client.example', signedIn: true },
    ])
    // The status never carries a token, and the file never holds one in clear.
    expect(JSON.stringify(state)).not.toMatch(/access-|refresh-/)
    expect(readFileSync(file).toString('utf8')).not.toContain('access-1')

    expect(signIns.token('seo', auth, first.account)).toBe('access-1')
    expect(signIns.token('seo', auth, second.account)).toBe('access-2')
    // No account named: the first one's.
    expect(signIns.token('seo', auth)).toBe('access-1')
    // An account it doesn't have gets no token, never another one's.
    expect(signIns.token('seo', auth, '0123456789abcdef')).toBeNull()
    expect(signIns.tokens('seo', auth).sort()).toEqual(['access-1', 'access-2'])
  })

  it('keeps the provider’s own prompt beside select_account', async () => {
    const { signIns } = setup([ANA])
    const opened: string[] = []
    await signIns.signIn('seo', authOf({ ...GOOGLE, params: { access_type: 'offline', prompt: 'consent' } }), browser(opened))
    const asked = new URL(opened[0] as string)
    expect(asked.searchParams.get('prompt')).toBe('select_account consent')
    expect(asked.searchParams.get('access_type')).toBe('offline')
  })

  it('signs the same account in again under the id it had, in its place', async () => {
    const { signIns } = setup([ANA, BO, { ...ANA, email: 'ana@new-name.example' }])
    const auth = authOf()
    const a = await signIns.signIn('seo', auth, browser())
    await signIns.signIn('seo', auth, browser())
    const again = await signIns.signIn('seo', auth, browser())
    expect(again.account).toBe(a.account)
    const state = signIns.state('seo', auth)
    expect(state.accounts?.map((x) => x.user)).toEqual(['ana@new-name.example', 'bo@client.example'])
    expect(signIns.token('seo', auth, a.account)).toBe('access-3')
  })

  it('gives the same person another id in another pack or sign-in', () => {
    const who = { sub: '111', user: null }
    expect(accountIdOf('seo', 'google', who)).toBe(accountIdOf('seo', 'google', who))
    expect(accountIdOf('seo', 'google', who)).not.toBe(accountIdOf('other', 'google', who))
    expect(accountIdOf('seo', 'google', who)).not.toBe(accountIdOf('seo', 'work', who))
  })

  it('signs one account out and keeps the rest; without an account, all of them', async () => {
    const { store, signIns } = setup([ANA, BO])
    const auth = authOf()
    const a = await signIns.signIn('seo', auth, browser())
    const b = await signIns.signIn('seo', auth, browser())
    signIns.signOut('seo', 'google', a.account)
    expect(signIns.state('seo', auth).accounts?.map((x) => x.id)).toEqual([b.account])
    expect(signIns.token('seo', auth, a.account)).toBeNull()
    // The first account now is the one left.
    expect(signIns.token('seo', auth)).toBe('access-2')
    signIns.signOut('seo', 'google')
    expect(signIns.state('seo', auth)).toEqual({ signedIn: false, user: null, accounts: [] })
    expect(store.get('seo', 'accounts:google')).toBeNull()
  })

  it('keeps an account whose sign-in the provider ended, listed as ended, and the others working', async () => {
    const { store, signIns } = setup([ANA, BO])
    const auth = authOf()
    const a = await signIns.signIn('seo', auth, browser())
    const b = await signIns.signIn('seo', auth, browser())
    const refusing = new PackSignIns(store, provider([], { refuseRefresh: true }))
    const map = JSON.parse(store.get('seo', 'accounts:google') as string)
    map[a.account as string].secret.expiresAt = Date.now() - 1000
    store.set('seo', 'accounts:google', JSON.stringify(map))
    const state = await refusing.fresh('seo', auth)
    expect(state.accounts).toEqual([
      { id: a.account, user: 'ana@agency.example', signedIn: false },
      { id: b.account, user: 'bo@client.example', signedIn: true },
    ])
    expect(state).toMatchObject({ signedIn: true, user: 'bo@client.example' })
    expect(refusing.token('seo', auth, a.account)).toBeNull()
    expect(refusing.token('seo', auth, b.account)).toBe('access-2')
    // The ended account's tokens are gone from the file.
    expect(JSON.parse(store.get('seo', 'accounts:google') as string)[a.account as string].secret).toMatchObject({ accessToken: '', refreshToken: null })
    // Signing in with it again brings it back under its id.
    const back = new PackSignIns(store, provider([ANA]))
    expect((await back.signIn('seo', auth, browser())).account).toBe(a.account)
    expect(back.state('seo', auth).accounts?.every((x) => x.signedIn)).toBe(true)
  })

  it('makes a sign-in from before the pack allowed several its first account, with no new sign-in', async () => {
    const { store, signIns } = setup([ANA, BO])
    const single = authOf({ ...GOOGLE, accounts: undefined })
    await signIns.signIn('seo', single, browser())
    expect(signIns.state('seo', single)).toEqual({ signedIn: true, user: 'ana@agency.example' })

    const many = authOf()
    const state = signIns.state('seo', many)
    expect(state.accounts).toHaveLength(1)
    expect(state.accounts?.[0]).toMatchObject({ user: 'ana@agency.example', signedIn: true })
    expect(signIns.token('seo', many)).toBe('access-1')
    expect(store.get('seo', 'google')).toBeNull()
    const legacy = state.accounts?.[0]?.id
    // Bo is added after; Ana signing in again keeps the id the old sign-in got.
    await signIns.signIn('seo', many, browser())
    const again = await new PackSignIns(store, provider([ANA])).signIn('seo', many, browser())
    expect(again.account).toBe(legacy)
    expect(signIns.state('seo', many).accounts?.map((x) => x.user)).toEqual(['ana@agency.example', 'bo@client.example'])
  })

  it('counts only accounts for this issuer and client, and stops at the most it keeps', async () => {
    const people = Array.from({ length: PACK_AUTH_LIMITS.accounts + 1 }, (_, i) => ({ sub: `p${i}`, email: `p${i}@example.com` }))
    const { signIns } = setup(people)
    const auth = authOf()
    for (let i = 0; i < PACK_AUTH_LIMITS.accounts; i++) await signIns.signIn('seo', auth, browser())
    await expect(signIns.signIn('seo', auth, browser())).rejects.toThrow(/25 accounts/)
    expect(signIns.state('seo', { ...auth, clientId: 'another-tenant' }).accounts).toEqual([])
  })

  it('puts the named account’s token on requests to its hosts only, and takes every one off elsewhere', async () => {
    const { signIns } = setup([ANA, BO])
    const auth = authOf()
    const a = await signIns.signIn('seo', auth, browser())
    const b = await signIns.signIn('seo', auth, browser())
    const send = (url: string, headers: Record<string, string>, account?: string) => withSignInHeaders(signIns, 'seo', [auth], url, headers, account)
    expect(send('https://api.example/v1', {}, b.account)).toEqual({ headers: { Authorization: 'Bearer access-2' }, sent: true })
    expect(send('https://api.example/v1', { authorization: 'Bearer mine' })).toEqual({ headers: { Authorization: 'Bearer access-1' }, sent: true })
    // An account the pack doesn't have: nothing is added.
    expect(send('https://api.example/v1', {}, 'ffffffffffffffff')).toBeNull()
    // Neither account's token goes anywhere else.
    expect(send('https://other.example/', { Authorization: 'Bearer access-2' })).toEqual({ headers: {}, sent: false })
    expect(send('https://other.example/', { 'X-Other': '1' }, a.account)).toBeNull()
    // Another pack's sign-in file holds nothing for this pack.
    expect(withSignInHeaders(signIns, 'thief', [auth], 'https://api.example/v1', {}, a.account)).toBeNull()
  })

  it('leaves a sign-in with one account as it was: account is ignored', async () => {
    const { signIns } = setup([ANA])
    const single = authOf({ ...GOOGLE, accounts: undefined })
    await signIns.signIn('seo', single, browser())
    expect(signIns.token('seo', single, 'ffffffffffffffff')).toBe('access-1')
    expect(signIns.state('seo', single)).toEqual({ signedIn: true, user: 'ana@agency.example' })
  })
})

describe('the bridge and the pack’s page', () => {
  const m = manifest()
  const ctx: PackContext = { packId: 'seo', mode: 'installed', manifest: m }
  const sender = {} as WebContents
  function bridgeWith(over: Partial<BridgeDeps> = {}) {
    const deps: BridgeDeps = {
      contextOf: () => null,
      targetFor: () => null,
      isToolHost: () => false,
      storage: { read: () => ({}), write: vi.fn() },
      log: vi.fn(),
      notify: vi.fn(),
      ask: vi.fn(async () => ''),
      copy: vi.fn(),
      open: vi.fn(),
      installedGrants: () => null,
      plugin: { call: vi.fn(), provide: vi.fn(), emit: vi.fn(), listen: vi.fn(), status: vi.fn(), request: vi.fn(async () => ({ granted: false })), assets: vi.fn(() => null), files: vi.fn(async () => null), opened: vi.fn(() => []), output: vi.fn(() => ({ $file: 'out:0' })), schedule: vi.fn(() => null), cast: vi.fn(async () => []), testState: vi.fn(), ai: { text: vi.fn(), json: vi.fn(), decide: vi.fn(), decidesOnModel: vi.fn(() => false), stream: vi.fn(), turn: vi.fn() } } as unknown as BridgeDeps['plugin'],
      ...over,
    }
    return { bridge: createBridge(deps), deps }
  }

  it('hands atelier.fetch’s account to the request’s headers, and refuses one that isn’t an account id', async () => {
    const seen: Array<string | undefined> = []
    const doFetch = vi.fn(async () => new Response('{}', { status: 200 })) as unknown as typeof fetch
    const { bridge } = bridgeWith({ fetch: doFetch, requestHeaders: (_c, _url, h, account) => (seen.push(account), { ...h, Authorization: 'Bearer x' }) })
    await bridge.run(sender, ctx, 'fetch', ['https://api.example/v1', { account: '0123456789abcdef' }])
    await bridge.run(sender, ctx, 'fetch', ['https://api.example/v1', {}])
    expect(seen).toEqual(['0123456789abcdef', undefined])
    await expect(bridge.run(sender, ctx, 'fetch', ['https://api.example/v1', { account: 'ana@agency.example' }])).rejects.toThrow(/arguments are wrong/)
    await expect(bridge.run(sender, ctx, 'fetch', ['https://api.example/v1', { account: '../google' }])).rejects.toThrow(/arguments are wrong/)
  })

  it('signs out one account through atelier.auth.signOut, only of a sign-in in the manifest', async () => {
    const signOut = vi.fn(() => ({ signedIn: false, user: null, accounts: [] }))
    const plugin = { ...bridgeWith().deps.plugin, auth: { status: vi.fn(async () => ({})), signIn: vi.fn(), signOut } }
    const { bridge } = bridgeWith({ plugin })
    await bridge.run(sender, ctx, 'auth.signOut', ['google', '0123456789abcdef'])
    await bridge.run(sender, ctx, 'auth.signOut', ['google'])
    expect(signOut.mock.calls).toEqual([
      [ctx, 'google', '0123456789abcdef'],
      [ctx, 'google', undefined],
    ])
    await expect(bridge.run(sender, ctx, 'auth.signOut', ['google', 'not-an-id'])).rejects.toThrow(/arguments are wrong/)
    await expect(bridge.run(sender, ctx, 'auth.signOut', ['work', '0123456789abcdef'])).rejects.toThrow(/not in this pack’s auth/)
  })

  it('lets the pack’s page sign out one account, and checks the id', () => {
    const schema = PACKS_SCHEMAS.packs.signOut
    expect(schema.safeParse(['seo', 'google', '0123456789abcdef']).success).toBe(true)
    expect(schema.safeParse(['seo', 'google']).success).toBe(true)
    expect(schema.safeParse(['seo', 'google', 'ana@agency.example']).success).toBe(false)
  })

  it('has every new word in English and Dutch', () => {
    for (const key of ['packs.perm.signInMany', 'packs.error.tooManyAccounts', 'packs.signIns.many', 'packs.signIns.addAccount', 'packs.signIns.account', 'packs.signIns.ended', 'packs.signIns.signInAgain', 'packs.signIns.signedOutAccountToast'] as const) {
      expect(en[key], key).toBeTruthy()
      expect(nl[key], key).toBeTruthy()
      expect(nl[key], key).not.toBe(key === 'packs.signIns.account' ? '' : en[key])
    }
  })
})
