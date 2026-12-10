/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { projectsOffered } from '@shared/projects'
import type { ChatCapabilities } from '../src/main/chats'
import type { BackendTurn } from '../src/main/engines/backend'
import { ClaudeCodeBackend } from '../src/engines/claude-code/main/claudeCode'
import { launchPolicy, type LaunchPolicyInput } from '../src/engines/claude-code/main/launchPolicy'
import { BUILT_IN_TOOLS_OFF, type ClaudeProcess, type ProcessExit, type SpawnSpec } from '../src/engines/claude-code/main/process'
import { findProgram, NPM_REGISTRY_HOSTS, PROJECT_DRAFT_WRITERS, projectFor, projectLaunch, readToolchain, toolVersion, type ProjectLaunch } from '../src/engines/claude-code/main/projectWorkspace'
import type { BridgeEvent, LineBlock } from '../src/engines/claude-code/main/streamJson'

// Project folders on the Claude subscription engine (developer mode): the
// launch a project chat gets against an ordinary one, and what turns it on.
// Pure where it can be; the bridge runs against a stand-in process. Nothing
// is spawned and no model is called. The flags themselves were checked
// against Claude Code 2.1.337 by hand (projectWorkspace.ts says how).

const caps = (patch: Partial<ChatCapabilities> = {}): ChatCapabilities => ({ model: 'claude-opus-5-5', effort: 'high', browser: true, webTools: false, memory: true, connectorIds: [], ...patch })
const input = (patch: Partial<LaunchPolicyInput> = {}): LaunchPolicyInput => ({
  caps: caps(),
  system: 'You are Pip.',
  mcpConfigPath: '/data/mcp/c1.json',
  atelierTools: ['navigate', 'test_pack', 'write_pack_file'],
  connectors: [],
  session: null,
  companionFolder: '/data/companions/pip',
  ...patch,
})
const value = (args: string[], flag: string): string | undefined => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined)
const list = (args: string[], flag: string): string[] => (value(args, flag) ?? '').split(',').filter(Boolean)
const record = { dir: '/Users/me/Atelier Projects/Tide clock', packId: 'tide-clock', template: 'react' as const }
const mac = (): ProjectLaunch => projectLaunch(record, { platform: 'darwin', shellOnWindows: false })

