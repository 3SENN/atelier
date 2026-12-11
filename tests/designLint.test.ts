/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest'
import {
  DESIGN_FINDINGS_MAX,
  contrastRatio,
  designFindingLine,
  designFindingsOut,
  designSnapshotScript,
  glows,
  gradientKind,
  lintAppDesign,
  lintAppSource,
  lintRenderedPage,
  mergeDesignFindings,
  type DesignFinding,
  type DesignSnapshot,
  type Rgba,
} from '../src/shared/appDesign'

// The design check (docs/apps.md › Atelier UI): rules over a rendered page's
// snapshot (what collectDesignSnapshot reads in the page) and over an app's
// own source. The in-page part is tested as data here; it runs in Chromium.

const INK: Rgba = [20, 20, 20, 1]
const PAPER: Rgba = [255, 255, 255, 1]

const snap = (over: Partial<DesignSnapshot> = {}): DesignSnapshot => ({
  viewport: [1280, 720],
  pageWidth: 1280,
  sticksOut: null,
  content: [0, 1280],
  nav: false,
  sections: 1,
  texts: [{ where: 'p "Hello"', size: 14, weight: 400, fg: INK, bg: PAPER }],
  svgs: [],
  buttons: [],
  cut: [],
  natives: [],
  unnamed: [],
  labels: [],
  scrollers: [],
  tight: [],
  styles: [],
  focusLost: [],
  classes: [],
  ...over,
})

const style = (over: Partial<DesignSnapshot['styles'][number]> = {}): DesignSnapshot['styles'][number] => ({ where: 'div.box', kit: false, data: false, w: 300, h: 200, transitionAll: false, image: '', size: 'auto', clip: '', shadow: '', textShadow: '', backdrop: '', stripe: false, ...over })

const rules = (found: DesignFinding[]): string[] => found.map((f) => f.rule)

