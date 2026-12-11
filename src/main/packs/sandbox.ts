/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The atelier-pack:// sandbox (docs/packs.md › The sandbox and the bridge). Each
// pack runs in its own persistent partition, persist:atelier-pack-<id>, which
// only ever serves that pack's own files, with Atelier's tool host under
// __atelier/. Defence in depth, because pack code may come from anyone:
//   - the CSP allows the pack's own script files (never inline code, so
//     nothing that wasn't in the review can run), styles, images and fonts;
//     nothing reaches the network (atelier.fetch goes through main);
//   - the session's proxy is a dead end and WebRTC is off, so sockets that
//     skip the request layer (preconnect, STUN and TURN) get nowhere;
//   - the session refuses http, https, ws and file itself, and the webRequest
//     lockdown allows only the pack's own address;
//   - every permission and download is denied; navigation, pop-ups and
//     webviews are blocked; the agent never acts there;
//   - the only way out is the bridge preload, checked in main op by op.
// An app's folder (docs/apps.md › The sandbox) gets a wider CSP, for what a
// real game needs (workers, WebAssembly, its own frames), and a game's pages
// may go full screen and lock the pointer. An app may also connect straight
// to its own servers (docs/apps.md › Your own servers): fetch, WebSocket,
// EventSource, images and media to the hosts in its network permission, and
// only those. Its CSP names every host the pack may ever reach; the lockdown,
// the protocol handlers and the proxy's bypass list hold it to the ones it may
// reach now (an optional host only once granted). Code still comes only from
// the pack, and WebRTC stays off.
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync } from 'node:fs'
import { open, readFile, stat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { session as electronSession, type Session, type WebContents, type WebPreferences } from 'electron'
import { PACK_CONTENT_DIR } from '@shared/packContent'
import { PACK_KIT_DIR, PACK_OPENED_DIR, PACK_OWN_DIR, PACK_PARTITION_PREFIX, PACK_SCHEME, PACK_TOOL_HOST_PATH, PACK_TOOL_HOST_SCRIPT, isLocalHost, packDirectAllowed, parseAssetPath, parsePackUrl, packUrl, type PackApp } from '@shared/packs'
import { SOURCE_URL } from '@shared/release'
import { entryHost, isOriginEntry } from '@shared/packConnections'
import { log } from '../log'
import { permissionPolicy } from '../permissionPolicy'
import type { SessionInfo } from '../features/types'
import { webRequest } from '../webRequest'
import { REACT_KIT_MAJOR, compiledInReactApp, serveReactFile, setCheckKit } from './compile'
import { HOT_CLIENT_PATH, HOT_KIT_FILE, hotClientScript, hotClientTag, hotImportMap } from './hotClient'
import { hardenPackLinks } from './links'

export const PACK_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  "connect-src 'self'",
  "frame-src 'none'",
  "worker-src 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

/** Files in an app's folder: its own scripts, workers, WebAssembly and frames; still nothing from the network. */
export const PACK_APP_CSP = appCsp(null, [])

/**
 * An app's CSP. `hashes` are the inline scripts of the page being served
 * (its own reviewed or signed file), so a build tool's bootstrap script runs
 * while a script injected later doesn't; `eval` only when the manifest asks.
 */
export function appCsp(app: Pick<PackApp, 'eval'> | null, hashes: readonly string[], hosts: readonly string[] = []): string {
  const script = ["'self'", "'wasm-unsafe-eval'", ...(app?.eval ? ["'unsafe-eval'"] : []), ...hashes.map((h) => `'sha256-${h}'`)].join(' ')
  const media = hostSources(hosts, false).join(' ')
  const connect = hostSources(hosts, true).join(' ')
  return [
    "default-src 'none'",
    `script-src ${script}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob:${media ? ` ${media}` : ''}`,
    "font-src 'self' data:",
    `media-src 'self' data: blob:${media ? ` ${media}` : ''}`,
    `connect-src 'self' data: blob:${connect ? ` ${connect}` : ''}`,
    "worker-src 'self' blob:",
    "frame-src 'self'",
    "child-src 'self' blob:",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ')
}

/**
 * CSP sources for the hosts an app may reach: https (and wss with
 * `sockets`), on any port; http and ws too on this computer. A wildcard covers
 * its base name as well, as the network permission does.
 */
export function hostSources(hosts: readonly string[], sockets: boolean): string[] {
  const out: string[] = []
  for (const h of hosts) {
    // A connection's exact origin (docs/studio.md › Connections): itself, its socket schemes only where sockets count.
    if (isOriginEntry(h)) {
      if (sockets || /^https?:/.test(h)) out.push(h)
      continue
    }
    for (const name of h.startsWith('*.') ? [h, h.slice(2)] : [h]) {
      const local = isLocalHost(name)
      out.push(`https://${name}:*`)
      if (local) out.push(`http://${name}:*`)
      if (sockets) out.push(`wss://${name}:*`, ...(local ? [`ws://${name}:*`] : []))
    }
  }
  return out
}

/** The proxy's bypass list for hosts an app may reach now: those connect directly, every other socket goes nowhere. */
export function proxyBypass(hosts: readonly string[]): string {
  const rules = ['<-loopback>']
  for (const h of hosts) {
    const name = entryHost(h)
    rules.push(...(name.startsWith('*.') ? [name, name.slice(2)] : [name]))
  }
  return [...new Set(rules)].join(',')
}

/** The SHA-256 (base64) of each inline script in a page, as CSP hash sources match them. */
export function inlineScriptHashes(html: string): string[] {
  const out = new Set<string>()
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (/\ssrc\s*=/i.test(m[1] ?? '')) continue
    const body = m[2] ?? ''
    if (!body.trim()) continue
    out.add(createHash('sha256').update(body, 'utf8').digest('base64'))
    if (out.size >= 200) break
  }
  return [...out]
}
/** What a game's pages may ask for without a prompt; everything else stays denied. */
const GAME_PERMISSIONS = new Set(['fullscreen', 'pointerLock', 'keyboardLock'])

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  // A React app's sources, compiled as they are served (compile.ts).
  tsx: 'text/javascript; charset=utf-8',
  ts: 'text/javascript; charset=utf-8',
  jsx: 'text/javascript; charset=utf-8',
  mts: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  md: 'text/plain; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  flac: 'audio/flac',
  mp4: 'video/mp4',
  webm: 'video/webm',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ttf: 'font/ttf',
  otf: 'font/otf',
  wasm: 'application/wasm',
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
  webmanifest: 'application/manifest+json',
  xml: 'application/xml',
  csv: 'text/csv; charset=utf-8',
}

