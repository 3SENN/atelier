/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false },
  session: { fromPartition: () => ({}) },
  ipcMain: { handle: () => undefined, on: () => undefined, removeHandler: () => undefined, off: () => undefined },
}))

import { PACK_MANIFEST_FILE } from '@shared/packs'
import { moveOffered } from '@shared/projects'
import { resetClientToolsForTests, runClientTool, type ClientToolContext } from '../src/main/agent/tools/registry'
import { registerPackBuilderTools } from '../src/main/packs/builder'
import { PackStore } from '../src/main/packs/store'
import { Studio } from '../src/main/packs/studio'
import { PROJECTS_FOLDER_NAME, ProjectMirror, ProjectRegistry, scaffoldProject, templateForDraft, writeDraftToFolder } from '../src/main/projects/folders'
import { createProjectsService, type FolderPick, type ProjectsServiceDeps } from '../src/main/projects/service'

// Project folders (developer mode): a project's draft is its folder's copy,
// so only that copy writes it; and a draft built in the Studio, with its
// chat, can continue in a folder (Continue in a project folder…, and the
// move_to_project_folder tool). Nothing here opens a dialog: the picker is
// replaced.

const dirs: string[] = []
const studios: Studio[] = []
const mirrors: ProjectMirror[] = []
afterEach(() => {
  for (const s of studios.splice(0)) s.dispose()
  for (const m of mirrors.splice(0)) m.dispose()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
beforeEach(() => resetClientToolsForTests())
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'atelier-project-lock-'))
  dirs.push(dir)
  return dir
}
const put = (root: string, path: string, text = 'x'): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}
const base = { id: 'tide-clock', name: 'Tide clock', description: 'When the tide turns.' }
const locked = (dir: string): string => `This app lives in a folder (${dir}). Edit it there, or ask the companion in its chat.`

interface World {
  store: PackStore
  registry: ProjectRegistry
  mirror: ProjectMirror
  service: ReturnType<typeof createProjectsService>
  home: string
  settings: { aiEnabled?: boolean; claudeCodeProjects?: boolean; engine?: string }
  engines: Map<string, string>
  running: Set<string>
  picks: FolderPick[]
  answer: { next: (pick: FolderPick) => string | null }
  broadcasts: string[]
}

function world(): World {
  const data = temp()
  const home = temp()
  const store = new PackStore(join(data, 'packs'))
  const registry = new ProjectRegistry(data)
  const mirror = new ProjectMirror(store)
  mirrors.push(mirror)
  const settings: World['settings'] = { aiEnabled: true, claudeCodeProjects: true, engine: 'claude-code' }
  const engines = new Map<string, string>()
  const running = new Set<string>()
  const picks: FolderPick[] = []
  const answer: World['answer'] = { next: (pick) => pick.defaultPath }
  const broadcasts: string[] = []
  const deps: ProjectsServiceDeps = {
    store,
    app: { settings: { get: () => settings }, agent: { isRunning: (id: string) => running.has(id), startChat: () => 'chat-new' }, broadcast: (e: { draftId: string }) => void broadcasts.push(e.draftId) } as never,
    registry,
    mirror,
    home,
    reveal: () => undefined,
    chatEngine: (id) => engines.get(id) ?? null,
    pickFolder: async (pick) => {
      picks.push(pick)
      // The folder the dialog opens on is there while it shows.
      expect(existsSync(pick.defaultPath)).toBe(true)
      return answer.next(pick)
    },
    now: () => 42,
  }
  const service = createProjectsService(deps)
  return { store, registry, mirror, service, home, settings, engines, running, picks, answer, broadcasts }
}

/** A project's draft, as New app › Build in a project folder makes it. */
function projectDraft(w: World): string {
  const dir = temp()
  scaffoldProject(dir, 'react', base)
  w.mirror.sync('tide-clock', dir)
  w.registry.set('chat-1', { dir, packId: 'tide-clock', template: 'react', at: 1 })
  w.store.setDraftChat('tide-clock', 'chat-1')
  return dir
}