describe('the design check on a rendered page', () => {
  it('finds nothing in a calm page', () => {
    expect(lintRenderedPage({ light: snap() }, { kitIcons: true, react: true })).toEqual([])
  })

  it('flags text under 4.5:1, or 3:1 when large, in light and in dark, worst first', () => {
    const grey: Rgba = [150, 150, 150, 1]
    const light = snap({ texts: [{ where: 'p.meta "2 days ago"', size: 13, weight: 400, fg: grey, bg: PAPER }, { where: 'h1 "Habits"', size: 28, weight: 600, fg: grey, bg: PAPER }] })
    const dark = snap({ texts: [{ where: 'span.ax-badge "Due"', size: 12, weight: 500, fg: [90, 90, 90, 1], bg: [30, 30, 30, 1] }] })
    const [found] = lintRenderedPage({ light, dark })
    expect(found).toMatchObject({ rule: 'contrast', what: expect.stringMatching(/^2 pieces of text/) })
    // The 28 px heading passes at 3:1; the badge in dark is the worst.
    expect(found?.where).toBe('span.ax-badge "Due", 2.4:1 in dark; p.meta "2 days ago", 3.0:1')
    // Text over a picture or gradient (bg null) and see-through text are skipped.
    expect(lintRenderedPage({ light: snap({ texts: [{ where: 'p', size: 14, weight: 400, fg: grey, bg: null }, { where: 'p', size: 14, weight: 400, fg: [0, 0, 0, 0], bg: PAPER }] }) })).toEqual([])
  })

  it('flags text under 12 px', () => {
    const found = lintRenderedPage({ light: snap({ texts: [{ where: 'span "Thu"', size: 11, weight: 400, fg: INK, bg: PAPER }, { where: 'span "ok"', size: 12, weight: 400, fg: INK, bg: PAPER }] }) })
    expect(found).toEqual([expect.objectContaining({ rule: 'small-text', where: 'span "Thu", 11 px' })])
  })

  it('flags one narrow column in a wide window, only with navigation or several sections', () => {
    const narrow = { content: [280, 1000] as [number, number] }
    expect(rules(lintRenderedPage({ light: snap({ ...narrow, sections: 3 }) }))).toEqual(['narrow'])
    expect(rules(lintRenderedPage({ light: snap({ ...narrow, nav: true }) }))).toEqual(['narrow'])
    // A small tool with one section, a wide layout, or a window under 1100 px is fine.
    expect(lintRenderedPage({ light: snap({ ...narrow, sections: 1 }) })).toEqual([])
    expect(lintRenderedPage({ light: snap({ content: [0, 1256], nav: true, sections: 5 }) })).toEqual([])
    expect(lintRenderedPage({ light: snap({ viewport: [1000, 700], content: [140, 860], nav: true }) })).toEqual([])
  })

  it('flags icons drawn by hand when the kit’s icons are there to use', () => {
    const svgs = [
      { where: 'button "Add habit"', lucide: false, sprite: false, shapes: 1, library: false },
      { where: 'svg.lucide', lucide: true, sprite: false, shapes: 2, library: false },
      { where: 'svg.ax-icon', lucide: false, sprite: true, shapes: 0, library: false },
      { where: 'svg.recharts-surface', lucide: false, sprite: false, shapes: 1, library: true },
    ]
    expect(lintRenderedPage({ light: snap({ svgs }) }, { kitIcons: true })).toEqual([expect.objectContaining({ rule: 'icons', where: 'button "Add habit"' })])
    // build_app's single file has no kit icons: drawing one is fine there.
    expect(lintRenderedPage({ light: snap({ svgs }) }, { kitIcons: false })).toEqual([])
  })

  it('flags three primary buttons at once', () => {
    const b = (n: number, primary: boolean): DesignSnapshot['buttons'][number] => ({ where: `button "B${n}"`, primary })
    expect(lintRenderedPage({ light: snap({ buttons: [b(1, true), b(2, true), b(3, false)] }) })).toEqual([])
    expect(lintRenderedPage({ light: snap({ buttons: [b(1, true), b(2, true), b(3, true)] }) })).toEqual([expect.objectContaining({ rule: 'primary', what: '3 primary buttons show at once' })])
  })

  it('flags text cut off only when there is room beside it', () => {
    expect(lintRenderedPage({ light: snap({ cut: [{ where: 'span.t', hidden: 160, room: 4 }] }) })).toEqual([])
    expect(lintRenderedPage({ light: snap({ cut: [{ where: 'span.t', hidden: 160, room: 300 }] }) })).toEqual([expect.objectContaining({ rule: 'cut-off', where: 'span.t, 160 px hidden, 300 px free' })])
  })

  it('flags unstyled native controls, and controls without a name', () => {
    const found = lintRenderedPage({
      light: snap({
        natives: [
          { where: 'input', type: 'checkbox', styled: false },
          { where: 'input.ax-switch', type: 'checkbox', styled: true },
          { where: 'input', type: 'range', styled: false },
        ],
        unnamed: [
          { where: 'input "no label"', kind: 'field' },
          { where: 'button', kind: 'button' },
          { where: 'button.close', kind: 'button' },
        ],
      }),
    })
    expect(found[0]).toMatchObject({ rule: 'native-controls', what: '2 native controls are unstyled (checkbox, range)' })
    expect(found[1]).toMatchObject({ rule: 'unlabelled', what: 'A form control has no label, and 2 buttons have no name' })
  })

  it('flags authored styles, never the kit’s own, and gradients only where they decorate', () => {
    const found = lintRenderedPage({
      light: snap({
        labels: [{ where: 'h1 "💸 Tips"', text: '💸 Tips' }],
        styles: [
          style({ where: 'section.card', transitionAll: true, shadow: 'rgba(167, 139, 250, 0.6) 0px 0px 30px 0px', backdrop: 'blur(12px)', stripe: true }),
          style({ where: 'button.ax-btn', kit: true, transitionAll: true, backdrop: 'blur(4px)' }),
          style({ where: 'body', image: 'linear-gradient(135deg, rgb(102, 126, 234) 0%, rgb(118, 75, 162) 100%)' }),
          style({ where: 'div.grid', image: 'linear-gradient(to right, rgb(221, 221, 221) 1px, rgba(0, 0, 0, 0) 1px)', size: '20px 20px' }),
          style({ where: 'div.cell', data: true, image: 'linear-gradient(rgb(0, 0, 255), rgb(255, 0, 0))' }),
          style({ where: 'div.scale', h: 8, image: 'linear-gradient(90deg, rgb(0, 0, 255), rgb(255, 0, 0))' }),
          style({ where: 'p.grad', image: 'linear-gradient(90deg, rgb(255, 0, 255), rgb(0, 255, 255))', clip: 'text' }),
        ],
        focusLost: ['button.icon'],
      }),
    })
    expect(rules(found)).toEqual(['emoji', 'transition', 'gradient-text', 'gradient', 'glow', 'glass', 'stripe', 'focus'])
    expect(found.find((f) => f.rule === 'gradient')?.where).toBe('body')
    expect(found.find((f) => f.rule === 'transition')?.where).toBe('section.card')
  })

  it('says when the page scrolls sideways at a phone’s width', () => {
    const phone = snap({ viewport: [390, 844], pageWidth: 716, sticksOut: 'div.row "A long title"' })
    expect(lintRenderedPage({ light: snap(), phone })).toEqual([expect.objectContaining({ rule: 'phone-width', where: 'div.row "A long title"', what: expect.stringContaining('716 px wide') })])
    expect(lintRenderedPage({ light: snap(), phone: snap({ viewport: [390, 844], pageWidth: 390 }) })).toEqual([])
  })

  it('says when a table is cut off on a phone inside its own sideways-scrolling box', () => {
    const scrollers = [{ where: 'table.w-full "Client Status Due"', hidden: 214 }]
    const found = lintRenderedPage({ light: snap(), phone: snap({ viewport: [390, 844], pageWidth: 390, scrollers }) })
    expect(found).toEqual([expect.objectContaining({ rule: 'phone-table', what: expect.stringContaining('390 px'), where: 'table.w-full "Client Status Due", 214 px out of sight' })])
    expect(found[0]?.fix).toMatch(/Stack each row.*hidden @2xl:table-cell/)
    // A wide window scrolling a table is the window's business; only the phone counts.
    expect(lintRenderedPage({ light: snap({ scrollers }) })).toEqual([])
  })

  it('flags cards in a grid too narrow for their titles or figures, in the window and on a phone, once each', () => {
    const light = snap({ tight: [{ where: 'div.font-display "€12,480.00"', w: 164, over: true }] })
    const phone = snap({ viewport: [390, 844], pageWidth: 390, tight: [{ where: 'div.font-display "€12,480.00"', w: 150, over: true }, { where: 'h2 "Overdue invoices"', w: 171, over: false }] })
    const [found] = lintRenderedPage({ light, phone })
    expect(found).toMatchObject({ rule: 'tight-cards', where: 'div.font-display "€12,480.00", runs out of a 164 px card; h2 "Overdue invoices", wraps in a 171 px card at 390 px' })
    expect(found?.fix).toMatch(/fewer columns.*container queries/)
    expect(lintRenderedPage({ light: snap(), phone: snap({ viewport: [390, 844], pageWidth: 390 }) })).toEqual([])
  })

  it('hints at the theme’s names for Tailwind’s default palette, in React or Tailwind apps only', () => {
    const classes = ['bg-blue-500', 'hover:text-gray-600', 'bg-primary', 'text-muted-foreground', 'border-[#ff0066]', 'bg-emerald-500/20', 'grid-cols-2']
    const [hint] = lintRenderedPage({ light: snap({ classes }) }, { react: true })
    expect(hint).toMatchObject({ rule: 'palette', hint: true, what: expect.stringContaining('bg-blue-500, hover:text-gray-600, border-[#ff0066], bg-emerald-500/20') })
    expect(hint?.fix).toMatch(/bg-primary.*text-muted-foreground/)
    expect(lintRenderedPage({ light: snap({ classes }) }, {})).toEqual([])
  })
})

