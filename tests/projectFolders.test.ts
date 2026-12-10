/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false },
  session: { fromPartition: () => ({}) },
  ipcMain: { handle: () => undefined, on: () => undefined, removeHandler: () => undefined, off: () => undefined },
}))

import { PACK_MANIFEST_FILE } from '@shared/packs'
import { validatePack } from '../src/main/packs/manifest'
import { PackStore } from '../src/main/packs/store'
import { defaultProjectFolder, packItFiles, packItIncludes, packItRules, projectFolderName, ProjectMirror, ProjectRegistry, PROJECTS_FOLDER_NAME, scaffoldProject, withPackId } from '../src/main/projects/folders'
import { nameFromDescription } from '../src/main/projects/service'

// Project folders on disk (developer mode): the two templates, what of a
// project goes into its pack (Pack it), which chat builds where, and the copy
// that keeps the folder's draft in step with it.

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'atelier-project-folders-'))
  dirs.push(dir)
  return dir
}
const put = (root: string, path: string, text = 'x'): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}
const base = { id: 'tide-clock', name: 'Tide clock', description: 'When the tide turns.' }
const manifestOf = (dir: string): Record<string, unknown> => JSON.parse(readFileSync(join(dir, PACK_MANIFEST_FILE), 'utf8')) as Record<string, unknown>

describe('project folders: the templates', () => {
  it('scaffolds Atelier React: a react app Atelier compiles itself, with no package.json', () => {
    const dir = join(temp(), 'Tide clock')
    const made = scaffoldProject(dir, 'react', base)
    expect(made.created).toBe(true)
    const manifest = manifestOf(dir)
    expect(manifest.id).toBe('tide-clock')
    expect((manifest.contributes as { apps: unknown[] }).apps).toEqual([expect.objectContaining({ id: 'main', root: 'app', entry: 'index.html', build: 'react' })])
    for (const path of ['CLAUDE.md', 'app/index.html', 'app/src/main.tsx', 'app/src/App.tsx', 'app/src/lib/utils.ts', 'app/src/components/ui/button.tsx', 'app/src/components/ui/card.tsx']) expect(existsSync(join(dir, path)), path).toBe(true)
    expect(readFileSync(join(dir, 'app/src/app.css'), 'utf8')).toMatch(/^@import "tailwindcss";\n@import "tw-animate-css";\n@import "atelier-kit\/tailwind.css";\n/)
    expect(readFileSync(join(dir, 'app/src/lib/utils.ts'), 'utf8')).toContain('export function cn(')
    expect(readFileSync(join(dir, 'app/index.html'), 'utf8')).toContain('<script type="module" src="./src/main.tsx"></script>')
    expect(readFileSync(join(dir, 'CLAUDE.md'), 'utf8')).toContain('no npm')
    expect(existsSync(join(dir, 'package.json'))).toBe(false)
  })

  it('scaffolds a Vite project: npm, a relative base, and a bundled app from dist/', () => {
    const dir = join(temp(), 'Tide clock')
    scaffoldProject(dir, 'vite', base)
    const manifest = manifestOf(dir)
    expect((manifest.contributes as { apps: unknown[] }).apps).toEqual([expect.objectContaining({ root: 'dist', build: 'bundled' })])
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { dependencies: Record<string, string>; devDependencies: Record<string, string> }
    expect(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })).toEqual(expect.arrayContaining(['vite', 'react', 'react-dom', 'typescript', 'tailwindcss', '@tailwindcss/vite']))
    expect(readFileSync(join(dir, 'vite.config.ts'), 'utf8')).toContain("base: './'")
    const claude = readFileSync(join(dir, 'CLAUDE.md'), 'utf8')
    expect(claude).toContain('npm install')
    expect(claude).toContain('npm run build -- --watch')
    expect(claude).toContain('never runs npm')
  })

  it('never overwrites: a folder with files is refused, a project folder is used as it is', () => {
    const busy = temp()
    put(busy, 'notes.txt', 'mine')
    expect(() => scaffoldProject(busy, 'react', base)).toThrow(/has files in it/)
    expect(readFileSync(join(busy, 'notes.txt'), 'utf8')).toBe('mine')
    const project = temp()
    put(project, PACK_MANIFEST_FILE, '{"id":"mine"}')
    expect(scaffoldProject(project, 'react', base)).toEqual({ created: false, files: [] })
    expect(readFileSync(join(project, PACK_MANIFEST_FILE), 'utf8')).toBe('{"id":"mine"}')
    expect(() => scaffoldProject('relative/path', 'react', base)).toThrow()
  })

  it('names folders under ~/Atelier Projects, never over a folder in use', () => {
    const home = temp()
    expect(defaultProjectFolder(home, 'Tide clock')).toBe(join(home, PROJECTS_FOLDER_NAME, 'Tide clock'))
    put(join(home, PROJECTS_FOLDER_NAME, 'Tide clock'), 'a.txt')
    expect(defaultProjectFolder(home, 'Tide clock')).toBe(join(home, PROJECTS_FOLDER_NAME, 'Tide clock 2'))
    expect(projectFolderName('a/b:c*?')).toBe('a b c')
    expect(projectFolderName('  ..  ')).toBe('My app')
    expect(nameFromDescription('A tide clock for Scheveningen, with alerts and charts.')).toBe('A tide clock for Scheveningen')
  })
})

