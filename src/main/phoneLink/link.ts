/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The phone link on this computer (the link protocol document): who this
// computer is, its certificate, the paired phones, the pairing window, the
// server and Bonjour, and the signed-in connections (one per phone; a newer
// one replaces the older with 4003). The server runs only while a phone is
// paired or pairing is open. What each family does with Atelier's own tabs,
// chats, questions, engines, tasks, apps and details is the families'
// business (families.ts); this file only routes. No Electron here, so the
// whole handshake is tested over real sockets with stand-in families.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { isPrivateAddress, lanAddressRank } from '@shared/localServer'
import { qrDataUrl } from '@shared/qr'
import { DEFAULT_PHONE_SWITCHES, type PairedPhoneView, type PhoneLinkStatus, type PhoneSwitchName, type PhoneSwitches, type PhoneTaskView } from '@shared/phoneLink'
import { Bonjour } from './bonjour'
import { linkCertificate, type LinkCertificate } from './cert'
import { PairingWindow, type PairingDeps } from './pairing'
import { CLOSE, LINK_DEFAULT_PORT, LinkError, b64, isDeviceId, pairingLink } from './protocol'
import { PhoneRegistry, type PairedPhone, type SecretBox } from './registry'
import { LinkServer, sendJson } from './server'
import { LinkSession } from './session'

/** What the families do with what phones ask and say (families.ts in the app, stand-ins in tests). */
export interface LinkFamilies {
  answer(session: LinkSession, t: string, b: Record<string, unknown>): Promise<Record<string, unknown> | void>
  heard(session: LinkSession, t: string, b: Record<string, unknown>): void
  connected(session: LinkSession): void
  disconnected(session: LinkSession): void
  /** An engines request from a paired phone whose token checked out. */
  engines(req: IncomingMessage, res: ServerResponse, route: string, phone: PairedPhone): Promise<void>
  /** Whether this computer can offer engines at all right now. */
  enginesOn(): boolean
  tasks(): PhoneTaskView[]
  /** The approvals (their ids in the chat) a connected phone was asked too. */
  askedOnPhone(): string[]
  /** A phone was unpaired (from here or from it): forget what was kept for it. */
  forgotten?(phoneId: string): void
}

export interface PhoneLinkDeps {
  /** userData/phone-link: the certificate, the paired phones, who this computer is. */
  dir: string
  box: SecretBox
  computerName(): string
  platform: string
  appVersion: string
  families: LinkFamilies
  /** Something the Settings page shows changed. */
  changed(): void
  log(level: 'info' | 'warn', message: string): void
  /** This computer's LAN addresses, best first (tests pass their own). */
  lanAddresses?(): string[]
  /** Tests: Bonjour off, a fixed port, a fixed code. */
  bonjour?: boolean
  port?: number
  pairing?: PairingDeps
  certificate?(): Promise<LinkCertificate>
}

/** This computer's private IPv4 addresses, home networks first (not link-local). */
export function lanAddresses(): string[] {
  const out = new Set<string>()
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal && isPrivateAddress(a.address) && !a.address.startsWith('169.254.')) out.add(a.address)
  }
  return [...out].sort((a, b) => lanAddressRank(a) - lanAddressRank(b))
}

/** The families a computer takes part in, for one phone: those its switches leave on. */
export function capsFor(switches: PhoneSwitches): string[] {
  const caps: string[] = []
  if (switches.tabs) caps.push('tabs')
  if (switches.companion) caps.push('companion')
  if (switches.approvals) caps.push('approvals')
  if (switches.engines) caps.push('engines')
  if (switches.tasks) caps.push('tasks')
  if (switches.apps) caps.push('apps')
  if (switches.details !== 'never') caps.push('details')
  return caps
}

interface KeptState {
  id: string
  port: number | null
}

