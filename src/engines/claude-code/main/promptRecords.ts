/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { writeAtomic } from '../../../../src/main/settings'
import { readJson } from '../../../../src/main/stores'

// Which system prompt each chat's Claude Code session recorded. Claude Code
// (2.1.337, `--system-prompt-snapshot`, on by default) records the prompt at
// a conversation's first request, --append-system-prompt included, and sends
// that record on every later request and resume, even when a later launch
// appends other text, until the conversation is compacted. Atelier's engine
// note changes with a chat's launch (Creator mode joining, a project folder
// linked, project settings), so the engine keeps a fingerprint of the prompt
// each session recorded: a resume with the same prompt keeps the record (and
// the prompt cache it allows); any other resumes with the snapshot off, which
// renders the current prompt on every request and never records. Checked by
// hand against 2.1.337: on, a resumed session answered from its first note;
// off, from the new one; on again afterwards, from the first note.

/** One chat's record: the session that recorded its prompt, and the fingerprint of that prompt. */
export interface PromptRecord {
  session: string
  key: string
  at: number
}

export interface PromptRecords {
  get(chatId: string): PromptRecord | null
  set(chatId: string, record: PromptRecord): void
  /** The chat went. */
  remove(chatId: string): void
}

/** The fingerprint of a launch's appended prompt (the chat's prompt and the engine note). */
export function promptKey(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 32)
}

/** Records kept in memory only (tests, and a build that runs no chats). */
export class MemoryPromptRecords implements PromptRecords {
  readonly #records = new Map<string, PromptRecord>()

  get(chatId: string): PromptRecord | null {
    return this.#records.get(chatId) ?? null
  }

  set(chatId: string, record: PromptRecord): void {
    this.#records.set(chatId, record)
  }

  remove(chatId: string): void {
    this.#records.delete(chatId)
  }
}

/** Most records kept: the newest, which are the chats still worth resuming. */
export const PROMPT_RECORDS_MAX = 4000

const recordSchema = z.object({ session: z.string().min(1).max(200), key: z.string().regex(/^[0-9a-f]{8,64}$/), at: z.number() }).strict()
const fileSchema = z.record(z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), recordSchema)

/**
 * Records kept in <data>/claude-code/prompts.json, so a chat resumed after a
 * restart still knows what its session recorded. A file that can't be read
 * means no records: every resume then renders its prompt fresh, which is
 * always right, only less cached.
 */
export class FilePromptRecords implements PromptRecords {
  readonly #file: string
  #records: Map<string, PromptRecord> | null = null

  constructor(file: string) {
    this.#file = file
  }

  #all(): Map<string, PromptRecord> {
    if (this.#records) return this.#records
    const parsed = fileSchema.safeParse(readJson(this.#file))
    this.#records = new Map(parsed.success ? Object.entries(parsed.data) : [])
    return this.#records
  }

  #save(): void {
    const all = this.#all()
    if (all.size > PROMPT_RECORDS_MAX) {
      const oldest = [...all].sort((a, b) => a[1].at - b[1].at).slice(0, all.size - PROMPT_RECORDS_MAX)
      for (const [chatId] of oldest) all.delete(chatId)
    }
    try {
      mkdirSync(dirname(this.#file), { recursive: true })
      writeAtomic(this.#file, `${JSON.stringify(Object.fromEntries(all))}\n`)
    } catch {
      // Lost records only mean fresh prompts on the next resumes.
    }
  }

  get(chatId: string): PromptRecord | null {
    return this.#all().get(chatId) ?? null
  }

  set(chatId: string, record: PromptRecord): void {
    const kept = this.#all().get(chatId)
    if (kept && kept.session === record.session && kept.key === record.key) return
    this.#all().set(chatId, record)
    this.#save()
  }

  remove(chatId: string): void {
    if (this.#all().delete(chatId)) this.#save()
  }
}
