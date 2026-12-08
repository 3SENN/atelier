/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Content fields (docs/studio.md › Edit mode and notes): what a person may
// change in an app without code: its words, pictures, colours, switches and
// lists. The author's defaults sit in the manifest; the person's values are
// kept per install, outside the pack; Atelier fills the page's
// data-atelier-content elements and CSS variables with them, and the app reads
// them with atelier.content. This module holds what main, the pages' preload
// and the chrome share: the shapes, and what a value may be.

export const PACK_CONTENT_TYPES = ['text', 'longText', 'number', 'switch', 'choice', 'color', 'image', 'link', 'list'] as const
export type PackContentType = (typeof PACK_CONTENT_TYPES)[number]

/** A field's id: a lowercase letter, then lowercase letters, digits and dashes (it names a CSS variable, --content-<id>). */
export const PACK_CONTENT_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/

export const PACK_CONTENT_LIMITS = {
  /** Fields one app may have. */
  fields: 40,
  nameChars: 80,
  descriptionChars: 300,
  textChars: 500,
  longTextChars: 10_000,
  options: 30,
  optionChars: 80,
  listItems: 100,
  itemChars: 1_000,
  linkChars: 2_048,
  /** A picture the person picks. */
  imageBytes: 10 * 1024 * 1024,
  /** Notes waiting to be sent, per draft. */
  notes: 30,
  noteChars: 2_000,
} as const

/** What a field holds: text, a number, on or off, a #rrggbb colour, a picture's path, or a list of text. */
export type PackContentValue = string | number | boolean | string[]

/** One thing a person may change, as the manifest lists it under an app. */
export interface PackContentField {
  id: string
  name: string
  description?: string
  type: PackContentType
  default: PackContentValue
  /** `choice`: the options, as shown. */
  options?: string[]
  /** `number`: the range and step. */
  min?: number
  max?: number
  step?: number
}

/** Where a picture the person picked is kept and served, inside the pack's own origin: `<this>/<app>/<file>`. */
export const PACK_CONTENT_DIR = '__atelier/content'

/** The picture types a person may pick, by extension. */
export const PACK_CONTENT_IMAGE_TYPES: Readonly<Record<string, string>> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.svg': 'image/svg+xml' }

const SAFE_LINK = /^(https?:\/\/|mailto:|tel:)/i

/**
 * Why a value can't fill a field, or null when it can. Pictures are paths:
 * one of the person's (under PACK_CONTENT_DIR) or a file of the app (checked
 * against the pack's files by whoever has them); '' is no picture.
 */
export function contentValueProblem(field: PackContentField, value: unknown): string | null {
  switch (field.type) {
    case 'text':
    case 'longText': {
      const max = field.type === 'text' ? PACK_CONTENT_LIMITS.textChars : PACK_CONTENT_LIMITS.longTextChars
      if (typeof value !== 'string') return 'is text'
      return value.length > max ? `is at most ${max} characters` : null
    }
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'is a number'
      if (field.min !== undefined && value < field.min) return `is at least ${field.min}`
      if (field.max !== undefined && value > field.max) return `is at most ${field.max}`
      return null
    }
    case 'switch':
      return typeof value === 'boolean' ? null : 'is true or false'
    case 'choice':
      return typeof value === 'string' && (field.options ?? []).includes(value) ? null : `is one of ${(field.options ?? []).join(', ')}`
    case 'color':
      return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? null : 'is a #rrggbb colour'
    case 'image':
      if (typeof value !== 'string') return 'is a picture’s path'
      if (value === '') return null
      return contentPathProblem(value)
    case 'link':
      if (typeof value !== 'string') return 'is an address'
      if (value.length > PACK_CONTENT_LIMITS.linkChars) return `is at most ${PACK_CONTENT_LIMITS.linkChars} characters`
      if (value === '' || SAFE_LINK.test(value)) return null
      // A path in the app, such as help.html or #rules; never a script.
      return /^[a-z][a-z0-9+.-]*:/i.test(value) ? 'is an https, http, mailto or tel address, or a path in the app' : null
    case 'list':
      if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) return 'is a list of text'
      if (value.length > PACK_CONTENT_LIMITS.listItems) return `has at most ${PACK_CONTENT_LIMITS.listItems} items`
      return value.some((v) => (v as string).length > PACK_CONTENT_LIMITS.itemChars) ? `has items of at most ${PACK_CONTENT_LIMITS.itemChars} characters` : null
  }
}