export function packContentType(path: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? ''
  return TYPES[ext] ?? 'application/octet-stream'
}

/**
 * The headers a pack file is served with. `app` is the app whose folder holds
 * it (its CSP, and COEP when it is `isolated`, for SharedArrayBuffer); `hashes`
 * the inline scripts of the page being served.
 */
export function packResponseHeaders(path: string, app: Pick<PackApp, 'eval' | 'isolated'> | null = null, hashes: readonly string[] = [], hosts: readonly string[] = []): Record<string, string> {
  return {
    'content-type': packContentType(path),
    'content-security-policy': app ? appCsp(app, hashes, hosts) : PACK_CSP,
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    ...(app?.isolated ? { 'cross-origin-embedder-policy': 'require-corp' } : {}),
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), usb=(), serial=(), hid=(), bluetooth=(), payment=(), clipboard-read=(), clipboard-write=(), display-capture=()',
  }
}

/** The tool host page; its script is a file of its own, since pack pages run no inline code. */
export function toolHostHtml(): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>Tool host</title></head><body>
<script type="module" src="/${PACK_TOOL_HOST_SCRIPT}"></script>
</body></html>`
}

/** The tool host's script: imports each tool module and serves calls through the bridge. */
export function toolHostScript(modules: Array<{ name: string; module: string }>): string {
  const imports = modules.map((m, i) => `import * as t${i} from ${JSON.stringify(`/${m.module}`)}`).join('\n')
  const table = modules.map((m, i) => `${JSON.stringify(m.name)}: t${i}`).join(',\n  ')
  return `${imports}
