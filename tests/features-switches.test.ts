/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { on: () => undefined, off: () => undefined, getPath: () => tmpdir() },
  safeStorage: { isEncryptionAvailable: () => false },
}))

import { AI_COMMANDS, AI_DESTINATIONS, destinationsGone, destinationsOff, destinationsOffered, featureOffAt, launchChoices, optionDestinations, pageGone } from '@shared/features'
import { SETTINGS_INDEX } from '@shared/settingsIndex'
import { AI_OFF_REASON, EngineUnavailableError, createQuickModel } from '../src/main/agent/quick'
import { CommandRegistry } from '../src/main/commands'
import { createAddressProviders } from '../src/main/omniboxProviders'
import { featurePolicy } from '../src/main/featurePolicy'
import { packPolicyFrom, readPolicyValues } from '../src/main/packs/policy'
import { SettingsStore } from '../src/main/settings'
import { offerCardFor } from '../src/main/meetings/capture/cards'
import { applyWorkspace } from '../src/main/userProfile'
import { startPlan } from '../src/renderer/src/components/newtab/searchLogic'
import { AI_SETTINGS_PAGES, settingsNav } from '../src/renderer/src/settings/logic/nav'

// Settings › Features (ST-70 to ST-76): the AI switch and Meetings take their
// whole feature away (rows, pages, commands, model calls) and bring it back
// untouched; an organisation can set either one for everyone.

const dirs: string[] = []
const tmp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'atelier-features-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const ON = { aiEnabled: true, meetings: true }

describe('what a switch turns off', () => {
  it('takes the companion’s destinations away with AI, and Meetings on its own', () => {
    expect(destinationsOff(ON).size).toBe(0)
    expect([...destinationsOff({ aiEnabled: false, meetings: true })].sort()).toEqual([...AI_DESTINATIONS].sort())
    expect([...destinationsOff({ aiEnabled: true, meetings: false })]).toEqual(['meetings'])
    // AI's pages are gone with AI; an off Meetings stays findable (ST-77).
    expect(pageGone('chat', { aiEnabled: false, meetings: true })).toBe(true)
    expect(pageGone('meetings', { aiEnabled: true, meetings: false })).toBe(false)
    expect(pageGone('history', { aiEnabled: false, meetings: false })).toBe(false)
    expect([...destinationsGone({ aiEnabled: true, meetings: false })]).toEqual([])
    expect([...destinationsOffered({ aiEnabled: true, meetings: false })]).toEqual(['meetings'])
  })

  it('names the feature behind an address that is off, so the page says so', () => {
    const aiOff = { aiEnabled: false, meetings: true }
    expect(featureOffAt('atelier://chats', aiOff)).toBe('ai')
    expect(featureOffAt('atelier://chat/abc', aiOff)).toBe('ai')
    expect(featureOffAt('atelier://routines', aiOff)).toBe('ai')
    expect(featureOffAt('atelier://library/files', aiOff)).toBe('ai')
    expect(featureOffAt('atelier://meetings', { aiEnabled: true, meetings: false })).toBe('meetings')
    // Everything else, and everything with the switches on, draws as before.
    expect(featureOffAt('atelier://settings/features', aiOff)).toBeNull()
    expect(featureOffAt('atelier://history', aiOff)).toBeNull()
    expect(featureOffAt('atelier://chats', ON)).toBeNull()
    expect(featureOffAt('https://example.com', aiOff)).toBeNull()
  })

  it('makes the companion’s commands unavailable, in menus and on their keys', async () => {
    const reg = new CommandRegistry()
    const ran: string[] = []
    reg.register('new-chat', () => void ran.push('new-chat'))
    reg.register('find', () => void ran.push('find'))
    let ai = false
    reg.setGate((id) => !AI_COMMANDS.has(id) || ai)
    expect(await reg.run('new-chat', null)).toBe(false)
    expect(reg.available(null)['new-chat']?.enabled).toBe(false)
    await reg.run('find', null)
    expect(ran).toEqual(['find'])
    ai = true
    await reg.run('new-chat', null)
    expect(ran).toEqual(['find', 'new-chat'])
  })

  it('sends nothing to a model through QuickModel while AI is off', async () => {
    const create = vi.fn(async () => ({ content: [{ type: 'text' as const, text: 'hi' }], stop_reason: 'end_turn' }))
    let off = true
    const quick = createQuickModel({ engine: () => 'api-key', apiKey: () => 'sk-test', client: () => ({ messages: { create } }), others: {}, aiOff: () => off })
    expect(await quick.ready()).toMatchObject({ ok: false, engine: null, reason: AI_OFF_REASON })
    await expect(quick.text({ system: 's', prompt: 'p' })).rejects.toBeInstanceOf(EngineUnavailableError)
    expect(create).not.toHaveBeenCalled()
    off = false
    expect(await quick.ready()).toMatchObject({ ok: true, engine: 'api-key' })
  })

  it('leaves New Tab with Go to and Search only', () => {
    const engine = { id: 'smoke', name: 'Smoke Search', template: 'https://search.test/?q=%s' }
    // Even a stored companion mode searches: there is nothing to ask.
    const plan = startPlan('best pizza', 'companion', engine, false)
    expect(plan.actions.map((a) => a.kind)).toEqual(['search'])
    expect(plan.enter).toMatchObject({ kind: 'search' })
    expect(plan.alt).toBeNull()
    expect(startPlan('example.com', 'web', engine, false).actions.map((a) => a.kind)).toEqual(['go', 'search'])
  })

  it('takes the AI pages out of the Settings nav, keeping Features', () => {
    const ids = (ai: boolean): string[] => settingsNav(undefined, null, ai).flatMap((g) => g.entries.map((e) => e.id))
    expect(ids(true)).toEqual(expect.arrayContaining(['features', ...AI_SETTINGS_PAGES]))
    expect(ids(false)).toContain('features')
    for (const page of AI_SETTINGS_PAGES) expect(ids(false)).not.toContain(page)
  })

  it('finds the switches from the settings search', () => {
    const anchors = SETTINGS_INDEX.filter((e) => e.page === 'features').map((e) => e.anchor)
    expect(anchors).toEqual(expect.arrayContaining(['', 'features-ai', 'features-meetings', 'features-chat-tips']))
  })
})

