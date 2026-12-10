/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The Studio (docs/studio.md): a draft pack running beside its Creator chat,
// with its files, its changes and its checks. What main and the chrome share.
import type { DesignFinding } from './appDesign'
import type { PackPermissionLine } from './packs'

/** Who made a change in a draft: a companion (in its chat) or the person by hand. */
export interface StudioChangeAuthor {
  kind: 'companion' | 'you'
  /** The companion's name; null for the person. */
  name: string | null
  chatId: string | null
}

export type StudioFileChange = 'added' | 'changed' | 'removed'

/** One change in a draft's history: a companion turn, an edit by hand, or going back. */
export interface StudioChangeSummary {
  seq: number
  at: number
  author: StudioChangeAuthor
  /** Still being made (the companion's turn is running): what it changed so far. */
  open: boolean
  files: Array<{ path: string; change: StudioFileChange }>
  /** For going back: the change it went back to before. */
  wentBackTo: number | null
}

/** One file's change, both versions as text when they are text (and small enough to show). */
export interface StudioFileDiff {
  path: string
  change: StudioFileChange
  text: boolean
  before: string | null
  after: string | null
  /** Bytes of each version, for files shown without their text. */
  beforeBytes: number
  afterBytes: number
}

export interface StudioFileEntry {
  path: string
  bytes: number
  /** Whether it reads as text (and can be edited by hand). */
  text: boolean
}

/** One file as the Files sheet shows it. */
export interface StudioFile {
  path: string
  bytes: number
  /** The text, for a text file up to STUDIO_LIMITS.editBytes; null otherwise. */
  text: string | null
  /** A picture as a data URL, up to STUDIO_LIMITS.previewBytes; null otherwise. */
  image: string | null
}

/** What a check found (Run checks, or the companion's last test_pack). */
export interface StudioCheck {
  at: number
  by: 'you' | 'companion'
  ok: boolean
  /** What keeps the draft from working: validation problems, then compile problems ("src/App.tsx:12: …"). */
  problems: string[]
  permissions: PackPermissionLine[]
  panels: Array<{ panel: string; ok: boolean; errors: string[] }>
  playtest: { app: string; ok: boolean; errors: string[]; frames: { average: number; p95: number; count: number } | null; state: unknown } | null
  results: Array<{ tool: string; ok: boolean; result?: string | null; error?: string }>
  /** The frames, as JPEG data URLs, with their labels. */
  images: Array<{ label: string; src: string }>
  log: string[]
  /** The run its pictures are kept under (StudioRun), or null when it took none. */
  run: string | null
  /** What the design check found in the rendered app and panels and the draft's own CSS: what, where and the fix (a hint is a nudge, not a problem). */
  design: DesignFinding[]
}

/** A check's pictures as they are kept beside the draft (docs/studio.md › Checks): the chat's playtest card shows them. */
export interface StudioRun {
  run: string
  at: number
  by: 'you' | 'companion'
  ok: boolean
  /** The app it played, by name; null when it only drew worlds. */
  app: string | null
  /** The app's frames first, then any world stills. */
  frames: Array<{ label: string; src: string }>
}

/** A run's id: when it ran, and six hex digits. */
export const STUDIO_RUN_PATTERN = /^\d{1,16}-[0-9a-f]{6}$/

/** A draft as the Studio bar shows it. */
export interface StudioDraftView {
  id: string
  name: string
  version: string | null
  description: string | null
  problems: string[]
  /** The draft runs in the Studio (it has a valid version to run). */
  running: boolean
  /** It has an app or a panel to show beside the chat. */
  showable: boolean
  /** The chat that builds it, or null when none is known. */
  chatId: string | null
  /** An installed version of it exists (installing replaces it). */
  installed: boolean
  updatedAt: number
  changes: number
  lastCheck: StudioCheck | null
  /** What it connects to (docs/studio.md › Connections): its connections, those it needs that aren't set, and its network hosts. */
  connects: { connections: number; missing: number; hosts: number }
}

/** What the Studio holds to: the last changes it keeps, the files it shows. */
export const STUDIO_LIMITS = {
  /** Changes kept per draft. */
  changes: 50,
  /** A text file up to this size opens for editing by hand. */
  editBytes: 1024 * 1024,
  /** A picture up to this size shows in the Files sheet. */
  previewBytes: 4 * 1024 * 1024,
  /** Each version of a file shown in a diff. */
  diffBytes: 512 * 1024,
  /** How long the draft must stay unchanged before it reloads: a companion's writes come in bursts. */
  reloadMs: 800,
  /** The same after the person's own change (Save, going back): they are waiting to see it. */
  handReloadMs: 250,
  /** Checks whose pictures are kept per draft. */
  runs: 12,
} as const

export interface StudioServices {
  studio: {
    /** The draft a chat builds, or null. */
    forChat(chatId: string): StudioDraftView | null
    view(id: string): StudioDraftView
    /** Runs the draft and shows it beside its chat: its tab (null when it has nothing to show) and the chat it holds (null with AI off and no chat of its own). */
    open(id: string): { tabId: string | null; chatId: string | null }
    files(id: string): StudioFileEntry[]
    readFile(id: string, path: string): StudioFile
    /** An edit by hand: a change in the history, by "You". */
    writeFile(id: string, path: string, text: string): void
    /** New file: an empty file by hand, refused when the draft already has one there. */
    newFile(id: string, path: string): void
    /** Asks for files (pictures, sound, fonts…) and copies them into the draft, under `folder`; the paths they got. */
    addFiles(id: string, folder: string): Promise<string[]>
    deleteFile(id: string, path: string): void
    moveFile(id: string, from: string, to: string): void
    changes(id: string): StudioChangeSummary[]
    diff(id: string, seq: number): StudioFileDiff[]
    /** Restores the draft to how it was before a change; that is a change too. */
    goBack(id: string, seq: number): void
    /** Runs the checks (validation, panels, a short playtest of the first app). */
    check(id: string): Promise<StudioCheck>
    /** A check's pictures, or null once they are gone (pruned, or the draft deleted). */
    frames(id: string, run: string): StudioRun | null
    /** The app's last picture: the last frame of the newest check that played it, as a data URL; null without one. */
    still(id: string): string | null
    /** Copies a folder the person picks into a new draft; its id, or null when cancelled. */
    importFolder(): Promise<string | null>
  }
}

/** A draft changed (its files, its checks, whether it runs): the Studio reads it again. */
export type StudioEvent = { type: 'studio'; draftId: string }