window.addEventListener('error', (e) => window.atelier.log('Uncaught: ' + (e.message || e.error)))
window.addEventListener('unhandledrejection', (e) => window.atelier.log('Unhandled rejection: ' + (e.reason && e.reason.message ? e.reason.message : String(e.reason))))
const tools = {
  ${table}
}
window.atelier.tools.serve(async (name, input, ctx) => {
  // A service call names svc:<service>#<method>: the module exports one function per method.
  const hash = name.indexOf('#')
  const mod = tools[hash > 0 ? name.slice(0, hash) : name]
  if (hash > 0) {
    const method = name.slice(hash + 1)
    const fn = mod && typeof mod[method] === 'function' ? mod[method] : null
    if (!fn) throw new Error('The service module has no ' + method + ' function. Export async function ' + method + '(input, ctx).')
    return await fn(input, ctx)
  }
  const run = mod && (typeof mod.run === 'function' ? mod.run : typeof mod.default === 'function' ? mod.default : null)
  if (!run) throw new Error('The tool ' + name + ' has no run function. Export async function run(input, ctx).')
  return await run(input, ctx)
})
`
}

/**
 * 'installed': an installed, enabled pack; 'test': a draft in test_pack's
 * throwaway, in-memory sandbox; 'draft': a draft running in the Studio
 * (docs/studio.md), in its own in-memory sandbox with the test's limits.
 */
export type PackMode = 'installed' | 'test' | 'draft'

/** A draft under test or in the Studio: not installed, so it gets a test's limits and keeps nothing. */
export const isTrial = (mode: PackMode): boolean => mode !== 'installed'

/**
 * Whether a pack's React pages are served for hot updates (docs/studio.md ›
 * Hot updates): a Studio draft's (a project folder's too, which runs as one),
 * and a linked folder's in developer mode, the installed pack whose files
 * change under it, so it has no version (PackFileSource.version). Never an
 * installed pack's own files, nor a test run's.
 */
export function servedHot(mode: PackMode, version: string | null | undefined): boolean {
  return mode === 'draft' || (mode === 'installed' && version === null)
}

/** Each mode's partition: an installed pack's is kept on disk, a test's and a draft's live in memory only. */
export function packPartition(packId: string, mode: PackMode): string {
  if (mode === 'test') return `atelier-pack-test-${packId}`
  if (mode === 'draft') return `atelier-pack-draft-${packId}`
  return `${PACK_PARTITION_PREFIX}${packId}`
}

export interface PackFileSource {
  /** One of a running pack's files held in memory, or null. */
  file(packId: string, path: string, mode: PackMode): Buffer | null
  /** Every file of a running pack, in memory or on disk: where a React app's class names are found (compile.ts). */
  list?(packId: string, mode: PackMode): string[]
  /** Where one of a running pack's files is on disk, for an app's files that aren't kept in memory; null otherwise. */
  disk?(packId: string, path: string, mode: PackMode): string | null
  /** What a running pack's files are now (its hash), so what is made from them can be kept; null keeps nothing (a test run, a linked folder). */
  version?(packId: string, mode: PackMode): string | null
  /** An installed pack's files being checked against its hash (start-up): nothing of it is served before that is done. Null when there's nothing to wait for. */
  verified?(packId: string): Promise<void> | null
  /** The app whose folder holds a path of a running pack, or null. */
  appAt(packId: string, path: string, mode: PackMode): PackApp | null
  /** Where one of the kit's files (docs/apps.md › The kit), `<major>/<path>`, is on disk; null for a path outside it. A file that isn't there is a 404. */
  kit?(path: string): string | null
  /** The import map a kit app of that major gets, as JSON text; null when the kit isn't built. */
  kitImportMap?(major: number): string | null
  /** Where one of the person's own files a pack keeps (atelier.files.own) is on disk; null for a path that can't be one. A file that isn't there is a 404. */
  own?(packId: string, path: string, mode: PackMode): string | null
  /** A picture the person put in an installed app's content (docs/studio.md › Edit mode and notes), `<app>/<file>`, on disk; null for a path that can't be one. */
  content?(packId: string, path: string, mode: PackMode): string | null
  /** A file the person sent an app (Open with, PK-19) by its token: on disk or in memory; null when it isn't this pack's. */
  opened?(packId: string, token: string): { path?: string; bytes?: Uint8Array; type: string; size: number } | null
  /** One of a slot's files (docs/apps.md › Asset slots): from the chosen asset pack, else the app's own layout; null when neither has it. */
  asset?(packId: string, slot: string, path: string, mode: PackMode): { data: Buffer | null; disk: string | null } | null
  /** The tool host page and script for a running pack, or null when it has no tools. */
  toolHost(packId: string, mode: PackMode): { html: string; script: string } | null
  /**
   * The hosts an app's pages may connect to straight (docs/apps.md › Your own
   * servers): `now`, what the lockdown lets through; `ever`, what its CSP
   * names (now, plus optional hosts not granted yet). Empty for a pack with no app.
   */
  network?(packId: string, mode: PackMode): { now: string[]; ever: string[] }
  /** Notes a direct connection an app's page makes (an organisation's audit log; a no-op without one). */
  connected?(packId: string, mode: PackMode, url: string): void
  /**
   * Whether a request an app's page makes stays within the pack's reach
   * (docs/studio.md › Connections), from what is known of where its host is;
   * it can't wait, so a name not looked up yet is refused while it is.
   */
  withinReach?(packId: string, mode: PackMode, url: string): boolean
  /** Waits (briefly) until the names a pack's app may reach are looked up, before its page is served. */
  reachReady?(packId: string, mode: PackMode): Promise<void>
  /** A request's headers with the pack's keys in place (secrets), or null when nothing changes. */
  requestHeaders?(packId: string, mode: PackMode, url: string, headers: Record<string, string>): Record<string, string> | null
}

/** A `Range: bytes=a-b` header as an inclusive span of a file of `size` bytes; null for a whole-file read. */
export function parseByteRange(header: string | null, size: number): { start: number; end: number } | 'unsatisfiable' | null {
  if (!header) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (m[1] === '' && m[2] === '')) return null
  let start: number
  let end: number
  if (m[1] === '') {
    // A suffix: the last n bytes.
    const n = Number(m[2])
    if (n === 0) return 'unsatisfiable'
    start = Math.max(0, size - n)
    end = size - 1
  } else {
    start = Number(m[1])
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
  }
  if (start >= size || start > end) return 'unsatisfiable'
  return { start, end }
}

/** Files up to this size are read in one go; bigger ones (music, video, big textures) stream, so a request never holds the whole file. */
const STREAM_FROM = 256 * 1024

/** One span of a file, read where it lies: a player seeking in a long song asks for a little of a big file. */
async function readSpan(file: string, start: number, length: number): Promise<Uint8Array<ArrayBuffer>> {
  const handle = await open(file, 'r')
  try {
    const data = Buffer.alloc(length)
    const { bytesRead } = await handle.read(data, 0, length, start)
    return new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, bytesRead)
  } finally {
    await handle.close()
  }
}

/** A file held in memory as a response body, without copying it first (the response takes its own copy). */
const bodyOf = (data: Buffer): Uint8Array<ArrayBuffer> => new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength)

/** Reads a file from disk, whole or one span of it, as a response; null when it can't be read. */
async function serveDisk(file: string, baseHeaders: Record<string, string>, rangeHeader: string | null): Promise<Response | null> {
  let size: number
  try {
    const st = await stat(file)
    if (!st.isFile()) return null
    size = st.size
  } catch {
    return null
  }
  const headers = { ...baseHeaders, 'accept-ranges': 'bytes' }
  const range = parseByteRange(rangeHeader, size)
  if (range === 'unsatisfiable') return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${size}` } })
  const start = range?.start ?? 0
  const end = range?.end ?? size - 1
  const length = size === 0 ? 0 : end - start + 1
  let body: BodyInit
  try {
    // Chosen by the file's size, not the span's: a small span of a big file reads only that span.
    if (size <= STREAM_FROM) {
      const data = await readFile(file)
      body = new Uint8Array(data.buffer, data.byteOffset + start, Math.min(length, Math.max(0, data.length - start)))
    } else if (length <= STREAM_FROM) {
      body = await readSpan(file, start, length)
    } else {
      body = Readable.toWeb(createReadStream(file, { start, end })) as unknown as ReadableStream<Uint8Array>
    }
  } catch {
    return null
  }
  const sized = { ...headers, 'content-length': String(length) }
  if (!range) return new Response(body, { headers: sized })
  return new Response(body, { status: 206, headers: { ...sized, 'content-range': `bytes ${start}-${end}/${size}` } })
}