/** Why a picture's path can't be one, or null: relative, no `..`, no backslash. */
function contentPathProblem(path: string): string | null {
  if (path.length > 300 || path.startsWith('/') || path.includes('\\') || path.split('/').some((p) => p === '..' || p === '.' || p === '')) return 'is a path in the app, such as img/hero.png'
  const ext = /\.[a-z0-9]+$/i.exec(path)?.[0]?.toLowerCase() ?? ''
  return PACK_CONTENT_IMAGE_TYPES[ext] ? null : 'is a .png, .jpg, .gif, .webp, .avif or .svg picture'
}

/** A value read from somewhere else (a stored file, a form), fitted to its field when it can be: a #rgb colour widened, text numbers parsed. Null when it can't fill the field. */
export function fitContentValue(field: PackContentField, value: unknown): PackContentValue | null {
  let v = value
  if (field.type === 'color' && typeof v === 'string' && /^#[0-9a-f]{3}$/i.test(v)) v = `#${[...v.slice(1)].map((c) => c + c).join('')}`
  if (field.type === 'color' && typeof v === 'string') v = v.toLowerCase()
  if (field.type === 'number' && typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) v = Number(v)
  return contentValueProblem(field, v) === null ? (v as PackContentValue) : null
}

/** Whether a picture's path is one the person picked (kept by Atelier), not a file of the app. */
export function isOwnContentPath(path: string): boolean {
  return path.startsWith(`${PACK_CONTENT_DIR}/`)
}

/** An app's content as a page gets it: each field's value, pictures as addresses inside the pack's origin. */
export type PackContentValues = Record<string, PackContentValue>

/** A field and what fills it now, for the Content sheet and the Studio's Content section. */
export interface PackContentFieldState {
  field: PackContentField
  value: PackContentValue
  /** The person's value differs from the author's. */
  changed: boolean
  /** A picture, small, for the sheet (a data URL), or null. */
  preview: string | null
}

/** One app's fields, for the chrome. */
export interface PackContentApp {
  appId: string
  name: string
  fields: PackContentFieldState[]
}

/** A pack's content: its draft's defaults (`draft`), or the person's values over its installed version's. */
export interface PackContentView {
  packId: string
  name: string
  draft: boolean
  apps: PackContentApp[]
  /** The companion who builds (Send to …, Ask …). */
  companion: string
  /** Whether "Ask …" and notes can go to a companion. */
  canAsk: boolean
}

/** What edit mode is doing on an app's page. */
export type PackEditMode = 'off' | 'edit' | 'note'

/** A note the person left on a running draft for its companion. */
export interface PackNote {
  n: number
  text: string
  /** Where on the page, in CSS pixels of the page when it was placed. */
  x: number
  y: number
  /** The element it points at: a short description and a CSS path. */
  element: string
  path: string
  /** Typed, sent with the others, or done (the companion's change landed). */
  state: 'open' | 'sent' | 'done'
}

/** The app event the chrome gets: a pack's content or notes changed, or the page asked for the Content sheet. */
export type PackContentEvent =
  | { type: 'packContent'; packId: string }
  | { type: 'packContentOpen'; packId: string; draft: boolean; appId: string; fieldId: string | null }

/** What the chrome may ask about content and edit mode. */
export interface PackContentServices {
  packContent: {
    view(packId: string, draft: boolean): PackContentView
    /** Sets a field: the person's value (installed), or the draft's default (one change in its history). */
    set(packId: string, draft: boolean, appId: string, fieldId: string, value: PackContentValue): PackContentView
    /** Back to the author's value (installed only); null resets every field of the app. */
    reset(packId: string, draft: boolean, appId: string, fieldId: string | null): PackContentView
    /** Picks a picture for an image field; the view, or null when cancelled. */
    pickImage(packId: string, draft: boolean, appId: string, fieldId: string): Promise<PackContentView | null>
    /** Turns edit mode on an app's tab to a mode (off ends it); the tab in front when tabId is null. */
    setMode(tabId: string | null, mode: PackEditMode): PackEditMode
    /** Opens a pack's app in front and turns edit mode on (the Studio's and the pack page's Edit). */
    edit(packId: string, draft: boolean, mode: Exclude<PackEditMode, 'off'>): void
    /** A draft's notes. */
    notes(packId: string): PackNote[]
    removeNote(packId: string, n: number): PackNote[]
    /** Sends the open notes to the draft's chat, each with a picture of where it is; how many went. */
    sendNotes(packId: string): Promise<number>
    /** Takes away sent and done notes. */
    clearNotes(packId: string): PackNote[]
    /** The Content sheet (from the edit bar): opens it over the app's tab. */
    openSheet(packId: string, draft: boolean, appId: string, fieldId: string | null): void
  }
}
