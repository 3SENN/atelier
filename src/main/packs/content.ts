/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Content fields (docs/studio.md › Edit mode and notes): the person's values
// for each installed app, kept outside the pack in <packs>/content.json, and
// the pictures they picked beside it in <packs>/content/<pack>/<app>/. None of
// it is Electron, so all of it is unit-tested:
//   PackContentStore   the person's values and pictures
//   contentValues…     what an app's page gets: values over defaults, pictures as addresses
//   withContent        a pack's files with the person's values as its defaults (Share › Include my content)
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { PACK_ID_PATTERN, PACK_MANIFEST_FILE, packUrl, type PackApp, type PackManifest } from '@shared/packs'
import {
  PACK_CONTENT_DIR,
  PACK_CONTENT_ID_PATTERN,
  PACK_CONTENT_IMAGE_TYPES,
  PACK_CONTENT_LIMITS,
  fitContentValue,
  isOwnContentPath,
  type PackContentField,
  type PackContentValue,
  type PackContentValues,
} from '@shared/packContent'

const valueSchema = z.union([z.string().max(PACK_CONTENT_LIMITS.longTextChars), z.number(), z.boolean(), z.array(z.string().max(PACK_CONTENT_LIMITS.itemChars)).max(PACK_CONTENT_LIMITS.listItems)])
const appIdSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
const fileSchema = z.object({
  version: z.literal(1),
  packs: z.record(z.string().regex(PACK_ID_PATTERN), z.record(appIdSchema, z.record(z.string().regex(PACK_CONTENT_ID_PATTERN), valueSchema))),
})

type Stored = Record<string, Record<string, Record<string, PackContentValue>>>

/**
 * The person's content for each installed app, by pack and app id. A value
 * that no longer fits its field (the pack changed it) is left out when read,
 * so the author's default shows instead; it comes back if the field does.
 */
export class PackContentStore extends EventEmitter<{ changed: [string] }> {
  readonly #file: string
  readonly #dir: string
  #packs: Stored = {}

  constructor(file: string) {
    super()
    this.#file = file
    this.#dir = join(dirname(file), 'content')
    try {
      if (existsSync(file)) {
        const parsed = fileSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')))
        if (parsed.success) this.#packs = parsed.data.packs
      }
    } catch {
      // A file that can't be read starts over: the apps show their own content.
    }
  }

