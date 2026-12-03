/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { acceptsFile } from '@shared/packs'
import type { WindowContext } from './features/types'

// Open with (PK-19): one registry of the places a file can open in, filled by
// Atelier's own features and by packs alike (contributes.openWith). Every
// surface that has a file asks it: downloads, the file viewer and Files, and
// the image menu on a page. A pack's app and a built-in viewer show up in the
// same list, in the same words, because they register the same way.

/** A file on its way to an app: on this computer, or bytes in memory (an image from a page). */
export interface OpenWithFile {
  name: string
  /** Its media type; '' when nobody knows. */
  type: string
  size: number
  path?: string
  bytes?: Uint8Array
}

export interface OpenWithTarget {
  /** Unique: 'pack:<packId>/<openWithId>' for packs, '<feature>:<id>' for Atelier's own. */
  id: string
  /** What the menu says: the app's name, or the pack's title for it. */
  title: string
  /** Who offers it, shown beside the title where there's room: a pack's name, or null for the browser's own. */
  owner: string | null
  /** An icon as a data URL, or null. */
  icon: string | null
  accept: readonly string[]
  /** Opens only files on this computer (not an image straight from a page). */
  local?: boolean
  /** Opens the files; throws with a message in the person's words when it can't. */
  open(files: OpenWithFile[], win: WindowContext | null): Promise<void> | void
}

const targets = new Map<string, OpenWithTarget>()

/** Adds a place files can open in; returns the function that takes it away again. */
export function registerOpenWith(target: OpenWithTarget): () => void {
  targets.set(target.id, target)
  return () => {
    if (targets.get(target.id) === target) targets.delete(target.id)
  }
}

/** The places every one of these files can open in, Atelier's own first, then by title. */
export function openWithTargets(files: ReadonlyArray<{ name: string; type: string }>): OpenWithTarget[] {
  if (files.length === 0) return []
  return [...targets.values()]
    .filter((t) => files.every((f) => acceptsFile(t.accept, f.name, f.type)))
    .sort((a, b) => (a.owner === null) !== (b.owner === null) ? (a.owner === null ? -1 : 1) : a.title.localeCompare(b.title))
}

export function openWithTarget(id: string): OpenWithTarget | null {
  return targets.get(id) ?? null
}

/** Opens files in one target; false when it's gone (its pack was turned off meanwhile). */
export async function openWithTargetId(id: string, files: OpenWithFile[], win: WindowContext | null): Promise<boolean> {
  const target = targets.get(id)
  if (!target) return false
  await target.open(files, win)
  return true
}
