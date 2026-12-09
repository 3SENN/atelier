/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/log', () => ({ log: { warn: () => undefined, debug: () => undefined, info: () => undefined } }))

import { chooseTtsVoice, defaultTtsVoice, guessLanguage, parseTtsVoice, TTS_LANGUAGES, TTS_SAMPLE_RATE, TTS_VOICES, ttsLanguageFor, ttsVoiceName, type TtsMark } from '@shared/tts'
import type { DeviceProcess } from '../src/main/decisions/device'
import { TtsDevice, ttsDir } from '../src/main/tts/device'
import { TTS_FILES, TTS_MANIFESTS } from '../src/main/tts/manifest'
import { TTS_SPEED_NEED, TtsChecker, ttsDownloadError, ttsSupport, ttsThreadLadder, type TtsHost } from '../src/main/tts/support'
import { Stretch } from '../src/main/tts/stretch'
import { prepareText, splitText, type TextConfig } from '../src/main/tts/text'
import { VoiceTokenizer, type TokenizerJson } from '../src/main/tts/tokenizer'
import { sampleAt, wordAt } from '../src/renderer/src/voice/ttsTiming'

// The Atelier voice (ST-16, RD-06): which voice reads what, the text it is given, its tokenizer, the speeds, the
// downloads, which computers get it and its speed check (ST-16a), the helper's read-alouds, the word being read, and
// (with ATELIER_VOICE_MODELS=<folder with en/ and nl/>) Kyutai's own token ids and a sentence read by each language.

describe('which voice reads', () => {
  const installed = (...languages: string[]) => (l: string) => languages.includes(l)

  it('saves an Atelier voice by language and name', () => {
    for (const voice of TTS_VOICES) expect(parseTtsVoice(ttsVoiceName(voice))).toEqual(voice)
    expect(parseTtsVoice('atelier:fr:alba')).toBeNull()
    expect(parseTtsVoice('Samantha')).toBeNull()
    expect(defaultTtsVoice('en').id).toBe('alba')
    expect(defaultTtsVoice('nl').id).toBe('daan')
  })

  it('speaks English and Dutch, whatever the region', () => {
    expect(ttsLanguageFor('en-GB')).toBe('en')
    expect(ttsLanguageFor('nl_BE')).toBe('nl')
    expect(ttsLanguageFor('fr')).toBeNull()
    expect(ttsLanguageFor('')).toBeNull()
  })

  it('reads with the chosen voice, another language’s first voice, or says why it can’t', () => {
    const marius = ttsVoiceName({ id: 'marius', language: 'en' })
    expect(chooseTtsVoice('Samantha', 'en', installed('en'))).toEqual({ kind: 'system' })
    expect(chooseTtsVoice(null, 'en', installed('en'))).toEqual({ kind: 'system' })
    expect(chooseTtsVoice(marius, 'en-US', installed('en'))).toEqual({ kind: 'atelier', voice: { id: 'marius', language: 'en', name: 'Marius' } })
    expect(chooseTtsVoice(marius, 'nl', installed('en', 'nl'))).toEqual({ kind: 'atelier', voice: defaultTtsVoice('nl') })
    expect(chooseTtsVoice(marius, 'nl', installed('en'))).toEqual({ kind: 'missing', language: 'nl' })
    expect(chooseTtsVoice(marius, 'fr-FR', installed('en', 'nl'))).toEqual({ kind: 'unsupported', lang: 'fr' })
    // A voice a later version no longer has still reads with its language's first.
    expect(chooseTtsVoice('atelier:en:gone', 'en', installed('en'))).toEqual({ kind: 'atelier', voice: defaultTtsVoice('en') })
  })

  it('guesses a reply’s language from its words, or keeps the app’s', () => {
    expect(guessLanguage('The voice runs on your computer, so nothing you read is sent anywhere.', 'nl')).toBe('en')
    expect(guessLanguage('De stem draait op je eigen computer, dus niets van wat je leest gaat ergens heen.', 'en')).toBe('nl')
    expect(guessLanguage('La voix fonctionne sur votre ordinateur et rien de ce que vous lisez n’est envoyé.', 'en')).toBe('fr')
    expect(guessLanguage('Okay, sure.', 'nl')).toBe('nl')
  })
})

const EN_TEXT: TextConfig = { pad_short: false, remove_semicolons: false, terminal_punctuation: true, capitalize: true, replace: { '\u2013': ',', '\u2014': ',', '\u2019': "'", '\u2018': "'" } }

