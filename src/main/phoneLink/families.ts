/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The message families with Atelier's own data (the link protocol ›
// Families): this computer's tabs (never a private window's), the
// companion's chats (never a private chat) with the answer streamed back as
// it comes, its "needs you" questions, the borrowed engines, tasks either
// way, apps' phone pages, the phone as camera or location, and Your details.
// Each family checks the phone's own switch for it first; whatever touches
// the person's data here (a task, Your details) is asked here first.
import { randomBytes, randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AgentEvent } from '@shared/ipc'
import type { ActionKind } from '@shared/agentTools'
import type { AddressView } from '@shared/passwords'
import { engineReady, type EngineStatus } from '@shared/engine'
import type { PhoneLinkAsk, PhoneLinkAskAnswer, PhoneSwitches, PhoneTaskView } from '@shared/phoneLink'
import type { ControlSignal } from '../agent/host'
import { transcriptOf, type QuickMessage, type QuickRequest } from '../agent/quick'
import { lastReplyOf } from '../routines'
import type { LanServer } from '../packs/serverAnnounce'
import type { LinkFamilies, PhoneLink } from './link'
import { ENGINES_PATH, LINK_LIMITS, LinkError, isMessageId, text, webAddress } from './protocol'
import type { PairedPhone } from './registry'
import { sendJson, LINK_FIXED_HEADERS } from './server'
import type { LinkSession } from './session'

/** A tab as the link carries it. */
export interface LinkTab {
  id: string
  title: string
  url: string
  active: boolean
}

/** This computer's tabs outside private windows (and outside popups and chat windows). */
export interface LinkTabs {
  list(): LinkTab[]
  /** Opens a page in the window in front; returns the tab's id. */
  open(url: string, focus: boolean): string
  /** False when there is no such tab (or it is in a private window). */
  focus(id: string): boolean
  close(id: string): boolean
  /** The active tab's address, for sending it to the phone. */
  active(): LinkTab | null
  get(id: string): LinkTab | null
  onChange(fn: () => void): () => void
}

export interface LinkChatSummary {
  id: string
  title: string
  lastActiveAt: number
  private: boolean
  draft: boolean
  archived: boolean
  needsInput: boolean
}

/** What the families need from the app (feature.ts fills it; tests pass stand-ins). */
export interface FamiliesDeps {
  tabs: LinkTabs
  chats: {
    list(): LinkChatSummary[]
    summary(id: string): LinkChatSummary | undefined
    log(id: string): readonly AgentEvent[]
  }
  agent: {
    start(text: string): string
    send(chatId: string, text: string): void
    stop(chatId: string): void
    approve(chatId: string, approvalId: string, allowed: boolean): void
    isRunning(chatId: string): boolean
    /** Non-null for a private chat. */
    privateState(chatId: string): 'content' | 'empty' | null
    onControl(listener: (signal: ControlSignal) => void): () => void
  }
  engines: {
    /** Whether the engine new chats use can answer now. */
    ready(): boolean
    models(): string[]
    defaultModel(): string
    stream(r: QuickRequest, onText: (text: string) => void): Promise<string>
    onChange(fn: () => void): () => void
  }
  apps: { list(): LanServer[]; watch(started: (s: LanServer) => void, stopped: (id: string) => void): () => void }
  details(): AddressView | null
  /** Asks the person on this computer; resolves 'deny' when they don't answer in time. */
  ask(ask: Omit<PhoneLinkAsk, 'id' | 'at' | 'until'>, options: { always: boolean }): Promise<PhoneLinkAskAnswer>
  /** The task list changed (for Settings). */
  tasksChanged(): void
  log(level: 'info' | 'warn', message: string): void
}

/** The settings the engines offer to a phone follows. */
type EngineSettings = { engine: string; model: string; aiEnabled: boolean }

/** Whether a phone may borrow this computer's engine now: never while AI is off (ST-71), else when the engine new chats use can answer. */
export function linkEnginesReady(settings: Pick<EngineSettings, 'aiEnabled'>, status: EngineStatus | undefined): boolean {
  if (!settings.aiEnabled) return false
  return status ? engineReady(status, status.engine) : false
}

/** Whether a settings change changes what a phone is offered, so it hears about it. */
export function linkEnginesChanged(next: EngineSettings, previous: EngineSettings): boolean {
  return next.engine !== previous.engine || next.model !== previous.model || next.aiEnabled !== previous.aiEnabled
}

