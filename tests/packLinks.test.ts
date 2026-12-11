/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Links out of a pack's pages (docs/apps.md › Links out): permissions.links
// "any" is declared, shown on the review card, and decided in one place
// (links.ts) for atelier.open and a page's own target=_blank links and
// window.open; the bridge adds the reach check, the rate and the tab.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn(), off: vi.fn(), removeHandler: vi.fn() },
}))
// The review card's components reach for the preload's API when they load; the card itself needs none of it.
vi.mock('../src/renderer/src/api', () => ({ call: vi.fn(), atelier: { platform: 'darwin' }, useAppEvent: vi.fn() }))

import type { HandlerDetails, WebContents } from 'electron'
import { createElement, type FunctionComponent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NO_PACK_PERMISSIONS, PACK_API, PACK_MANIFEST_FILE, describePackPermissions, permissionDiff, type PackManifest } from '@shared/packs'
import { EN } from '@shared/i18n/en'
import { NL } from '@shared/i18n/nl'
import { setLanguage } from '@shared/i18n/core'
import { createBridge, type BridgeDeps, type PackContext } from '../src/main/packs/bridge'
import { validatePack, type PackFiles } from '../src/main/packs/manifest'
import { decidePackLink, decidePackWindowOpen, hardenPackLinks, linkLogLines, packLinkAddress, packLinkGesture, type PackLinkAsk } from '../src/main/packs/links'
import { BUILD_GUIDES, GUIDE_MAX_CHARS } from '../src/main/packs/buildGuides'
import { gestures } from '../src/main/popupBlocker'

// The review card's list (a .tsx module: loaded at run time, so the node typecheck needs no JSX).
const loadPermissionList = async (): Promise<FunctionComponent<{ lines: unknown; label: string }>> => {
  const cardModule = '../src/renderer/src/packs/PermissionList'
  return ((await import(/* @vite-ignore */ cardModule)) as { PermissionList: FunctionComponent<{ lines: unknown; label: string }> }).PermissionList
}

const manifest = (over: Partial<PackManifest> = {}): PackManifest => ({
  format: 'atelier-pack',
  manifestVersion: 2,
  id: 'reading',
  name: 'Reading list',
  version: '1.0.0',
  description: 'Links to read later.',
  contributes: { apps: [{ id: 'list', name: 'Reading list', root: 'app', entry: 'index.html', build: 'kit' }] } as PackManifest['contributes'],
  permissions: { ...NO_PACK_PERMISSIONS, links: 'any' },
  ...over,
})

describe('permissions.links in the manifest', () => {
  const base = { format: 'atelier-pack', manifestVersion: 1, id: 'reading', name: 'Reading list', version: '1.0.0', description: 'Links.' }
  const files = (m: Record<string, unknown>): PackFiles =>
    new Map([
      [PACK_MANIFEST_FILE, Buffer.from(JSON.stringify(m))],
      ['p.html', Buffer.from('<p>hi</p>')],
      ['skills/a/SKILL.md', Buffer.from('---\nname: a\ndescription: A skill.\n---\nDo a.')],
    ])
  const panel = { panels: [{ id: 'main', title: 'Main', html: 'p.html' }] }

  it('takes "any" for a pack with a page, and nothing else', () => {
    const ok = validatePack(files({ ...base, contributes: panel, permissions: { links: 'any' } }))
    expect(ok.ok ? ok.pack.manifest.permissions.links : ok.problems).toBe('any')
    const none = validatePack(files({ ...base, contributes: panel }))
    expect(none.ok ? none.pack.manifest.permissions.links : none.problems).toBeUndefined()
    for (const wrong of [true, 'all', ['example.com']]) {
      const bad = validatePack(files({ ...base, contributes: panel, permissions: { links: wrong } }))
      expect(bad.ok ? [] : bad.problems).toEqual([expect.stringMatching(/^permissions\.links: is "any"/)])
    }
  })

  it('needs an app’s or panel’s page, where the person clicks', () => {
    const skills = validatePack(files({ ...base, contributes: { skills: ['skills/a'] }, permissions: { links: 'any' } }))
    expect(skills.ok ? [] : skills.problems).toEqual([expect.stringMatching(/^permissions\.links: only an app’s or panel’s pages open links/)])
  })
})

