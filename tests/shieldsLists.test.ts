/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { adsAndTrackingLists } from '@ghostery/adblocker'
import { AD_LISTS, THREAT_LISTS } from '@shared/privacyPack'
import { FILTER_MAX_AGE_MS, FilterLists, MIN_ENGINE_RULES, RESOURCES_URL, filterSignature, looksLikeAdList, type FilterListsDeps } from '../src/main/privacy/filterLists'
import { buildEngine } from '../src/main/privacy/filterWorker'
import { THREAT_MAX_AGE_MS, ThreatLists, looksLikeHostsList, parseHostsFile } from '../src/main/privacy/threatLists'

// The blocker's lists kept current (PV-12, PV-13) and the dangerous-site
// lists (PV-14), with stand-ins for downloads, the worker and the clock.

const dirs: string[] = []
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'atelier-shields-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const LIST = '[Adblock Plus 2.0]\n! Title: test\n||ads.example^\nexample.com##.ad\n'

describe('filter lists (PV-12, PV-13)', () => {
  const setup = (over: Partial<FilterListsDeps> = {}) => {
    const dir = tmp()
    let now = 1_000_000
    const swapped: Uint8Array[] = []
    const fetched: string[] = []
    const settings = { extra: [] as FilterListsDeps['extraLists'] extends () => infer T ? T : never, custom: '' }
    const deps: FilterListsDeps = {
      dir,
      enginePath: join(dir, 'adblock-engine.bin'),
      fetchText: async (url) => {
        fetched.push(url)
        return url === RESOURCES_URL ? '[]' : LIST
      },
      build: async (req) => ({ ok: true, bytes: new Uint8Array([req.lists.length, req.custom.length]), rules: MIN_ENGINE_RULES + 5, customRules: req.custom ? 1 : 0 }),
      swap: (bytes) => void swapped.push(bytes),
      active: () => true,
      extraLists: () => settings.extra,
      custom: () => settings.custom,
      now: () => now,
      ...over,
    }
    return { lists: new FilterLists(deps), deps, swapped, fetched, settings, dir, tick: (ms: number) => (now += ms) }
  }

  it('fetches every base list and the resources, builds, swaps the engine in and saves it for the next launch', async () => {
    const t = setup()
    const status = await t.lists.ensure()
    expect(t.fetched).toEqual(expect.arrayContaining([...adsAndTrackingLists, RESOURCES_URL]))
    expect(t.swapped).toHaveLength(1)
    expect(readFileSync(t.deps.enginePath)).toEqual(Buffer.from(t.swapped[0]!))
    expect(status).toMatchObject({ state: 'idle', rules: MIN_ENGINE_RULES + 5, updatedAt: 1_000_000 })
  })

  it('leaves a current engine alone, and rebuilds once it is a day old', async () => {
    const t = setup()
    await t.lists.ensure()
    await t.lists.ensure()
    expect(t.swapped).toHaveLength(1)
    t.tick(FILTER_MAX_AGE_MS)
    await t.lists.ensure()
    expect(t.swapped).toHaveLength(2)
  })

  it('rebuilds at once when the extra lists or your own filters change, with them in the engine', async () => {
    const t = setup()
    await t.lists.ensure()
    t.settings.extra = ['easylist-dutch']
    t.settings.custom = '||tracker.example^'
    await t.lists.ensure()
    expect(t.fetched).toContain(AD_LISTS.find((l) => l.id === 'easylist-dutch')!.url)
    expect(t.swapped).toHaveLength(2)
    expect(t.lists.status().customRules).toBe(1)
  })

  it('treats the first downloaded engine as current with the base lists (no second download at start)', async () => {
    const t = setup()
    writeFileSync(t.deps.enginePath, 'x')
    expect(await t.lists.fresh()).toBe(true)
    await t.lists.ensure()
    expect(t.swapped).toHaveLength(0)
  })

  it('keeps the engine in use when a base list fails, the download is a web page or the new engine is too small', async () => {
    const failing = setup({ fetchText: async (url) => (url.endsWith('easyprivacy.txt') ? Promise.reject(new Error('offline')) : LIST) })
    expect((await failing.lists.update()).state).toBe('failed')
    expect(failing.swapped).toHaveLength(0)
    const html = setup({ fetchText: async () => '<!doctype html><title>Rate limited</title>' })
    expect((await html.lists.update()).state).toBe('failed')
    const tiny = setup({ build: async () => ({ ok: true, bytes: new Uint8Array(1), rules: 12, customRules: 0 }) })
    expect((await tiny.lists.update()).state).toBe('failed')
    expect(tiny.swapped).toHaveLength(0)
  })

  it('leaves out an extra list that fails, and tries the rest', async () => {
    const t = setup({ fetchText: async (url) => (url.includes('liste_fr') ? Promise.reject(new Error('404')) : url === RESOURCES_URL ? '[]' : LIST) })
    t.settings.extra = ['liste-fr', 'easylist-dutch']
    expect((await t.lists.update()).state).toBe('idle')
    expect(t.swapped).toHaveLength(1)
  })

  it('fetches nothing while blocking is off, offline, or when one update is already running', async () => {
    const off = setup({ active: () => false })
    await off.lists.ensure()
    expect(off.fetched).toEqual([])
    const offline = setup({ offline: true })
    await offline.lists.update()
    expect(offline.fetched).toEqual([])
    const t = setup()
    const build = vi.spyOn(t.deps, 'build')
    await Promise.all([t.lists.update(), t.lists.update()])
    expect(build).toHaveBeenCalledTimes(1)
  })

  it('runs again when the lists or filters changed during a rebuild, so a filter saved mid-run is never dropped', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((done) => (release = done))
    const builds: string[] = []
    const t = setup({
      build: async (req) => {
        builds.push(req.custom)
        if (builds.length === 1) await gate
        return { ok: true, bytes: new Uint8Array([builds.length]), rules: MIN_ENGINE_RULES + 1, customRules: req.custom ? 1 : 0 }
      },
    })
    const first = t.lists.update()
    await new Promise((done) => setTimeout(done, 0))
    t.settings.custom = '||saved-mid-run.example^'
    const second = t.lists.update()
    release()
    await Promise.all([first, second])
    expect(builds).toEqual(['', '||saved-mid-run.example^'])
    expect(await t.lists.fresh()).toBe(true)
  })

  it('treats an engine file it didn’t write (Ghostery rebuilt it after an update, or it was deleted) as stale', async () => {
    const t = setup()
    await t.lists.ensure()
    expect(await t.lists.fresh()).toBe(true)
    writeFileSync(t.deps.enginePath, 'rebuilt by someone else')
    const { utimesSync } = await import('node:fs')
    utimesSync(t.deps.enginePath, new Date(), new Date(Date.now() + 60_000))
    expect(await t.lists.fresh()).toBe(false)
    await t.lists.ensure()
    expect(t.swapped).toHaveLength(2)
  })

  it('shows a scheduled rebuild at once, and settles back when nothing needed doing', async () => {
    const t = setup()
    await t.lists.ensure()
    t.lists.pending()
    expect(t.lists.status().state).toBe('updating')
    await t.lists.ensure()
    expect(t.lists.status().state).toBe('idle')
  })

  it('recognises lists and their changes', () => {
    expect(looksLikeAdList(LIST)).toBe(true)
    expect(looksLikeAdList('<html>error</html>')).toBe(false)
    expect(looksLikeAdList('just some words')).toBe(false)
    expect(filterSignature(['liste-fr', 'easylist-dutch'], ' x ')).toBe(filterSignature(['easylist-dutch', 'liste-fr'], 'x'))
    expect(filterSignature([], '')).not.toBe(filterSignature([], '||a.example^'))
  })

  it('builds a working engine in the worker, your own filters included', () => {
    const reply = buildEngine({ lists: [LIST], custom: '||own.example^\n@@||ads.example^$domain=allowed.example', resources: '' })
    expect(reply.ok).toBe(true)
    if (!reply.ok) return
    expect(reply.rules).toBe(4)
    expect(reply.customRules).toBe(2)
    expect(reply.bytes.byteLength).toBeGreaterThan(0)
  })
})

