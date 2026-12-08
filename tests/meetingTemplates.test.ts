/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { MEETING_TEMPLATES, isMeetingTemplate } from '@shared/meetings'
import type { QuickModel } from '../src/main/agent/quick'
import { MEETINGS_SCHEMAS } from '../src/main/meetings/schemas'
import { MeetingFileStore, readMeta } from '../src/main/meetings/store'
import { FileMeetingSummarizer, SUMMARY_SYSTEM, TEMPLATE_GUIDANCE, mergePrompt, summarySystem, type ModelNotes } from '../src/main/meetings/summarize'

// Meeting templates: the kind of meeting (1:1, stand-up, sales call…) only
// changes what the instructions ask the notes to emphasise. The JSON the
// model returns, and the notes saved, keep one shape for every template.

let root: string

beforeEach(() => {
  root = join(mkdtempSync(join(tmpdir(), 'atelier-templates-')), 'meetings')
})

afterEach(() => {
  rmSync(join(root, '..'), { recursive: true, force: true })
})

const NOTES: ModelNotes = { title: 'Stand-up', summary: 'All on track.', takeaways: ['Blocked on review'], decisions: [], actionItems: [], participants: [] }

function recordingQuick(): QuickModel & { calls: Array<{ system: string; prompt: string }> } {
  const calls: Array<{ system: string; prompt: string }> = []
  return {
    calls,
    ready: async () => ({ ok: true, engine: null }),
    text: async () => '',
    structured: async () => '',
    stream: async () => '',
    toolLoop: async () => ({ text: '', history: [] }),
    json: async <T,>(r: { system?: string; prompt: string; schema: z.ZodType<T> }) => {
      calls.push({ system: r.system ?? '', prompt: r.prompt })
      return r.schema.parse(NOTES)
    },
  }
}

describe('summarySystem', () => {
  it('is today’s prompt for General, and only adds guidance for the others', () => {
    expect(summarySystem('general')).toBe(SUMMARY_SYSTEM)
    expect(summarySystem()).toBe(SUMMARY_SYSTEM)
    for (const template of MEETING_TEMPLATES.filter((t) => t !== 'general')) {
      const system = summarySystem(template)
      expect(system, template).toContain(TEMPLATE_GUIDANCE[template])
      // The same rules and the same JSON shape, whatever the template.
      expect(system.replace(`${TEMPLATE_GUIDANCE[template]}\n`, '')).toBe(SUMMARY_SYSTEM)
    }
    expect(summarySystem('standup')).toMatch(/stand-up/i)
    expect(summarySystem('interview')).toMatch(/never rate or judge/)
  })

  it('adds the rule for the person’s own notes only when there are some', () => {
    expect(summarySystem('general', { notes: false })).not.toContain('[Note]')
    expect(summarySystem('general', { notes: true })).toContain('Lines marked [Note] are notes the person typed themselves')
    expect(summarySystem('sales', { notes: true })).toMatch(/customer[\s\S]*\[Note\]/)
  })

  it('passes the person’s notes on to the merge', () => {
    expect(mergePrompt('T', [NOTES], ['Ask about pricing'])).toContain('The person’s own notes:\n[Note] Ask about pricing')
    expect(mergePrompt('T', [NOTES])).not.toContain('own notes')
  })
})

describe('the template on a meeting', () => {
  it('defaults to General for old meetings and keeps a chosen one in meta.json', () => {
    expect(readMeta({ title: 'Old' }, '11111111-1111-4111-8111-111111111111', { you: 'You', others: 'Others' })?.template).toBe('general')
    expect(readMeta({ template: 'nonsense' }, '11111111-1111-4111-8111-111111111111', { you: 'You', others: 'Others' })?.template).toBe('general')
    const s = new MeetingFileStore(root, { labels: { you: 'You', others: 'Others' } })
    s.load()
    const m = s.create({ kind: 'meeting', title: 'Daily', locale: 'en-US', startedAt: 1, recordAudio: false })
    expect(s.get(m.id)?.template).toBe('general')
    s.setTemplate(m.id, 'standup')
    expect(JSON.parse(readFileSync(join(root, m.id, 'meta.json'), 'utf8')).template).toBe('standup')
    const again = new MeetingFileStore(root, { labels: { you: 'You', others: 'Others' } })
    again.load()
    expect(again.get(m.id)?.template).toBe('standup')
    expect(() => s.setTemplate(m.id, 'bogus' as never)).toThrow()
  })

  it('summarises with the meeting’s template and its typed notes, keeping the notes’ shape', async () => {
    const s = new MeetingFileStore(root, { labels: { you: 'You', others: 'Others' } })
    s.load()
    const m = s.create({ kind: 'meeting', title: 'Daily', locale: 'en-US', startedAt: 1, recordAudio: false })
    s.appendSegment(m.id, { source: 'mic', text: 'I finished the export.', startMs: 0, endMs: 900 })
    s.addNote(m.id, 'Blocked on review', 500)
    s.finish(m.id, { endedAt: 2, durationMs: 1000, audio: null, status: 'transcribed' })
    s.setTemplate(m.id, 'standup')
    const quick = recordingQuick()
    await new FileMeetingSummarizer({ store: s, quick, queuePath: join(root, 'pending.json') }).request(m.id)
    expect(quick.calls).toHaveLength(1)
    expect(quick.calls[0]?.system).toBe(summarySystem('standup', { notes: true }))
    expect(quick.calls[0]?.prompt).toContain('[0:00] [Note] Blocked on review')
    expect(Object.keys(s.get(m.id)?.summary ?? {}).sort()).toEqual(['actionItems', 'decisions', 'participants', 'summary', 'takeaways', 'title'])
  })

  it('validates the template and note across IPC', () => {
    const id = '11111111-1111-4111-8111-111111111111'
    expect(MEETINGS_SCHEMAS.meetings.setTemplate.safeParse([id, 'one-on-one']).success).toBe(true)
    expect(MEETINGS_SCHEMAS.meetings.setTemplate.safeParse([id, 'podcast']).success).toBe(false)
    expect(MEETINGS_SCHEMAS.meetings.addNote.safeParse([id, 'Ask about it']).success).toBe(true)
    expect(MEETINGS_SCHEMAS.meetings.addNote.safeParse([id, '   ']).success).toBe(false)
    expect(MEETINGS_SCHEMAS.meetings.addNote.safeParse([id, 'x'.repeat(2001)]).success).toBe(false)
    expect(MEETINGS_SCHEMAS.meetings.addNote.safeParse(['not-an-id', 'x']).success).toBe(false)
    expect(isMeetingTemplate('lecture')).toBe(true)
    expect(isMeetingTemplate('LECTURE')).toBe(false)
  })
})
