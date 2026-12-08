/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// atelier.companion.draft (docs/packs.md): a pack's page hands the person's
// companion a question. It waits in a new chat's composer, marked as the
// pack's, until the person sends it; the pack can't send it, can't read the
// chat and hears nothing back. It is declared (permissions.companion), shown
// on the review card, checked and limited in the bridge, and audited.

import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn(), off: vi.fn(), removeHandler: vi.fn() },
}))

import type { WebContents } from 'electron'
import { NO_PACK_PERMISSIONS, PACK_API, PACK_DRAFT_MAX, PACK_MANIFEST_FILE, describePackPermissions, permissionDiff, type PackManifest } from '@shared/packs'
import { EN } from '@shared/i18n/en'
import { NL } from '@shared/i18n/nl'
import { BRIDGE_OPS, createBridge, type BridgeDeps, type PackContext } from '../src/main/packs/bridge'
import { validatePack, type PackFiles } from '../src/main/packs/manifest'

const manifest = (over: Partial<PackManifest> = {}): PackManifest => ({
  format: 'atelier-pack',
  manifestVersion: 1,
  id: 'helper',
  name: 'Helper',
  version: '1.0.0',
  description: 'Helps.',
  contributes: { panels: [{ id: 'main', title: 'Main', html: 'p.html' }] },
  permissions: { ...NO_PACK_PERMISSIONS, companion: true },
  ...over,
})

function bridgeWith(over: Partial<BridgeDeps> = {}) {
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
    draft: vi.fn(),
    installedGrants: () => null,
    plugin: {} as BridgeDeps['plugin'],
    ...over,
  }
  return { bridge: createBridge(deps), deps, log }
}

const ctx = (m: PackManifest = manifest()): PackContext => ({ packId: m.id, mode: 'installed', manifest: m })
const page = {} as WebContents

describe('atelier.companion.draft in the bridge', () => {
  it('places the text through the runtime and answers nothing about the chat', async () => {
    const { bridge, deps } = bridgeWith()
    expect(await bridge.run(page, ctx(), 'companion.draft', ['  /seo-coach Where does acme.com stand?  '])).toBeNull()
    expect(deps.draft).toHaveBeenCalledWith(page, ctx(), '/seo-coach Where does acme.com stand?')
  })

  it('needs the permission, a page rather than the tool host, and a question of sensible length', async () => {
    const { bridge, deps, log } = bridgeWith({ isToolHost: (s) => s === tool })
    const tool = {} as WebContents
    await expect(bridge.run(page, ctx(manifest({ permissions: NO_PACK_PERMISSIONS })), 'companion.draft', ['Hi'])).rejects.toThrow(/no companion permission/)
    await expect(bridge.run(tool, ctx(), 'companion.draft', ['Hi'])).rejects.toThrow(/Only an app’s or panel’s page/)
    await expect(bridge.run(page, ctx(), 'companion.draft', ['   '])).rejects.toThrow(/arguments are wrong/)
    await expect(bridge.run(page, ctx(), 'companion.draft', ['x'.repeat(PACK_DRAFT_MAX + 1)])).rejects.toThrow(/arguments are wrong/)
    await expect(bridge.run(page, ctx(), 'companion.draft', [{ text: 'Hi', send: true }])).rejects.toThrow(/arguments are wrong/)
    expect(deps.draft).not.toHaveBeenCalled()
    expect(log.every((l) => l.startsWith('warn:companion.draft refused'))).toBe(true)
  })

  it('does nothing in a test run, and hands over five questions a minute at most', async () => {
    let at = 0
    const { bridge, deps } = bridgeWith({ now: () => at })
    await bridge.run(page, { ...ctx(), mode: 'test' }, 'companion.draft', ['Hi'])
    expect(deps.draft).not.toHaveBeenCalled()
    for (let i = 0; i < 5; i++) await bridge.run(page, ctx(), 'companion.draft', ['Hi'])
    await expect(bridge.run(page, ctx(), 'companion.draft', ['Hi'])).rejects.toThrow(/5 questions a minute/)
    // Its own budget: opening tabs doesn't use it up, and a minute later it is back.
    at = 61_000
    await bridge.run(page, ctx(), 'companion.draft', ['Hi'])
    expect(deps.draft).toHaveBeenCalledTimes(6)
  })

  it('refuses when the page isn’t on screen, or Atelier has no companion to hand it to', async () => {
    const hidden = bridgeWith({ draft: () => { throw new Error('Only the page you’re looking at can hand your companion a question.') } })
    await expect(hidden.bridge.run(page, ctx(), 'companion.draft', ['Hi'])).rejects.toThrow(/looking at/)
    expect(hidden.log[0]).toMatch(/^warn:companion\.draft refused/)
    const none = bridgeWith({ draft: undefined })
    await expect(none.bridge.run(page, ctx(), 'companion.draft', ['Hi'])).rejects.toThrow(/can’t take a question/)
  })

  it('is listed for pack authors and in the build guide', () => {
    expect(BRIDGE_OPS).toContain('companion.draft')
    expect(PACK_API.find((e) => e.op === 'companion.draft')).toMatchObject({ call: 'atelier.companion.draft(text)', status: 'available' })
    expect(PACK_API.find((e) => e.op === 'companion.draft')?.needs).toMatch(/permissions\.companion.*never sends/)
  })
})

