/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createHash, type Hash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { LocalModelId, LocalModelPaths, LocalModelStatus } from '@shared/speech'
import { mainT } from '../i18n/mainT'
import { log } from '../log'

// Atelier's own speech models (MV-19, MV-20), under userData/speech-models.
// Nothing is downloaded until the person asks in Settings › Transcription;
// nothing is read at startup. Each file is pinned to a revision and a
// SHA-256, downloaded to a .part file that resumes where it stopped, checked,
// and only then put in place. A model counts as ready when every file is
// there at its size and listed in verified.json, so checking is a few stats,
// never a hash of 700 MB.

/** A failure the manager names itself, in the app's language; anything else is described by modelErrorMessage. */
class ModelError extends Error {}

/** What Settings shows for a failed download or removal: the manager's own words, a full disk, or a dropped connection. */
export function modelErrorMessage(err: unknown): string {
  if (err instanceof ModelError) return err.message
  if (err && typeof err === 'object' && 'code' in err && (err as { code?: unknown }).code === 'ENOSPC') return mainT('speech.model.error.disk')
  return mainT('speech.model.error.interrupted')
}

export interface ModelFile {
  /** The name it's saved under. */
  name: string
  url: string
  bytes: number
  sha256: string
}

const hf = (repo: string, revision: string, file: string): string => `https://huggingface.co/${repo}/resolve/${revision}/${file}`
const PARAKEET = ['csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8', 'ed5d745623472f97cfc2e6c2916ee248798fc5a8'] as const
const SEGMENTATION = ['csukuangfj/sherpa-onnx-pyannote-segmentation-3-0', '9403a6902bb58e3d5ae8c7e77c3422de279db2e0'] as const

/**
 * The models, with their licences: Parakeet TDT 0.6B v3 (NVIDIA, CC-BY-4.0;
 * 25 European languages, which it tells apart by itself), silero VAD (MIT),
 * pyannote segmentation 3.0 (MIT) and 3D-Speaker's ERes2Net (Apache-2.0),
 * as sherpa-onnx (Apache-2.0) publishes them.
 */
export const MODEL_CATALOG: Readonly<Record<LocalModelId, readonly ModelFile[]>> = {
  speech: [
    { name: 'encoder.int8.onnx', url: hf(...PARAKEET, 'encoder.int8.onnx'), bytes: 652_282_294, sha256: '1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479' },
    { name: 'decoder.int8.onnx', url: hf(...PARAKEET, 'decoder.int8.onnx'), bytes: 11_845_274, sha256: '0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5' },
    { name: 'joiner.int8.onnx', url: hf(...PARAKEET, 'joiner.int8.onnx'), bytes: 6_355_277, sha256: 'cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98' },
    { name: 'tokens.txt', url: hf(...PARAKEET, 'tokens.txt'), bytes: 93_939, sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d' },
    {
      name: 'silero_vad.onnx',
      url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx',
      bytes: 643_854,
      sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6',
    },
  ],
  speakers: [
    { name: 'segmentation.int8.onnx', url: hf(...SEGMENTATION, 'model.int8.onnx'), bytes: 1_540_506, sha256: 'd582f4b4c6b48205de7e0643c57df0df5615a3c176189be3fc461e9d18827b5d' },
    {
      name: 'embedding.onnx',
      url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx',
      bytes: 39_593_762,
      sha256: 'f1ee61be04000b50392a63442e5dd9feaea7e81dddd494d3647cf1c3d88a1498',
    },
  ],
}

/** Room left free on the disk beyond the download itself. */
export const SPARE_BYTES = 200 * 1024 * 1024
/** Progress reaches Settings at most this often. */
const PROGRESS_EVERY_MS = 250

export type FetchLike = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number; ok: boolean; body: ReadableStream<Uint8Array> | null }>

export interface ModelManagerDeps {
  /** userData/speech-models */
  dir: string
  /** Electron's net.fetch in the app (the system proxy applies); a fake in tests. */
  fetch: FetchLike
  /** Called after each change of state and, throttled, during a download. */
  onChange?(status: LocalModelStatus): void
  now?(): number
  /** Tests use small files. */
  catalog?: Readonly<Record<LocalModelId, readonly ModelFile[]>>
  /** The free space on the disk holding `dir`; statfs in the app. */
  freeBytes?(dir: string): Promise<number>
}

interface Running {
  abort: AbortController
  done: Promise<void>
  received: number
}

export class ModelManager {
  readonly #deps: ModelManagerDeps
  readonly #running = new Map<LocalModelId, Running>()
  /** The last failure per model (a download, or the helper failing to load it); cleared by a new download. */
  readonly #failed = new Map<LocalModelId, string>()
  /** Ready models, once checked; a download or removal clears the entry. */
  readonly #ready = new Map<LocalModelId, boolean>()
  /** Removals in progress: a download asked for meanwhile waits for it. */
  readonly #removing = new Map<LocalModelId, Promise<void>>()