describe('project folders: Pack it', () => {
  it('packs a React project’s sources: no node_modules, dist or dotfiles', () => {
    const dir = temp()
    scaffoldProject(dir, 'react', base)
    for (const path of ['node_modules/react/index.js', 'dist/index.html', '.git/config', '.env', '.npmrc', '.npm-cache/x', '.claude/settings.json', 'app/.DS_Store', 'app/node_modules/x.js']) put(dir, path)
    const { files, problems } = packItFiles(dir)
    const paths = [...files.keys()]
    expect(problems).toEqual([])
    expect(paths).toEqual(expect.arrayContaining([PACK_MANIFEST_FILE, 'CLAUDE.md', 'app/index.html', 'app/src/main.tsx', 'app/src/components/ui/button.tsx']))
    for (const path of paths) expect(path, path).not.toMatch(/(^|\/)(node_modules|dist|\.[^/]+)(\/|$)/)
  })

  it('packs a Vite project’s manifest and build only, and the build makes a pack that passes the checks', () => {
    const dir = temp()
    scaffoldProject(dir, 'vite', base)
    put(dir, 'node_modules/vite/index.js')
    put(dir, 'dist/index.html', '<!doctype html><html><head><script type="module" src="./assets/index.js"></script></head><body><div id="root"></div></body></html>')
    put(dir, 'dist/assets/index.js', 'console.log(1)')
    const { files } = packItFiles(dir)
    expect([...files.keys()].sort()).toEqual([PACK_MANIFEST_FILE, 'dist/assets/index.js', 'dist/index.html'])
    const check = validatePack(files)
    expect(check.ok, check.ok ? '' : check.problems.join('\n')).toBe(true)
  })

  it('follows no links, and names files a pack can’t hold', () => {
    const dir = temp()
    scaffoldProject(dir, 'react', base)
    const outside = temp()
    put(outside, 'secret.txt', 'secret')
    symlinkSync(join(outside, 'secret.txt'), join(dir, 'app', 'linked.txt'))
    put(dir, 'top level#file.md')
    const { files, problems } = packItFiles(dir)
    expect(files.has('app/linked.txt')).toBe(false)
    expect(problems).toEqual([expect.stringContaining('top level#file.md')])
  })

  it('reads its rules from the manifest', () => {
    expect(packItRules({ contributes: { apps: [{ root: 'dist', build: 'bundled', icon: 'icon.png' }] } })).toEqual({ only: ['dist', 'icon.png'], skipTop: [] })
    expect(packItRules({ contributes: { apps: [{ root: 'app', build: 'react' }] } })).toEqual({ only: null, skipTop: ['dist'] })
    // A sources pack whose app runs from dist/ keeps it.
    expect(packItRules({ contributes: { apps: [{ root: 'dist', build: 'kit' }] } })).toEqual({ only: null, skipTop: [] })
    const sources = packItRules({ contributes: { apps: [{ root: 'app', build: 'react' }] } })
    expect(packItIncludes('app/src/App.tsx', sources)).toBe(true)
    expect(packItIncludes('dist/index.html', sources)).toBe(false)
    expect(packItIncludes('app/dist/x.js', sources)).toBe(true)
    expect(packItIncludes('__atelier/x', sources)).toBe(false)
  })

  it('makes the draft’s copy name the draft', () => {
    const files = new Map([[PACK_MANIFEST_FILE, Buffer.from('{"id":"theirs","name":"X"}')]])
    expect(JSON.parse(withPackId(files, 'mine').get(PACK_MANIFEST_FILE)?.toString() ?? '{}')).toEqual({ id: 'mine', name: 'X' })
    expect(withPackId(files, 'theirs')).toBe(files)
  })
})

