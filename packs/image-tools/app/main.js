/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Image tools: convert, shrink, turn and flip images, all in this page with
// no network. Images come in four ways: Open with Image tools on a download,
// a file or an image on a page (atelier.files.onOpen), dropped files, a
// pasted image, and Add images (atelier.files.open). One set of settings
// applies to all of them; each image is made for real in a worker
// (processor.js, encode.js) so the list shows the size it will actually
// have. Save writes one image, Save all as ZIP writes them all
// (atelier.files.save). The settings are remembered (atelier.storage).
import { lang, t, translatePage } from './i18n.js'
import {
  DEFAULT_SETTINGS,
  MAX_IMAGES,
  MAX_PIXELS,
  PICKER_EXTENSIONS,
  ZIP_MAX_BYTES,
  detectType,
  formatBytes,
  formatChange,
  formatDimensions,
  formatLabel,
  formatMegapixels,
  isTransformed,
  normaliseRotation,
  normaliseSettings,
  outputName,
  percentChange,
  planOutput,
  uniqueNames,
  zipSize,
} from './logic.js'
import { createProcessor, drawSvg, loadSvg } from './processor.js'

translatePage()

const bridge = window.atelier ?? null
const $ = (id) => document.getElementById(id)
const processor = createProcessor()

/** How long to wait after the last change before making the images again, by kind of control. */
const DELAY = { click: 0, slider: 250, typing: 450, turn: 150 }

/**
 * Every image on the page, in the order it was added:
 * { id, name, type, size, blob, status: 'working' | 'done' | 'failed',
 *   generation, result, failure, previewUrl, svg (a promise, for SVG), row, removed }.
 */
let images = []
let settings = { ...DEFAULT_SETTINGS }
/** Goes up with every change to the settings; a result made with older ones is dropped. */
let generation = 0
let nextId = 1
let redoTimer = 0
let rememberTimer = 0
let zipping = false

const errorText = (err) => (err && err.message ? err.message : String(err))

// ---- announcing ----

/**
 * What the status line says now: 'info', or a 'notice' (something was left
 * out) or 'error' that stays until the person does something else, rather
 * than giving way to "Ready" a moment later.
 */
let statusTone = 'info'

/** Says something in the status line, which screen readers read out too. */
function announce(text, tone = 'info') {
  const status = $('status')
  statusTone = tone
  status.classList.toggle('it-status--error', tone === 'error')
  // Clearing first means the same words said twice are read out twice.
  status.textContent = ''
  setTimeout(() => (status.textContent = text), 30)
}

// ---- adding images ----

/** Adds files one batch after another, so two quick drops can't pass the limit together. */
let adding = Promise.resolve()
function addFiles(entries, leftOut = []) {
  adding = adding.then(() => addNow(entries, leftOut)).catch((err) => announce(t('Couldn’t add those images: {reason}', { reason: errorText(err) }), 'error'))
  return adding
}

/** entries: [{ name, type, blob }]. leftOut: names already known not to open. */
async function addNow(entries, leftOut) {
  const added = []
  const skipped = [...leftOut]
  let overLimit = 0
  for (const entry of entries) {
    if (images.length + added.length >= MAX_IMAGES) {
      overLimit++
      continue
    }
    const name = String(entry.name || 'image')
    const head = new Uint8Array(await entry.blob.slice(0, 4096).arrayBuffer())
    const type = detectType({ name, type: entry.type || entry.blob.type, head })
    if (!type) {
      skipped.push(name)
      continue
    }
    // Give the blob its real type: an <img> shows an SVG only when it says it is one.
    const blob = entry.blob.type === type ? entry.blob : new Blob([entry.blob], { type })
    added.push({ id: nextId++, name, type, size: blob.size, blob, status: 'working', generation, queued: null, result: null, failure: null, previewUrl: null, svg: null, row: null, removed: false })
  }

  const hadFocusInEmpty = $('empty').contains(document.activeElement)
  for (const image of added) {
    image.row = makeRow(image)
    images.push(image)
    $('list').append(image.row.li)
    updateRow(image)
    make(image)
  }
  render()
  // The empty state's button goes away with the first image: keep the keyboard's place.
  if (hadFocusInEmpty && added.length > 0) $('add').focus()

  const parts = []
  if (added.length === 1) parts.push(t('Added {n} image.', { n: 1 }))
  if (added.length > 1) parts.push(t('Added {n} images.', { n: added.length }))
  if (skipped.length === 1) parts.push(t('“{name}” couldn’t be opened as an image, so it was left out.', { name: skipped[0] }))
  if (skipped.length > 1) parts.push(t('{n} files couldn’t be opened as images, so they were left out.', { n: skipped.length }))
  if (overLimit > 0) parts.push(t('Up to {max} images at a time: the rest were left out.', { max: MAX_IMAGES }))
  const leftOutAny = skipped.length > 0 || overLimit > 0
  if (parts.length > 0) announce(parts.join(' '), added.length === 0 ? 'error' : leftOutAny ? 'notice' : 'info')
}