describe('permissions.companion', () => {
  const files = (m: Record<string, unknown>): PackFiles => new Map([[PACK_MANIFEST_FILE, Buffer.from(JSON.stringify(m))], ['p.html', Buffer.from('<p>hi</p>')], ['skills/a/SKILL.md', Buffer.from('---\nname: a\ndescription: A skill.\n---\nDo a.')]])
  const base = { format: 'atelier-pack', manifestVersion: 1, id: 'helper', name: 'Helper', version: '1.0.0', description: 'Helps.' }

  it('is shown on the review card as a notice, and an update that adds it asks again', () => {
    const lines = describePackPermissions(manifest())
    const line = lines.find((l) => l.kind === 'companionDraft')
    expect(line).toMatchObject({ level: 'notice', key: 'packs.perm.companionDraft' })
    expect(EN[line?.key as keyof typeof EN]).toMatch(/you read it and send it yourself/)
    expect(NL[line?.key as keyof typeof NL]).toMatch(/verstuurt hem zelf/)
    expect(describePackPermissions(manifest({ permissions: NO_PACK_PERMISSIONS })).some((l) => l.kind === 'companionDraft')).toBe(false)
    expect(permissionDiff(manifest({ permissions: NO_PACK_PERMISSIONS }), manifest()).map((l) => l.kind)).toEqual(['companionDraft'])
  })

  it('is a manifest declaration only an app or panel can make', () => {
    const ok = validatePack(files({ ...base, contributes: { panels: [{ id: 'main', title: 'Main', html: 'p.html' }] }, permissions: { companion: true } }))
    expect(ok.ok ? ok.pack.manifest.permissions.companion : ok.problems).toBe(true)
    const skillsOnly = validatePack(files({ ...base, contributes: { skills: ['skills/a'] }, permissions: { companion: true } }))
    expect(skillsOnly.ok ? [] : skillsOnly.problems).toEqual([expect.stringMatching(/^permissions\.companion: only an app’s or panel’s pages/)])
    const wrong = validatePack(files({ ...base, contributes: { panels: [{ id: 'main', title: 'Main', html: 'p.html' }] }, permissions: { companion: 'yes' } }))
    expect(wrong.ok).toBe(false)
  })

  it('names who wrote the question in the composer, in both languages', () => {
    expect(EN['packs.draft.from']).toContain('{name}')
    expect(NL['packs.draft.from']).toContain('{name}')
  })
})