describe('the text the model reads', () => {
  it('prepares a piece as Kyutai’s prepare_text_prompt does', () => {
    expect(prepareText('  hello there  ', EN_TEXT)).toEqual({ text: 'Hello there.', framesAfterEos: 3 })
    expect(prepareText('it\u2019s five words long now', EN_TEXT)).toEqual({ text: "It's five words long now.", framesAfterEos: 1 })
    expect(prepareText('a list:', EN_TEXT)?.text).toBe('A list.')
    expect(prepareText('wait \u2014', EN_TEXT)?.text).toBe('Wait.')
    expect(prepareText('"Really?" she asked', EN_TEXT)?.text).toBe('"Really?" she asked.')
    expect(prepareText('He said "go"', EN_TEXT)?.text).toBe('He said "go".')
    expect(prepareText('Done!)', EN_TEXT)?.text).toBe('Done!)')
    expect(prepareText(' \u2014 ', EN_TEXT)).toBeNull()
    expect(prepareText('', EN_TEXT)).toBeNull()
  })

  const words = (s: string): number => s.split(/\s+/).filter(Boolean).length

  it('reads whole sentences together while they fit, and says where each piece is', () => {
    const text = 'One two three. Four five six! Seven eight nine?'
    const pieces = splitText(text, words, 6)
    expect(pieces.map((p) => text.slice(p.start, p.end))).toEqual(['One two three. Four five six!', 'Seven eight nine?'])
  })

  it('cuts a long sentence at its commas, then at spaces', () => {
    const text = 'Alpha beta gamma, delta epsilon zeta eta theta iota kappa lambda mu.'
    const pieces = splitText(text, words, 4)
    expect(pieces.map((p) => text.slice(p.start, p.end))).toEqual(['Alpha beta gamma,', 'delta epsilon zeta eta', 'theta iota kappa lambda', 'mu.'])
  })

  it('keeps decimals and lines apart, and leaves out what has nothing to say', () => {
    const text = 'Pi is 3.14 or so.\nA heading\n\u2014\nThe end.'
    const pieces = splitText(text, words, 50)
    expect(pieces.map((p) => text.slice(p.start, p.end))).toEqual(['Pi is 3.14 or so.', 'A heading', 'The end.'])
  })
})

/** A tokenizer.json with a handful of pieces, its byte pieces, and its control pieces. */
function tinyTokenizer(): TokenizerJson {
  const vocab: Array<[string, number]> = [['<unk>', 0], ['<s>', 0], ['</s>', 0]]
  for (let b = 0; b < 256; b++) vocab.push([`<0x${b.toString(16).toUpperCase().padStart(2, '0')}>`, 0])
  vocab.push(['\u2581', -2], ['\u2581he', -3], ['llo', -3], ['\u2581hello', -4], ['h', -5], ['e', -5], ['l', -5], ['o', -5], ['\u2581w', -4], ['or', -4], ['ld', -4])
  return { model: { type: 'Unigram', unk_id: 0, byte_fallback: true, vocab }, added_tokens: [{ content: '<unk>', special: true }, { content: '<s>', special: true }, { content: '</s>', special: true }] }
}

describe('the voice tokenizer', () => {
  const tok = new VoiceTokenizer(tinyTokenizer())
  const id = (piece: string): number => (tinyTokenizer().model?.vocab as Array<[string, number]>).findIndex(([p]) => p === piece)

  it('picks the likeliest pieces of each word', () => {
    expect(tok.encode('hello world')).toEqual([id('\u2581hello'), id('\u2581w'), id('or'), id('ld')])
  })

  it('spells a character it has no piece for as its UTF-8 bytes', () => {
    expect(tok.encode('hé')).toEqual([id('\u2581'), id('h'), id('<0xC3>'), id('<0xA9>')])
    expect(tok.decode(tok.encode('hé world'))).toBe('hé world')
  })

  it('reads control pieces as text, not as controls', () => {
    expect(tok.encode('<s>')).not.toContain(id('<s>'))
  })

  it('keeps runs of spaces', () => {
    expect(tok.encode('hello  world')).toEqual([id('\u2581hello'), id('\u2581'), id('\u2581w'), id('or'), id('ld')])
  })
})

