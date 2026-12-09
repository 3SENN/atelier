/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ desktopCapturer: {}, screen: {} }))

import { watchScript } from '../src/main/voice/platform'

// MV-17: the correction watch runs in the page (its own isolated world) and
// must only learn from what the person changes, never from the page itself.

type Listener = (e: { isTrusted: boolean }) => void

function page(value: string) {
  const listeners = new Map<string, Set<Listener>>()
  const target = {
    addEventListener: (type: string, fn: Listener) => void (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn),
    removeEventListener: (type: string, fn: Listener) => void listeners.get(type)?.delete(fn),
  }
  const el = { ...target, tagName: 'TEXTAREA', value, type: 'textarea', shadowRoot: null, isContentEditable: false }
  const fire = (type: string, isTrusted: boolean): void => {
    for (const fn of [...(listeners.get(type) ?? [])]) fn({ isTrusted })
  }
  const run = (typed: string): Promise<string | null> =>
    new Function('document', 'window', `return ${watchScript(typed)}`)({ activeElement: el }, { ...target }) as Promise<string | null>
  return { el, fire, run }
}

describe('the correction watch', () => {
  it('takes what the person changed', async () => {
    const p = page('We use figma daily.')
    const result = p.run('We use figma daily.')
    p.el.value = 'We use Figma daily.'
    p.fire('input', true)
    p.fire('blur', true)
    expect(await result).toBe('We use Figma daily.')
  })

  it('ignores what the page changes itself', async () => {
    const p = page('We use figma daily.')
    const result = p.run('We use figma daily.')
    p.el.value = 'We use Figmah daily.'
    p.fire('input', false)
    p.fire('blur', true)
    expect(await result).toBeNull()
  })
})