/** Files Atelier opened the app with ("Open with Image tools"): same-origin, read-only addresses. */
async function addOpened(files) {
  const entries = []
  const unreadable = []
  for (const file of Array.isArray(files) ? files : []) {
    try {
      const response = await fetch(file.url)
      if (!response.ok) throw new Error(String(response.status))
      entries.push({ name: file.name, type: file.type, blob: await response.blob() })
    } catch {
      unreadable.push(String(file?.name ?? 'image'))
    }
  }
  if (entries.length > 0 || unreadable.length > 0) await addFiles(entries, unreadable)
}

/** Add images: Atelier's file picker. */
async function pickFiles() {
  try {
    const picked = await bridge.files.open({ accept: PICKER_EXTENSIONS, multiple: true })
    if (!Array.isArray(picked) || picked.length === 0) return
    await addFiles(picked.map((file) => ({ name: file.name, type: '', blob: new Blob([file.data]) })))
  } catch (err) {
    announce(t('Couldn’t add those images: {reason}', { reason: errorText(err) }), 'error')
  }
}

// ---- making images ----

const permanent = (image) => image.status === 'failed' && (image.failure?.code === 'decode' || image.failure?.code === 'too-large')

/** Queues an image to be made with the settings as they are now (once per change of settings). */
function make(image) {
  const gen = generation
  if (image.queued === gen) return
  const snapshot = settings
  image.queued = gen
  image.generation = gen
  image.status = 'working'
  updateRow(image)
  processor.run(() => prepare(image, gen, snapshot)).then((reply) => finish(image, gen, reply))
}

/**
 * What the encoder gets for one image, made when a worker is free. An SVG is
 * drawn here at the size it will be saved at, so it stays sharp at any size.
 */
async function prepare(image, gen, snapshot) {
  if (image.removed || image.generation !== gen) return null
  if (image.type !== 'image/svg+xml') return { message: { blob: image.blob, sourceType: image.type, settings: snapshot } }
  image.svg ??= loadSvg(image.blob)
  const svg = await image.svg
  if (image.removed || image.generation !== gen) return null
  const plan = planOutput(svg.size, snapshot, MAX_PIXELS)
  const bitmap = drawSvg(svg, plan.drawWidth, plan.drawHeight)
  return { message: { bitmap, sourceSize: svg.size, sourceType: image.type, settings: snapshot }, transfer: [bitmap] }
}

function finish(image, gen, reply) {
  // Cancelled, removed, or made with settings that have changed since: a newer job is on its way.
  if (!reply || image.removed || gen !== image.generation) return
  if (reply.ok) {
    const { preview, ...result } = reply.value
    image.status = 'done'
    image.result = result
    image.failure = null
    if (image.previewUrl) URL.revokeObjectURL(image.previewUrl)
    image.previewUrl = preview ? URL.createObjectURL(preview) : null
  } else {
    image.status = 'failed'
    image.result = null
    image.failure = { code: reply.code, pixels: reply.pixels }
  }
  updateRow(image)
  render()
}

/**
 * Makes every image again, a moment after the last change to the settings.
 * What was made with the old settings is out of date at once: it fades, Save
 * waits, and a result still on its way for it is dropped when it arrives.
 */
function redoSoon(delay) {
  generation++
  processor.cancelPending()
  for (const image of images) {
    if (permanent(image)) continue
    image.generation = generation
    image.status = 'working'
    updateRow(image)
  }
  render()
  clearTimeout(redoTimer)
  redoTimer = setTimeout(() => {
    for (const image of images) if (!permanent(image)) make(image)
  }, delay)
}

