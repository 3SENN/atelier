/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Apps' servers on the Wi-Fi, for whoever wants to know (the phone link tells
// paired phones, which open the app's phone page without scanning its code).
// localServers.ts says when one starts and stops; nothing here is about who
// listens.
import { EventEmitter } from 'node:events'

/** An app's server on the Wi-Fi: its phone page's address and its certificate's SHA-256 (base64url). */
export interface LanServer {
  id: string
  name: string
  url: string
  fingerprint: string
}

const servers = new Map<string, LanServer>()
const events = new EventEmitter<{ started: [LanServer]; stopped: [string] }>()

export function announceLanServer(server: LanServer): void {
  servers.set(server.id, server)
  events.emit('started', server)
}

export function withdrawLanServer(id: string): void {
  if (!servers.delete(id)) return
  events.emit('stopped', id)
}

export function lanServers(): LanServer[] {
  return [...servers.values()]
}

/** Follows starts and stops; returns the unsubscribe. */
export function watchLanServers(started: (server: LanServer) => void, stopped: (id: string) => void): () => void {
  events.on('started', started)
  events.on('stopped', stopped)
  return () => {
    events.off('started', started)
    events.off('stopped', stopped)
  }
}