describe('the review card', () => {
  afterEach(() => setLanguage('en'))

  it('shows it in plain words, as a notice, and a warning when the pack reads pages', () => {
    const line = describePackPermissions(manifest()).find((l) => l.kind === 'links')
    expect(line).toMatchObject({ level: 'notice', key: 'packs.perm.links', vars: {} })
    expect(EN['packs.perm.links']).toBe('Opens links to any website in a new tab')
    expect(NL['packs.perm.links']).toBe('Opent links naar elke website in een nieuw tabblad')
    const reads = describePackPermissions(manifest({ permissions: { ...NO_PACK_PERMISSIONS, sites: ['example.com'], links: 'any' } }))
    expect(reads.find((l) => l.kind === 'links')?.level).toBe('warning')
    // Right after the sites it may reach: the serious lines come first.
    expect(reads.map((l) => l.kind).indexOf('links')).toBeGreaterThan(reads.map((l) => l.kind).indexOf('read'))
    expect(describePackPermissions(manifest({ permissions: NO_PACK_PERMISSIONS })).some((l) => l.kind === 'links')).toBe(false)
  })

  it('asks again when an update adds it', () => {
    expect(permissionDiff(manifest({ permissions: NO_PACK_PERMISSIONS }), manifest()).map((l) => l.kind)).toEqual(['links'])
    expect(permissionDiff(manifest(), manifest())).toEqual([])
  })

  it('renders the line in English and Dutch', async () => {
    const PermissionList = await loadPermissionList()
    const lines = describePackPermissions(manifest())
    const html = renderToStaticMarkup(createElement(PermissionList, { lines, label: 'Permissions' }))
    expect(html).toContain('Opens links to any website in a new tab')
    expect(html).toContain('pk-perm--notice')
    setLanguage('nl')
    expect(renderToStaticMarkup(createElement(PermissionList, { lines, label: 'Rechten' }))).toContain('Opent links naar elke website in een nieuw tabblad')
  })
})