describe('the reader’s speeds', () => {
  const tone = (seconds: number, hz: number): Float32Array => Float32Array.from({ length: Math.round(seconds * TTS_SAMPLE_RATE) }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / TTS_SAMPLE_RATE))
  const stretch = (input: Float32Array, rate: number): Float32Array => {
    const s = new Stretch(rate, TTS_SAMPLE_RATE)
    const parts = [s.push(input.subarray(0, 7000)), s.push(input.subarray(7000)), s.flush()]
    const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
    let o = 0
    for (const p of parts) {
      out.set(p, o)
      o += p.length
    }
    return out
  }
  const crossings = (a: Float32Array): number => a.slice(2000, -2000).reduce((n, x, i, all) => (i > 0 && (all[i - 1] ?? 0) < 0 && x >= 0 ? n + 1 : n), 0)

  it('passes speed 1 through unchanged', () => {
    const input = tone(0.5, 220)
    expect(new Stretch(1, TTS_SAMPLE_RATE).push(input)).toBe(input)
  })

  it('makes speech shorter or longer by the speed, at the same pitch', () => {
    const input = tone(2, 220)
    for (const rate of [0.75, 1.5, 2]) {
      const out = stretch(input, rate)
      expect(Math.abs(out.length - input.length / rate)).toBeLessThan(0.03 * TTS_SAMPLE_RATE)
      // The same frequency: as many upward zero crossings a second.
      const perSecond = crossings(out) / ((out.length - 4000) / TTS_SAMPLE_RATE)
      expect(Math.abs(perSecond - 220)).toBeLessThan(6)
    }
  })
})

describe('the voice’s downloads', () => {
  it('lists every file of each language with its size and checksum, at a pinned version', () => {
    for (const language of TTS_LANGUAGES) {
      const m = TTS_MANIFESTS[language]
      expect(m.base).toBe(`https://huggingface.co/3SENN/atelier-voice/resolve/${m.version}/${language}/`)
      const paths = m.model.map((f) => f.path)
      for (const f of TTS_FILES) expect(paths).toContain(f)
      for (const v of TTS_VOICES.filter((v) => v.language === language)) expect(paths).toContain(`voice-${v.id}.f16`)
      for (const f of m.model) {
        expect(f.sha256).toMatch(/^[0-9a-f]{64}$/)
        expect(f.size).toBeGreaterThan(0)
        expect(f.url).toBe(f.path)
      }
    }
  })

  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'atelier-voice-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('counts a language as installed only when its files are all there', () => {
    expect(ttsDir(dir)).toBeNull()
    for (const f of TTS_FILES.slice(1)) writeFileSync(join(dir, f), 'x')
    expect(ttsDir(dir)).toBeNull()
    writeFileSync(join(dir, TTS_FILES[0]), '{}')
    expect(ttsDir(dir)).toBe(dir)
  })
})

/** A stand-in helper: each read-aloud gives one piece of 4800 samples, then ends; a check answers `speed`. */
class FakeHelper extends EventEmitter implements DeviceProcess {
  sent: Array<Record<string, unknown>> = []
  silent = false
  speed: number | string = 8
  postMessage(message: unknown): void {
    const m = message as { id: number; speak?: { text: string }; check?: unknown }
    this.sent.push(m as Record<string, unknown>)
    if (m.check && !this.silent) {
      const speed = this.speed
      queueMicrotask(() => this.emit('message', typeof speed === 'number' ? { id: m.id, type: 'checked', speed } : { id: m.id, type: 'error', message: speed }))
      return
    }
    if (!m.speak || this.silent) return
    queueMicrotask(() => {
      this.emit('message', { id: m.id, type: 'mark', start: 0, end: m.speak?.text.length, from: 0 })
      this.emit('message', { id: m.id, type: 'audio', audio: new Float32Array(4800).fill(0.1) })
      this.emit('message', { id: m.id, type: 'mark', start: 0, end: m.speak?.text.length, from: 0, speechEnd: 4000 })
      this.emit('message', { id: m.id, type: 'done' })
    })
  }
  kill(): boolean {
    queueMicrotask(() => this.emit('exit'))
    return true
  }
}

