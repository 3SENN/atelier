/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The page's side of making pictures: a queue, and two or three workers that
// take one picture each at a time, so a hundred photos never decode at once
// and the page stays responsive. Workers start on the first picture and stop
// after half a minute with nothing to do, giving their memory back. If they
// can't start at all, the page makes the pictures itself with the same code.
// SVG is drawn here, in the page, since workers have no way to draw it.
import { poolSize, svgSize } from './logic.js'

/** How long idle workers are kept before they are stopped. */
const IDLE_MS = 30_000
/** How often one picture is retried after its worker was lost. */
const MAX_ATTEMPTS = 2

/**
 * A queue of jobs. run(prepare) adds one: prepare() is called on the page
 * when a worker is free and returns { message, transfer } for the encoder, or
 * null when there's nothing to do any more. run resolves to the encoder's
 * reply ({ ok, value } or { ok: false, code }), or null when the job was
 * cancelled. cancelPending() drops the jobs that haven't started.
 */
export function createProcessor() {
  const limit = poolSize(navigator.hardwareConcurrency)
  const queue = []
  const slots = []
  let workersWork = typeof Worker === 'function'
  let encoder = null
  let nextId = 1
  let idleTimer = 0

  const closeAll = (transfer) => {
    for (const item of transfer ?? []) item?.close?.()
  }

  function startWorker(slot) {
    try {
      const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module', name: 'Image tools' })
      worker.addEventListener('message', (event) => {
        const job = slot.job
        if (job && event.data?.id === job.id) settle(slot, job, event.data)
      })
      worker.addEventListener('error', (event) => {
        event.preventDefault()
        lost()
      })
      worker.addEventListener('messageerror', () => lost())
      return worker
    } catch {
      workersWork = false
      return null
    }
  }

  /** A worker failed (it couldn't load here, or broke): stop them all, make pictures in the page from now on, and redo what they had. */
  function lost() {
    if (!workersWork) return
    workersWork = false
    const redo = []
    for (const slot of slots) {
      slot.worker?.terminate()
      slot.worker = null
      if (slot.job) redo.push(slot.job)
      slot.job = null
    }
    for (const job of redo.reverse()) {
      job.attempts++
      if (job.attempts > MAX_ATTEMPTS) job.resolve({ ok: false, code: 'encode' })
      else queue.unshift(job)
    }
    pump()
  }

  async function dispatch(slot, job) {
    slot.job = job
    let prepared
    try {
      prepared = await job.prepare()
    } catch (err) {
      settle(slot, job, { ok: false, code: err?.code ?? 'decode' })
      return
    }
    if (slot.job !== job) return closeAll(prepared?.transfer) // lost() moved it back to the queue meanwhile
    if (!prepared) return settle(slot, job, null)
    if (workersWork && !slot.worker) slot.worker = startWorker(slot)
    if (workersWork && slot.worker) {
      slot.worker.postMessage({ id: job.id, job: prepared.message }, prepared.transfer ?? [])
      return
    }
    try {
      encoder ??= import('./encode.js')
      const { processJob } = await encoder
      settle(slot, job, { ok: true, value: await processJob(prepared.message) })
    } catch (err) {
      settle(slot, job, { ok: false, code: err?.code ?? 'encode', pixels: err?.pixels ?? null })
    }
  }

  function settle(slot, job, reply) {
    if (slot.job !== job) return
    slot.job = null
    job.resolve(reply)
    pump()
  }

  /** Gives each free slot the next job; once everything is done, stops the workers after a while. */
  function pump() {
    clearTimeout(idleTimer)
    while (slots.length < limit) slots.push({ worker: null, job: null })
    for (const slot of slots) {
      if (queue.length === 0) break
      if (!slot.job) void dispatch(slot, queue.shift())
    }
    if (queue.length === 0 && slots.every((s) => !s.job)) idleTimer = setTimeout(rest, IDLE_MS)
  }

  function rest() {
    for (const slot of slots) {
      if (slot.job) continue
      slot.worker?.terminate()
      slot.worker = null
    }
  }

  return {
    run(prepare) {
      return new Promise((resolve) => {
        queue.push({ id: nextId++, prepare, resolve, attempts: 0 })
        pump()
      })
    },
    cancelPending() {
      for (const job of queue.splice(0)) job.resolve(null)
    },
  }
}

// ---- SVG, drawn in the page ----

/**
 * Loads an SVG to draw from: an <img> (which runs no scripts and loads
 * nothing else, so a hostile SVG stays harmless) and the size it asks for.
 * Call release() when the picture is removed.
 */
export async function loadSvg(blob) {
  const text = blob.size <= 8 * 1024 * 1024 ? await blob.text() : ''
  const url = URL.createObjectURL(blob.type === 'image/svg+xml' ? blob : new Blob([blob], { type: 'image/svg+xml' }))
  const img = new Image()
  img.decoding = 'async'
  img.src = url
  try {
    await img.decode()
  } catch {
    URL.revokeObjectURL(url)
    throw Object.assign(new Error('decode'), { code: 'decode' })
  }
  const natural = img.naturalWidth > 0 && img.naturalHeight > 0 ? { width: img.naturalWidth, height: img.naturalHeight } : null
  return { img, size: svgSize(text) ?? natural ?? { width: 300, height: 150 }, release: () => URL.revokeObjectURL(url) }
}

/** Draws an SVG at exactly the size it will be used at, so it stays sharp at any size. */
export function drawSvg(svg, width, height) {
  const canvas = new OffscreenCanvas(width, height)
  canvas.getContext('2d').drawImage(svg.img, 0, 0, width, height)
  return canvas.transferToImageBitmap()
}