const ctx = (chatId: string): ClientToolContext => ({ chatId, companionId: 'nova', isPrivate: false, isRoutine: false, signal: new AbortController().signal, emit: () => undefined, turnId: 't1', ask: () => Promise.reject(new Error('no')) })

describe('a project’s draft takes writes from its folder only', () => {
  it('refuses every write through the store, naming the folder, and lets the folder’s copy through', () => {
    const w = world()
    const dir = projectDraft(w)
    const before = w.store.readDraftBytes('tide-clock', 'app/src/App.tsx')?.toString()
    expect(w.store.projectFolderOf('tide-clock')).toBe(dir)
    expect(() => w.store.writeDraftFile('tide-clock', 'app/src/App.tsx', 'export default 1')).toThrow(locked(dir))
    expect(() => w.store.deleteDraftFile('tide-clock', 'app/src/App.tsx')).toThrow(locked(dir))
    expect(() => w.store.moveDraftFile('tide-clock', 'app/src/App.tsx', 'app/src/Main.tsx')).toThrow(locked(dir))
    // Imports and remixes write whole drafts: not over a project's.
    expect(() => w.store.writeDraft('tide-clock', new Map([[PACK_MANIFEST_FILE, Buffer.from('{}')]]))).toThrow(locked(dir))
    expect(w.store.readDraftBytes('tide-clock', 'app/src/App.tsx')?.toString()).toBe(before)

    // The folder is where it changes: its copy reaches the draft.
    put(dir, 'app/src/App.tsx', 'export default function App() { return null }\n')
    w.mirror.sync('tide-clock', dir, { create: false })
    expect(w.store.readDraftBytes('tide-clock', 'app/src/App.tsx')?.toString()).toContain('return null')

    // Other drafts are as they were; deleting the project's draft still works (the folder stays).
    w.store.createDraft({ id: 'notes', name: 'Notes', description: 'Notes' })
    w.store.writeDraftFile('notes', 'app/main.js', 'let a = 1\n')
    expect(w.store.projectFolderOf('notes')).toBeNull()

    // The link goes with the last chat that had it: the draft is an ordinary one again.
    w.registry.remove('chat-1')
    w.store.writeDraftFile('tide-clock', 'app/src/extra.ts', 'export {}\n')
    w.store.removeDraft('tide-clock')
    expect(existsSync(join(dir, PACK_MANIFEST_FILE))).toBe(true)
  })

  it('lets the draft be edited again with project folders off, or its folder gone', () => {
    const w = world()
    const dir = projectDraft(w)
    w.settings.claudeCodeProjects = false
    expect(w.store.projectFolderOf('tide-clock')).toBeNull()
    w.store.writeDraftFile('tide-clock', 'app/src/off.ts', 'export {}\n')
    w.settings.claudeCodeProjects = true
    expect(() => w.store.writeDraftFile('tide-clock', 'app/src/on.ts', 'export {}\n')).toThrow(locked(dir))
    rmSync(dir, { recursive: true, force: true })
    expect(w.store.projectFolderOf('tide-clock')).toBeNull()
    w.store.writeDraftFile('tide-clock', 'app/src/gone.ts', 'export {}\n')
    expect(w.store.readDraftBytes('tide-clock', 'app/src/gone.ts')?.toString()).toBe('export {}\n')
  })

  it('refuses the companion’s pack tools in every chat, its own included', async () => {
    const w = world()
    const dir = projectDraft(w)
    registerPackBuilderTools({ store: w.store, runtime: {} as never, app: {} as never, companionName: () => 'Nova', isOwn: () => false })
    const calls: Array<[string, Record<string, unknown>]> = [
      ['write_pack_file', { id: 'tide-clock', path: 'app/src/App.tsx', content: 'x' }],
      ['write_pack_files', { id: 'tide-clock', files: [{ path: 'app/src/a.ts', content: 'x' }] }],
      ['edit_pack_file', { id: 'tide-clock', path: PACK_MANIFEST_FILE, old: '"version": "0.1.0"', new: '"version": "0.2.0"' }],
      ['delete_pack_file', { id: 'tide-clock', path: 'app/src/App.tsx' }],
      ['move_pack_file', { id: 'tide-clock', from: 'app/src/App.tsx', to: 'app/src/Main.tsx' }],
    ]
    for (const chatId of ['chat-1', 'chat-2']) {
      for (const [name, args] of calls) {
        const result = await runClientTool(name, args, ctx(chatId))
        expect(result.isError, `${name} in ${chatId}`).toBe(true)
        // A tool that answers in JSON escapes the folder's backslashes on Windows.
        expect(result.content.replaceAll('\\\\', '\\'), `${name} in ${chatId}`).toContain(locked(dir))
      }
    }
    // Reading and checking still work.
    expect((await runClientTool('read_pack_file', { id: 'tide-clock', path: PACK_MANIFEST_FILE }, ctx('chat-2'))).isError).toBeFalsy()
  })

  it('refuses the Studio’s editor, and undo and redo', () => {
    const w = world()
    const studio = new Studio({
      store: w.store,
      runtime: { isDraftRunning: () => false, setDraftRun: () => false, endDraftRun: () => undefined, reloadDraftPages: () => undefined, openDraft: () => ({ id: 'tab-1' }) } as never,
      app: { agent: { onControl: () => () => undefined, view: () => ({}) } } as never,
      startChat: () => 'chat-1',
      check: async () => {
        throw new Error('not here')
      },
      broadcast: () => undefined,
    })
    studios.push(studio)
    w.store.createDraft({ id: 'tide-clock', name: 'Tide clock', description: 'x' })
    // A change by hand while it was still an ordinary draft: something to go back to.
    studio.writeFile('tide-clock', 'app/main.js', 'one\n')
    studio.writeFile('tide-clock', 'app/main.js', 'two\n')
    const [latest] = studio.history.list('tide-clock')
    expect(latest).toBeDefined()

    const dir = temp()
    w.registry.set('chat-1', { dir, packId: 'tide-clock', template: 'react', at: 1 })
    expect(() => studio.writeFile('tide-clock', 'app/main.js', 'three\n')).toThrow(locked(dir))
    expect(() => studio.goBack('tide-clock', latest?.seq ?? 0)).toThrow(locked(dir))
    expect(w.store.readDraftBytes('tide-clock', 'app/main.js')?.toString()).toBe('two\n')
  })
})