const isHtml = (path: string): boolean => /\.html?$/i.test(path)

/** The kit major an app's pages get the import map of: its own, or the React kit's for a React app; none for others. */
export function appKitMajor(app: Pick<PackApp, 'build' | 'kit'>): number | undefined {
  return app.kit ?? (app.build === 'react' ? REACT_KIT_MAJOR : undefined)
}

/**
 * App pages as they are served (the kit's import map in, inline scripts
 * hashed), by pack version and path: a page is loaded again far more often
 * than its pack changes. A few, and none bigger than PAGE_KEEP_CHARS.
 */
const keptPages = new Map<string, { html: string; hashes: string[] }>()
const PAGES_KEPT = 16
const PAGE_KEEP_CHARS = 512 * 1024

/**
 * A kit app's page with the kit's import map first in its head (before any
 * module script), so bare imports resolve; `after` goes right after it (a hot
 * page's client, which must run before the app's own modules).
 */
export function withImportMap(html: string, map: string | null, after = ''): string {
  if (!map) return html
  const tag = `<script type="importmap">${map}</script>${after}`
  const head = /<head\b[^>]*>/i.exec(html)
  if (head) return html.slice(0, head.index + head[0].length) + tag + html.slice(head.index + head[0].length)
  const doctype = /<!doctype[^>]*>/i.exec(html)
  return doctype ? html.slice(0, doctype.index + doctype[0].length) + tag + html.slice(doctype.index + doctype[0].length) : tag + html
}
const hasExtension = (path: string): boolean => /\.[A-Za-z0-9]{1,12}$/.test(path.split('/').pop() ?? '')

/**
 * Where a request for `path` lands inside an app, the way static hosts and
 * build tools expect: in a pack with one app, an address the pack doesn't use
 * for its other files is the app's (so `/assets/x.js` from a Vite build
 * works); a folder gets its index.html, `about` its about.html; and a page the
 * app doesn't have (a single-page app's route) gets the app's entry page.
 */
