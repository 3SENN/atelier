/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { localEngineHears, type HelperCommand, type LocalModelId, type LocalModelStatus, type TranscriptionSettings } from '../src/shared/speech'
import { createSpeechBroker } from '../src/main/speech/broker'
import { createFakeSpeechHelper, type FakeLine } from '../src/main/speech/fake'
import { HelperLink } from '../src/main/speech/helper'
import { MODEL_CATALOG, ModelManager, SPARE_BYTES, type FetchLike, type ModelFile } from '../src/main/speech/models'
import { parseHelperLine } from '../src/main/speech/protocol'

// MV-19, MV-20: Atelier's own models (pinned, checked, resumable downloads)
// and the broker sending them to a helper that can run them.

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const tempDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'atelier-models-'))
  dirs.push(d)
  return d
}

const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
const blob = (n: number, seed: number): Buffer => Buffer.from(Array.from({ length: n }, (_, i) => (i * 31 + seed) % 251))

/** A tiny catalog and a server for it that honours ranges (or not), and can stop part-way. */
function fixture(o: { ranges?: boolean; cutAt?: number; corrupt?: boolean } = {}) {
  const files = { a: blob(5000, 1), b: blob(1200, 7) }
  const entry = (name: keyof typeof files): ModelFile => ({ name: `${name}.onnx`, url: `https://models.test/${name}`, bytes: files[name].length, sha256: sha(files[name]) })
  const catalog: Record<LocalModelId, readonly ModelFile[]> = { speech: [entry('a'), entry('b')], speakers: [entry('b')] }
  const requests: Array<{ url: string; range: string | null }> = []
  let cut = o.cutAt ?? null
  const fetch: FetchLike = async (url, init) => {
    const name = url.split('/').pop() as keyof typeof files
    let body = files[name]
    if (o.corrupt) body = Buffer.from(body.map((v, i) => (i === 10 ? v ^ 1 : v)))
    const range = init.headers.Range ?? null
    requests.push({ url, range })
    let status = 200
    if (range && o.ranges !== false) {
      const from = Number(/bytes=(\d+)-/.exec(range)?.[1] ?? 0)
      body = body.subarray(from)
      status = 206
    }
    let send = body
    if (cut !== null) {
      send = body.subarray(0, cut)
      cut = null
    }
    return {
      status,
      ok: true,
      body: new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new Uint8Array(send))
          c.close()
        },
      }),
    }
  }
  return { catalog, fetch, requests, files }
}

describe('the model catalog', () => {
  it('pins every file to a revision and a checksum', () => {
    for (const f of [...MODEL_CATALOG.speech, ...MODEL_CATALOG.speakers]) {
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(f.bytes).toBeGreaterThan(0)
      expect(f.url).toMatch(/^https:\/\/(huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\/|github\.com\/k2-fsa\/sherpa-onnx\/releases\/download\/)/)
    }
  })
})

describe('the languages it hears', () => {
  it('hears Parakeet’s 25 European languages, by their language code', () => {
    for (const locale of ['en-US', 'nl-NL', 'de-DE', 'fr', 'uk-UA', 'pt_BR', 'MT-mt']) expect(localEngineHears(locale)).toBe(true)
    for (const locale of ['ja-JP', 'zh-CN', 'ar', 'tr-TR', 'no-NO', 'ga-IE', '', '-']) expect(localEngineHears(locale)).toBe(false)
  })
})

