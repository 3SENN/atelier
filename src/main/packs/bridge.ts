/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The bridge (docs/packs.md › The sandbox and the bridge): main's side of
// window.atelier. Every call arrives as one op from a pack's page or tool host;
// before anything runs, the sender must be the top frame of its own pack's
// address, the pack must be on (or a draft under test), the arguments must
// pass zod, and the op's permission must be granted. A refusal is logged to
// the pack's log and reaches the caller as a plain error.
import { BRAND_NAME } from '@shared/branding'
import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { z } from 'zod'
import { DECISION_REQUEST_SCHEMA, type DecisionRequest, type DecisionResult } from '@shared/decisions'
import { isSignInUrl } from '@shared/signInHosts'
import { pageTweakHost } from '@shared/tweaks'
import { WORLD_ID_PATTERN, parseWorldRef } from '@shared/worlds'
import { SERVER_LIMITS, SERVER_REQUEST_ID_PATTERN, SERVER_SOCKET_ID_PATTERN } from '@shared/localServer'
import { PACK_CONNECTION_ID_PATTERN, type PackConnectionValue } from '@shared/packConnections'
import { isTrial, type PackMode } from './sandbox'
import { decidePackLink, packLinkGesture, watchPackGestures, wouldOpenLine, type PackLinkVia } from './links'
import {
  PACK_AUTH_ACCOUNT_PATTERN,
  PACK_AUTH_ID_PATTERN,
  PACK_CONNECTOR_REF_PATTERN,
  PACK_DRAFT_MAX,
  PACK_ENV_NAME_PATTERN,
  PACK_EVENT_NAME_PATTERN,
  PACK_IPC,
  PACK_ITEM_ID_PATTERN,
  PACK_LIMITS,
  PACK_RENDER_LIMITS,
  PACK_SERVICE_METHOD_PATTERN,
  PACK_SERVICE_NAME_PATTERN,
  PACK_STATUS_TEXT_MAX,
  packCoversHost,
  packFetchAllowed,
  parsePackUrl,
  type PackAppStatus,
  type PackAuthState,
  type PackBridgeReply,
  type PackConnectorState,
  type PackLogLine,
  type PackManifest,
  type PackOptionalPermissions,
  type PackPageTheme,
} from '@shared/packs'

/** Scripts that read a page for a pack run in their own world, out of the page's reach. */
export const PACK_READ_WORLD = 1263

export interface PackContext {
  packId: string
  /** 'test': a draft running in test_pack's throwaway sandbox; 'draft': a draft running in the Studio, with the same limits. */
  mode: PackMode
  manifest: PackManifest
  /** Websites the person allowed under optionalPermissions.anyHost: reached only through atelier.fetch and atelier.render. */
  hosts?: readonly string[]
}