  /** The person's values for an app, as stored (check them against the fields with contentValues). */
  values(packId: string, appId: string): Record<string, PackContentValue> {
    return { ...(this.#packs[packId]?.[appId] ?? {}) }
  }

  /** Whether the person changed anything in a pack. */
  has(packId: string): boolean {
    return Object.values(this.#packs[packId] ?? {}).some((app) => Object.keys(app).length > 0)
  }

  set(packId: string, appId: string, fieldId: string, value: PackContentValue): void {
    const app = ((this.#packs[packId] ??= {})[appId] ??= {})
    app[fieldId] = value
    this.#save(packId)
  }

  /** Back to the author's values: one field, or every field of the app (null). */
  reset(packId: string, appId: string, fieldId: string | null): void {
    const app = this.#packs[packId]?.[appId]
    if (!app) return
    if (fieldId === null) delete this.#packs[packId]?.[appId]
    else delete app[fieldId]
    this.#save(packId)
  }

  /** Keeps a picture the person picked for an app; its path, which goes in the field's value. Named by its bytes, so the same picture is kept once. */
  saveImage(packId: string, appId: string, name: string, data: Buffer): string {
    const ext = (/\.[a-z0-9]+$/i.exec(name)?.[0] ?? '').toLowerCase()
    if (!PACK_CONTENT_IMAGE_TYPES[ext]) throw new Error('Pick a .png, .jpg, .gif, .webp, .avif or .svg picture.')
    if (data.length > PACK_CONTENT_LIMITS.imageBytes) throw new Error(`A picture is at most ${PACK_CONTENT_LIMITS.imageBytes / 1024 / 1024} MB.`)
    const file = `${createHash('sha256').update(data).digest('hex').slice(0, 24)}${ext === '.jpeg' ? '.jpg' : ext}`
    const dir = join(this.#dir, packId, appId)
    mkdirSync(dir, { recursive: true })
    const at = join(dir, file)
    if (!existsSync(at)) writeFileSync(at, data)
    return `${PACK_CONTENT_DIR}/${appId}/${file}`
  }

  /** Where a picture the person picked is on disk (`<app>/<file>` under PACK_CONTENT_DIR), or null. */
  imagePath(packId: string, rel: string): string | null {
    const m = /^([a-z0-9][a-z0-9_-]{0,63})\/([0-9a-f]{24}\.[a-z]{3,4})$/.exec(rel)
    if (!m) return null
    const at = join(this.#dir, packId, m[1] as string, m[2] as string)
    return existsSync(at) ? at : null
  }

  /** Everything the person set for a pack, pictures too (it was removed). */
  forget(packId: string): void {
    rmSync(join(this.#dir, packId), { recursive: true, force: true })
    if (!this.#packs[packId]) return
    delete this.#packs[packId]
    this.#save(packId)
  }

  #save(packId: string): void {
    const pack = this.#packs[packId]
    if (pack) for (const [appId, app] of Object.entries(pack)) if (Object.keys(app).length === 0) delete pack[appId]
    if (pack && Object.keys(pack).length === 0) delete this.#packs[packId]
    try {
      mkdirSync(dirname(this.#file), { recursive: true })
      const tmp = `${this.#file}.tmp`
      writeFileSync(tmp, JSON.stringify({ version: 1, packs: this.#packs }, null, 2))
      renameSync(tmp, this.#file)
    } catch {
      // Kept in memory; written again with the next change.
    }
    this.emit('changed', packId)
  }
}

/** Each field's value: the person's where it still fits, else the author's default. */
export function contentValues(fields: readonly PackContentField[], stored: Record<string, PackContentValue>): PackContentValues {
  const out: PackContentValues = {}
  for (const field of fields) {
    const mine = Object.hasOwn(stored, field.id) ? fitContentValue(field, stored[field.id]) : null
    out[field.id] = mine ?? field.default
  }
  return out
}

/** What an app's page gets: the values, with each picture as an address inside the pack's origin ('' for none). */
export function pageContent(packId: string, app: Pick<PackApp, 'root' | 'content'>, values: PackContentValues): PackContentValues {
  const out: PackContentValues = {}
  for (const field of app.content ?? []) {
    const v = values[field.id] ?? field.default
    out[field.id] = field.type === 'image' && typeof v === 'string' && v !== '' ? packUrl(packId, isOwnContentPath(v) ? v : `${app.root}/${v}`) : v
  }
  return out
}

/**
 * A pack's files with the person's content as each app's defaults (Share ›
 * Include my content): a picture they picked goes into the app's
 * `content/` folder. The rest of the pack is as it was; null when nothing
 * changes.
 */
export function withContent(files: ReadonlyMap<string, Buffer>, valuesOf: (appId: string) => Record<string, PackContentValue>, imageBytes: (rel: string) => Buffer | null): Map<string, Buffer> | null {
  const raw = files.get(PACK_MANIFEST_FILE)
  if (!raw) return null
  const manifest = JSON.parse(raw.toString('utf8')) as PackManifest
  const out = new Map(files)
  let changed = false
  for (const app of manifest.contributes?.apps ?? []) {
    const stored = valuesOf(app.id)
    for (const field of app.content ?? []) {
      if (!Object.hasOwn(stored, field.id)) continue
      let value = fitContentValue(field, stored[field.id])
      if (value === null || JSON.stringify(value) === JSON.stringify(field.default)) continue
      if (field.type === 'image' && typeof value === 'string' && isOwnContentPath(value)) {
        const rel = value.slice(PACK_CONTENT_DIR.length + 1)
        const data = imageBytes(rel)
        if (!data) continue
        const name = `content/${rel.split('/').pop() as string}`
        out.set(`${app.root}/${name}`, data)
        value = name
      }
      field.default = value
      changed = true
    }
  }
  if (!changed) return null
  out.set(PACK_MANIFEST_FILE, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`))
  return out
}