describe('the switches as settings', () => {
  it('starts a new install with AI on, Meetings off and the page square', () => {
    const store = new SettingsStore(tmp())
    expect(store.get()).toMatchObject({ aiEnabled: true, meetings: false, roundedPage: false })
    expect(store.get().sidebar.edgeReveal).toBe(true)
  })

  it('keeps Meetings on for someone who had them before the switch', () => {
    const dir = tmp()
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ onboarded: true, theme: 'dark' }))
    expect(new SettingsStore(dir).get().meetings).toBe(true)
    // Once saved, their own choice is read back.
    const store = new SettingsStore(dir)
    store.update({ meetings: false })
    expect(new SettingsStore(dir).get().meetings).toBe(false)
  })
})

describe('the organisation’s policy (ST-76)', () => {
  it('reads AiEnabled and MeetingsEnabled as booleans or 0 and 1, and says what it ignored', () => {
    expect(featurePolicy({ AiEnabled: 0, MeetingsEnabled: true, PackSideloading: 0 })).toEqual({ managed: { aiEnabled: false, meetings: true }, problems: [] })
    expect(featurePolicy({ AiEnabled: 'off' })).toEqual({ managed: {}, problems: [expect.stringContaining('AiEnabled')] })
    expect(featurePolicy({})).toEqual({ managed: {}, problems: [] })
  })

  it('shares one read with the packs’ part, which ignores the feature switches', async () => {
    const values = await readPolicyValues({ platform: 'win32', readValues: async (k): Promise<Record<string, string | number>> => (k.startsWith('HKEY_LOCAL_MACHINE') ? { AiEnabled: 0 } : {}) })
    expect(values.raw).toEqual({ AiEnabled: 0 })
    expect(values.source).toContain('HKLM')
    expect(featurePolicy(values.raw).managed).toEqual({ aiEnabled: false })
    expect(packPolicyFrom(values).policy.managed).toBe(false)
    expect(packPolicyFrom(await readPolicyValues({ platform: 'win32', readValues: async () => ({}) })).policy.managed).toBe(false)
  })

  it('wins over the saved switch, refuses changes, and is saved for the next launch', () => {
    const dir = tmp()
    const store = new SettingsStore(dir)
    const changes: boolean[] = []
    store.on('changed', (next) => void changes.push(next.aiEnabled))
    store.setManaged({ aiEnabled: false })
    expect(store.get().aiEnabled).toBe(false)
    expect(store.view().managed).toEqual({ aiEnabled: false })
    expect(changes).toEqual([false])
    // The person's patch leaves the managed value alone; the rest of the patch still applies.
    store.update({ aiEnabled: true, roundedPage: true })
    expect(store.get()).toMatchObject({ aiEnabled: false, roundedPage: true })
    // The next launch starts with AI off before the policy is read again.
    const next = new SettingsStore(dir)
    expect(next.get().aiEnabled).toBe(false)
    expect(next.view().managed).toBeUndefined()
  })
})

