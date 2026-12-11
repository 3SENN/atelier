/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// How an app a companion builds should look (APP-UI): the notes build_app
// carries, the build guide's design part, and the design check their results
// report. The rules are short on purpose (build_app's description carries
// them in every chat); the app-design skill and the guide's react and ui
// parts hold the detail and load on demand. Atelier serves every app with
// Atelier UI (src/kit/ui.css: the browser's tokens and ax-* components), and
// React apps get the same tokens as Tailwind theme names
// (src/kit/tailwind.css). Its ideas draw on public interface guidelines
// (credited in docs/apps.md › Atelier UI).

import { BRAND_NAME } from './branding'

/**
 * An app's brand, as one block for its CSS (app.css in a React app, its stylesheet in a kit app):
 * the colour in light then dark, the text on it, and the controls and the first chart series in it.
 * Every guide, the skill and the templates show this same block (a test checks).
 */
export const BRAND_RECIPE = `:root {
  --brand: light-dark(#0f766e, #5fb3a9);
  --brand-ink: light-dark(#ffffff, #0c2a27);
  --control-accent: var(--brand);
  --control-accent-ink: var(--brand-ink);
  --chart-1: var(--brand);
}`

/** The rules every app shares, whatever it's built with: the direction, the look, layout, states, words, motion, access and what to leave out. */
const APP_DESIGN_RULES = `- Direction: clean, clear and professional, in one of two modes. A tool for the person: ${BRAND_NAME}'s neutrals, Inter, compact, and the companion's colour only for what is selected. A product of their own (for clients or the public): one brand colour, a display and a body font from the kit fonts, comfortable density.
- Centrepiece: the one view unique to the app (a timeline, a board, a preview, a calendar) gets the most room; a stat row over a table isn't an app.
- Colour: warm neutrals carry most of the screen; the brand marks the primary action, the active nav item and progress. Statuses take green, amber and red (gray when neither); tags, categories and chart series take the other tones. Never write colours out: tokens and theme names follow light and dark.
- Shape: 12–16 px radii on cards and panels, soft shadows or a hairline border, lucide icons at 16 or 20 px, labels in sentence case (an uppercase eyebrow only over a title or a section, never on every tile), stat tiles for key figures, tabular-nums for figures that change or line up.
- Layout by kind, on a 256 px sidebar shell or a top bar: dashboard (stats, a chart, a table), list-detail (the list beside the item), tool (input beside the result), editor or canvas (the work fills the window), wizard (steps beside a summary), settings (one column of sections), reading (one 680 px column). Use the window's width; inside a pane, container queries (@container, @3xl:), not the window's breakpoints; cards stay 220 px or wider. At 390 px panes stack, the sidebar becomes a drawer, tables drop minor columns or stack their rows, and nothing scrolls sideways.
- Hierarchy: one primary action per view, named for what it does ("Add expense", not "Submit"); more space between groups than inside them; left-aligned.
- States: a skeleton while it loads; realistic sample data first (real names, amounts, dates) so every state shows, marked as sample, with a way to clear it; then a real empty state that says what to do first (with that action); errors next to their cause, saying how to fix them.
- Words: sentence case, plain verbs on buttons, numbers and dates with Intl in the person's locale (navigator.language).
- Motion: entrances of 300 ms with a 6 px rise, feedback in 150 ms or less, on opacity and transform; none under reduced motion.
- Access: real buttons and labels, a visible focus ring, targets of 24 px or more, text contrast of 4.5:1, never colour alone.
- Leave out: gradient text, glows, frosted glass, emoji as icons, purple gradient heroes, everything centred in a narrow column, cards inside cards, several primary buttons, icons drawn by hand where the kit has them, lorem ipsum.`

/** What build_app tells the model about design: Atelier puts Atelier UI in the app, the rules, and the look at the draft. */
export const APP_DESIGN_NOTES = `Design: ${BRAND_NAME} puts its own interface kit, ${BRAND_NAME} UI, first in every app it serves: the browser's tokens in light and dark, Inter and ax-* components. Build with it and add CSS only for what it lacks (read_skill "app-design" has more, with examples).
- Tokens: surfaces var(--bg-page), var(--bg-raised), var(--bg-subtle), var(--bg-muted); text var(--text-primary), var(--text-secondary), var(--text-tertiary); lines var(--border-subtle), var(--border-default); state var(--status-success), var(--status-needs-input), var(--status-error), each with -soft; tones var(--tone-green), -blue, -amber, -red, -violet, -teal, -pink, -gray, each with -soft; var(--accent) is the companion's colour; var(--brand) with var(--brand-ink) is a product's own colour (ink until set; then --control-accent: var(--brand) too). Space var(--space-1) to var(--space-12) in 4 px steps, radius var(--radius-md) and var(--radius-card), type var(--text-sm) to var(--text-2xl); <html data-density="comfortable"> for an app people outside use.
- Components: .ax-shell with .ax-sidebar, .ax-nav and .ax-main for an app with sections, or .ax-app (--wide, --full); .ax-page-header, .ax-card, .ax-stats with .ax-stat, .ax-btn (--primary for the one main action, --secondary, --ghost, --danger, --sm, --icon), .ax-field with .ax-label, .ax-input, .ax-select, .ax-textarea, .ax-hint, .ax-error; .ax-segmented, input.ax-switch, .ax-tabs, .ax-list with .ax-row, .ax-pairs, .ax-table, .ax-empty, .ax-skeleton, .ax-badge, .ax-notice, .ax-progress, dialog.ax-dialog, .ax-stack, .ax-cluster, .ax-grid, .ax-num. With no network here, draw icons inline in lucide's style (viewBox 0 0 24 24, 2 px round strokes) as svg.ax-icon.
${APP_DESIGN_RULES}
The result shows the draft in light and dark and lists design problems it found: look, fix what's off, then tell the person.`

/** The build guide's design part for pack apps (React and kit alike): the brief, where the names come from, the rules and the check. */
export const PACK_DESIGN_NOTES = `DESIGN (what good looks like; read_skill "app-design" has the long version and code to start from)
- Brief first: for anything bigger than one screen, write design.md in the pack before you build: who and the one job, the centrepiece, the mode, brand and fonts, density, layout, the screens with their states, the sample data. Tell the person the direction in two sentences, then build. Starters carry one to rewrite.
- React apps use the theme names (guide "react"); kit apps ${BRAND_NAME} UI's tokens and ax-* components (guide "ui"). Both give a brand the same block in their CSS, with <html data-density="comfortable">.
${APP_DESIGN_RULES}
- Check it: test_pack shows light, dark and a 390 px phone with design findings and how to fix each. Fix them and every compile problem before propose_pack.`

// ---- the design check ----

