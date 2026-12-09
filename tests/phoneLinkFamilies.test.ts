/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { AgentEvent } from '@shared/ipc'
import type { AddressView } from '@shared/passwords'
import { DEFAULT_PHONE_SWITCHES, type PhoneLinkAskAnswer } from '@shared/phoneLink'
import type { ControlSignal } from '../src/main/agent/host'
import { LinkFamiliesImpl, approvalKind, detailsBody, linkEnginesChanged, linkEnginesReady, quickRequestOf, type FamiliesDeps, type LinkChatSummary } from '../src/main/phoneLink/families'
import type { EngineStatus } from '@shared/engine'
import type { PhoneLink } from '../src/main/phoneLink/link'
import type { PairedPhone } from '../src/main/phoneLink/registry'
import type { LinkSession } from '../src/main/phoneLink/session'

// The families with stand-ins for Atelier: what a phone sees of tabs and
// chats (never a private one), the companion's answer streamed as events,
// "needs you" questions and their answers, tasks with the person's OK here,
// and Your details.

const PHONE: PairedPhone = { id: 'phone0000aaaa', name: 'Test iPhone', key: 'k'.repeat(43), token: 't'.repeat(32), pairedAt: 1, lastSeen: 1, address: null, switches: { ...DEFAULT_PHONE_SWITCHES } }

function chat(id: string, extra: Partial<LinkChatSummary> = {}): LinkChatSummary {
  return { id, title: `Chat ${id}`, lastActiveAt: 100, private: false, draft: false, archived: false, needsInput: false, ...extra }
}

function setup(over: Partial<FamiliesDeps> = {}) {
  const listeners = new Set<(s: ControlSignal) => void>()
  const emit = (chatId: string, event: AgentEvent): void => {
    for (const l of listeners) l({ kind: 'event', chatId, event })
  }
  const events: Array<{ t: string; b: Record<string, unknown> }> = []
  const phone = { ...PHONE, switches: { ...PHONE.switches } }
  const session = {
    phone,
    device: { id: phone.id, name: phone.name, app: '1', caps: ['tabs', 'tasks', 'sense', 'approvals', 'apps'] },
    has: (cap: string) => ['tabs', 'tasks', 'sense', 'approvals', 'apps'].includes(cap),
    local: '192.168.1.20',
    remote: '192.168.1.5',
    signedIn: true,
    event: (t: string, b: Record<string, unknown> = {}) => events.push({ t, b }),
    request: vi.fn(async () => ({})),
  } as unknown as LinkSession
  const chats = new Map<string, LinkChatSummary>([
    ['c1', chat('c1', { lastActiveAt: 300 })],
    ['c2', chat('c2', { lastActiveAt: 200, private: true })],
    ['c3', chat('c3', { lastActiveAt: 100, archived: true })],
  ])
  const logs = new Map<string, AgentEvent[]>([
    [
      'c1',
      [
        { type: 'user-message', id: 'u1', text: 'Plan the weekend' },
        { type: 'text-delta', turnId: 'r1', text: 'Saturday: ' },
        { type: 'text-delta', turnId: 'r1', text: 'the market.' },
      ],
    ],
  ])
  let started = 0
  const answers: PhoneLinkAskAnswer[] = []
  const deps: FamiliesDeps = {
    tabs: {
      list: () => [{ id: 't1', title: 'Example', url: 'https://example.com/', active: true }],
      open: () => 't9',
      focus: (id) => id === 't1',
      close: (id) => id === 't1',
      active: () => ({ id: 't1', title: 'Example', url: 'https://example.com/', active: true }),
      get: () => null,
      onChange: () => () => undefined,
    },
    chats: { list: () => [...chats.values()], summary: (id) => chats.get(id), log: (id) => logs.get(id) ?? [] },
    agent: {
      start: () => {
        const id = `new${++started}`
        chats.set(id, chat(id))
        // The first events can come before start returns.
        emit(id, { type: 'status', status: 'running' })
        return id
      },
      send: vi.fn(),
      stop: vi.fn(),
      approve: vi.fn(),
      isRunning: () => false,
      privateState: (id) => (chats.get(id)?.private ? 'content' : null),
      onControl: (l) => {
        listeners.add(l)
        return () => listeners.delete(l)
      },
    },
    engines: { ready: () => true, models: () => ['claude-sonnet-5-5'], defaultModel: () => 'claude-sonnet-5-5', stream: async () => 'hi', onChange: () => () => undefined },
    apps: { list: () => [], watch: () => () => undefined },
    details: () => null,
    ask: async () => answers.shift() ?? 'once',
    tasksChanged: () => undefined,
    log: () => undefined,
    ...over,
  }
  const families = new LinkFamiliesImpl(deps)
  const broadcasts: Array<{ t: string; b: Record<string, unknown> }> = []
  const link = {
    sessions: () => [session],
    sessionFor: () => session,
    broadcast: (t: string, b: Record<string, unknown>, want: (p: PairedPhone) => boolean = () => true) => {
      if (want(phone)) broadcasts.push({ t, b })
    },
    status: () => ({ port: 47800, address: '192.168.1.20' }),
    setSwitch: vi.fn(),
  } as unknown as PhoneLink
  families.attach(link)
  return { families, session, events, broadcasts, emit, deps, phone, answers, link }
}