export interface BridgeDeps {
  /** The pack (or draft under test) a sender's session belongs to, while it may run. */
  contextOf(sender: WebContents): PackContext | null
  /** The web page a call acts on: the chat's tab for a tool, the window's last web tab for a panel. */
  targetFor(sender: WebContents, ctx: PackContext): WebContents | null
  /** Whether the sender is the pack's tool host (only it may serve tools). */
  isToolHost(sender: WebContents): boolean
  /** Whether the sender is a tool host running a background job now: nobody is there to answer a question. */
  inJob?(sender: WebContents): boolean
  storage: { read(ctx: PackContext): Record<string, unknown>; write(ctx: PackContext, data: Record<string, unknown>): void }
  log(ctx: PackContext, line: Omit<PackLogLine, 'at'>): void
  notify(ctx: PackContext, n: { title: string; body: string }): void
  ask(ctx: PackContext, prompt: string, system: string | null): Promise<string>
  copy(text: string): void
  open(url: string): void
  /** A draft in the Studio would have opened a link: say so on screen, since nothing opens before it is installed. */
  wouldOpen?(sender: WebContents, ctx: PackContext, href: string): void
  /** Whether the person just clicked or typed in the sender's page, using it up (links.ts; tests stub it). */
  gesture?(sender: WebContents): boolean
  /**
   * atelier.companion.draft: opens the person's companion beside the sender's
   * tab with `text` in a new chat's composer, marked as the pack's. Never sends.
   * Throws when the sender isn't the page in front of its window.
   */
  draft?(sender: WebContents, ctx: PackContext, text: string): void
  /**
   * What the installed version of a pack may already use, for a test run of its
   * draft: a test never gets more network or model access than you granted.
   */
  installedGrants(packId: string): { network: string[]; model: boolean } | null
  /** atelier.env: the pack's public values (docs/apps.md › Your own servers). */
  env?(ctx: PackContext): Record<string, string>
  /** The browser's look for a pack page at boot (PK-21). */
  theme?(): PackPageTheme
  /** Records a permission a pack just used (an organisation's audit log; a no-op without one). */
  audit?(ctx: PackContext, op: string, detail: string): void
  /** A request's headers with the pack's keys for its host, or null when nothing changes (atelier.fetch, hop by hop). */
  requestHeaders?(ctx: PackContext, url: string, headers: Record<string, string>, account?: string): Record<string, string> | null
  /** Connections (docs/studio.md › Connections): the usable ones, the origins they open, the reach check, and the Connect sheet. */
  connections?: {
    values(ctx: PackContext): PackConnectionValue[]
    origins(ctx: PackContext): string[]
    /**
     * Why an address is outside the pack's reach (after looking its name up), or null. `site`: a
     * website the person named (anyHost), which plain http may reach too; `render`: for
     * atelier.render, which loads public pages only, so only a pack that may reach anywhere renders.
     */
    refusal(ctx: PackContext, url: string, how?: { site?: boolean; render?: boolean }): Promise<string | null>
    setUp(sender: WebContents, ctx: PackContext, id: string | null): Promise<{ set: boolean }>
  }
  /** A pack page just started (its preload asked for its info): an app whose required connection isn't set gets the Connect sheet. */
  booted?(sender: WebContents, ctx: PackContext): void
  /** Edit mode (docs/studio.md › Edit mode and notes): what an app's page starts with, and what its edit overlay asks for. */
  content?: {
    page(sender: WebContents, ctx: PackContext): { content: unknown; edit: unknown }
    edit(sender: WebContents, ctx: PackContext, payload: unknown): Promise<{ ok: boolean; error?: string }>
  }
  /** The plugin model (docs/apps.md › Services, Events): checked against the manifests by the runtime. */
  plugin: {
    call(sender: WebContents, ctx: PackContext, service: string, method: string, input: unknown): Promise<unknown>
    provide(sender: WebContents, ctx: PackContext, services: string[]): void
    emit(sender: WebContents, ctx: PackContext, name: string, data: unknown): void
    listen(sender: WebContents, ctx: PackContext, names: string[]): void
    status(sender: WebContents, ctx: PackContext, status: PackAppStatus | null): void
    /** atelier.permissions.request: asks the person for some of the pack's optionalPermissions. */
    request(sender: WebContents, ctx: PackContext, asked: PackOptionalPermissions): Promise<{ granted: boolean }>
    /** atelier.permissions.has: whether all of that is allowed already, without asking. */
    has?(ctx: PackContext, asked: PackOptionalPermissions): { granted: boolean }
    /** atelier.render (permissions.render): a page it may reach, loaded in a hidden browser with no sign-ins. */
    render?(ctx: PackContext, url: string, options: { timeout?: number; device?: 'desktop' | 'mobile' }): Promise<PackRenderResult>
    /** atelier.jobs.run: runs one of the pack's background jobs soon (all of them without an id). */
    runJob?(ctx: PackContext, id: string | null): { queued: boolean }
    /** atelier.secrets: whether each key has a value (never the value), and asking the person for one. */
    secrets?: {
      status(ctx: PackContext): Record<string, boolean>
      request(sender: WebContents, ctx: PackContext, id: string): Promise<{ set: boolean }>
    }
    /** atelier.connectors: the person's connectors the pack names, as they set each tool. */
    connectors?: {
      status(ctx: PackContext): Record<string, PackConnectorState>
      tools(ctx: PackContext, ref: string): Array<{ name: string; title: string; description: string; readOnly: boolean; inputSchema: unknown }>
      call(sender: WebContents, ctx: PackContext, ref: string, tool: string, input: unknown): Promise<{ text: string; data: unknown; isError: boolean }>
      connect(sender: WebContents, ctx: PackContext, ref: string): null
    }
    /** atelier.auth: the pack's sign-ins (who is signed in, never a token), signing in in a tab, and signing out. */
    auth?: {
      status(ctx: PackContext): Promise<Record<string, PackAuthState>>
      signIn(sender: WebContents, ctx: PackContext, id: string): Promise<PackAuthState>
      signOut(ctx: PackContext, id: string, account?: string): PackAuthState
    }
    /** atelier.ai (docs/apps.md › Atelier as the AI engine): the model on the person's engine, within the pack's budget. */
    ai: {
      text(ctx: PackContext, r: AiRequest): Promise<string>
      json(ctx: PackContext, r: AiRequest & { schema: Record<string, unknown> }): Promise<unknown>
      /** atelier.ai.decide (docs/decisions.md): typed answers with probabilities. */
      /** `beforeClaude` charges the model budget when the decision model can't answer and the Claude engine does instead. */
      decide(ctx: PackContext, r: DecisionRequest, beforeClaude: (() => void) | null): Promise<{ answers: DecisionResult['answers']; model: string; source: DecisionResult['source'] }>
      /** A decision model is on, so a decide call costs next to nothing and uses its own, larger budget. */
      decidesOnModel(): boolean
      stream(sender: WebContents, ctx: PackContext, r: AiRequest, streamId: string): Promise<string>
      turn(sender: WebContents, ctx: PackContext, r: AiTurn): Promise<{ text: string; history: unknown[] }>
    }
    /** atelier.test.ready: the state a page reports for test_pack's playtest (kept only while a draft is under test). */
    testState(sender: WebContents, ctx: PackContext, state: unknown): void
    /** atelier.cast (docs/apps.md › The cast): the person's companions as characters; lines written in main. */
    cast(sender: WebContents, ctx: PackContext, op: 'cast.members' | 'cast.pick' | 'cast.speak', args: unknown[]): Promise<unknown>
    /** atelier.notifications: notifications set for later, fired while Atelier runs. */
    schedule(ctx: PackContext, op: 'notify.schedule' | 'notify.cancel' | 'notify.list', args: unknown[]): unknown
    /** atelier.files (docs/apps.md › Assets › Your own files): what the person picks, and nothing else on the disk. */
    files(sender: WebContents, ctx: PackContext, op: FilesOp, args: unknown[]): Promise<unknown>
    /** atelier.files.onOpen: the files waiting for the sender's app (PK-19); the page listens from now on. */
    opened(sender: WebContents, ctx: PackContext): unknown
    /** atelier.files.output: a file for the answer the pack is giving (PK-22); the placeholder to return in it. */
    output(ctx: PackContext, name: string, data: string | Uint8Array, type: string): unknown
    /** atelier.worlds (the world viewer) and atelier.world.context (an app opened from a world's place). */
    worlds?(sender: WebContents, ctx: PackContext, op: WorldsOp, args: unknown[]): Promise<unknown>
    /** atelier.server (docs/packs.md › A web server of its own): the app page's own web server, run by Atelier. */
    server?(sender: WebContents, ctx: PackContext, op: ServerOp, args: unknown[]): Promise<unknown>
    /** atelier.assets.active: what fills one of the pack's asset slots (null: the app's own files). */
    assets(sender: WebContents, ctx: PackContext, slot: string): { pack: string; packName: string; set: string; setName: string } | null
  }
  fetch?: typeof fetch
  /** Requests to websites granted under anyHost: public addresses only (siteFetch.ts). */
  siteFetch?: (url: string, init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<Response>
  now?: () => number
}

/** What atelier.render answers: where the page ended up, its status and title, and its HTML once scripts ran. */
export interface PackRenderResult {
  url: string
  status: number
  title: string
  html: string
  ms: number
}

export class BridgeRefusal extends Error {}

/** One atelier.ai request: the model tier the pack asks for, never a model name (Atelier maps tiers to models). */
export interface AiRequest {
  prompt: string
  system: string | null
  tier: 'fast' | 'smart'
  maxTokens: number
}

/** One message of an atelier.ai.session: the conversation so far is the page's, the tools are its own. */
export interface AiTurn {
  system: string | null
  tier: 'fast' | 'smart'
  tools: Array<{ name: string; description: string; input: Record<string, unknown> }>
  history: unknown[]
  text: string
  sessionId: string
}

const aiOptions = z.object({ system: z.string().max(8_000).optional(), tier: z.enum(['fast', 'smart']).optional(), maxTokens: z.number().int().min(1).max(8_000).optional() }).strict()
const aiId = z.string().regex(/^[A-Za-z0-9_-]{6,64}$/)

/** The atelier.worlds ops and atelier.world.context; the runtime answers them. */
export type WorldsOp = 'world.context' | 'worlds.list' | 'worlds.get' | 'worlds.save' | 'worlds.remove' | 'worlds.apps' | 'worlds.enter' | 'worlds.speak' | 'worlds.share' | 'worlds.find'
const worldRef = z.string().max(400).refine((r) => parseWorldRef(r) !== null, { error: 'is not a world ref' })
const worldPart = z.string().regex(WORLD_ID_PATTERN)

/** The atelier.files ops; the runtime answers them. */
export type FilesOp = 'files.open' | 'files.save' | 'files.folder' | 'files.list' | 'files.read' | 'files.write' | 'files.own'
const FILES_BYTES = 50 * 1024 * 1024
const fileData = z.union([z.string().max(FILES_BYTES), z.instanceof(Uint8Array).refine((d) => d.byteLength <= FILES_BYTES, { error: 'is larger than 50 MB' })])
const relPath = z.string().max(500)
const accept = z.array(z.string().regex(/^\.?[A-Za-z0-9]{1,12}$/)).max(30).optional()

/** The atelier.server ops; the runtime answers them. */
export type ServerOp = 'server.start' | 'server.stop' | 'server.status' | 'server.respond' | 'server.send' | 'server.close'
const socketId = z.string().regex(SERVER_SOCKET_ID_PATTERN)

const key = z.string().min(1).max(200)
const headerName = z.string().regex(/^[A-Za-z0-9-]{1,64}$/)
/** What atelier.permissions.request and .has take: some of the manifest's optionalPermissions, or websites under anyHost (in network). */
const permissionAsk = z
  .object({
    sites: z.array(z.string().max(260)).max(20).optional(),
    network: z.array(z.string().max(260)).max(20).optional(),
    notifications: z.boolean().optional(),
    model: z.boolean().optional(),
    clipboard: z.boolean().optional(),
  })
  .strict()

const ARGS = {
  'storage.get': z.tuple([key]),
  'storage.set': z.tuple([key, z.unknown()]),
  'storage.remove': z.tuple([key]),
  'storage.keys': z.tuple([]),
  'page.info': z.tuple([]),
  'page.text': z.tuple([]),
  'page.query': z.tuple([z.string().min(1).max(500)]),
  fetch: z.tuple([
    z.string().min(1).max(4096),
    z
      .object({
        method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']).optional(),
        headers: z.record(headerName, z.string().max(4096)).optional(),
        body: z.string().max(PACK_LIMITS.fetchBodyBytes).optional(),
        timeout: z.number().int().min(1_000).max(PACK_LIMITS.fetchTimeoutMaxMs).optional(),
        redirect: z.enum(['follow', 'manual']).optional(),
        maxBytes: z.number().int().min(1).max(PACK_LIMITS.fetchBytesMax).optional(),
        account: z.string().regex(PACK_AUTH_ACCOUNT_PATTERN).optional(),
      })
      .strict(),
  ]),
  render: z.tuple([z.string().min(1).max(4096), z.object({ timeout: z.number().int().min(1_000).max(PACK_RENDER_LIMITS.maxTimeoutMs).optional(), device: z.enum(['desktop', 'mobile']).optional() }).strict()]),
  'jobs.run': z.tuple([z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/).nullable()]),
  notify: z.tuple([z.object({ title: z.string().trim().min(1).max(120), body: z.string().max(500).optional() }).strict()]),
  'notify.schedule': z.tuple([z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), at: z.number().finite(), title: z.string().trim().min(1).max(120), body: z.string().max(500).optional() }).strict()]),
  'notify.cancel': z.tuple([z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)]),
  'notify.list': z.tuple([]),
  ask: z.tuple([z.string().trim().min(1).max(20_000), z.object({ system: z.string().max(4_000).optional() }).strict()]),
  'clipboard.write': z.tuple([z.string().max(100_000)]),
  open: z.tuple([z.string().min(1).max(4096)]),
  'companion.draft': z.tuple([z.string().trim().min(1).max(PACK_DRAFT_MAX)]),
  log: z.tuple([z.string().max(10_000)]),
  'services.call': z.tuple([z.string().regex(PACK_SERVICE_NAME_PATTERN), z.string().regex(PACK_SERVICE_METHOD_PATTERN), z.unknown()]),
  'services.provide': z.tuple([z.array(z.string().regex(PACK_SERVICE_NAME_PATTERN)).max(10)]),
  'events.emit': z.tuple([z.string().regex(PACK_EVENT_NAME_PATTERN), z.unknown()]),
  'events.on': z.tuple([z.array(z.string().max(80)).max(30)]),
  'assets.active': z.tuple([z.string().regex(PACK_ITEM_ID_PATTERN)]),
  'test.ready': z.tuple([z.unknown()]),
  'cast.members': z.tuple([]),
  'cast.pick': z.tuple([z.object({ max: z.number().int().min(1).max(8).optional(), title: z.string().max(120).optional() }).strict()]),
  'cast.speak': z.tuple([z.string().regex(/^[0-9a-f]{16}$/), z.object({ situation: z.string().trim().min(1).max(1_000), mood: z.string().max(60).optional() }).strict()]),
  'files.open': z.tuple([z.object({ accept, multiple: z.boolean().optional() }).strict()]),
  'files.save': z.tuple([z.string().trim().min(1).max(200), fileData]),
  'files.folder': z.tuple([]),
  'files.list': z.tuple([relPath]),
  'files.read': z.tuple([relPath]),
  'files.write': z.tuple([relPath, fileData]),
  'files.own': z.tuple([z.object({ accept, multiple: z.boolean().optional(), folder: z.boolean().optional(), note: z.string().max(300).optional() }).strict()]),
  'files.opened': z.tuple([]),
  'files.output': z.tuple([z.string().trim().min(1).max(200), fileData, z.string().max(100).regex(/^$|^[\w.+-]+\/[\w.+-]+$/)]),
  'ai.ask': z.tuple([z.string().trim().min(1).max(50_000), aiOptions]),
  'ai.json': z.tuple([z.string().trim().min(1).max(50_000), aiOptions.extend({ schema: z.record(z.string(), z.unknown()) })]),
  'ai.stream': z.tuple([z.string().trim().min(1).max(50_000), aiOptions, aiId]),
  // DC-07: typed questions about a state, answered by the decision model when one is on, otherwise the person's Claude engine.
  'ai.decide': z.tuple([DECISION_REQUEST_SCHEMA.shape.state, DECISION_REQUEST_SCHEMA.shape.questions]),
  'ai.turn': z.tuple([
    z
      .object({
        system: z.string().max(8_000).optional(),
        tier: z.enum(['fast', 'smart']).optional(),
        tools: z.array(z.object({ name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/), description: z.string().max(2_000), input: z.record(z.string(), z.unknown()) }).strict()).max(20),
      })
      .strict(),
    z.array(z.unknown()).max(200),
    z.string().max(50_000),
    aiId,
  ]),
  'world.context': z.tuple([]),
  'worlds.list': z.tuple([]),
  'worlds.get': z.tuple([worldRef]),
  'worlds.save': z.tuple([z.record(z.string(), z.unknown()), z.object({ copy: z.boolean().optional() }).strict()]),
  'worlds.remove': z.tuple([worldRef]),
  'worlds.apps': z.tuple([]),
  'worlds.enter': z.tuple([worldRef, worldPart]),
  'worlds.speak': z.tuple([worldRef, worldPart, z.object({ situation: z.string().trim().min(1).max(1_000), mood: z.string().max(60).optional() }).strict()]),
  'worlds.share': z.tuple([worldRef]),
  'worlds.find': z.tuple([z.string().regex(/^[a-z0-9][a-z0-9-]{1,31}$/)]),
  'secrets.status': z.tuple([]),
  'secrets.request': z.tuple([z.string().regex(PACK_ENV_NAME_PATTERN)]),
  'auth.status': z.tuple([]),
  'auth.signIn': z.tuple([z.string().regex(PACK_AUTH_ID_PATTERN)]),
  'auth.signOut': z.tuple([z.string().regex(PACK_AUTH_ID_PATTERN), z.string().regex(PACK_AUTH_ACCOUNT_PATTERN).optional()]),
  'connections.get': z.tuple([z.string().regex(PACK_CONNECTION_ID_PATTERN)]),
  'connections.all': z.tuple([]),
  'connections.setUp': z.tuple([z.string().regex(PACK_CONNECTION_ID_PATTERN).nullable().optional()]),
  'connectors.status': z.tuple([]),
  'connectors.tools': z.tuple([z.string().regex(PACK_CONNECTOR_REF_PATTERN)]),
  'connectors.call': z.tuple([z.string().regex(PACK_CONNECTOR_REF_PATTERN), z.string().min(1).max(128), z.unknown().optional()]),
  'connectors.connect': z.tuple([z.string().regex(PACK_CONNECTOR_REF_PATTERN)]),
  'permissions.request': z.tuple([permissionAsk]),
  'permissions.has': z.tuple([permissionAsk]),
  'server.start': z.tuple([
    z
      .object({
        lan: z.boolean().optional(),
        root: z.string().min(1).max(200).optional(),
        token: z.boolean().optional(),
        maxConnections: z.number().int().min(1).max(SERVER_LIMITS.connections).optional(),
      })
      .strict(),
  ]),
  'server.stop': z.tuple([]),
  'server.status': z.tuple([]),
  'server.respond': z.tuple([
    z.string().regex(SERVER_REQUEST_ID_PATTERN),
    z
      .object({
        status: z.number().int().min(200).max(599).optional(),
        headers: z
          .record(headerName, z.string().max(2_000))
          .refine((h) => Object.keys(h).length <= 30, { error: 'has more than 30 headers' })
          .optional(),
        body: z.string().max(SERVER_LIMITS.responseBytes).nullable().optional(),
      })
      .strict(),
  ]),
  'server.send': z.tuple([z.union([z.literal('*'), z.array(socketId).max(SERVER_LIMITS.connections)]), z.string().max(SERVER_LIMITS.outBytes)]),
  'server.close': z.tuple([socketId, z.number().int().refine((c) => c === 1000 || (c >= 4000 && c <= 4999), { error: 'is 1000 or 4000 to 4999' }).optional()]),
  'status.set': z.tuple([
    z
      .object({
        text: z.string().max(PACK_STATUS_TEXT_MAX).nullable().optional(),
        badge: z.number().int().min(0).max(999).nullable().optional(),
        progress: z.number().min(0).max(1).nullable().optional(),
      })
      .strict()
      .nullable(),
  ]),
} as const

