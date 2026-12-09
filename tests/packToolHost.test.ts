/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Each tool host is a hidden window: a stand-in that records being destroyed.
const fake = vi.hoisted(() => {
  let nextId = 1
  class Contents {
    readonly id = nextId++
    readonly mainFrame = {}
    readonly sent: Array<{ callId: string }> = []
    on(): void {}
    setAudioMuted(): void {}
    send(_channel: string, message: { callId: string }): void {
      this.sent.push(message)
    }
  }
  class Window {
    readonly webContents = new Contents()
    destroyed = false
    readonly #closed: Array<() => void> = []
    constructor() {
      windows.push(this)
    }
    isDestroyed(): boolean {
      return this.destroyed
    }
    destroy(): void {
      this.destroyed = true
      for (const fn of this.#closed) fn()
    }
    on(event: string, fn: () => void): void {
      if (event === 'closed') this.#closed.push(fn)
    }
    loadURL(): Promise<void> {
      return Promise.resolve()
    }
  }
  const windows: Window[] = []
  const handlers = new Map<string, (event: unknown, raw?: unknown) => void>()
  return { Window, windows, handlers }
})

vi.mock('electron', () => ({
  BrowserWindow: fake.Window,
  ipcMain: { on: (channel: string, fn: (event: unknown, raw?: unknown) => void) => fake.handlers.set(channel, fn), off: () => undefined },
}))

import { NO_PACK_PERMISSIONS, PACK_IPC, type PackManifest } from '@shared/packs'
import { PackToolHost } from '../src/main/packs/toolHost'

// Tool hosts (docs/packs.md › Tools): each is a renderer process, so none
// lives forever, only a few are open at once, and the savers close idle ones.

const manifest = (id: string): PackManifest => ({ format: 'atelier-pack', manifestVersion: 1, id, name: id, version: '1.0.0', description: 'A pack.', contributes: {}, permissions: { ...NO_PACK_PERMISSIONS } })
const ctx = (id: string) => ({ packId: id, mode: 'installed' as const, manifest: manifest(id) })
const opts = (signal?: AbortSignal) => ({ chatId: null, companionId: null, target: null, ...(signal ? { signal } : {}) })

type Win = InstanceType<typeof fake.Window>

/** Lets queued calls get as far as they can. */
async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

/** The host's page loaded. */
function ready(win: Win): void {
  fake.handlers.get(PACK_IPC.toolReady)?.({ sender: win.webContents, senderFrame: win.webContents.mainFrame })
}

/** Answers the host's calls: ready, then every call sent so far. */
async function answer(win: Win): Promise<void> {
  const sender = win.webContents
  ready(win)
  await flush()
  for (const m of sender.sent.splice(0)) fake.handlers.get(PACK_IPC.toolResult)?.({ sender, senderFrame: sender.mainFrame }, { callId: m.callId, ok: true, value: 'done' })
  await flush()
}

beforeEach(() => {
  vi.useFakeTimers()
  fake.windows.length = 0
})
afterEach(() => {
  vi.useRealTimers()
})

function host(over: { maxHosts?: number; lighter?: () => boolean } = {}) {
  return new PackToolHost({ sandbox: { viewPreferences: () => ({}), harden: () => undefined } as never, log: () => undefined, idleMs: 60_000, readyMs: 600_000, timeoutMs: 600_000, ...over })
}

describe('tool hosts', () => {
  it('closes a host whose only call was stopped before it ran', async () => {
    const tools = host()
    const stop = new AbortController()
    stop.abort()
    expect(await tools.call(ctx('alpha'), 'go', {}, opts(stop.signal))).toEqual({ ok: false, error: 'Stopped.' })
    const [win] = fake.windows
    ready(win as Win)
    expect(win?.destroyed).toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(win?.destroyed).toBe(true)
    tools.dispose()
  })

  it('never closes a host for being idle while a call runs', async () => {
    const tools = host()
    const running = tools.call(ctx('alpha'), 'go', {}, opts())
    const win = fake.windows[0] as Win
    ready(win)
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    expect(win.destroyed).toBe(false)
    await answer(win)
    expect(await running).toEqual({ ok: true, value: 'done' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(win.destroyed).toBe(true)
    tools.dispose()
  })

  it('says when it is running a background job, and only then', async () => {
    const tools = host()
    const job = tools.call(ctx('alpha'), 'job:checks', {}, opts())
    const win = fake.windows[0] as Win
    ready(win)
    await flush()
    expect(tools.runningJob(win.webContents as never)).toBe(true)
    await answer(win)
    await job
    expect(tools.runningJob(win.webContents as never)).toBe(false)
    const call = tools.call(ctx('alpha'), 'svc:seo-audit#check_page', {}, opts())
    await flush()
    expect(tools.runningJob(win.webContents as never)).toBe(false)
    await answer(win)
    await call
    tools.dispose()
  })

  it('keeps a few open at once, closing the one used longest ago that has nothing to do', async () => {
    const tools = host({ maxHosts: 2 })
    for (const id of ['alpha', 'beta']) {
      const call = tools.call(ctx(id), 'go', {}, opts())
      await answer(fake.windows.at(-1) as Win)
      await call
      await vi.advanceTimersByTimeAsync(1_000)
    }
    const [alpha, beta] = fake.windows
    // A busy host stays, even over the cap.
    const busy = tools.call(ctx('alpha'), 'go', {}, opts())
    const gamma = tools.call(ctx('gamma'), 'go', {}, opts())
    expect(beta?.destroyed).toBe(true)
    expect(alpha?.destroyed).toBe(false)
    await answer(alpha as Win)
    await answer(fake.windows.at(-1) as Win)
    expect(await Promise.all([busy, gamma])).toEqual([{ ok: true, value: 'done' }, { ok: true, value: 'done' }])
    tools.dispose()
  })

  it('closes idle hosts at once when a saver starts holding back, and sooner while it does', async () => {
    let light = false
    const tools = host({ lighter: () => light })
    const first = tools.call(ctx('alpha'), 'go', {}, opts())
    await answer(fake.windows[0] as Win)
    await first
    light = true
    tools.lighten()
    expect(fake.windows[0]?.destroyed).toBe(true)
    const second = tools.call(ctx('beta'), 'go', {}, opts())
    await answer(fake.windows[1] as Win)
    await second
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fake.windows[1]?.destroyed).toBe(true)
    tools.dispose()
  })
})
