/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { BRAND_NAME } from '@shared/branding'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { APP_DESIGN_NOTES, PACK_DESIGN_NOTES, contrastRatio, lintAppDesign, type Rgba } from '../src/shared/appDesign'
import { appUiStyle, withAppUi } from '../src/main/apps/ui'
import { serveApp } from '../src/main/apps/protocol'
import { starterFiles } from '../src/main/packs/starters'

const UI = readFileSync('src/kit/ui.css', 'utf8')
const BROWSER = readFileSync('src/renderer/src/styles.css', 'utf8')

/** The custom properties declared in the first `:root {` block after `from`, values with whitespace collapsed. */
function rootTokens(css: string, from = 0): Map<string, string> {
  const start = css.indexOf(':root {', from)
  let depth = 0
  let end = start
  for (let i = css.indexOf('{', start); i < css.length; i++) {
    if (css[i] === '{') depth++
    else if (css[i] === '}' && --depth === 0) {
      end = i
      break
    }
  }
  const body = css.slice(start, end).replace(/\/\*[\s\S]*?\*\//g, '')
  return new Map([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.replace(/\s+/g, ' ').trim()]))
}

/**
 * Tokens an app's page sets apart from the chrome's, on purpose: text and lines
 * that must read on an app's cards (contrast fixes the chrome doesn't need).
 */
const APP_ONLY = new Set(['--bg-muted', '--text-tertiary', '--border-subtle', '--border-default', '--status-success', '--status-needs-input', '--status-error', '--status-working', '--positive'])