describe('sidebar options with AI off (SH-09, ST-71)', () => {
  it('lists no AI destination to show or hide, and keeps your order and an off Meetings', () => {
    const order = ['packs', 'meetings', 'more', 'chats', 'files']
    expect(optionDestinations(order, { aiEnabled: true, meetings: true }).filter((d) => order.includes(d))).toEqual(['packs', 'meetings', 'chats', 'files'])
    const off = optionDestinations(order, { aiEnabled: false, meetings: false })
    for (const d of AI_DESTINATIONS) expect(off).not.toContain(d)
    expect(off.slice(0, 2)).toEqual(['packs', 'meetings'])
    expect(off).toContain('workspace')
  })
})

describe('the command bar with AI off (ST-70, ST-71)', () => {
  it('offers no companion command and no companion settings page', async () => {
    const commands = new CommandRegistry()
    commands.register('new-chat', () => undefined)
    commands.register('find', () => undefined)
    let ai = false
    commands.setGate((id) => !AI_COMMANDS.has(id) || ai)
    const sources = { settings: { get: () => ({ aiEnabled: ai, meetings: true }) }, commands, platform: 'darwin' } as never
    const providers = createAddressProviders(sources)
    const rows = async (provider: string, text: string): Promise<string[]> => (await providers.find((p) => p.id === provider)!.query(text, {} as never)).map((r) => r.id)
    expect(commands.allowed('new-chat')).toBe(false)
    expect(commands.allowed('find')).toBe(true)
    expect(await rows('address.commands', 'new chat')).not.toContain('commands:command:new-chat')
    expect(await rows('address.commands', 'find')).toContain('commands:command:find')
    const settingsRows = async (text: string): Promise<string[]> => rows('address.settings', text)
    expect((await settingsRows('quick decisions')).filter((id) => id.includes('decisions'))).toEqual([])
    expect((await settingsRows('model and key')).filter((id) => id.endsWith(':page:model'))).toEqual([])
    expect(await settingsRows('chat tips')).not.toContain('settings:features-chat-tips')
    // Turning AI off itself stays findable.
    expect(await settingsRows('turn off ai')).toContain('settings:features-ai')
    ai = true
    expect(commands.allowed('new-chat')).toBe(true)
    expect(await rows('address.commands', 'new chat')).toContain('commands:command:new-chat')
    expect(await settingsRows('model and key')).toContain('settings:page:model')
  })
})