export type BridgeOp = keyof typeof ARGS

/** Ops that use a permission or reach outside the pack: what an audit log records. */
const AUDITED = new Set<string>(['fetch', 'open', 'companion.draft', 'ask', 'ai.ask', 'ai.json', 'ai.decide', 'ai.stream', 'ai.turn', 'cast.speak', 'worlds.speak', 'notify', 'notify.schedule', 'clipboard.write', 'page.info', 'page.text', 'page.query', 'files.open', 'files.save', 'files.folder', 'files.read', 'files.write', 'files.own', 'services.call', 'secrets.request', 'auth.signIn', 'auth.signOut', 'connectors.call', 'permissions.request', 'worlds.share', 'server.start', 'render', 'jobs.run'])
const hostOf = (url: unknown): string => {
  try {
    return new URL(String(url)).host
  } catch {
    return ''
  }
}

/** Every op the bridge answers; atelier_inspect's catalog lists each (a test checks). */
export const BRIDGE_OPS: readonly string[] = Object.keys(ARGS)

/** Request headers a pack can't set: they'd claim another origin or carry your sign-ins. */
const FORBIDDEN_HEADERS = /^(cookie|cookie2|host|origin|referer|connection|content-length|keep-alive|te|trailer|transfer-encoding|upgrade|via|proxy-.*|sec-.*|authorization-atelier.*)$/i