export function resolveAppPath(app: Pick<PackApp, 'root' | 'entry'>, path: string, exists: (path: string) => boolean, wantsPage: boolean): string {
  const inRoot = path === app.root || path.startsWith(`${app.root}/`)
  let at = inRoot ? path : `${app.root}/${path}`
  if (at === app.root || at.endsWith('/')) at = `${at.replace(/\/+$/, '')}/index.html`
  if (exists(at)) return at
  if (!hasExtension(at)) {
    for (const candidate of [`${at}.html`, `${at}/index.html`]) if (exists(candidate)) return candidate
    if (wantsPage) return `${app.root}/${app.entry}`
  }
  return at
}

/** Each kit's hot.json (the import-map entries a hot page gets instead), by where it is on disk; null where there is none. */
const hotKits = new Map<string, string | null>()

function hotKitEntries(source: PackFileSource, major: number): string | null {
  const file = source.kit?.(`${major}/${HOT_KIT_FILE}`) ?? null
  if (!file) return null
  if (!hotKits.has(file)) {
    let text: string | null = null
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      // A kit built before hot updates: its pages are served as they were.
    }
    hotKits.set(file, text)
  }
  return hotKits.get(file) ?? null
}

/** What an atelier-pack request inside pack `packId`'s partition gets back. Anything outside that one pack is a 404. */
export async function servePack(source: PackFileSource, packId: string, url: string, mode: PackMode = 'installed', rangeHeader: string | null = null, accept: string | null = null): Promise<Response> {
  const target = parsePackUrl(url)
  const notFound = (): Response => new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } })
  if (!target || target.packId !== packId) return notFound()
  // A pack changed on disk since it was installed serves nothing: one not checked yet is checked first (and is then off).
  const checking = mode === 'installed' ? (source.verified?.(packId) ?? null) : null
  if (checking) await checking
  // Whether a React app's files are served for hot updates; the version is asked for once, here.
  const version = source.version ? source.version(packId, mode) : undefined
  const hot = servedHot(mode, version)
  if (target.path === HOT_CLIENT_PATH) return hot ? new Response(hotClientScript(), { headers: packResponseHeaders(target.path) }) : notFound()
  if (target.path === PACK_TOOL_HOST_PATH || target.path === PACK_TOOL_HOST_SCRIPT) {
    const host = source.toolHost(packId, mode)
    if (!host) return notFound()
    return new Response(target.path === PACK_TOOL_HOST_PATH ? host.html : host.script, { headers: packResponseHeaders(target.path) })
  }
  // The kit: the same files for every pack, served inside its own origin.
  if (target.path.startsWith(`${PACK_KIT_DIR}/`)) {
    const file = source.kit?.(target.path.slice(PACK_KIT_DIR.length + 1)) ?? null
    if (!file) return notFound()
    return (await serveDisk(file, packResponseHeaders(target.path), rangeHeader)) || notFound()
  }
  // The person's own files: served to the pack's pages as data, never as a page that runs.
  if (target.path.startsWith(`${PACK_OWN_DIR}/`)) {
    const file = source.own?.(packId, target.path.slice(PACK_OWN_DIR.length + 1), mode) ?? null
    if (!file) return notFound()
    return (await serveDisk(file, { ...packResponseHeaders(target.path), 'content-security-policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox" }, rangeHeader)) || notFound()
  }
  // Pictures the person put in an app's content: data, never a page that runs.
  if (target.path.startsWith(`${PACK_CONTENT_DIR}/`)) {
    const file = mode === 'installed' ? (source.content?.(packId, target.path.slice(PACK_CONTENT_DIR.length + 1), mode) ?? null) : null
    if (!file) return notFound()
    return (await serveDisk(file, { ...packResponseHeaders(target.path), 'content-security-policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox" }, rangeHeader)) || notFound()
  }
  // Files the person sent the app (PK-19): read-only data with their own type, never a page that runs.
  if (target.path.startsWith(`${PACK_OPENED_DIR}/`)) {
    const token = target.path.slice(PACK_OPENED_DIR.length + 1).split('/')[0] ?? ''
    const found = mode === 'installed' && /^[0-9a-f]{32}$/.test(token) ? (source.opened?.(packId, token) ?? null) : null
    if (!found) return notFound()
    const headers = {
      ...packResponseHeaders(target.path),
      'content-type': /^[\w.+-]+\/[\w.+-]+$/.test(found.type) ? found.type : 'application/octet-stream',
      'content-security-policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
    }
    if (found.bytes) return new Response(found.bytes as Uint8Array<ArrayBuffer>, { headers: { ...headers, 'content-length': String(found.bytes.length) } })
    return found.path ? (await serveDisk(found.path, headers, rangeHeader)) || notFound() : notFound()
  }
  // A slot's files: art from an asset pack runs nothing, even opened as a page (SVG, say).
  const asset = parseAssetPath(target.path)
  if (asset) {
    const found = source.asset?.(packId, asset.slot, asset.path, mode) ?? null
    if (!found || (!found.data && !found.disk)) return notFound()
    const headers = { ...packResponseHeaders(asset.path), 'content-security-policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox" }
    if (found.data) return new Response(bodyOf(found.data), { headers })
    return (await serveDisk(found.disk as string, headers, rangeHeader)) || notFound()
  }
  const app = source.appAt(packId, target.path, mode)
  // An app's page waits for the names it may reach to be looked up, so its first requests aren't refused while they are.
  if (app && accept && /text\/html/i.test(accept)) await source.reachReady?.(packId, mode)
  const hosts = app ? (source.network?.(packId, mode).ever ?? []) : []
  const exists = (p: string): boolean => source.file(packId, p, mode) !== null || Boolean(source.disk?.(packId, p, mode))
  const path = app ? resolveAppPath(app, target.path, exists, Boolean(accept && /text\/html/i.test(accept))) : target.path
  const data = source.file(packId, path, mode)
  const file = data ? null : (source.disk?.(packId, path, mode) ?? null)
  if (!data && !file) return notFound()
  // A React app's sources and stylesheets are compiled as they're served; the pack keeps only what was written.
  if (app?.build === 'react' && compiledInReactApp(path)) {
    let bytes: Buffer
    try {
      bytes = data ?? (await readFile(file as string))
    } catch {
      return notFound()
    }
    const major = appKitMajor(app) ?? REACT_KIT_MAJOR
    const served = await serveReactFile(path, bytes, {
      root: app.root,
      kitBase: `/${PACK_KIT_DIR}/${major}`,
      exists,
      read: async (p) => {
        const held = source.file(packId, p, mode)
        if (held) return held
        const disk = source.disk?.(packId, p, mode) ?? null
        return disk ? readFile(disk).catch(() => null) : null
      },
      list: () => source.list?.(packId, mode) ?? [],
      kitFile: (rel) => source.kit?.(rel ? `${major}/${rel}` : String(major)) ?? null,
      stamp: version == null ? null : `${mode}\u0000${packId}\u0000${version}`,
      hot,
    })
    return new Response(served.body, { headers: { ...packResponseHeaders(path, app, [], hosts), 'content-type': served.type } })
  }
  // An app's pages are read whole, so their inline scripts can be allowed by hash.
  if (app && isHtml(path)) {
    const key = version == null ? null : `${mode}\u0000${packId}\u0000${version}\u0000${path}`
    let kept = key === null ? undefined : keptPages.get(key)
    if (kept && key !== null) {
      // The most recently served last, so the one that goes is the one served longest ago.
      keptPages.delete(key)
      keptPages.set(key, kept)
    } else {
      let page: Buffer
      try {
        page = data ?? (await readFile(file as string))
      } catch {
        return notFound()
      }
      const major = appKitMajor(app)
      const map = major ? (source.kitImportMap?.(major) ?? null) : null
      // A hot React page: React's development build and Fast Refresh's runtime, and the client before the app's modules.
      const hotMap = major && hot && app.build === 'react' ? hotImportMap(map, hotKitEntries(source, major)) : null
      const html = hotMap ? withImportMap(page.toString('utf8'), hotMap, hotClientTag()) : major ? withImportMap(page.toString('utf8'), map) : page.toString('utf8')
      kept = { html, hashes: inlineScriptHashes(html) }
      if (key !== null && html.length <= PAGE_KEEP_CHARS) {
        if (keptPages.size >= PAGES_KEPT) keptPages.delete(keptPages.keys().next().value as string)
        keptPages.set(key, kept)
      }
    }
    return new Response(kept.html, { headers: packResponseHeaders(path, app, kept.hashes, hosts) })
  }
  if (data) return new Response(bodyOf(data), { headers: packResponseHeaders(path, app, [], hosts) })
  return (await serveDisk(file as string, packResponseHeaders(path, app, [], hosts), rangeHeader)) || notFound()
}

/** Only this pack's own address may load in its partition. */
export function packRequestAllowed(packId: string, url: string): boolean {
  return parsePackUrl(url)?.packId === packId || url.startsWith('data:') || url.startsWith('blob:')
}

/** The project's address, which a fork points at its own (src/shared/release.ts SOURCE_URL). */
const PACK_REFERER = `${SOURCE_URL}/`

/**
 * The Referer a pack page's request to one of its hosts carries. Chromium sends a referrer only from http(s)
 * pages, so a pack page's requests go out with none, and some public services refuse those: OpenStreetMap's
 * tile servers answer with an "Access blocked" picture, as their policy asks apps to say who they are. Such a
 * request names the browser's project instead, never the pack or the page, so nothing about the person or
 * what they do goes with it. A Referer that is already there is kept. Null when nothing changes.
 */
export function withPackReferer(url: string, headers: Record<string, string>): Record<string, string> | null {
  if (!/^https?:\/\//i.test(url) || Object.keys(headers).some((k) => k.toLowerCase() === 'referer')) return null
  return { ...headers, Referer: PACK_REFERER }
}


export interface PackSandbox {
  session(packId: string, mode?: PackMode): Session
  /** The app an address is a page of (in its folder), or null. */
  appOf(url: string, mode?: PackMode): { packId: string; appId: string; kind: PackApp['kind'] } | null
  /** The pack a session belongs to, or null for any other session. */
  packOf(session: Session): { packId: string; mode: PackMode } | null
  /** WebPreferences for a tab showing an installed pack's page; null for any other address. */
  preferencesFor(url: string): WebPreferences | null
  /** WebPreferences for a hidden view in a pack's sandbox (the tool host). */
  viewPreferences(packId: string, mode: PackMode): WebPreferences
  /** Blocks navigation, pop-ups and webviews for one pack view. */
  harden(contents: WebContents, packId: string): void
  /** Clears a pack's partition (its localStorage, caches): a removed pack's, or a test run's. */
  clear(packId: string, mode?: PackMode): Promise<void>
  /** Brings every pack session's network in line with what each may reach now (after a grant, an update, a revoke). */
  refreshNetwork(): void
}

const DEAD_PROXY = 'socks5://127.0.0.1:9'
const NETWORK_SCHEMES = ['http', 'https', 'ws', 'wss'] as const

interface SessionEntry {
  ses: Session
  packId: string
  mode: PackMode
  /** The hosts its app may reach now; what the proxy and the handlers were last set for. */
  hosts: string[]
  applied: string | null
}

export function createPackSandbox(deps: {
  source: PackFileSource
  isActive(packId: string): boolean
  preload: string
  installSession: () => ((session: Session, info: SessionInfo) => void) | null
  /** A page's own target="_blank" link or window.open (links.ts decides; the window itself is always refused). */
  windowOpen?(contents: WebContents, details: Electron.HandlerDetails): void
}): PackSandbox {
  const sessions = new Map<string, SessionEntry>()
  // compileProblemsAsync checks a React app's stylesheets against the kit packs are served with.
  setCheckKit(deps.source.kit ? (rel) => deps.source.kit?.(rel ? `${REACT_KIT_MAJOR}/${rel}` : String(REACT_KIT_MAJOR)) ?? null : null)
  const refuseNetwork = (): Response => new Response('Packs reach the network only through atelier.fetch, or an app’s own hosts.', { status: 403 })

  /** The session's way out: with no hosts, every scheme refuses and every socket goes to a proxy that isn't there; with hosts, those (and only those) connect. */
  const applyNetwork = (entry: SessionEntry): void => {
    const hosts = deps.source.network?.(entry.packId, entry.mode).now ?? []
    const key = hosts.join(' ')
    if (key === entry.applied) return
    const before = entry.applied
    entry.applied = key
    entry.hosts = hosts
    if (before === null || (before === '') !== (key === '')) {
      for (const scheme of NETWORK_SCHEMES) {
        try {
          if (key === '') entry.ses.protocol.handle(scheme, refuseNetwork)
          else if (before !== null) entry.ses.protocol.unhandle(scheme)
        } catch {
          // Some builds can't intercept every built-in scheme; the CSP and the lockdown still hold.
        }
      }
    }
    void entry.ses.setProxy({ proxyRules: DEAD_PROXY, proxyBypassRules: proxyBypass(hosts) }).catch(() => undefined)
  }

  const sessionFor = (packId: string, mode: PackMode = 'installed'): Session => {
    const key = `${mode}:${packId}`
    const existing = sessions.get(key)
    if (existing) return existing.ses
    if (!parsePackUrl(packUrl(packId))) throw new Error('This pack isn’t installed.')
    // A test run and a draft keep nothing: their partitions live in memory only.
    const partition = packPartition(packId, mode)
    const ses = electronSession.fromPartition(partition)
    ses.protocol.handle(PACK_SCHEME, (request) => servePack(deps.source, packId, request.url, mode, request.headers.get('range'), request.headers.get('accept')))
    try {
      ses.protocol.handle('file', refuseNetwork)
    } catch {
      // The lockdown still refuses file: addresses.
    }
    const entry: SessionEntry = { ses, packId, mode, hosts: [], applied: null }
    // The network is not part of a pack, except an app's own hosts: each scheme
    // refuses before anything leaves the machine, and sockets that never become
    // a request (preconnect, DNS prefetch) go to a proxy that isn't there.
    applyNetwork(entry)
    webRequest.lockdown(ses, (d) => {
      if (packRequestAllowed(packId, d.url)) return true
      if (!packDirectAllowed(entry.hosts, d.url)) return false
      if (deps.source.withinReach && !deps.source.withinReach(packId, mode, d.url)) return false
      deps.source.connected?.(packId, mode, d.url)
      return true
    }, {
      // The pack's keys go on requests to their hosts, and nowhere else (docs/apps.md › Keys); a request
      // leaving a pack page names the browser as its referrer (withPackReferer).
      onBeforeSendHeaders: (d) => {
        const named = withPackReferer(d.url, d.requestHeaders)
        const headers = deps.source.requestHeaders?.(packId, mode, d.url, named ?? d.requestHeaders) ?? named
        return headers ? { requestHeaders: headers } : null
      },
    })
    // A game's own pages may go full screen and lock the pointer; nothing else is ever granted.
    const gameAsks = (permission: string, url: string | undefined): boolean => {
      if (!GAME_PERMISSIONS.has(permission) || !url) return false
      const app = appOf(url, mode)
      return app?.packId === packId && app.kind === 'game'
    }
    permissionPolicy.addOverride((r) => (r.session === ses ? (gameAsks(r.permission, r.webContents?.getURL()) ? 'allow' : 'deny') : null))
    ses.setPermissionRequestHandler((wc, permission, callback) => callback(gameAsks(permission, wc.getURL())))
    ses.setPermissionCheckHandler((wc, permission) => gameAsks(permission, wc?.getURL()))
    ses.setDevicePermissionHandler(() => false)
    ses.on('will-download', (event, item) => {
      event.preventDefault()
      item.cancel()
    })
    try {
      ses.registerPreloadScript({ id: 'atelier-pack-bridge', type: 'frame', filePath: deps.preload })
    } catch (err) {
      log.warn('packs', 'The pack bridge preload could not be registered', { error: err instanceof Error ? err.message : String(err) })
    }
    deps.installSession()?.(ses, { private: true, partition })
    sessions.set(key, entry)
    return ses
  }

  const appOf = (url: string, mode: PackMode = 'installed'): { packId: string; appId: string; kind: PackApp['kind'] } | null => {
    const target = parsePackUrl(url)
    if (!target) return null
    const app = deps.source.appAt(target.packId, target.path, mode)
    return app ? { packId: target.packId, appId: app.id, kind: app.kind } : null
  }

  const prefs = (ses: Session): WebPreferences => ({
    session: ses,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    webviewTag: false,
    safeDialogs: true,
    spellcheck: false,
    navigateOnDragDrop: false,
    autoplayPolicy: 'user-gesture-required',
  })

  return {
    session: sessionFor,
    appOf,
    packOf(ses) {
      for (const entry of sessions.values()) if (entry.ses === ses) return { packId: entry.packId, mode: entry.mode }
      return null
    },
    viewPreferences: (packId, mode) => prefs(sessionFor(packId, mode)),
    preferencesFor(url) {
      const target = parsePackUrl(url)
      if (!target || !deps.isActive(target.packId)) return null
      return prefs(sessionFor(target.packId))
    },
    harden(contents, packId) {
      hardenPackLinks(contents, (details) => deps.windowOpen?.(contents, details))
      // No WebRTC path around the proxy (STUN and TURN servers are the other way out).
      contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
      const keep = (event: { preventDefault(): void; url: string }): void => {
        if (parsePackUrl(event.url)?.packId !== packId) event.preventDefault()
      }
      contents.on('will-navigate', keep)
      contents.on('will-redirect', keep)
      // A frame may show a page from one of this pack's app folders (an app's own help or levels, docs/apps.md); nothing else.
      // Panels can't frame anything at all: their CSP has frame-src 'none'.
      contents.on('will-frame-navigate', (event) => {
        if (!event.isMainFrame && appOf(event.url)?.packId !== packId) event.preventDefault()
      })
      contents.on('will-attach-webview', (event) => event.preventDefault())
    },
    refreshNetwork() {
      for (const entry of sessions.values()) applyNetwork(entry)
    },
    async clear(packId, mode = 'installed') {
      const ses = sessions.get(`${mode}:${packId}`)?.ses ?? (isTrial(mode) ? null : electronSession.fromPartition(packPartition(packId, mode)))
      if (!ses) return
      try {
        await ses.clearStorageData()
        await ses.clearCache()
      } catch {
        // Nothing stored yet.
      }
    },
  }
}