describe('the phone link’s families', () => {
  it('lists chats newest first, never a private or archived one, and their history', async () => {
    const { families, session } = setup()
    expect(await families.answer(session, 'companion.chats', {})).toEqual({ chats: [{ id: 'c1', title: 'Chat c1', updated: 300 }] })
    expect(await families.answer(session, 'companion.history', { chat: 'c1' })).toEqual({
      messages: [
        { role: 'user', text: 'Plan the weekend', at: 300 },
        { role: 'assistant', text: 'Saturday: the market.', at: 300 },
      ],
    })
    // A private chat answers as if it didn't exist, and can't be sent to.
    await expect(families.answer(session, 'companion.history', { chat: 'c2' })).rejects.toMatchObject({ code: 'not_found' })
    await expect(families.answer(session, 'companion.send', { chat: 'c2', text: 'hi' })).rejects.toMatchObject({ code: 'not_found' })
  })

  it('streams the companion’s answer back as deltas, tool activity and done', async () => {
    const { families, session, events, emit } = setup()
    const reply = (await families.answer(session, 'companion.send', { text: 'What is on today?' })) as { chat: string; run: string }
    expect(reply.chat).toBe('new1')
    emit('new1', { type: 'user-message', id: 'u', text: 'What is on today?' })
    emit('new1', { type: 'tool', id: 'k1', label: 'Reading your calendar', state: 'running' })
    emit('new1', { type: 'tool', id: 'k1', label: 'Reading your calendar', state: 'done' })
    emit('new1', { type: 'thinking-delta', turnId: 'r', text: 'hmm' })
    emit('new1', { type: 'text-delta', turnId: 'r', text: 'Lunch at ' })
    emit('new1', { type: 'text-delta', turnId: 'r', text: 'one.' })
    emit('new1', { type: 'status', status: 'idle' })
    expect(events).toEqual([
      { t: 'companion.tool', b: { run: reply.run, id: 'k1', title: 'Reading your calendar', state: 'started' } },
      { t: 'companion.tool', b: { run: reply.run, id: 'k1', title: 'Reading your calendar', state: 'done' } },
      { t: 'companion.delta', b: { run: reply.run, text: 'Lunch at ' } },
      { t: 'companion.delta', b: { run: reply.run, text: 'one.' } },
      { t: 'companion.done', b: { run: reply.run, chat: 'new1', status: 'done', text: 'Lunch at one.' } },
    ])
  })

  it('a message into a running chat waits for the run before it', async () => {
    const { families, session, events, emit, deps } = setup()
    deps.agent.isRunning = () => true
    const reply = (await families.answer(session, 'companion.send', { chat: 'c1', text: 'And Sunday?' })) as { run: string }
    expect(deps.agent.send).toHaveBeenCalledWith('c1', 'And Sunday?')
    emit('c1', { type: 'text-delta', turnId: 'old', text: 'the earlier answer' })
    emit('c1', { type: 'status', status: 'idle' })
    emit('c1', { type: 'status', status: 'running' })
    emit('c1', { type: 'text-delta', turnId: 'new', text: 'Nothing at all.' })
    emit('c1', { type: 'stopped', turnId: 'new', reason: 'user' })
    emit('c1', { type: 'status', status: 'idle' })
    expect(events.map((e) => e.t)).toEqual(['companion.delta', 'companion.done'])
    expect(events[1]?.b).toMatchObject({ run: reply.run, status: 'stopped', text: 'Nothing at all.' })
  })

  it('puts "needs you" questions to the phone and takes its answer; a private chat’s never go', async () => {
    const { families, session, broadcasts, emit, deps } = setup()
    emit('c2', { type: 'approval', approvalId: 'p-1', description: 'Send the private note?', origin: 'mail.example.com', action: 'message' })
    expect(broadcasts).toEqual([])
    emit('c1', { type: 'approval', approvalId: 'ap-1', description: 'Pay €12.50 to Example Shop?', origin: 'https://shop.example.com', action: 'payment' })
    const ask = broadcasts[0] as { t: string; b: { approval: { id: string } } }
    expect(ask).toMatchObject({ t: 'approvals.ask', b: { approval: { kind: 'payment', title: 'Pay €12.50 to Example Shop?', confirm: 'Pay', host: 'shop.example.com' } } })
    expect(families.askedOnPhone()).toEqual(['ap-1'])
    expect(await families.answer(session, 'approvals.list', {})).toEqual({ approvals: [ask.b.approval] })
    // A payment the phone says it didn't check the person for doesn't count.
    await expect(families.answer(session, 'approvals.answer', { id: ask.b.approval.id, answer: 'allow', verified: false })).rejects.toMatchObject({ code: 'denied' })
    // Nor one that doesn't say it checked.
    await expect(families.answer(session, 'approvals.answer', { id: ask.b.approval.id, answer: 'allow' })).rejects.toMatchObject({ code: 'denied' })
    await families.answer(session, 'approvals.answer', { id: ask.b.approval.id, answer: 'allow', verified: true })
    expect(deps.agent.approve).toHaveBeenCalledWith('c1', 'ap-1', true)
    emit('c1', { type: 'approval-resolved', approvalId: 'ap-1', allowed: true })
    expect(broadcasts.at(-1)).toEqual({ t: 'approvals.resolved', b: { id: ask.b.approval.id, answer: 'allow', by: 'phone' } })
    await expect(families.answer(session, 'approvals.answer', { id: ask.b.approval.id, answer: 'deny' })).rejects.toMatchObject({ code: 'not_found' })
    // One answered here is resolved "by the computer"; one whose run ended, "expired".
    emit('c1', { type: 'approval', approvalId: 'ap-2', description: 'Delete it?', origin: '', action: 'delete' })
    emit('c1', { type: 'approval-resolved', approvalId: 'ap-2', allowed: false })
    expect(broadcasts.at(-1)?.b).toMatchObject({ answer: 'deny', by: 'computer' })
    emit('c1', { type: 'approval', approvalId: 'ap-3', description: 'Post it?', origin: '', action: 'post' })
    emit('c1', { type: 'stopped', turnId: null, reason: 'user' })
    expect(broadcasts.at(-1)?.b).toMatchObject({ by: 'expired' })
  })

  it('a switch turned off answers denied', async () => {
    const { families, session, phone } = setup()
    phone.switches.tabs = false
    await expect(families.answer(session, 'tabs.list', {})).rejects.toMatchObject({ code: 'denied' })
    phone.switches.details = 'never'
    await expect(families.answer(session, 'details.get', { reason: 'x' })).rejects.toMatchObject({ code: 'denied' })
  })

  it('runs a task from the phone as a chat after the person’s OK, and reports back', async () => {
    const { families, session, events, emit, answers } = setup()
    answers.push('deny')
    await expect(families.answer(session, 'tasks.start', { task: { id: 'task-1', title: 'Order lunch', goal: 'Order the usual' } })).rejects.toMatchObject({ code: 'denied' })
    await expect(families.answer(session, 'tasks.start', { task: { id: 'task-2', title: 'Both', goal: 'x', process: { id: 'p' } } })).rejects.toMatchObject({ code: 'bad_message' })
    await expect(families.answer(session, 'tasks.start', { task: { id: 'task-3', title: 'A process', process: { id: 'weather' } } })).rejects.toMatchObject({ code: 'unavailable' })
    expect(await families.answer(session, 'tasks.start', { task: { id: 'task-4', title: 'Order lunch', goal: 'Order the usual', url: 'https://lunch.example/' } })).toEqual({ id: 'task-4' })
    await expect(families.answer(session, 'tasks.start', { task: { id: 'task-4', title: 'Again', goal: 'x' } })).rejects.toMatchObject({ code: 'busy' })
    emit('new1', { type: 'tool', id: 'k', label: 'Opening lunch.example', state: 'running' })
    emit('new1', { type: 'text-delta', turnId: 'r', text: 'Ordered.' })
    emit('new1', { type: 'status', status: 'idle' })
    expect(events).toEqual([
      { t: 'tasks.progress', b: { id: 'task-4', note: 'Opening lunch.example', step: 1 } },
      { t: 'tasks.done', b: { id: 'task-4', title: 'Order lunch', status: 'done', note: 'Finished on the computer.', text: 'Ordered.' } },
    ])
    expect(await families.answer(session, 'tasks.list', {})).toEqual({ tasks: [{ id: 'task-4', title: 'Order lunch', status: 'done', note: 'Finished on the computer.' }] })
  })

  it('hands a task to the phone and follows its progress', async () => {
    const { families, session } = setup()
    const id = await families.handTask(session, { goal: 'Check in for the train', url: null })
    expect(session.request).toHaveBeenCalledWith('tasks.start', { task: { id, title: 'Check in for the train', goal: 'Check in for the train' } }, 120_000)
    const done = families.taskDone(id)
    families.heard(session, 'tasks.progress', { id, note: 'Opened the page.' })
    expect(families.tasks()[0]).toMatchObject({ id, place: 'phone', status: 'running', note: 'Opened the page.' })
    families.heard(session, 'tasks.done', { id, status: 'done', note: 'Checked in.', text: 'Seat 42' })
    expect(await done).toMatchObject({ status: 'done', text: 'Seat 42' })
  })

  it('gives Your details after asking, unless always', async () => {
    const mine = {
      givenName: 'Alex',
      additionalName: '',
      familyName: 'Example',
      organization: '',
      line1: 'Voorbeeldstraat 1',
      line2: '',
      line3: '',
      city: 'Amsterdam',
      region: '',
      postalCode: '1234 AB',
      country: 'NL',
      email: 'alex@example.com',
      tel: '+31 6 12345678',
    } as AddressView
    const ask = vi.fn(async (): Promise<PhoneLinkAskAnswer> => 'always')
    const { families, session, link, phone } = setup({ details: () => mine, ask })
    expect(await families.answer(session, 'details.get', { reason: 'Delivery address', host: 'shop.example' })).toEqual({
      details: { name: 'Alex Example', email: 'alex@example.com', phone: '+31 6 12345678', address: { line1: 'Voorbeeldstraat 1', postcode: '1234 AB', city: 'Amsterdam', country: 'NL' } },
    })
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ kind: 'details', title: 'Delivery address', host: 'shop.example' }), { always: true })
    expect(link.setSwitch).toHaveBeenCalledWith(phone.id, 'details', 'always')
    phone.switches.details = 'always'
    await families.answer(session, 'details.get', { reason: 'Again' })
    expect(ask).toHaveBeenCalledOnce()
  })

  it('offers the engines on the address the phone reached, with its own token', async () => {
    const { families, session, phone } = setup()
    expect(await families.answer(session, 'engines.get', {})).toEqual({ available: true, baseURL: 'https://192.168.1.20:47800/engines/v1', token: phone.token, models: ['claude-sonnet-5-5'] })
    phone.switches.engines = false
    await expect(families.answer(session, 'engines.get', {})).rejects.toMatchObject({ code: 'denied' })
  })

  it('answers tabs requests and refuses what isn’t a web page', async () => {
    const { families, session } = setup()
    expect(await families.answer(session, 'tabs.list', {})).toEqual({ tabs: [{ id: 't1', title: 'Example', url: 'https://example.com/', active: true }] })
    expect(await families.answer(session, 'tabs.open', { url: 'https://example.org' })).toEqual({ id: 't9' })
    await expect(families.answer(session, 'tabs.open', { url: 'file:///etc/hosts' })).rejects.toMatchObject({ code: 'bad_message' })
    await expect(families.answer(session, 'tabs.focus', { id: 'private-tab' })).rejects.toMatchObject({ code: 'not_found' })
    await expect(families.answer(session, 'nope.nope', {})).rejects.toMatchObject({ code: 'unknown_type' })
  })
})

