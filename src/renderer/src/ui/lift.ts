/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The stacking level a popover or menu needs to draw above whatever holds its
 * anchor: one opened from the floating companion card, a sheet or a dialog
 * sits above that layer, not under it. Null keeps the default popover level.
 * Anything that isn't an element (a point, nothing) keeps the default too.
 */
export function liftedZIndex(anchor: unknown): number | null {
  if (typeof Element === 'undefined' || !(anchor instanceof Element)) return null
  let top = 0
  for (let el: Element | null = anchor; el; el = el.parentElement) {
    const z = Number.parseInt(getComputedStyle(el).zIndex, 10)
    if (Number.isFinite(z) && z > top) top = z
  }
  const base = Number.parseInt(getComputedStyle(document.documentElement).getPropertyValue('--z-popover'), 10)
  return top >= (Number.isFinite(base) ? base : 0) ? top + 1 : null
}
