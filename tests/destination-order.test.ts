/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { on: () => undefined, off: () => undefined, getPath: () => tmpdir() },
  safeStorage: { isEncryptionAvailable: () => false },
}))

import { DEFAULT_DESTINATION_ORDER, DESTINATIONS, destinationOrder, moveDestination, type DestinationSlot } from '@shared/url'
import { DEFAULT_SETTINGS, applySettingsPatch, migrateSettings, settingsPatchSchema } from '../src/main/settings'

// SH-07b: the sidebar's top rows (All chats, Workspace, Packs, More…) stand in
// the order the person gives them. The order is stored once per profile and
// read forgivingly, so a destination added later still gets a row.

describe('destinationOrder', () => {
  it('is the shipped order, More last, when nothing is saved', () => {
    expect(destinationOrder([])).toEqual([...DESTINATIONS, 'more'])
    expect(destinationOrder(undefined)).toEqual(DEFAULT_DESTINATION_ORDER)
  })

  it('keeps a saved order, More anywhere in it', () => {
    const saved: DestinationSlot[] = ['workspace', 'more', 'chats', 'packs', 'routines', 'connectors', 'skills', 'meetings', 'guides', 'files']
    expect(destinationOrder(saved)).toEqual(saved)
  })

  it('drops unknown and repeated slots', () => {
    const order = destinationOrder(['nonsense', 'packs', 'packs', 'chats'])
    expect(order.filter((s) => s === 'packs')).toHaveLength(1)
    expect(order).not.toContain('nonsense')
    expect([...order].sort()).toEqual([...DEFAULT_DESTINATION_ORDER].sort())
  })

  it('puts a slot the saved order lacks after the one it follows by default', () => {
    // A profile saved before `files` existed: it lands after `guides`, its default neighbour.
    const saved = DEFAULT_DESTINATION_ORDER.filter((s) => s !== 'files').reverse()
    const order = destinationOrder(saved)
    expect(order.indexOf('files')).toBe(order.indexOf('guides') + 1)
    // The first default slot, missing, goes to the top.
    expect(destinationOrder(['more', 'packs'])[0]).toBe('chats')
  })
})

describe('moveDestination', () => {
  const order = [...DEFAULT_DESTINATION_ORDER]

  it('moves a row to an index among the rows on screen', () => {
    const visible: DestinationSlot[] = ['chats', 'workspace', 'more']
    // More to the top.
    const top = moveDestination(order, visible, 'more', 0)
    expect(top.filter((s) => visible.includes(s))).toEqual(['more', 'chats', 'workspace'])
    // All chats to the end.
    const end = moveDestination(order, visible, 'chats', 2)
    expect(end.filter((s) => visible.includes(s))).toEqual(['workspace', 'more', 'chats'])
  })

  it('leaves the hidden slots where they were relative to each other', () => {
    const visible: DestinationSlot[] = ['chats', 'workspace', 'more']
    const next = moveDestination(order, visible, 'workspace', 0)
    const hidden = (list: DestinationSlot[]): DestinationSlot[] => list.filter((s) => !visible.includes(s))
    expect(hidden(next)).toEqual(hidden(order))
    expect(next).toHaveLength(order.length)
  })

  it('a step up or down is the index one either side', () => {
    const visible: DestinationSlot[] = ['chats', 'routines', 'workspace', 'more']
    const down = moveDestination(order, visible, 'routines', 2)
    expect(down.filter((s) => visible.includes(s))).toEqual(['chats', 'workspace', 'routines', 'more'])
    const up = moveDestination(order, visible, 'routines', 0)
    expect(up.filter((s) => visible.includes(s))).toEqual(['routines', 'chats', 'workspace', 'more'])
  })

  it('clamps an index past either end', () => {
    const visible: DestinationSlot[] = ['chats', 'more']
    expect(moveDestination(order, visible, 'chats', 99).filter((s) => visible.includes(s))).toEqual(['more', 'chats'])
    expect(moveDestination(order, visible, 'more', -5).filter((s) => visible.includes(s))).toEqual(['more', 'chats'])
  })
})

describe('the saved order', () => {
  it('starts empty: the shipped order', () => {
    expect(DEFAULT_SETTINGS.sidebar.order).toEqual([])
  })

  it('a patch replaces it whole, and the other sidebar options stay', () => {
    const patch = settingsPatchSchema.parse({ sidebar: { order: ['more', 'chats'] } })
    const next = applySettingsPatch(DEFAULT_SETTINGS, patch)
    expect(next.sidebar.order).toEqual(['more', 'chats'])
    expect(next.sidebar.destinations).toEqual(DEFAULT_SETTINGS.sidebar.destinations)
    expect(applySettingsPatch(next, settingsPatchSchema.parse({ sidebar: { order: ['packs'] } })).sidebar.order).toEqual(['packs'])
  })

  it('survives a restart, and a bad value on disk falls back on its own', () => {
    expect(migrateSettings({ sidebar: { order: ['workspace', 'more'], edgeReveal: true } }).sidebar.order).toEqual(['workspace', 'more'])
    const bad = migrateSettings({ sidebar: { order: 'chats', edgeReveal: false } })
    expect(bad.sidebar.order).toEqual([])
    expect(bad.sidebar.edgeReveal).toBe(false)
  })
})