/** A request with a JSON body, and a response that keeps what is written. */
function exchange(method: string, body?: unknown): { req: IncomingMessage; res: ServerResponse; out: { status: number; headers: Record<string, string>; text: string } } {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage
  Object.assign(req, { method, headers: {} })
  const out = { status: 0, headers: {} as Record<string, string>, text: '' }
  const res = {
    headersSent: false,
    writableEnded: false,
    writeHead(status: number, headers: Record<string, string>) {
      out.status = status
      out.headers = headers
      this.headersSent = true
      return this
    },
    write(chunk: string) {
      out.text += chunk
      return true
    },
    end(chunk?: string) {
      if (chunk) out.text += chunk
      this.writableEnded = true
    },
    on: () => res,
  }
  return { req, res: res as unknown as ServerResponse, out }
}

describe('the borrowed engines', () => {
  it('lists the models and streams an answer as OpenAI server-sent events', async () => {
    const stream = vi.fn(async (_r: unknown, onText: (t: string) => void) => {
      onText('Hel')
      onText('lo.')
      return 'Hello.'
    })
    const { families, phone } = setup({ engines: { ready: () => true, models: () => ['claude-sonnet-5-5'], defaultModel: () => 'claude-sonnet-5-5', stream, onChange: () => () => undefined } })
    const models = exchange('GET')
    await families.engines(models.req, models.res, '/models', phone)
    expect(JSON.parse(models.out.text)).toMatchObject({ object: 'list', data: [{ id: 'claude-sonnet-5-5', object: 'model' }] })

    const chat = exchange('POST', { model: 'claude-sonnet-5-5', stream: true, messages: [{ role: 'user', content: 'Hi' }] })
    await families.engines(chat.req, chat.res, '/chat/completions', phone)
    expect(chat.out.headers['content-type']).toMatch(/^text\/event-stream/)
    expect(chat.out.headers['access-control-allow-origin']).toBeUndefined()
    const events = chat.out.text
      .split('\n\n')
      .filter(Boolean)
      .map((line) => line.replace(/^data: /, ''))
    expect(events.at(-1)).toBe('[DONE]')
    const chunks = events.slice(0, -1).map((e) => JSON.parse(e) as { object: string; choices: Array<{ delta: { content?: string }; finish_reason: string | null }> })
    expect(chunks.every((c) => c.object === 'chat.completion.chunk')).toBe(true)
    expect(chunks.map((c) => c.choices[0]?.delta.content ?? '').join('')).toBe('Hello.')
    expect(chunks.at(-1)?.choices[0]?.finish_reason).toBe('stop')
    expect(stream).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'Hi', model: 'claude-sonnet-5-5' }), expect.any(Function))

    const whole = exchange('POST', { messages: [{ role: 'user', content: 'Hi' }] })
    await families.engines(whole.req, whole.res, '/chat/completions', phone)
    expect(JSON.parse(whole.out.text)).toMatchObject({ object: 'chat.completion', choices: [{ message: { role: 'assistant', content: 'Hello.' }, finish_reason: 'stop' }] })

    const bad = exchange('POST', { messages: [] })
    await families.engines(bad.req, bad.res, '/chat/completions', phone)
    expect(bad.out.status).toBe(400)
  })
})