const busy = () => images.some((image) => image.status === 'working')
let idleWaiters = []
/** Resolves once no image is being made. */
const whenIdle = () => (busy() ? new Promise((resolve) => idleWaiters.push(resolve)) : Promise.resolve())

// ---- the list ----

const REMOVE_ICON = '<svg class="ax-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>'

function makeRow(image) {
  const li = document.createElement('li')
  li.className = 'ax-row it-row'

  const thumb = document.createElement('div')
  thumb.className = 'it-thumb'
  const img = document.createElement('img')
  img.alt = ''
  img.decoding = 'async'
  img.hidden = true
  thumb.append(img)

  const main = document.createElement('div')
  main.className = 'ax-row__main'
  const title = document.createElement('span')
  title.className = 'ax-row__title'
  title.textContent = image.name
  title.title = image.name
  const meta = document.createElement('span')
  meta.className = 'ax-row__meta ax-num'
  const sizes = document.createElement('span')
  sizes.className = 'it-sizes ax-num'
  const note = document.createElement('span')
  note.className = 'it-note'
  main.append(title, meta, sizes, note)

  const end = document.createElement('div')
  end.className = 'ax-row__end'
  const save = document.createElement('button')
  save.type = 'button'
  save.className = 'ax-btn ax-btn--sm'
  save.textContent = t('Save')
  save.addEventListener('click', () => void saveOne(image))
  const remove = document.createElement('button')
  remove.type = 'button'
  remove.className = 'ax-btn ax-btn--ghost ax-btn--sm ax-btn--icon'
  remove.innerHTML = REMOVE_ICON
  remove.setAttribute('aria-label', t('Remove {name}', { name: image.name }))
  remove.title = t('Remove')
  remove.addEventListener('click', () => removeImage(image))
  end.append(save, remove)

  li.append(thumb, main, end)
  return { li, img, meta, sizes, note, save, remove }
}

function failureText(failure) {
  if (failure?.code === 'too-large') return t('This image is too large to open here ({mp} megapixels).', { mp: formatMegapixels(failure.pixels ?? 0, lang) })
  if (failure?.code === 'decode') return t('Couldn’t open this image. It may be damaged, or in a format this browser can’t read.')
  return t('Couldn’t make this image. Try another format or a smaller size.')
}

/** Shows one image's state: what it is, what it becomes, and how much smaller. */
function updateRow(image) {
  const row = image.row
  if (!row) return
  const result = image.result
  const from = [formatLabel(image.type), result ? formatDimensions(result.source.width, result.source.height) : null].filter(Boolean).join(' · ')
  row.meta.textContent = result ? `${from} → ${formatLabel(result.type)} · ${formatDimensions(result.width, result.height)}` : from

  row.sizes.replaceChildren()
  row.note.className = 'it-note'
  if (image.status === 'failed') {
    row.sizes.textContent = formatBytes(image.size, lang)
    row.note.classList.add('it-note--error')
    row.note.textContent = failureText(image.failure)
  } else if (!result) {
    row.sizes.textContent = `${formatBytes(image.size, lang)} → …`
    row.note.textContent = t('Working…')
  } else {
    const change = percentChange(image.size, result.size)
    const text = document.createElement('span')
    text.textContent = t('{from} → {to}', { from: formatBytes(image.size, lang), to: formatBytes(result.size, lang) })
    const badge = document.createElement('span')
    badge.className = `ax-badge ${change < 0 ? 'ax-badge--success' : change > 0 ? 'ax-badge--warning' : ''}`
    badge.textContent = formatChange(change)
    // Read as one phrase: "4.2 MB → 980 KB, −77%".
    const comma = document.createElement('span')
    comma.className = 'ax-sr-only'
    comma.textContent = ', '
    row.sizes.append(text, comma, badge)
    if (image.status === 'working') row.note.textContent = t('Updating…')
    else if (result.capped) row.note.textContent = t('Made smaller to {mp} megapixels to keep things quick.', { mp: formatMegapixels(MAX_PIXELS, lang) })
    else if (change > 0) row.note.textContent = t('This came out larger than the original.')
    else row.note.textContent = ''
  }
  row.note.hidden = row.note.textContent === ''

  if (image.previewUrl && row.img.src !== image.previewUrl) row.img.src = image.previewUrl
  row.img.hidden = !image.previewUrl
  row.li.classList.toggle('it-row--stale', image.status === 'working' && Boolean(result))
  row.li.setAttribute('aria-busy', String(image.status === 'working'))
  row.save.disabled = image.status !== 'done'
  row.save.setAttribute('aria-label', result ? t('Save {name}', { name: outputName(image.name, result.type) }) : t('Save'))
}

