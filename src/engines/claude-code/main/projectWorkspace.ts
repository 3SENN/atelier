/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { BRAND_NAME } from '@shared/branding'
import { statSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import { MCP_SERVER_NAME } from '@shared/engine'
import type { ProjectTemplate, ProjectToolchain } from '@shared/projects'
import type { ProjectRecord } from '../../../../src/main/projects/folders'

// Project folders on the Claude subscription engine (src/shared/projects.ts):
// a Creator chat that works like Claude Code in a terminal, in a real folder.
// Its process runs in the folder with Claude Code's own file tools and a
// shell, and these limits, every one checked against Claude Code 2.1.337:
//
// - file tools only inside the folder: allow rules relative to the working
//   directory (Write(./**)…) under --permission-mode dontAsk, which refuses
//   anything else without a prompt, and permissions.
//   blockReadsOutsideWorkingDirectories, which keeps reads (the Read tool and
//   sandboxed commands alike) inside it;
// - the shell in Claude Code's sandbox (macOS seatbelt, Linux bubblewrap):
//   it writes only in the folder (and the sandbox's own temp folder), reaches
//   only the npm registry, and with failIfUnavailable the session doesn't
//   start without it; after each command it goes back to the folder
//   (KEEP_PROJECT_DIR_ENV), so a `cd` never narrows the file rules;
// - on Windows, no shell unless the person turned it on separately, and then
//   without a sandbox (Settings says so).

/**
 * The file tools, inside the folder only. Claude Code 2.1.3xx has no MultiEdit
 * or LS (Edit and Glob cover them); --tools drops names it doesn't know, so
 * older versions still get them.
 */
export const PROJECT_FILE_TOOLS = ['Read', 'Write', 'Edit', 'MultiEdit', 'Glob', 'Grep', 'LS', 'TodoWrite'] as const

/** The shell: Bash, with a background command's output and stopping it, under 2.1.3xx's names (Monitor, TaskStop) and the older ones. */
export const PROJECT_SHELL_TOOLS = ['Bash', 'BashOutput', 'KillShell', 'Monitor', 'TaskStop'] as const

/** Allow rules for the file tools, relative to the working directory (an absolute path could hold a space, which the CLI would split on). */
export const PROJECT_FILE_RULES = ['Read(./**)', 'Write(./**)', 'Edit(./**)', 'MultiEdit(./**)', 'Glob', 'Grep', 'LS', 'TodoWrite'] as const

/** The only hosts a sandboxed command reaches: npm installs, nothing else. */
export const NPM_REGISTRY_HOSTS = ['registry.npmjs.org'] as const

/** npm's cache inside the folder: the sandbox can't write ~/.npm, and a shared cache is one more way out of the folder. */
export const NPM_CACHE_FOLDER = '.npm-cache'

/**
 * Claude Code keeps a shell's `cd` as the session's working directory, and the
 * allow rules (Edit(./**)…) follow it: after `cd app/src`, an edit to a file at
 * the folder's top was refused under dontAsk (seen in a run, 2.1.337). This
 * brings the shell back to the folder after every command, so ./** stays the folder.
 */
export const KEEP_PROJECT_DIR_ENV = 'CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR'

/** The builder tools that write a draft: refused in a project chat, whose folder is the source (Atelier copies it into the draft). */
export const PROJECT_DRAFT_WRITERS = ['create_pack', 'write_pack_file', 'write_pack_files', 'edit_pack_file', 'move_pack_file', 'delete_pack_file'] as const

/** How the shell runs: 'sandboxed' on macOS and Linux; on Windows 'off', or 'open' (no sandbox) when the person turned it on. */
export type ProjectShell = 'sandboxed' | 'open' | 'off'

export function projectShell(platform: NodeJS.Platform, shellOnWindows: boolean): ProjectShell {
  if (platform === 'win32') return shellOnWindows ? 'open' : 'off'
  return 'sandboxed'
}

/** Claude Code settings for a project chat (--settings; the person's own settings stay out with --setting-sources ''). */
export function projectSettings(shell: ProjectShell): Record<string, unknown> {
  const permissions = { blockReadsOutsideWorkingDirectories: true }
  if (shell !== 'sandboxed') return { permissions }
  return {
    permissions,
    sandbox: {
      enabled: true,
      // No sandbox, no session: Claude Code refuses to start rather than run commands without one.
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      network: { allowedDomains: [...NPM_REGISTRY_HOSTS] },
    },
  }
}

/** Everything a project chat's launch needs (launchPolicy reads it). */
export interface ProjectLaunch {
  /** The project folder: Claude Code's working directory. */
  cwd: string
  /** The draft the folder runs as. */
  packId: string
  template: ProjectTemplate | null
  shell: ProjectShell
  /** Built-ins to make available. */
  builtInTools: string[]
  /** Their allow rules. */
  rules: string[]
  /** Settings JSON for --settings. */
  settings: string
  /** Atelier tools refused here (the draft writers), qualified. */
  disallowed: string[]
  /** Added to the process's environment (npm's cache). */
  env: Record<string, string>
  /** Appended to the system prompt. */
  note: string
}

export function projectLaunch(record: Pick<ProjectRecord, 'dir' | 'packId' | 'template'>, o: { platform: NodeJS.Platform; shellOnWindows: boolean }): ProjectLaunch {
  const shell = projectShell(o.platform, o.shellOnWindows)
  const withShell = shell !== 'off'
  return {
    cwd: record.dir,
    packId: record.packId,
    template: record.template,
    shell,
    builtInTools: [...PROJECT_FILE_TOOLS, ...(withShell ? PROJECT_SHELL_TOOLS : [])],
    rules: [...PROJECT_FILE_RULES, ...(withShell ? PROJECT_SHELL_TOOLS : [])],
    settings: JSON.stringify(projectSettings(shell)),
    disallowed: PROJECT_DRAFT_WRITERS.map((name) => `mcp__${MCP_SERVER_NAME}__${name}`),
    env: withShell ? { npm_config_cache: (o.platform === 'win32' ? win32 : posix).join(record.dir, NPM_CACHE_FOLDER), [KEEP_PROJECT_DIR_ENV]: '1' } : {},
    note: projectNote(record, shell),
  }
}

/** What the system prompt adds for a project chat (model-facing, not shown to the person). */
export function projectNote(record: Pick<ProjectRecord, 'dir' | 'packId' | 'template'>, shell: ProjectShell): string {
  const id = record.packId
  const npm = record.template === 'vite' || record.template === null
  const shellLine =
    shell === 'sandboxed'
      ? 'Your shell commands run in a sandbox: they write only inside this folder and reach only the npm registry.'
      : shell === 'open'
        ? 'Your shell commands run without a sandbox on this computer: keep them to this folder and to building the app.'
        : 'You have no shell on this computer: when something needs a command (npm), ask the person to run it in a terminal in the folder.'
  const build =
    record.template === 'react'
      ? `No npm here: ${BRAND_NAME} compiles the TSX, TS and Tailwind itself as it serves the app.`
      : `${BRAND_NAME} never runs npm. ${shell === 'off' ? 'The person runs' : 'Run'} npm install once, then npm run build -- --watch in the background, so each save rebuilds what ${BRAND_NAME} serves.`
  return [
    '',
    '',
    '<project_folder>',
    `This Creator chat builds an app in a project folder on the person's computer: ${record.dir}. It is your working directory. You have Claude Code's file tools there${shell === 'off' ? '' : ' and a shell'}; read, write and run things only inside this folder, since anything outside it is refused.`,
    `- ${shellLine}`,
    '- Read CLAUDE.md in the folder first: it says how this project is built.',
    `- ${BRAND_NAME} serves the app itself, beside this chat, and takes in a saved file a moment later (a React app's component change in place, keeping its state; anything else with a reload): there is no dev server to start. It runs as the draft "${id}", which ${BRAND_NAME} copies from the folder by the pack rules (never node_modules or dotfiles${npm ? '; only the manifest and the build' : '; no dist/'}).`,
    `- ${build}`,
    `- After a change, call test_pack("${id}") to see it run: its console errors and frames. When the person wants to install or share it, call propose_pack("${id}").`,
    `- The folder is the source: don't use ${PROJECT_DRAFT_WRITERS.join(', ')} here.`,
    '</project_folder>',
  ].join('\n')
}

/** What decides whether a chat runs in its project folder. */
export interface ProjectGate {
  settings: { claudeCodeProjects?: boolean; claudeCodeProjectsShell?: boolean }
  platform: NodeJS.Platform
  registry: { get(chatId: string): Pick<ProjectRecord, 'dir' | 'packId' | 'template'> | null }
  /** Whether the folder is there (tests replace it). */
  isDir?(path: string): boolean
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * A chat's project launch, or null: project folders on in Settings, a
 * folder the chat builds in, and that folder still there. Off, or with the
 * folder gone, the chat runs as an ordinary Creator chat.
 */
export function projectFor(chatId: string, gate: ProjectGate): ProjectLaunch | null {
  if (gate.settings.claudeCodeProjects !== true) return null
  const record = gate.registry.get(chatId)
  if (!record || !(gate.isDir ?? isDir)(record.dir)) return null
  return projectLaunch(record, { platform: gate.platform, shellOnWindows: gate.settings.claudeCodeProjectsShell === true })
}

/** A program on PATH (node, npm), as the chat's shell would find it; null when it isn't there. */
export function findProgram(name: string, env: Readonly<Record<string, string>>, platform: NodeJS.Platform, isRunnable: (path: string) => boolean): string | null {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
  const windows = platform === 'win32'
  const names = windows ? [`${name}.exe`, `${name}.cmd`] : [name]
  for (const dir of (env[key] ?? '').split(windows ? ';' : ':').filter(Boolean)) {
    for (const file of names) {
      const path = (windows ? win32 : posix).join(dir, file)
      if (isRunnable(path)) return path
    }
  }
  return null
}

/** Node and npm for Settings: where they are and their versions, read with `--version`. */
export async function readToolchain(env: Record<string, string>, platform: NodeJS.Platform, isRunnable: (path: string) => boolean, version: (path: string) => Promise<string | null>): Promise<ProjectToolchain> {
  const one = async (name: string): Promise<ProjectToolchain['node']> => {
    const path = findProgram(name, env, platform, isRunnable)
    return path ? { path, version: await version(path).catch(() => null) } : null
  }
  const [node, npm] = await Promise.all([one('node'), one('npm')])
  return { node, npm }
}

/** `v22.1.0` or `10.9.0` from a --version's output. */
export function toolVersion(output: string): string | null {
  return /v?(\d+\.\d+\.\d+)/.exec(output)?.[1] ?? null
}