describe('the link decision', () => {
  const ask = (over: Partial<PackLinkAsk> = {}): PackLinkAsk => ({ url: 'https://news.example.org/story?id=1', via: 'open', links: 'any', network: [], trial: false, gesture: () => true, ...over })

  it('opens only http and https, never javascript:, file:, data: or a sign-in in the address', () => {
    for (const url of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'file:///etc/passwd', 'data:text/html,<p>x', 'about:blank', 'atelier-pack://reading/help.html', 'mailto:a@example.org', ' ftp://example.org/']) {
      expect(decidePackLink(ask({ url })), url).toEqual({ action: 'refuse', why: 'Only http and https addresses open.' })
    }
    expect(decidePackLink(ask({ url: 'https://user:secret@news.example.org/' }))).toMatchObject({ action: 'refuse', why: expect.stringMatching(/user name or password/) })
    expect(packLinkAddress('https://')).toEqual({ ok: false, why: 'That address is not valid.' })
    expect(decidePackLink(ask({ url: '  https://News.Example.org/a b  ' }))).toEqual({ action: 'open', href: 'https://news.example.org/a%20b', named: false })
  })

  it('opens any public website with links "any", after a click', () => {
    expect(decidePackLink(ask())).toEqual({ action: 'open', href: 'https://news.example.org/story?id=1', named: false })
    expect(decidePackLink(ask({ url: 'http://plain.example.org/' }))).toMatchObject({ action: 'open' })
    expect(decidePackLink(ask({ gesture: () => false }))).toMatchObject({ action: 'refuse', why: expect.stringMatching(/right after a click/) })
    expect(decidePackLink(ask({ via: 'window', gesture: () => false }))).toMatchObject({ action: 'refuse' })
    // Never this computer or the network: those go in permissions.network.
    for (const url of ['http://localhost:3000/', 'http://192.168.1.1/admin', 'https://printer.local/', 'https://[::1]/', 'https://intranet/']) {
      expect(decidePackLink(ask({ url })), url).toMatchObject({ action: 'refuse', why: expect.stringMatching(/public websites only/) })
    }
  })

  it('without it, opens only the hosts the pack names, as atelier.open did', () => {
    const named = ask({ links: undefined, network: ['docs.example.org'] })
    expect(decidePackLink({ ...named, url: 'https://news.example.org/' })).toMatchObject({ action: 'refuse', why: expect.stringMatching(/network permission.*permissions\.links "any"/) })
    // atelier.open to a named host needs no click (as before); the page's own link to it does.
    const noClick = vi.fn(() => false)
    expect(decidePackLink({ ...named, url: 'https://docs.example.org/guide', gesture: noClick })).toEqual({ action: 'open', href: 'https://docs.example.org/guide', named: true })
    expect(noClick).not.toHaveBeenCalled()
    expect(decidePackLink({ ...named, via: 'window', url: 'https://docs.example.org/guide', gesture: noClick })).toMatchObject({ action: 'refuse' })
    expect(decidePackLink({ ...named, via: 'window', url: 'https://docs.example.org/guide' })).toMatchObject({ action: 'open', named: true })
    // A connection's origin counts as named; plain http to the web doesn't.
    expect(decidePackLink({ ...named, network: ['https://orders.example.org'], url: 'https://orders.example.org/o/1' })).toMatchObject({ action: 'open', named: true })
    expect(decidePackLink({ ...named, url: 'http://docs.example.org/' })).toMatchObject({ action: 'refuse' })
  })

  it('opens nothing in a draft, and says what would', () => {
    expect(decidePackLink(ask({ trial: true }))).toEqual({ action: 'would-open', href: 'https://news.example.org/story?id=1', named: false })
    expect(decidePackLink(ask({ trial: true, gesture: () => false }))).toMatchObject({ action: 'refuse' })
  })

  it('decides a window-open handler’s details the same way', () => {
    const pack = { mode: 'installed' as const, permissions: { network: [], links: 'any' as const } }
    expect(decidePackWindowOpen({ url: 'https://news.example.org/' }, pack, () => true)).toMatchObject({ action: 'open' })
    expect(decidePackWindowOpen({ url: 'https://news.example.org/' }, pack, () => false)).toMatchObject({ action: 'refuse' })
    expect(decidePackWindowOpen({ url: 'https://news.example.org/' }, { ...pack, mode: 'test' }, () => true)).toMatchObject({ action: 'would-open' })
    expect(decidePackWindowOpen({ url: 'https://docs.example.org/' }, { mode: 'installed', permissions: { network: [] }, origins: ['https://docs.example.org'] }, () => true)).toMatchObject({ action: 'open', named: true })
    expect(decidePackWindowOpen({ url: 'https://docs.example.org/' }, { mode: 'installed', permissions: { network: [] } }, () => true)).toMatchObject({ action: 'refuse' })
  })

  it('picks the lines test_pack lists', () => {
    expect(linkLogLines(['would open https://a.example.org/', 'storage.set', 'link refused: A link opens only right after a click or key press in the page.', 'open refused: Only http and https addresses open.', 'fetch refused: no'])).toEqual([
      'would open https://a.example.org/',
      'link refused: A link opens only right after a click or key press in the page.',
      'open refused: Only http and https addresses open.',
    ])
  })
})

