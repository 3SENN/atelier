/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The companion's phone tools (the link protocol › sense.*, tabs.*,
// tasks.*): a photo or a document scan from the connected phone, the phone's
// location, and a page or a task sent to it. A chat gets them only when it
// starts while a phone is connected (and never a private chat or a routine:
// private chats never cross the link, and a routine has nobody to ask). The
// phone asks its person every time; the location is asked here first too.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { LibraryFiles } from '../files/types'
import type { ClientTool, ClientToolContext, ClientToolResult } from '../agent/tools/registry'
import { LINK_LIMITS, LinkError, unb64 } from './protocol'
import type { LinkFamiliesImpl } from './families'
import type { PhoneLink } from './link'
import type { LinkSession } from './session'
import type { PhoneLinkAsk, PhoneLinkAskAnswer } from '@shared/phoneLink'

export const PHONE_TOOLS = ['phone_photo', 'phone_location', 'send_to_phone'] as const

export interface PhoneToolsDeps {
  link(): PhoneLink | null
  families(): LinkFamiliesImpl | null
  library(): LibraryFiles | null
  /** The active tab's address, when the companion sends "this page". */
  activeUrl(): string | null
  ask(ask: Omit<PhoneLinkAsk, 'id' | 'at' | 'until'>, options: { always: boolean }): Promise<PhoneLinkAskAnswer>
}

/** The connected phone that can do this (its switch on, and it said it takes part), or null. */
function phoneFor(deps: PhoneToolsDeps, need: 'sense' | 'tabs' | 'tasks'): LinkSession | null {
  for (const s of deps.link()?.sessions() ?? []) {
    const phone = s.phone
    if (phone && phone.switches[need] && s.has(need)) return s
  }
  return null
}

const fail = (text: string): ClientToolResult => ({ content: text, isError: true })

function linkFailure(err: unknown): ClientToolResult {
  if (err instanceof LinkError) {
    if (err.code === 'denied') return fail('The person said no on the phone.')
    if (err.code === 'timeout') return fail('The phone didn’t answer in time (nobody answered there).')
    if (err.code === 'unavailable') return fail(`The phone can’t do that: ${err.message}`)
    return fail(`The phone answered ${err.code}: ${err.message}`)
  }
  return fail(err instanceof Error ? err.message : String(err))
}

interface WireFile {
  name: string
  mime: string
  data: string
}

function wireFiles(reply: Record<string, unknown>): WireFile[] {
  const list = Array.isArray(reply.files) ? reply.files : reply.file ? [reply.file] : []
  return list.flatMap((f) => {
    const o = f && typeof f === 'object' ? (f as Record<string, unknown>) : {}
    return typeof o.data === 'string' && typeof o.mime === 'string' ? [{ name: typeof o.name === 'string' ? o.name.slice(0, 80) : 'photo.jpg', mime: o.mime, data: o.data }] : []
  })
}

const photoInput = z.object({ kind: z.enum(['photo', 'scan']).default('photo'), prompt: z.string().trim().min(1).max(200) }).strict()
const locationInput = z.object({ reason: z.string().trim().min(1).max(200) }).strict()
const sendInput = z
  .object({ url: z.string().max(LINK_LIMITS.urlChars).optional(), task: z.string().trim().min(1).max(4_000).optional(), title: z.string().trim().max(120).optional() })
  .strict()
  .refine((v) => !(v.url && v.task), 'Send a page or a task, not both.')

