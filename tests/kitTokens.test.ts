/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Atelier UI's colours read on an app's surfaces in both modes (src/kit/ui.css):
// text at 4.5:1 (WCAG AA for 12 px), lines and quiet fills that show on a card.

const UI = readFileSync('src/kit/ui.css', 'utf8')

/** The first :root block of the token layer: name → [light, dark] for light-dark() hex pairs. */
function pairs(): Map<string, [string, string]> {
  const from = UI.indexOf('@layer atelier.tokens {')
  const start = UI.indexOf(':root {', from)
  const body = UI.slice(start, UI.indexOf('\n  }', start)).replace(/\/\*[\s\S]*?\*\//g, '')
  const out = new Map<string, [string, string]>()
  for (const m of body.matchAll(/(--[\w-]+):\s*light-dark\((#[0-9a-f]{6}),\s*(#[0-9a-f]{6})\);/gi)) out.set(m[1]!, [m[2]!, m[3]!])
  return out
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

const tokens = pairs()
const get = (name: string, mode: 0 | 1): string => {
  const pair = tokens.get(name)
  if (!pair) throw new Error(`${name} isn't a light-dark() pair`)
  return pair[mode]
}

describe('Atelier UI contrast', () => {
  it('reads hints and small labels at 4.5:1 on the page, a card and the sidebar', () => {
    for (const mode of [0, 1] as const) for (const ground of ['--bg-card', '--bg-raised', '--bg-subtle']) expect(contrast(get('--text-tertiary', mode), get(ground, mode)), `${mode ? 'dark' : 'light'} on ${ground}`).toBeGreaterThanOrEqual(4.5)
  })

  it('reads every tone as text on its own soft colour, in both modes', () => {
    for (const tone of ['green', 'blue', 'amber', 'red', 'violet', 'teal', 'pink', 'gray'])
      for (const mode of [0, 1] as const) expect(contrast(get(`--tone-${tone}`, mode), get(`--tone-${tone}-soft`, mode)), `${tone} ${mode ? 'dark' : 'light'}`).toBeGreaterThanOrEqual(4.5)
  })

  it('reads a plain badge at 4.5:1', () => {
    for (const mode of [0, 1] as const) expect(contrast(get('--text-secondary', mode), get('--bg-muted', mode))).toBeGreaterThanOrEqual(4.5)
  })

  it('reads the filled buttons’ labels and the up and down figures at 4.5:1', () => {
    // The default accent; a companion's own is kept readable on dark surfaces by src/shared/accent.ts, so ink reads on it too.
    const darkAccent = /--companion-accent-dark, (#[0-9a-f]{6})/.exec(UI)![1]!
    expect(UI).toMatch(/\.ax-btn--accent \{[^}]*color: light-dark\(var\(--accent-text\), #14120f\);/)
    expect(contrast('#14120f', darkAccent)).toBeGreaterThanOrEqual(4.5)
    expect(UI).toMatch(/--ax-danger: light-dark\(var\(--tone-red\), var\(--status-error\)\);/)
    expect(contrast('#ffffff', get('--tone-red', 0))).toBeGreaterThanOrEqual(4.5)
    expect(contrast('#14120f', get('--status-error', 1))).toBeGreaterThanOrEqual(4.5)
    for (const mode of [0, 1] as const) for (const tone of ['--tone-green', '--tone-red']) expect(contrast(get(tone, mode), get('--bg-raised', mode)), `${tone} ${mode}`).toBeGreaterThanOrEqual(4.5)
  })

  it('shows dividers and quiet fills on a dark card', () => {
    const card = get('--bg-raised', 1)
    expect(contrast(get('--border-subtle', 1), card)).toBeGreaterThanOrEqual(1.15)
    expect(contrast(get('--bg-muted', 1), card)).toBeGreaterThanOrEqual(1.15)
    // A tone's soft colour shows as a tile on a dark card too.
    for (const tone of ['green', 'blue', 'amber', 'red', 'violet', 'teal', 'pink']) expect(contrast(get(`--tone-${tone}-soft`, 1), card), tone).toBeGreaterThanOrEqual(1.2)
    // Default lines stay stronger than subtle ones.
    for (const mode of [0, 1] as const) expect(contrast(get('--border-default', mode), get('--bg-raised', mode))).toBeGreaterThan(contrast(get('--border-subtle', mode), get('--bg-raised', mode)))
  })
})