describe('project folders: the launch against an ordinary Creator chat', () => {
  it('runs in the folder with the file tools and a shell, scoped by rules', () => {
    const plan = launchPolicy(input({ project: mac() }))
    expect(plan.project).toBe(true)
    expect(plan.documents).toBe(false)
    expect(plan.cwd).toBe(record.dir)
    const tools = list(plan.args, '--tools')
    expect(tools).toEqual(expect.arrayContaining(['Read', 'Write', 'Edit', 'Glob', 'Grep', 'TodoWrite', 'Bash', 'Monitor', 'TaskStop']))
    // The names older CLIs use go too; 2.1.3xx drops them by itself.
    expect(tools).toEqual(expect.arrayContaining(['MultiEdit', 'LS', 'BashOutput', 'KillShell']))
    const allowed = list(plan.args, '--allowedTools')
    expect(allowed).toEqual(expect.arrayContaining(['mcp__atelier__navigate', 'Read(./**)', 'Write(./**)', 'Edit(./**)', 'Bash']))
    // Writes are never allowed by bare name: only inside the working directory.
    expect(allowed).not.toContain('Write')
    expect(allowed).not.toContain('Edit')
    expect(value(plan.args, '--permission-mode')).toBe('dontAsk')
    expect(value(plan.args, '--setting-sources')).toBe('')
    // The folder is the source: the builder's draft writers are refused, its checks are not.
    const off = list(plan.args, '--disallowedTools')
    for (const name of PROJECT_DRAFT_WRITERS) expect(off).toContain(`mcp__atelier__${name}`)
    expect(off).not.toContain('mcp__atelier__test_pack')
    expect(off).not.toContain('Bash')
    expect(off).not.toContain('Write')
  })

  it('confines reads to the folder and the shell to the sandbox, with the npm registry only', () => {
    const settings = JSON.parse(value(launchPolicy(input({ project: mac() })).args, '--settings') ?? '{}')
    expect(settings.permissions).toEqual({ blockReadsOutsideWorkingDirectories: true })
    expect(settings.sandbox).toEqual({ enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false, network: { allowedDomains: [...NPM_REGISTRY_HOSTS] } })
    expect(NPM_REGISTRY_HOSTS).toEqual(['registry.npmjs.org'])
  })

  it('tells the model where it works, and keeps the ordinary Creator note for every other chat', () => {
    const project = value(launchPolicy(input({ project: mac() })).args, '--append-system-prompt') ?? ''
    expect(project).toContain('file tools and a shell in the project folder')
    expect(project).toContain(`<project_folder>`)
    expect(project).toContain(record.dir)
    expect(project).toContain('CLAUDE.md')
    expect(project).toContain('test_pack("tide-clock")')
    expect(project).toContain('reloads it a moment after a file is saved')
    expect(project).not.toContain('no access to files')

    const plain = launchPolicy(input())
    expect(plain.project).toBe(false)
    expect(plain.cwd).toBe('/data/companions/pip')
    expect(value(plain.args, '--tools')).toBe('')
    expect(list(plain.args, '--disallowedTools')).toEqual(BUILT_IN_TOOLS_OFF)
    expect(plain.args).not.toContain('--settings')
    expect(value(plain.args, '--append-system-prompt')).toContain('no access to files, a terminal or code')
    expect(value(plain.args, '--append-system-prompt')).not.toContain('<project_folder>')
  })

  it('takes the place of the documents workspace', () => {
    const plan = launchPolicy(input({ caps: caps({ documents: true }), documentsFolder: '/data/documents/c1', documentsNote: '<files_and_documents/>', pluginDirs: ['/data/plugin'], project: mac() }))
    expect(plan.cwd).toBe(record.dir)
    expect(plan.documents).toBe(false)
    expect(plan.args).not.toContain('--plugin-dir')
    expect(plan.args).not.toContain('--add-dir')
    expect(value(plan.args, '--append-system-prompt')).not.toContain('<files_and_documents/>')
  })

  it('on Windows: no shell unless turned on, and then no sandbox it can rely on', () => {
    const off = projectLaunch(record, { platform: 'win32', shellOnWindows: false })
    expect(off.shell).toBe('off')
    expect(off.builtInTools).not.toContain('Bash')
    expect(off.rules).not.toContain('Bash')
    expect(off.env).toEqual({})
    expect(JSON.parse(off.settings)).toEqual({ permissions: { blockReadsOutsideWorkingDirectories: true } })
    expect(off.note).toContain('no shell on this computer')
    expect(value(launchPolicy(input({ project: off })).args, '--append-system-prompt')).toContain('file tools in the project folder')

    const open = projectLaunch(record, { platform: 'win32', shellOnWindows: true })
    expect(open.shell).toBe('open')
    expect(open.builtInTools).toContain('Bash')
    expect(JSON.parse(open.settings).sandbox).toBeUndefined()
    expect(open.note).toContain('without a sandbox')
    // On macOS the Windows switch changes nothing.
    expect(projectLaunch(record, { platform: 'darwin', shellOnWindows: true }).shell).toBe('sandboxed')
  })

  it('keeps npm’s cache inside the folder, and says what runs npm for each template', () => {
    expect(mac().env).toEqual({ npm_config_cache: join(record.dir, '.npm-cache') })
    expect(mac().note).toContain('No npm here')
    const vite = projectLaunch({ ...record, template: 'vite' }, { platform: 'darwin', shellOnWindows: false })
    expect(vite.note).toContain('npm run build -- --watch')
    expect(vite.note).toContain('only the manifest and the build')
  })
})

describe('project folders: what turns them on', () => {
  const registry = { get: (chatId: string) => (chatId === 'c1' ? record : null) }
  const gate = (settings: { claudeCodeProjects?: boolean; claudeCodeProjectsShell?: boolean }, isDir = (): boolean => true) => ({ settings, platform: 'darwin' as const, registry, isDir })

  it('needs the setting on, a folder the chat builds in, and that folder still there', () => {
    expect(projectFor('c1', gate({ claudeCodeProjects: true }))?.cwd).toBe(record.dir)
    expect(projectFor('c1', gate({}))).toBeNull()
    expect(projectFor('c1', gate({ claudeCodeProjects: false }))).toBeNull()
    expect(projectFor('c2', gate({ claudeCodeProjects: true }))).toBeNull()
    expect(projectFor('c1', gate({ claudeCodeProjects: true }, () => false))).toBeNull()
  })

  it('offers Build in a project folder only on Claude Code, with AI on and the setting on', () => {
    expect(projectsOffered({ engine: 'claude-code', claudeCodeProjects: true })).toBe(true)
    expect(projectsOffered({ engine: 'api-key', claudeCodeProjects: true })).toBe(false)
    expect(projectsOffered({ engine: 'claude-code', claudeCodeProjects: false })).toBe(false)
    expect(projectsOffered({ engine: 'claude-code' })).toBe(false)
    expect(projectsOffered({ engine: 'claude-code', claudeCodeProjects: true, aiEnabled: false })).toBe(false)
  })
})

describe('project folders: Node and npm for Settings', () => {
  it('finds programs on PATH as the shell would, per platform', () => {
    const there = new Set(['/opt/node/bin/node', '/opt/node/bin/npm', 'C:\\node\\npm.cmd'])
    expect(findProgram('node', { PATH: '/usr/bin:/opt/node/bin' }, 'darwin', (p) => there.has(p))).toBe('/opt/node/bin/node')
    expect(findProgram('npm', { Path: 'C:\\Windows;C:\\node' }, 'win32', (p) => there.has(p))).toBe('C:\\node\\npm.cmd')
    expect(findProgram('npm', { PATH: '/usr/bin' }, 'darwin', (p) => there.has(p))).toBeNull()
  })

  it('reads versions, and says npm is missing when it is', async () => {
    const found = await readToolchain({ PATH: '/opt/bin' }, 'darwin', (p) => p === '/opt/bin/node', async () => '22.23.3')
    expect(found).toEqual({ node: { path: '/opt/bin/node', version: '22.23.3' }, npm: null })
    expect(toolVersion('v22.23.3\n')).toBe('22.23.3')
    expect(toolVersion('10.9.9')).toBe('10.9.9')
  })
})