/** Every rule the design check reports; each has its words in every language (studio.design.<rule> and .fix). */
export const DESIGN_RULES: readonly string[] = ['kit', 'colours', 'gradient', 'gradient-text', 'glass', 'glow', 'emoji', 'stripe', 'focus', 'transition', 'unlabelled', 'contrast', 'small-text', 'narrow', 'icons', 'primary', 'cut-off', 'native-controls', 'phone-width', 'phone-table', 'tight-cards', 'palette']

/** One thing the design check found: what is off, where, and how to fix it. A hint is a nudge, not a problem. */
export interface DesignFinding {
  /** The rule; a rule found both in the rendered page and in the source is reported once. */
  rule: string
  what: string
  /** A selector with the element's text, a file, or empty for the whole app. */
  where: string
  fix: string
  hint?: true
}

/** What the design check knows about an app beyond its page. */
export interface DesignContext {
  /** Kit icons (atelier-kit/icons.js, lucide-react) are there to use, so icons drawn by hand are flagged. */
  kitIcons?: boolean
  /** A React app: Tailwind's default palette gets a hint. */
  react?: boolean
  /** Its CSS builds on Tailwind. */
  tailwind?: boolean
}

/** At most this many findings in a result, problems before hints. */
export const DESIGN_FINDINGS_MAX = 10

/** A finding as one line: what, where, then the fix. */
export function designFindingLine(f: DesignFinding): string {
  return `${f.what}${f.where ? ` (${f.where})` : ''}: ${f.fix}`
}

/** Findings from several looks (the rendered page first, then the source): each rule once, problems before hints, capped. */
export function mergeDesignFindings(...lists: ReadonlyArray<readonly DesignFinding[]>): DesignFinding[] {
  const seen = new Set<string>()
  const out: DesignFinding[] = []
  for (const list of lists) {
    for (const f of list) {
      if (seen.has(f.rule)) continue
      seen.add(f.rule)
      out.push(f)
    }
  }
  return [...out.filter((f) => !f.hint), ...out.filter((f) => f.hint)].slice(0, DESIGN_FINDINGS_MAX)
}

const some = (items: readonly string[], n = 3): string => `${items.slice(0, n).join('; ')}${items.length > n ? `; and ${items.length - n} more` : ''}`

// ---- in the source: the app's own pages and CSS files ----

/** An app's own files as the check reads them: its pages and its CSS, by path (never compiled output). */
export interface AppSource {
  pages: Array<{ path: string; html: string }>
  styles: Array<{ path: string; css: string }>
}

/** Whether a stylesheet builds on Tailwind (a React app's `@import "tailwindcss";`). */
export function usesTailwind(css: string): boolean {
  return /@import\s+(?:url\(\s*)?["']tailwindcss["']|@tailwind\s+(?:base|components|utilities)\b/.test(css)
}

/** The CSS a page carries itself: every <style> block and style attribute. */
function cssOf(html: string): string {
  const blocks = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1] ?? '')
  const inline = [...html.matchAll(/\sstyle\s*=\s*(["'])([\s\S]*?)\1/gi)].map((m) => `x{${m[2] ?? ''}}`)
  return [...blocks, ...inline].join('\n')
}

/** A page its scripts draw: next to nothing in its body but a mount point and a script. */
function drawnByScript(html: string): boolean {
  if (!/<script\b/i.test(html)) return false
  const body = /<body\b[^>]*>([\s\S]*?)(?:<\/body>|$)/i.exec(html)?.[1] ?? html
  const markup = body.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<!--[\s\S]*?-->/g, '')
  return (markup.match(/<[a-z][\w-]*\b/gi) ?? []).length < 4
}

/** Colours written out in declarations, leaving out custom property definitions (a token of the app's own is fine). */
function colourLiterals(css: string): number {
  const withoutTokens = css.replace(/--[\w-]+\s*:[^;}]*[;}]/g, '')
  return (withoutTokens.match(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\(/gi) ?? []).length
}

/** The rules of a stylesheet as selector and declarations (the innermost blocks, so @media rules count too). */
function rulesOf(css: string): Array<{ selector: string; body: string }> {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...plain.matchAll(/([^{}]*)\{([^{}]*)\}/g)].map((m) => ({ selector: (m[1] ?? '').trim(), body: m[2] ?? '' }))
}

/** Each gradient's arguments in a value: `linear-gradient(a, b)` → ["a, b"]. */
function gradientsIn(value: string): Array<{ repeating: boolean; args: string }> {
  const out: Array<{ repeating: boolean; args: string }> = []
  const re = /(repeating-)?(?:linear|radial|conic)-gradient\(/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(value))) {
    let depth = 1
    let i = re.lastIndex
    for (; i < value.length && depth > 0; i++) {
      if (value[i] === '(') depth++
      else if (value[i] === ')') depth--
    }
    out.push({ repeating: !!m[1], args: value.slice(re.lastIndex, i - 1) })
  }
  return out
}

/** A gradient with two stops at one place draws lines or blocks (gridlines, stripes), not a blend. */
function hardStops(args: string): boolean {
  const parts: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '(') depth++
    else if (args[i] === ')') depth--
    else if (args[i] === ',' && depth === 0) {
      parts.push(args.slice(from, i))
      from = i + 1
    }
  }
  parts.push(args.slice(from))
  const at = parts.map((p) => /(-?[\d.]+(?:px|%|rem|em))\s*$/.exec(p.replace(/\([^()]*\)/g, '').trim())?.[1] ?? null)
  return at.some((p, i) => p !== null && i > 0 && at[i - 1] === p)
}

/** How a background uses gradients: none, a pattern (gridlines, a repeating or tiled one), or a decorative blend. */
export function gradientKind(image: string, size = 'auto'): 'none' | 'pattern' | 'decor' {
  const found = gradientsIn(image)
  if (found.length === 0) return 'none'
  const tiled = !/^(?:auto(?: auto)?|cover|contain|100% 100%|100%)(?:,\s*(?:auto(?: auto)?|cover|contain|100% 100%|100%))*$/.test(size.trim() || 'auto')
  if (tiled || found.some((g) => g.repeating || hardStops(g.args))) return 'pattern'
  return 'decor'
}

/** Where charts, heat maps and pickers live: gradients there carry meaning. */
const DATA_SELECTOR = /chart|graph|grid|heat|legend|scale|swatch|picker|hue|spectrum|skeleton|shimmer|map|progress|meter/i

const NOT_LABELLED_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image'])

/** Form controls with no label: no aria-label(ledby), no title, no <label for>, and not inside a <label>. */
function unlabelledControls(html: string): number {
  const labelled = new Set([...html.matchAll(/<label\b[^>]*\bfor\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]))
  const insideLabel: Array<[number, number]> = []
  for (const m of html.matchAll(/<label\b[^>]*>[\s\S]*?<\/label>/gi)) insideLabel.push([m.index ?? 0, (m.index ?? 0) + m[0].length])
  let count = 0
  for (const m of html.matchAll(/<(input|select|textarea)\b([^>]*)>/gi)) {
    const attrs = m[2] ?? ''
    const type = /\btype\s*=\s*["']?([\w-]+)/i.exec(attrs)?.[1]?.toLowerCase() ?? 'text'
    if (m[1]?.toLowerCase() === 'input' && NOT_LABELLED_TYPES.has(type)) continue
    if (/\baria-label(?:ledby)?\s*=|\btitle\s*=/i.test(attrs)) continue
    const id = /\bid\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]
    if (id && labelled.has(id)) continue
    const at = m.index ?? 0
    if (insideLabel.some(([from, to]) => at > from && at < to)) continue
    count++
  }
  return count
}