const MODEL_CALLS_PER_HOUR = 60
const MODEL_CALLS_PER_DAY = 500
/** atelier.ai.decide on a decision model: a tiny fraction of a model call, so ten times the budget. On Claude it counts as a model call. */
const DECISIONS_PER_HOUR = 600
const DECISIONS_PER_DAY = 5_000

export interface Bridge {
  run(sender: WebContents, ctx: PackContext, op: string, args: unknown[]): Promise<unknown>
  /**
   * A pack page's own target=_blank link or window.open (the sandbox's
   * window-open handler, which denies the window): opens the address in a new
   * tab when atelier.open would, after a click (links.ts).
   */
  windowOpen(contents: WebContents, details: { url: string }): Promise<void>
  dispose(): void
}

export function createBridge(deps: BridgeDeps): Bridge {
  const now = deps.now ?? Date.now
  const asks = new Map<string, number[]>()
  const opens = new Map<string, number[]>()
  const doFetch = deps.fetch ?? fetch

  const rate = (map: Map<string, number[]>, id: string, max: number, windowMs: number): boolean => {
    const at = now()
    const recent = (map.get(id) ?? []).filter((t) => at - t < windowMs)
    if (recent.length >= max) return false
    recent.push(at)
    map.set(id, recent)
    return true
  }

  /** The hosts atelier.fetch may reach: the pack's own list, and in a test only what its installed version may already reach (or this computer). */
  const networkFor = (ctx: PackContext): string[] => {
    const own = ctx.manifest.permissions.network
    // The connections the person (or the organisation) filled, as exact origins (docs/studio.md › Connections).
    const connected = deps.connections?.origins(ctx) ?? []
    if (!isTrial(ctx.mode)) return [...own, ...connected]
    const granted = deps.installedGrants(ctx.packId)?.network ?? []
    return [...own.filter((h) => h === 'localhost' || h === '127.0.0.1' || granted.includes(h)), ...connected]
  }

  /** Every model call of a pack counts, atelier.ask and each round of a session alike: 60 an hour and 500 a day (starting values). */
  const budget = (ctx: PackContext, op: string): void => {
    if (!rate(asks, `${ctx.packId}:hour`, MODEL_CALLS_PER_HOUR, 60 * 60_000)) refuse(ctx, op, `A pack can use the model ${MODEL_CALLS_PER_HOUR} times an hour.`)
    if (!rate(asks, `${ctx.packId}:day`, MODEL_CALLS_PER_DAY, 24 * 60 * 60_000)) refuse(ctx, op, `A pack can use the model ${MODEL_CALLS_PER_DAY} times a day.`)
  }

  const refuse = (ctx: PackContext, op: string, why: string): never => {
    deps.log(ctx, { level: 'warn', source: 'bridge', message: `${op} refused: ${why}` })
    throw new BridgeRefusal(why)
  }

  const gestureOf = (sender: WebContents): boolean => (deps.gesture ? deps.gesture(sender) : packLinkGesture(sender))

  /**
   * atelier.open and a page's own links (links.ts decides): a host the pack may
   * send requests to also passes the reach check; a draft opens nothing and
   * logs what would; 5 tabs a minute between them. Answers the host opened.
   */
  const openLink = async (sender: WebContents, ctx: PackContext, op: 'open' | 'link', url: string, via: PackLinkVia): Promise<string | null> => {
    const p = ctx.manifest.permissions
    const decision = decidePackLink({ url, via, links: p.links, network: [...p.network, ...(deps.connections?.origins(ctx) ?? [])], trial: isTrial(ctx.mode), gesture: () => gestureOf(sender) })
    if (decision.action === 'refuse') return refuse(ctx, op, decision.why)
    if (decision.named) {
      const outside = await deps.connections?.refusal(ctx, decision.href)
      if (outside) return refuse(ctx, op, outside)
    }
    if (decision.action === 'would-open') {
      deps.log(ctx, { level: 'info', source: 'bridge', message: wouldOpenLine(decision.href) })
      if (ctx.mode === 'draft') deps.wouldOpen?.(sender, ctx, decision.href)
      return null
    }
    if (!rate(opens, ctx.packId, PACK_LIMITS.opensPerMinute, 60_000)) return refuse(ctx, op, `A pack can open ${PACK_LIMITS.opensPerMinute} tabs a minute.`)
    deps.open(decision.href)
    return new URL(decision.href).host
  }

  /** Why this pack may not read a page at `url`, or null when it may. */
  const unreadable = (ctx: PackContext, url: string): string | null => {
    const host = pageTweakHost(url)
    if (!host || isSignInUrl(url)) return 'Packs can’t read this page.'
    if (!packCoversHost(ctx.manifest.permissions.sites, host)) return `${host} is not in this pack’s sites.`
    return null
  }

  /**
   * Runs a read in the target page if this pack may read it. The address is
   * checked before, and again from inside the script, so a page that moved on
   * (a redirect, a click) in between is never read.
   */
  const readPage = async (sender: WebContents, ctx: PackContext, op: string, body: string): Promise<unknown> => {
    const target = deps.targetFor(sender, ctx)
    if (!target || target.isDestroyed()) return refuse(ctx, op, 'There is no web page open to read.')
    const before = unreadable(ctx, target.getURL())
    if (before) return refuse(ctx, op, before)
    if (target.isLoadingMainFrame()) return refuse(ctx, op, 'The page is still loading. Try again once it has loaded.')
    const result = (await target.executeJavaScriptInIsolatedWorld(PACK_READ_WORLD, [{ code: `(() => { const href = location.href; const value = (() => { ${body} })(); return { href, value } })()` }])) as { href?: unknown; value?: unknown } | null
    const href = typeof result?.href === 'string' ? result.href : ''
    const after = unreadable(ctx, href)
    if (after) return refuse(ctx, op, after)
    return result?.value
  }

  const run = async (sender: WebContents, ctx: PackContext, op: string, raw: unknown[]): Promise<unknown> => {
    if (!Object.hasOwn(ARGS, op)) return refuse(ctx, op, `atelier has no ${op}.`)
    const parsed = ARGS[op as BridgeOp].safeParse(raw)
    if (!parsed.success) return refuse(ctx, op, `The arguments are wrong: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'args'} ${i.message}`).join('; ')}`)
    const args = parsed.data as unknown[]
    const p = ctx.manifest.permissions
    switch (op as BridgeOp) {
      case 'storage.get':
        return deps.storage.read(ctx)[args[0] as string] ?? null
      case 'storage.set': {
        const data = deps.storage.read(ctx)
        let value: unknown
        try {
          value = JSON.parse(JSON.stringify(args[1] ?? null))
        } catch {
          return refuse(ctx, op, 'Only what JSON can hold can be stored.')
        }
        data[args[0] as string] = value
        try {
          deps.storage.write(ctx, data)
        } catch (err) {
          return refuse(ctx, op, err instanceof Error ? err.message : String(err))
        }
        return null
      }
      case 'storage.remove': {
        const data = deps.storage.read(ctx)
        delete data[args[0] as string]
        deps.storage.write(ctx, data)
        return null
      }
      case 'storage.keys':
        return Object.keys(deps.storage.read(ctx))
      case 'page.info': {
        const target = deps.targetFor(sender, ctx)
        if (!target || target.isDestroyed()) return null
        const url = target.getURL()
        const host = pageTweakHost(url)
        if (!host || isSignInUrl(url) || !packCoversHost(p.sites, host)) return null
        return { url, title: target.getTitle(), host }
      }
      case 'page.text': {
        const text = await readPage(sender, ctx, op, `return (document.body ? document.body.innerText : '').slice(0, ${PACK_LIMITS.pageTextChars})`)
        return typeof text === 'string' ? text : ''
      }
      case 'page.query': {
        const result = await readPage(sender, ctx, op, `try { return Array.from(document.querySelectorAll(${JSON.stringify(args[0])})).slice(0, ${PACK_LIMITS.queryMatches}).map((e) => (e.innerText || e.textContent || '').trim().slice(0, 2000)) } catch (err) { return { error: 'That selector is not valid.' } }`)
        if (result && typeof result === 'object' && !Array.isArray(result)) return refuse(ctx, op, (result as { error: string }).error)
        return Array.isArray(result) ? result.filter((r) => typeof r === 'string') : []
      }
      case 'fetch': {
        const [url, init] = args as [string, PackFetchInit]
        const network = networkFor(ctx)
        const sites = ctx.mode === 'installed' ? (ctx.hosts ?? []) : []
        if (network.length === 0 && sites.length === 0) return refuse(ctx, op, isTrial(ctx.mode) ? 'Before it is installed, atelier.fetch reaches only this computer and hosts an installed version of this pack may already use.' : 'This pack has no network permission.')
        return packFetch({
          url,
          init,
          network,
          sites,
          siteFetch: deps.siteFetch,
          doFetch,
          refuse: (why) => refuse(ctx, op, why),
          headersFor: deps.requestHeaders ? (at, h) => deps.requestHeaders?.(ctx, at, h, init.account) ?? null : undefined,
          refusal: deps.connections ? (at, site) => deps.connections?.refusal(ctx, at, { site }) ?? Promise.resolve(null) : undefined,
          now,
        })
      }
      case 'render': {
        if (!p.render || !deps.plugin.render) return refuse(ctx, op, 'This pack has no render permission.')
        if (isTrial(ctx.mode)) return refuse(ctx, op, 'atelier.render doesn’t run before the pack is installed.')
        const [url, options] = args as [string, { timeout?: number; device?: 'desktop' | 'mobile' }]
        // Only pages it may already reach: a host from its list, or a website the person allowed.
        const site = !packFetchAllowed(networkFor(ctx), url) && siteAllowed(ctx.hosts ?? [], url)
        if (!site && !packFetchAllowed(networkFor(ctx), url)) return refuse(ctx, op, `${hostOf(url) || 'That address'} is not a host this pack may reach.`)
        // And only within the pack's reach (docs/studio.md › Connections), like every other way out.
        const outside = await deps.connections?.refusal(ctx, url, { site, render: true })
        if (outside) return refuse(ctx, op, outside)
        return deps.plugin.render(ctx, url, options)
      }
      case 'jobs.run': {
        if (!deps.plugin.runJob || (ctx.manifest.contributes.jobs?.length ?? 0) === 0) return refuse(ctx, op, 'This pack has no background jobs.')
        const [id] = args as [string | null]
        if (id !== null && !ctx.manifest.contributes.jobs?.some((j) => j.id === id)) return refuse(ctx, op, `There is no job "${id}" in contributes.jobs.`)
        return deps.plugin.runJob(ctx, id)
      }
      case 'connections.get':
        return deps.connections?.values(ctx).find((c) => c.id === args[0]) ?? null
      case 'connections.all':
        return deps.connections?.values(ctx) ?? []
      case 'connections.setUp': {
        const want = (args[0] as string | null | undefined) ?? null
        if (want !== null && !(ctx.manifest.connections ?? []).some((c) => c.id === want)) return refuse(ctx, op, `${want} is not one of this pack’s connections.`)
        if ((ctx.manifest.connections?.length ?? 0) === 0) return refuse(ctx, op, 'This pack names no connections.')
        if (!deps.connections || ctx.mode === 'test') return { set: false }
        return deps.connections.setUp(sender, ctx, want)
      }
      case 'notify': {
        if (!p.notifications) return refuse(ctx, op, 'This pack has no notifications permission.')
        const n = args[0] as { title: string; body?: string }
        deps.notify(ctx, { title: n.title, body: n.body ?? '' })
        return null
      }
      case 'ask': {
        if (!p.model) return refuse(ctx, op, 'This pack has no model permission.')
        // A test never spends your model account on a pack you haven't allowed to: it gets a stand-in answer.
        if (isTrial(ctx.mode) && !deps.installedGrants(ctx.packId)?.model) return '[Not installed yet: atelier.ask doesn’t run in a draft of a pack you haven’t allowed to ask the model. This stands in for its answer.]'
        budget(ctx, op)
        const [prompt, options] = args as [string, { system?: string }]
        deps.log(ctx, { level: 'info', source: 'bridge', message: `ask (${prompt.length} characters)` })
        return deps.ask(ctx, prompt, options.system?.trim() || null)
      }
      case 'ai.decide': {
        if (!p.model) return refuse(ctx, op, 'This pack has no model permission.')
        if (isTrial(ctx.mode) && !deps.installedGrants(ctx.packId)?.model) return null
        const onModel = deps.plugin.ai.decidesOnModel()
        if (onModel) {
          if (!rate(asks, `${ctx.packId}:decide-hour`, DECISIONS_PER_HOUR, 60 * 60_000)) refuse(ctx, op, `A pack can ask ${DECISIONS_PER_HOUR} quick decisions an hour.`)
          if (!rate(asks, `${ctx.packId}:decide-day`, DECISIONS_PER_DAY, 24 * 60 * 60_000)) refuse(ctx, op, `A pack can ask ${DECISIONS_PER_DAY} quick decisions a day.`)
        } else {
          budget(ctx, op)
        }
        const [state, questions] = args as [DecisionRequest['state'], DecisionRequest['questions']]
        deps.log(ctx, { level: 'info', source: 'bridge', message: `ai.decide (${Object.keys(questions).length} questions)` })
        // An unreachable or rate-limited decision model hands the call to the Claude engine, which costs a model call.
        return deps.plugin.ai.decide(ctx, { state, questions }, onModel ? () => budget(ctx, op) : null)
      }
      case 'ai.ask':
      case 'ai.json':
      case 'ai.stream':
      case 'ai.turn': {
        if (!p.model) return refuse(ctx, op, 'This pack has no model permission.')
        if (isTrial(ctx.mode) && !deps.installedGrants(ctx.packId)?.model) return op === 'ai.turn' ? { text: '[Not installed yet: atelier.ai doesn’t run in a draft of a pack you haven’t allowed to use the model.]', history: [] } : op === 'ai.json' ? null : '[Not installed yet: atelier.ai doesn’t run in a draft of a pack you haven’t allowed to use the model. This stands in for its answer.]'
        budget(ctx, op)
        if (op === 'ai.turn') {
          const [def, history, text, sessionId] = args as [{ system?: string; tier?: 'fast' | 'smart'; tools: AiTurn['tools'] }, unknown[], string, string]
          deps.log(ctx, { level: 'info', source: 'bridge', message: `ai.turn (${text.length} characters, ${def.tools.length} tools)` })
          return deps.plugin.ai.turn(sender, ctx, { system: def.system?.trim() || null, tier: def.tier ?? 'fast', tools: def.tools, history, text, sessionId })
        }
        const [prompt, options, streamId] = args as [string, { system?: string; tier?: 'fast' | 'smart'; maxTokens?: number; schema?: Record<string, unknown> }, string | undefined]
        const r: AiRequest = { prompt, system: options.system?.trim() || null, tier: options.tier ?? 'fast', maxTokens: options.maxTokens ?? 2_000 }
        deps.log(ctx, { level: 'info', source: 'bridge', message: `${op} (${prompt.length} characters)` })
        if (op === 'ai.json') return deps.plugin.ai.json(ctx, { ...r, schema: options.schema ?? {} })
        if (op === 'ai.stream') return deps.plugin.ai.stream(sender, ctx, r, streamId as string)
        return deps.plugin.ai.text(ctx, r)
      }
      case 'notify.schedule':
      case 'notify.cancel':
      case 'notify.list':
        if (!p.notifications) return refuse(ctx, op, 'This pack has no notifications permission.')
        if (isTrial(ctx.mode)) return op === 'notify.list' ? [] : null
        return deps.plugin.schedule(ctx, op as 'notify.schedule' | 'notify.cancel' | 'notify.list', args)
      case 'clipboard.write': {
        if (!p.clipboard) return refuse(ctx, op, 'This pack has no clipboard permission.')
        deps.copy(args[0] as string)
        return null
      }
      case 'open':
        // An address can carry what a pack read: hosts it may send requests to, or any website with permissions.links "any" from a click (links.ts).
        await openLink(sender, ctx, 'open', args[0] as string, 'open')
        return null
      case 'companion.draft': {
        // The text only waits in a new chat's composer: the person reads it and sends it, and the pack hears nothing back.
        if (!p.companion) return refuse(ctx, op, 'This pack has no companion permission.')
        if (deps.isToolHost(sender)) return refuse(ctx, op, 'Only an app’s or panel’s page can hand your companion a question.')
        if (isTrial(ctx.mode)) return null
        if (!deps.draft) return refuse(ctx, op, 'Your companion can’t take a question from here.')
        if (!rate(opens, `${ctx.packId}:draft`, PACK_LIMITS.opensPerMinute, 60_000)) return refuse(ctx, op, `A pack can hand your companion ${PACK_LIMITS.opensPerMinute} questions a minute.`)
        try {
          deps.draft(sender, ctx, args[0] as string)
        } catch (err) {
          return refuse(ctx, op, err instanceof Error ? err.message : String(err))
        }
        return null
      }
      case 'log':
        deps.log(ctx, { level: 'info', source: deps.isToolHost(sender) ? 'tool' : 'panel', message: args[0] as string })
        return null
      case 'services.call': {
        const [service, method, input] = args as [string, string, unknown]
        return deps.plugin.call(sender, ctx, service, method, input)
      }
      case 'services.provide':
        deps.plugin.provide(sender, ctx, args[0] as string[])
        return null
      case 'events.emit':
        deps.plugin.emit(sender, ctx, args[0] as string, args[1])
        return null
      case 'events.on':
        deps.plugin.listen(sender, ctx, args[0] as string[])
        return null
      case 'test.ready':
        if (ctx.mode === 'test') deps.plugin.testState(sender, ctx, args[0]) // the playtest's state only
        return null
      case 'cast.members':
      case 'cast.pick':
        if (isTrial(ctx.mode)) return []
        return deps.plugin.cast(sender, ctx, op as 'cast.members' | 'cast.pick' | 'cast.speak', args)
      case 'cast.speak':
        if (!p.model || !p.speak) return refuse(ctx, op, 'This pack has no speak permission (it needs model and speak).')
        if (isTrial(ctx.mode)) return '[Not installed yet: a companion’s line stands in here.]'
        budget(ctx, op)
        return deps.plugin.cast(sender, ctx, op as 'cast.members' | 'cast.pick' | 'cast.speak', args)
      case 'files.open':
      case 'files.save':
      case 'files.folder':
      case 'files.list':
      case 'files.read':
      case 'files.write':
      case 'files.own':
        if (!p.files) return refuse(ctx, op, 'This pack has no files permission.')
        if (ctx.mode === 'test') return refuse(ctx, op, 'atelier.files isn’t used in test_pack: nobody is there to pick a file.')
        // In the Studio the person is there: a draft may ask them for a file, or to save one, but gets no folder of theirs.
        if (ctx.mode === 'draft' && op !== 'files.open' && op !== 'files.save') return refuse(ctx, op, 'Before it is installed, an app only opens and saves the files the person picks (atelier.files.open and save).')
        return deps.plugin.files(sender, ctx, op as FilesOp, args)
      // PK-19: what the person sent the app. No permission: they chose to send it, and only an app's own page gets it.
      case 'files.opened':
        if (isTrial(ctx.mode)) return []
        return deps.plugin.opened(sender, ctx)
      // PK-22: a file for a service's or tool's answer. Nothing leaves the pack by it on its own: only the caller of
      // the call it answers gets the file, so it needs no permission.
      case 'files.output':
        return deps.plugin.output(ctx, args[0] as string, args[1] as string | Uint8Array, args[2] as string)
      case 'assets.active':
        return deps.plugin.assets(sender, ctx, args[0] as string)
      case 'permissions.request':
        if (deps.inJob?.(sender)) return refuse(ctx, op, 'A background job can’t ask for permissions: nobody is there to answer. Ask from the app’s page, and check with atelier.permissions.has here.')
        return deps.plugin.request(sender, ctx, args[0] as PackOptionalPermissions)
      case 'permissions.has':
        return deps.plugin.has?.(ctx, args[0] as PackOptionalPermissions) ?? { granted: false }
      case 'world.context':
        if (isTrial(ctx.mode) || !deps.plugin.worlds) return null
        return deps.plugin.worlds(sender, ctx, 'world.context', args)
      case 'worlds.list':
      case 'worlds.get':
      case 'worlds.save':
      case 'worlds.remove':
      case 'worlds.apps':
      case 'worlds.enter':
      case 'worlds.speak':
      case 'worlds.share':
      case 'worlds.find':
        if (!p.worlds || !deps.plugin.worlds) return refuse(ctx, op, 'This pack has no worlds permission.')
        // A test reads worlds but never changes, opens or shares one.
        if (isTrial(ctx.mode) && op !== 'worlds.list' && op !== 'worlds.get' && op !== 'worlds.apps') return refuse(ctx, op, 'Before it is installed, atelier.worlds only reads.')
        if (op === 'worlds.speak') {
          if (!p.model || !p.speak) return refuse(ctx, op, 'Residents speak through the model: this pack needs model and speak.')
          budget(ctx, op)
        }
        return deps.plugin.worlds(sender, ctx, op as WorldsOp, args)
      case 'secrets.status':
        return deps.plugin.secrets?.status(ctx) ?? {}
      case 'secrets.request':
        if (!deps.plugin.secrets) return refuse(ctx, op, 'Keys aren’t available here.')
        return deps.plugin.secrets.request(sender, ctx, args[0] as string)
      case 'connectors.status':
      case 'connectors.tools':
      case 'connectors.call':
      case 'connectors.connect': {
        const refs = ctx.manifest.permissions.connectors ?? []
        if (op === 'connectors.status') return isTrial(ctx.mode) || !deps.plugin.connectors ? Object.fromEntries(refs.map((r) => [r, { connected: false, name: null }])) : deps.plugin.connectors.status(ctx)
        const ref = args[0] as string
        if (!refs.includes(ref)) return refuse(ctx, op, `${ref} is not in this pack’s permissions.connectors.`)
        if (!deps.plugin.connectors) return refuse(ctx, op, 'Connectors aren’t available here.')
        if (isTrial(ctx.mode)) return op === 'connectors.tools' ? [] : refuse(ctx, op, 'Before it is installed, apps use no connectors: atelier.connectors.status() says none is connected.')
        if (op === 'connectors.tools') return deps.plugin.connectors.tools(ctx, ref)
        if (op === 'connectors.connect') return deps.plugin.connectors.connect(sender, ctx, ref)
        return deps.plugin.connectors.call(sender, ctx, ref, args[1] as string, args[2] ?? {})
      }
      case 'auth.status':
        return deps.plugin.auth?.status(ctx) ?? {}
      case 'auth.signIn':
      case 'auth.signOut': {
        if (!deps.plugin.auth) return refuse(ctx, op, 'Sign-ins aren’t available here.')
        if (isTrial(ctx.mode)) return refuse(ctx, op, 'Before it is installed, nobody signs in: atelier.auth.status() says signed out.')
        const id = args[0] as string
        if (!(ctx.manifest.auth ?? []).some((a) => a.id === id)) return refuse(ctx, op, `${id} is not in this pack’s auth.`)
        return op === 'auth.signIn' ? deps.plugin.auth.signIn(sender, ctx, id) : deps.plugin.auth.signOut(ctx, id, args[1] as string | undefined)
      }
      case 'server.start':
      case 'server.stop':
      case 'server.status':
      case 'server.respond':
      case 'server.send':
      case 'server.close': {
        const server = p.server
        if (!server) return refuse(ctx, op, 'This pack has no server permission: add "server": {} to permissions.')
        if (op === 'server.start' && (args[0] as { lan?: boolean }).lan === true && !server.lan) return refuse(ctx, op, 'This pack may only serve this computer: permissions.server has no "lan": true.')
        if (op === 'server.start' && (args[0] as { lan?: boolean }).lan === true && isTrial(ctx.mode)) return refuse(ctx, op, 'Before it is installed, a server runs on this computer only.')
        if (!deps.plugin.server) return refuse(ctx, op, 'Web servers aren’t available here.')
        return deps.plugin.server(sender, ctx, op as ServerOp, args)
      }
      case 'status.set': {
        const s = args[0] as { text?: string | null; badge?: number | null; progress?: number | null } | null
        deps.plugin.status(sender, ctx, s ? { text: s.text?.trim() || null, badge: s.badge ?? null, progress: s.progress ?? null } : null)
        return null
      }
    }
  }

  const onInvoke = async (event: IpcMainInvokeEvent, payload: unknown): Promise<PackBridgeReply> => {
    const ctx = checkSender(event, deps)
    if (!ctx) return { ok: false, error: `${BRAND_NAME} refused this call.` }
    const message = z.object({ op: z.string().max(40), args: z.array(z.unknown()).max(5) }).safeParse(payload)
    if (!message.success) return { ok: false, error: `${BRAND_NAME} refused this call.` }
    try {
      const value = await run(event.sender, ctx, message.data.op, message.data.args)
      const op = message.data.op
      if (deps.audit && AUDITED.has(op)) deps.audit(ctx, op, op === 'fetch' || op === 'open' ? hostOf(message.data.args[0]) : op === 'services.call' ? String(message.data.args[0] ?? '') : op === 'connectors.call' ? `${String(message.data.args[0] ?? '')} ${String(message.data.args[1] ?? '')}` : '')
      return { ok: true, value }
    } catch (err) {
      if (!(err instanceof BridgeRefusal)) deps.log(ctx, { level: 'error', source: 'bridge', message: `${message.data.op} failed: ${err instanceof Error ? err.message : String(err)}` })
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  const onInfo = (event: IpcMainEvent): void => {
    const ctx = checkSender(event, deps)
    let content: { content: unknown; edit: unknown } | null = null
    if (ctx && deps.content) {
      try {
        content = deps.content.page(event.sender, ctx)
      } catch (err) {
        deps.log(ctx, { level: 'warn', source: 'bridge', message: `content: ${err instanceof Error ? err.message : String(err)}` })
      }
    }
    event.returnValue = ctx ? { id: ctx.packId, name: ctx.manifest.name, version: ctx.manifest.version, env: deps.env?.(ctx) ?? {}, ...(deps.theme ? { theme: deps.theme() } : {}), ...(content ?? {}) } : null
    // A link out needs a click in the page (links.ts): every pack page's clicks are noted from its start.
    if (ctx && !deps.gesture) watchPackGestures(event.sender)
    if (ctx && deps.booted) {
      const sender = event.sender
      setTimeout(() => {
        if (!sender.isDestroyed()) deps.booted?.(sender, ctx)
      }, 0)
    }
  }

  // Edit mode's overlay: only the top frame of an app's own page, and only while edit mode is on for it (the editor checks).
  const onEdit = async (event: IpcMainInvokeEvent, payload: unknown): Promise<{ ok: boolean; error?: string }> => {
    const ctx = checkSender(event, deps)
    if (!ctx || !deps.content) return { ok: false }
    return deps.content.edit(event.sender, ctx, payload)
  }

  /** A page's own link: the gesture is read now, before anything waits; a refusal is only logged. */
  const windowOpen = async (contents: WebContents, details: { url: string }): Promise<void> => {
    const ctx = deps.contextOf(contents)
    if (!ctx) return
    try {
      const host = await openLink(contents, ctx, 'link', details.url, 'window')
      if (host !== null) deps.audit?.(ctx, 'open', host)
    } catch (err) {
      if (!(err instanceof BridgeRefusal)) deps.log(ctx, { level: 'error', source: 'bridge', message: `link failed: ${err instanceof Error ? err.message : String(err)}` })
    }
  }

  ipcMain.handle(PACK_IPC.bridge, onInvoke)
  ipcMain.handle(PACK_IPC.edit, onEdit)
  ipcMain.on(PACK_IPC.info, onInfo)
  return {
    run,
    windowOpen,
    dispose() {
      ipcMain.removeHandler(PACK_IPC.bridge)
      ipcMain.removeHandler(PACK_IPC.edit)
      ipcMain.off(PACK_IPC.info, onInfo)
    },
  }
}

/** The pack context of a sender that is the top frame of its own pack's page, or null. */
export function checkSender(event: { sender: WebContents; senderFrame: unknown }, deps: Pick<BridgeDeps, 'contextOf'>): PackContext | null {
  const sender = event.sender
  if (sender.isDestroyed() || event.senderFrame !== sender.mainFrame) return null
  const ctx = deps.contextOf(sender)
  if (!ctx) return null
  const at = parsePackUrl(sender.getURL())
  if (!at || at.packId !== ctx.packId) return null
  return ctx
}

/** What atelier.fetch takes besides the address. */
export interface PackFetchInit {
  method?: string
  headers?: Record<string, string>
  body?: string
  /** Milliseconds for the whole request, redirects included (PACK_LIMITS.fetchTimeoutMs when left out). */
  timeout?: number
  /** 'manual': a redirect comes back as it is, with its location header, instead of being followed. */
  redirect?: 'follow' | 'manual'
  /** The most of the answer to read (PACK_LIMITS.fetchBytes when left out, PACK_LIMITS.fetchBytesMax at most). */
  maxBytes?: number
  /** Which account of a sign-in with accounts "many" the token is for (an id from atelier.auth.status); the first when left out. */
  account?: string
}

/**
 * Questions about websites (anyHost) a pack may put to the person: one at a
 * time, and after the person says no `max` times, none until they open the
 * pack again. With any host to name, a refusal of one set can't stop a pack
 * from asking about the next one, so this does.
 */
export class WebsiteAsks {
  readonly #open = new Set<string>()
  readonly #refused = new Map<string, number>()
  constructor(readonly max = 3) {}

  /** Whether the pack may ask now; when it may, the question counts as open until `end`. */
  start(packId: string): boolean {
    if (this.#open.has(packId) || (this.#refused.get(packId) ?? 0) >= this.max) return false
    this.#open.add(packId)
    return true
  }

  end(packId: string, granted: boolean): void {
    this.#open.delete(packId)
    if (!granted) this.#refused.set(packId, (this.#refused.get(packId) ?? 0) + 1)
  }

  /** The person opened the pack: it may ask again. */
  reset(packId: string): void {
    this.#refused.delete(packId)
  }
}

/** Whether an address is on a website the person allowed under anyHost: that exact host, http or https, its usual port, no credentials. */
export function siteAllowed(sites: readonly string[], url: string): boolean {
  if (sites.length === 0) return false
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.username || parsed.password || parsed.port) return false
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false
  return sites.includes(parsed.hostname.toLowerCase())
}

/** atelier.fetch: allowlisted hosts only, redirects re-checked hop by hop (keys too), no cookies, capped size and time. */
export async function packFetch(input: {
  url: string
  init: PackFetchInit
  network: readonly string[]
  /** Websites the person allowed (anyHost), reached through `siteFetch` only: public addresses, never with keys. */
  sites?: readonly string[]
  siteFetch?: (url: string, init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<Response>
  doFetch: typeof fetch
  refuse(why: string): never
  /** The headers to send to one address: the pack's keys added for their hosts (docs/apps.md › Keys); null when unchanged. */
  headersFor?(url: string, headers: Record<string, string>): Record<string, string> | null
  now?: () => number
  /** Why an address is outside the pack's reach (docs/studio.md › Connections), or null: checked hop by hop, after its name is looked up; `site` for a website the person named. */
  refusal?(url: string, site: boolean): Promise<string | null>
}): Promise<{ status: number; statusText: string; headers: Record<string, string>; body: string; url: string; ms: number }> {
  const now = input.now ?? Date.now
  const started = now()
  let url = input.url
  let method = input.init.method ?? 'GET'
  let body = input.init.body
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(input.init.headers ?? {})) if (!FORBIDDEN_HEADERS.test(name)) headers[name] = value
  // One deadline for every hop, so redirects can't stretch a request past what was asked.
  const signal = AbortSignal.timeout(input.init.timeout ?? PACK_LIMITS.fetchTimeoutMs)
  for (let hop = 0; hop < 5; hop++) {
    const listed = packFetchAllowed(input.network, url)
    const site = !listed && input.siteFetch !== undefined && siteAllowed(input.sites ?? [], url)
    if (!listed && !site) {
      let host = url
      try {
        host = new URL(url).host
      } catch {
        // Keep the raw text.
      }
      return input.refuse(`${host} is not in this pack’s network permission (https only, or http on localhost).`)
    }
    const outside = await input.refusal?.(url, site)
    if (outside) return input.refuse(outside)
    const send = body !== undefined && method !== 'GET' && method !== 'HEAD' ? body : undefined
    const res = site
      ? await (input.siteFetch as NonNullable<typeof input.siteFetch>)(url, { method, headers, body: send, signal })
      : await input.doFetch(url, {
          method,
          headers: input.headersFor?.(url, headers) ?? headers,
          ...(send !== undefined ? { body: send } : {}),
          redirect: 'manual',
          credentials: 'omit',
          signal,
        })
    const location = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && location && input.init.redirect !== 'manual') {
      url = new URL(location, url).href
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
        method = 'GET'
        body = undefined
      }
      continue
    }
    const text = await readCapped(res, Math.min(input.init.maxBytes ?? PACK_LIMITS.fetchBytes, PACK_LIMITS.fetchBytesMax), input.refuse)
    const out: Record<string, string> = {}
    res.headers.forEach((value, name) => {
      if (!/^set-cookie/i.test(name)) out[name] = value
    })
    return { status: res.status, statusText: res.statusText, headers: out, body: text, url, ms: now() - started }
  }
  return input.refuse('Too many redirects.')
}

async function readCapped(res: Response, max: number, refuse: (why: string) => never): Promise<string> {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel().catch(() => undefined)
      return refuse(`The response is larger than ${Math.round((max / 1024 / 1024) * 10) / 10} MB.`)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8')
}