describe('setup’s last step (ON-19)', () => {
  it('offers the first chat and Just the browser with AI on, and only the browser with AI off', () => {
    expect(launchChoices({ aiEnabled: true })).toEqual({ firstChat: true, justBrowser: true, aiOff: null })
    // ST-76: the organisation sets AI on: no Just the browser.
    expect(launchChoices({ aiEnabled: true, managed: { aiEnabled: true } })).toEqual({ firstChat: true, justBrowser: false, aiOff: null })
    // AI off, by the organisation or by you: no chat that would fail, just the browser.
    expect(launchChoices({ aiEnabled: false, managed: { aiEnabled: false } })).toEqual({ firstChat: false, justBrowser: false, aiOff: 'managed' })
    expect(launchChoices({ aiEnabled: false })).toEqual({ firstChat: false, justBrowser: false, aiOff: 'yours' })
    expect(launchChoices({ aiEnabled: false, managed: {} })).toMatchObject({ aiOff: 'yours' })
  })
})

describe('an off feature is offered where it helps, not left in Settings (ST-77)', () => {
  const cards = { meetingCards: { all: false, kinds: [], sites: [] }, transcription: { alertMeetingSites: true, alertCalendar: true } }
  const input = (patch: Partial<{ meetings: boolean; meetingsOffered: boolean; aiEnabled: boolean; available: boolean; url: string }> = {}) => ({
    url: patch.url ?? 'https://meet.google.com/abc-defg-hij',
    agentControlled: false,
    recording: false,
    available: patch.available ?? true,
    settings: { ...cards, meetings: patch.meetings ?? false, meetingsOffered: patch.meetingsOffered ?? false, aiEnabled: patch.aiEnabled ?? true },
  })

  it('offers Meetings once on a call site while it is off', () => {
    expect(offerCardFor(input())?.payload).toMatchObject({ mode: 'offer', provider: 'meet', host: 'meet.google.com' })
    // Once only, never on top of Meetings, never after "Just the browser", never where it couldn't work.
    expect(offerCardFor(input({ meetingsOffered: true }))).toBeNull()
    expect(offerCardFor(input({ meetings: true }))).toBeNull()
    expect(offerCardFor(input({ aiEnabled: false }))).toBeNull()
    expect(offerCardFor(input({ available: false }))).toBeNull()
    expect(offerCardFor(input({ url: 'https://example.com/' }))).toBeNull()
    expect(offerCardFor({ ...input(), settings: { ...input().settings, meetingCards: { all: true, kinds: [], sites: [] } } })).toBeNull()
    // ST-76: the organisation sets Meetings, so there is nothing to turn on here.
    expect(offerCardFor({ ...input(), settings: { ...input().settings, managed: { meetings: false } } })).toBeNull()
    expect(offerCardFor({ ...input(), settings: { ...input().settings, managed: { aiEnabled: true } } })).not.toBeNull()
  })

  it('turns Meetings on when setup keeps the row you asked for', () => {
    const plan = { destinations: { chats: true, meetings: true } as never, showcase: [], guided: false, routines: [], skills: [], connectors: [], calls: true }
    const turnOnMeetings = vi.fn()
    applyWorkspace(plan as never, { destinations: {}, routines: [] } as never, {} as never, { setDestinations: () => undefined, saveRoutine: () => undefined, turnOnMeetings })
    expect(turnOnMeetings).toHaveBeenCalledTimes(1)
    // Unticked in the review: Meetings stays off.
    applyWorkspace(plan as never, { destinations: { meetings: false }, routines: [] } as never, {} as never, { setDestinations: () => undefined, saveRoutine: () => undefined, turnOnMeetings })
    expect(turnOnMeetings).toHaveBeenCalledTimes(1)
    // A row there only by default (you said nothing about calls) turns nothing on.
    applyWorkspace({ ...plan, calls: false } as never, { destinations: { meetings: true }, routines: [] } as never, {} as never, { setDestinations: () => undefined, saveRoutine: () => undefined, turnOnMeetings })
    expect(turnOnMeetings).toHaveBeenCalledTimes(1)
  })

  it('shows Workspace, core to the browser, once for a profile from before 1.10', () => {
    const dir = tmp()
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ onboarded: true, sidebar: { destinations: { workspace: false } } }))
    const store = new SettingsStore(dir)
    expect(store.get().sidebar.destinations.workspace).toBe(true)
    expect(new SettingsStore(tmp()).get().sidebar.destinations.workspace).toBe(true)
  })
})
