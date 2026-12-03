/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import { mediaTypeOf } from '@shared/fileKinds'
import type { ClientToolContext } from '../agent/tools/registry'
import { downloadManager } from '../downloads'
import type { AppContext } from '../features/types'
import { openWithTargetId, openWithTargets, type OpenWithFile } from '../openWith'
import { sharedFolderFile } from '../workspace/tools'
import type { OutboxFile } from './fileRefs'
import type { FileHandoff } from './runtime'

// The companion's side of files through apps (PK-22). The companion names a
// file it can already reach, and only those:
//   download:<id or file name>   a finished download (browser_state gives its id)
//   library:<id or file name>    a Library file (search_everything gives its id;
//                                every file a pack hands back comes as one)
//   folder:<folder>/<path>       a file in a folder shared with this chat
//   attachment:<file name>       a file the person attached to this chat
// What an app hands back is saved to the Library for this chat, with the
// usual card in the chat, and reported as a library: ref the companion can pass
// on (merge PDFs, then open the result in PDF tools).

/** The refs the companion may use, for tool descriptions. */
export const COMPANION_FILE_REFS = 'download:<id or file name> (a finished download), library:<id or file name> (a Library file, such as one an app handed back), folder:<folder id or name>/<path> (a file in a folder shared with this chat), attachment:<file name> (a file the user attached to this chat)'