/** Emoji standing in for icons (not ©, ® or ™). */
const hasEmoji = (text: string): boolean => /\p{Extended_Pictographic}/u.test(text.replace(/[©®™]/g, ''))

/** Emoji in headings, buttons, labels or the title. */
function emojiIcons(html: string): string[] {
  return [...html.matchAll(/<(h[1-6]|button|label|title)\b[^>]*>([\s\S]*?)<\/\1>/gi)]
    .map((m) => ({ tag: (m[1] ?? '').toLowerCase(), text: (m[2] ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() }))
    .filter((s) => hasEmoji(s.text))
    .map((s) => `${s.tag} "${s.text.slice(0, 40)}"`)
}

const FIX = {
  kit: `Build with the ax-* components and the var(--…) tokens (or Tailwind on ${BRAND_NAME}'s theme) so it matches ${BRAND_NAME} in light and dark.`,
  colours: 'Use the tokens (var(--text-primary), var(--bg-raised), var(--border-default), var(--brand), the --tone-* colours) so it works in light and dark; define a colour of your own once, as a custom property.',
  gradient: `${BRAND_NAME} surfaces are flat: use a token fill. Keep a gradient only where it carries meaning (a heat map, a colour scale).`,
  gradientText: 'Give text a solid colour token (var(--text-primary), or var(--brand) for emphasis).',
  glass: 'Use var(--bg-raised) with the hairline shadow instead.',
  glow: `Drop them: depth in ${BRAND_NAME} is a hairline and a soft low shadow (var(--shadow-xs), var(--shadow-sm)).`,
  emoji: 'Use an icon (icon("name") from atelier-kit/icons.js, a lucide-react icon, or a small svg.ax-icon) or words.',
  stripe: 'Use a badge, an .ax-notice tone or plain text for state instead.',
  focus: `Keyboard users lose their place: leave the outline to ${BRAND_NAME} UI, or give a :focus-visible style (focus-visible:ring-2 in Tailwind).`,
  transition: 'Name the properties that change (background, opacity, transform).',
  unlabelled: 'Give each a visible <label for> (or aria-label for an icon-only control).',
}

/**
 * The design problems in an app's own source (its pages and CSS files), as
 * findings. Heuristic and never blocking. Compiled output (Tailwind's CSS)
 * is never read: only what the app's author wrote.
 */
export function lintAppSource(source: AppSource, ctx: DesignContext = {}): DesignFinding[] {
  const out: DesignFinding[] = []
  const inPages = source.pages.map((p) => ({ path: p.path, css: cssOf(p.html) }))
  const sheets = [...source.styles.map((s) => ({ path: s.path, css: s.css })), ...inPages]
  const allCss = sheets.map((s) => s.css).join('\n')
  const tailwind = ctx.tailwind || ctx.react || source.styles.some((s) => usesTailwind(s.css))
  const tokens = /var\(--(?:bg|text|border|space|radius|accent|status|brand|tone|font|shadow)-/.test(allCss)
  const plain = source.pages.filter((p) => !/\bax-[a-z]/.test(p.html) && !drawnByScript(p.html))
  if (!tailwind && !tokens && plain.length > 0) out.push({ rule: 'kit', what: `It doesn’t use ${BRAND_NAME} UI`, where: plain.map((p) => p.path).filter(Boolean).join(', '), fix: FIX.kit })

  const colours = sheets.map((s) => ({ path: s.path, n: colourLiterals(s.css) })).filter((s) => s.n > 0)
  const total = colours.reduce((a, s) => a + s.n, 0)
  if (total >= 4) out.push({ rule: 'colours', what: `${total} colours are written out in its CSS`, where: colours.map((s) => (s.path ? `${s.path}: ${s.n}` : '')).filter(Boolean).join(', '), fix: FIX.colours })

  const decor: string[] = []
  const gradientText: string[] = []
  for (const sheet of sheets) {
    for (const rule of rulesOf(sheet.css)) {
      const named = `${sheet.path ? `${sheet.path} ` : ''}${rule.selector}`.trim()
      if (/(?:-webkit-)?background-clip\s*:\s*text/i.test(rule.body) && /gradient\(/i.test(rule.body)) {
        gradientText.push(named)
        continue
      }
      if (DATA_SELECTOR.test(rule.selector)) continue
      const size = /background-size\s*:\s*([^;]+)/i.exec(rule.body)?.[1] ?? 'auto'
      for (const decl of rule.body.matchAll(/background(?:-image)?\s*:\s*([^;]+)/gi)) {
        if (gradientKind(decl[1] ?? '', size) === 'decor') {
          decor.push(named)
          break
        }
      }
    }
  }
  if (decor.length > 0) out.push({ rule: 'gradient', what: 'It uses gradients', where: some(decor), fix: FIX.gradient })
  if (gradientText.length > 0) out.push({ rule: 'gradient-text', what: 'It has gradient text', where: some(gradientText), fix: FIX.gradientText })
  if (/backdrop-filter\s*:\s*(?!none)/i.test(allCss)) out.push({ rule: 'glass', what: 'It uses frosted glass (backdrop-filter)', where: '', fix: FIX.glass })
  if (/box-shadow\s*:[^;}]*\b0\s+0\s+(?:[1-9]\d|[2-9])\d*px[^;}]*(?:#|rgba?\(|hsla?\(|var\(--accent)/i.test(allCss)) out.push({ rule: 'glow', what: 'It has glowing shadows', where: '', fix: FIX.glow })
  const emoji = source.pages.flatMap((p) => emojiIcons(p.html))
  if (emoji.length > 0) out.push({ rule: 'emoji', what: 'It uses emoji as icons or in headings', where: some(emoji), fix: FIX.emoji })
  if (/border-left\s*:\s*(?:[3-9]|\d{2,})px\s+solid/i.test(allCss)) out.push({ rule: 'stripe', what: 'It puts a coloured stripe along a box’s edge', where: '', fix: FIX.stripe })
  if (/outline\s*:\s*(?:none|0)\b/i.test(allCss) && !/:focus-visible/i.test(allCss)) out.push({ rule: 'focus', what: 'It removes the focus outline without a :focus-visible style', where: '', fix: FIX.focus })
  if (/transition\s*:\s*all\b/i.test(allCss)) out.push({ rule: 'transition', what: 'It uses transition: all', where: '', fix: FIX.transition })
  const unlabelled = source.pages.reduce((n, p) => n + unlabelledControls(p.html), 0)
  if (unlabelled > 0) out.push({ rule: 'unlabelled', what: `${unlabelled === 1 ? 'A form control has' : `${unlabelled} form controls have`} no label`, where: '', fix: FIX.unlabelled })
  return out
}

/**
 * The design problems one HTML page shows (build_app's check before it is
 * rendered), as short instructions for the model (at most eight).
 */
export function lintAppDesign(html: string): string[] {
  return lintAppSource({ pages: [{ path: '', html }], styles: [] })
    .slice(0, 8)
    .map(designFindingLine)
}

// ---- in the rendered page ----

/** A colour as the page drew it: red, green and blue 0–255, alpha 0–1. */
export type Rgba = [number, number, number, number]

/** What collectDesignSnapshot reads in a rendered page: what the rules need, nothing more. */
export interface DesignSnapshot {
  /** The window's width and height. */
  viewport: [number, number]
  /** How wide the page is: wider than the window, it scrolls sideways. */
  pageWidth: number
  /** What sticks out past the window's right edge, when something does. */
  sticksOut: string | null
  /** The left and right edge of everything with text on it, or null when nothing has. */
  content: [number, number] | null
  /** It has navigation: a nav, a sidebar, tabs. */
  nav: boolean
  /** Its sections, cards and headings below the title. */
  sections: number
  /** Text, sampled: its size and weight, its colour, and the solid colour under it (null when a picture or gradient is under it). */
  texts: Array<{ where: string; size: number; weight: number; fg: Rgba; bg: Rgba | null }>
  /** Small SVGs (48 px or less) with what they are drawn from. */
  svgs: Array<{ where: string; lucide: boolean; sprite: boolean; shapes: number; library: boolean }>
  /** Buttons on screen; primary means filled with the brand (or ink) colour. */
  buttons: Array<{ where: string; primary: boolean }>
  /** Text cut off: how many pixels are hidden, and how much room is free beside it. */
  cut: Array<{ where: string; hidden: number; room: number }>
  /** Native checkboxes, radios and ranges, and whether anything styles them. */
  natives: Array<{ where: string; type: string; styled: boolean }>
  /** Fields and buttons without a name. */
  unnamed: Array<{ where: string; kind: 'field' | 'button' }>
  /** Headings, buttons, labels and tabs with emoji-like characters in their text. */
  labels: Array<{ where: string; text: string }>
  /** Tables and rows in a box of their own that scrolls sideways, with how many pixels are out of sight. */
  scrollers: Array<{ where: string; hidden: number }>
  /** Titles and figures that wrap (or run out, over: true) in a card of a grid under 220 px wide, with the card's width. */
  tight: Array<{ where: string; w: number; over: boolean }>
  /** Elements with a style the check looks at, its colours as rgba(). `kit`: it has an ax-* class; `data`: it sits in a chart, a heat map or a picture. */
  styles: Array<{ where: string; kit: boolean; data: boolean; w: number; h: number; transitionAll: boolean; image: string; size: string; clip: string; shadow: string; textShadow: string; backdrop: string; stripe: boolean }>
  /** Elements whose classes take the outline away with no focus style in its place. */
  focusLost: string[]
  /** The class names on the page. */
  classes: string[]
}

/**
 * Runs in the page (through executeJavaScript): reads what the design rules
 * need from the DOM and computed styles. Self-contained: everything it uses
 * is inside it. Colours are read through a canvas, so oklch(), color-mix()
 * and light-dark() all come back as sRGB.
 */
export function collectDesignSnapshot(): DesignSnapshot {
  const W = innerWidth
  const H = innerHeight
  const canvas = document.createElement('canvas')
  canvas.width = 1
  canvas.height = 1
  const paint = canvas.getContext('2d', { willReadFrequently: true })
  const known = new Map<string, [number, number, number, number]>()
  const rgba = (value: string): [number, number, number, number] => {
    const had = known.get(value)
    if (had) return had
    let c: [number, number, number, number] = [0, 0, 0, 0]
    if (paint && value && value !== 'transparent' && value !== 'none') {
      paint.clearRect(0, 0, 1, 1)
      paint.fillStyle = 'rgba(0, 0, 0, 0)'
      paint.fillStyle = value
      paint.fillRect(0, 0, 1, 1)
      const d = paint.getImageData(0, 0, 1, 1).data
      c = [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0, Math.round(((d[3] ?? 0) / 255) * 1000) / 1000]
    }
    known.set(value, c)
    return c
  }
  /** Colours inside a computed value (a shadow's) as rgba(), whatever space they were written in. */
  const withRgba = (value: string): string =>
    value.replace(/(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\((?:[^()]|\([^()]*\))*\)|#[0-9a-f]{3,8}\b/gi, (c) => {
      const [r, g, b, a] = rgba(c)
      return `rgba(${r}, ${g}, ${b}, ${a})`
    })
  const norm = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim()
  const where = (el: Element): string => {
    const tag = el.tagName.toLowerCase()
    const id = el.id && /^[A-Za-z][\w-]{0,30}$/.test(el.id) ? `#${el.id}` : ''
    const cls = (el.getAttribute('class') ?? '')
      .split(/\s+/)
      .filter((c) => c && c.length <= 32 && !/[:[\]/()!.]/.test(c))
      .slice(0, 2)
      .map((c) => `.${c}`)
      .join('')
    // A field has no text of its own: its label, placeholder or name says which it is.
    const text = norm((el as HTMLElement).innerText ?? el.textContent) || norm(el.getAttribute('aria-label') ?? el.getAttribute('placeholder') ?? el.getAttribute('name') ?? el.getAttribute('title') ?? el.getAttribute('alt'))
    return `${tag}${id}${cls}${text ? ` "${text.length > 40 ? `${text.slice(0, 39)}…` : text}"` : ''}`
  }
  const styleOf = new Map<Element, CSSStyleDeclaration>()
  const cs = (el: Element): CSSStyleDeclaration => {
    let s = styleOf.get(el)
    if (!s) {
      s = getComputedStyle(el)
      styleOf.set(el, s)
    }
    return s
  }
  const shown = (el: Element): boolean => {
    const r = el.getBoundingClientRect()
    if (r.width < 2 || r.height < 2) return false
    const s = cs(el)
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05
  }
  const onScreen = (r: DOMRect): boolean => r.bottom > 0 && r.right > 0 && r.top < H && r.left < W
  const px = (v: string): number => Number.parseFloat(v) || 0
  const isKit = (el: Element): boolean => /(?:^|\s)ax-/.test(el.getAttribute('class') ?? '')
  const root = getComputedStyle(document.documentElement)
  const darkCanvas = /dark/.test(root.colorScheme) && (matchMedia('(prefers-color-scheme: dark)').matches || !/light/.test(root.colorScheme))
  const canvasColour: [number, number, number, number] = darkCanvas ? [18, 18, 18, 1] : [255, 255, 255, 1]

  /** The solid colour under an element's text, with the opacity on the way down; null over a picture or gradient. */
  const under = (el: Element): { bg: [number, number, number, number] | null; opacity: number } => {
    const layers: Array<[number, number, number, number]> = []
    let opacity = 1
    for (let n: Element | null = el; n; n = n.parentElement) {
      const s = cs(n)
      if (s.backgroundImage && s.backgroundImage !== 'none') return { bg: null, opacity }
      const c = rgba(s.backgroundColor)
      if (c[3] > 0) layers.push(c)
      if (c[3] >= 0.99) break
      opacity *= Number(s.opacity) || 1
    }
    let bg = canvasColour
    for (const c of layers.reverse()) bg = [c[0] * c[3] + bg[0] * (1 - c[3]), c[1] * c[3] + bg[1] * (1 - c[3]), c[2] * c[3] + bg[2] * (1 - c[3]), 1]
    return { bg: [Math.round(bg[0]), Math.round(bg[1]), Math.round(bg[2]), 1], opacity }
  }

  const texts: DesignSnapshot['texts'] = []
  const cut: DesignSnapshot['cut'] = []
  let left = Infinity
  let right = -Infinity
  const seen = new Set<Element>()
  const walker = document.createTreeWalker(document.body ?? document.documentElement, NodeFilter.SHOW_TEXT)
  while (walker.nextNode() && texts.length < 400) {
    const node = walker.currentNode
    const el = node.parentElement
    if (!el || seen.has(el) || !norm(node.nodeValue)) continue
    seen.add(el)
    if (el.closest('svg, script, style, noscript, template, sup, sub, [aria-hidden="true"], :disabled, [aria-disabled="true"]') || !shown(el)) continue
    const s = cs(el)
    const r = el.getBoundingClientRect()
    if (s.position !== 'fixed') {
      left = Math.min(left, Math.max(0, r.left))
      right = Math.max(right, Math.min(W, r.right))
    }
    const fill = s.getPropertyValue('-webkit-text-fill-color')
    const fg = rgba(fill && fill !== s.color && rgba(fill)[3] === 0 ? 'transparent' : s.color)
    const { bg, opacity } = under(el)
    texts.push({ where: where(el), size: px(s.fontSize), weight: Number.parseInt(s.fontWeight, 10) || 400, fg: [fg[0], fg[1], fg[2], Math.round(fg[3] * opacity * 1000) / 1000], bg })
    // Cut off: more text than box, clipped, with room free on its row.
    if (cut.length < 20 && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && (s.textOverflow === 'ellipsis' || /hidden|clip/.test(s.overflowX))) {
      const parent = el.parentElement
      if (parent) {
        const ps = cs(parent)
        const inner = parent.clientWidth - px(ps.paddingLeft) - px(ps.paddingRight)
        let from = Infinity
        let to = -Infinity
        for (const child of parent.children) {
          const cr = child.getBoundingClientRect()
          if (cr.width === 0 || cr.bottom <= r.top || cr.top >= r.bottom) continue
          const cm = cs(child)
          from = Math.min(from, cr.left - px(cm.marginLeft))
          to = Math.max(to, cr.right + px(cm.marginRight))
        }
        const gap = /flex|grid/.test(ps.display) ? px(ps.columnGap) * Math.max(0, parent.children.length - 1) : 0
        cut.push({ where: where(el), hidden: Math.round(el.scrollWidth - el.clientWidth), room: Math.max(0, Math.round(inner - (to - from) - gap)) })
      }
    }
  }

  const svgs: DesignSnapshot['svgs'] = []
  for (const svg of document.querySelectorAll('svg')) {
    if (svgs.length >= 60) break
    const r = svg.getBoundingClientRect()
    if (Math.max(r.width, r.height) > 48 || !shown(svg)) continue
    const cls = svg.getAttribute('class') ?? ''
    svgs.push({
      where: where(svg.closest('button, a, [role=button], label') ?? svg),
      lucide: /\blucide\b/.test(cls),
      sprite: !!svg.querySelector('use'),
      shapes: svg.querySelectorAll('path, polygon, polyline, circle, ellipse, line, rect').length,
      library: /recharts|rdp|sonner|chart|spin|logo|brand/i.test(cls) || !!svg.closest('[class*="recharts"], [data-sonner-toaster], [class*="rdp"], [cmdk-root], [class*="chart"], [data-chart], [class*="logo"], [class*="brand"], [role="progressbar"], [class*="spinner"]'),
    })
  }

  // The brand colour, as the page resolves it: a filled button in it is a primary one.
  const probe = document.createElement('div')
  probe.style.cssText = 'position:absolute;visibility:hidden;width:1px;height:1px;background-color:var(--brand, var(--text-primary, #111))'
  document.body?.appendChild(probe)
  const brand = rgba(getComputedStyle(probe).backgroundColor)
  probe.remove()
  const same = (a: number[], b: number[]): boolean => Math.abs((a[0] ?? 0) - (b[0] ?? 0)) <= 6 && Math.abs((a[1] ?? 0) - (b[1] ?? 0)) <= 6 && Math.abs((a[2] ?? 0) - (b[2] ?? 0)) <= 6
  const buttons: DesignSnapshot['buttons'] = []
  for (const el of document.querySelectorAll('button, [role=button], a.ax-btn, input[type=submit], input[type=button]')) {
    if (buttons.length >= 60 || !shown(el) || !onScreen(el.getBoundingClientRect())) continue
    const toggled = el.matches('[aria-pressed="true"], [aria-selected="true"], [aria-checked="true"], [aria-current], [role=tab], [role=radio], [role=option], [role=menuitem]') || !!el.closest('nav, [role=tablist], [role=radiogroup], .ax-segmented, [role=menu], [role=listbox]')
    const fill = rgba(cs(el).backgroundColor)
    const primary = !toggled && (/(?:^|\s)ax-btn--primary(?:\s|$)/.test(el.getAttribute('class') ?? '') || (fill[3] >= 0.9 && same(fill, brand)))
    buttons.push({ where: where(el), primary })
  }

  const natives: DesignSnapshot['natives'] = []
  for (const el of document.querySelectorAll('input[type=checkbox], input[type=radio], input[type=range]')) {
    if (natives.length >= 40 || !shown(el)) continue
    const s = cs(el)
    natives.push({ where: where(el.closest('label') ?? el), type: (el as HTMLInputElement).type, styled: s.appearance === 'none' || s.getPropertyValue('-webkit-appearance') === 'none' || (s.accentColor !== 'auto' && s.accentColor !== '') })
  }

  const unnamed: DesignSnapshot['unnamed'] = []
  for (const el of document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]), select, textarea, button, [role=button]')) {
    if (unnamed.length >= 20 || !shown(el)) continue
    if (norm(el.getAttribute('aria-label')) || el.getAttribute('aria-labelledby') || norm(el.getAttribute('title'))) continue
    const field = !el.matches('button, [role=button]')
    if (field ? ((el as HTMLInputElement).labels?.length ?? 0) > 0 : norm(el.textContent) || ((el as HTMLButtonElement).labels?.length ?? 0) > 0 || el.querySelector('img[alt]:not([alt=""]), svg title')) continue
    unnamed.push({ where: where(el), kind: field ? 'field' : 'button' })
  }

  const labels: DesignSnapshot['labels'] = []
  for (const el of document.querySelectorAll('h1, h2, h3, h4, h5, h6, button, label, [role=button], [role=tab], th, legend, summary, a, title')) {
    if (labels.length >= 20) break
    const text = norm(el.textContent)
    if (!/\p{Extended_Pictographic}/u.test(text.replace(/[©®™]/g, ''))) continue
    if (el.tagName.toLowerCase() !== 'title' && !shown(el)) continue
    labels.push({ where: where(el), text: text.slice(0, 60) })
  }

  // A table in its own sideways-scrolling box: on a phone its last columns sit out of sight.
  const scrollers: DesignSnapshot['scrollers'] = []
  const boxes = new Set<Element>()
  for (const el of document.querySelectorAll('table, [role=table], [role=grid], [role=row]')) {
    if (scrollers.length >= 10) break
    for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
      if (!/auto|scroll/.test(cs(n).overflowX)) continue
      if (!boxes.has(n) && n.scrollWidth > n.clientWidth + 4 && shown(n)) scrollers.push({ where: where(el), hidden: Math.round(n.scrollWidth - n.clientWidth) })
      boxes.add(n)
      break
    }
  }

  // A card in a grid too narrow for its title or figure: it wraps, or (a figure
  // with nowhere to break) runs out of the card. Lines are counted from the
  // text's own boxes, so line-height and padding don't matter.
  const measure = (el: Element): { lines: number; right: number } => {
    const range = document.createRange()
    const rects: DOMRect[] = []
    const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    while (texts.nextNode()) {
      if (!norm(texts.currentNode.nodeValue)) continue
      range.selectNodeContents(texts.currentNode)
      for (const r of range.getClientRects()) if (r.width > 0 && r.height > 0) rects.push(r)
    }
    rects.sort((a, b) => a.top - b.top)
    let lines = 0
    let bottom = -Infinity
    for (const r of rects) {
      if (r.top + r.height / 2 > bottom) {
        lines++
        bottom = r.bottom
      } else bottom = Math.max(bottom, r.bottom)
    }
    return { lines, right: Math.max(-Infinity, ...rects.map((r) => r.right)) }
  }
  const tight: DesignSnapshot['tight'] = []
  let cards = 0
  for (const card of document.querySelectorAll('body *')) {
    if (tight.length >= 10 || ++cards > 5000) break
    const grid = card.parentElement
    if (!grid || !/grid/.test(cs(grid).display) || grid.children.length < 2) continue
    const r = card.getBoundingClientRect()
    if (r.width >= 220 || r.width < 60 || !shown(card)) continue
    const s = cs(card)
    const framed = (px(s.borderTopWidth) >= 1 && rgba(s.borderTopColor)[3] > 0) || (s.boxShadow !== 'none' && s.boxShadow !== '')
    if (!card.matches('[data-slot="card"], .ax-card, .ax-stat') && !(framed && px(s.borderTopLeftRadius) >= 4)) continue
    const edge = r.right - px(s.paddingRight) - px(s.borderRightWidth)
    for (const el of card.querySelectorAll('*')) {
      if (el.closest('button, [role=button], svg, .sr-only') || ![...el.childNodes].some((c) => c.nodeType === 3 && norm(c.nodeValue))) continue
      const es = cs(el)
      const title = el.matches('h1, h2, h3, h4, h5, h6, [data-slot="card-title"], .ax-card__title, .ax-stat__value') || px(es.fontSize) >= 18
      if (!title || norm(el.textContent).length > 60) continue
      const { lines, right } = measure(el)
      // Cut on purpose (truncate) is the cut-off rule's business, not this one's.
      const box = /inline/.test(es.display) || es.textOverflow === 'ellipsis' || /hidden|clip/.test(es.overflowX) ? Infinity : el.getBoundingClientRect().right - px(es.paddingRight)
      const over = right > Math.min(edge, box) + 2 && es.textOverflow !== 'ellipsis'
      if (lines < 2 && !over) continue
      tight.push({ where: where(el), w: Math.round(r.width), over })
      break
    }
  }

  const styles: DesignSnapshot['styles'] = []
  const focusLost: string[] = []
  const classes = new Set<string>()
  let scanned = 0
  for (const el of [document.documentElement, ...(document.body ? [document.body] : []), ...document.querySelectorAll('body *')]) {
    if (++scanned > 5000) break
    const cls = el.getAttribute('class') ?? ''
    const tokens = cls.split(/\s+/).filter(Boolean)
    for (const t of tokens) if (classes.size < 3000) classes.add(t)
    if (focusLost.length < 10 && tokens.some((t) => /^(?:focus(?:-visible)?:)?outline-(?:none|hidden|0)$/.test(t)) && !tokens.some((t) => /^(?:focus-visible:|focus:(?:ring|border|shadow|outline-(?!none|hidden|0))|focus-within:|has-\[:focus-visible\]:)/.test(t))) {
      if (shown(el)) focusLost.push(where(el))
    }
    if (styles.length >= 300) continue
    const s = cs(el)
    const props = s.transitionProperty.split(',').map((p) => p.trim())
    const times = s.transitionDuration.split(',').map((d) => Number.parseFloat(d) || 0)
    const transitionAll = props.some((p, i) => p === 'all' && (times[i % times.length] ?? 0) > 0)
    const image = s.backgroundImage && s.backgroundImage !== 'none' && /gradient\(/.test(s.backgroundImage) ? s.backgroundImage : ''
    const shadow = s.boxShadow && s.boxShadow !== 'none' ? s.boxShadow : ''
    const textShadow = s.textShadow && s.textShadow !== 'none' ? s.textShadow : ''
    const backdrop = s.backdropFilter && s.backdropFilter !== 'none' ? s.backdropFilter : ''
    const stripe = px(s.borderLeftWidth) >= 3 && s.borderLeftStyle !== 'none' && rgba(s.borderLeftColor)[3] > 0 && px(s.borderTopWidth) <= 1 && px(s.borderRightWidth) <= 1 && px(s.borderBottomWidth) <= 1 && !el.matches('blockquote, [aria-current], [aria-selected="true"]')
    if (!transitionAll && !image && !shadow && !textShadow && !backdrop && !stripe) continue
    if (!shown(el)) continue
    const r = el.getBoundingClientRect()
    const parent = el.parentElement
    const data = !!el.closest('svg, canvas, figure, [role=img], [role=progressbar], [class*="chart"], [class*="heat"], [class*="grid-line"], [class*="skeleton"], [aria-busy="true"], [data-chart], .recharts-wrapper') || (!!parent && parent.children.length >= 12)
    styles.push({
      where: where(el),
      kit: isKit(el),
      data,
      w: Math.round(r.width),
      h: Math.round(r.height),
      transitionAll,
      image,
      size: s.backgroundSize,
      clip: s.backgroundClip === 'text' || s.getPropertyValue('-webkit-background-clip') === 'text' ? 'text' : '',
      shadow: withRgba(shadow),
      textShadow: withRgba(textShadow),
      backdrop,
      stripe,
    })
  }

  const sectionCount = document.querySelectorAll('section, article, .ax-section, .ax-card, [data-slot="card"]').length
  const headingCount = [...document.querySelectorAll('h2, h3')].filter(shown).length
  const navEl = [...document.querySelectorAll('nav, [role=navigation], [role=tablist], .ax-nav, .ax-shell, aside')].find(shown)
  const se = document.scrollingElement ?? document.documentElement
  let sticksOut: string | null = null
  if (se.scrollWidth > W + 2) {
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect()
      if (r.right <= W + 2 || r.width === 0 || cs(el).position === 'fixed') continue
      if ([...el.children].some((c) => c.getBoundingClientRect().right > W + 2)) continue
      sticksOut = where(el)
      break
    }
  }
  return {
    viewport: [W, H],
    pageWidth: se.scrollWidth,
    sticksOut,
    content: Number.isFinite(left) && right > left ? [Math.round(left), Math.round(right)] : null,
    nav: !!navEl,
    sections: Math.max(sectionCount, headingCount),
    texts,
    svgs,
    buttons,
    cut,
    natives,
    unnamed,
    labels,
    scrollers,
    tight,
    styles,
    focusLost,
    classes: [...classes],
  }
}