let lastProgress
/** Shows progress on the app's tab and sidebar row while images are being made (only when it moves 5%). */
function reportProgress(fraction) {
  const value = fraction === null ? null : Math.round(fraction * 20) / 20
  if (value === lastProgress || !bridge?.status) return
  lastProgress = value
  void (value === null ? bridge.status.clear() : bridge.status.set({ progress: value })).catch(() => undefined)
}

let wasBusy = false
/** The parts that depend on all images: the empty state, the summary, progress and the buttons. */
function render() {
  const any = images.length > 0
  $('empty').hidden = any
  $('list').hidden = !any
  $('clear').hidden = !any
  $('zip').disabled = zipping || !images.some((image) => !permanent(image))

  const done = images.filter((image) => image.status === 'done')
  const working = images.filter((image) => image.status === 'working').length
  const count = images.length === 1 ? t('{n} image', { n: 1 }) : t('{n} images', { n: images.length })
  const before = done.reduce((sum, image) => sum + image.size, 0)
  const after = done.reduce((sum, image) => sum + image.result.size, 0)
  const totals = t('{from} → {to}, {change}', { from: formatBytes(before, lang), to: formatBytes(after, lang), change: formatChange(percentChange(before, after)) })

  const progress = $('progress')
  if (working > 0) {
    const ready = images.length - working
    $('summary').textContent = `${count} · ${t('{done} of {total} ready', { done: ready, total: images.length })}`
    progress.hidden = images.length < 2
    progress.value = ready / images.length
    reportProgress(ready / images.length)
  } else {
    $('summary').textContent = any ? (done.length > 0 ? `${count} · ${totals}` : count) : ''
    progress.hidden = true
    reportProgress(null)
  }

  if (wasBusy && working === 0 && done.length > 0 && statusTone === 'info') announce(t('Ready: {totals}.', { totals }))
  wasBusy = working > 0
  if (working === 0) for (const resolve of idleWaiters.splice(0)) resolve()
}

function removeImage(image, { quiet = false } = {}) {
  const at = images.indexOf(image)
  if (at < 0) return
  image.removed = true
  images.splice(at, 1)
  image.row.li.remove()
  if (image.previewUrl) URL.revokeObjectURL(image.previewUrl)
  image.svg?.then((svg) => svg.release(), () => undefined)
  image.blob = null
  image.result = null
  if (!quiet) {
    // Keep the keyboard's place: the next image's Remove, or Add images when the list is empty.
    const next = images[at] ?? images[at - 1]
    ;(next ? next.row.remove : $('add')).focus()
    announce(t('Removed {name}.', { name: image.name }))
  }
  render()
}

function removeAll() {
  processor.cancelPending()
  for (const image of [...images]) removeImage(image, { quiet: true })
  $('add').focus()
  announce(t('Removed all images.'))
}

// ---- saving ----

async function saveFile(name, data) {
  try {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(await data.arrayBuffer())
    const reply = await bridge.files.save(name, bytes)
    if (reply?.saved) announce(t('Saved {name}.', { name: reply.name || name }))
  } catch (err) {
    announce(t('Couldn’t save {name}: {reason}', { name, reason: errorText(err) }), 'error')
  }
}

async function saveOne(image) {
  if (image.status !== 'done' || !image.result) return
  await saveFile(outputName(image.name, image.result.type), image.result.blob)
}