describe('which computers get the Atelier voice', () => {
  const GB = 2 ** 30
  const host = (over: Partial<TtsHost> = {}): TtsHost => ({ platform: 'win32', arch: 'x64', runtime: true, translated: false, memory: 16 * GB, threads: 12, ...over })

  it('offers it where ONNX Runtime runs with memory and threads to spare', () => {
    expect(ttsSupport(host())).toBeNull()
    expect(ttsSupport(host({ platform: 'darwin', arch: 'arm64' }))).toBeNull()
    // A "4 GB" computer reports a little less.
    expect(ttsSupport(host({ memory: 3.8 * GB, threads: 4 }))).toBeNull()
  })

  it('says why not on a Mac with an Intel processor, or with Atelier’s Intel version on Apple silicon', () => {
    expect(ttsSupport(host({ platform: 'darwin', arch: 'x64', runtime: false }))).toEqual({ reason: 'mac-intel' })
    expect(ttsSupport(host({ platform: 'darwin', arch: 'x64', runtime: false, translated: true }))).toEqual({ reason: 'mac-rosetta' })
  })

  it('says why not for a processor with no build, too little memory, or too few threads', () => {
    expect(ttsSupport(host({ platform: 'linux', arch: 'arm', runtime: false }))).toEqual({ reason: 'processor', arch: 'arm' })
    expect(ttsSupport(host({ memory: 2 * GB }))).toEqual({ reason: 'memory', have: 2, need: 4 })
    expect(ttsSupport(host({ threads: 2 }))).toEqual({ reason: 'threads', have: 2, need: 4 })
  })

  it('tries two threads first, then up to half the processor’s, four at most', () => {
    expect(ttsThreadLadder(4)).toEqual([2])
    expect(ttsThreadLadder(6)).toEqual([2, 3])
    expect(ttsThreadLadder(8)).toEqual([2, 4])
    expect(ttsThreadLadder(32)).toEqual([2, 4])
  })
})

describe('the speed check', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'atelier-voice-checks-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const checker = (speeds: Record<number, number | Error>, over: { machine?: string; version?: string; threads?: number } = {}) => {
    const measure = vi.fn(async (_language: string, threads: number) => {
      const speed = speeds[threads]
      if (speed instanceof Error) throw speed
      return speed ?? 0
    })
    const onSlow = vi.fn()
    const c = new TtsChecker({ file: join(dir, 'voice-checks.json'), machine: over.machine ?? 'pc', version: over.version ?? 'v0.1', threads: over.threads ?? 8, measure, onSlow })
    return { c, measure, onSlow }
  }

  it('passes a language fast enough with two threads, and remembers it for this computer and these voices', async () => {
    const { c, measure, onSlow } = checker({ 2: 9.4 })
    await expect(c.check('nl')).resolves.toEqual({ ok: true, speed: 9.4, threads: 2 })
    expect(measure).toHaveBeenCalledTimes(1)
    expect(onSlow).not.toHaveBeenCalled()
    expect(checker({}).c.verdict('nl')).toEqual({ ok: true, speed: 9.4, threads: 2 })
    // Another computer, or new voices: checked again.
    expect(checker({}, { machine: 'other' }).c.verdict('nl')).toBeNull()
    expect(checker({}, { version: 'v0.2' }).c.verdict('nl')).toBeNull()
  })

  it('tries more threads when two are too slow, and reads with them', async () => {
    const { c, measure } = checker({ 2: 2.1, 4: 3.6 })
    await expect(c.check('nl')).resolves.toEqual({ ok: true, speed: 3.6, threads: 4 })
    expect(measure.mock.calls.map((call) => call[1])).toEqual([2, 4])
    expect(c.threads('nl')).toBe(4)
  })

  it('fails a language too slow with every count, rounded down, and lets its download go', async () => {
    const { c, onSlow } = checker({ 2: 1.4, 4: 2.99 })
    const verdict = { ok: false, speed: 2.9, threads: 4 }
    await expect(c.check('nl')).resolves.toEqual(verdict)
    expect(onSlow).toHaveBeenCalledWith('nl', verdict)
    expect(c.threads('nl')).toBe(2)
    expect(TTS_SPEED_NEED).toBe(3)
    // Downloaded again: checked again.
    c.forget('nl')
    expect(c.verdict('nl')).toBeNull()
  })

  it('forgets every verdict, with its file, on Reset Atelier', async () => {
    const { c } = checker({ 2: 9.4 })
    await c.check('nl')
    await c.check('en')
    c.clear()
    expect([c.verdict('nl'), c.verdict('en')]).toEqual([null, null])
    expect(checker({}).c.verdict('nl')).toBeNull()
  })

  it('leaves no verdict when the check can’t run, and runs one check at a time', async () => {
    const failing = checker({ 2: new Error('The Atelier voice stopped.') })
    await expect(failing.c.check('en')).resolves.toBeNull()
    expect(failing.c.verdict('en')).toBeNull()
    expect(failing.onSlow).not.toHaveBeenCalled()
    const { c, measure } = checker({ 2: 18 })
    const [a, b] = [c.check('en'), c.check('en')]
    expect(c.checking('en')).toBe(true)
    expect(await a).toEqual(await b)
    expect(measure).toHaveBeenCalledTimes(1)
    expect(c.checking('en')).toBe(false)
  })
})