/** The script that reads the snapshot in a page. */
export function designSnapshotScript(): string {
  return `(${collectDesignSnapshot.toString()})()`
}

const channel = (c: number): number => {
  const s = c / 255
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}
const luminance = (c: Rgba): number => 0.2126 * channel(c[0]) + 0.7152 * channel(c[1]) + 0.0722 * channel(c[2])

/** WCAG contrast of text over a solid background, the text's own alpha laid over it first. */
export function contrastRatio(fg: Rgba, bg: Rgba): number {
  const a = Math.max(0, Math.min(1, fg[3]))
  const drawn: Rgba = [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a), 1]
  const x = luminance(drawn)
  const y = luminance(bg)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** A shadow that glows: coloured, centred and blurred wide (not a focus ring, not a soft grey shadow). */
export function glows(shadow: string): boolean {
  for (const one of shadow.split(/,(?![^(]*\))/)) {
    if (/\binset\b/.test(one)) continue
    const colour = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)/.exec(one)
    const lengths = one.replace(/rgba?\([^)]*\)/g, '').match(/-?[\d.]+px/g)?.map((l) => Number.parseFloat(l)) ?? []
    if (!colour || lengths.length < 3) continue
    const [r, g, b] = [Number(colour[1]), Number(colour[2]), Number(colour[3])]
    const alpha = colour[4] === undefined ? 1 : colour[4].endsWith('%') ? Number.parseFloat(colour[4]) / 100 : Number(colour[4])
    const [x, y, blur] = lengths as [number, number, number]
    if (x === 0 && y === 0 && blur >= 12 && alpha >= 0.2 && Math.max(r, g, b) - Math.min(r, g, b) >= 50) return true
  }
  return false
}