describe(`${BRAND_NAME} UI for apps (APP-UI)`, () => {
  it('carries the browser’s own token values', () => {
    const app = rootTokens(UI, UI.indexOf('@layer atelier.tokens {'))
    const browser = rootTokens(BROWSER)
    let shared = 0
    for (const [name, value] of app) {
      const theirs = browser.get(name)
      // Profile colours are the chrome's own; apps take their defaults.
      if (theirs === undefined || theirs.includes('var(--profile') || APP_ONLY.has(name)) continue
      expect(value, name).toBe(theirs)
      shared++
    }
    expect(shared).toBeGreaterThan(75)
  })

  it('sets apart only the listed app-only tokens, and they do differ', () => {
    const app = rootTokens(UI, UI.indexOf('@layer atelier.tokens {'))
    const browser = rootTokens(BROWSER)
    for (const name of APP_ONLY) {
      expect(browser.has(name), `${name} is the chrome's too`).toBe(true)
      expect(app.get(name), name).not.toBe(browser.get(name))
    }
  })

  it('has the tokens apps and the Tailwind theme build on', () => {
    const app = rootTokens(UI, UI.indexOf('@layer atelier.tokens {'))
    const names = ['--brand', '--brand-ink', '--brand-soft', '--font-body', '--font-display', '--text-3xl', '--text-4xl', '--weight-medium', '--weight-semibold', '--dur-enter', '--dur-menu', '--dur-dialog', '--press-scale']
    for (const tone of ['green', 'blue', 'amber', 'red', 'violet', 'teal', 'pink', 'gray']) names.push(`--tone-${tone}`, `--tone-${tone}-soft`)
    for (let i = 1; i <= 5; i++) names.push(`--chart-${i}`)
    for (const name of names) expect(app.has(name), name).toBe(true)
    // Nothing changes until an app picks its own colour and faces.
    expect(app.get('--brand')).toBe('var(--text-primary)')
    expect(app.get('--font-body')).toBe('var(--font)')
    expect(app.get('--font-display')).toBe('var(--font-body)')
    expect(UI).toMatch(/:root\[data-density='comfortable'\] \{[^}]*--text-ui: 15px/)
    for (const name of ['ax-enter', 'ax-pop', 'ax-rise', 'ax-shimmer', 'ax-spin']) expect(UI).toContain(`@keyframes ${name} {`)
  })

  it('has state colours that read as text on the page, a card and their own soft fill, in light and dark', () => {
    const app = rootTokens(UI, UI.indexOf('@layer atelier.tokens {'))
    const pair = (name: string): [Rgba, Rgba] => {
      const m = /^light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\)$/i.exec(app.get(name) ?? '')
      expect(m, name).toBeTruthy()
      const rgb = (hex: string): Rgba => [Number.parseInt(hex.slice(1, 3), 16), Number.parseInt(hex.slice(3, 5), 16), Number.parseInt(hex.slice(5, 7), 16), 1]
      return [rgb(m![1]!), rgb(m![2]!)]
    }
    for (const state of ['--status-working', '--status-needs-input', '--status-error', '--status-success']) {
      const text = pair(state)
      for (const ground of ['--bg-raised', '--bg-card', '--bg-subtle', `${state}-soft`]) {
        const under = pair(ground)
        for (const mode of [0, 1] as const) expect(contrastRatio(text[mode], under[mode]), `${state} on ${ground} in ${mode ? 'dark' : 'light'}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('keeps motion under 400 ms and stills it with reduced motion', () => {
    const app = rootTokens(UI, UI.indexOf('@layer atelier.tokens {'))
    for (const [name, value] of app) if (/^(--dur|--motion)-/.test(name) && /ms$/.test(value)) expect(parseInt(value), name).toBeLessThanOrEqual(400)
    const reduced = UI.slice(UI.indexOf('@media (prefers-reduced-motion: reduce)'))
    for (const name of ['--dur-enter', '--dur-menu', '--dur-dialog']) expect(reduced).toMatch(new RegExp(`${name}: 0ms`))
  })

  it('fixes the kit’s old slips', () => {
    // An empty state's icon size doesn't reach the icons in its buttons.
    expect(UI).not.toMatch(/\.ax-empty \.ax-icon\s*\{/)
    expect(UI).toMatch(/\.ax-empty > \.ax-icon\s*\{/)
    // The select's chevron takes the theme's colour, not a fixed one in a data: URL.
    const at = UI.lastIndexOf('\n  .ax-select {', UI.indexOf('--ax-chevron'))
    const select = UI.slice(at, UI.indexOf('\n  }', at))
    expect(select).not.toMatch(/url\(/)
    expect(select).toContain('var(--text-tertiary)')
    // Buttons say they can be pressed; checkboxes and disclosures are drawn in the kit's style.
    expect(UI).toMatch(/button,\n\s*summary,[^{]*\{\n\s*cursor: pointer;/)
    expect(UI).toMatch(/input\[type='checkbox'\]:not\(\.ax-switch, \[role='switch'\]\)/)
    expect(UI).toMatch(/details > summary::before \{/)
  })

  it('has a mobile drawer, focus rings and both densities for the new components', () => {
    expect(UI).toMatch(/@media \(max-width: 759\.98px\) \{\n\s*\.ax-shell,/)
    expect(UI).toMatch(/\.ax-shell\[data-nav-open\] > \.ax-sidebar/)
    for (const c of ['ax-shell', 'ax-sidebar', 'ax-topbar', 'ax-main', 'ax-page', 'ax-nav__item', 'ax-nav__count', 'ax-page-header', 'ax-breadcrumb', 'ax-tabs', 'ax-tabs--line', 'ax-count', 'ax-stat', 'ax-stats', 'ax-delta--up', 'ax-card__header', 'ax-card__footer', 'ax-card--flush', 'ax-table__sort', 'ax-table-wrap', 'ax-pagination', 'ax-menu', 'ax-popover', 'ax-tooltip', 'ax-sheet', 'ax-toast', 'ax-toaster', 'ax-skeleton', 'ax-spinner', 'ax-avatar', 'ax-chip', 'ax-filter-bar', 'ax-search', 'ax-checkbox', 'ax-radio', 'ax-switch', 'ax-range', 'ax-accordion', 'ax-dropzone', 'ax-empty__icon', 'ax-empty--framed', 'ax-tile', 'ax-dot', 'ax-chart', 'ax-sparkline'])
      expect(UI, c).toMatch(new RegExp(`\\.${c.replace(/[-_]/g, (x) => `\\${x}`)}\\b`))
    // Popovers sit under their button by CSS anchor positioning.
    expect(UI).toMatch(/\.ax-menu,\n\s*\.ax-popover \{[^}]*position-area: block-end span-inline-end;/)
    // Components draw from the type and control scale, so comfortable density reaches them.
    expect(UI).toMatch(/\.ax-nav__item \{[^}]*height: var\(--control-md\);/)
  })

  it('puts everything in cascade layers, so the app’s own CSS wins', () => {
    const outside = UI.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@layer [\w., ]+;/, '')
    let depth = 0
    for (const m of outside.matchAll(/@layer [\w.]+ \{|\{|\}/g)) {
      if (m[0] === '}') depth--
      else if (m[0].startsWith('@layer')) depth++
      else {
        expect(depth, `a rule outside a layer near "${outside.slice(Math.max(0, (m.index ?? 0) - 40), m.index).trim()}"`).toBeGreaterThan(0)
        depth++
      }
    }
  })

  it('has every component the design notes name', () => {
    const named = new Set([...`${APP_DESIGN_NOTES}\n${PACK_DESIGN_NOTES}`.matchAll(/\.(ax-[a-z-]+(?:__[a-z]+)?)/g)].map((m) => m[1]!))
    const skill = readFileSync('src/main/skills/builtin/app-design/SKILL.md', 'utf8')
    for (const m of skill.matchAll(/class="([^"]+)"/g)) for (const c of m[1]!.split(/\s+/)) if (c.startsWith('ax-')) named.add(c)
    expect(named.size).toBeGreaterThan(25)
    for (const c of named) expect(UI, c).toMatch(new RegExp(`\\.${c.replace(/[-_]/g, (x) => `\\${x}`)}\\b`))
  })

  it('goes first in the app’s head, making one when there is none', () => {
    const style = '<style data-atelier-ui>x</style>'
    expect(withAppUi('<!doctype html><html><head><title>A</title></head><body></body></html>', style)).toBe(`<!doctype html><html><head>${style}<title>A</title></head><body></body></html>`)
    expect(withAppUi('<!doctype html><html lang="en"><body><header>h</header></body></html>', style)).toBe(`<!doctype html><html lang="en"><head>${style}</head><body><header>h</header></body></html>`)
    expect(withAppUi('<!DOCTYPE html><p>hi</p>', style)).toBe(`<!DOCTYPE html>${style}<p>hi</p>`)
    expect(withAppUi('<p>hi</p>', style)).toBe(`${style}<p>hi</p>`)
    expect(withAppUi('<p>hi</p>', '')).toBe('<p>hi</p>')
  })

  it('brings the companion’s accent in its token layer', () => {
    expect(appUiStyle(null, '#ff8a5c')).toBe('')
    const styled = appUiStyle(':root{}', '#ff8a5c')
    expect(styled).toMatch(/^<style data-atelier-ui>/)
    expect(styled).toMatch(/@layer atelier\.tokens \{ :root \{ --companion-accent-light: #[0-9a-f]{6};.*--companion-accent-dark: #[0-9a-f]{6};/)
    expect(appUiStyle(':root{}', 'red;}</style><script>')).not.toContain('<script>')
    expect(appUiStyle(':root{}', null)).not.toContain('--companion-accent')
  })

  it('is served in every app page', async () => {
    const store = { html: () => '<!doctype html><html><head><title>T</title></head><body></body></html>' }
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e'
    const res = serveApp(store, id, `atelier-app://${id}/`, () => '<style data-atelier-ui></style>')
    expect(await res.text()).toContain('<head><style data-atelier-ui></style><title>T</title>')
  })
})

const CLEAN = `<!doctype html><html><head><title>Tips</title><style>
.total { color: var(--text-primary); }
</style></head><body><main class="ax-app"><h1 class="ax-title">Tip splitter</h1>
<label class="ax-label" for="t">Total</label><input class="ax-input" id="t" inputmode="decimal">
<label class="ax-check"><input type="checkbox" role="switch" class="ax-switch"> Round up</label>
<button class="ax-btn ax-btn--icon" aria-label="Reset"><svg class="ax-icon"></svg></button>
<input type="hidden" name="x"><p>© 2026</p></main></body></html>`

const SLOP = `<!doctype html><html><head><title>✨ Tips</title><style>
@import url(https://fonts.googleapis.com/css2?family=Poppins);
body { font-family: 'Poppins', sans-serif; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: #fff; }
.card { background: rgba(255,255,255,0.1); backdrop-filter: blur(12px); border-left: 4px solid #a78bfa; box-shadow: 0 0 30px rgba(167,139,250,.6); transition: all .3s; }
.eyebrow { text-transform: uppercase; letter-spacing: .1em; color: #c4b5fd; }
button:focus { outline: none; }
</style></head><body><h1>💸 Tip Splitter</h1><input id="total" placeholder="Total"><select><option>15%</option></select></body></html>`

describe('the design check', () => {
  it(`passes an app built with ${BRAND_NAME} UI`, () => {
    expect(lintAppDesign(CLEAN)).toEqual([])
  })

  it('names the generic look, at most eight problems', () => {
    const found = lintAppDesign(SLOP)
    expect(found.length).toBe(8)
    const text = found.join('\n')
    for (const bit of [`${BRAND_NAME} UI`, 'colours are written out', 'gradients', 'frosted glass', 'glowing', 'emoji', 'stripe', 'focus outline']) expect(text).toContain(bit)
    // An app may use its own font, and small capitals for an eyebrow label are fine.
    expect(text).not.toContain('own font')
    expect(text).not.toContain('all caps')
  })

  it('reports the rest once the first problems are fixed', () => {
    const fewer = SLOP.replace(/linear-gradient\([^)]*\)/, 'var(--bg-page)').replace('backdrop-filter: blur(12px);', '').replace('box-shadow: 0 0 30px rgba(167,139,250,.6);', '').replace('💸 ', '').replace('✨ ', '')
    const text = lintAppDesign(fewer).join('\n')
    for (const bit of ['focus outline', 'transition: all', '2 form controls have no label']) expect(text).toContain(bit)
  })

  it('counts colours, not the app’s own tokens', () => {
    const tokens = '<style>:root { --ink: #111; --paper: #fafafa; --line: rgb(0 0 0 / 10%); --x: #222; } .a { color: var(--ink); }</style><div class="ax-app"></div>'
    expect(lintAppDesign(tokens)).toEqual([])
  })
})

describe('starters', () => {
  it('are scripts that parse', () => {
    const dir = mkdtempSync(join(tmpdir(), 'atelier-starters-'))
    for (const starter of ['kit-app', 'game-3d', 'game-2d', 'story', 'sorter'] as const) {
      const file = join(dir, `${starter}.mjs`)
      writeFileSync(file, starterFiles(starter, { id: 'x.y', name: 'Test', description: 'A test.' }).get('app/main.js')!)
      const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
      expect(check.status, `${starter}: ${check.stderr}`).toBe(0)
    }
  })

  it(`link ${BRAND_NAME} UI first and write no colours of their own`, () => {
    for (const starter of ['kit-app', 'game-3d', 'game-2d', 'story', 'sorter'] as const) {
      const files = starterFiles(starter, { id: 'x.y', name: 'Test', description: 'A test.' })
      const page = files.get('app/index.html')!.toString()
      expect(page.indexOf('/__atelier/kit/1/atelier-kit/ui.css')).toBeGreaterThan(-1)
      expect(page.indexOf('/__atelier/kit/1/atelier-kit/ui.css')).toBeLessThan(page.indexOf('./style.css'))
      expect(files.get('app/style.css')!.toString(), starter).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i)
      const code = files.get('app/main.js')!.toString()
      // A 3D scene keeps its own light and world colours; the interface takes Atelier UI's.
      if (starter !== 'game-3d') expect(code, starter).not.toMatch(/#[0-9a-f]{6}\b|0x[0-9a-f]{6}\b/i)
      expect(code, starter).not.toMatch(/6b5bff|f7f5ff|15131f/i)
    }
  })
})