/** Save all as ZIP: waits for images still being made, then stores them as they are (they're compressed already). */
async function saveAll() {
  if (zipping) return
  zipping = true
  render()
  try {
    if (busy()) {
      announce(t('Finishing the images first…'))
      await whenIdle()
    }
    const ready = images.filter((image) => image.status === 'done')
    if (ready.length === 0) return announce(t('There’s nothing to save yet.'), 'error')
    const names = uniqueNames(ready.map((image) => outputName(image.name, image.result.type)))
    const total = zipSize(ready.map((image, i) => ({ name: names[i], size: image.result.size })))
    if (total > ZIP_MAX_BYTES) {
      return announce(t('These come to {size}, more than one ZIP can hold ({max}). Make them smaller, or save some on their own.', { size: formatBytes(total, lang), max: formatBytes(ZIP_MAX_BYTES, lang) }), 'error')
    }
    announce(t('Making the ZIP…'))
    const { zipSync } = await import('fflate')
    const files = {}
    for (const [i, image] of ready.entries()) files[names[i]] = [new Uint8Array(await image.result.blob.arrayBuffer()), { level: 0 }]
    // Let the status line paint before the (short) synchronous zip.
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))
    await saveFile(`${t('images')}.zip`, zipSync(files, { level: 0 }))
  } catch (err) {
    announce(t('Couldn’t make the ZIP: {reason}', { reason: errorText(err) }), 'error')
  } finally {
    zipping = false
    render()
  }
}

// ---- settings ----

/** Changes some settings, shows them, remembers them and makes the images again after `delay`. */
function change(patch, delay) {
  statusTone = 'info' // a new change: the totals it brings matter more than an older message
  settings = normaliseSettings({ ...settings, ...patch })
  showSettings()
  clearTimeout(rememberTimer)
  rememberTimer = setTimeout(() => void bridge?.storage?.set('settings', settings).catch(() => undefined), 600)
  redoSoon(delay)
}

/** Sets a field's value, except while the person is typing in it. */
function setValue(input, value) {
  if (document.activeElement !== input) input.value = String(value)
}

function setRadio(group, value) {
  for (const option of group.querySelectorAll('[role="radio"]')) {
    const on = option.dataset.value === value
    option.setAttribute('aria-checked', String(on))
    option.tabIndex = on ? 0 : -1
  }
}

/** The turn and flips in words, under the buttons: "Turned left and flipped". */
function turnText(s) {
  const turn = s.rotate === 90 ? t('Turned right') : s.rotate === 180 ? t('Turned upside down') : s.rotate === 270 ? t('Turned left') : ''
  const flipped = s.flipH || s.flipV
  if (turn && flipped) return t('{turn} and flipped', { turn })
  return turn || (flipped ? t('Flipped') : '')
}

function showSettings() {
  setRadio($('format'), settings.format)
  $('keep-hint').hidden = settings.format !== 'keep'
  $('quality-field').hidden = settings.format === 'png'
  setValue($('quality'), settings.quality)
  $('quality-value').textContent = String(settings.quality)
  $('quality-hint').textContent = settings.format === 'keep' ? t('For JPEG and WebP images. Lower makes smaller files.') : t('Lower makes smaller files. Around 80 looks the same to most people.')

  setRadio($('resize'), settings.resize)
  $('percent-field').hidden = settings.resize !== 'percent'
  $('fit-field').hidden = settings.resize !== 'fit'
  setValue($('percent'), settings.percent)
  setValue($('max-width'), settings.maxWidth ?? '')
  setValue($('max-height'), settings.maxHeight ?? '')
  $('upscale').checked = settings.upscale

  $('flip-h').setAttribute('aria-pressed', String(settings.flipH))
  $('flip-v').setAttribute('aria-pressed', String(settings.flipV))
  $('turn-state').textContent = turnText(settings)
  $('turn-state').hidden = !isTransformed(settings)
  $('turn-reset').hidden = !isTransformed(settings)
}

/** A row of choices (role="radiogroup"): click, or arrow keys to move and choose, as with radio buttons. */
function radioGroup(group, onPick) {
  const options = () => [...group.querySelectorAll('[role="radio"]')]
  group.addEventListener('click', (event) => {
    const option = event.target.closest('[role="radio"]')
    if (option) onPick(option.dataset.value)
  })
  group.addEventListener('keydown', (event) => {
    const list = options()
    const at = list.indexOf(document.activeElement)
    const moves = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: list.length - 1 }
    if (!(event.key in moves) || at < 0) return
    event.preventDefault()
    const next = list[(moves[event.key] + list.length) % list.length]
    next.focus()
    onPick(next.dataset.value)
  })
}