describe('the design check’s measures', () => {
  it('computes WCAG contrast, laying see-through text over its background', () => {
    expect(contrastRatio([0, 0, 0, 1], PAPER)).toBeCloseTo(21, 0)
    expect(contrastRatio(PAPER, PAPER)).toBeCloseTo(1, 5)
    expect(contrastRatio([0, 0, 0, 0.5], PAPER)).toBeLessThan(contrastRatio([0, 0, 0, 1], PAPER))
  })

  it('tells decorative gradients from patterns', () => {
    expect(gradientKind('none')).toBe('none')
    expect(gradientKind('linear-gradient(135deg, #667eea 0%, #764ba2 100%)')).toBe('decor')
    expect(gradientKind('repeating-linear-gradient(45deg, red 0 4px, blue 4px 8px)')).toBe('pattern')
    expect(gradientKind('linear-gradient(to right, rgb(0, 0, 0) 1px, rgba(0, 0, 0, 0) 1px)')).toBe('pattern')
    expect(gradientKind('linear-gradient(red, blue)', '20px 20px')).toBe('pattern')
    expect(gradientKind('linear-gradient(red, blue)', '100% 100%')).toBe('decor')
  })

  it('tells a glow from a focus ring and a soft shadow', () => {
    expect(glows('rgba(167, 139, 250, 0.6) 0px 0px 30px 0px')).toBe(true)
    expect(glows('rgba(0, 0, 0, 0.1) 0px 0px 24px 0px')).toBe(false)
    expect(glows('rgba(80, 120, 255, 0.5) 0px 0px 0px 3px')).toBe(false)
    expect(glows('rgba(0, 0, 0, 0.08) 0px 1px 2px 0px, rgba(0, 200, 255, 0.7) 0px 0px 20px 2px')).toBe(true)
    expect(glows('rgba(0, 200, 255, 0.7) 0px 0px 20px 2px inset')).toBe(false)
  })

  it('reads the page with a script that parses', () => {
    expect(() => new Function(designSnapshotScript())).not.toThrow()
  })
})