describe('a download that didn’t finish', () => {
  it('says why in the app’s language, whatever words the installer used', async () => {
    const { setLanguage } = await import('../src/shared/i18n/core')
    expect(ttsDownloadError('Not enough free disk space (162 MB needed)')).toBe('there isn’t enough free disk space (162 MB needed).')
    setLanguage('nl')
    try {
      expect(ttsDownloadError('Not enough free disk space (162 MB needed)')).toBe('er is niet genoeg vrije schijfruimte (162 MB nodig).')
      expect(ttsDownloadError('flow_lm.onnx did not match its checksum')).toBe('een bestand klopte niet met zijn controlesom en is weggegooid.')
      expect(ttsDownloadError('decoder.onnx: HTTP 503')).toBe('de server antwoordde HTTP 503.')
      expect(ttsDownloadError('net::ERR_CONNECTION_RESET')).toBe('het werd onderbroken. Controleer de verbinding en probeer opnieuw.')
    } finally {
      setLanguage('en')
    }
  })
})

describe('reading aloud through the helper', () => {
  const dirs = { en: 'C:/voices/en', nl: null }

  it('starts the helper with the languages downloaded and hands over what it makes', async () => {
    const helper = new FakeHelper()
    const spawner = vi.fn(() => helper)
    const device = new TtsDevice({ dirs: () => dirs, spawner, waitMs: 1000 })
    const id = device.start('Hello there.', 'en', 'alba', 1)
    expect(spawner).toHaveBeenCalledWith(dirs)
    expect(helper.sent[0]).toEqual({ id, speak: { text: 'Hello there.', language: 'en', voice: 'alba', rate: 1, threads: 2 } })
    const read = await device.read(id)
    expect(read.audio.length).toBe(4800)
    expect(read.marks).toEqual([
      { start: 0, end: 12, from: 0, speechEnd: null },
      { start: 0, end: 12, from: 0, speechEnd: 4000 },
    ])
    expect(read.done).toBe(true)
    expect(read.error).toBeNull()
    // Gone once read to the end.
    expect((await device.read(id)).done).toBe(true)
    device.dispose()
  })

  it('stops a read-aloud in the helper, and answers an empty read after waiting', async () => {
    const helper = new FakeHelper()
    helper.silent = true
    const device = new TtsDevice({ dirs: () => dirs, spawner: () => helper, waitMs: 20 })
    const id = device.start('Hello.', 'en', 'alba', 1.5)
    const read = await device.read(id)
    expect(read).toEqual({ audio: new Float32Array(0), marks: [], done: false, error: null })
    device.stop(id)
    expect(helper.sent).toContainEqual({ cancel: id })
    device.dispose()
  })

  it('ends what is being read when the helper stops, and gives up after crashing three times', async () => {
    const spawned: FakeHelper[] = []
    const device = new TtsDevice({
      dirs: () => dirs,
      spawner: () => {
        const h = new FakeHelper()
        h.silent = true
        spawned.push(h)
        return h
      },
      waitMs: 1000,
    })
    for (let i = 0; i < 3; i++) {
      const id = device.start('Hello.', 'en', 'alba', 1)
      const reading = device.read(id)
      spawned[spawned.length - 1]?.emit('exit')
      const read = await reading
      expect(read.done).toBe(true)
      expect(read.error).toMatch(/stopped/)
    }
    expect(device.available()).toBe(false)
    expect(() => device.start('Hello.', 'en', 'alba', 1)).toThrow()
  })

  it('reads with the threads a language’s check chose', () => {
    const helper = new FakeHelper()
    const device = new TtsDevice({ dirs: () => dirs, threads: (l) => (l === 'en' ? 4 : 2), spawner: () => helper })
    device.start('Hello.', 'en', 'alba', 1)
    expect(helper.sent[0]).toMatchObject({ speak: { threads: 4 } })
    device.dispose()
  })

  it('runs a speed check in the helper and hands back its answer', async () => {
    const helper = new FakeHelper()
    helper.speed = 7.5
    const device = new TtsDevice({ dirs: () => dirs, spawner: () => helper })
    await expect(device.check('en', 'C:/voices/en', 4)).resolves.toBe(7.5)
    expect(helper.sent[0]).toMatchObject({ check: { language: 'en', dir: 'C:/voices/en', threads: 4 } })
    helper.speed = 'The en voice has no alba'
    await expect(device.check('en', 'C:/voices/en', 2)).rejects.toThrow(/no alba/)
    device.dispose()
  })

  it('fails a speed check the helper stops during', async () => {
    const helper = new FakeHelper()
    helper.silent = true
    const device = new TtsDevice({ dirs: () => dirs, spawner: () => helper })
    const checking = device.check('en', 'C:/voices/en', 2)
    helper.emit('exit')
    await expect(checking).rejects.toThrow(/stopped/)
  })

  it('starts nothing when no language is downloaded', () => {
    const spawner = vi.fn()
    const device = new TtsDevice({ dirs: () => ({ en: null, nl: null }), spawner })
    expect(() => device.start('Hello.', 'en', 'alba', 1)).toThrow()
    expect(spawner).not.toHaveBeenCalled()
  })
})

