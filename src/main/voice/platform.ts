/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { desktopCapturer, screen, systemPreferences, type NativeImage, type WebContents } from 'electron'
import { z } from 'zod'
import { IMAGE_ATTACHMENT_BASE64_MAX } from '@shared/chats'
import type { CaptureMasker } from '../features/personalRuntime'
import { errorMessage, log } from '../log'
import { isTextInput, type FieldIdentity } from './router'

// The Electron side of a voice turn: reading the focused field, typing into
// it, and the screenshot. Tab captures always go through the CaptureMasker,
// so guarded fields are painted over before an image leaves main; when the
// masker is missing there is no image at all (never unmasked).

/** The longest edge of an attached screenshot, in pixels. */
export const SHOT_MAX_EDGE = 1568
const THUMB_WIDTH = 240
const FOCUS_TIMEOUT_MS = 800

export interface Shot {
  /** base64 JPEG for the chat attachment. */
  data: string
  /** A small JPEG data URL for the launcher's chip. */
  thumbnail: string
}

export type ShotResult = { ok: true; shot: Shot } | { ok: false; reason: 'screen-missing' | 'no-screenshot' }

/** How much text around the caret the focus read returns. */
const CARET_CONTEXT = 200

const focusSchema = z
  .object({
    editable: z.boolean(),
    rich: z.boolean(),
    value: z.string().max(20_000),
    attrs: z
      .object({
        tag: z.enum(['input', 'select', 'textarea']),
        type: z.string().max(40),
        autocomplete: z.string().max(200),
        name: z.string().max(200),
        id: z.string().max(200),
        placeholder: z.string().max(200),
        label: z.string().max(200),
        inputMode: z.string().max(40),
        maxLength: z.number().int().nullable(),
      })
      .nullable(),
    // MV-15: the text around the caret, so dictation fits in (spacing, capitals); null when the field can't say.
    before: z.string().max(CARET_CONTEXT).nullable().optional(),
    after: z.string().max(CARET_CONTEXT).nullable().optional(),
    // MV-15: the field's whole length (value stops at 20,000), so a rewrite never replaces more than it saw.
    length: z.number().int().nonnegative().optional(),
    // Where the element sits in the page, so a slow rewrite can tell the field still has focus.
    path: z.string().max(400).optional(),
  })
  .nullable()

// Runs in the focused frame. It only reads the focused element (through open
// shadow roots); main validates what comes back and classifies it itself.
const FOCUS_SCRIPT = `(() => {
  let el = document.activeElement
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement
  if (!el || el === document.body || el === document.documentElement) return null
  const tag = el.tagName.toLowerCase()
  const field = tag === 'input' || tag === 'textarea' || tag === 'select'
  if (!field && !el.isContentEditable) return { editable: false, rich: false, value: '', attrs: null }
  const cut = (s, n) => String(s || '').trim().slice(0, n)
  const label = (el.labels && el.labels[0] && el.labels[0].textContent) || el.getAttribute('aria-label') || ''
  const attrs = field ? {
    tag,
    type: cut(el.getAttribute('type') || (tag === 'input' ? 'text' : ''), 40).toLowerCase(),
    autocomplete: cut(el.getAttribute('autocomplete'), 200),
    name: cut(el.getAttribute('name'), 200),
    id: cut(el.id, 200),
    placeholder: cut(el.getAttribute('placeholder'), 200),
    label: cut(label, 200),
    inputMode: cut(el.getAttribute('inputmode'), 40),
    maxLength: el.maxLength > 0 ? el.maxLength : null,
  } : null
  const locked = Boolean(el.disabled || el.readOnly) || tag === 'select'
  // The text around the caret (or the selection, which the dictation replaces).
  let before = null
  let after = null
  try {
    if (field && typeof el.selectionStart === 'number') {
      const v = String(el.value || '')
      before = v.slice(Math.max(0, el.selectionStart - 200), el.selectionStart)
      after = v.slice(el.selectionEnd, el.selectionEnd + 200)
    } else if (!field) {
      const sel = el.ownerDocument.getSelection()
      if (sel && sel.rangeCount && el.contains(sel.anchorNode)) {
        const range = sel.getRangeAt(0)
        const head = el.ownerDocument.createRange()
        head.selectNodeContents(el)
        head.setEnd(range.startContainer, range.startOffset)
        const tail = el.ownerDocument.createRange()
        tail.selectNodeContents(el)
        tail.setStart(range.endContainer, range.endOffset)
        before = head.toString().slice(-200)
        after = tail.toString().slice(0, 200)
      }
    }
  } catch (e) {
    before = null
    after = null
  }
  const text = String(field ? el.value || '' : el.innerText || '')
  // Child positions up to the document, through open shadow roots: the same field reads the same path.
  const steps = []
  for (let node = el; node && steps.length < 64; ) {
    const parent = node.parentNode
    if (!parent) break
    steps.push(Array.prototype.indexOf.call(parent.children || [], node))
    node = parent.host || (parent.nodeType === 9 ? null : parent)
  }
  return { editable: !locked, rich: !field, value: text.slice(0, 20000), attrs, before, after, length: text.length, path: steps.join('/').slice(0, 400) }
})()`

