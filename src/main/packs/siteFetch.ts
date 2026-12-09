/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Requests to websites a person allowed a pack to reach while it runs
// (optionalPermissions.anyHost: the site they want audited, a feed they
// named). The host is the person's choice, but where its name points isn't,
// so these requests connect only to public addresses: the name is resolved
// as the connection opens, and an answer that points at this computer, the
// local network or another reserved range is refused right there, so a name
// that changes its answer between a check and the request (DNS rebinding) gets
// nowhere either. No cookies, keys or sign-ins ever go along.

import { lookup as dnsLookup, type LookupAddress, type LookupAllOptions, type LookupOneOptions } from 'node:dns'
import http, { type IncomingMessage } from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
import { pipeline, Readable } from 'node:stream'
import zlib from 'node:zlib'
import { BRAND_NAME } from '@shared/branding'

/** The four bytes of an IPv4 address, or null. */
function v4Bytes(address: string): number[] | null {
  const parts = address.split('.')
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)) return null
  return parts.map(Number)
}

function v4Public(b: number[]): boolean {
  const [a, c] = [b[0] ?? 0, b[1] ?? 0]
  if (a === 0 || a === 10 || a === 127) return false
  if (a === 100 && c >= 64 && c <= 127) return false // shared address space (carrier NAT, VPN overlays)
  if (a === 169 && c === 254) return false // link-local, cloud metadata
  if (a === 172 && c >= 16 && c <= 31) return false
  if (a === 192 && c === 168) return false
  if (a === 192 && c === 0 && (b[2] === 0 || b[2] === 2)) return false // protocol assignments, TEST-NET-1
  if (a === 198 && (c === 18 || c === 19)) return false // benchmarking
  if (a === 198 && c === 51 && b[2] === 100) return false // TEST-NET-2
  if (a === 203 && c === 0 && b[2] === 113) return false // TEST-NET-3
  if (a >= 224) return false // multicast, reserved, broadcast
  return true
}

/** The 16 bytes of an IPv6 address, or null. */
function v6Bytes(address: string): number[] | null {
  let text = address.toLowerCase().split('%')[0] ?? ''
  const tail: number[] = []
  const dotted = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text)
  if (dotted?.[1]) {
    const b = v4Bytes(dotted[1])
    if (!b) return null
    tail.push(...b)
    text = text.slice(0, -dotted[1].length) + '0:0'
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const words = (s: string): number[] | null => {
    if (s === '') return []
    const out: number[] = []
    for (const w of s.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(w)) return null
      out.push(parseInt(w, 16))
    }
    return out
  }
  const head = words(halves[0] ?? '')
  const rest = halves.length === 2 ? words(halves[1] ?? '') : []
  if (!head || !rest) return null
  const fill = 8 - head.length - rest.length
  if (fill < 0 || (halves.length === 1 && fill !== 0)) return null
  const all = [...head, ...new Array<number>(fill).fill(0), ...rest]
  const bytes = all.flatMap((w) => [w >> 8, w & 0xff])
  if (tail.length) bytes.splice(12, 4, ...tail)
  return bytes
}

/**
 * Whether an address is on the public internet: not this computer, a private
 * or shared network, link-local, multicast, documentation or another reserved
 * range, in IPv4 or IPv6 (with the IPv4 inside mapped, NAT64 and 6to4 forms
 * checked as IPv4).
 */
export function isPublicAddress(address: string): boolean {
  const kind = isIP(address.split('%')[0] ?? '')
  if (kind === 4) {
    const b = v4Bytes(address)
    return b !== null && v4Public(b)
  }
  if (kind !== 6) return false
  const b = v6Bytes(address)
  if (!b) return false
  const zero = (from: number, to: number): boolean => b.slice(from, to).every((x) => x === 0)
  if (zero(0, 16)) return false // ::
  if (zero(0, 15) && b[15] === 1) return false // ::1
  if (zero(0, 10) && b[10] === 0xff && b[11] === 0xff) return v4Public(b.slice(12)) // ::ffff:a.b.c.d
  if (zero(0, 12)) return false // ::a.b.c.d (deprecated)
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) return v4Public(b.slice(12)) // 64:ff9b::/96
  if (b[0] === 0x20 && b[1] === 0x02) return v4Public(b.slice(2, 6)) // 2002::/16, 6to4
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return false // documentation
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00) return false // Teredo
  const first = b[0] ?? 0
  if ((first & 0xfe) === 0xfc) return false // fc00::/7, unique local
  if (first === 0xfe && ((b[1] ?? 0) & 0xc0) === 0x80) return false // fe80::/10, link-local
  if (first === 0xfe && ((b[1] ?? 0) & 0xc0) === 0xc0) return false // fec0::/10, old site-local
  if (first === 0xff) return false // multicast
  return true
}

