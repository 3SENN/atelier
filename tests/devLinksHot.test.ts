/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// A linked folder's reload hands over what changed, so its tabs can take a React change in place (devLinks.ts).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/log', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))
import { DevLinks, type LinkedChange } from '../src/main/packs/devLinks'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function fakeStore(dir: string, runs: Array<{ files: Map<string, Buffer>; problems: string[] }>) {
  let at = 0
  const manifest = { contributes: { apps: [{ id: 'main', root: 'app', build: 'react' }] } }
  return {
    linkedFolders: () => [{ id: 'my-app', dir }],
    get: () => ({ manifest, ...runs[at] }),
    reloadLinked: () => {
      at = Math.min(at + 1, runs.length - 1)
      return { manifest, ...runs[at] }
    },
  }
}

describe('DevLinks', () => {
  it('hands the folder’s files before and after a reload to its listener, an app’s own files included', async () => {
    // The store keeps an app's files on disk, not in memory: the change is told from the folder itself.
    const dir = mkdtempSync(join(tmpdir(), 'devlinks-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'app'))
    writeFileSync(join(dir, 'app', 'App.tsx'), 'export default function App() { return null }')
    const store = fakeStore(dir, [{ files: new Map(), problems: [] }, { files: new Map(), problems: [] }])
    const got = new Promise<LinkedChange | null>((resolve) => {
      const links = new DevLinks(store as never, (_id, change) => {
        links.dispose()
        resolve(change)
      })
      links.sync()
      setTimeout(() => writeFileSync(join(dir, 'app', 'App.tsx'), 'export default function App() { return <b /> }'), 50)
    })
    const change = await got
    expect(change?.before.get('app/App.tsx')?.toString()).toBe('export default function App() { return null }')
    expect(change?.after.get('app/App.tsx')?.toString()).toBe('export default function App() { return <b /> }')
  })

  it('hands over nothing when the folder has problems, so its tabs reload', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'devlinks-'))
    dirs.push(dir)
    const store = fakeStore(dir, [{ files: new Map(), problems: [] }, { files: new Map(), problems: ['atelier-pack.json: not JSON'] }])
    const got = new Promise<LinkedChange | null>((resolve) => {
      const links = new DevLinks(store as never, (_id, change) => {
        links.dispose()
        resolve(change)
      })
      links.sync()
      setTimeout(() => writeFileSync(join(dir, 'touch.txt'), 'x'), 50)
    })
    expect(await got).toBeNull()
  })
})
