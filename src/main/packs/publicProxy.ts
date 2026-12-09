/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The way out for pages atelier.render loads (render.ts): a SOCKS5 proxy on
// this computer that their session goes through for every connection (pages,
// scripts, images, sockets). With SOCKS5 the browser hands over the name and
// this proxy looks it up as the connection opens, so a name that points at
// this computer or the local network is refused right there, on every
// connection: a check made earlier can't be outrun by a name that changes its
// answer (DNS rebinding), not by the page and not by the pack.

import { createConnection, createServer, isIP, type Socket } from 'node:net'
import { publicHostProblem } from '@shared/packs'
import { isPublicAddress, publicLookup } from './siteFetch'

export interface PublicProxy {
  /** The port on 127.0.0.1, for `socks5://127.0.0.1:<port>`. */
  port: number
  close(): Promise<void>
}

export interface PublicProxyOptions {
  /** dns.lookup's shape; publicLookup (public addresses only) unless a test gives another. */
  lookup?: typeof publicLookup
  /** A connection refused because its name or address isn't public. */
  onRefused?(host: string): void
}

/** SOCKS5 reply codes this proxy answers with. */
export const SOCKS_REPLY = { ok: 0, failure: 1, notAllowed: 2, networkUnreachable: 3, hostUnreachable: 4, refused: 5, command: 7, addressType: 8 } as const

type Request = { host: string; port: number; length: number } | { error: number; length: number }

/** A CONNECT request at the start of `buf`, or null while more bytes are needed. */
export function parseSocksRequest(buf: Buffer): Request | null {
  if (buf.length < 5) return null
  if (buf[0] !== 5) return { error: SOCKS_REPLY.failure, length: buf.length }
  const type = buf[3]
  let host: string
  let at: number
  if (type === 1) {
    if (buf.length < 10) return null
    host = [...buf.subarray(4, 8)].join('.')
    at = 8
  } else if (type === 3) {
    const n = buf[4] ?? 0
    if (buf.length < 5 + n + 2) return null
    // A name may still be an address written out ("127.0.0.1", "[::1]"): brackets go, and the address is checked as one below.
    host = buf.subarray(5, 5 + n).toString('latin1').toLowerCase().replace(/^\[|\]$/g, '')
    at = 5 + n
  } else if (type === 4) {
    if (buf.length < 22) return null
    const words: string[] = []
    for (let i = 4; i < 20; i += 2) words.push(buf.readUInt16BE(i).toString(16))
    host = words.join(':')
    at = 20
  } else return { error: SOCKS_REPLY.addressType, length: buf.length }
  const port = buf.readUInt16BE(at)
  if (buf[1] !== 1) return { error: SOCKS_REPLY.command, length: at + 2 }
  return { host, port, length: at + 2 }
}

const reply = (code: number): Buffer => Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0])

function failureCode(err: NodeJS.ErrnoException): number {
  if (err.code === 'EPRIVATE') return SOCKS_REPLY.notAllowed
  if (err.code === 'ENOTFOUND' || err.code === 'EAI_AGAIN' || err.code === 'ETIMEDOUT' || err.code === 'EHOSTUNREACH') return SOCKS_REPLY.hostUnreachable
  if (err.code === 'ECONNREFUSED') return SOCKS_REPLY.refused
  if (err.code === 'ENETUNREACH') return SOCKS_REPLY.networkUnreachable
  return SOCKS_REPLY.failure
}

/** Starts the proxy on 127.0.0.1 (a free port): no sign-in, CONNECT only, public addresses only. */
export function startPublicProxy(options: PublicProxyOptions = {}): Promise<PublicProxy> {
  const lookup = options.lookup ?? publicLookup
  const open = new Set<Socket>()
  const track = (s: Socket): void => {
    open.add(s)
    s.on('close', () => open.delete(s))
  }

  const server = createServer((client) => {
    track(client)
    client.on('error', () => client.destroy())
    // The greeting and the request come quickly; a client that stalls there is dropped.
    client.setTimeout(20_000, () => client.destroy())
    let buf = Buffer.alloc(0)
    let stage: 'hello' | 'request' = 'hello'
    const finish = (code: number): void => {
      client.end(reply(code))
    }
    const onData = (chunk: Buffer): void => {
      buf = Buffer.concat([buf, chunk])
      if (buf.length > 1024) return void client.destroy()
      if (stage === 'hello') {
        if (buf.length < 2) return
        if (buf[0] !== 5) return void client.destroy()
        const n = buf[1] ?? 0
        if (buf.length < 2 + n) return
        const methods = buf.subarray(2, 2 + n)
        buf = buf.subarray(2 + n)
        if (!methods.includes(0)) return void client.end(Buffer.from([5, 0xff]))
        client.write(Buffer.from([5, 0]))
        stage = 'request'
      }
      const req = parseSocksRequest(buf)
      if (!req) return
      client.off('data', onData)
      client.pause()
      if ('error' in req) return finish(req.error)
      const rest = buf.subarray(req.length)
      // An address, however it was sent, decides by itself. A name must be a public site name (no
      // "localhost", no single label or number such as "2130706433" or "0x7f.1" that a lookup would turn
      // into an address), and is looked up as the connection opens.
      const literal = isIP(req.host) !== 0
      if (literal ? !isPublicAddress(req.host) : publicHostProblem(req.host) !== null) {
        options.onRefused?.(req.host)
        return finish(SOCKS_REPLY.notAllowed)
      }
      const upstream = createConnection({ host: req.host, port: req.port, ...(literal ? {} : { lookup: lookup as never }) })
      track(upstream)
      let connected = false
      upstream.on('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'EPRIVATE') options.onRefused?.(req.host)
        if (!connected && client.writable) finish(failureCode(err))
        else client.destroy()
      })
      upstream.once('connect', () => {
        connected = true
        client.setTimeout(0)
        client.write(reply(SOCKS_REPLY.ok))
        if (rest.length) upstream.write(rest)
        client.pipe(upstream)
        upstream.pipe(client)
        client.resume()
        client.on('close', () => upstream.destroy())
        upstream.on('close', () => client.destroy())
      })
    }
    client.on('data', onData)
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      resolve({
        port,
        close: () =>
          new Promise<void>((done) => {
            for (const s of open) s.destroy()
            server.close(() => done())
          }),
      })
    })
  })
}