const HOSTS = '# Title: Phishing Hosts Blocklist\n# Updated: today\n0.0.0.0 login-paypa1.example\n0.0.0.0 evil.weebly.com\n0.0.0.0 0.0.0.0\n'

describe('dangerous-site lists (PV-14)', () => {
  const setup = (over: { fetchText?: (url: string) => Promise<string>; enabled?: () => boolean } = {}) => {
    const dir = tmp()
    let now = 5_000_000
    const fetched: string[] = []
    const lists = new ThreatLists({
      dir,
      fetchText: over.fetchText ?? (async (url) => (fetched.push(url), HOSTS)),
      enabled: over.enabled ?? (() => true),
      now: () => now,
    })
    return { lists, dir, fetched, tick: (ms: number) => (now += ms) }
  }

  it('reads hosts files, leaving out comments and the null host', () => {
    expect([...parseHostsFile(HOSTS)].sort()).toEqual(['evil.weebly.com', 'login-paypa1.example'])
    expect([...parseHostsFile('bare.example\n127.0.0.1 local.example\n')].sort()).toEqual(['bare.example', 'local.example'])
    expect(looksLikeHostsList(HOSTS)).toBe(true)
    expect(looksLikeHostsList('<html>')).toBe(false)
  })

  it('downloads both lists, checks hosts and their subdomains, and refreshes after 12 hours', async () => {
    const t = setup()
    await t.lists.ensure()
    expect(t.fetched).toEqual(THREAT_LISTS.map((l) => l.urls[0]))
    expect(t.lists.has('login-paypa1.example')).toBe(true)
    expect(t.lists.has('a.evil.weebly.com')).toBe(true)
    // A popular shared host is never listed as a whole for one bad subdomain.
    expect(t.lists.has('weebly.com')).toBe(false)
    expect(t.lists.has('example.com')).toBe(false)
    await t.lists.ensure()
    expect(t.fetched).toHaveLength(2)
    t.tick(THREAT_MAX_AGE_MS)
    await t.lists.ensure()
    expect(t.fetched).toHaveLength(4)
  })

  it('tries the mirrors in order when the first address fails', async () => {
    const tried: string[] = []
    const t = setup({ fetchText: async (url) => (tried.push(url), url.includes('gitlab.io') ? Promise.reject(new Error('down')) : HOSTS) })
    await t.lists.ensure()
    expect(tried.filter((u) => u.includes('phishing'))).toEqual(THREAT_LISTS.find((l) => l.id === 'phishing')!.urls.slice(0, 2))
    expect(t.lists.status().every((s) => s.state === 'idle' && s.hosts === 2)).toBe(true)
  })

  it('keeps the copy in use when every mirror fails or a list suddenly lost most of its hosts', async () => {
    const big = Array.from({ length: 400 }, (_, i) => `0.0.0.0 bad${i}.example`).join('\n')
    let text = big
    const t = setup({ fetchText: async () => text })
    await t.lists.ensure()
    expect(t.lists.status()[0]?.hosts).toBe(400)
    text = '0.0.0.0 only.example\n'
    await t.lists.update()
    expect(t.lists.status()[0]).toMatchObject({ hosts: 400, state: 'failed' })
    expect(t.lists.has('bad7.example')).toBe(true)
  })

  it('works from the copy on disk after a restart, and checks nothing with the switch off', async () => {
    const t = setup()
    await t.lists.ensure()
    const again = new ThreatLists({ dir: t.dir, fetchText: async () => Promise.reject(new Error('offline')), enabled: () => true })
    await again.load()
    expect(again.has('login-paypa1.example')).toBe(true)
    const off = new ThreatLists({ dir: t.dir, fetchText: async () => HOSTS, enabled: () => false })
    await off.load()
    expect(off.has('login-paypa1.example')).toBe(false)
  })
})

describe('the dangerous-site check reads the downloaded lists (PV-14)', () => {
  it('refuses a listed page and marks a listed download, and lets go when the lists are taken away', async () => {
    const { safety, setThreatLists } = await import('../src/main/safety')
    const listed = new Set(['phish.example'])
    setThreatLists({ has: (host) => [...listed].some((h) => host === h || host.endsWith(`.${h}`)) })
    try {
      expect(safety.isDangerousHost('login.phish.example')).toBe(true)
      expect(safety.blocks({}, 'https://login.phish.example/account')).toBe(true)
      expect(safety.classifyDownload({ url: 'https://phish.example/invoice.pdf', filename: 'invoice.pdf', mime: 'application/pdf', referrer: '' })).toBe('dangerous')
      expect(safety.isDangerousHost('example.com')).toBe(false)
    } finally {
      setThreatLists(null)
    }
    expect(safety.isDangerousHost('login.phish.example')).toBe(false)
  })
})