export interface FocusRead extends FieldIdentity {
  /** The field's current text, for the optional rewrite. */
  value: string
  /** MV-15: the text before and after the caret (or the selection), or null when the field can't say. */
  before: string | null
  after: string | null
  /** The field's whole length, which `value` may stop short of. */
  length: number
}

/** What has focus in `wc` (its focused frame, cross-origin frames included). Null when nothing editable, or on any failure. */
export async function readFocus(wc: WebContents): Promise<FocusRead | null> {
  if (wc.isDestroyed()) return null
  const frame = wc.focusedFrame ?? wc.mainFrame
  try {
    const raw = await Promise.race([
      frame.executeJavaScript(FOCUS_SCRIPT),
      new Promise((resolve) => setTimeout(() => resolve(null), FOCUS_TIMEOUT_MS)),
    ])
    const parsed = focusSchema.safeParse(raw)
    if (!parsed.success || !parsed.data) return null
    const { editable, rich, value, attrs } = parsed.data
    return {
      editable: editable && (rich || (attrs !== null && isTextInput(attrs))),
      rich,
      value,
      attrs,
      before: parsed.data.before ?? null,
      after: parsed.data.after ?? null,
      length: Math.max(value.length, parsed.data.length ?? 0),
      path: parsed.data.path ?? null,
    }
  } catch (err) {
    log.debug('voice', 'focus read failed', { error: errorMessage(err) })
    return null
  }
}

// ── MV-16, MV-17: names on the page, and corrections after a dictation ──

/** Voice's own isolated world: the page can't see or change these scripts. */
const VOICE_WORLD = 1109
const NAMES_TIMEOUT_MS = 400
/** Names the page offers the clean-up, most frequent first. */
export const PAGE_NAMES_MAX = 300

// The page's text, up to 200 KB: words written with a capital in the middle
// of a sentence or in a short label (Anna, Kubernetes, McAllister), or with a
// capital inside (GitHub, iPhone). Form fields and editors are skipped, so
// what you are typing never counts.
const NAMES_SCRIPT = `(() => {
  const body = document.body
  if (!body) return []
  const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'TEMPLATE', 'SVG', 'CODE', 'PRE'])
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement
      if (!parent || skip.has(parent.tagName) || parent.isContentEditable) return NodeFilter.FILTER_REJECT
      return NodeFilter.FILTER_ACCEPT
    },
  })
  const counts = new Map()
  const word = /[\\p{L}][\\p{L}'’-]*/gu
  let budget = 200000
  for (let node = walker.nextNode(); node && budget > 0; node = walker.nextNode()) {
    const text = node.nodeValue || ''
    budget -= text.length
    for (const m of text.matchAll(word)) {
      const w = m[0]
      if (w.length < 3 || w.length > 30) continue
      const inner = /^\\p{Ll}+\\p{Lu}/u.test(w) || /^\\p{Lu}\\p{Ll}+\\p{Lu}/u.test(w)
      if (!inner) {
        if (!/^\\p{Lu}\\p{Ll}/u.test(w)) continue
        // A sentence's first word is no name, except in a short label (a list of people, a heading).
        const lead = text.slice(0, m.index)
        if (lead.trim() === '' ? text.trim().length > 60 : /[.!?:…]\\s*$/.test(lead)) continue
      }
      counts.set(w, (counts.get(w) || 0) + 1)
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, ${PAGE_NAMES_MAX}).map((e) => e[0])
})()`