describe('the sandbox’s window-open handler', () => {
  function fakeContents(id: number) {
    const listeners = new Map<string, (...args: unknown[]) => void>()
    let handler: ((d: HandlerDetails) => { action: string }) | null = null
    const contents = {
      id,
      isDestroyed: () => false,
      on: (name: string, fn: (...args: unknown[]) => void) => listeners.set(name, fn),
      once: (name: string, fn: (...args: unknown[]) => void) => listeners.set(name, fn),
      setWindowOpenHandler: (fn: typeof handler) => {
        handler = fn
      },
    } as unknown as WebContents
    return { contents, listeners, open: (url: string) => handler?.({ url, frameName: '', features: '', disposition: 'foreground-tab', referrer: { url: '', policy: 'default' } } as HandlerDetails) }
  }

  it('always denies the window, hands the address on, and knows a click from a script', () => {
    const page = fakeContents(9001)
    const link = vi.fn()
    hardenPackLinks(page.contents, link)
    expect(page.open('https://news.example.org/')).toEqual({ action: 'deny' })
    expect(link).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://news.example.org/' }))
    expect(packLinkGesture(page.contents)).toBe(false)
    page.listeners.get('input-event')?.({}, { type: 'mouseMove' })
    expect(packLinkGesture(page.contents)).toBe(false)
    page.listeners.get('input-event')?.({}, { type: 'mouseDown' })
    // One click, one tab: the click's mouse up doesn't count again.
    expect(packLinkGesture(page.contents)).toBe(true)
    page.listeners.get('input-event')?.({}, { type: 'mouseUp' })
    expect(packLinkGesture(page.contents)).toBe(false)
    page.listeners.get('input-event')?.({}, { type: 'keyDown' })
    page.listeners.get('destroyed')?.()
    expect(gestures.had(9001)).toBe(false)
  })

  it('denies the window even when deciding throws', () => {
    const page = fakeContents(9002)
    hardenPackLinks(page.contents, () => {
      throw new Error('boom')
    })
    expect(page.open('https://news.example.org/')).toEqual({ action: 'deny' })
  })
})