/** The protocol's approval kinds, from the guard's action kinds. */
export function approvalKind(action: ActionKind | undefined): string {
  switch (action) {
    case 'payment':
      return 'payment'
    case 'purchase':
      return 'purchase'
    case 'message':
    case 'post':
      return 'send'
    case 'delete':
      return 'delete'
    case 'account':
    case 'security':
      return 'account'
    case 'submit':
    case 'input':
    case 'navigate':
    case 'other':
      return 'other'
    default:
      return 'unsure'
  }
}

/** The text of an OpenAI message's content: a string, or the text parts of an array. */
function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((p) => (p && typeof p === 'object' && (p as { type?: unknown }).type === 'text' && typeof (p as { text?: unknown }).text === 'string' ? (p as { text: string }).text : '')).join('')
  return ''
}

/** An OpenAI chat request as one quick call: the system messages, then the conversation. */
export function quickRequestOf(body: unknown, models: readonly string[], fallback: string): { request: QuickRequest; model: string; stream: boolean } {
  if (!body || typeof body !== 'object') throw new LinkError('bad_message', 'Send a JSON object.')
  const b = body as { model?: unknown; messages?: unknown; stream?: unknown; max_tokens?: unknown; max_completion_tokens?: unknown }
  if (!Array.isArray(b.messages) || b.messages.length === 0) throw new LinkError('bad_message', 'messages is required.')
  const system: string[] = []
  const history: QuickMessage[] = []
  for (const raw of b.messages.slice(-100)) {
    if (!raw || typeof raw !== 'object') continue
    const m = raw as { role?: unknown; content?: unknown }
    const said = contentText(m.content)
    if (m.role === 'system' || m.role === 'developer') system.push(said)
    else if (m.role === 'user' || m.role === 'assistant') history.push({ role: m.role, content: said })
  }
  const last = history.at(-1)
  if (!last || last.role !== 'user') throw new LinkError('bad_message', 'The last message is the person’s.')
  const prompt = history.length === 1 ? (last.content as string) : `${transcriptOf(history)}\n\nAnswer the person’s last message.`
  const model = typeof b.model === 'string' && models.includes(b.model) ? b.model : fallback
  const maxRaw = typeof b.max_completion_tokens === 'number' ? b.max_completion_tokens : typeof b.max_tokens === 'number' ? b.max_tokens : undefined
  const maxTokens = maxRaw && Number.isInteger(maxRaw) && maxRaw > 0 ? Math.min(maxRaw, 16_000) : undefined
  return { request: { system: system.join('\n\n'), prompt, model, ...(maxTokens ? { maxTokens } : {}) }, model, stream: b.stream === true }
}

function readBody(req: IncomingMessage, max: number): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    let done = false
    req.on('data', (chunk: Buffer) => {
      if (done) return
      size += chunk.length
      if (size > max) {
        done = true
        resolve(null)
        req.resume()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (!done) resolve(Buffer.concat(chunks).toString('utf8'))
      done = true
    })
    req.on('error', () => {
      if (!done) resolve(null)
      done = true
    })
  })
}

interface Run {
  id: string
  chatId: string
  session: LinkSession
  /** Before this run's turn starts (a queued message waits for the run before it). */
  waiting: 'queued' | 'start' | 'running'
  text: string
  failed: string | null
  stopped: boolean
  onDone?(run: Run, status: string): void
  onTool?(run: Run, title: string, state: string): void
}

interface OpenApproval {
  linkId: string
  chatId: string
  approvalId: string
  kind: string
  title: string
  host: string | null
  answeredByPhone: boolean
}

interface TaskEntry extends PhoneTaskView {
  phoneId: string
  steps: number
  /** A task this computer handed to the phone: the request id the phone knows it by is `id`. */
  waiters: Array<(done: Record<string, unknown>) => void>
}

const DONE_STATUSES = new Set(['done', 'needs_you', 'blocked', 'limit', 'stopped', 'failed'])

export class LinkFamiliesImpl implements LinkFamilies {
  readonly #deps: FamiliesDeps
  #link: PhoneLink | null = null
  readonly #runs = new Map<string, Run>()
  readonly #approvals = new Map<string, OpenApproval>()
  readonly #tasks = new Map<string, TaskEntry>()
  #tabsJson = ''
  #tabsTimer: ReturnType<typeof setTimeout> | null = null
  /** Events for chats no run knows yet, while a send is under way (the first events can come before its id does). */
  #capture: Array<{ chatId: string; event: AgentEvent }> | null = null
  readonly #unsubscribe: Array<() => void> = []

  constructor(deps: FamiliesDeps) {
    this.#deps = deps
  }

