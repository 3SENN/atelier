/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// One language of the Atelier voice on ONNX Runtime (CPU), in the voice helper (helper.ts). Kyutai's Pocket TTS in
// two models: flow_lm.onnx makes the speech one latent at a time (12.5 a second), conditioned on the voice's prompt
// and the text, and decoder.onnx turns latents into 24 kHz audio as they come. Each piece of text starts again from
// the voice's prompt, a key/value cache that ships with the model (voice-<name>.f16).
//
// The flow model's caches belong to this code, not to the graph: it gets each layer's keys and values and returns
// only the new ones, which are written in place. Passing the whole cache through the runtime each step was most of
// the cost (docs: huggingface.co/3SENN/atelier-voice).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as ort from 'onnxruntime-node'
import { prepareText, splitText, type TextConfig, type TextPiece } from './text'
import { VoiceTokenizer, type TokenizerJson } from './tokenizer'

interface VoiceConfig {
  format: number
  language: string
  sample_rate: number
  frame_size: number
  frame_rate: number
  ldim: number
  temp: number
  eos_threshold: number
  flow_lm: { layers: number; kv_heads: number; head_dim: number }
  mimi: { layers: number; kv_heads: number; head_dim: number; window: number; steps_per_latent: number; conv_state: number }
  text: TextConfig & { tokens_per_second: number; padding_seconds: number; min_frames_before_eos: number }
  files: { flow_lm: string; decoder: string; tokenizer: string }
  voices: Record<string, { positions: number; dtype: 'float16'; file: string }>
}

/** The most tokens one piece is given to the model: a piece is at most 50, unless one word alone is longer. */
const TOKENS_MAX = 120
/** Latents decoded together after the first, which goes alone so the audio starts at once. */
const DECODE_GROUP = 4
/** A short fade at the start of each piece, so a new piece never clicks in. */
const FADE_SECONDS = 0.005

/** What one piece of text became: its place in the text and its audio, as it is made. */
export interface PieceAudio {
  piece: TextPiece
  /** Samples of this piece before the speech ends (the rest is the pause after it). */
  speechSamples: number
  samples: number
}

export class VoiceEngine {
  readonly config: VoiceConfig
  readonly #flow: ort.InferenceSession
  readonly #decoder: ort.InferenceSession
  readonly #tokenizer: VoiceTokenizer
  readonly #voices = new Map<string, { data: Float32Array; positions: number }>()
  /** The flow model's caches: per layer, keys and values as [heads, capacity, head_dim]. */
  #k: Float32Array[] = []
  #v: Float32Array[] = []
  #capacity = 0

  private constructor(config: VoiceConfig, flow: ort.InferenceSession, decoder: ort.InferenceSession, tokenizer: VoiceTokenizer) {
    this.config = config
    this.#flow = flow
    this.#decoder = decoder
    this.#tokenizer = tokenizer
  }

  static async load(dir: string, options: { threads?: number } = {}): Promise<VoiceEngine> {
    const config = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as VoiceConfig
    if (config.format !== 1) throw new Error(`voice model format ${String(config.format)} is not one this version of Atelier reads`)
    const tokenizer = new VoiceTokenizer(JSON.parse(readFileSync(join(dir, config.files.tokenizer), 'utf8')) as TokenizerJson)
    const session: ort.InferenceSession.SessionOptions = {
      executionProviders: ['cpu'],
      intraOpNumThreads: options.threads ?? 2,
      interOpNumThreads: 1,
      graphOptimizationLevel: 'all',
      executionMode: 'sequential',
    }
    const flow = await ort.InferenceSession.create(join(dir, config.files.flow_lm), session)
    const decoder = await ort.InferenceSession.create(join(dir, config.files.decoder), session)
    const engine = new VoiceEngine(config, flow, decoder, tokenizer)
    for (const [name, v] of Object.entries(config.voices)) {
      const bytes = readFileSync(join(dir, v.file))
      engine.#voices.set(name, { data: halfToFloat(new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2)), positions: v.positions })
    }
    return engine
  }

  async release(): Promise<void> {
    await this.#flow.release()
    await this.#decoder.release()
  }

