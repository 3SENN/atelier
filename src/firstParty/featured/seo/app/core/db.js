/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Everything the pack keeps, in IndexedDB in its own partition: on this
// computer, shared by the app page, the service modules and the background
// job (they are one origin), and gone when the pack is removed.
//
// One document store holds every kind of record, so features add kinds
// without a schema change: { kind, id, projectId?, parentId?, at?, ...data }.
// Indexes answer "this kind in this project", "this kind under this parent"
// and "this kind by time". Two more stores keep DataForSEO answers (cache)
// and what each call cost (ledger). Works in pages and the hidden tool host
// alike; no DOM.

const NAME = 'seo'
const VERSION = 1
let opening = null

/** The database, opened once per page. */
export function open() {
  if (opening) return opening
  opening = new Promise((resolve, reject) => {
    const req = indexedDB.open(NAME, VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('records')) {
        const s = db.createObjectStore('records', { keyPath: ['kind', 'id'] })
        s.createIndex('project', ['kind', 'projectId'])
        s.createIndex('parent', ['kind', 'parentId'])
        s.createIndex('time', ['kind', 'at'])
      }
      if (!db.objectStoreNames.contains('cache')) {
        const s = db.createObjectStore('cache', { keyPath: 'key' })
        s.createIndex('at', 'at')
      }
      if (!db.objectStoreNames.contains('ledger')) {
        const s = db.createObjectStore('ledger', { keyPath: 'seq', autoIncrement: true })
        s.createIndex('at', 'at')
      }
    }
    req.onsuccess = () => {
      const db = req.result
      // Another page of the pack upgrading closes this one cleanly; the next call opens again.
      db.onversionchange = () => {
        db.close()
        opening = null
      }
      resolve(db)
    }
    req.onerror = () => reject(req.error)
    req.onblocked = () => reject(new Error('The SEO data is open in an older page. Close other SEO tabs and try again.'))
  })
  opening.catch(() => (opening = null))
  return opening
}

const done = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })

const finished = (tx) =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new Error('The change was undone.'))
  })

async function store(name, mode = 'readonly') {
  const db = await open()
  const tx = db.transaction(name, mode)
  return { tx, s: tx.objectStore(name) }
}

/** A new id: short, unique, sortable by time. */
export function newId() {
  return `${Date.now().toString(36)}${crypto.getRandomValues(new Uint32Array(2)).reduce((a, n) => a + n.toString(36).padStart(7, '0'), '')}`
}

// ---- records ----

/** Saves a record of a kind (an id is made when it has none); returns it. */
export async function put(kind, record) {
  const value = { ...record, kind, id: record.id ?? newId(), updatedAt: Date.now() }
  if (value.createdAt === undefined) value.createdAt = value.updatedAt
  const { tx, s } = await store('records', 'readwrite')
  s.put(value)
  await finished(tx)
  return value
}

/** Saves many records of a kind in one go; returns them. */
export async function putMany(kind, records) {
  if (records.length === 0) return []
  const now = Date.now()
  const values = records.map((r) => ({ ...r, kind, id: r.id ?? newId(), updatedAt: now, createdAt: r.createdAt ?? now }))
  const { tx, s } = await store('records', 'readwrite')
  for (const v of values) s.put(v)
  await finished(tx)
  return values
}

/** One record, or null. */
export async function get(kind, id) {
  const { s } = await store('records')
  return (await done(s.get([kind, id]))) ?? null
}

/** Changes a record with fn(record) → record; returns the saved one, or null when it isn't there. */
export async function update(kind, id, fn) {
  const { tx, s } = await store('records', 'readwrite')
  const current = await done(s.get([kind, id]))
  if (!current) {
    tx.abort()
    await finished(tx).catch(() => undefined)
    return null
  }
  const next = { ...fn(current), kind, id, updatedAt: Date.now() }
  s.put(next)
  await finished(tx)
  return next
}

/**
 * Records of a kind: all, in a project (projectId), or under a parent
 * (parentId); newest first by time with { byTime: true }. limit caps them.
 */
export async function list(kind, { projectId, parentId, byTime = false, limit = Infinity, filter } = {}) {
  const { s } = await store('records')
  // In a project or under a parent: those records, then filtered, sorted and cut.
  if (parentId !== undefined || projectId !== undefined) {
    const index = parentId !== undefined ? s.index('parent') : s.index('project')
    let rows = await done(index.getAll(IDBKeyRange.only([kind, parentId !== undefined ? parentId : projectId])))
    if (filter) rows = rows.filter(filter)
    if (byTime) rows.sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
    return limit === Infinity ? rows : rows.slice(0, limit)
  }
  // Across projects, archived ones are left out: background work picks what is due here.
  const off = new Set((await done(s.getAll(IDBKeyRange.bound(['project', ''], ['project', '￿'])))).filter((p) => p.archivedAt).map((p) => p.id))
  const source = byTime ? s.index('time') : s
  const range = byTime ? IDBKeyRange.bound([kind, -Infinity], [kind, Infinity]) : IDBKeyRange.bound([kind, ''], [kind, '￿'])
  if (!filter && !off.size && limit === Infinity && !byTime) return done(source.getAll(range))
  const out = []
  await new Promise((resolve, reject) => {
    const req = source.openCursor(range, byTime ? 'prev' : 'next')
    req.onsuccess = () => {
      const cursor = req.result
      if (!cursor || out.length >= limit) return resolve()
      if (!off.has(cursor.value.projectId) && (!filter || filter(cursor.value))) out.push(cursor.value)
      cursor.continue()
    }
    req.onerror = () => reject(req.error)
  })
  return out
}