export class PhoneLink {
  readonly #deps: PhoneLinkDeps
  readonly #window: PairingWindow
  readonly #registry: PhoneRegistry
  readonly #bonjour: Bonjour
  readonly #sessions = new Set<LinkSession>()
  readonly #state: KeptState
  #cert: LinkCertificate | null = null
  #server: LinkServer | null = null
  #starting: Promise<void> | null = null
  #error: string | null = null
  #closeTimer: ReturnType<typeof setTimeout> | null = null
  #disposed = false

  constructor(deps: PhoneLinkDeps) {
    this.#deps = deps
    mkdirSync(deps.dir, { recursive: true })
    this.#state = this.#readState()
    this.#window = new PairingWindow(deps.pairing)
    this.#window.onChange(() => {
      this.#armWindowTimer()
      this.#deps.changed()
    })
    this.#registry = new PhoneRegistry(join(deps.dir, 'phones.bin'), deps.box)
    this.#bonjour = new Bonjour((m) => deps.log('warn', m))
  }

  get computerId(): string {
    return this.#state.id
  }

  get registry(): PhoneRegistry {
    return this.#registry
  }

  /** Starts the server when there is a phone to wait for. */
  async start(): Promise<void> {
    await this.#sync()
  }

  // ---- what Settings does ----

  async openPairing(): Promise<void> {
    this.#window.openWindow()
    await this.#sync()
    if (this.#error) throw new Error(this.#error)
  }

  closePairing(): void {
    this.#window.close()
    void this.#sync()
  }

  async unpair(phoneId: string): Promise<void> {
    for (const session of this.#sessions) {
      if (session.device?.id !== phoneId || !session.signedIn) continue
      await session.request('unpair', {}, 3_000).catch(() => undefined)
      session.close(CLOSE.unpaired, 'Unpaired.')
    }
    this.#forget(phoneId)
  }

  setSwitch(phoneId: string, name: PhoneSwitchName, value: boolean | PhoneSwitches['details']): void {
    const phone = this.#registry.get(phoneId)
    if (!phone) throw new Error('That phone is no longer paired.')
    const switches = { ...phone.switches }
    if (name === 'details') {
      if (value !== 'ask' && value !== 'always' && value !== 'never') throw new Error('Choose ask, always or never.')
      switches.details = value
    } else {
      if (typeof value !== 'boolean') throw new Error('A switch is on or off.')
      switches[name] = value
    }
    this.#registry.update(phoneId, { switches })
    this.#deps.changed()
  }

  status(): PhoneLinkStatus {
    const shown = this.#window.shown
    const address = this.#address()
    const port = this.#server?.port ?? null
    const name = this.#name()
    const qrText = shown && address && port && this.#cert ? pairingLink({ host: address, port, fingerprint: this.#cert.fingerprint, secret: shown.secret, computerId: this.#state.id, name }) : null
    return {
      running: this.#server !== null,
      computer: { id: this.#state.id, name },
      address,
      port,
      fingerprint: this.#cert ? b64(this.#cert.fingerprint) : null,
      bonjour: this.#bonjour.state,
      persistent: this.#registry.persistent,
      pairing: shown && port ? { code: shown.code, qrText, qr: qrText ? qrDataUrl(qrText) : null, address: address ? `${address}:${port}` : null, until: shown.until, failures: shown.failures } : null,
      phones: this.#registry.list().map((p) => this.#view(p)),
      tasks: this.#deps.families.tasks(),
      askedOnPhone: this.#deps.families.askedOnPhone(),
      error: this.#error,
    }
  }

  // ---- what the families use ----

  /** Signed-in connections. */
  sessions(): LinkSession[] {
    return [...this.#sessions].filter((s) => s.signedIn)
  }

  sessionFor(phoneId: string): LinkSession | undefined {
    return this.sessions().find((s) => s.device?.id === phoneId)
  }

  /** An event to every signed-in phone that `want` lets through (its switches, usually). */
  broadcast(t: string, b: Record<string, unknown>, want: (phone: PairedPhone) => boolean = () => true): void {
    for (const session of this.sessions()) {
      const phone = session.phone
      if (phone && want(phone)) session.event(t, b)
    }
  }

  // ---- inside ----

  #name(): string {
    try {
      return this.#deps.computerName().trim().slice(0, 60) || 'Computer'
    } catch {
      return 'Computer'
    }
  }

  #address(): string | null {
    try {
      return (this.#deps.lanAddresses ?? lanAddresses)()[0] ?? null
    } catch {
      return null
    }
  }

  #view(p: PairedPhone): PairedPhoneView {
    const session = this.sessionFor(p.id)
    return { id: p.id, name: p.name, pairedAt: p.pairedAt, lastSeen: session ? Date.now() : p.lastSeen, connected: session !== undefined, address: session?.remote ?? p.address, switches: { ...DEFAULT_PHONE_SWITCHES, ...p.switches } }
  }

  #wanted(): boolean {
    return !this.#disposed && (this.#registry.size > 0 || this.#registry.holding || this.#window.open)
  }

  /** Starts or stops the server and Bonjour to match what there is to wait for. */
  async #sync(): Promise<void> {
    if (this.#starting) await this.#starting.catch(() => undefined)
    if (this.#wanted() && !this.#server) {
      this.#starting = this.#startServer()
      try {
        await this.#starting
      } finally {
        this.#starting = null
      }
    } else if (!this.#wanted() && this.#server) {
      await this.#stopServer()
    }
    this.#advertise()
    this.#deps.changed()
  }

  async #startServer(): Promise<void> {
    try {
      this.#cert ??= await (this.#deps.certificate ?? (() => linkCertificate(this.#deps.dir)))()
      const server = new LinkServer({
        tls: this.#cert,
        port: this.#deps.port ?? this.#state.port ?? LINK_DEFAULT_PORT,
        hostNames: () => ['127.0.0.1', 'localhost', '[::1]', ...(this.#deps.lanAddresses ?? lanAddresses)()],
        socket: (ws, addresses) => this.#accept(ws, addresses),
        engines: (req, res, route) => this.#engines(req, res, route),
        sockets: () => this.#sessions.size,
      })
      const port = await server.start()
      this.#server = server
      this.#error = null
      if (this.#state.port !== port && this.#deps.port === undefined) {
        this.#state.port = port
        this.#writeState()
      }
      this.#deps.log('info', `The phone link listens on port ${port}`)
    } catch (err) {
      this.#error = err instanceof Error ? err.message : String(err)
      this.#deps.log('warn', `The phone link couldn’t start: ${this.#error}`)
    }
  }

  async #stopServer(): Promise<void> {
    const server = this.#server
    this.#server = null
    for (const session of this.#sessions) session.close(CLOSE.away, 'Going away.')
    await server?.stop()
  }

  #advertise(): void {
    if (this.#deps.bonjour === false) return
    const port = this.#server?.port
    if (port && this.#wanted()) this.#bonjour.start({ name: this.#name(), port, id: this.#state.id })
    else this.#bonjour.stop()
  }

  #armWindowTimer(): void {
    if (this.#closeTimer) clearTimeout(this.#closeTimer)
    this.#closeTimer = null
    const shown = this.#window.shown
    if (!shown) {
      // After the reply that closed it has gone out.
      setTimeout(() => void this.#sync(), 0).unref?.()
      return
    }
    // The window closes by itself at its end; reading it then notices.
    this.#closeTimer = setTimeout(() => void this.#window.open, Math.max(0, shown.until - Date.now()) + 50)
    this.#closeTimer.unref?.()
  }

  #accept(ws: import('ws').WebSocket, addresses: { remote: string; local: string }): void {
    if (!this.#cert) return void ws.terminate()
    const session = new LinkSession(ws, addresses, {
      computer: () => ({ id: this.#state.id, name: this.#name(), platform: this.#deps.platform, app: this.#deps.appVersion }),
      fingerprint: this.#cert.fingerprint,
      window: this.#window,
      registry: this.#registry,
      caps: (phoneId) => capsFor(this.#registry.get(phoneId)?.switches ?? DEFAULT_PHONE_SWITCHES),
      answer: (s, t, b) => this.#answer(s, t, b),
      heard: (s, t, b) => this.#deps.families.heard(s, t, b),
      signedIn: (s) => this.#signedIn(s),
      paired: () => this.#deps.changed(),
      closed: (s) => this.#closed(s),
      log: (m) => this.#deps.log('info', m),
    })
    this.#sessions.add(session)
  }

  async #answer(session: LinkSession, t: string, b: Record<string, unknown>): Promise<Record<string, unknown> | void> {
    if (t === 'unpair') {
      const id = session.device?.id
      // The reply goes out first, then the pairing is forgotten and the socket closed.
      setTimeout(() => {
        if (id) this.#forget(id)
        session.close(CLOSE.unpaired, 'Unpaired.')
      }, 50).unref?.()
      return {}
    }
    return this.#deps.families.answer(session, t, b)
  }

  #signedIn(session: LinkSession): void {
    const id = session.device?.id
    for (const other of this.#sessions) if (other !== session && other.signedIn && other.device?.id === id) other.close(CLOSE.replaced, 'Replaced by a newer connection.')
    this.#deps.log('info', `${session.device?.name ?? 'A phone'} signed in from ${session.remote}`)
    this.#deps.families.connected(session)
    this.#deps.changed()
    // A phone paired by typing a code is kept from now on: the server stays up for it.
    void this.#sync()
  }

  #closed(session: LinkSession): void {
    this.#sessions.delete(session)
    if (!session.signedIn) return
    const id = session.device?.id
    if (id) this.#registry.update(id, { lastSeen: Date.now() })
    this.#deps.families.disconnected(session)
    this.#deps.changed()
  }

  #forget(phoneId: string): void {
    if (!isDeviceId(phoneId)) return
    this.#registry.remove(phoneId)
    this.#deps.families.forgotten?.(phoneId)
    this.#deps.log('info', 'A phone was unpaired.')
    void this.#sync()
  }

  /** The borrowed engines: the phone's own bearer token, engines on for it, then the families answer. */
  async #engines(req: IncomingMessage, res: ServerResponse, route: string): Promise<void> {
    const header = req.headers.authorization ?? ''
    const token = /^Bearer\s+([A-Za-z0-9_-]{16,128})\s*$/.exec(header)?.[1]
    const phone = token ? this.#registry.byToken(token) : undefined
    if (!phone || !phone.switches.engines || !this.#deps.families.enginesOn()) return sendJson(res, 401, { error: { message: 'Not a paired phone with engines on.', type: 'invalid_request_error' } })
    try {
      await this.#deps.families.engines(req, res, route, phone)
    } catch (err) {
      const message = err instanceof LinkError || err instanceof Error ? err.message : 'The engine couldn’t answer.'
      if (!res.headersSent) sendJson(res, 502, { error: { message, type: 'server_error' } })
      else res.end()
    }
  }

  #readState(): KeptState {
    const file = join(this.#deps.dir, 'state.json')
    try {
      if (existsSync(file)) {
        const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<KeptState>
        if (isDeviceId(raw.id)) return { id: raw.id, port: Number.isInteger(raw.port) && (raw.port as number) > 1024 && (raw.port as number) < 65_536 ? (raw.port as number) : null }
      }
    } catch {
      // A broken file starts over (phones pair again: the id changed).
    }
    const state = { id: randomBytes(8).toString('hex'), port: null }
    writeFileSync(file, JSON.stringify(state))
    return state
  }

  #writeState(): void {
    try {
      writeFileSync(join(this.#deps.dir, 'state.json'), JSON.stringify(this.#state))
    } catch {
      // The port is a convenience.
    }
  }

  async dispose(): Promise<void> {
    this.#disposed = true
    if (this.#closeTimer) clearTimeout(this.#closeTimer)
    this.#bonjour.stop()
    await this.#stopServer()
  }
}