  get sampleRate(): number {
    return this.config.sample_rate
  }

  hasVoice(name: string): boolean {
    return this.#voices.has(name)
  }

  /** The pieces `text` is read in. */
  pieces(text: string): TextPiece[] {
    return splitText(text, (s) => this.#tokenizer.encode(prepareText(s, this.config.text)?.text ?? '').length)
  }

  /**
   * Reads one piece of `text` with `voice`, giving its audio to `onAudio` as it is made (the first latent alone,
   * then a few at a time). Stops early when `stopped` says so. Resolves with the piece's length in samples and
   * where its speech ended.
   */
  async speak(text: string, piece: TextPiece, voice: string, onAudio: (samples: Float32Array) => void, stopped: () => boolean): Promise<PieceAudio> {
    const c = this.config
    const prompt = this.#voices.get(voice)
    if (!prompt) throw new Error(`no voice ${voice}`)
    const prepared = prepareText(text.slice(piece.start, piece.end), c.text)
    if (!prepared) return { piece, speechSamples: 0, samples: 0 }
    const ids = this.#tokenizer.encode(prepared.text).slice(0, TOKENS_MAX)
    const framesAfterEos = prepared.framesAfterEos + 2
    const maxGen = Math.ceil((ids.length / c.text.tokens_per_second + c.text.padding_seconds) * c.frame_rate)
    const capacity = this.#reserve(prompt.positions + ids.length + maxGen + 1)
    this.#loadPrompt(prompt, capacity)

    const { layers: L, kv_heads: H, head_dim: D } = c.flow_lm
    const caches: Record<string, ort.Tensor> = {}
    for (let l = 0; l < L; l++) {
      caches[`k${l}`] = new ort.Tensor('float32', (this.#k[l] as Float32Array).subarray(0, H * capacity * D), [1, H, capacity, D])
      caches[`v${l}`] = new ort.Tensor('float32', (this.#v[l] as Float32Array).subarray(0, H * capacity * D), [1, H, capacity, D])
    }
    const m = c.mimi
    let conv: ort.Tensor = new ort.Tensor('float32', new Float32Array(m.conv_state), [1, m.conv_state])
    let mkv: ort.Tensor = new ort.Tensor('float32', new Float32Array(m.layers * 2 * m.window * m.kv_heads * m.head_dim), [m.layers, 2, m.window, m.kv_heads, m.head_dim])
    let offset = 0
    let length = prompt.positions
    let tokens: ort.Tensor = new ort.Tensor('int64', BigInt64Array.from(ids.map((id) => BigInt(id))), [1, ids.length])
    let latent: ort.Tensor = new ort.Tensor('float32', new Float32Array(c.ldim).fill(NaN), [1, 1, c.ldim])
    let pending: Float32Array[] = []
    let samples = 0
    let eosStep: number | null = null
    let speechSamples: number | null = null
    const fade = Math.round(c.sample_rate * FADE_SECONDS)

    const decode = async (): Promise<void> => {
      const n = pending.length
      const latents = new Float32Array(n * c.ldim)
      pending.forEach((p, i) => latents.set(p, i * c.ldim))
      pending = []
      const r = await this.#decoder.run({
        latent: new ort.Tensor('float32', latents, [1, n, c.ldim]),
        offset: new ort.Tensor('float32', Float32Array.of(offset), [1]),
        conv_state: conv,
        kv: mkv,
      })
      offset += m.steps_per_latent * n
      conv = r.conv_state_out as ort.Tensor
      mkv = r.kv_out as ort.Tensor
      const audio = Float32Array.from((r.audio as ort.Tensor).data as Float32Array)
      for (let i = 0; i < audio.length && samples + i < fade; i++) audio[i] = (audio[i] ?? 0) * ((samples + i) / fade)
      samples += audio.length
      onAudio(audio)
    }

    const empty = new ort.Tensor('int64', new BigInt64Array(0), [1, 0])
    for (let step = 0; step < maxGen && !stopped(); step++) {
      const r = await this.#flow.run({ tokens, latent, noise: this.#noise(), length: new ort.Tensor('float32', Float32Array.of(length), [1]), ...caches })
      const fresh = r.new_kv as ort.Tensor
      const added = fresh.dims[3] ?? 0
      this.#append(fresh.data as Float32Array, added, length, capacity)
      length += added
      tokens = empty
      if (eosStep === null && step >= c.text.min_frames_before_eos && ((r.eos_logit as ort.Tensor).data[0] as number) > c.eos_threshold) {
        eosStep = step
        speechSamples = (samples + pending.length * c.frame_size) + c.frame_size
      }
      if (eosStep !== null && step >= eosStep + framesAfterEos) break
      const out = Float32Array.from((r.latent_out as ort.Tensor).data as Float32Array)
      latent = new ort.Tensor('float32', out, [1, 1, c.ldim])
      pending.push(out)
      if (step === 0 || pending.length >= DECODE_GROUP) await decode()
    }
    if (pending.length && !stopped()) await decode()
    return { piece, speechSamples: Math.min(speechSamples ?? samples, samples), samples }
  }

  /** Room in the caches for `positions`, grown in steps of 128 (kept for the next piece). */
  #reserve(positions: number): number {
    const capacity = Math.ceil(positions / 128) * 128
    if (capacity > this.#capacity) {
      const { layers: L, kv_heads: H, head_dim: D } = this.config.flow_lm
      this.#k = Array.from({ length: L }, () => new Float32Array(H * capacity * D))
      this.#v = Array.from({ length: L }, () => new Float32Array(H * capacity * D))
      this.#capacity = capacity
    }
    return capacity
  }

  /** The voice's prompt, [layers, 2, positions, heads, head_dim], into the caches' first positions. */
  #loadPrompt(prompt: { data: Float32Array; positions: number }, capacity: number): void {
    const { layers: L, kv_heads: H, head_dim: D } = this.config.flow_lm
    const P = prompt.positions
    for (let l = 0; l < L; l++)
      for (let kv = 0; kv < 2; kv++) {
        const dst = (kv === 0 ? this.#k[l] : this.#v[l]) as Float32Array
        for (let p = 0; p < P; p++)
          for (let h = 0; h < H; h++) {
            const src = (((l * 2 + kv) * P + p) * H + h) * D
            dst.set(prompt.data.subarray(src, src + D), (h * capacity + p) * D)
          }
      }
  }

  /** New keys and values, [layers, 2, heads, added, head_dim], written at position `at`. */
  #append(data: Float32Array, added: number, at: number, capacity: number): void {
    const { layers: L, kv_heads: H, head_dim: D } = this.config.flow_lm
    for (let l = 0; l < L; l++)
      for (let kv = 0; kv < 2; kv++) {
        const dst = (kv === 0 ? this.#k[l] : this.#v[l]) as Float32Array
        for (let h = 0; h < H; h++) {
          const src = ((l * 2 + kv) * H + h) * added * D
          dst.set(data.subarray(src, src + added * D), (h * capacity + at) * D)
        }
      }
  }

  /** Gaussian noise at the model's temperature, for the sampler's one step. */
  #noise(): ort.Tensor {
    const n = this.config.ldim
    const std = Math.sqrt(this.config.temp)
    const a = new Float32Array(n)
    for (let i = 0; i < n; i += 2) {
      const r = Math.sqrt(-2 * Math.log(1 - Math.random())) * std
      const th = 2 * Math.PI * Math.random()
      a[i] = r * Math.cos(th)
      if (i + 1 < n) a[i + 1] = r * Math.sin(th)
    }
    return new ort.Tensor('float32', a, [1, n])
  }
}

function halfToFloat(u16: Uint16Array): Float32Array {
  const out = new Float32Array(u16.length)
  for (let i = 0; i < u16.length; i++) {
    const h = u16[i] ?? 0
    const s = h & 0x8000 ? -1 : 1
    const e = (h >> 10) & 0x1f
    const f = h & 0x3ff
    out[i] = e === 0 ? s * 2 ** -14 * (f / 1024) : e === 31 ? (f ? NaN : s * Infinity) : s * 2 ** (e - 15) * (1 + f / 1024)
  }
  return out
}