describe('the borrowed engines with AI off (ST-71)', () => {
  const status = { engine: 'api-key', apiKey: { state: 'saved' }, others: [] } as unknown as EngineStatus

  it('offers no engine while AI is off, even a ready one', () => {
    expect(linkEnginesReady({ aiEnabled: true }, status)).toBe(true)
    expect(linkEnginesReady({ aiEnabled: false }, status)).toBe(false)
    expect(linkEnginesReady({ aiEnabled: true }, undefined)).toBe(false)
  })

  it('tells the phone when AI goes off or comes back', () => {
    const on = { engine: 'api-key', model: 'claude-sonnet-5-5', aiEnabled: true }
    expect(linkEnginesChanged({ ...on, aiEnabled: false }, on)).toBe(true)
    expect(linkEnginesChanged(on, { ...on, aiEnabled: false })).toBe(true)
    expect(linkEnginesChanged({ ...on, model: 'other' }, on)).toBe(true)
    expect(linkEnginesChanged({ ...on }, on)).toBe(false)
  })
})

describe('the phone link’s helpers', () => {
  it('turns an OpenAI chat request into one quick call', () => {
    const one = quickRequestOf(
      {
        model: 'claude-sonnet-5-5',
        stream: true,
        messages: [
          { role: 'system', content: 'Be brief.' },
          { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
        ],
      },
      ['claude-sonnet-5-5'],
      'x',
    )
    expect(one).toEqual({ request: { system: 'Be brief.', prompt: 'Hi', model: 'claude-sonnet-5-5' }, model: 'claude-sonnet-5-5', stream: true })
    const many = quickRequestOf(
      {
        model: 'other',
        max_tokens: 50,
        messages: [
          { role: 'user', content: 'A' },
          { role: 'assistant', content: 'B' },
          { role: 'user', content: 'C' },
        ],
      },
      ['m'],
      'm',
    )
    expect(many.model).toBe('m')
    expect(many.request.maxTokens).toBe(50)
    expect(many.request.prompt).toContain('The person: A')
    expect(many.request.prompt).toContain('You: B')
    expect(() => quickRequestOf({ messages: [{ role: 'assistant', content: 'x' }] }, ['m'], 'm')).toThrow()
    expect(() => quickRequestOf({}, ['m'], 'm')).toThrow()
  })

  it('maps the guard’s action kinds to the protocol’s', () => {
    expect(['payment', 'purchase', 'message', 'post', 'delete', 'account', 'security', 'navigate', undefined].map((a) => approvalKind(a as never))).toEqual(['payment', 'purchase', 'send', 'send', 'delete', 'account', 'account', 'other', 'unsure'])
  })

  it('sends only the details that are filled in', () => {
    expect(detailsBody({ givenName: '', additionalName: '', familyName: '', organization: '', line1: '', line2: '', line3: '', city: '', region: '', postalCode: '', country: '', email: 'a@b.c', tel: '' } as AddressView)).toEqual({ email: 'a@b.c' })
  })
})