const namesSchema = z.array(z.string().min(1).max(30)).max(PAGE_NAMES_MAX)

/** `p`, or null once `ms` have passed; the timer goes either way. */
function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms)
  })
  return Promise.race([p, late]).finally(() => clearTimeout(timer))
}

/** Names as the page spells them, for the clean-up (MV-16). Main frame only; [] on any failure. */
export async function readPageNames(wc: WebContents): Promise<string[]> {
  if (wc.isDestroyed()) return []
  try {
    const raw: unknown = await within(wc.executeJavaScriptInIsolatedWorld(VOICE_WORLD, [{ code: NAMES_SCRIPT }]), NAMES_TIMEOUT_MS)
    const parsed = namesSchema.safeParse(raw)
    return parsed.success ? parsed.data : []
  } catch (err) {
    log.debug('voice', 'page names skipped', { error: errorMessage(err) })
    return []
  }
}

/** How long the watch waits for a first change, for the field to go quiet after one, and in all. */
export const WATCH_MS = { first: 8000, quiet: 4000, max: 45_000 } as const

// Waits on the focused field after a dictation (MV-17): until it loses focus,
// stays quiet for a while after a change, or the time is up. Resolves to the
// field's text at that moment (the last non-empty one, so sending a message,
// which empties the box, still counts what was sent), or null when nothing
// changed. Only the field the dictation went into is watched (it must hold
// what was typed), never a password field. Only events are listened to:
// nothing runs in between. Only the person's own edits count: an input event
// the page makes itself (isTrusted false) can't teach Atelier a word.
export const watchScript = (typed: string): string => `(() => {
  const typed = ${JSON.stringify(typed.slice(0, 200))}
  let el = document.activeElement
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement
  if (!el || el.tagName === 'IFRAME' || el.tagName === 'FRAME') return null
  const tag = el.tagName.toLowerCase()
  const field = tag === 'input' || tag === 'textarea'
  if (!field && !el.isContentEditable) return null
  if (tag === 'input' && String(el.type).toLowerCase() === 'password') return null
  const read = () => String(field ? el.value || '' : el.innerText || '').slice(0, 20000)
  const start = read()
  const squash = (s) => s.replace(/\\s+/g, ' ')
  if (!squash(start).includes(squash(typed).trim())) return null
  return new Promise((resolve) => {
    let last = null
    let quiet = 0
    let cap = 0
    const finish = () => {
      clearTimeout(quiet)
      clearTimeout(cap)
      el.removeEventListener('input', onInput, true)
      el.removeEventListener('blur', finish, true)
      window.removeEventListener('pagehide', finish, true)
      resolve(last === start ? null : last)
    }
    const onInput = (e) => {
      if (!e || !e.isTrusted) return
      const v = read()
      if (v.trim()) last = v
      clearTimeout(quiet)
      quiet = setTimeout(finish, ${WATCH_MS.quiet})
    }
    el.addEventListener('input', onInput, true)
    el.addEventListener('blur', finish, true)
    window.addEventListener('pagehide', finish, true)
    quiet = setTimeout(finish, ${WATCH_MS.first})
    cap = setTimeout(finish, ${WATCH_MS.max})
  })
})()`

/**
 * The focused field's text once the person is done correcting it, or null (no change, a frame, another
 * field than the one `typed` went into, a password field, a failure). Main frame only.
 */