export class PrivateAddressError extends Error {
  constructor(host: string) {
    super(`${host} points to this computer or a private network, which a pack can't reach.`)
    this.name = 'PrivateAddressError'
  }
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void

/** A DNS lookup for a connection that answers only public addresses (dns.lookup's shape, for http.request). */
export function publicLookup(hostname: string, options: LookupOneOptions | LookupAllOptions | number, callback: LookupCallback): void {
  const opts = typeof options === 'number' ? { family: options } : options
  dnsLookup(hostname, { ...opts, all: true }, (err, addresses) => {
    if (err) return callback(err, '')
    const list = (addresses as LookupAddress[]).filter((a) => isPublicAddress(a.address))
    if (list.length === 0) return callback(Object.assign(new PrivateAddressError(hostname), { code: 'EPRIVATE' }), '')
    if ((opts as LookupAllOptions).all) return callback(null, list)
    const first = list[0] as LookupAddress
    return callback(null, first.address, first.family)
  })
}

/**
 * Connections kept open between requests to the same site (an audit makes
 * hundreds), a few per site; every new connection still goes through the
 * public-address lookup.
 */
const AGENT_OPTIONS = { keepAlive: true, maxSockets: 6, maxFreeSockets: 2, timeout: 30_000, lookup: publicLookup as never }
const agents = { 'http:': new http.Agent(AGENT_OPTIONS), 'https:': new https.Agent(AGENT_OPTIONS) }

const DECODERS: Record<string, () => NodeJS.ReadWriteStream> = {
  gzip: () => zlib.createGunzip(),
  'x-gzip': () => zlib.createGunzip(),
  deflate: () => zlib.createInflate(),
  br: () => zlib.createBrotliDecompress(),
}

/**
 * A website's answer as a fetch Response: set-cookie left out, the body
 * decoded. The decoder is joined to the answer, so a body cut short (a dropped
 * connection, the request's deadline) or a reader that stops errors both ends
 * instead of leaving the read waiting forever.
 */
export function toResponse(res: IncomingMessage, method: string): Response {
  const status = res.statusCode ?? 502
  const out = new Headers()
  const encoding = String(res.headers['content-encoding'] ?? '').trim().toLowerCase()
  const decode = DECODERS[encoding]
  for (const [name, value] of Object.entries(res.headers)) {
    if (value === undefined || /^set-cookie/i.test(name)) continue
    if (decode && (name === 'content-encoding' || name === 'content-length')) continue
    try {
      for (const v of Array.isArray(value) ? value : [value]) out.append(name, v)
    } catch {
      // A header value fetch can't hold: left out.
    }
  }
  const empty = method === 'HEAD' || status === 204 || status === 205 || status === 304 || status < 200
  if (empty) {
    res.resume()
    return new Response(null, { status: Math.min(599, Math.max(200, status)), statusText: res.statusMessage ?? '', headers: out })
  }
  const stream: Readable = decode ? (pipeline(res, decode(), () => undefined) as unknown as Readable) : res
  return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status: Math.min(599, Math.max(200, status)), statusText: res.statusMessage ?? '', headers: out })
}

/**
 * One request to a granted website, as a fetch Response (atelier.fetch reads
 * it hop by hop like any other): no redirects followed here, no cookies, a
 * public address only, the body decoded.
 */
export function siteFetch(url: string, init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }): Promise<Response> {
  return new Promise((resolve, reject) => {
    let target: URL
    try {
      target = new URL(url)
    } catch {
      reject(new Error('That address is not valid.'))
      return
    }
    if (isIP(target.hostname.replace(/^\[|\]$/g, ''))) {
      reject(new Error('A pack reaches websites by name, not by address.'))
      return
    }
    const method = init.method ?? 'GET'
    const headers: Record<string, string> = { 'user-agent': `Mozilla/5.0 (compatible; ${BRAND_NAME})`, accept: '*/*', 'accept-encoding': 'gzip, deflate, br' }
    for (const [k, v] of Object.entries(init.headers ?? {})) headers[k.toLowerCase()] = v
    const mod = target.protocol === 'https:' ? https : http
    const req = mod.request(target, { method, headers, lookup: publicLookup as never, signal: init.signal, agent: target.protocol === 'https:' ? agents['https:'] : agents['http:'] }, (res) => {
      try {
        resolve(toResponse(res, method))
      } catch (err) {
        res.destroy()
        reject(err)
      }
    })
    req.on('error', reject)
    if (init.body !== undefined && method !== 'GET' && method !== 'HEAD') req.write(init.body)
    req.end()
  })
}
