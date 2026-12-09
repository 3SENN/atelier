/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Content and edit mode in an app's page (docs/studio.md › Edit mode and
// notes), from the pack preload's isolated world:
//   - Atelier fills the page's [data-atelier-content] elements and CSS
//     variables with the app's content, as they appear and whenever it changes;
//   - edit mode outlines the fields, edits text in place, asks main to pick a
//     picture or open the Content sheet for the rest, and offers to ask the
//     companion about anything else; note mode pins numbered notes.
// The overlay is a closed shadow root the page can't reach into, and only the
// person's own (trusted) clicks and keys act on it; main checks every edit
// against the field and against edit mode being on for this page.
import { ipcRenderer } from 'electron'
import { PACK_IPC } from '@shared/packs'
import { EDIT_MODE_CLICKS, EDIT_MODE_KEYS, EDIT_MODE_MOVES, editModeHandling } from './editModeEvents'
import type { PackContentField, PackContentValues, PackEditMode, PackNote } from '@shared/packContent'

export interface PageContent {
  appId: string
  fields: PackContentField[]
  values: PackContentValues
}

/** What main sends a page when edit mode changes: the mode, its words, the notes to pin. */
export interface PageEditState {
  mode: PackEditMode
  labels: Record<'code' | 'askPlaceholder' | 'ask' | 'asked' | 'notePlaceholder' | 'noteSave' | 'noteDelete' | 'sent' | 'done' | 'failed', string>
  canAsk: boolean
  notes: PackNote[]
}

const ATTR = 'data-atelier-content'

let content: PageContent | null = null
const fieldsById = new Map<string, PackContentField>()
const changeHandlers = new Set<(values: Record<string, unknown>) => void>()
let report: (message: string) => void = () => undefined

// ---- binding ----

const cssUrl = (url: string): string => `url("${url.replace(/["\\\n]/g, (c) => `\\${c === '\n' ? 'a ' : c}`)}")`

function bindRoot(): void {
  const root = document.documentElement
  if (!root || !content) return
  for (const field of content.fields) {
    const v = content.values[field.id]
    if (field.type === 'color' || field.type === 'number') root.style.setProperty(`--content-${field.id}`, String(v))
    else if (field.type === 'image') root.style.setProperty(`--content-${field.id}`, typeof v === 'string' && v ? cssUrl(v) : 'none')
    if (field.type === 'switch' || field.type === 'choice') root.setAttribute(`data-content-${field.id}`, String(v))
  }
}

function bindElement(el: Element): void {
  if (!content || el === editing?.el) return
  const field = fieldsById.get(el.getAttribute(ATTR) ?? '')
  if (!field) return
  const v = content.values[field.id]
  const html = el as HTMLElement
  switch (field.type) {
    case 'text':
    case 'longText':
    case 'number':
    case 'choice': {
      const textValue = String(v)
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        if (el.value !== textValue) el.value = textValue
      } else if (html.textContent !== textValue) html.textContent = textValue
      break
    }
    case 'link':
      if (el instanceof HTMLAnchorElement) {
        if (el.getAttribute('href') !== v) el.setAttribute('href', String(v))
      } else if (html.textContent !== String(v)) html.textContent = String(v)
      break
    case 'image':
      if (el instanceof HTMLImageElement) {
        if (typeof v === 'string' && v) {
          if (el.getAttribute('src') !== v) el.setAttribute('src', v)
        } else el.removeAttribute('src')
      } else html.style.backgroundImage = typeof v === 'string' && v ? cssUrl(v) : ''
      break
    case 'switch':
      html.hidden = v !== true
      break
    case 'color':
      break
    case 'list': {
      const items = Array.isArray(v) ? v : []
      if (el instanceof HTMLUListElement || el instanceof HTMLOListElement) {
        const now = [...el.children].map((li) => li.textContent ?? '')
        if (now.length === items.length && now.every((t, i) => t === items[i])) break
        el.replaceChildren(
          ...items.map((item) => {
            const li = document.createElement('li')
            li.textContent = item
            return li
          }),
        )
      } else if (html.textContent !== items.join(', ')) html.textContent = items.join(', ')
      break
    }
  }
}

