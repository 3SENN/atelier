/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// What the person typed in the Studio's Files and hasn't saved yet (docs/studio.md
// › Files), by draft and file. It lives here rather than in the file's view, so
// picking another file, another section or closing the sheet never loses it:
// the file opens again with the edit, marked Not saved, until Save or Discard.

/** An edit by hand: the text typed, and the version of the file it started from. */
export interface UnsavedEdit {
  base: string
  text: string
}

const edits = new Map<string, UnsavedEdit>()
const listeners = new Set<() => void>()
let version = 0

const keyOf = (draftId: string, path: string): string => `${draftId}\u0000${path}`

function changed(): void {
  version++
  for (const listener of [...listeners]) listener()
}

/** The unsaved edit of a file, or null. */
export function unsavedEdit(draftId: string, path: string): UnsavedEdit | null {
  return edits.get(keyOf(draftId, path)) ?? null
}

/** Keeps a file's edit, or forgets it (null: saved, discarded, or typed back to how it was). */
export function setUnsavedEdit(draftId: string, path: string, edit: UnsavedEdit | null): void {
  const key = keyOf(draftId, path)
  if (edit === null || edit.text === edit.base) {
    if (!edits.delete(key)) return
  } else {
    const kept = edits.get(key)
    if (kept && kept.base === edit.base && kept.text === edit.text) return
    edits.set(key, { base: edit.base, text: edit.text })
  }
  changed()
}

/** A file renamed or moved in the Studio takes its edit with it. */
export function moveUnsavedEdit(draftId: string, from: string, to: string): void {
  const edit = edits.get(keyOf(draftId, from))
  if (!edit) return
  edits.delete(keyOf(draftId, from))
  edits.set(keyOf(draftId, to), edit)
  changed()
}

/** Forgets every unsaved edit of a draft (it moved to a folder, where they can't be saved). */
export function forgetUnsavedEdits(draftId: string): void {
  const prefix = `${draftId}\u0000`
  let gone = false
  for (const key of [...edits.keys()]) if (key.startsWith(prefix)) gone = edits.delete(key) || gone
  if (gone) changed()
}

/** The files of a draft with an unsaved edit, sorted. */
export function unsavedPaths(draftId: string): string[] {
  const prefix = `${draftId}\u0000`
  return [...edits.keys()]
    .filter((k) => k.startsWith(prefix))
    .map((k) => k.slice(prefix.length))
    .sort()
}

/** For useSyncExternalStore: hear of every change, and a number that changes with them. */
export function subscribeUnsaved(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function unsavedVersion(): number {
  return version
}