describe('Continue in a project folder', () => {
  /** A draft built in the Studio by chat-1, on Claude Code. */
  function studioDraft(w: World, files: Record<string, string> = {}): void {
    w.store.createDraft({ id: 'tide-clock', name: 'Tide clock', description: 'When the tide turns.' })
    const manifest = { ...JSON.parse(w.store.readDraftFile('tide-clock', PACK_MANIFEST_FILE)), manifestVersion: 2, contributes: { apps: [{ id: 'main', name: 'Tide clock', root: 'app', entry: 'index.html', build: 'react', kind: 'tool' }] } }
    w.store.writeDraftFile('tide-clock', PACK_MANIFEST_FILE, JSON.stringify(manifest, null, 2))
    w.store.writeDraftFile('tide-clock', 'app/index.html', '<!doctype html><title>Tide clock</title>')
    w.store.writeDraftFile('tide-clock', 'app/src/App.tsx', 'export default function App() { return <h1>Tides</h1> }\n')
    for (const [path, text] of Object.entries(files)) w.store.writeDraftFile('tide-clock', path, text)
    w.store.setDraftChat('tide-clock', 'chat-1')
    w.engines.set('chat-1', 'claude-code')
  }

  it('is offered with project folders on and the chat on Claude Code', () => {
    expect(moveOffered({ aiEnabled: true, claudeCodeProjects: true }, 'claude-code')).toBe(true)
    expect(moveOffered({ aiEnabled: true, claudeCodeProjects: true }, 'api-key')).toBe(false)
    expect(moveOffered({ aiEnabled: true, claudeCodeProjects: false }, 'claude-code')).toBe(false)
    expect(moveOffered({ aiEnabled: false, claudeCodeProjects: true }, 'claude-code')).toBe(false)
    expect(moveOffered({ claudeCodeProjects: true }, undefined)).toBe(false)
  })

  it('moves the draft into ~/Atelier Projects/<name> with the template’s notes, and links it and its chat there', async () => {
    const w = world()
    studioDraft(w)
    const moved = await w.service.continueInFolder('tide-clock')
    const dir = join(w.home, PROJECTS_FOLDER_NAME, 'Tide clock')
    expect(w.picks[0]?.defaultPath).toBe(dir)
    expect(w.picks[0]?.title).toBe('Continue in a project folder')
    expect(moved).toEqual({ chatId: 'chat-1', dir, packId: 'tide-clock', template: 'react', exists: true })
    // The draft's files, as they were, and the template's notes it didn't have.
    expect(readFileSync(join(dir, 'app', 'src', 'App.tsx'), 'utf8')).toContain('<h1>Tides</h1>')
    expect(JSON.parse(readFileSync(join(dir, PACK_MANIFEST_FILE), 'utf8')).id).toBe('tide-clock')
    expect(readFileSync(join(dir, 'CLAUDE.md'), 'utf8')).toMatch(/^# Tide clock/)
    expect(existsSync(join(dir, 'design.md'))).toBe(true)
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toContain('node_modules/')
    // Linked: the chat builds there, the draft is the folder's copy now, and the folder is watched.
    expect(w.registry.get('chat-1')).toEqual({ dir, packId: 'tide-clock', template: 'react', at: 42 })
    expect(w.service.forDraft('tide-clock')?.dir).toBe(dir)
    expect(w.store.draftChat('tide-clock')).toBe('chat-1')
    expect(w.mirror.watching('tide-clock')).toBe(true)
    expect(() => w.store.writeDraftFile('tide-clock', 'app/src/App.tsx', 'x')).toThrow(locked(dir))
    expect(w.store.readDraftBytes('tide-clock', 'CLAUDE.md')?.toString()).toMatch(/^# Tide clock/)
    expect(w.broadcasts).toContain('tide-clock')
    // Only once.
    await expect(w.service.continueInFolder('tide-clock')).rejects.toThrow('already')
  })

  it('keeps the draft’s own brief and notes, and takes another empty folder the person picks', async () => {
    const w = world()
    studioDraft(w, { 'app/design.md': '# Our brief\n', 'CLAUDE.md': '# Ours\n' })
    const chosen = join(temp(), 'elsewhere')
    w.answer.next = () => chosen
    const moved = await w.service.continueInFolder('tide-clock')
    expect(moved?.dir).toBe(chosen)
    expect(readFileSync(join(chosen, 'CLAUDE.md'), 'utf8')).toBe('# Ours\n')
    expect(readFileSync(join(chosen, 'app', 'design.md'), 'utf8')).toBe('# Our brief\n')
    expect(existsSync(join(chosen, 'design.md'))).toBe(false)
    // The default folder made for the dialog went again, empty.
    expect(existsSync(join(w.home, PROJECTS_FOLDER_NAME, 'Tide clock'))).toBe(false)
  })

  it('changes nothing when the picker is cancelled, and refuses a folder with files in it', async () => {
    const w = world()
    studioDraft(w)
    w.answer.next = () => null
    expect(await w.service.continueInFolder('tide-clock')).toBeNull()
    expect(existsSync(join(w.home, PROJECTS_FOLDER_NAME, 'Tide clock'))).toBe(false)
    expect(w.registry.get('chat-1')).toBeNull()

    const full = temp()
    put(full, 'notes.txt', 'mine')
    w.answer.next = () => full
    await expect(w.service.continueInFolder('tide-clock')).rejects.toThrow('That folder has files in it already. Choose an empty folder.')
    expect(readFileSync(join(full, 'notes.txt'), 'utf8')).toBe('mine')
    expect(existsSync(join(full, PACK_MANIFEST_FILE))).toBe(false)
    expect(w.registry.get('chat-1')).toBeNull()
    w.store.writeDraftFile('tide-clock', 'app/src/App.tsx', 'still editable\n')
  })

  it('is refused off Claude Code, with project folders off, while the chat works, and from another chat', async () => {
    const w = world()
    studioDraft(w)
    w.engines.set('chat-1', 'api-key')
    await expect(w.service.continueInFolder('tide-clock')).rejects.toThrow('Project folders on')
    w.engines.set('chat-1', 'claude-code')
    w.settings.claudeCodeProjects = false
    await expect(w.service.continueInFolder('tide-clock')).rejects.toThrow('Project folders on')
    w.settings.claudeCodeProjects = true
    // From the Studio, not while a reply may still write the draft; from the chat's own tool, it is that reply.
    w.running.add('chat-1')
    await expect(w.service.continueInFolder('tide-clock')).rejects.toThrow('still working')
    await expect(w.service.continueInFolder('tide-clock', { chatId: 'chat-2' })).rejects.toThrow('Only the chat that builds this draft')
    await expect(w.service.continueInFolder('no-such-draft')).rejects.toThrow('no draft')
    expect(w.picks).toHaveLength(0)
    const moved = await w.service.continueInFolder('tide-clock', { chatId: 'chat-1' })
    expect(moved?.chatId).toBe('chat-1')
  })

  it('writes a draft into a folder without ever overwriting, and picks the template from its apps', () => {
    const dir = join(temp(), 'new')
    const files = new Map([
      [PACK_MANIFEST_FILE, Buffer.from(JSON.stringify({ contributes: { apps: [{ id: 'main', build: 'react' }] } }))],
      ['app/index.html', Buffer.from('<p>hi</p>')],
    ])
    const written = writeDraftToFolder(dir, files, 'react', base)
    expect(written.files.sort()).toEqual(['app/index.html', PACK_MANIFEST_FILE])
    expect(written.added).toEqual(['CLAUDE.md', 'design.md', '.gitignore'])
    expect(readFileSync(join(dir, 'CLAUDE.md'), 'utf8')).toContain('React')
    expect(() => writeDraftToFolder(dir, files, 'react', base)).toThrow('files in it already')
    expect(() => writeDraftToFolder('relative/folder', files, 'react', base)).toThrow('full path')
    expect(templateForDraft({ contributes: { apps: [{ build: 'bundled' }] } })).toBe('vite')
    expect(templateForDraft({ contributes: { apps: [{ build: 'bundled' }, { build: 'react' }] } })).toBe('react')
    expect(templateForDraft({ contributes: {} })).toBe('react')
    expect(templateForDraft(null)).toBe('react')
    // Built apps without the project that builds them: nothing for Vite to build, so they go as they are.
    const built = new Map([[PACK_MANIFEST_FILE, Buffer.from('{}')], ['app/dist/index.html', Buffer.from('<p>hi</p>')]])
    expect(templateForDraft({ contributes: { apps: [{ build: 'bundled' }] } }, built)).toBe('react')
    expect(templateForDraft({ contributes: { apps: [{ build: 'bundled' }] } }, new Map([...built, ['package.json', Buffer.from('{}')]]))).toBe('vite')
    const moved = writeDraftToFolder(temp(), built, templateForDraft({ contributes: { apps: [{ build: 'bundled' }] } }, built), base)
    expect(moved.added).toContain('CLAUDE.md')
  })

  it('gives a draft with no React app a CLAUDE.md about plain modules, and one with no app no brief', () => {
    const kit = join(temp(), 'kit')
    writeDraftToFolder(kit, new Map([[PACK_MANIFEST_FILE, Buffer.from(JSON.stringify({ contributes: { apps: [{ id: 'main', build: 'kit' }] } }))]]), 'react', base)
    const claude = readFileSync(join(kit, 'CLAUDE.md'), 'utf8')
    expect(claude).toContain('plain, readable JavaScript')
    expect(claude).not.toContain('main.tsx')
    expect(existsSync(join(kit, 'design.md'))).toBe(true)
    const panels = join(temp(), 'panels')
    const added = writeDraftToFolder(panels, new Map([[PACK_MANIFEST_FILE, Buffer.from(JSON.stringify({ contributes: { panels: [{ id: 'p' }] } }))]]), 'react', base).added
    expect(added).toEqual(['CLAUDE.md', '.gitignore'])
  })
})