function bindAll(): void {
  bindRoot()
  for (const el of document.querySelectorAll(`[${ATTR}]`)) bindElement(el)
}

// Elements bound as the parser (or the app) adds them, before they paint.
let queued = false
const pending = new Set<Element>()
const observer = new MutationObserver((records) => {
  for (const r of records) {
    if (r.type === 'attributes' && r.target instanceof Element) pending.add(r.target)
    for (const node of r.addedNodes) if (node instanceof Element) pending.add(node)
  }
  if (queued || pending.size === 0) return
  queued = true
  queueMicrotask(() => {
    queued = false
    const batch = [...pending]
    pending.clear()
    if (document.documentElement) bindRoot()
    for (const el of batch) {
      if (el.hasAttribute(ATTR)) bindElement(el)
      for (const inner of el.querySelectorAll(`[${ATTR}]`)) bindElement(inner)
    }
  })
})

/** Starts binding an app's content; returns the page's atelier.content. */
export function startContent(initial: PageContent | null, log: (message: string) => void): {
  get(id: string): unknown
  all(): Record<string, unknown>
  onChange(fn: (values: Record<string, unknown>) => void): () => void
} {
  report = log
  content = initial
  for (const f of initial?.fields ?? []) fieldsById.set(f.id, f)
  if (initial && initial.fields.length > 0) {
    observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: [ATTR] })
    if (document.readyState !== 'loading') bindAll()
    else document.addEventListener('DOMContentLoaded', bindAll, { once: true })
  }
  ipcRenderer.on(PACK_IPC.content, (_event, values: PackContentValues) => {
    if (!content || !values || typeof values !== 'object') return
    content = { ...content, values }
    bindAll()
    for (const fn of changeHandlers) {
      try {
        fn(copy(values))
      } catch (err) {
        report(`An atelier.content.onChange handler threw: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    if (mode === 'edit') drawSoon()
  })
  const copy = (values: PackContentValues): Record<string, unknown> => JSON.parse(JSON.stringify(values)) as Record<string, unknown>
  return {
    get: (id: string) => {
      const v = content?.values[id]
      return v === undefined ? null : Array.isArray(v) ? [...v] : v
    },
    all: () => (content ? copy(content.values) : {}),
    onChange: (fn) => {
      if (typeof fn !== 'function') return () => undefined
      changeHandlers.add(fn)
      return () => void changeHandlers.delete(fn)
    },
  }
}

// ---- edit mode ----

let mode: PackEditMode = 'off'
let state: PageEditState | null = null
let host: HTMLElement | null = null
let shadow: ShadowRoot | null = null
let layer: HTMLDivElement | null = null
let bubble: HTMLDivElement | null = null
let editing: { el: HTMLElement; field: PackContentField; before: string } | null = null
let hovered: Element | null = null
let frame = 0

const STYLE = `
:host { all: initial; }
.layer { position: fixed; inset: 0; pointer-events: none; font: 13px/18px system-ui, -apple-system, "Segoe UI", sans-serif; color-scheme: light dark; }
.box { position: fixed; box-sizing: border-box; border: 1.5px dashed var(--a); border-radius: 6px; background: color-mix(in srgb, var(--a) 6%, transparent); transition: background 120ms; }
.box[data-hover] { border-style: solid; background: color-mix(in srgb, var(--a) 12%, transparent); }
.box__label { position: absolute; left: -1.5px; top: -22px; padding: 1px 7px; border-radius: 6px 6px 6px 0; background: var(--a); color: #fff; font-size: 11px; line-height: 18px; white-space: nowrap; opacity: 0; transition: opacity 120ms; }
.box[data-hover] .box__label { opacity: 1; }
.pin { position: fixed; width: 26px; height: 26px; margin: -13px 0 0 -13px; border-radius: 50% 50% 50% 4px; background: var(--a); color: #fff; font: 600 12px/26px system-ui, sans-serif; text-align: center; box-shadow: 0 2px 8px rgb(0 0 0 / 0.25), 0 0 0 2px #fff; pointer-events: auto; cursor: pointer; }
.pin[data-state='sent'] { background: #6b7280; }
.pin[data-state='done'] { background: #16a34a; }
.bubble { position: fixed; width: 280px; box-sizing: border-box; padding: 10px; border-radius: 12px; background: Canvas; color: CanvasText; box-shadow: 0 0 0 1px rgb(0 0 0 / 0.12), 0 8px 28px rgb(0 0 0 / 0.22); pointer-events: auto; display: grid; gap: 8px; }
.bubble p { margin: 0; }
.bubble .muted { opacity: 0.7; font-size: 12px; }
.bubble textarea { box-sizing: border-box; width: 100%; min-height: 64px; resize: vertical; padding: 6px 8px; border-radius: 8px; border: 1px solid color-mix(in srgb, CanvasText 22%, transparent); background: Canvas; color: CanvasText; font: inherit; }
.bubble textarea:focus { outline: 2px solid var(--a); outline-offset: -1px; }
.row { display: flex; justify-content: flex-end; gap: 6px; }
button { font: 500 12px/16px system-ui, sans-serif; padding: 5px 10px; border-radius: 8px; border: 1px solid color-mix(in srgb, CanvasText 18%, transparent); background: Canvas; color: CanvasText; cursor: pointer; }
button.primary { background: var(--a); border-color: var(--a); color: #fff; }
button:disabled { opacity: 0.5; cursor: default; }
`

function ensureLayer(): void {
  if (host?.isConnected) return
  host = document.createElement('atelier-edit-layer')
  host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;'
  shadow = host.attachShadow({ mode: 'closed' })
  const style = document.createElement('style')
  style.textContent = STYLE
  layer = document.createElement('div')
  layer.className = 'layer'
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--atelier-accent').trim() || '#6d5efc'
  layer.style.setProperty('--a', accent)
  shadow.append(style, layer)
  // Clicks and keys in the overlay are the overlay's: the page never hears them (its own bubbling listeners).
  for (const type of ['click', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'keydown', 'keyup', 'keypress', 'input', 'wheel']) host.addEventListener(type, (e) => e.stopPropagation())
  ;(document.documentElement ?? document).appendChild(host)
}

function removeLayer(): void {
  closeBubble()
  host?.remove()
  host = null
  shadow = null
  layer = null
}

/** Main turned edit mode on, off, or to notes. */
export function setEditState(next: PageEditState | null): void {
  state = next
  const was = mode
  mode = next?.mode ?? 'off'
  if (mode === 'off') {
    finishEditing(false)
    removeLayer()
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    return
  }
  if (was !== mode) {
    finishEditing(false)
    closeBubble()
    // A field of the app's that had focus would still take typing, which the app then never hears of.
    if (was === 'off' && document.activeElement instanceof HTMLElement && document.activeElement !== host) document.activeElement.blur()
  }
  if (document.readyState === 'loading') return void document.addEventListener('DOMContentLoaded', () => setEditState(state), { once: true })
  ensureLayer()
  drawSoon()
}

function drawSoon(): void {
  if (frame || mode === 'off') return
  frame = requestAnimationFrame(() => {
    frame = 0
    draw()
    // While edit mode is on the outlines follow the page (scrolling, layout, animation).
    if (mode !== 'off') drawSoon()
  })
}

const boxes = new Map<Element, HTMLDivElement>()
const pins = new Map<number, HTMLDivElement>()

function draw(): void {
  if (!layer) return
  const seen = new Set<Element>()
  if (mode === 'edit') {
    for (const el of document.querySelectorAll(`[${ATTR}]`)) {
      const field = fieldsById.get(el.getAttribute(ATTR) ?? '')
      if (!field || field.type === 'color') continue
      const r = el.getBoundingClientRect()
      if (r.width === 0 && r.height === 0) continue
      seen.add(el)
      let box = boxes.get(el)
      if (!box) {
        box = document.createElement('div')
        box.className = 'box'
        const label = document.createElement('span')
        label.className = 'box__label'
        label.textContent = field.name
        box.append(label)
        layer.append(box)
        boxes.set(el, box)
      }
      const pad = 3
      box.style.cssText = `left:${r.left - pad}px;top:${r.top - pad}px;width:${r.width + pad * 2}px;height:${r.height + pad * 2}px`
      if (el === hovered || el === editing?.el) box.setAttribute('data-hover', '')
      else box.removeAttribute('data-hover')
    }
  }
  for (const [el, box] of boxes) {
    if (seen.has(el)) continue
    box.remove()
    boxes.delete(el)
  }
  // Notes sit where they were placed on the page, and scroll with it.
  const notes = state?.notes ?? []
  const shown = new Set<number>()
  for (const note of notes) {
    shown.add(note.n)
    let pin = pins.get(note.n)
    if (!pin) {
      pin = document.createElement('div')
      pin.className = 'pin'
      pin.textContent = String(note.n)
      pin.addEventListener('click', (e) => {
        if (!e.isTrusted) return
        const n = Number(pin?.textContent)
        const found = state?.notes.find((x) => x.n === n)
        if (found) openNoteBubble(found.x - scrollX, found.y - scrollY, found)
      })
      layer.append(pin)
      pins.set(note.n, pin)
    }
    pin.dataset.state = note.state
    pin.style.left = `${note.x - scrollX}px`
    pin.style.top = `${note.y - scrollY}px`
  }
  for (const [n, pin] of pins) {
    if (shown.has(n)) continue
    pin.remove()
    pins.delete(n)
  }
}

// What happens on the page while edit mode is on: the overlay acts, the app hears nothing (editModeHandling).
const inEditedText = (target: EventTarget | null): boolean => Boolean(editing && target instanceof Node && editing.el.contains(target))
for (const type of EDIT_MODE_CLICKS) {
  window.addEventListener(
    type,
    (e) => {
      const what = editModeHandling({ type, trusted: e.isTrusted, onLayer: e.target === host, inEditedText: inEditedText(e.target) }, mode)
      if (!what.stop) return
      e.stopImmediatePropagation()
      if (!what.prevent) return
      e.preventDefault()
      const target = e.target instanceof Element ? e.target : null
      if (type === 'click' && target) void onPageClick(e as MouseEvent, target)
    },
    true,
  )
}
for (const type of EDIT_MODE_KEYS) {
  window.addEventListener(
    type,
    (e) => {
      if (mode === 'off' || !e.isTrusted) return
      const key = type === 'keydown' ? (e as KeyboardEvent) : null
      if (editing && inEditedText(e.target)) {
        e.stopImmediatePropagation()
        if (key?.key === 'Escape') {
          key.preventDefault()
          finishEditing(false)
        } else if (key?.key === 'Enter' && (editing.field.type !== 'longText' || key.metaKey || key.ctrlKey)) {
          key.preventDefault()
          finishEditing(true)
        }
        return
      }
      // Escape closes a bubble, then leaves the mode (the bar's Done does too).
      if (key?.key === 'Escape' && !editing) {
        if (bubble) closeBubble()
        else void ipcRenderer.invoke(PACK_IPC.edit, { kind: 'exit' }).catch(() => undefined)
      }
      // Typing in Atelier's bubble reaches it; any other key the app doesn't hear (a game's arrows don't move it).
      if (editModeHandling({ type, trusted: true, onLayer: e.target === host, inEditedText: false }, mode).stop) e.stopImmediatePropagation()
    },
    true,
  )
}
for (const type of EDIT_MODE_MOVES) {
  window.addEventListener(
    type,
    (e) => {
      if (type === 'pointermove' && mode === 'edit') {
        const t = e.target instanceof Element ? e.target.closest(`[${ATTR}]`) : null
        hovered = t && fieldsById.has(t.getAttribute(ATTR) ?? '') ? t : null
      }
      // The page still scrolls and selects; the app's own hover, drag and wheel handlers don't run.
      if (editModeHandling({ type, trusted: e.isTrusted, onLayer: e.target === host, inEditedText: inEditedText(e.target) }, mode).stop) e.stopImmediatePropagation()
    },
    { capture: true, passive: true },
  )
}

async function onPageClick(e: MouseEvent, target: Element): Promise<void> {
  if (bubble) return closeBubble()
  if (mode === 'note') {
    const desc = describe(target)
    openNoteBubble(e.clientX, e.clientY, { n: 0, text: '', x: e.clientX + scrollX, y: e.clientY + scrollY, element: desc.element, path: desc.path, state: 'open' })
    return
  }
  const el = target.closest(`[${ATTR}]`)
  const field = el ? fieldsById.get(el.getAttribute(ATTR) ?? '') : undefined
  if (!el || !field) return openCodeBubble(e.clientX, e.clientY, target)
  const inline = (field.type === 'text' || field.type === 'longText' || field.type === 'number') && !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)
  if (inline) return startEditing(el as HTMLElement, field)
  if (field.type === 'image') return void send({ kind: 'image', fieldId: field.id })
  void send({ kind: 'panel', fieldId: field.id })
}

function startEditing(el: HTMLElement, field: PackContentField): void {
  finishEditing(true)
  editing = { el, field, before: el.textContent ?? '' }
  el.setAttribute('contenteditable', 'plaintext-only')
  el.focus({ preventScroll: true })
  const range = document.createRange()
  range.selectNodeContents(el)
  const selection = getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
  el.addEventListener('blur', onEditBlur, { once: true })
  drawSoon()
}

function onEditBlur(): void {
  finishEditing(true)
}

function finishEditing(save: boolean): void {
  const at = editing
  if (!at) return
  editing = null
  at.el.removeEventListener('blur', onEditBlur)
  at.el.removeAttribute('contenteditable')
  const raw = at.el.innerText ?? ''
  let value: string | number | null = at.field.type === 'longText' ? raw.replace(/\r\n?/g, '\n').replace(/\n+$/, '') : raw.replace(/\s+/g, ' ').trim()
  if (at.field.type === 'number') value = value === '' || !Number.isFinite(Number(value)) ? null : Number(value)
  const unchanged = value === null || String(value) === at.before
  if (!save || unchanged) {
    at.el.textContent = at.before
    return
  }
  void send({ kind: 'set', fieldId: at.field.id, value }).then((ok) => {
    // Refused (too long, out of range): the page shows what it had.
    if (!ok && at.el.isConnected) at.el.textContent = at.before
  })
}

async function send(message: Record<string, unknown>): Promise<boolean> {
  try {
    const reply = (await ipcRenderer.invoke(PACK_IPC.edit, message)) as { ok: boolean; error?: string } | undefined
    if (reply && !reply.ok && reply.error) report(reply.error)
    return reply?.ok === true
  } catch {
    return false
  }
}

/** The element a spot is on, in words a companion can find in the code: its tag, id, classes and text, and a CSS path. */
export function describe(el: Element): { element: string; path: string } {
  const one = (e: Element): string => {
    const id = e.id && /^[A-Za-z][\w-]*$/.test(e.id) ? `#${e.id}` : ''
    const classes = [...e.classList]
      .filter((c) => /^[A-Za-z_-][\w-]*$/.test(c))
      .slice(0, 2)
      .map((c) => `.${c}`)
      .join('')
    return `${e.tagName.toLowerCase()}${id}${classes}`
  }
  const words = ((el as HTMLElement).innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)
  const parts: string[] = []
  let at: Element | null = el
  while (at && at !== document.documentElement && parts.length < 5) {
    let part = one(at)
    const parent: Element | null = at.parentElement
    if (parent && !at.id) {
      const same = [...parent.children].filter((c) => c.tagName === (at as Element).tagName)
      if (same.length > 1) part += `:nth-of-type(${same.indexOf(at) + 1})`
    }
    parts.unshift(part)
    if (at.id) break
    at = parent
  }
  return { element: words ? `${one(el)} “${words}”` : one(el), path: parts.join(' > ') }
}

function place(x: number, y: number): string {
  const left = Math.max(8, Math.min(x + 12, innerWidth - 288))
  const top = Math.max(8, Math.min(y + 12, innerHeight - 190))
  return `left:${left}px;top:${top}px`
}

function closeBubble(): void {
  bubble?.remove()
  bubble = null
}

function makeBubble(x: number, y: number): HTMLDivElement {
  closeBubble()
  ensureLayer()
  const b = document.createElement('div')
  b.className = 'bubble'
  b.style.cssText = place(x, y)
  layer?.append(b)
  bubble = b
  return b
}

function button(text: string, primary: boolean, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.textContent = text
  if (primary) b.className = 'primary'
  b.addEventListener('click', (e) => {
    if (e.isTrusted) onClick()
  })
  return b
}

function openCodeBubble(x: number, y: number, target: Element): void {
  if (!state) return
  const b = makeBubble(x, y)
  const p = document.createElement('p')
  p.textContent = state.labels.code
  b.append(p)
  if (!state.canAsk) return
  const area = document.createElement('textarea')
  area.placeholder = state.labels.askPlaceholder
  area.maxLength = 2000
  const status = document.createElement('p')
  status.className = 'muted'
  // The key below runs the same action: a click from script isn't trusted, and the overlay's buttons only take trusted ones.
  const run = (): void => {
    if (ask.disabled) return
    const r = target.getBoundingClientRect()
    const desc = describe(target)
    ask.disabled = true
    void send({ kind: 'ask', text: area.value.trim(), rect: { x: r.left, y: r.top, width: r.width, height: r.height }, element: desc.element, path: desc.path }).then((ok) => {
      status.textContent = ok ? (state?.labels.asked ?? '') : (state?.labels.failed ?? '')
      if (ok) setTimeout(() => bubble === b && closeBubble(), 1400)
      else ask.disabled = false
    })
  }
  const ask = button(state.labels.ask, true, run)
  const row = document.createElement('div')
  row.className = 'row'
  row.append(ask)
  b.append(area, row, status)
  area.focus()
  area.addEventListener('keydown', (e) => {
    if (e.isTrusted && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      run()
    }
  })
}

function openNoteBubble(x: number, y: number, note: PackNote): void {
  if (!state) return
  const b = makeBubble(x, y)
  if (note.state !== 'open') {
    const p = document.createElement('p')
    p.className = 'muted'
    p.textContent = note.state === 'done' ? state.labels.done : state.labels.sent
    b.append(p)
  }
  const area = document.createElement('textarea')
  area.placeholder = state.labels.notePlaceholder
  area.maxLength = 2000
  area.value = note.text
  area.readOnly = note.state !== 'open'
  // Enter runs the same action: a click from script isn't trusted, and the overlay's buttons only take trusted ones.
  const saveNote = (): void => {
    const text = area.value.trim()
    closeBubble()
    if (!text) return
    void send({ kind: 'note', note: { n: note.n, text, x: Math.round(note.x), y: Math.round(note.y), element: note.element, path: note.path } })
  }
  const save = button(state.labels.noteSave, true, saveNote)
  const row = document.createElement('div')
  row.className = 'row'
  if (note.n > 0)
    row.append(
      button(state.labels.noteDelete, false, () => {
        closeBubble()
        void send({ kind: 'removeNote', n: note.n })
      }),
    )
  if (note.state === 'open') row.append(save)
  b.append(area, row)
  if (note.state === 'open') area.focus()
  area.addEventListener('keydown', (e) => {
    if (e.isTrusted && e.key === 'Enter' && (e.metaKey || e.ctrlKey || !e.shiftKey) && note.state === 'open') {
      e.preventDefault()
      saveNote()
    }
  })
}
