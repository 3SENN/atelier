/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Saying on the network that this computer takes phones (the link protocol ›
// Finding the computer): `_atelier-link._tcp` with TXT v, id and name, while
// the link's server runs. macOS has Bonjour's own `dns-sd`, which keeps the
// service registered for as long as it runs; Linux uses Avahi's
// `avahi-publish-service` when it is installed. Elsewhere (Windows) phones
// connect by the address Settings shows, which the QR code carries too.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { LINK_SERVICE, LINK_VERSION } from './protocol'

export interface Advertisement {
  name: string
  port: number
  id: string
}

/** The command that registers the service here, or null where there is none. */
export function advertiseCommand(ad: Advertisement, platform: NodeJS.Platform = process.platform, exists: (path: string) => boolean = existsSync): { command: string; args: string[] } | null {
  const txt = [`v=${LINK_VERSION}`, `id=${ad.id}`, `name=${ad.name}`]
  if (platform === 'darwin') return { command: '/usr/bin/dns-sd', args: ['-R', ad.name, LINK_SERVICE, 'local', String(ad.port), ...txt] }
  if (platform === 'linux') {
    const avahi = ['/usr/bin/avahi-publish-service', '/usr/local/bin/avahi-publish-service'].find(exists)
    return avahi ? { command: avahi, args: [ad.name, LINK_SERVICE, String(ad.port), ...txt] } : null
  }
  return null
}

export class Bonjour {
  #child: ChildProcess | null = null
  #current: string | null = null
  #failed = false
  readonly #log: (message: string) => void

  constructor(log: (message: string) => void) {
    this.#log = log
  }

  get state(): 'on' | 'off' | 'unsupported' {
    if (this.#failed) return 'unsupported'
    return this.#child ? 'on' : advertiseCommand({ name: 'x', port: 1, id: 'x' }) ? 'off' : 'unsupported'
  }

  /** Advertises (or keeps advertising) this name and port; another name or port restarts it. */
  start(ad: Advertisement): void {
    const key = JSON.stringify(ad)
    if (this.#child && this.#current === key) return
    this.stop()
    const cmd = advertiseCommand(ad)
    if (!cmd) return
    try {
      const child = spawn(cmd.command, cmd.args, { stdio: 'ignore', detached: false })
      child.on('error', () => {
        this.#failed = true
        if (this.#child === child) this.#child = null
        this.#log('Bonjour isn’t available here; phones connect by address.')
      })
      child.on('exit', () => {
        if (this.#child === child) this.#child = null
      })
      this.#child = child
      this.#current = key
    } catch {
      this.#failed = true
    }
  }

  stop(): void {
    this.#child?.kill()
    this.#child = null
    this.#current = null
  }
}
