/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Project folders (developer mode): a Creator chat on the Claude Code engine
// that builds an app in a real folder on this computer, with Claude Code's own
// file tools and a shell there, while Atelier runs the app beside the chat.
// Opt-in (Settings › Model and key › Project folders). Shared by main and the
// renderer: the templates, what a chat's project looks like, and the service.

/**
 * The templates a new project starts from:
 * - 'react': an Atelier React app (`app.build: 'react'`), compiled by Atelier
 *   itself, so it runs with no npm at all;
 * - 'vite': a Vite project whose build (dist/) Atelier runs (`app.build:
 *   'bundled'`); the person, or Claude Code in its sandbox, runs npm.
 */
export const PROJECT_TEMPLATES = ['react', 'vite'] as const
export type ProjectTemplate = (typeof PROJECT_TEMPLATES)[number]

/** Longest project name the New app flow takes (it names the folder too). */
export const PROJECT_NAME_MAX = 80

/**
 * Whether New app offers "Build in a project folder": AI on, new chats on the
 * Claude Code engine, and project folders turned on in Settings. Main checks
 * the same before it makes anything.
 */
export function projectsOffered(s: { aiEnabled?: boolean; engine?: string; claudeCodeProjects?: boolean }): boolean {
  return s.aiEnabled !== false && s.engine === 'claude-code' && s.claudeCodeProjects === true
}

/**
 * Whether a draft's chat may continue in a project folder (the Studio's
 * "Continue in a project folder…" and the move_to_project_folder tool): AI
 * on, project folders turned on in Settings, and that chat on Claude Code.
 * Main checks the same, with the chat's engine, before it moves anything.
 */
export function moveOffered(s: { aiEnabled?: boolean; claudeCodeProjects?: boolean }, chatEngine: string | null | undefined): boolean {
  return s.aiEnabled !== false && s.claudeCodeProjects === true && chatEngine === 'claude-code'
}

/** A chat's project folder, as the chat remembers it. */
export interface ProjectView {
  chatId: string
  /** The folder, by its full path. */
  dir: string
  /** The draft the folder runs as in the Studio (docs/studio.md). */
  packId: string
  /** What it was made from; null for a folder that was a project already. */
  template: ProjectTemplate | null
  /** False when the folder is gone (moved or deleted). */
  exists: boolean
}

/** What one "Pack it" took from the folder into the draft. */
export interface ProjectPackResult {
  packId: string
  /** Files in the draft now. */
  files: number
  /** Files left out, and why (a path a pack can't hold, a file too big). */
  problems: string[]
}

export interface ProjectStartInput {
  /** What to build, in the person's words: the chat's first message. */
  description: string
  template: ProjectTemplate
  /** The app's name; the folder's name when no folder is given. */
  name?: string
  /** A folder the person chose; absent: ~/Atelier Projects/<name>. */
  folder?: string | null
  companionId?: string
}

/** The projectFolders service namespace (src/shared/services.ts merges it). */
export interface ProjectFoldersServices {
  projectFolders: {
    /** Where a new project goes by default (not created yet): called `name`, or named from `description` as start() does when it has none. */
    defaultFolder(name: string, description: string): string
    /** Picks or creates a folder with a dialog; null when cancelled. */
    chooseFolder(): Promise<string | null>
    /**
     * Scaffolds the template (an existing project folder is used as it is),
     * copies it into its draft and starts the Creator chat that builds it.
     * Refused unless project folders are on and new chats run on Claude Code.
     */
    start(input: ProjectStartInput): { chatId: string; packId: string; dir: string }
    /** A chat's project, or null. */
    forChat(chatId: string): ProjectView | null
    /** The project a draft runs, or null. */
    forDraft(packId: string): ProjectView | null
    /** Pack it: the folder's files into its draft now, by the pack rules; then the Studio's Install and Share take it. */
    packIt(packId: string): ProjectPackResult
    /** Shows the folder in Finder or Explorer. */
    reveal(packId: string): void
    /**
     * Continue in a project folder…: a draft built in the Studio, and its
     * chat, move into a folder the person picks (~/Atelier Projects/<name>
     * by default; an empty one). The draft's files go there with the
     * template's CLAUDE.md and design notes where it has none, the folder
     * becomes the draft's source, and the chat goes on there on Claude Code
     * from its next message. Refused unless moveOffered, and while the chat
     * is working. Null when the picker was cancelled.
     */
    continueInFolder(packId: string): Promise<ProjectView | null>
  }
}

/** Node and npm as Claude Code's shell finds them, for Settings (npm is needed only for npm projects). */
export interface ProjectToolchain {
  node: { path: string; version: string | null } | null
  npm: { path: string; version: string | null } | null
}