// ---- the bridge ----

class FakeProcess extends EventEmitter<{ event: [BridgeEvent]; exit: [ProcessExit] }> {
  readonly lines: Array<readonly LineBlock[]> = []
  #alive = true
  #resolve!: (exit: ProcessExit) => void
  readonly exited = new Promise<ProcessExit>((resolve) => {
    this.#resolve = resolve
  })
  constructor(readonly spec: SpawnSpec) {
    super()
  }
  get alive(): boolean {
    return this.#alive
  }
  send(blocks: readonly LineBlock[]): boolean {
    this.lines.push(blocks)
    return this.#alive
  }
  stop(): Promise<ProcessExit> {
    if (this.#alive) {
      this.#alive = false
      const exit: ProcessExit = { code: 0, signal: null, stderr: '', expected: true }
      this.emit('exit', exit)
      this.#resolve(exit)
    }
    return this.exited
  }
  finish(): void {
    this.emit('event', { kind: 'result', ok: true, subtype: 'success', text: 'done', sessionId: null, costUsd: null, usage: null, numTurns: 1, errors: [] })
  }
}

const root = mkdtempSync(join(tmpdir(), 'atelier-projects-'))
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condition(); i++) await tick()
  if (!condition()) throw new Error('Timed out')
}

function bridge() {
  const procs: FakeProcess[] = []
  let project: ProjectLaunch | null = null
  const removed: string[] = []
  const backend = new ClaudeCodeBackend({
    cli: async () => ({ path: '/fake/bin/claude', source: 'override' }),
    env: async () => ({ HOME: root }),
    folder: (id) => join(root, 'companions', id),
    configDir: join(root, 'mcp'),
    endpoint: async (chatId) => ({ url: `http://127.0.0.1:9/mcp/chat/${chatId}`, token: 'chat-token' }),
    onNote: () => undefined,
    spawn: (spec) => {
      const proc = new FakeProcess(spec)
      procs.push(proc)
      return proc as unknown as ClaudeProcess
    },
    projects: { launch: () => project, removed: (id) => removed.push(id), duplicated: () => undefined },
  })
  return { backend, procs, removed, setProject: (p: ProjectLaunch | null) => (project = p) }
}

function turn(): BackendTurn {
  return {
    chatId: 'chat-1',
    companionId: 'pip',
    capabilities: caps({ engine: 'claude-code' }),
    system: 'You are Pip.',
    history: [],
    blocks: [{ type: 'text', text: 'hello' }],
    session: null,
    signal: new AbortController().signal,
    emit: () => undefined,
    details: () => undefined,
    setSession: () => undefined,
    tools: { execute: async () => 'ok' },
    connectors: [],
  }
}

describe('project folders: the bridge', () => {
  it('spawns in the folder with npm’s cache there, and relaunches when the folder changes or goes off', async () => {
    const { backend, procs, removed, setProject } = bridge()
    const dir = mkdtempSync(join(root, 'project-'))
    setProject(projectLaunch({ ...record, dir }, { platform: 'darwin', shellOnWindows: false }))
    let running = backend.run(turn())
    await until(() => procs.length === 1 && (procs[0]?.lines.length ?? 0) === 1)
    expect(procs[0]?.spec.cwd).toBe(dir)
    expect(procs[0]?.spec.env.npm_config_cache).toBe(join(dir, '.npm-cache'))
    procs[0]?.finish()
    await running

    // Same folder: the same process answers.
    running = backend.run(turn())
    await until(() => (procs[0]?.lines.length ?? 0) === 2)
    procs[0]?.finish()
    await running
    expect(procs).toHaveLength(1)

    // Project folders turned off: a fresh process in the companion's folder, without the folder's tools.
    setProject(null)
    running = backend.run(turn())
    await until(() => procs.length === 2 && (procs[1]?.lines.length ?? 0) === 1)
    expect(procs[0]?.alive).toBe(false)
    expect(procs[1]?.spec.cwd).toBe(join(root, 'companions', 'pip'))
    expect(procs[1]?.spec.env.npm_config_cache).toBeUndefined()
    expect(value(procs[1]?.spec.args ?? [], '--tools')).toBe('')
    procs[1]?.finish()
    await running

    // The chat goes: its link goes, the folder stays (it is the person's).
    backend.removed('chat-1')
    expect(removed).toEqual(['chat-1'])
    await backend.dispose()
  })
})