/** Tailwind's default palette (bg-blue-500), and colours written into class names (bg-[#ff0066]). */
const PALETTE = /^(?:[\w-]+:)*!?(?:bg|text|border(?:-[trblxyse])?|ring|ring-offset|outline|fill|stroke|from|via|to|divide|decoration|shadow|accent|caret|placeholder)-(?:(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)|\[(?:#|rgb|hsl|oklch)[^\]]*\])(?:\/[\w.[\]]+)?$/

/**
 * The design problems a rendered app shows, from snapshots of it in light
 * (the size it was played at), in dark and at phone width. Heuristic and
 * never blocking; each finding says what, where and how to fix it.
 */
export function lintRenderedPage(views: { light: DesignSnapshot; dark?: DesignSnapshot | null; phone?: DesignSnapshot | null }, ctx: DesignContext = {}): DesignFinding[] {
  const { light } = views
  const out: DesignFinding[] = []

  const low: Array<{ where: string; ratio: number }> = []
  for (const [snap, scheme] of [
    [light, ''],
    [views.dark, ' in dark'],
  ] as const) {
    for (const t of snap?.texts ?? []) {
      if (!t.bg || t.fg[3] <= 0.05) continue
      const ratio = contrastRatio(t.fg, t.bg)
      const large = t.size >= 24 || (t.size >= 18.66 && t.weight >= 700)
      if (ratio < (large ? 3 : 4.5) - 0.05) low.push({ where: `${t.where}, ${ratio.toFixed(1)}:1${scheme}`, ratio })
    }
  }
  if (low.length > 0) {
    low.sort((a, b) => a.ratio - b.ratio)
    out.push({ rule: 'contrast', what: `${low.length === 1 ? 'A piece of text is' : `${low.length} pieces of text are`} hard to read (under 4.5:1 contrast, 3:1 for large text)`, where: some(low.map((l) => l.where)), fix: 'Use var(--text-primary) or var(--text-secondary) for text (text-foreground, text-muted-foreground), and a tone’s strong colour on its -soft fill.' })
  }

  const small = light.texts.filter((t) => t.size > 0 && t.size < 11.75)
  if (small.length > 0) out.push({ rule: 'small-text', what: `${small.length === 1 ? 'A piece of text is' : `${small.length} pieces of text are`} smaller than 12 px`, where: some(small.map((t) => `${t.where}, ${Math.round(t.size * 10) / 10} px`)), fix: 'Use var(--text-sm) (12 px, text-xs in Tailwind) or larger.' })

  const [width] = light.viewport
  if (width > 1100 && light.content && light.content[1] - light.content[0] < 820 && (light.nav || light.sections >= 3)) {
    out.push({ rule: 'narrow', what: `It sits in one narrow column (${light.content[1] - light.content[0]} px of a ${width} px window) though it has ${light.nav ? 'navigation' : `${light.sections} sections`}`, where: 'the page', fix: 'Use the width: an .ax-shell with a sidebar, a grid of cards (.ax-grid, grid-cols-2/3), or .ax-app--wide.' })
  }

  if (ctx.kitIcons) {
    const drawn = light.svgs.filter((s) => !s.lucide && !s.sprite && !s.library && s.shapes > 0)
    if (drawn.length > 0) out.push({ rule: 'icons', what: `${drawn.length === 1 ? 'An icon is' : `${drawn.length} icons are`} drawn by hand`, where: some(drawn.map((s) => s.where)), fix: 'Use the kit’s icons: icon("name") from atelier-kit/icons.js or <span class="ax-icon" data-icon="name">; in a React app, lucide-react.' })
  }

  const primaries = light.buttons.filter((b) => b.primary)
  if (primaries.length >= 3) out.push({ rule: 'primary', what: `${primaries.length} primary buttons show at once`, where: some(primaries.map((b) => b.where), 4), fix: 'Keep one primary action per screen; make the rest .ax-btn or .ax-btn--ghost (variant "outline" or "ghost").' })

  const cut = light.cut.filter((c) => c.room >= 12 && c.room >= Math.min(c.hidden, 40))
  if (cut.length > 0) out.push({ rule: 'cut-off', what: `Text is cut off though there is room beside it`, where: some(cut.map((c) => `${c.where}, ${c.hidden} px hidden, ${c.room} px free`)), fix: 'Let it take the free space (flex: 1; min-width: 0) or drop the fixed width; cut text only where room really runs out.' })

  const natives = light.natives.filter((n) => !n.styled)
  if (natives.length > 0) out.push({ rule: 'native-controls', what: `${natives.length === 1 ? 'A native control is' : `${natives.length} native controls are`} unstyled (${[...new Set(natives.map((n) => n.type))].join(', ')})`, where: some(natives.map((n) => n.where)), fix: 'Use the kit’s styled controls: .ax-checkbox, .ax-radio, .ax-range or input.ax-switch (or the Radix ones in a React app).' })

  if (light.unnamed.length > 0) {
    const fields = light.unnamed.filter((u) => u.kind === 'field').length
    const buttons = light.unnamed.length - fields
    out.push({ rule: 'unlabelled', what: [fields > 0 ? `${fields === 1 ? 'a form control has' : `${fields} form controls have`} no label` : '', buttons > 0 ? `${buttons === 1 ? 'a button has' : `${buttons} buttons have`} no name` : ''].filter(Boolean).join(', and ').replace(/^./, (c) => c.toUpperCase()), where: some(light.unnamed.map((u) => u.where)), fix: FIX.unlabelled })
  }

  if (light.labels.length > 0) out.push({ rule: 'emoji', what: 'It uses emoji as icons or in headings', where: some(light.labels.map((l) => l.where)), fix: FIX.emoji })

  const own = light.styles.filter((s) => !s.kit)
  const transition = own.filter((s) => s.transitionAll)
  if (transition.length > 0) out.push({ rule: 'transition', what: `It uses transition: all${transition.length > 1 ? ` (${transition.length} elements)` : ''}`, where: some(transition.map((s) => s.where)), fix: FIX.transition })
  const gradientText = light.styles.filter((s) => s.clip === 'text' && s.image)
  if (gradientText.length > 0) out.push({ rule: 'gradient-text', what: 'It has gradient text', where: some(gradientText.map((s) => s.where)), fix: FIX.gradientText })
  const decor = own.filter((s) => s.image && s.clip !== 'text' && !s.data && Math.min(s.w, s.h) > 16 && gradientKind(s.image, s.size) === 'decor')
  if (decor.length > 0) out.push({ rule: 'gradient', what: 'It uses gradients', where: some(decor.map((s) => s.where)), fix: FIX.gradient })
  const glow = own.filter((s) => glows(s.shadow) || glows(s.textShadow))
  if (glow.length > 0) out.push({ rule: 'glow', what: 'It has glowing shadows', where: some(glow.map((s) => s.where)), fix: FIX.glow })
  const glass = own.filter((s) => /blur\(/.test(s.backdrop))
  if (glass.length > 0) out.push({ rule: 'glass', what: 'It uses frosted glass (backdrop-filter)', where: some(glass.map((s) => s.where)), fix: FIX.glass })
  const stripe = own.filter((s) => s.stripe)
  if (stripe.length > 0) out.push({ rule: 'stripe', what: 'It puts a coloured stripe along a box’s edge', where: some(stripe.map((s) => s.where)), fix: FIX.stripe })
  if (light.focusLost.length > 0) out.push({ rule: 'focus', what: 'It removes the focus outline without a focus-visible style', where: some(light.focusLost), fix: FIX.focus })

  const phone = views.phone
  if (phone && phone.pageWidth > phone.viewport[0] + 4) {
    out.push({ rule: 'phone-width', what: `At phone width (${phone.viewport[0]} px) the page scrolls sideways (it is ${phone.pageWidth} px wide)`, where: phone.sticksOut ?? 'the page', fix: 'Let it wrap below 760 px: min-width: 0 on flex children, max-width: 100% on pictures; a wide table stacks its rows or drops secondary columns on a phone.' })
  }
  const scrolled = phone?.scrollers ?? []
  if (phone && scrolled.length > 0) {
    out.push({ rule: 'phone-table', what: `At phone width (${phone.viewport[0]} px) ${scrolled.length === 1 ? 'a table is' : `${scrolled.length} tables are`} cut off: the last columns sit out of sight in a box that scrolls sideways`, where: some(scrolled.map((t) => `${t.where}, ${t.hidden} px out of sight`)), fix: 'Stack each row on a phone (two lines, or a card per row), or hide secondary columns until there is room (hidden @2xl:table-cell), so what matters shows without scrolling sideways.' })
  }
  const tight = new Map<string, string>()
  for (const [snap, at] of [
    [light, ''],
    [phone, ` at ${phone?.viewport[0] ?? 0} px`],
  ] as const) {
    for (const t of snap?.tight ?? []) if (!tight.has(t.where)) tight.set(t.where, `${t.where}, ${t.over ? 'runs out of' : 'wraps in'} a ${t.w} px card${at}`)
  }
  if (tight.size > 0) {
    out.push({ rule: 'tight-cards', what: 'Cards in a grid are too narrow for their content: titles or figures wrap onto a second line or run out of the card', where: some([...tight.values()]), fix: 'Give each card about 220 px: fewer columns, columns from the pane’s own width with container queries (grid-cols-2 @5xl:grid-cols-4 in an @container), or a shorter title.' })
  }

  if (ctx.react || ctx.tailwind) {
    const palette = light.classes.filter((c) => PALETTE.test(c))
    if (palette.length > 0) out.push({ rule: 'palette', what: `It uses Tailwind’s default palette or colours of its own (${palette.slice(0, 4).join(', ')}${palette.length > 4 ? '…' : ''})`, where: '', fix: 'Use the theme’s names (bg-primary, text-primary-foreground, text-muted-foreground, bg-muted, border-border, bg-chart-1, the tone colours) so it follows the app’s brand and dark mode.', hint: true })
  }
  return out
}

/** Findings as a tool result gives them to the model: what, where (when there is a where), the fix, and hint for a nudge. */
export function designFindingsOut(findings: readonly DesignFinding[]): Array<{ what: string; where?: string; fix: string; hint?: true }> {
  return findings.map((f) => ({ what: f.what, ...(f.where ? { where: f.where } : {}), fix: f.fix, ...(f.hint ? { hint: true as const } : {}) }))
}
