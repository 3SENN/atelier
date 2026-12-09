/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// What edit mode does with the person's own events on an app's page (docs/studio.md
// › Edit mode): while it is on, the app hears none of them. Clicks act on Atelier's
// layer instead (their default is prevented too); keys, moves and the wheel are
// only kept from the app's listeners, so the page still scrolls and focus still
// moves. The text being edited keeps its caret and selection, and Atelier's own
// layer (its closed root) gets its events. No DOM here, so it is unit-tested.
import type { PackEditMode } from '@shared/packContent'

export const EDIT_MODE_CLICKS = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'touchstart', 'touchend', 'submit'] as const
export const EDIT_MODE_KEYS = ['keydown', 'keyup', 'keypress', 'beforeinput', 'input'] as const
export const EDIT_MODE_MOVES = ['pointermove', 'mousemove', 'pointerover', 'pointerout', 'mouseover', 'mouseout', 'pointerenter', 'pointerleave', 'mouseenter', 'mouseleave', 'wheel', 'touchmove', 'pointercancel', 'touchcancel'] as const

const CLICKS = new Set<string>(EDIT_MODE_CLICKS)
const KEPT = new Set<string>([...EDIT_MODE_KEYS, ...EDIT_MODE_MOVES])

export interface EditModeEvent {
  type: string
  /** A real event of the person's (never one the page made up). */
  trusted: boolean
  /** On Atelier's own layer (a bubble, a pin). */
  onLayer: boolean
  /** Inside the text being edited in place. */
  inEditedText: boolean
}

/** `stop`: the app's listeners don't hear it; `prevent`: its default (a link followed, a button pressed) doesn't happen. */
export function editModeHandling(e: EditModeEvent, mode: PackEditMode): { stop: boolean; prevent: boolean } {
  if (mode === 'off' || !e.trusted || e.onLayer) return { stop: false, prevent: false }
  if (!CLICKS.has(e.type) && !KEPT.has(e.type)) return { stop: false, prevent: false }
  if (e.inEditedText) return { stop: true, prevent: false }
  return { stop: true, prevent: CLICKS.has(e.type) }
}