describe('project folders: which chat builds where', () => {
  it('keeps a chat’s folder across restarts, copies it with the chat and forgets it with the chat', () => {
    const data = temp()
    const registry = new ProjectRegistry(data)
    registry.set('chat-1', { dir: '/Users/me/Atelier Projects/Tide clock', packId: 'tide-clock', template: 'react', at: 1 })
    registry.copy('chat-1', 'chat-2')
    const again = new ProjectRegistry(data)
    expect(again.get('chat-1')?.dir).toBe('/Users/me/Atelier Projects/Tide clock')
    expect(again.get('chat-2')?.packId).toBe('tide-clock')
    expect(again.projects()).toHaveLength(1)
    again.remove('chat-1')
    expect(new ProjectRegistry(data).get('chat-1')).toBeNull()
    expect(new ProjectRegistry(data).forPack('tide-clock')?.chatId).toBe('chat-2')
  })
})

describe('project folders: the draft’s copy', () => {
  it('makes the draft, then copies only what changed, and never makes it again once deleted', () => {
    const data = temp()
    const store = new PackStore(data)
    const dir = temp()
    scaffoldProject(dir, 'vite', { ...base, id: 'folder-id' })
    put(dir, 'dist/index.html', '<!doctype html><html><body>one</body></html>')
    const mirror = new ProjectMirror(store)
    const first = mirror.sync('tide-clock', dir)
    expect(first.files).toBe(2)
    expect(store.hasDraft('tide-clock')).toBe(true)
    // The folder's manifest names another id; the draft's copy names the draft.
    expect(store.draft('tide-clock').manifest?.id).toBe('tide-clock')
    expect(store.draft('tide-clock').problems).toEqual([])

    put(dir, 'dist/index.html', '<!doctype html><html><body>two</body></html>')
    put(dir, 'dist/app.js', 'console.log(2)')
    mirror.sync('tide-clock', dir)
    expect(store.readDraftBytes('tide-clock', 'dist/index.html')?.toString()).toContain('two')
    expect(store.readDraftBytes('tide-clock', 'dist/app.js')?.toString()).toBe('console.log(2)')

    rmSync(join(dir, 'dist', 'app.js'))
    mirror.sync('tide-clock', dir)
    expect(store.readDraftBytes('tide-clock', 'dist/app.js')).toBeNull()

    rmSync(store.draftDir('tide-clock'), { recursive: true, force: true })
    expect(mirror.sync('tide-clock', dir, { create: false }).files).toBe(0)
    expect(store.hasDraft('tide-clock')).toBe(false)
    mirror.dispose()
  })
})