export async function watchField(wc: WebContents, typed: string): Promise<string | null> {
  if (wc.isDestroyed()) return null
  // A field inside a frame is out of reach of the isolated world.
  if (wc.focusedFrame && wc.focusedFrame !== wc.mainFrame) return null
  try {
    const raw: unknown = await within(wc.executeJavaScriptInIsolatedWorld(VOICE_WORLD, [{ code: watchScript(typed) }]), WATCH_MS.max + 2000)
    return typeof raw === 'string' ? raw.slice(0, 20_000) : null
  } catch (err) {
    log.debug('voice', 'correction watch ended', { error: errorMessage(err) })
    return null
  }
}

/** Types `text` at the caret of the focused field. */
export async function insertText(wc: WebContents, text: string): Promise<void> {
  if (wc.isDestroyed()) throw new Error('The page closed.')
  await wc.insertText(text)
}

/** Replaces the focused field's whole text (the rewrite). */
export async function replaceFieldText(wc: WebContents, text: string): Promise<void> {
  if (wc.isDestroyed()) throw new Error('The page closed.')
  wc.selectAll()
  await wc.insertText(text)
}

function toShot(image: NativeImage): Shot | null {
  if (image.isEmpty()) return null
  const size = image.getSize()
  const scale = Math.min(1, SHOT_MAX_EDGE / Math.max(size.width, size.height, 1))
  const sized = scale < 1 ? image.resize({ width: Math.round(size.width * scale), height: Math.round(size.height * scale), quality: 'good' }) : image
  let data = sized.toJPEG(80).toString('base64')
  if (data.length > IMAGE_ATTACHMENT_BASE64_MAX) data = sized.toJPEG(55).toString('base64')
  if (data.length > IMAGE_ATTACHMENT_BASE64_MAX) return null
  const thumb = sized.resize({ width: THUMB_WIDTH, quality: 'good' })
  return { data, thumbnail: `data:image/jpeg;base64,${thumb.toJPEG(70).toString('base64')}` }
}

/** The active tab, masked. Without the real masker there is no image. */
export async function captureTab(masker: CaptureMasker, tabId: string): Promise<ShotResult> {
  try {
    const image = await masker.capture(tabId, { maxEdge: SHOT_MAX_EDGE })
    const shot = toShot(image)
    return shot ? { ok: true, shot } : { ok: false, reason: 'no-screenshot' }
  } catch (err) {
    log.warn('voice', 'tab screenshot skipped', { error: errorMessage(err) })
    return { ok: false, reason: 'no-screenshot' }
  }
}

/** Screen Recording permission, as macOS reports it (never prompts). */
export function screenAllowed(): boolean {
  if (process.platform !== 'darwin') return true
  try {
    return systemPreferences.getMediaAccessStatus('screen') === 'granted'
  } catch {
    return false
  }
}

/**
 * One display, through desktopCapturer, when Screen Recording is granted.
 * `keepOut` (FloatManager.keepOutOf) keeps Atelier's floats out of it: content
 * protection on macOS and Windows, hiding them for the capture on Linux.
 * Smoke never captures the real screen.
 */
export async function captureScreen(
  point: 'cursor' | { x: number; y: number; width: number; height: number },
  smoke: boolean,
  keepOut: <T>(capture: () => Promise<T>) => Promise<T> = (capture) => capture(),
): Promise<ShotResult> {
  if (smoke || !screenAllowed()) return { ok: false, reason: 'screen-missing' }
  try {
    const display = point === 'cursor' ? screen.getDisplayNearestPoint(screen.getCursorScreenPoint()) : screen.getDisplayMatching(point)
    const { width, height } = display.size
    const scale = Math.min(display.scaleFactor, SHOT_MAX_EDGE / Math.max(width, height, 1))
    const sources = await keepOut(() => desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(width * scale), height: Math.round(height * scale) } }))
    const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0]
    const shot = source ? toShot(source.thumbnail) : null
    return shot ? { ok: true, shot } : { ok: false, reason: 'no-screenshot' }
  } catch (err) {
    log.warn('voice', 'screen screenshot skipped', { error: errorMessage(err) })
    return { ok: false, reason: 'no-screenshot' }
  }
}
