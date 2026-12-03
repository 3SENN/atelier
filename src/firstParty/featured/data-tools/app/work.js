/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Where the heavy work runs. Big files and big sorts go to a module worker
// (worker.js), so the page stays responsive; small ones run right here,
// because starting a worker would take longer than the work. If a worker
// can't start, everything runs here: slower for a big file, never broken.
import { COLLATOR_OPTIONS, createEngine } from './logic.js'

/** Files bigger than this are read in the worker. */
const BIG_BYTES = 256 * 1024
/** Columns longer than this are sorted in the worker. */
const BIG_ROWS = 20_000

export function createWork(locale) {
  const local = createEngine()
  const collator = new Intl.Collator(locale, COLLATOR_OPTIONS)
  let worker = null
  let broken = typeof Worker !== 'function'
  let nextId = 1
  const jobs = new Map()
  /** Where the last JSON table's document is kept: 'worker', 'page' or null. */
  let documentIn = null

  function stop() {
    worker?.terminate()
    worker = null
  }

  function start() {
    if (worker || broken) return worker
    try {
      worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
    } catch {
      broken = true
      return null
    }
    worker.addEventListener('message', (event) => {
      const { id, type, value } = event.data
      const job = jobs.get(id)
      if (!job) return
      if (type === 'progress') return job.onProgress?.(value)
      jobs.delete(id)
      if (type === 'done') job.resolve(value)
      else job.reject(new Error(value))
    })
    worker.addEventListener('error', (event) => {
      // The worker couldn't start, or stopped: finish what it had here instead.
      event.preventDefault()
      broken = true
      stop()
      const pending = [...jobs.values()]
      jobs.clear()
      for (const job of pending) Promise.resolve().then(job.inPage).then(job.resolve, job.reject)
    })
    return worker
  }

  /** Runs a job in the worker, or `inPage` when there is no worker. */
  function run(op, payload, { transfer = [], onProgress = null, inPage }) {
    const w = start()
    if (!w) return Promise.resolve().then(inPage)
    return new Promise((resolve, reject) => {
      const id = nextId++
      jobs.set(id, { resolve, reject, onProgress, inPage })
      w.postMessage({ id, op, ...payload }, transfer)
    })
  }

  return {
    /**
     * Reads a file's bytes as data (logic.js › analyse). The bytes are copied
     * to the worker, not moved, so the page can still read them itself if the
     * worker fails.
     */
    async analyse(bytes, options, onProgress) {
      let where = 'worker'
      const inPage = () => {
        where = 'page'
        return local.analyseBytes(bytes, options)
      }
      const result = bytes.byteLength > BIG_BYTES ? await run('analyse', { bytes, options }, { onProgress, inPage }) : inPage()
      // Only one side keeps a JSON document: the other lets go of its last one.
      if (where === 'worker') local.forget()
      else worker?.postMessage({ op: 'forget' })
      documentIn = result.jsonSource ? where : null
      return result
    },
    /** One column sorted (logic.js › sortColumn). */
    async sort(values, column) {
      const inPage = () => local.sort(values, column.type, { numberFormat: column.numberFormat, collator })
      if (values.length <= BIG_ROWS) return inPage()
      return run('sort', { values, kind: column.type, numberFormat: column.numberFormat, lang: locale }, { inPage })
    },
    /** The JSON table's records as JSON text, from the document it came from. */
    async exportJson(options) {
      if (documentIn === 'page') return local.exportJson(options)
      return run('exportJson', { options }, {
        inPage: () => {
          throw new Error('The file has to be read again first.')
        },
      })
    },
    /** The whole JSON document the last JSON table came from. */
    async document() {
      if (documentIn === 'page') return local.document()
      if (documentIn === null) return null
      return run('document', {}, { inPage: () => null })
    },
    /** Stops what is running (a new file is opening): the jobs' promises reject. */
    cancel() {
      if (jobs.size === 0) return
      stop()
      const pending = [...jobs.values()]
      jobs.clear()
      documentIn = null
      for (const job of pending) job.reject(Object.assign(new Error('Cancelled.'), { cancelled: true }))
    },
  }
}