  /** Binds to the link and starts following tabs, chats, engines and apps. */
  attach(link: PhoneLink): void {
    this.#link = link
    this.#unsubscribe.push(
      this.#deps.agent.onControl((signal) => {
        if (signal.kind !== 'event') return
        this.#capture?.push({ chatId: signal.chatId, event: signal.event })
        this.#chatEvent(signal.chatId, signal.event)
      }),
      this.#deps.tabs.onChange(() => this.#tabsChanged()),
      this.#deps.engines.onChange(() => {
        for (const s of link.sessions()) s.event('engines.changed', this.#offer(s))
      }),
      this.#deps.apps.watch(
        (app) => link.broadcast('apps.started', { app }, (p) => p.switches.apps),
        (id) => link.broadcast('apps.stopped', { id }, (p) => p.switches.apps),
      ),
    )
  }

  dispose(): void {
    for (const off of this.#unsubscribe.splice(0)) off()
    if (this.#tabsTimer) clearTimeout(this.#tabsTimer)
  }

  #need(session: LinkSession, family: keyof PhoneSwitches): PairedPhone {
    const phone = session.phone
    if (!phone) throw new LinkError('not_authenticated', 'Sign in first.')
    const on = family === 'details' ? phone.switches.details !== 'never' : phone.switches[family]
    if (!on) throw new LinkError('denied', 'That is turned off for this phone on the computer.')
    return phone
  }

  // ---- requests from the phone ----

  async answer(session: LinkSession, t: string, b: Record<string, unknown>): Promise<Record<string, unknown> | void> {
    switch (t) {
      case 'tabs.list':
        this.#need(session, 'tabs')
        return { tabs: this.#deps.tabs.list() }
      case 'tabs.open': {
        this.#need(session, 'tabs')
        const url = webAddress(b.url)
        return { id: this.#deps.tabs.open(url, b.focus !== false) }
      }
      case 'tabs.focus':
        this.#need(session, 'tabs')
        if (!isMessageId(b.id) && typeof b.id !== 'string') throw new LinkError('bad_message', 'Which tab?')
        if (!this.#deps.tabs.focus(String(b.id))) throw new LinkError('not_found', 'There is no such tab.')
        return {}
      case 'tabs.close':
        this.#need(session, 'tabs')
        if (typeof b.id !== 'string') throw new LinkError('bad_message', 'Which tab?')
        if (!this.#deps.tabs.close(b.id)) throw new LinkError('not_found', 'There is no such tab.')
        return {}
      case 'companion.chats':
        this.#need(session, 'companion')
        return { chats: this.#chats(Math.min(Math.max(Number(b.limit) || 20, 1), 50)) }
      case 'companion.history':
        this.#need(session, 'companion')
        return { messages: this.#history(String(b.chat ?? ''), Math.min(Math.max(Number(b.limit) || 50, 1), 200)) }
      case 'companion.send':
        this.#need(session, 'companion')
        return this.#send(session, b)
      case 'companion.stop': {
        this.#need(session, 'companion')
        const run = typeof b.run === 'string' ? this.#runs.get(b.run) : undefined
        if (!run || run.session !== session) throw new LinkError('not_found', 'There is no such run.')
        run.stopped = true
        this.#deps.agent.stop(run.chatId)
        return {}
      }
      case 'approvals.list':
        this.#need(session, 'approvals')
        return { approvals: [...this.#approvals.values()].map((a) => this.#approvalBody(a)) }
      case 'approvals.answer':
        this.#need(session, 'approvals')
        return this.#answerApproval(b)
      case 'engines.get':
        this.#need(session, 'engines')
        return this.#offer(session)
      case 'tasks.start':
        this.#need(session, 'tasks')
        return this.#taskFromPhone(session, b.task)
      case 'tasks.stop': {
        this.#need(session, 'tasks')
        const task = typeof b.id === 'string' ? this.#tasks.get(b.id) : undefined
        if (!task || task.place !== 'here' || task.phoneId !== session.phone?.id) throw new LinkError('not_found', 'There is no such task.')
        if (task.chatId) this.#deps.agent.stop(task.chatId)
        return {}
      }
      case 'tasks.list': {
        const phone = this.#need(session, 'tasks')
        return { tasks: [...this.#tasks.values()].filter((x) => x.place === 'here' && x.phoneId === phone.id).map(({ id, title, status, note }) => ({ id, title, status, note })) }
      }
      case 'apps.list':
        this.#need(session, 'apps')
        return { apps: this.#deps.apps.list() }
      case 'details.get':
        return this.#detailsFor(session, b)
      default:
        throw new LinkError('unknown_type', `This computer doesn’t answer ${t}.`)
    }
  }

  heard(session: LinkSession, t: string, b: Record<string, unknown>): void {
    // The only events a phone sends this computer acts on: the progress of a task it was handed.
    if (t !== 'tasks.progress' && t !== 'tasks.done') return
    const task = typeof b.id === 'string' ? this.#tasks.get(b.id) : undefined
    if (!task || task.place !== 'phone' || task.phoneId !== session.phone?.id) return
    this.#phoneTaskUpdate(task, b, t === 'tasks.done')
  }

  connected(session: LinkSession): void {
    // Catch up on tasks handed to the phone that ran on while it was away.
    if (!session.has('tasks')) return
    if (![...this.#tasks.values()].some((x) => x.place === 'phone' && x.phoneId === session.phone?.id && x.status === 'running')) return
    void session
      .request('tasks.list')
      .then((reply) => {
        for (const raw of Array.isArray(reply.tasks) ? reply.tasks : []) {
          const body = raw as Record<string, unknown>
          const task = typeof body.id === 'string' ? this.#tasks.get(body.id) : undefined
          if (task?.place === 'phone' && task.phoneId === session.phone?.id) this.#phoneTaskUpdate(task, body, body.status !== 'running')
        }
      })
      .catch(() => undefined)
  }

  disconnected(session: LinkSession): void {
    // The chats go on here; only the stream to that phone ends.
    for (const run of this.#runs.values()) if (run.session === session && !run.onDone) this.#runs.delete(run.id)
  }

  forgotten(phoneId: string): void {
    for (const [id, task] of this.#tasks) if (task.phoneId === phoneId && task.status !== 'running') this.#tasks.delete(id)
    this.#deps.tasksChanged()
  }

  tasks(): PhoneTaskView[] {
    return [...this.#tasks.values()].map(({ id, title, place, phoneName, status, note, chatId, updatedAt }) => ({ id, title, place, phoneName, status, note, chatId, updatedAt })).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  enginesOn(): boolean {
    return this.#deps.engines.ready()
  }

  // ---- tabs ----

  #tabsChanged(): void {
    if (this.#tabsTimer) return
    this.#tabsTimer = setTimeout(() => {
      this.#tabsTimer = null
      const tabs = this.#deps.tabs.list()
      const json = JSON.stringify(tabs)
      if (json === this.#tabsJson) return
      this.#tabsJson = json
      this.#link?.broadcast('tabs.changed', { tabs }, (p) => p.switches.tabs)
    }, 300)
    this.#tabsTimer.unref?.()
  }

  // ---- the companion ----

  #chats(limit: number): Array<{ id: string; title: string; updated: number }> {
    return this.#deps.chats
      .list()
      .filter((c) => !c.private && !c.draft && !c.archived && this.#deps.agent.privateState(c.id) === null)
      .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
      .slice(0, limit)
      .map((c) => ({ id: c.id, title: c.title, updated: c.lastActiveAt }))
  }

  /** A saved chat the phone may see, or not_found (private chats answer as if they didn't exist). */
  #chat(id: string): LinkChatSummary {
    const summary = id ? this.#deps.chats.summary(id) : undefined
    if (!summary || summary.private || summary.draft || this.#deps.agent.privateState(id) !== null) throw new LinkError('not_found', 'There is no such chat.')
    return summary
  }

  #history(chatId: string, limit: number): Array<{ role: 'user' | 'assistant'; text: string; at: number }> {
    const summary = this.#chat(chatId)
    const out: Array<{ role: 'user' | 'assistant'; text: string; at: number }> = []
    let turn: string | null = null
    for (const e of this.#deps.chats.log(summary.id)) {
      if (e.type === 'user-message') {
        out.push({ role: 'user', text: e.text, at: summary.lastActiveAt })
        turn = null
      } else if (e.type === 'text-delta') {
        const last = out.at(-1)
        if (last?.role === 'assistant' && (turn === e.turnId || turn === null)) last.text += e.text
        else out.push({ role: 'assistant', text: e.text, at: summary.lastActiveAt })
        turn = e.turnId
      }
    }
    return out.slice(-limit)
  }

  #send(session: LinkSession, b: Record<string, unknown>): Record<string, unknown> {
    const said = text(b.text, LINK_LIMITS.textChars).trim()
    if (!said) throw new LinkError('bad_message', 'Nothing to ask.')
    const chat = b.chat == null ? null : this.#chat(String(b.chat))
    const run = this.#startRun(session, said, chat?.id ?? null)
    return { chat: run.chatId, run: run.id }
  }

  /** Sends a message (into a chat, or a new one) and follows its turn. */
  #startRun(session: LinkSession, said: string, chatId: string | null, hooks: Pick<Run, 'onDone' | 'onTool'> = {}): Run {
    const queued = chatId !== null && this.#deps.agent.isRunning(chatId)
    this.#capture = []
    let id: string
    try {
      if (chatId) {
        this.#deps.agent.send(chatId, said)
        id = chatId
      } else {
        id = this.#deps.agent.start(said)
      }
    } catch (err) {
      this.#capture = null
      throw new LinkError('unavailable', err instanceof Error ? err.message : String(err))
    }
    const early = this.#capture.filter((e) => e.chatId === id)
    this.#capture = null
    const run: Run = { id: `r${randomBytes(5).toString('hex')}`, chatId: id, session, waiting: queued ? 'queued' : 'start', text: '', failed: null, stopped: false, ...hooks }
    this.#runs.set(run.id, run)
    for (const e of early) this.#runEvent(run, e.event)
    return run
  }

  #chatEvent(chatId: string, event: AgentEvent): void {
    if (this.#capture) {
      // Replayed once the send knows its chat (#startRun).
      if (![...this.#runs.values()].some((r) => r.chatId === chatId)) return this.#approvalEvent(chatId, event)
    }
    for (const run of [...this.#runs.values()]) if (run.chatId === chatId) this.#runEvent(run, event)
    this.#approvalEvent(chatId, event)
  }

  #runEvent(run: Run, event: AgentEvent): void {
    if (event.type === 'status') {
      if (run.waiting === 'queued') {
        if (event.status === 'idle') run.waiting = 'start'
        return
      }
      if (event.status === 'running' || event.status === 'awaiting-approval') {
        run.waiting = 'running'
        return
      }
      if (event.status === 'idle' && run.waiting === 'running') this.#finish(run)
      return
    }
    if (run.waiting !== 'running' && event.type !== 'user-message') return
    const stream = !run.onDone && !run.stopped
    switch (event.type) {
      case 'user-message':
        if (run.waiting === 'start') run.waiting = 'running'
        return
      case 'text-delta':
        run.text += event.text
        if (stream) run.session.event('companion.delta', { run: run.id, text: event.text })
        return
      case 'tool': {
        const state = event.state === 'running' ? 'started' : event.state === 'done' ? 'done' : 'failed'
        if (stream) run.session.event('companion.tool', { run: run.id, id: event.id.slice(0, 40), title: event.label.slice(0, 200), state })
        run.onTool?.(run, event.label, state)
        return
      }
      case 'error':
        run.failed = event.message
        return
      case 'stopped':
        if (event.reason !== 'error') run.stopped = true
        return
      default:
        return
    }
  }

  #finish(run: Run): void {
    this.#runs.delete(run.id)
    const summary = this.#deps.chats.summary(run.chatId)
    const status = run.stopped ? 'stopped' : run.failed ? 'failed' : summary?.needsInput ? 'needs_you' : 'done'
    const whole = run.text || (summary ? (lastReplyOf(this.#deps.chats.log(run.chatId)) ?? '') : '')
    if (run.onDone) return run.onDone({ ...run, text: whole }, status)
    run.session.event('companion.done', { run: run.id, chat: run.chatId, status, text: whole, ...(run.failed ? { error: run.failed.slice(0, 500) } : {}) })
  }

  // ---- approvals ----

  #approvalBody(a: OpenApproval): Record<string, unknown> {
    return { id: a.linkId, kind: a.kind, title: a.title, confirm: a.kind === 'payment' ? 'Pay' : 'Allow', ...(a.host ? { host: a.host } : {}) }
  }

  #approvalEvent(chatId: string, event: AgentEvent): void {
    const link = this.#link
    if (!link) return
    if (event.type === 'approval') {
      // A private chat's questions never cross the link.
      if (this.#deps.agent.privateState(chatId) !== null) return
      let host: string | null = null
      try {
        host = event.origin ? new URL(event.origin.includes('://') ? event.origin : `https://${event.origin}`).hostname : null
      } catch {
        host = null
      }
      const open: OpenApproval = { linkId: `a${randomBytes(6).toString('hex')}`, chatId, approvalId: event.approvalId, kind: approvalKind(event.action), title: event.description.slice(0, 300), host, answeredByPhone: false }
      this.#approvals.set(open.linkId, open)
      link.broadcast('approvals.ask', { approval: this.#approvalBody(open) }, (p) => p.switches.approvals)
      this.#deps.tasksChanged()
      return
    }
    if (event.type === 'approval-resolved') {
      for (const [id, open] of this.#approvals) {
        if (open.chatId !== chatId || open.approvalId !== event.approvalId) continue
        this.#approvals.delete(id)
        link.broadcast('approvals.resolved', { id, answer: event.allowed ? 'allow' : 'deny', by: open.answeredByPhone ? 'phone' : 'computer' }, (p) => p.switches.approvals)
      }
      this.#deps.tasksChanged()
      return
    }
    // A run that ended leaves no question open.
    if ((event.type === 'status' && event.status === 'idle') || event.type === 'stopped') {
      for (const [id, open] of this.#approvals) {
        if (open.chatId !== chatId) continue
        this.#approvals.delete(id)
        link.broadcast('approvals.resolved', { id, answer: 'deny', by: 'expired' }, (p) => p.switches.approvals)
      }
    }
  }

  #answerApproval(b: Record<string, unknown>): Record<string, unknown> {
    const open = typeof b.id === 'string' ? this.#approvals.get(b.id) : undefined
    if (!open) throw new LinkError('not_found', 'That question was already answered.')
    if (b.answer !== 'allow' && b.answer !== 'deny') throw new LinkError('bad_message', 'The answer is allow or deny.')
    // The phone checks Face ID, Touch ID or its passcode before it allows a payment and says so; without that it isn't counted.
    if (b.answer === 'allow' && open.kind === 'payment' && b.verified !== true) throw new LinkError('denied', 'A payment needs the person checked on the phone first.')
    open.answeredByPhone = true
    this.#deps.agent.approve(open.chatId, open.approvalId, b.answer === 'allow')
    return {}
  }

  askedOnPhone(): string[] {
    const asked = this.#link?.sessions().some((s) => s.phone?.switches.approvals) ?? false
    return asked ? [...this.#approvals.values()].map((a) => a.approvalId) : []
  }

  // ---- engines ----

  #offer(session: LinkSession): Record<string, unknown> {
    const phone = session.phone
    const port = this.#link?.status().port
    if (!phone || !phone.switches.engines || !this.#deps.engines.ready() || !port) return { available: false }
    const host = session.local && /^\d+\.\d+\.\d+\.\d+$/.test(session.local) ? session.local : this.#link?.status().address
    if (!host) return { available: false }
    return { available: true, baseURL: `https://${host}:${port}${ENGINES_PATH}`, token: phone.token, models: this.#deps.engines.models() }
  }

  async engines(req: IncomingMessage, res: ServerResponse, route: string, phone: PairedPhone): Promise<void> {
    const models = this.#deps.engines.models()
    if (req.method === 'GET' && route === '/models') {
      return sendJson(res, 200, { object: 'list', data: models.map((id) => ({ id, object: 'model', created: 0, owned_by: 'atelier' })) })
    }
    if (req.method !== 'POST' || route !== '/chat/completions') return sendJson(res, 404, { error: { message: 'Not found.', type: 'invalid_request_error' } })
    const raw = await readBody(req, LINK_LIMITS.bodyBytes)
    if (raw === null) return sendJson(res, 413, { error: { message: 'The request is too large.', type: 'invalid_request_error' } })
    let parsed: ReturnType<typeof quickRequestOf>
    try {
      parsed = quickRequestOf(JSON.parse(raw), models, this.#deps.engines.defaultModel())
    } catch (err) {
      return sendJson(res, 400, { error: { message: err instanceof Error ? err.message : 'Not JSON.', type: 'invalid_request_error' } })
    }
    const abort = new AbortController()
    res.on('close', () => abort.abort())
    const id = `chatcmpl-${randomBytes(8).toString('hex')}`
    const base = { id, created: Math.floor(Date.now() / 1000), model: parsed.model }
    this.#deps.log('info', `${phone.name} borrowed ${parsed.model}`)
    if (!parsed.stream) {
      const answer = await this.#deps.engines.stream({ ...parsed.request, signal: abort.signal }, () => undefined)
      return sendJson(res, 200, { ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: answer }, finish_reason: 'stop' }], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } })
    }
    res.writeHead(200, { ...LINK_FIXED_HEADERS, 'content-type': 'text/event-stream; charset=utf-8', connection: 'keep-alive' })
    const emit = (delta: Record<string, unknown>, finish: string | null = null): void => {
      if (!res.writableEnded) res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
    }
    emit({ role: 'assistant', content: '' })
    try {
      let sent = false
      const answer = await this.#deps.engines.stream({ ...parsed.request, signal: abort.signal }, (piece) => {
        sent = true
        emit({ content: piece })
      })
      // An engine that answers in one piece calls back once at most; send what it said if it didn't.
      if (!sent && answer) emit({ content: answer })
      emit({}, 'stop')
    } catch (err) {
      if (!res.writableEnded) res.write(`data: ${JSON.stringify({ error: { message: err instanceof Error ? err.message : 'The engine couldn’t answer.', type: 'server_error' } })}\n\n`)
    }
    if (!res.writableEnded) {
      res.write('data: [DONE]\n\n')
      res.end()
    }
  }

  // ---- tasks ----

  async #taskFromPhone(session: LinkSession, raw: unknown): Promise<Record<string, unknown>> {
    const phone = session.phone as PairedPhone
    const task = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
    if (!task || !isMessageId(task.id) || typeof task.title !== 'string' || (task.goal == null) === (task.process == null)) throw new LinkError('bad_message', 'A task has an id, a title, and a goal or a process.')
    if (this.#tasks.has(task.id)) throw new LinkError('busy', 'That task is already here.')
    const title = task.title.trim().slice(0, 120) || 'A task'
    const url = task.url == null ? null : webAddress(task.url)
    let prompt: string
    if (task.goal != null) {
      const goal = text(task.goal, 4_000).trim()
      if (!goal) throw new LinkError('bad_message', 'The task says nothing to do.')
      const values = Array.isArray(task.values)
        ? task.values
            .flatMap((v) =>
              v && typeof v === 'object' && typeof (v as { name?: unknown }).name === 'string' && typeof (v as { value?: unknown }).value === 'string'
                ? [`- ${(v as { name: string }).name.slice(0, 60)}: ${(v as { value: string }).value.slice(0, 500)}`]
                : [],
            )
            .slice(0, 30)
        : []
      prompt = [`A task handed over from ${phone.name}: ${goal}`, url ? `Start on ${url}` : '', values.length ? `Values you may type:\n${values.join('\n')}` : ''].filter(Boolean).join('\n\n')
    } else {
      const process = task.process as Record<string, unknown> | null
      if (!process || typeof process !== 'object' || typeof process.id !== 'string') throw new LinkError('bad_message', 'The process has no id.')
      // This computer has no process runner of its own: a process it is handed runs from its definition, as a chat.
      if (process.definition == null) throw new LinkError('unavailable', 'This computer doesn’t have that process. Send it with its definition.')
      const values = process.values && typeof process.values === 'object' ? JSON.stringify(process.values).slice(0, 4_000) : '{}'
      prompt = [
        `A process handed over from ${phone.name}: ${title} (${process.id.slice(0, 60)}). Follow its definition step by step, with these values: ${values}`,
        url ? `Start on ${url}` : '',
        `The definition:\n${JSON.stringify(process.definition).slice(0, 12_000)}`,
      ]
        .filter(Boolean)
        .join('\n\n')
    }
    const answer = await this.#deps.ask({ kind: 'task', phoneId: phone.id, phoneName: phone.name, title, detail: task.goal != null ? text(task.goal, 500) : null, host: url ? new URL(url).hostname : null }, { always: false })
    if (answer === 'deny') throw new LinkError('denied', 'The person on the computer said no.')
    if (this.#tasks.has(task.id)) throw new LinkError('busy', 'That task is already here.')
    const entry: TaskEntry = { id: task.id, title, place: 'here', phoneId: phone.id, phoneName: phone.name, status: 'running', note: 'Starting.', chatId: null, updatedAt: Date.now(), steps: 0, waiters: [] }
    this.#tasks.set(entry.id, entry)
    const report = (t: string, body: Record<string, unknown>): void => {
      // To the phone that handed it over, on whichever connection it has now.
      this.#link?.sessionFor(entry.phoneId)?.event(t, body)
    }
    try {
      const run = this.#startRun(session, prompt, null, {
        onTool: (_run, label, state) => {
          if (state !== 'started') return
          entry.steps += 1
          entry.note = label.slice(0, 200)
          entry.updatedAt = Date.now()
          report('tasks.progress', { id: entry.id, note: entry.note, step: entry.steps })
          this.#deps.tasksChanged()
        },
        onDone: (done, status) => {
          entry.status = status === 'done' ? 'done' : status === 'needs_you' ? 'needs_you' : status === 'stopped' ? 'stopped' : 'failed'
          entry.note = entry.status === 'done' ? 'Finished on the computer.' : entry.status === 'needs_you' ? 'It needs you on the computer.' : entry.status === 'stopped' ? 'Stopped.' : (done.failed ?? 'It didn’t work.').slice(0, 200)
          entry.updatedAt = Date.now()
          report('tasks.done', { id: entry.id, title: entry.title, status: entry.status, note: entry.note, ...(done.text ? { text: done.text.slice(0, 8_000) } : {}) })
          this.#deps.tasksChanged()
        },
      })
      entry.chatId = run.chatId
    } catch (err) {
      this.#tasks.delete(entry.id)
      throw err
    }
    this.#deps.tasksChanged()
    this.#deps.log('info', `A task from ${phone.name}: ${title}`)
    return { id: entry.id }
  }

  /** Hands a task to a connected phone; resolves with its id once the phone took it. */
  async handTask(session: LinkSession, input: { goal: string; url: string | null; title?: string }): Promise<string> {
    const phone = session.phone
    if (!phone || !phone.switches.tasks || !session.has('tasks')) throw new LinkError('unavailable', 'The phone doesn’t take tasks from this computer.')
    const goal = input.goal.trim().slice(0, 4_000)
    if (!goal) throw new LinkError('bad_message', 'Say what the task is.')
    const id = randomUUID()
    const title = (input.title ?? goal).trim().slice(0, 120)
    const entry: TaskEntry = { id, title, place: 'phone', phoneId: phone.id, phoneName: phone.name, status: 'running', note: 'Handed over.', chatId: null, updatedAt: Date.now(), steps: 0, waiters: [] }
    this.#tasks.set(id, entry)
    this.#deps.tasksChanged()
    try {
      await session.request('tasks.start', { task: { id, title, goal, ...(input.url ? { url: webAddress(input.url) } : {}) } }, LINK_LIMITS.personMs)
    } catch (err) {
      this.#tasks.delete(id)
      this.#deps.tasksChanged()
      throw err
    }
    return id
  }

  /** Waits for a task handed to the phone to end; resolves with its last report. */
  taskDone(id: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const task = this.#tasks.get(id)
    if (!task) return Promise.reject(new LinkError('not_found', 'There is no such task.'))
    if (DONE_STATUSES.has(task.status)) return Promise.resolve({ id, status: task.status, note: task.note })
    return new Promise((resolve) => {
      task.waiters.push(resolve)
      signal?.addEventListener('abort', () => resolve({ id, status: 'stopped', note: 'Stopped.' }), { once: true })
    })
  }

  async stopTask(id: string): Promise<void> {
    const task = this.#tasks.get(id)
    if (!task) throw new LinkError('not_found', 'There is no such task.')
    if (task.place === 'here') {
      if (task.chatId) this.#deps.agent.stop(task.chatId)
      return
    }
    await this.#link?.sessionFor(task.phoneId)?.request('tasks.stop', { id })
  }

  #phoneTaskUpdate(task: TaskEntry, b: Record<string, unknown>, done: boolean): void {
    if (typeof b.note === 'string') task.note = b.note.slice(0, 500)
    if (done) {
      const status = typeof b.status === 'string' && DONE_STATUSES.has(b.status) ? (b.status as PhoneTaskView['status']) : 'done'
      task.status = status
      for (const waiter of task.waiters.splice(0)) waiter({ ...b, status })
    }
    task.updatedAt = Date.now()
    this.#deps.tasksChanged()
  }

  // ---- Your details ----

  async #detailsFor(session: LinkSession, b: Record<string, unknown>): Promise<Record<string, unknown>> {
    const phone = this.#need(session, 'details')
    const reason = text(b.reason, 200).trim()
    const host = typeof b.host === 'string' ? b.host.slice(0, 200) : null
    if (phone.switches.details !== 'always') {
      const answer = await this.#deps.ask({ kind: 'details', phoneId: phone.id, phoneName: phone.name, title: reason || 'A form on the phone', detail: null, host }, { always: true })
      if (answer === 'deny') throw new LinkError('denied', 'The person on the computer said no.')
      if (answer === 'always') this.#link?.setSwitch(phone.id, 'details', 'always')
    }
    const mine = this.#deps.details()
    if (!mine) throw new LinkError('unavailable', 'No details are marked as yours on this computer.')
    return { details: detailsBody(mine) }
  }
}

/** The one record marked as yours, in the link's shape. Only what is filled in goes. */
export function detailsBody(mine: AddressView): Record<string, unknown> {
  const name =
    [mine.givenName, mine.additionalName, mine.familyName]
      .map((s) => s.trim())
      .filter(Boolean)
      .join(' ') || mine.organization.trim()
  const out: Record<string, unknown> = {}
  if (name) out.name = name
  if (mine.email.trim()) out.email = mine.email.trim()
  if (mine.tel.trim()) out.phone = mine.tel.trim()
  if (mine.line1.trim() || mine.city.trim()) {
    const address: Record<string, string> = { line1: mine.line1.trim(), postcode: mine.postalCode.trim(), city: mine.city.trim(), country: mine.country.trim() }
    const line2 = [mine.line2, mine.line3]
      .map((s) => s.trim())
      .filter(Boolean)
      .join(', ')
    if (line2) address.line2 = line2
    if (mine.region.trim()) address.region = mine.region.trim()
    out.address = address
  }
  return out
}