describe('ModelManager', () => {
  it('is absent until downloaded, reads nothing to say so, and is ready after', async () => {
    const dir = tempDir()
    const { catalog, fetch } = fixture()
    const seen: LocalModelStatus[] = []
    const m = new ModelManager({ dir, fetch, catalog, onChange: (s) => seen.push(s) })
    expect(await m.status('speech')).toMatchObject({ state: 'absent', bytes: 6200 })
    expect(await m.speechPaths()).toBeNull()
    await m.download('speech')
    expect(await m.status('speech')).toMatchObject({ state: 'ready' })
    expect(seen.some((s) => s.state === 'downloading')).toBe(true)
    expect(seen.at(-1)?.state).toBe('ready')
    expect(readFileSync(join(dir, 'speech', 'a.onnx')).length).toBe(5000)
    // A fresh manager sees it from the verified list and the sizes alone.
    expect(await new ModelManager({ dir, fetch, catalog }).status('speech')).toMatchObject({ state: 'ready' })
  })

  it('resumes a stopped download where it left off', async () => {
    const dir = tempDir()
    const f = fixture({ cutAt: 2000 })
    const m = new ModelManager({ dir, fetch: f.fetch, catalog: f.catalog })
    await expect(m.download('speech')).rejects.toThrow(/stopped early/)
    expect(await m.status('speech')).toMatchObject({ state: 'failed' })
    await m.download('speech')
    expect(f.requests.filter((r) => r.url.endsWith('/a')).map((r) => r.range)).toEqual([null, 'bytes=2000-'])
    expect(sha(readFileSync(join(dir, 'speech', 'a.onnx')))).toBe(f.catalog.speech[0]!.sha256)
  })

  it('starts a file over when the server ignores the range', async () => {
    const dir = tempDir()
    writeFileSync(join(tempDir(), 'x'), '')
    const f = fixture({ ranges: false, cutAt: 1000 })
    const m = new ModelManager({ dir, fetch: f.fetch, catalog: f.catalog })
    await expect(m.download('speakers')).rejects.toThrow()
    await m.download('speakers')
    expect(await m.status('speakers')).toMatchObject({ state: 'ready' })
  })

  it('throws away a file that fails its checksum', async () => {
    const dir = tempDir()
    const f = fixture({ corrupt: true })
    const m = new ModelManager({ dir, fetch: f.fetch, catalog: f.catalog })
    await expect(m.download('speakers')).rejects.toThrow(/checksum/)
    expect(existsSync(join(dir, 'speakers', 'b.onnx'))).toBe(false)
    expect(existsSync(join(dir, 'speakers', 'b.onnx.part'))).toBe(false)
    expect(await m.status('speakers')).toMatchObject({ state: 'failed' })
  })

  it('says what went wrong in the app’s language, a dropped connection included', async () => {
    const { setLanguage } = await import('../src/shared/i18n/core')
    setLanguage('nl')
    try {
      const corrupt = fixture({ corrupt: true })
      const m = new ModelManager({ dir: tempDir(), fetch: corrupt.fetch, catalog: corrupt.catalog })
      await expect(m.download('speakers')).rejects.toThrow('b.onnx klopte niet met zijn controlesom en is weggegooid. Probeer opnieuw om hem opnieuw te downloaden.')
      expect(await m.status('speakers')).toMatchObject({ state: 'failed', error: 'b.onnx klopte niet met zijn controlesom en is weggegooid. Probeer opnieuw om hem opnieuw te downloaden.' })
      const offline: FetchLike = async () => {
        throw new TypeError('net::ERR_INTERNET_DISCONNECTED')
      }
      const n = new ModelManager({ dir: tempDir(), fetch: offline, catalog: corrupt.catalog })
      await expect(n.download('speakers')).rejects.toThrow(/onderbroken/)
      const full = new ModelManager({ dir: tempDir(), fetch: corrupt.fetch, catalog: corrupt.catalog, freeBytes: async () => 0 })
      await expect(full.download('speakers')).rejects.toThrow('Er is niet genoeg vrije schijfruimte voor het model.')
    } finally {
      setLanguage('en')
    }
  })

  it('stops using a model the helper couldn’t load, and removes one', async () => {
    const dir = tempDir()
    const f = fixture()
    const m = new ModelManager({ dir, fetch: f.fetch, catalog: f.catalog })
    await m.download('speakers')
    expect(await m.speakerPaths()).not.toBeNull()
    m.markFailed('speakers', 'damaged')
    expect(await m.speakerPaths()).toBeNull()
    await m.remove('speakers')
    expect(await m.status('speakers')).toMatchObject({ state: 'absent' })
    expect(existsSync(join(dir, 'speakers'))).toBe(false)
  })

  it('hashes the files again on Try again after the helper couldn’t load them, and fetches only a damaged one', async () => {
    const dir = tempDir()
    const f = fixture()
    const m = new ModelManager({ dir, fetch: f.fetch, catalog: f.catalog })
    await m.download('speech')
    // Damaged on disk after it was checked: same size, different bytes.
    const a = join(dir, 'speech', 'a.onnx')
    const bytes = readFileSync(a)
    bytes[0] = bytes[0]! ^ 0xff
    writeFileSync(a, bytes)
    m.markFailed('speech', 'damaged')
    f.requests.length = 0
    await m.download('speech')
    expect(f.requests.map((r) => r.url)).toEqual(['https://models.test/a'])
    expect(sha(readFileSync(a))).toBe(f.catalog.speech[0]!.sha256)
    expect(await m.status('speech')).toMatchObject({ state: 'ready' })
  })

  it('asks for room for what is left to download, not for what a stopped download already holds', async () => {
    const dir = tempDir()
    const f = fixture()
    // 4000 of a's 5000 bytes came in before it stopped; b (1200) hasn't started: 2200 bytes to go.
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(dir, 'speech'), { recursive: true })
    writeFileSync(join(dir, 'speech', 'a.onnx.part'), f.files.a.subarray(0, 4000))
    const tight = new ModelManager({ dir, fetch: f.fetch, catalog: f.catalog, freeBytes: async () => SPARE_BYTES + 2300 })
    await tight.download('speech')
    expect(await tight.status('speech')).toMatchObject({ state: 'ready' })
    expect(f.requests[0]).toEqual({ url: 'https://models.test/a', range: 'bytes=4000-' })

    const full = new ModelManager({ dir: tempDir(), fetch: f.fetch, catalog: f.catalog, freeBytes: async () => SPARE_BYTES + 2300 })
    await expect(full.download('speech')).rejects.toThrow(/disk space/)
  })

  it('settles a cancelled download without an error, and starts one asked for meanwhile after it', async () => {
    const dir = tempDir()
    const f = fixture()
    let hang = true
    const fetch: FetchLike = async (url, init) => {
      if (!hang) return f.fetch(url, init)
      hang = false
      // A server that sends a little and then nothing, until the download is cancelled.
      return {
        status: 200,
        ok: true,
        body: new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new Uint8Array(f.files.b.subarray(0, 100)))
            init.signal.addEventListener('abort', () => c.error(new DOMException('Aborted', 'AbortError')))
          },
        }),
      }
    }
    const m = new ModelManager({ dir, fetch, catalog: f.catalog })
    const first = m.download('speakers')
    await new Promise((r) => setTimeout(r, 20))
    expect(await m.status('speakers')).toMatchObject({ state: 'downloading' })
    m.cancel('speakers')
    const second = m.download('speakers')
    await expect(first).resolves.toBeUndefined()
    await second
    expect(await m.status('speakers')).toMatchObject({ state: 'ready' })
  })
})

