/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Where new PDFs are put together: in a module worker (worker.js), started
// when the person saves and stopped half a minute after, so nothing runs
// while they only look. If the worker can't start, the page does the same
// work itself with the same code: slower for a big file, never broken.
import { createOps } from './ops.js'

/** How long an idle worker is kept before it is stopped, giving its memory back. */
const IDLE_MS = 30_000

export function createWork() {
  let worker = null
  let broken = typeof Worker !== 'function'
  let nextId = 1
  let idle = 0
  const jobs = new Map()

  function stop() {
    worker?.terminate()
    worker = null
  }

  /** The same work in the page, with pdf-lib from the import map. */
  async function inPage(job) {
    const lib = await import('pdf-lib')
    return createOps(lib).build(await job.read(), job.documents, job.options, job.onProgress)
  }

  function start() {
    if (worker || broken) return worker
    try {
      worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module', name: 'PDF tools' })
    } catch {
      broken = true
      return null
    }
    worker.addEventListener('message', (event) => {
      const { id, type, value } = event.data ?? {}
      const job = jobs.get(id)
      if (!job) return
      if (type === 'progress') return job.onProgress?.(value)
      jobs.delete(id)
      if (type === 'done') job.resolve(value)
      else job.reject(Object.assign(new Error(value?.message ?? 'The PDF couldn’t be made.'), { code: value?.code ?? 'failed', file: value?.file ?? null }))
      rest()
    })
    worker.addEventListener('error', (event) => {
      // The worker couldn't start (or stopped): do what it had in the page instead.
      event.preventDefault()
      broken = true
      stop()
      const pending = [...jobs.values()]
      jobs.clear()
      for (const job of pending) inPage(job).then(job.resolve, job.reject)
    })
    return worker
  }

  function rest() {
    clearTimeout(idle)
    if (jobs.size === 0) idle = setTimeout(stop, IDLE_MS)
  }

  return {
    /**
     * Makes PDFs (ops.js › build). `read` gives the sources with their bytes
     * ([{ id, name, kind, bytes }]); it is called again if the work moves to
     * the page, since the bytes it gave the worker went with them.
     */
    async build(read, documents, options, onProgress) {
      clearTimeout(idle)
      const job = { read, documents, options, onProgress }
      const w = start()
      if (!w) return inPage(job)
      const sources = await read()
      return new Promise((resolve, reject) => {
        const id = nextId++
        jobs.set(id, { ...job, resolve, reject })
        w.postMessage({ id, sources, documents, options }, [...new Set(sources.map((s) => s.bytes.buffer))])
      })
    },
    /** Stops what is running (the person pressed Stop): its promise rejects as cancelled. */
    cancel() {
      if (jobs.size === 0) return
      stop()
      const pending = [...jobs.values()]
      jobs.clear()
      for (const job of pending) job.reject(Object.assign(new Error('Stopped.'), { cancelled: true }))
    },
  }
}