describe('the design check on an app’s own source', () => {
  const page = (body: string, head = ''): string => `<!doctype html><html><head><title>T</title>${head}</head><body>${body}</body></html>`

  it('leaves an app its own font and its small capitals', () => {
    const html = page('<main class="ax-app"><p class="eyebrow">New</p></main>', '<style>body { font-family: "Fraunces", serif } .eyebrow { text-transform: uppercase; color: var(--text-secondary) }</style>')
    expect(lintAppSource({ pages: [{ path: 'app/index.html', html }], styles: [] })).toEqual([])
  })

  it('asks for Atelier UI only on a static page that uses none of it', () => {
    const plain = page('<main><h1>Hi</h1><p>One</p><p>Two</p><p>Three</p></main>')
    expect(rules(lintAppSource({ pages: [{ path: 'app/index.html', html: plain }], styles: [] }))).toEqual(['kit'])
    // Drawn by its scripts, or built on Tailwind: nothing to see in the HTML.
    const mount = page('<div id="root"></div><script type="module" src="./main.js"></script>')
    expect(lintAppSource({ pages: [{ path: 'app/index.html', html: mount }], styles: [] })).toEqual([])
    expect(lintAppSource({ pages: [{ path: 'app/index.html', html: plain }], styles: [{ path: 'app/src/app.css', css: '@import "tailwindcss";' }] })).toEqual([])
    expect(lintAppSource({ pages: [{ path: 'app/index.html', html: plain }], styles: [] }, { react: true })).toEqual([])
  })

  it('counts colours in the app’s own CSS files, not its tokens, and says where', () => {
    const css = '@import "tailwindcss";\n@theme { --color-brand: #0a7; --color-ink: oklch(0.2 0 0); }\n.a { color: #111; background: #fafafa; border-color: rgb(0 0 0 / 10%); outline-color: hsl(0 0% 50%) }'
    const [found] = lintAppSource({ pages: [], styles: [{ path: 'app/src/app.css', css }] })
    expect(found).toMatchObject({ rule: 'colours', what: '4 colours are written out in its CSS', where: 'app/src/app.css: 4' })
  })

  it('leaves gradients that draw charts, gridlines or scales, and flags gradient text', () => {
    const css = `.chart-bg { background: linear-gradient(#fff, #eee) }
.lines { background-image: linear-gradient(to right, var(--border-subtle) 1px, transparent 1px); background-size: 24px 24px }
.stripes { background: repeating-linear-gradient(45deg, var(--bg-muted) 0 4px, transparent 4px 8px) }
.title { background: linear-gradient(90deg, var(--brand), var(--tone-pink)); -webkit-background-clip: text; color: transparent }`
    expect(rules(lintAppSource({ pages: [], styles: [{ path: 'app/style.css', css }] }))).toEqual(['gradient-text'])
    const hero = lintAppSource({ pages: [], styles: [{ path: 'app/style.css', css: '.hero { background: linear-gradient(135deg, var(--brand), var(--tone-violet)) }' }] })
    expect(hero).toEqual([expect.objectContaining({ rule: 'gradient', where: 'app/style.css .hero' })])
  })

  it('keeps the one-page check build_app uses, as lines', () => {
    const lines = lintAppDesign(page('<h1>💸 Tips</h1><input id="x">', '<style>.c { transition: all .2s; box-shadow: 0 0 30px rgba(167,139,250,.6) }</style>'))
    expect(lines.join('\n')).toMatch(/transition: all/)
    expect(lines.join('\n')).toMatch(/emoji/)
    expect(lines.join('\n')).toMatch(/glowing/)
    expect(lines.join('\n')).toMatch(/A form control has no label/)
    expect(lines.every((l) => !/own font|all caps/.test(l))).toBe(true)
  })
})

