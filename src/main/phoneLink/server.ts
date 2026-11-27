/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The phone link's server (the link protocol › The connection): HTTPS on
// every interface with the link's own certificate, the WebSocket at /link,
// and the borrowed engines under /engines/v1. Like an app's server
// (packs/localServer.ts), every request and socket must come from this
// computer or a private network and name one of this computer's own
// addresses with the link's port in its Host header; on top of that,
// anything with an Origin header is refused (the phone app is not a web
// page) and no CORS header is ever sent. No Electron here, so it is tested
// over real sockets.
import { createServer, type Server } from 'node:https'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import { hostAllowed, isPrivateAddress } from '@shared/localServer'
import { ENGINES_PATH, LINK_LIMITS, LINK_PATH } from './protocol'

/** The headers every answer gets. */
export const LINK_FIXED_HEADERS: Readonly<Record<string, string>> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
  'cache-control': 'no-store',
}

export interface LinkServerOptions {
  tls: { key: string; cert: string }
  /** The port to try first, then the next ten, then any. */
  port: number
  /** The names a Host header may carry, without the port. */
  hostNames(): readonly string[]
  /** A socket at /link passed the checks. */
  socket(ws: WebSocket, addresses: { remote: string; local: string }): void
  /** A request under /engines/v1 passed the checks; `route` is the rest of the path. */
  engines(req: IncomingMessage, res: ServerResponse, route: string): Promise<void>
  /** Sockets open right now, for the limit. */
  sockets(): number
}

export function sendJson(res: ServerResponse, status: number, value: unknown, extra: Record<string, string> = {}): void {
  if (res.headersSent) return void res.end()
  res.writeHead(status, { ...LINK_FIXED_HEADERS, 'content-type': 'application/json', ...extra })
  res.end(JSON.stringify(value))
}

export class LinkServer {
  readonly #opts: LinkServerOptions
  readonly #server: Server
  readonly #wss: WebSocketServer
  #port = 0

  constructor(opts: LinkServerOptions) {
    this.#opts = opts
    this.#server = createServer({ key: opts.tls.key, cert: opts.tls.cert, minVersion: 'TLSv1.2' }, (req, res) => void this.#handle(req, res).catch(() => res.destroy()))
    this.#server.headersTimeout = 10_000
    // A streamed engine answer can take a while; idle sockets still go.
    this.#server.requestTimeout = 0
    this.#server.keepAliveTimeout = 5_000
    this.#server.maxHeadersCount = 50
    this.#wss = new WebSocketServer({ noServer: true, maxPayload: LINK_LIMITS.frameBytes, perMessageDeflate: false, clientTracking: false })
    this.#server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => this.#upgrade(req, socket, head))
    this.#server.on('clientError', (_err, socket: Duplex) => socket.destroy())
    this.#server.on('tlsClientError', (_err, socket) => socket.destroy())
  }

  get port(): number {
    return this.#port
  }

  async start(): Promise<number> {
    const preferred = this.#opts.port
    const candidates = preferred > 0 ? [...Array.from({ length: 11 }, (_, i) => preferred + i).filter((p) => p <= 65_535), 0] : [0]
    let last: unknown = null
    for (const port of candidates) {
      try {
        this.#port = await this.#listen(port)
        return this.#port
      } catch (err) {
        last = err
        const code = (err as NodeJS.ErrnoException).code
        if (code !== 'EADDRINUSE' && code !== 'EACCES') throw err
      }
    }
    throw last instanceof Error ? last : new Error('No port was free.')
  }

  #listen(port: number): Promise<number> {
    return new Promise((resolve, reject) => {
      const onError = (err: Error): void => {
        this.#server.off('listening', onListening)
        reject(err)
      }
      const onListening = (): void => {
        this.#server.off('error', onError)
        resolve((this.#server.address() as AddressInfo).port)
      }
      this.#server.once('error', onError)
      this.#server.once('listening', onListening)
      this.#server.listen(port, '0.0.0.0')
    })
  }

  async stop(): Promise<void> {
    if (!this.#server.listening) return
    const closed = new Promise<void>((resolve) => this.#server.close(() => resolve()))
    this.#server.closeAllConnections()
    await closed
  }

  #checks(req: IncomingMessage, remote: string | undefined): 'peer' | 'host' | 'origin' | null {
    if (!remote || !isPrivateAddress(remote)) return 'peer'
    if (!hostAllowed(req.headers.host, this.#port, this.#opts.hostNames())) return 'host'
    if (req.headers.origin !== undefined) return 'origin'
    return null
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const failed = this.#checks(req, req.socket.remoteAddress)
    if (failed === 'peer') return void req.socket.destroy()
    if (failed) {
      res.writeHead(403, LINK_FIXED_HEADERS)
      return void res.end()
    }
    let pathname: string
    try {
      pathname = new URL(req.url ?? '/', 'https://link').pathname
    } catch {
      return sendJson(res, 400, { error: { message: 'Bad request.' } })
    }
    if (pathname.startsWith(`${ENGINES_PATH}/`)) return this.#opts.engines(req, res, pathname.slice(ENGINES_PATH.length))
    if (pathname === LINK_PATH) {
      res.writeHead(426, { ...LINK_FIXED_HEADERS, upgrade: 'websocket' })
      return void res.end()
    }
    res.writeHead(404, LINK_FIXED_HEADERS)
    res.end()
  }

  #upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const remote = (socket as Socket).remoteAddress
    const refuse = (status: number, text: string): void => {
      socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
      socket.destroy()
    }
    const failed = this.#checks(req, remote)
    if (failed === 'peer') return void socket.destroy()
    if (failed) return refuse(403, 'Forbidden')
    let pathname: string
    try {
      pathname = new URL(req.url ?? '/', 'https://link').pathname
    } catch {
      return refuse(400, 'Bad Request')
    }
    if (pathname !== LINK_PATH) return refuse(404, 'Not Found')
    if (this.#opts.sockets() >= LINK_LIMITS.sockets) return refuse(503, 'Service Unavailable')
    const local = (socket as Socket).localAddress ?? ''
    this.#wss.handleUpgrade(req, socket, head, (ws) => this.#opts.socket(ws, { remote: remote ?? '', local }))
  }
}