const fileAt = (path: string, name?: string): OpenWithFile => {
  if (!existsSync(path)) throw new Error('That file isn’t there any more.')
  // A folder (folder:Docs/ or a subfolder) is not a file to hand over.
  if (!statSync(path).isFile()) throw new Error(`${name ?? basename(path)} is a folder, not a file.`)
  const shown = name ?? basename(path)
  return { name: shown, type: mediaTypeOf(shown) === 'application/octet-stream' ? '' : mediaTypeOf(shown), size: statSync(path).size, path }
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

/** One of the companion's refs as a file; throws in words the model can act on. */
export function companionFile(app: AppContext, ctx: Pick<ClientToolContext, 'chatId' | 'companionId'>, ref: string): OpenWithFile {
  const at = ref.indexOf(':')
  const kind = at > 0 ? ref.slice(0, at) : ''
  const rest = at > 0 ? ref.slice(at + 1).trim() : ''
  if (!rest) throw new Error(`"${ref}" isn’t a file ref. Use ${COMPANION_FILE_REFS}.`)
  switch (kind) {
    case 'download': {
      // A private window's downloads are no file of the companion's (SH-32b): chats that can hand files to apps are never private.
      const all = (downloadManager()?.list() ?? []).filter((x) => !x.private)
      // The list is newest first: by name, the latest finished download of it, else the latest (to say it hasn't finished).
      const d = all.find((x) => x.id === rest) ?? all.find((x) => same(x.filename, rest) && x.state === 'completed') ?? all.find((x) => same(x.filename, rest))
      if (!d) throw new Error(`There is no download "${rest}".`)
      if (d.state !== 'completed') throw new Error(`The download "${d.filename}" hasn’t finished.`)
      const file = fileAt(d.path, d.filename)
      return d.mime && d.mime !== 'application/octet-stream' ? { ...file, type: d.mime } : file
    }
    case 'library': {
      const lib = app.content.libraryFiles
      // By name: the newest ready file of that name in this chat (the list is newest first).
      const byId = lib.get(rest)
      const found = (byId?.state === 'ready' ? byId : null) ?? lib.listByChat(ctx.chatId).find((f) => f.state === 'ready' && same(f.name, rest)) ?? null
      if (!found || found.state !== 'ready') throw new Error(`There is no Library file "${rest}" ready to use.`)
      return { ...fileAt(lib.pathOf(found.id), found.name), type: found.mediaType }
    }
    case 'folder': {
      const slash = rest.indexOf('/')
      if (slash <= 0) throw new Error('A folder ref is folder:<folder id or name>/<path inside it>.')
      return fileAt(sharedFolderFile(ctx, rest.slice(0, slash), rest.slice(slash + 1)))
    }
    case 'attachment': {
      const entries = app.content.chatFiles.list(ctx.chatId, 'attachments').filter((e) => e.kind === 'file')
      const entry = entries.find((e) => same(e.name, rest) || e.path === `attachments/${rest}`)
      if (!entry) throw new Error(`Nothing called "${rest}" is attached to this chat.`)
      const id = entry.path.split('/')[1] ?? ''
      const path = app.content.chatFiles.physicalPath(ctx.chatId, entry.path) ?? app.content.attachments.file(ctx.chatId, id)?.originalPath ?? null
      if (!path) throw new Error(`"${entry.name}" can’t be handed to an app.`)
      return { ...fileAt(path, entry.name), type: entry.mediaType }
    }
    default:
      throw new Error(`"${ref}" isn’t a file ref. Use ${COMPANION_FILE_REFS}.`)
  }
}

/** Files between the companion and an app: its refs in, the app's outputs saved to the Library with a card in the chat. */
export function companionHandoff(app: AppContext, ctx: Pick<ClientToolContext, 'chatId' | 'companionId' | 'emit' | 'turnId'>): FileHandoff {
  return {
    resolve: async (ref) => companionFile(app, ctx, ref),
    deliver: async (file: OutboxFile) => {
      const saved = app.content.libraryFiles.addGenerated({ chatId: ctx.chatId, companionId: ctx.companionId, name: file.name, mediaType: file.type || mediaTypeOf(file.name), bytes: Buffer.from(file.bytes) })
      // In the reply that made it, as files a reply tool saves are.
      ctx.emit({ type: 'file-produced', turnId: ctx.turnId ?? randomUUID(), file: saved })
      return { file: saved.name, ref: `library:${saved.id}`, size: saved.size, type: saved.mediaType, note: 'Saved to the user’s Library › Files; a card in the chat opens it.' }
    },
  }
}

/**
 * open_in_app: one of the companion's files in front of the person, in an app
 * that takes it (PK-22 with PK-19). Without a name, the one app from a pack that
 * takes it (else the browser's viewer); with several, the list to choose from.
 */
export async function openForCompanion(app: AppContext, ctx: Pick<ClientToolContext, 'chatId' | 'companionId'>, ref: string, appName: string | undefined): Promise<string> {
  const file = companionFile(app, ctx, ref)
  const targets = openWithTargets([file])
  if (targets.length === 0) {
    // A featured pack that would take it is one click away for the user (or one command-bar entry).
    const featured = (app.featuredFor?.(file) ?? []).join(', ')
    throw new Error(featured ? `No installed app takes ${file.name}, but ${featured} would: suggest the user adds it (Packs › Browse › Featured, or Open ${featured} in the command bar).` : `No app takes ${file.type || 'this kind of'} files.`)
  }
  let target = appName ? (targets.find((t) => same(t.title, appName) || t.id === appName) ?? targets.find((t) => t.title.toLowerCase().includes(appName.trim().toLowerCase()))) : undefined
  if (appName && !target) throw new Error(`${appName} doesn’t take ${file.name}. These do: ${targets.map((t) => t.title).join(', ')}.`)
  if (!target) {
    const fromPacks = targets.filter((t) => t.owner !== null)
    target = fromPacks.length === 1 ? fromPacks[0] : fromPacks.length === 0 ? targets[0] : undefined
  }
  if (!target) return `More than one app takes ${file.name}: ${targets.map((t) => t.title).join(', ')}. Ask the user which, then call open_in_app with app.`
  // A private window keeps nothing, and apps don't open there: the focused window only when it isn't one.
  const focused = app.windows.focused()
  const win = (focused && focused.kind !== 'private' ? focused : null) ?? app.windows.all().find((w) => w.kind !== 'private') ?? null
  if (!win) throw new Error('Open a normal (not private) window first: apps don’t open in private windows.')
  if (!(await openWithTargetId(target.id, [file], win))) throw new Error(`${target.title} isn’t available any more.`)
  return `Opened ${file.name} in ${target.title}, in front of the user.`
}