describe('putting findings together', () => {
  const f = (rule: string, hint = false): DesignFinding => ({ rule, what: rule, where: '', fix: 'fix', ...(hint ? { hint: true as const } : {}) })

  it('reports each rule once (the rendered page first), problems before hints, capped', () => {
    const rendered = [f('palette', true), f('contrast'), { ...f('unlabelled'), where: 'input "Email"' }]
    const source = [f('unlabelled'), f('colours')]
    expect(mergeDesignFindings(rendered, source).map((x) => `${x.rule}${x.where ? `@${x.where}` : ''}`)).toEqual(['contrast', 'unlabelled@input "Email"', 'colours', 'palette'])
    expect(mergeDesignFindings(Array.from({ length: 20 }, (_, i) => f(`r${i}`)))).toHaveLength(DESIGN_FINDINGS_MAX)
  })

  it('gives the model what, where and the fix, and leaves out an empty where', () => {
    expect(designFindingsOut([f('a', true), { ...f('b'), where: 'p.x' }])).toEqual([
      { what: 'a', fix: 'fix', hint: true },
      { what: 'b', where: 'p.x', fix: 'fix' },
    ])
    expect(designFindingLine({ ...f('b'), where: 'p.x' })).toBe('b (p.x): fix')
  })
})

describe('the design check’s words in every language', () => {
  it('lists every rule it reports, and each has its words in English and Dutch', async () => {
    const { readFileSync } = await import('node:fs')
    const { DESIGN_RULES } = await import('../src/shared/appDesign')
    const { EN } = await import('@shared/i18n/en')
    const { NL } = await import('@shared/i18n/nl')
    const source = readFileSync(new URL('../src/shared/appDesign.ts', import.meta.url), 'utf8')
    const reported = [...new Set([...source.matchAll(/rule: '([a-z-]+)'/g)].map((m) => m[1] as string))].sort()
    expect([...DESIGN_RULES].sort()).toEqual(reported)
    for (const rule of DESIGN_RULES) {
      for (const key of [`studio.design.${rule}`, `studio.design.${rule}.fix`]) {
        expect((EN as Record<string, string>)[key], key).toBeTruthy()
        expect((NL as Record<string, string>)[key], key).toBeTruthy()
      }
    }
  })
})