describe('the helper protocol', () => {
  it('reads what a helper adds to v2, and a diarized answer', () => {
    expect(parseHelperLine('{"type":"ready","version":2,"features":["local-asr","diarize"]}')).toEqual({ type: 'ready', version: 2, features: ['local-asr', 'diarize'] })
    expect(parseHelperLine('{"type":"ready","version":2}')).toEqual({ type: 'ready', version: 2 })
    expect(parseHelperLine('{"type":"ready","version":2,"features":"nope"}')).toEqual({ type: 'ready', version: 2, features: [] })
    expect(parseHelperLine('{"type":"diarized","id":"d1","turns":[{"startMs":0,"endMs":900,"speaker":1}]}')).toEqual({ type: 'diarized', id: 'd1', turns: [{ startMs: 0, endMs: 900, speaker: 1 }] })
    expect(parseHelperLine('{"type":"error","code":"model-failed","message":"x","fatal":true}')).toMatchObject({ code: 'model-failed' })
  })
})

describe('the broker and the local engine', () => {
  const SETTINGS: TranscriptionSettings = {
    mic: 'built-in', locale: null, secondaryLocale: null, vocabulary: '', autoSummarize: true, alertCalendar: true, alertMeetingSites: true,
    micSensitivity: 1, systemSensitivity: 1, recordAudio: false, recordOnly: false, setupDismissed: false, alertDesktopCalls: true, desktopCallsMuted: [],
    engine: 'local', speakers: true,
  }
  const READY: FakeLine = { on: 'hello', lines: [{ type: 'ready', version: 2, features: ['local-asr', 'diarize'] }] }
  const PATHS = { encoder: 'C:/m/e', decoder: 'C:/m/d', joiner: 'C:/m/j', tokens: 'C:/m/t', vad: 'C:/m/v' }

  function setup(script: FakeLine[], settings: Partial<TranscriptionSettings> = {}) {
    const spawn = createFakeSpeechHelper(script)
    const link = new HelperLink({ path: 'fake', assumeExists: true, spawn, handshakeMs: 200, retryAfterMs: 0 })
    const failed: string[] = []
    const models = {
      speechPaths: async () => PATHS,
      speakerPaths: async () => ({ segmentation: 'C:/m/seg', embedding: 'C:/m/emb' }),
      markFailed: (id: LocalModelId) => void failed.push(id),
    }
    const broker = createSpeechBroker({ link, platform: 'win32', settings: () => ({ ...SETTINGS, ...settings }), startTimeoutMs: 300, stopTimeoutMs: 300, replyTimeoutMs: 300, models })
    const starts = (): Array<Extract<HelperCommand, { cmd: 'start' }>> => (spawn.last()?.commands ?? []).filter((c): c is Extract<HelperCommand, { cmd: 'start' }> => c.cmd === 'start')
    return { broker, spawn, failed, starts }
  }

  it('sends the model when the local engine is chosen and the helper can run it', async () => {
    const { broker, starts } = setup([READY])
    await broker.begin({ purpose: 'dictation', mode: 'dictation' })
    expect(starts()[0]?.model).toEqual(PATHS)
  })

  it('leaves it out for the system engine, or a helper without it', async () => {
    const system = setup([READY], { engine: 'system' })
    await system.broker.begin({ purpose: 'dictation', mode: 'dictation' })
    expect(system.starts()[0]?.model).toBeUndefined()
    const old = setup([])
    await old.broker.begin({ purpose: 'dictation', mode: 'dictation' })
    expect(old.starts()[0]?.model).toBeUndefined()
  })

  it('falls back to the system engine when the model won’t load', async () => {
    const { broker, starts, failed } = setup([READY, { on: 'start', once: true, lines: [{ type: 'error', session: '$session', code: 'model-failed', message: 'damaged', fatal: true }] }])
    const session = await broker.begin({ purpose: 'dictation', mode: 'dictation' })
    const heard: string[] = []
    session.on((e) => heard.push(e.type === 'error' ? `error:${e.code}` : e.type))
    expect(session.id).toBeTruthy()
    expect(starts().map((s) => Boolean(s.model))).toEqual([true, false])
    expect(failed).toEqual(['speech'])
    // The session the system's engine started is the live one: it isn't ended by the model's failure, and stopping it reaches the helper.
    expect(broker.status().active?.id).toBe(session.id)
    await session.stop()
    expect(heard).not.toContain('error:model-failed')
    expect(heard).toContain('stopped')
  })

  it('falls back for a file too, whether the helper calls the failure fatal or not', async () => {
    for (const fatal of [true, false]) {
      const { broker, spawn, failed } = setup([READY, { on: 'transcribe', once: true, lines: [{ type: 'error', session: '$session', code: 'model-failed', message: 'damaged', fatal }] }])
      const events: string[] = []
      await broker.transcribeFile('C:/rec/a.m4a', (e) => events.push(e.type === 'error' ? `error:${e.code}` : e.type))
      const sent = (spawn.last()?.commands ?? []).filter((c): c is Extract<HelperCommand, { cmd: 'transcribe' }> => c.cmd === 'transcribe')
      expect(sent.map((c) => Boolean(c.model)), String(fatal)).toEqual([true, false])
      expect(failed).toEqual(['speech'])
      expect(events).toEqual(['progress', 'stopped'])
      expect(broker.status().active).toBeNull()
    }
  })

  it('falls back when the helper stops while loading the model (a crash, out of memory)', async () => {
    const sent: HelperCommand[] = []
    // The helper dies on a start or transcribe that carries the model; a fresh one runs without it.
    const crash = (on: 'start' | 'transcribe'): FakeLine => ({
      on,
      lines: (cmd) => {
        sent.push(cmd)
        if ('model' in cmd && cmd.model) {
          setImmediate(() => void spawnRef.current?.last()?.kill())
          return []
        }
        return on === 'start'
          ? [{ type: 'started', session: '$session', mode: 'dictation', onDevice: false, systemAudio: false, deviceId: null, locale: 'en-US', fallbackDevice: false }]
          : [
              { type: 'progress', session: '$session', fraction: 1 },
              { type: 'stopped', session: '$session', durationMs: 1000, audio: null },
            ]
      },
    })
    const spawnRef: { current: ReturnType<typeof setup>['spawn'] | null } = { current: null }
    const live = setup([READY, crash('start'), crash('transcribe')])
    spawnRef.current = live.spawn
    const session = await live.broker.begin({ purpose: 'dictation', mode: 'dictation' })
    const heard: string[] = []
    session.on((e) => heard.push(e.type === 'error' ? `error:${e.code}` : e.type))
    expect(sent.filter((c) => c.cmd === 'start').map((c) => 'model' in c && Boolean(c.model))).toEqual([true, false])
    expect(live.failed).toEqual(['speech'])
    expect(live.broker.status().active?.id).toBe(session.id)
    await session.stop()
    expect(heard).not.toContain('error:helper-failed')

    const events: string[] = []
    await live.broker.transcribeFile('C:/rec/a.m4a', (e) => events.push(e.type === 'error' ? `error:${e.code}` : e.type))
    expect(sent.filter((c) => c.cmd === 'transcribe').map((c) => 'model' in c && Boolean(c.model))).toEqual([true, false])
    expect(live.failed).toEqual(['speech', 'speech'])
    expect(events).toEqual(['progress', 'stopped'])
  })

  it('hears a language Windows lacks with the model, and only with the model', async () => {
    // Windows offers English only; the person speaks Polish (or Windows' own language is Polish).
    const ENGLISH_ONLY: FakeLine = { on: 'locales', lines: [{ type: 'locales', system: 'pl-PL', items: [{ id: 'en-US', name: 'English (US)', onDevice: false }] }] }
    for (const settings of [{ locale: 'pl-PL' }, { locale: null }]) {
      const { broker, starts, spawn } = setup([READY, ENGLISH_ONLY], settings)
      const session = await broker.begin({ purpose: 'dictation', mode: 'dictation' })
      expect(starts()[0]).toMatchObject({ locale: 'pl-PL', model: PATHS })
      await session.stop()
      await broker.transcribeFile('C:/rec/a.m4a', () => undefined)
      const sent = (spawn.last()?.commands ?? []).filter((c): c is Extract<HelperCommand, { cmd: 'transcribe' }> => c.cmd === 'transcribe')
      expect(sent[0]).toMatchObject({ locale: 'pl-PL', model: PATHS })
    }
    // The system's engine still can't: the same language is refused there.
    const system = setup([READY, ENGLISH_ONLY], { locale: 'pl-PL', engine: 'system' })
    await expect(system.broker.begin({ purpose: 'dictation', mode: 'dictation' })).rejects.toMatchObject({ code: 'locale-unsupported' })
    await expect(system.broker.transcribeFile('C:/rec/a.m4a', () => undefined)).rejects.toMatchObject({ code: 'locale-unsupported' })
    // A language neither hears is refused with the model too.
    const neither = setup([READY, ENGLISH_ONLY], { locale: 'ja-JP' })
    await expect(neither.broker.begin({ purpose: 'dictation', mode: 'dictation' })).rejects.toMatchObject({ code: 'locale-unsupported' })
  })

  it('asks who spoke when', async () => {
    const { broker } = setup([READY])
    expect(await broker.diarize('C:/rec/audio.m4a', 2)).toEqual([
      { startMs: 0, endMs: 500, speaker: 0 },
      { startMs: 500, endMs: 1000, speaker: 1 },
    ])
    const none = setup([])
    expect(await none.broker.diarize('C:/rec/audio.m4a', null)).toBeNull()
  })
})