describe('links in the bridge', () => {
  const page = { id: 1 } as unknown as WebContents
  function bridgeWith(over: Partial<BridgeDeps> = {}, clicked = true) {
    const log: string[] = []
    const deps: BridgeDeps = {
      contextOf: () => null,
      targetFor: () => null,
      isToolHost: () => false,
      storage: { read: () => ({}), write: () => undefined },
      log: (_c, line) => log.push(`${line.level}:${line.message}`),
      notify: vi.fn(),
      ask: vi.fn(async () => ''),
      copy: vi.fn(),
      open: vi.fn(),
      gesture: vi.fn(() => clicked),
      audit: vi.fn(),
      installedGrants: () => null,
      plugin: {} as BridgeDeps['plugin'],
      ...over,
    }
    return { bridge: createBridge(deps), deps, log }
  }
  const ctx = (m: PackManifest = manifest(), mode: PackContext['mode'] = 'installed'): PackContext => ({ packId: m.id, mode, manifest: m })

  it('atelier.open takes any website with the permission, right after a click', async () => {
    const { bridge, deps } = bridgeWith()
    expect(await bridge.run(page, ctx(), 'open', ['https://news.example.org/story'])).toBeNull()
    expect(deps.open).toHaveBeenCalledWith('https://news.example.org/story')
    const late = bridgeWith({}, false)
    await expect(late.bridge.run(page, ctx(), 'open', ['https://news.example.org/story'])).rejects.toThrow(/right after a click/)
    expect(late.deps.open).not.toHaveBeenCalled()
    const without = bridgeWith()
    await expect(without.bridge.run(page, ctx(manifest({ permissions: NO_PACK_PERMISSIONS })), 'open', ['https://news.example.org/'])).rejects.toThrow(/network permission/)
    await expect(without.bridge.run(page, ctx(), 'open', ['javascript:alert(1)'])).rejects.toThrow(/Only http and https/)
  })

  it('a named host still opens without a click, after the reach check', async () => {
    const refusal = vi.fn(async () => null)
    const { bridge, deps } = bridgeWith({ connections: { values: () => [], origins: () => [], refusal, setUp: vi.fn() } }, false)
    const named = ctx(manifest({ permissions: { ...NO_PACK_PERMISSIONS, network: ['docs.example.org'] } }))
    await bridge.run(page, named, 'open', ['https://docs.example.org/'])
    expect(deps.open).toHaveBeenCalledWith('https://docs.example.org/')
    expect(deps.gesture).not.toHaveBeenCalled()
    expect(refusal).toHaveBeenCalledWith(named, 'https://docs.example.org/')
  })

  it('a page’s own target=_blank link opens a tab, audited, and is refused (logged) without a click', async () => {
    const { bridge, deps, log } = bridgeWith({ contextOf: () => ctx() })
    await bridge.windowOpen(page, { url: 'https://news.example.org/a' })
    expect(deps.open).toHaveBeenCalledWith('https://news.example.org/a')
    expect(deps.audit).toHaveBeenCalledWith(ctx(), 'open', 'news.example.org')
    vi.mocked(deps.gesture!).mockReturnValue(false)
    await bridge.windowOpen(page, { url: 'https://news.example.org/b' })
    await bridge.windowOpen(page, { url: 'file:///etc/passwd' })
    expect(deps.open).toHaveBeenCalledTimes(1)
    expect(log).toEqual(['warn:link refused: A link opens only right after a click or key press in the page.', 'warn:link refused: Only http and https addresses open.'])
    // Not a pack's page: nothing happens.
    const stranger = bridgeWith()
    await stranger.bridge.windowOpen(page, { url: 'https://news.example.org/' })
    expect(stranger.deps.open).not.toHaveBeenCalled()
  })

  it('opens nothing in a test or the Studio, and logs what would', async () => {
    const wouldOpen = vi.fn()
    const { bridge, deps, log } = bridgeWith({ contextOf: () => ctx(manifest(), 'test'), wouldOpen })
    await bridge.run(page, ctx(manifest(), 'test'), 'open', ['https://news.example.org/a'])
    await bridge.windowOpen(page, { url: 'https://news.example.org/b' })
    await bridge.run(page, ctx(manifest(), 'draft'), 'open', ['https://news.example.org/c'])
    expect(deps.open).not.toHaveBeenCalled()
    expect(log).toEqual(['info:would open https://news.example.org/a', 'info:would open https://news.example.org/b', 'info:would open https://news.example.org/c'])
    expect(linkLogLines(log.map((l) => l.replace(/^\w+:/, '')))).toHaveLength(3)
    // Only the Studio's draft says so on screen; a test_pack run is nobody's screen.
    expect(wouldOpen).toHaveBeenCalledTimes(1)
    expect(wouldOpen).toHaveBeenCalledWith(page, ctx(manifest(), 'draft'), 'https://news.example.org/c')
  })

  it('shares atelier.open’s 5 tabs a minute', async () => {
    let at = 0
    const { bridge, deps } = bridgeWith({ contextOf: () => ctx(), now: () => at })
    for (let i = 0; i < 3; i++) await bridge.run(page, ctx(), 'open', ['https://news.example.org/'])
    for (let i = 0; i < 2; i++) await bridge.windowOpen(page, { url: 'https://news.example.org/' })
    await expect(bridge.run(page, ctx(), 'open', ['https://news.example.org/'])).rejects.toThrow(/5 tabs a minute/)
    await bridge.windowOpen(page, { url: 'https://news.example.org/' })
    expect(deps.open).toHaveBeenCalledTimes(5)
    at = 61_000
    await bridge.windowOpen(page, { url: 'https://news.example.org/' })
    expect(deps.open).toHaveBeenCalledTimes(6)
  })
})

describe('what companions read about links', () => {
  const skill = readFileSync(resolve(__dirname, '../src/main/skills/builtin/app-design/SKILL.md'), 'utf8')

  it('the API list, the guides and the design skill say when to ask for it and how to link', () => {
    expect(PACK_API.find((e) => e.op === 'open')?.needs).toMatch(/permissions\.links "any"/)
    expect(PACK_API.some((e) => e.op === null && e.call.includes('target="_blank"'))).toBe(true)
    for (const text of [BUILD_GUIDES.apps, BUILD_GUIDES.react, skill]) {
      expect(text).toMatch(/"?links"?: "any"/)
      expect(text).toMatch(/target="_blank"/)
      expect(text).toMatch(/reading list/i)
      expect(text).toMatch(/would open/)
    }
    expect(BUILD_GUIDES.apps.length).toBeLessThan(GUIDE_MAX_CHARS)
    expect(BUILD_GUIDES.react.length).toBeLessThan(GUIDE_MAX_CHARS)
  })
})