/** A whole number from a field, or undefined while what's typed isn't one yet. */
function typed(input) {
  const text = input.value.trim()
  if (text === '') return null
  const n = Number(text)
  return Number.isFinite(n) && n > 0 ? n : undefined
}

function wireSettings() {
  radioGroup($('format'), (format) => change({ format }, DELAY.click))
  radioGroup($('resize'), (resize) => change({ resize }, DELAY.click))

  $('quality').addEventListener('input', (event) => change({ quality: Number(event.target.value) }, DELAY.slider))

  $('percent').addEventListener('input', (event) => {
    const percent = typed(event.target)
    if (percent) change({ percent }, DELAY.typing)
  })
  for (const [id, key] of [['max-width', 'maxWidth'], ['max-height', 'maxHeight']]) {
    $(id).addEventListener('input', (event) => {
      const value = typed(event.target)
      if (value !== undefined) change({ [key]: value }, DELAY.typing)
    })
  }
  // Leaving a field shows what is used: 0 becomes 1, 500% becomes 400%.
  for (const id of ['percent', 'max-width', 'max-height']) {
    $(id).addEventListener('change', () => {
      $(id).value = String({ percent: settings.percent, 'max-width': settings.maxWidth ?? '', 'max-height': settings.maxHeight ?? '' }[id])
    })
  }
  $('upscale').addEventListener('change', (event) => change({ upscale: event.target.checked }, DELAY.click))

  $('rotate-left').addEventListener('click', () => change({ rotate: normaliseRotation(settings.rotate - 90) }, DELAY.turn))
  $('rotate-right').addEventListener('click', () => change({ rotate: normaliseRotation(settings.rotate + 90) }, DELAY.turn))
  $('flip-h').addEventListener('click', () => change({ flipH: !settings.flipH }, DELAY.turn))
  $('flip-v').addEventListener('click', () => change({ flipV: !settings.flipV }, DELAY.turn))
  $('turn-reset').addEventListener('click', () => {
    change({ rotate: 0, flipH: false, flipV: false }, DELAY.turn)
    $('rotate-right').focus() // the Reset button hides itself
  })
}

// ---- drop and paste ----

function wireDropAndPaste() {
  let depth = 0
  const show = (on) => ($('drop').hidden = !on)
  const carries = (event, type) => [...(event.dataTransfer?.types ?? [])].includes(type)
  // Files, or an address dragged from a page (which can't be fetched here: say how instead).
  const wanted = (event) => carries(event, 'Files') || carries(event, 'text/uri-list')

  window.addEventListener('dragenter', (event) => {
    if (!wanted(event)) return
    event.preventDefault()
    depth++
    show(true)
  })
  window.addEventListener('dragover', (event) => {
    if (!wanted(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  })
  window.addEventListener('dragleave', (event) => {
    if (!wanted(event)) return
    depth = Math.max(0, depth - 1)
    if (depth === 0) show(false)
  })
  window.addEventListener('drop', (event) => {
    if (!wanted(event)) return
    event.preventDefault()
    depth = 0
    show(false)
    const files = [...(event.dataTransfer?.files ?? [])]
    if (files.length > 0) void addFiles(files.map((file) => ({ name: file.name, type: file.type, blob: file })))
    else announce(t('Images from web pages can’t be dropped here. Right-click the image and open it with Image tools instead.'), 'error')
  })

  document.addEventListener('paste', (event) => {
    const files = [...(event.clipboardData?.files ?? [])]
    if (files.length === 0) return // text pasted into a field stays text
    event.preventDefault()
    void addFiles(files.map((file) => ({ name: file.name, type: file.type, blob: file })))
  })
}

// ---- start ----

async function start() {
  document.title = t('Image tools')
  wireSettings()
  wireDropAndPaste()
  $('add').addEventListener('click', () => void pickFiles())
  $('add-empty').addEventListener('click', () => void pickFiles())
  $('zip').addEventListener('click', () => void saveAll())
  $('clear').addEventListener('click', () => removeAll())

  const saved = bridge?.storage ? await bridge.storage.get('settings').catch(() => null) : null
  settings = normaliseSettings(saved ?? DEFAULT_SETTINGS)
  showSettings()
  render()

  // Called now with the files the app was opened with, and again whenever more are sent to it.
  if (typeof bridge?.files?.onOpen === 'function') bridge.files.onOpen((files) => void addOpened(files))
}

void start()