/** How many records of a kind (in a project, or under a parent). */
export async function count(kind, { projectId, parentId } = {}) {
  const { s } = await store('records')
  if (parentId !== undefined) return done(s.index('parent').count(IDBKeyRange.only([kind, parentId])))
  if (projectId !== undefined) return done(s.index('project').count(IDBKeyRange.only([kind, projectId])))
  return done(s.count(IDBKeyRange.bound([kind, ''], [kind, '￿'])))
}

/** Up to limit records of a kind whose ids start with prefix, in id order after the id `after`: a big set read in parts. */
export async function listAfter(kind, prefix, after = null, limit = 500) {
  const { s } = await store('records')
  return done(s.getAll(IDBKeyRange.bound([kind, after ?? prefix], [kind, `${prefix}￿`], after !== null), limit))
}

/** Removes one record. */
export async function remove(kind, id) {
  const { tx, s } = await store('records', 'readwrite')
  s.delete([kind, id])
  await finished(tx)
}

/** Removes every record of a kind in a project or under a parent; returns how many went. */
export async function removeWhere(kind, { projectId, parentId }) {
  const { tx, s } = await store('records', 'readwrite')
  const index = parentId !== undefined ? s.index('parent') : s.index('project')
  const keys = await done(index.getAllKeys(IDBKeyRange.only([kind, parentId !== undefined ? parentId : projectId])))
  for (const k of keys) s.delete(k)
  await finished(tx)
  return keys.length
}

// ---- small settings ----

/** A setting the pack keeps (not a key: keys are Atelier's, see dfs.js). */
export async function setting(name, fallback = null) {
  return (await get('setting', name))?.value ?? fallback
}

export async function setSetting(name, value) {
  await put('setting', { id: name, value })
}

// ---- the DataForSEO answer cache ----

export async function cacheGet(key, maxAgeMs) {
  const { s } = await store('cache')
  const hit = await done(s.get(key))
  if (!hit || Date.now() - hit.at > maxAgeMs) return null
  return hit
}

export async function cachePut(key, value, meta = {}) {
  const { tx, s } = await store('cache', 'readwrite')
  s.put({ key, at: Date.now(), value, ...meta })
  await finished(tx)
}

/** Drops cached answers older than maxAgeMs (all of them with 0). */
export async function cachePrune(maxAgeMs) {
  const { tx, s } = await store('cache', 'readwrite')
  const keys = await done(s.index('at').getAllKeys(IDBKeyRange.upperBound(Date.now() - maxAgeMs)))
  for (const k of keys) s.delete(k)
  await finished(tx)
  return keys.length
}

// ---- the spend ledger ----

/** Notes what a call cost: { path, cost, feature, projectId, tasks }. */
export async function ledgerAdd(entry) {
  const { tx, s } = await store('ledger', 'readwrite')
  s.add({ at: Date.now(), ...entry })
  await finished(tx)
}

/** Ledger lines since a time, oldest first. */
export async function ledgerSince(at) {
  const { s } = await store('ledger')
  return done(s.index('at').getAll(IDBKeyRange.lowerBound(at)))
}

// ---- moving everything ----

/** Everything the pack keeps, as one JSON-able object (Settings › Back up). */
export async function exportAll() {
  const db = await open()
  const tx = db.transaction(['records', 'ledger'])
  const [records, ledger] = await Promise.all([done(tx.objectStore('records').getAll()), done(tx.objectStore('ledger').getAll())])
  return { format: 'atelier-seo-backup', version: 1, at: Date.now(), records, ledger }
}

/** Puts a backup back: records are merged in (the backup's win). */
export async function importAll(backup) {
  if (!backup || backup.format !== 'atelier-seo-backup' || !Array.isArray(backup.records)) throw new Error('This is not an SEO backup.')
  const db = await open()
  const tx = db.transaction(['records', 'ledger'], 'readwrite')
  for (const r of backup.records) if (r && typeof r.kind === 'string' && typeof r.id === 'string') tx.objectStore('records').put(r)
  for (const l of backup.ledger ?? []) {
    const { seq: _seq, ...rest } = l
    tx.objectStore('ledger').add(rest)
  }
  await finished(tx)
  return backup.records.length
}