export function createPhoneTools(deps: PhoneToolsDeps): ClientTool[] {
  // A chat gets them while a phone is connected when it starts; a call later finds out whether it still is.
  const enabledFor = (need: 'sense' | 'tabs' | 'tasks') => (setup: { private: boolean; routine: boolean }) => !setup.private && !setup.routine && phoneFor(deps, need) !== null

  const photo: ClientTool<z.infer<typeof photoInput>> = {
    name: 'phone_photo',
    group: 'phone',
    description:
      'Asks the person’s phone (connected to this computer) to take a photo, or scan a document, and returns it as a file in this chat. The phone asks its person first; they may say no. Use it when the person wants to show you something in the room, or to scan a paper.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['photo', 'scan'], description: 'photo (one picture) or scan (a document, one picture per page). Default photo.' },
        prompt: { type: 'string', maxLength: 200, description: 'Why, in a few words the person reads on the phone ("A photo of the router’s label").' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    parse: photoInput,
    enabled: enabledFor('sense'),
    async run(input, ctx: ClientToolContext) {
      const session = phoneFor(deps, 'sense')
      if (!session) return fail('No phone is connected now.')
      let reply: Record<string, unknown>
      try {
        reply = await session.request('sense.request', { kind: input.kind, prompt: input.prompt }, LINK_LIMITS.personMs)
      } catch (err) {
        return linkFailure(err)
      }
      const files = wireFiles(reply).slice(0, 8)
      if (files.length === 0) return fail('The phone sent nothing back.')
      const images: NonNullable<ClientToolResult['images']> = []
      const saved: string[] = []
      for (const [i, file] of files.entries()) {
        const bytes = unb64(file.data)
        if (!bytes) continue
        const name = input.kind === 'scan' ? `scan-${i + 1}.jpg` : file.name || 'photo.jpg'
        try {
          const ref = deps.library()?.addGenerated({ chatId: ctx.chatId, companionId: ctx.companionId, name, mediaType: file.mime, bytes })
          if (ref) {
            ctx.emit({ type: 'file-produced', turnId: randomUUID(), file: ref })
            saved.push(ref.name)
          }
        } catch {
          // The picture still goes to the model below.
        }
        if (file.mime === 'image/jpeg' || file.mime === 'image/png') images.push({ mediaType: file.mime, data: bytes.toString('base64') })
      }
      return { content: JSON.stringify({ from: session.phone?.name ?? 'the phone', kind: input.kind, pages: files.length, saved }), images }
    },
  }

  const location: ClientTool<z.infer<typeof locationInput>> = {
    name: 'phone_location',
    group: 'phone',
    description: 'Asks where the person’s phone is (latitude, longitude, accuracy in metres). The person is asked on this computer first, then on the phone. Use it only when the task needs it (directions, a nearby search), and say why.',
    inputSchema: { type: 'object', properties: { reason: { type: 'string', maxLength: 200, description: 'Why you need it, in words the person reads.' } }, required: ['reason'], additionalProperties: false },
    parse: locationInput,
    enabled: enabledFor('sense'),
    async run(input) {
      const session = phoneFor(deps, 'sense')
      const phone = session?.phone
      if (!session || !phone) return fail('No phone is connected now.')
      const answer = await deps.ask({ kind: 'location', phoneId: phone.id, phoneName: phone.name, title: input.reason, detail: null, host: null }, { always: false })
      if (answer === 'deny') return fail('The person said no on this computer.')
      try {
        const reply = await session.request('sense.request', { kind: 'location', prompt: input.reason }, LINK_LIMITS.personMs)
        const { lat, lon, accuracy, at } = reply
        if (typeof lat !== 'number' || typeof lon !== 'number') return fail('The phone sent no location.')
        return { content: JSON.stringify({ lat, lon, accuracy_m: typeof accuracy === 'number' ? accuracy : null, at: typeof at === 'number' ? new Date(at).toISOString() : null }) }
      } catch (err) {
        return linkFailure(err)
      }
    },
  }

  const send: ClientTool<z.infer<typeof sendInput>> = {
    name: 'send_to_phone',
    group: 'phone',
    description:
      'Sends something to the person’s phone. With url (or nothing: the tab in front), the page opens in a tab there. With task, the phone carries the task out by itself in a normal tab and this waits for its result (up to ten minutes). The phone asks its person first either way.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'An http or https address to open on the phone. Leave out (with no task) for the tab in front here.' },
        task: { type: 'string', maxLength: 4000, description: 'A task in words for the phone to do ("Check in for the 9:40 train").' },
        title: { type: 'string', maxLength: 120, description: 'A short title for the task.' },
      },
      additionalProperties: false,
    },
    parse: sendInput,
    enabled: enabledFor('tabs'),
    async run(input, ctx) {
      if (input.task) {
        const session = phoneFor(deps, 'tasks')
        const families = deps.families()
        if (!session || !families) return fail('No phone that takes tasks is connected now.')
        try {
          const id = await families.handTask(session, { goal: input.task, url: input.url ?? null, ...(input.title ? { title: input.title } : {}) })
          const timeout = AbortSignal.timeout(10 * 60_000)
          const done = await families.taskDone(id, AbortSignal.any([ctx.signal, timeout]))
          if (ctx.signal.aborted) await families.stopTask(id).catch(() => undefined)
          return {
            content: JSON.stringify({
              id,
              status: done.status,
              note: done.note ?? null,
              ...(typeof done.text === 'string' ? { text: done.text.slice(0, 8_000) } : {}),
              ...(typeof done.url === 'string' ? { url: done.url } : {}),
              ...(timeout.aborted ? { waited: 'ten minutes; it may still be running on the phone' } : {}),
            }),
          }
        } catch (err) {
          return linkFailure(err)
        }
      }
      const session = phoneFor(deps, 'tabs')
      if (!session) return fail('No phone is connected now.')
      const url = input.url ?? deps.activeUrl()
      if (!url || !/^https?:\/\//i.test(url)) return fail('There is no web page to send: give a url.')
      try {
        const reply = await session.request('tabs.open', { url, focus: true }, LINK_LIMITS.personMs)
        return { content: JSON.stringify({ opened: url, tab: reply.id ?? null, on: session.phone?.name ?? 'the phone' }) }
      } catch (err) {
        return linkFailure(err)
      }
    },
  }

  return [photo, location, send] as ClientTool[]
}
