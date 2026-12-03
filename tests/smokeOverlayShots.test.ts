/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest'
import { cancellable, lateGrace, sleep, waitFor, within } from '../src/main/smokeKit'
import { closeOverlaysSince, drawnScript, openOverlayIds, settleOverlays, withOverlaysClosed, type OverlayProbe } from '../src/main/smokeShots'

// The phase shots of overlay surfaces: a shot waits until its surface
// has drawn (main registers it a frame or more before the renderer paints
// it), and each shot closes what it opened, so the command bar opened for
// one shot never shows up in the next.

type Tier = 'interactive' | 'passive'

function fakeProbe(open: { instanceId: string; surface: string; tier: Tier }[], drawsAfter = 0): OverlayProbe & { closed: string[]; calls: number } {
  let bounds: { width: number; height: number } | null = null
  const probe = {
    closed: [] as string[],
    calls: 0,
    openSurfaces: () => open,
    interactiveBounds: () => bounds,
    tierWebContents: () => ({
      isDestroyed: () => false,
      executeJavaScript: async () => {
        probe.calls++
        const ready = probe.calls > drawsAfter
        // The view gets its bounds once the renderer has measured the surface.
        if (ready) bounds = { width: 320, height: 48 }
        return { ready, visible: true }
      },
    }),
    close: (id: string) => {
      probe.closed.push(id)
      open.splice(
        open.findIndex((s) => s.instanceId === id),
        1,
      )
    },
  }
  return probe as unknown as OverlayProbe & { closed: string[]; calls: number }
}

describe('settleOverlays', () => {
  it('waits until the surface has drawn and the interactive view has bounds', async () => {
    const probe = fakeProbe([{ instanceId: 'a', surface: 'command-bar', tier: 'interactive' }], 3)
    expect(await settleOverlays(() => [probe], 2000)).toBe(true)
    expect(probe.calls).toBeGreaterThan(3)
    expect(probe.interactiveBounds()?.width).toBe(320)
  })

  it('is ready at once with nothing open', async () => {
    expect(await settleOverlays(() => [fakeProbe([])], 200)).toBe(true)
  })

  it('gives up quietly when a surface never draws, so the shot is still taken', async () => {
    const probe = fakeProbe([{ instanceId: 'a', surface: 'find-bar', tier: 'interactive' }], Number.POSITIVE_INFINITY)
    expect(await settleOverlays(() => [probe], 150)).toBe(false)
  })

  it('names the surfaces it waits for as data in the tier script', () => {
    const script = drawnScript(['permission-prompt', "x'); alert(1); ('"])
    expect(script).toContain('["permission-prompt","x\'); alert(1); (\'"]')
    expect(script).toContain('data-placed')
  })

  it('gives up at its limit when a tier never answers (a hidden window draws no frames)', async () => {
    const probe = {
      openSurfaces: () => [{ instanceId: 'p', surface: 'page-progress', tier: 'passive' as const }],
      interactiveBounds: () => null,
      tierWebContents: () => ({ isDestroyed: () => false, executeJavaScript: () => new Promise(() => undefined) }),
      close: () => undefined,
    } as unknown as OverlayProbe
    const started = Date.now()
    expect(await settleOverlays(() => [probe], 300)).toBe(false)
    expect(Date.now() - started).toBeLessThan(1500)
  })

  it('does not wait for a frame when only hidden frames are open', () => {
    const script = drawnScript(['page-progress'])
    expect(script).toContain("if (!visible || document.visibilityState === 'hidden') return { ready: true, visible }")
  })
})

describe('the smoke waits', () => {
  it('times out while a condition is still running', async () => {
    const started = Date.now()
    await expect(waitFor(() => new Promise<boolean>(() => undefined), 200, 'a script that never answers')).rejects.toThrow('Timed out waiting for a script that never answers.')
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('takes the answer of a condition that started in time and answers just after the limit', async () => {
    // A script that clicked Send and waits on the page handing over: its yes counts, as it already acted.
    await expect(waitFor(() => new Promise<boolean>((r) => setTimeout(() => r(true), 300)), 200, 'a slow yes')).resolves.toBeUndefined()
    expect(lateGrace(200)).toBe(200)
    expect(lateGrace(60_000)).toBe(5_000)
  })

  it('still answers at once when the condition holds, and passes a condition’s error on', async () => {
    await expect(waitFor(() => true, 0)).resolves.toBeUndefined()
    await expect(waitFor(() => Promise.reject(new Error('boom')), 1000)).rejects.toThrow('boom')
  })

  it('gives the fallback for a promise that never settles', async () => {
    expect(await within(new Promise(() => undefined), 20, 'none')).toBe('none')
    expect(await within(Promise.resolve(7), 1000, 'none')).toBe(7)
  })

  it('stops a cancelled check at its next wait, and leaves other code alone', async () => {
    const cancel = new AbortController()
    const steps: string[] = []
    const run = cancellable(cancel.signal, async () => {
      steps.push('one')
      await sleep(10_000)
      steps.push('two')
    })
    cancel.abort(new Error('cancelled'))
    await expect(run).rejects.toThrow('cancelled')
    expect(steps).toEqual(['one'])
    // Outside a check, sleep and waitFor are as before.
    await expect(sleep(1)).resolves.toBeUndefined()
    let n = 0
    await expect(waitFor(() => ++n > 2, 1000)).resolves.toBeUndefined()
  })

  it('cancels a check waiting on a condition, which a later check never sees', async () => {
    const cancel = new AbortController()
    const run = cancellable(cancel.signal, () => waitFor(() => false, 10_000, 'never'))
    setTimeout(() => cancel.abort(new Error('cancelled')), 20)
    await expect(run).rejects.toThrow('cancelled')
    const next = new AbortController()
    await expect(cancellable(next.signal, async () => (await sleep(1), 'ok'))).resolves.toBe('ok')
  })
})

describe('closing what a shot opened', () => {
  it('closes only instances opened since, and leaves earlier ones', async () => {
    const open: { instanceId: string; surface: string; tier: Tier }[] = [{ instanceId: 'keep', surface: 'toast', tier: 'passive' }]
    const probe = fakeProbe(open)
    const before = await openOverlayIds(() => [probe])
    open.push({ instanceId: 'bar', surface: 'command-bar', tier: 'interactive' })
    expect(await closeOverlaysSince(before, () => [probe], 500)).toEqual(['command-bar'])
    expect(probe.closed).toEqual(['bar'])
    expect(open.map((s) => s.instanceId)).toEqual(['keep'])
  })

  it('closes the shot’s surfaces even when the shot fails', async () => {
    const open: { instanceId: string; surface: string; tier: Tier }[] = []
    const probe = fakeProbe(open)
    await expect(
      withOverlaysClosed(async () => {
        open.push({ instanceId: 'p', surface: 'permission-prompt', tier: 'interactive' })
        throw new Error('shot failed')
      }, () => [probe]),
    ).rejects.toThrow('shot failed')
    expect(probe.closed).toEqual(['p'])
  })
})