  readonly #catalog: Readonly<Record<LocalModelId, readonly ModelFile[]>>

  constructor(deps: ModelManagerDeps) {
    this.#deps = deps
    this.#catalog = deps.catalog ?? MODEL_CATALOG
  }

  #bytes(id: LocalModelId): number {
    return this.#catalog[id].reduce((n, f) => n + f.bytes, 0)
  }

  #dir(id: LocalModelId): string {
    return join(this.#deps.dir, id)
  }

  async status(id: LocalModelId): Promise<LocalModelStatus> {
    const bytes = this.#bytes(id)
    const run = this.#running.get(id)
    if (run) return { id, state: 'downloading', fraction: Math.min(1, run.received / bytes), bytes }
    const error = this.#failed.get(id)
    if (error) return { id, state: 'failed', fraction: null, bytes, error }
    return { id, state: (await this.#isReady(id)) ? 'ready' : 'absent', fraction: null, bytes }
  }

  async #isReady(id: LocalModelId): Promise<boolean> {
    const known = this.#ready.get(id)
    if (known !== undefined) return known
    const verified = await this.#verified(id)
    let ready = true
    for (const f of this.#catalog[id]) {
      const size = await stat(join(this.#dir(id), f.name)).then((s) => s.size, () => -1)
      if (size !== f.bytes || verified[f.name] !== f.sha256) {
        ready = false
        break
      }
    }
    this.#ready.set(id, ready)
    return ready
  }

  async #verified(id: LocalModelId): Promise<Record<string, string>> {
    try {
      const raw: unknown = JSON.parse(await readFile(join(this.#dir(id), 'verified.json'), 'utf8'))
      return raw && typeof raw === 'object' ? (raw as Record<string, string>) : {}
    } catch {
      return {}
    }
  }

  /** The speech model's files when it's ready (and hasn't failed to load); null otherwise. */
  async speechPaths(): Promise<LocalModelPaths | null> {
    if (this.#failed.has('speech') || !(await this.#isReady('speech'))) return null
    const at = (name: string): string => join(this.#dir('speech'), name)
    return { encoder: at('encoder.int8.onnx'), decoder: at('decoder.int8.onnx'), joiner: at('joiner.int8.onnx'), tokens: at('tokens.txt'), vad: at('silero_vad.onnx') }
  }

  /** The speaker models' files when ready; null otherwise. */
  async speakerPaths(): Promise<{ segmentation: string; embedding: string } | null> {
    if (this.#failed.has('speakers') || !(await this.#isReady('speakers'))) return null
    return { segmentation: join(this.#dir('speakers'), 'segmentation.int8.onnx'), embedding: join(this.#dir('speakers'), 'embedding.onnx') }
  }

  /** The helper couldn't load it: the system engine takes over until it's downloaded again. */
  markFailed(id: LocalModelId, message: string): void {
    this.#failed.set(id, message)
    void this.#emit(id)
  }

  /**
   * Downloads what's missing; resolves when done or cancelled, rejects with why it failed. A second call
   * joins the first; one made while a cancelled run or a removal is still settling starts after it, so
   * two runs never write the same file.
   */
  download(id: LocalModelId): Promise<void> {
    const removing = this.#removing.get(id)
    if (removing) return removing.catch(() => undefined).then(() => this.download(id))
    const running = this.#running.get(id)
    if (running) return running.abort.signal.aborted ? running.done.then(() => this.download(id)) : running.done
    // After the helper failed to load it, the files on disk are hashed again rather than trusted: a damaged one is fetched anew.
    const recheck = this.#failed.has(id)
    this.#failed.delete(id)
    this.#ready.delete(id)
    const run: Running = { abort: new AbortController(), done: Promise.resolve(), received: 0 }
    run.done = this.#download(id, run, recheck).then(
      () => {
        this.#running.delete(id)
        void this.#emit(id)
      },
      (err: unknown) => {
        this.#running.delete(id)
        void this.#emit(id)
        // Cancel and Remove end it on purpose: not a failure to report.
        if (run.abort.signal.aborted) return
        const message = modelErrorMessage(err)
        if (!(err instanceof ModelError)) log.warn('speech', 'model download failed', { id, error: err instanceof Error ? err.message : String(err) })
        this.#failed.set(id, message)
        void this.#emit(id)
        throw new Error(message)
      },
    )
    this.#running.set(id, run)
    void this.#emit(id)
    return run.done
  }

  /** Stops a download; what came in so far stays as .part files, so the next one resumes. */
  cancel(id: LocalModelId): void {
    this.#running.get(id)?.abort.abort()
  }

  /** Deletes a model's files (a download running is stopped first). */
  remove(id: LocalModelId): Promise<void> {
    const pending = this.#removing.get(id)
    if (pending) return pending
    const run = (async () => {
      this.cancel(id)
      await this.#running.get(id)?.done.catch(() => undefined)
      try {
        await rm(this.#dir(id), { recursive: true, force: true })
      } catch (err) {
        // Some files may be gone: what's left is checked again next time.
        this.#ready.delete(id)
        log.warn('speech', 'model files not all deleted', { id, error: err instanceof Error ? err.message : String(err) })
        throw new Error(mainT('speech.model.error.remove'))
      }
      this.#failed.delete(id)
      this.#ready.set(id, false)
    })().finally(() => {
      this.#removing.delete(id)
      void this.#emit(id)
    })
    this.#removing.set(id, run)
    return run
  }

  async #emit(id: LocalModelId): Promise<void> {
    if (!this.#deps.onChange) return
    this.#deps.onChange(await this.status(id))
  }

  async #download(id: LocalModelId, run: Running, recheck: boolean): Promise<void> {
    const dir = this.#dir(id)
    await mkdir(dir, { recursive: true })
    const verified = await this.#verified(id)
    const files = this.#catalog[id]
    // Whatever is already in place counts as received (hashed again when the helper couldn't load it).
    const todo: ModelFile[] = []
    for (const f of files) {
      const path = join(dir, f.name)
      const size = await stat(path).then((s) => s.size, () => -1)
      let ok = size === f.bytes && verified[f.name] === f.sha256
      if (ok && recheck) {
        const hash = createHash('sha256')
        await hashFile(path, hash)
        ok = hash.digest('hex') === f.sha256
      }
      if (run.abort.signal.aborted) throw new Error('Cancelled.')
      if (ok) run.received += f.bytes
      else {
        delete verified[f.name]
        await rm(path, { force: true })
        todo.push(f)
      }
    }
    // What a stopped download left in .part files is already on the disk: only the rest needs room.
    let needed = 0
    for (const f of todo) needed += f.bytes - Math.min(f.bytes, await stat(join(dir, `${f.name}.part`)).then((s) => s.size, () => 0))
    const free = await (this.#deps.freeBytes ?? diskFree)(dir).catch(() => Number.POSITIVE_INFINITY)
    if (needed + SPARE_BYTES > free) throw new ModelError(mainT('speech.model.error.disk'))
    const now = this.#deps.now ?? Date.now
    let lastEmit = 0
    const progress = (): void => {
      if (now() - lastEmit < PROGRESS_EVERY_MS) return
      lastEmit = now()
      void this.#emit(id)
    }
    for (const f of todo) {
      await this.#fetchFile(dir, f, run, progress)
      verified[f.name] = f.sha256
      await writeFile(join(dir, 'verified.json'), JSON.stringify(verified))
    }
    this.#ready.set(id, true)
  }

  /** One file: resumes a .part, hashes everything, and puts it in place only when the SHA-256 matches. */
  async #fetchFile(dir: string, f: ModelFile, run: Running, progress: () => void): Promise<void> {
    const part = join(dir, `${f.name}.part`)
    let have = await stat(part).then((s) => s.size, () => 0)
    if (have > f.bytes) {
      await rm(part, { force: true })
      have = 0
    }
    let hash = createHash('sha256')
    if (have > 0) await hashFile(part, hash)
    if (have < f.bytes) {
      const res = await this.#deps.fetch(f.url, { headers: have > 0 ? { Range: `bytes=${have}-` } : {}, signal: run.abort.signal })
      if (!res.ok || !res.body) throw new ModelError(mainT('speech.model.error.http', { status: res.status }))
      // A server that ignores the range sends it all again: the file starts over.
      const resumed = have > 0 && res.status === 206
      if (!resumed) {
        have = 0
        hash = createHash('sha256')
      }
      run.received += have
      let written = have
      const digest = hash
      const count = new Transform({
        transform(chunk: Buffer, _enc, done) {
          written += chunk.length
          if (written > f.bytes) return done(new ModelError(mainT('speech.model.error.tooLarge')))
          digest.update(chunk)
          run.received += chunk.length
          progress()
          done(null, chunk)
        },
      })
      await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream<Uint8Array>), count, createWriteStream(part, { flags: resumed ? 'a' : 'w' }), { signal: run.abort.signal })
      if (written !== f.bytes) throw new ModelError(mainT('speech.model.error.short'))
    } else {
      run.received += have
    }
    await check(part, hash, f)
    await rename(part, join(dir, f.name))
  }
}

async function diskFree(dir: string): Promise<number> {
  const s = await statfs(dir)
  return s.bavail * s.bsize
}

async function hashFile(path: string, hash: Hash): Promise<void> {
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
}

async function check(part: string, hash: Hash, f: ModelFile): Promise<void> {
  if (hash.digest('hex') === f.sha256) return
  // A damaged download is thrown away, so the next try starts clean.
  await rm(part, { force: true })
  throw new ModelError(mainT('speech.model.error.checksum', { file: f.name }))
}
