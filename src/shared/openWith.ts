/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Open with (PK-19) as the chrome sees it: the places a file can open in, the
// browser's own and every running pack's, asked for by the file's surface.

/** The file a surface has: a finished download, or what an open file viewer shows. */
export type OpenWithSubject = { kind: 'download'; id: string } | { kind: 'viewer'; token: string } | { kind: 'library'; id: string }

export interface OpenWithTargetView {
  id: string
  title: string
  /** The pack that offers it, or null for the browser's own. */
  owner: string | null
  /** A data URL, or null. */
  icon: string | null
}

export interface OpenWithServices {
  openWith: {
    /** Where the subject can open; empty when nothing takes it (or it isn't a finished file). */
    targets(subject: OpenWithSubject): OpenWithTargetView[]
    /** Opens it there, in the asking window. Throws with a message in the person's words. */
    open(subject: OpenWithSubject, targetId: string): Promise<void>
  }
}