describe('the word being read', () => {
  const text = 'Hello there, world. Next one.'
  const marks: TtsMark[] = [
    { start: 0, end: 19, from: 0, speechEnd: 24000 },
    { start: 20, end: 29, from: 30000, speechEnd: null },
  ]

  it('shares a piece’s time out over its words, pausing after marks', () => {
    expect(wordAt(text, marks, 0, 1)).toEqual([0, 5])
    expect(wordAt(text, marks, 10000, 1)).toEqual([6, 6])
    expect(wordAt(text, marks, 20000, 1)).toEqual([13, 6])
    // The pause after a piece marks nothing.
    expect(wordAt(text, marks, 26000, 1)).toBeNull()
    // A piece still being made: its end is estimated.
    expect(wordAt(text, marks, 30000, 1)).toEqual([20, 4])
  })

  it('finds the sample playing from where each stretch of audio was scheduled', () => {
    const played = [
      { sample: 0, time: 1, length: 24000 },
      { sample: 24000, time: 2.5, length: 24000 },
    ]
    expect(sampleAt(played, 0.5)).toBe(-1)
    expect(sampleAt(played, 1.5)).toBe(12000)
    expect(sampleAt(played, 2.2)).toBe(24000)
    expect(sampleAt(played, 3)).toBe(36000)
  })
})

describe.skipIf(!process.env.ATELIER_VOICE_MODELS)('the Atelier voice’s parity with Kyutai’s models', () => {
  const root = process.env.ATELIER_VOICE_MODELS ?? ''
  const fixture = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'tts', 'tokens.json'), 'utf8')) as Record<'en' | 'nl', Array<[string, number[]]>>

  it('gives the token ids Kyutai’s tokenizers give', () => {
    for (const language of TTS_LANGUAGES) {
      const tok = new VoiceTokenizer(JSON.parse(readFileSync(join(root, language, 'tokenizer.json'), 'utf8')) as TokenizerJson)
      for (const [line, ids] of fixture[language]) expect(tok.encode(line), `${language}: ${line}`).toEqual(ids)
    }
  })

  it('reads a sentence in each language', async () => {
    const { VoiceEngine } = await import('../src/main/tts/engine')
    for (const language of TTS_LANGUAGES) {
      const engine = await VoiceEngine.load(join(root, language))
      const text = language === 'en' ? 'This sentence is read on this computer.' : 'Deze zin wordt op deze computer voorgelezen.'
      let samples = 0
      for (const piece of engine.pieces(text)) {
        const r = await engine.speak(text, piece, defaultTtsVoice(language).id, (a) => (samples += a.length), () => false)
        expect(r.speechSamples).toBeGreaterThan(0)
        expect(r.speechSamples).toBeLessThanOrEqual(r.samples)
      }
      // Seven or so words: one to six seconds of speech.
      expect(samples / engine.sampleRate).toBeGreaterThan(1)
      expect(samples / engine.sampleRate).toBeLessThan(6)
      await engine.release()
    }
  }, 120_000)
})

