/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EventEmitter } from 'node:events'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { describe, expect, it } from 'vitest'
import { projectsOffered } from '@shared/projects'
import type { ChatCapabilities } from '../src/main/chats'
import type { BackendTurn } from '../src/main/engines/backend'
import { ClaudeCodeBackend } from '../src/engines/claude-code/main/claudeCode'
import { launchPolicy, promptSnapshot, type LaunchPolicyInput } from '../src/engines/claude-code/main/launchPolicy'
import { BUILT_IN_TOOLS_OFF, launchArgs, launchKey, type ClaudeProcess, type LaunchOptions, type ProcessExit, type SpawnSpec } from '../src/engines/claude-code/main/process'
import { FilePromptRecords, MemoryPromptRecords, promptKey, type PromptRecords } from '../src/engines/claude-code/main/promptRecords'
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
  cliVersion: '2.1.340',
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
    expect(project).toContain('takes in a saved file a moment later')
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
    // …and the shell back in the folder after each command, so a `cd` never narrows the file rules (./**).
    // The launch is a Mac's here, so its path is a Mac's whatever the test runs on.
    expect(mac().env).toEqual({ npm_config_cache: posix.join(record.dir, '.npm-cache'), CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: '1' })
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

function bridge(prompts?: PromptRecords) {
  const procs: FakeProcess[] = []
  let project: ProjectLaunch | null = null
  const removed: string[] = []
  const backend = new ClaudeCodeBackend({
    ...(prompts ? { prompts } : {}),
    cli: async () => ({ path: '/fake/bin/claude', source: 'override', version: '2.1.340' }),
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

function turn(session: { current: BackendTurn['session'] } = { current: null }): BackendTurn {
  return {
    chatId: 'chat-1',
    companionId: 'pip',
    capabilities: caps({ engine: 'claude-code' }),
    system: 'You are Pip.',
    history: [],
    blocks: [{ type: 'text', text: 'hello' }],
    session: session.current,
    signal: new AbortController().signal,
    emit: () => undefined,
    details: () => undefined,
    setSession: (next) => void (session.current = next),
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
    expect(procs[0]?.spec.env.npm_config_cache).toBe(posix.join(dir, '.npm-cache'))
    expect(procs[0]?.spec.env.CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR).toBe('1')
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
    expect(procs[1]?.spec.env.CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR).toBeUndefined()
    expect(value(procs[1]?.spec.args ?? [], '--tools')).toBe('')
    procs[1]?.finish()
    await running

    // The chat goes: its link goes, the folder stays (it is the person's).
    backend.removed('chat-1')
    expect(removed).toEqual(['chat-1'])
    await backend.dispose()
  })
})

// ---- the engine note stays current ----

const options = (patch: Partial<LaunchOptions> = {}): LaunchOptions => ({ model: 'claude-opus-5-5', effort: 'high', mcpConfigPath: '/m.json', appendSystemPrompt: 'note', allowedTools: [], webSearch: false, resume: null, fork: false, ...patch })

describe('the engine note on a resumed chat', () => {
  it('asks Claude Code for the current prompt on a resume only when the session recorded another (checked against 2.1.337)', () => {
    expect(launchArgs(options())).not.toContain('--system-prompt-snapshot')
    expect(launchArgs(options({ systemPromptSnapshot: 'off' }))).not.toContain('--system-prompt-snapshot')
    const resumed = launchArgs(options({ resume: 's-1', systemPromptSnapshot: 'off' }))
    expect(value(resumed, '--system-prompt-snapshot')).toBe('off')
    expect(value(resumed, '--resume')).toBe('s-1')
    // A private chat keeps no conversation, so nothing is resumed.
    expect(launchArgs(options({ resume: 's-1', systemPromptSnapshot: 'off', persistSession: false }))).not.toContain('--resume')
    // What picks the conversation is no part of what the process runs with.
    expect(launchKey('/c', resumed)).toBe(launchKey('/c', launchArgs(options())))
    expect(launchKey('/c', resumed)).not.toBe(launchKey('/d', resumed))
    expect(launchKey('/c', launchArgs(options({ appendSystemPrompt: 'another note' })))).not.toBe(launchKey('/c', launchArgs(options())))
  })

  it('keeps the record a session made of this very prompt, and renders any other fresh', () => {
    const key = promptKey('You are Pip. note')
    expect(promptSnapshot(null, null, key)).toBe('new')
    expect(promptSnapshot('s-1', { session: 's-1', key, at: 1 }, key)).toBe('kept')
    expect(promptSnapshot('s-1', { session: 's-1', key: promptKey('old note'), at: 1 }, key)).toBe('off')
    expect(promptSnapshot('s-2', { session: 's-1', key, at: 1 }, key)).toBe('off')
    expect(promptSnapshot('s-1', null, key)).toBe('off')

    const fresh = launchPolicy(input())
    expect(fresh.snapshot).toBe('new')
    expect(fresh.promptKey).toBe(promptKey(value(fresh.args, '--append-system-prompt') ?? ''))
    const kept = launchPolicy(input({ session: { id: 's-1' }, promptRecord: { session: 's-1', key: fresh.promptKey, at: 1 } }))
    expect(kept.snapshot).toBe('kept')
    expect(kept.args).not.toContain('--system-prompt-snapshot')
    // The folder linked since: the note differs, so the resume renders it fresh.
    const moved = launchPolicy(input({ session: { id: 's-1' }, promptRecord: { session: 's-1', key: fresh.promptKey, at: 1 }, project: mac() }))
    expect(moved.snapshot).toBe('off')
    expect(value(moved.args, '--system-prompt-snapshot')).toBe('off')
    // A Claude Code from before the flag records no prompt, and would stop at an option it doesn't know; one whose version is unknown isn't risked.
    for (const cliVersion of ['2.1.300', null]) {
      const old = launchPolicy(input({ session: { id: 's-1' }, promptRecord: { session: 's-1', key: fresh.promptKey, at: 1 }, project: mac(), cliVersion }))
      expect(old.snapshot).toBe('off')
      expect(old.args).not.toContain('--system-prompt-snapshot')
    }
    expect(value(launchPolicy(input({ session: { id: 's-1' }, cliVersion: '2.1.337' })).args, '--system-prompt-snapshot')).toBe('off')
    // A copy of a chat forks the session: Atelier knows no record of it.
    expect(launchPolicy(input({ session: { id: 's-1', fork: true } })).snapshot).toBe('off')
    expect(launchPolicy(input({ caps: caps({ private: true }), session: { id: 's-1' } })).snapshot).toBe('new')
  })

  it('relaunches a live chat whose note changed, resumes it with the new note, and keeps the record for the note it began with', async () => {
    const prompts = new MemoryPromptRecords()
    const { backend, procs, setProject } = bridge(prompts)
    const dir = mkdtempSync(join(root, 'notes-'))
    const react = projectLaunch({ ...record, dir }, { platform: 'darwin', shellOnWindows: false })
    setProject(react)
    const session: { current: BackendTurn['session'] } = { current: null }
    const run = async (index: number): Promise<FakeProcess> => {
      const running = backend.run(turn(session))
      await until(() => (procs[index]?.lines.length ?? 0) > 0 && procs.slice(index + 1).length === 0)
      const proc = procs[index] as FakeProcess
      proc.emit('event', { kind: 'init', sessionId: 's-1', model: null, tools: [], mcpServers: [] })
      proc.finish()
      await running
      return proc
    }
    // A new conversation: its first request records the prompt it launched with.
    const first = await run(0)
    expect(first.spec.args).not.toContain('--resume')
    expect(prompts.get('chat-1')).toEqual({ session: 's-1', key: promptKey(value(first.spec.args, '--append-system-prompt') ?? ''), at: expect.any(Number) })
    const recorded = prompts.get('chat-1')

    // Idle, then back with the same note: the record stays in use.
    backend.reset('chat-1')
    await until(() => !first.alive)
    const second = await run(1)
    expect(value(second.spec.args, '--resume')).toBe('s-1')
    expect(second.spec.args).not.toContain('--system-prompt-snapshot')

    // The project's note changes while its process is live (another template, the same folder): a fresh process, resumed with the new note.
    setProject(projectLaunch({ ...record, dir, template: 'vite' }, { platform: 'darwin', shellOnWindows: false }))
    const third = await run(2)
    expect(second.alive).toBe(false)
    expect(third.spec.cwd).toBe(dir)
    expect(value(third.spec.args, '--resume')).toBe('s-1')
    expect(value(third.spec.args, '--system-prompt-snapshot')).toBe('off')
    expect(value(third.spec.args, '--append-system-prompt')).toContain('npm run build -- --watch')
    // The session's record is still the note it began with: Claude Code never records with the snapshot off.
    expect(prompts.get('chat-1')).toEqual(recorded)

    // Back to that note: the record is right again, so it is used.
    setProject(react)
    const fourth = await run(3)
    expect(fourth.spec.args).not.toContain('--system-prompt-snapshot')

    // The chat goes, and its record with it.
    backend.removed('chat-1')
    expect(prompts.get('chat-1')).toBeNull()
    await backend.dispose()
  })

  it('keeps records on disk across restarts, and starts empty from a file it can’t read', () => {
    const file = join(mkdtempSync(join(root, 'prompts-')), 'claude-code', 'prompts.json')
    const records = new FilePromptRecords(file)
    records.set('chat-1', { session: 's-1', key: promptKey('a'), at: 1 })
    records.set('chat-2', { session: 's-2', key: promptKey('b'), at: 2 })
    expect(new FilePromptRecords(file).get('chat-1')).toEqual({ session: 's-1', key: promptKey('a'), at: 1 })
    records.remove('chat-1')
    expect(new FilePromptRecords(file).get('chat-1')).toBeNull()
    expect(new FilePromptRecords(file).get('chat-2')?.session).toBe('s-2')
    writeFileSync(file, '{ not json')
    expect(new FilePromptRecords(file).get('chat-2')).toBeNull()
  })
})
