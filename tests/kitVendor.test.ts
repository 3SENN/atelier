/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The kit's libraries for React apps (scripts/kit/vendor.mjs), built into a temporary folder: one
// React for every library, import-map names that all lead to files, lucide's per-icon files and
// exports.json, date-fns one function per file, the kit fonts, a small React app that renders from
// the built files, and atelier-kit/tailwind.css compiling with Tailwind on Atelier's tokens.

import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

type Vendor = {
  default: (options: { root: string; out: string; base: string }) => Promise<Record<string, string>>
  tailwindTheme: (root: string) => string
}
type Compiler = { build: (candidates: string[]) => string }
type Tailwind = { compile: (css: string, options: { base: string; loadStylesheet: (id: string, base: string) => Promise<{ path: string; base: string; content: string }> }) => Promise<Compiler> }

const ROOT = resolve('.')
const BASE = '/__atelier/kit/1'
const nodeRequire = createRequire(join(ROOT, 'package.json'))
let vendor: Vendor
let dir = ''
let kit = ''
let imports: Record<string, string> = {}

function files(at: string, rel = ''): string[] {
  return readdirSync(join(at, rel)).flatMap((name) => {
    const path = rel ? `${rel}/${name}` : name
    return statSync(join(at, path)).isDirectory() ? files(at, path) : [path]
  })
}
const read = (path: string): string => readFileSync(join(kit, path), 'utf8')

/** The declarations of the first rule for `selector` in compiled CSS. */
function rule(css: string, selector: string): string {
  const at = css.indexOf(`${selector} {`)
  return at < 0 ? '' : css.slice(at, css.indexOf('}', at))
}

/** Compiles `css` with Tailwind, its imports resolved as an app's would be (the kit's files from the build). */
async function tailwind(css: string, candidates: string[]): Promise<string> {
  const { compile } = nodeRequire('tailwindcss') as Tailwind
  const compiler = await compile(css, {
    base: kit,
    loadStylesheet: async (id) => {
      const path = id === 'tailwindcss' ? nodeRequire.resolve('tailwindcss/index.css') : id === 'tw-animate-css' ? join(kit, 'tw-animate-css', 'tw-animate.css') : join(kit, id)
      return { path, base: dirname(path), content: readFileSync(path, 'utf8') }
    },
  })
  return compiler.build(candidates)
}

beforeAll(async () => {
  // A file URL, so the module is loaded as the build loads it.
  vendor = (await import(pathToFileURL(join(ROOT, 'scripts', 'kit', 'vendor.mjs')).href)) as Vendor
  dir = mkdtempSync(join(tmpdir(), 'atelier-vendor-'))
  kit = join(dir, 'kit')
  imports = await vendor.default({ root: ROOT, out: kit, base: BASE })
  writeFileSync(join(kit, 'importmap.json'), JSON.stringify({ imports }))
}, 180_000)

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
})

describe('The kit’s libraries for React apps (scripts/kit/vendor.mjs)', () => {
  it('points every import-map name at a file it built', () => {
    for (const name of ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', 'radix-ui', '@radix-ui/react-dialog', '@radix-ui/react-slot', '@base-ui/react', '@base-ui/react/dialog', 'recharts', 'motion', 'motion/react', 'sonner', 'cmdk', 'vaul', '@tanstack/react-table', 'react-day-picker', 'react-hook-form', '@hookform/resolvers/zod', 'zod', 'zod/v4', 'zustand', 'zustand/middleware', 'react-router', 'react-router/dom', 'clsx', 'tailwind-merge', 'class-variance-authority', 'lucide-react', 'lucide-react/', 'date-fns', 'date-fns/']) {
      expect(imports[name], name).toBeDefined()
    }
    for (const [name, address] of Object.entries(imports)) {
      expect(address.startsWith(`${BASE}/`), name).toBe(true)
      const at = join(kit, address.slice(BASE.length + 1))
      expect(existsSync(at), `${name} → ${address}`).toBe(true)
      expect(statSync(at).isDirectory(), name).toBe(name.endsWith('/'))
    }
  })

  it('gives a page one React: every library imports it by name, none carries a copy', () => {
    const bare = new Set<string>()
    for (const file of files(kit).filter((f) => f.endsWith('.js'))) {
      const text = read(file)
      // React's hooks dispatcher and React DOM's root marker each live in exactly one file of each build (hot pages get the development one).
      if (/\.H\.useState\(/.test(text)) expect(['react/index.js', 'react/development/index.js']).toContain(file)
      if (text.includes('__reactContainer$')) expect(['react-dom/client.js', 'react-dom/development/client.js']).toContain(file)
      expect(text, file).not.toMatch(/__require\(|Dynamic require of/)
      expect(text, file).not.toMatch(/new Function\(|[^\w.]eval\(/)
      // Minified imports have no space before the quote, which keeps prose in error messages out.
      for (const m of text.matchAll(/(?<![\w$."'])(?:from|import\(?)(["'])([^"']+)\1/g)) if (/^(@[\w.-]+\/)?[\w.-]+(\/[\w.@-]+)*$/.test(m[2]!) && !m[2]!.startsWith('.')) bare.add(m[2]!)
    }
    expect([...bare].sort()).toEqual(['react', 'react-dom', 'react/jsx-runtime'])
    expect(read('react-dom/client.js')).toMatch(/from"react-dom"/)
    expect(read('react-dom/development/client.js')).toMatch(/from"react-dom"/)
  })

  it('builds React’s development build and Fast Refresh’s runtime for hot pages, outside the import map apps get', () => {
    const hot = (JSON.parse(read('hot.json')) as { imports: Record<string, string> }).imports
    expect(Object.keys(hot).sort()).toEqual(['react', 'react-dom', 'react-dom/client', 'react-refresh/runtime', 'react/jsx-runtime'])
    for (const [name, address] of Object.entries(hot)) {
      expect(address, name).toMatch(/\/(development\/[\w-]+|react-refresh\/runtime)\.js$/)
      expect(existsSync(join(kit, address.slice(BASE.length + 1))), name).toBe(true)
    }
    // An installed app's page never gets them.
    expect(imports['react-refresh/runtime']).toBeUndefined()
    expect(imports.react).toBe(`${BASE}/react/index.js`)
    expect(readdirSync(join(kit, 'react-refresh'))).toContain('LICENSE')
    expect(read('react-refresh/runtime.js')).toMatch(/export\s*\{[^}]*\bperformReactRefresh\b/)
    expect(read('react-dom/development/client.js')).toContain('scheduleRefresh')
    expect(read('react-dom/client.js')).not.toContain('scheduleRefresh')
  })

  it('maps lucide-react’s export names to one file per icon, each its file’s default', () => {
    const map = JSON.parse(read('lucide-react/exports.json')) as Record<string, string>
    expect(Object.keys(map).length).toBeGreaterThan(4000)
    for (const name of ['ArrowRight', 'ArrowRightIcon', 'LucideArrowRight']) expect(map[name]).toBe('icons/arrow-right.js')
    expect(map.createLucideIcon).toBe('createLucideIcon.js')
    expect(map.LucideProvider).toBe('named/LucideProvider.js')
    expect(read('lucide-react/named/LucideProvider.js')).toContain('LucideProvider as default')
    for (const file of new Set(Object.values(map))) expect(existsSync(join(kit, 'lucide-react', file)), file).toBe(true)
    expect(read('lucide-react/icons/arrow-right.js')).toContain('from"../createLucideIcon.js"')
    // The whole set reaches the per-icon tree's shared modules once each, so one context serves both.
    const whole = read('lucide-react/index.js')
    expect(whole.match(/from"\.\/context\.js"/g)).toHaveLength(1)
    expect(whole).not.toMatch(/\.H\.useState\(/)
  })

  it('copies date-fns one function per file, with its locales', () => {
    for (const file of ['index.js', 'format.js', 'addDays.js', 'locale.js', 'locale/nl.js']) expect(existsSync(join(kit, 'date-fns', file)), file).toBe(true)
    expect(existsSync(join(kit, 'date-fns', 'fp'))).toBe(false)
    expect(read('date-fns/format.js')).toMatch(/from"\.\/_lib\/[\w/]+\.js"/)
  })

  it('hands out radix-ui’s and Base UI’s own components under their part names', () => {
    expect(read('radix-ui/react-dialog.js')).toMatch(/^import \{ Dialog as M \} from '\.\/index\.js'\nexport const \{ [^}]*\bRoot\b[^}]*\} = M\n$/)
    expect(read('base-ui/dialog.js')).toMatch(/^export \{ Dialog\b[^}]*\} from '\.\/index\.js'\n$/)
  })

  it('puts each library’s licence next to it', () => {
    for (const folder of readdirSync(kit).filter((f) => statSync(join(kit, f)).isDirectory() && f !== 'chunks' && f !== 'atelier-kit')) {
      expect(readdirSync(join(kit, folder)).some((f) => /^licen[cs]e/i.test(f)), folder).toBe(true)
    }
    expect(readdirSync(join(kit, 'class-variance-authority')).map((f) => read(`class-variance-authority/${f}`)).join('')).toContain('Apache License')
    expect(read('cmdk/THIRD-PARTY-NOTICES.txt')).toContain('@radix-ui/react-dialog')
  })

  it('writes the kit fonts with whole kit addresses, latin and latin-ext only', () => {
    const index = JSON.parse(read('atelier-kit/fonts/index.json')) as Array<{ id: string; family: string; css: string; license: string }>
    expect(index.map((f) => f.id)).toEqual(expect.arrayContaining(['geist', 'geist-mono', 'fraunces', 'instrument-serif', 'jetbrains-mono']))
    for (const font of index) {
      const css = read(font.css)
      expect(css, font.id).toContain(`font-family: '${font.family}'`)
      expect(font.license).toBe('OFL-1.1')
      expect(existsSync(join(kit, 'atelier-kit', 'fonts', 'licenses', `${font.id}.txt`)), font.id).toBe(true)
      for (const m of css.matchAll(/src:\s*([^;]+);/g)) {
        expect(m[1], font.id).toMatch(new RegExp(`^url\\(${BASE}/atelier-kit/fonts/files/${font.id}-latin-(ext-)?[\\w-]+\\.woff2\\) format\\('woff2(-variations)?'\\)$`))
        const file = /files\/([^)]+)\)/.exec(m[1]!)![1]!
        expect(existsSync(join(kit, 'atelier-kit', 'fonts', 'files', file)), file).toBe(true)
      }
      expect(css, font.id).toContain('font-display: swap')
    }
  })

  it('renders a small React app with Radix, Base UI and lucide from the built files', () => {
    const hooks = join(dir, 'hooks.mjs')
    writeFileSync(
      hooks,
      `import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const kit = ${JSON.stringify(kit)}
const imports = JSON.parse(readFileSync(join(kit, 'importmap.json'), 'utf8')).imports
const at = (address) => pathToFileURL(join(kit, address.slice(${BASE.length + 1}))).href
export async function resolve(specifier, context, next) {
  if (imports[specifier]) return { url: at(imports[specifier]), shortCircuit: true }
  const prefix = Object.keys(imports).filter((k) => k.endsWith('/') && specifier.startsWith(k)).sort((a, b) => b.length - a.length)[0]
  if (prefix) return { url: at(imports[prefix] + specifier.slice(prefix.length)), shortCircuit: true }
  return next(specifier, context)
}
export async function load(url, context, next) {
  if (url.startsWith(pathToFileURL(kit).href)) return { format: 'module', source: readFileSync(new URL(url), 'utf8'), shortCircuit: true }
  return next(url, context)
}
`,
    )
    writeFileSync(join(dir, 'register.mjs'), `import { register } from 'node:module'\nregister(${JSON.stringify(pathToFileURL(hooks).href)})\n`)
    const app = join(dir, 'app.mjs')
    const exportsMap = JSON.parse(read('lucide-react/exports.json')) as Record<string, string>
    writeFileSync(
      app,
      `import { createRequire } from 'node:module'
const { parseHTML } = createRequire(${JSON.stringify(join(ROOT, 'package.json'))})('linkedom')
const dom = parseHTML('<!doctype html><html><head></head><body><div id="root"></div></body></html>')
for (const k of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'HTMLIFrameElement', 'Event', 'MutationObserver']) globalThis[k] = dom[k]
// What linkedom lacks and Radix asks for.
globalThis.getComputedStyle = () => ({ animationName: 'none', display: 'block', getPropertyValue: () => '' })
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(0), 0)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
const { useState, useEffect, useId } = await import('react')
const { jsx, jsxs } = await import('react/jsx-runtime')
const { flushSync } = await import('react-dom')
const { createRoot } = await import('react-dom/client')
const { Tabs } = await import('radix-ui')
const { Slot } = await import('@radix-ui/react-slot')
const { Button } = await import('@base-ui/react/button')
// As the compiler rewrites named lucide imports: each from its own file, by exports.json.
const { default: ArrowRight } = await import('lucide-react/${exportsMap.ArrowRight}')
const { default: LucideProvider } = await import('lucide-react/${exportsMap.LucideProvider}')
const { Search } = await import('lucide-react')
const { clsx } = await import('clsx')
const { twMerge } = await import('tailwind-merge')
const { z } = await import('zod')
function App() {
  const [n, setN] = useState(0)
  const id = useId()
  useEffect(() => setN(1), [])
  return jsxs('main', { id, children: [
    jsx(Slot, { className: twMerge(clsx('px-2', 'px-4')), children: jsx('a', { href: '#', children: 'Go' }) }),
    jsxs(LucideProvider, { strokeWidth: 1.5, children: [jsx(ArrowRight, {}), jsx(Search, {})] }),
    jsxs(Tabs.Root, { defaultValue: 'a', children: [jsx(Tabs.List, { children: jsx(Tabs.Trigger, { value: 'a', children: 'A' }) }), jsx(Tabs.Content, { value: 'a', children: 'Panel A' })] }),
    jsx(Button, { children: 'Base button' }),
    jsx('p', { children: 'effect ' + n + ' ' + z.string().min(2).safeParse('ok').success }),
  ] })
}
const errors = []
const root = createRoot(document.getElementById('root'), { onUncaughtError: (e) => errors.push(String(e)) })
flushSync(() => root.render(jsx(App, {})))
await new Promise((r) => setTimeout(r, 50))
console.log(JSON.stringify({ html: document.getElementById('root').innerHTML, errors }))
`,
    )
    const run = spawnSync(process.execPath, ['--import', pathToFileURL(join(dir, 'register.mjs')).href, app], { encoding: 'utf8', timeout: 60_000 })
    expect(run.stderr).toBe('')
    const { html, errors } = JSON.parse(run.stdout) as { html: string; errors: string[] }
    expect(errors).toEqual([])
    expect(html).toContain('<a class="px-4" href="#">Go</a>')
    // The provider reaches the per-icon file and the whole set alike: one context.
    expect(html.match(/stroke-width="1\.5"/g)).toHaveLength(2)
    expect(html).toContain('lucide-arrow-right')
    expect(html).toContain('lucide-search')
    expect(html).toContain('role="tablist"')
    expect(html).toContain('Panel A')
    expect(html).toContain('Base button')
    expect(html).toContain('effect 1 true')
  }, 60_000)

  it('refreshes a component in place from the hot build: new text, the same state', () => {
    const hooks = join(dir, 'hot-hooks.mjs')
    writeFileSync(
      hooks,
      `import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const kit = ${JSON.stringify(kit)}
const imports = { ...JSON.parse(readFileSync(join(kit, 'importmap.json'), 'utf8')).imports, ...JSON.parse(readFileSync(join(kit, 'hot.json'), 'utf8')).imports }
const at = (address) => pathToFileURL(join(kit, address.slice(${BASE.length + 1}))).href
export async function resolve(specifier, context, next) {
  if (imports[specifier]) return { url: at(imports[specifier]), shortCircuit: true }
  return next(specifier, context)
}
export async function load(url, context, next) {
  if (url.startsWith(pathToFileURL(kit).href)) return { format: 'module', source: readFileSync(new URL(url), 'utf8'), shortCircuit: true }
  return next(url, context)
}
`,
    )
    writeFileSync(join(dir, 'hot-register.mjs'), `import { register } from 'node:module'\nregister(${JSON.stringify(pathToFileURL(hooks).href)})\n`)
    const app = join(dir, 'hot-app.mjs')
    writeFileSync(
      app,
      `import { createRequire } from 'node:module'
const { parseHTML } = createRequire(${JSON.stringify(join(ROOT, 'package.json'))})('linkedom')
const dom = parseHTML('<!doctype html><html><head></head><body><div id="root"></div></body></html>')
for (const k of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'HTMLIFrameElement', 'Event', 'MutationObserver']) globalThis[k] = dom[k]
// As the hot client does, before React DOM loads.
const Refresh = await import('react-refresh/runtime')
Refresh.injectIntoGlobalHook(globalThis)
const { useState } = await import('react')
const { jsx, jsxs } = await import('react/jsx-runtime')
const { flushSync } = await import('react-dom')
const { createRoot } = await import('react-dom/client')
let bump = null
// One version of the module: what its compiled code registers.
function version(title) {
  const sig = Refresh.createSignatureFunctionForTransform()
  function App() {
    sig()
    const [n, setN] = useState(0)
    bump = () => setN((x) => x + 1)
    return jsxs('main', { children: [jsx('h1', { children: title }), jsx('p', { children: 'count ' + n })] })
  }
  sig(App, 'useState{[n, setN](0)}')
  Refresh.register(App, 'app/src/App.tsx App')
  return App
}
const root = createRoot(document.getElementById('root'))
flushSync(() => root.render(jsx(version('Before'), {})))
for (let i = 0; i < 3; i++) flushSync(() => bump())
const before = document.getElementById('root').innerHTML
version('After')
Refresh.performReactRefresh()
await new Promise((r) => setTimeout(r, 50))
console.log(JSON.stringify({ before, after: document.getElementById('root').innerHTML }))
`,
    )
    const run = spawnSync(process.execPath, ['--import', pathToFileURL(join(dir, 'hot-register.mjs')).href, app], { encoding: 'utf8', timeout: 60_000 })
    expect(run.stderr).not.toMatch(/Error/)
    const { before, after } = JSON.parse(run.stdout) as { before: string; after: string }
    expect(before).toBe('<main><h1>Before</h1><p>count 3</p></main>')
    expect(after).toBe('<main><h1>After</h1><p>count 3</p></main>')
  }, 60_000)

  it('builds atelier-kit/tailwind.css from ui.css’s tokens, with Inter', () => {
    const css = read('atelier-kit/tailwind.css').replace(/\s+/g, ' ')
    expect(css).toContain("font-family: 'Inter Variable'")
    const ui = readFileSync('src/kit/ui.css', 'utf8')
    const tokens = ui.slice(ui.indexOf('@layer atelier.tokens {'), ui.indexOf('@layer atelier.base {'))
    for (const m of tokens.matchAll(/^\s*(--[\w-]+)\s*:\s*([^;]+);/gm)) expect(css, m[1]).toContain(`${m[1]}: ${m[2]!.replace(/\s+/g, ' ').trim()}`)
    expect(css).toContain('@theme inline')
  })

  it('compiles with Tailwind into utilities on Atelier’s tokens', async () => {
    const out = await tailwind('@import "tailwindcss";\n@import "tw-animate-css";\n@import "atelier-kit/tailwind.css";\n', [
      'bg-background', 'text-foreground', 'bg-card', 'bg-primary', 'text-primary-foreground', 'text-muted-foreground', 'bg-accent', 'bg-companion',
      'border-border', 'rounded-md', 'rounded-xl', 'text-sm', 'shadow-sm', 'font-sans', 'font-display', 'bg-tone-green-soft', 'bg-chart-1',
      'bg-sidebar', 'dark:bg-muted', 'animate-in',
    ])
    expect(rule(out, '.bg-background')).toContain('var(--bg-page)')
    expect(rule(out, '.bg-card')).toContain('var(--bg-raised)')
    expect(rule(out, '.bg-primary')).toContain('var(--brand)')
    expect(rule(out, '.text-primary-foreground')).toContain('var(--brand-ink)')
    expect(rule(out, '.text-muted-foreground')).toContain('var(--text-secondary)')
    expect(rule(out, '.bg-accent')).toContain('var(--bg-hover)')
    expect(rule(out, '.bg-companion')).toContain('var(--accent)')
    expect(rule(out, '.border-border')).toContain('var(--border-default)')
    expect(rule(out, '.rounded-md')).toContain('var(--radius-control)')
    expect(rule(out, '.rounded-xl')).toContain('var(--radius-card)')
    expect(rule(out, '.font-sans')).toContain('var(--font-body)')
    expect(rule(out, '.font-display')).toContain('var(--font-display)')
    expect(rule(out, '.bg-tone-green-soft')).toContain('var(--tone-green-soft)')
    expect(rule(out, '.bg-chart-1')).toContain('var(--chart-1)')
    expect(rule(out, '.bg-sidebar')).toContain('var(--bg-subtle)')
    // Tailwind's own type scale, not the browser's 12 px token of the same name, 1 px up at comfortable density.
    expect(rule(out, '.text-sm')).toContain('font-size: calc(0.875rem + var(--density-text, 0px))')
    expect(out).toMatch(/:root\[data-density='comfortable'\] \{\s*--density-text: 1px;\s*--spacing: 0\.275rem;/)
    // Atelier's shadow, which follows light and dark.
    expect(rule(out, '.shadow-sm')).toContain('light-dark(')
    // dark: follows the system, or a class on <html>.
    expect(out).toMatch(/\.dark\\:bg-muted:where\(\.dark, \.dark \*/)
    expect(out).toMatch(/@media \(prefers-color-scheme: dark\) \{\s*\.dark\\:bg-muted/)
    expect(out).toContain('.animate-in')
    // The tokens come along for an app without ui.css, and no variable ends up naming itself.
    expect(out).toContain('--brand:')
    for (const m of out.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) expect(m[2]!.includes(`var(${m[1]})`), `${m[1]}: ${m[2]}`).toBe(false)
  })

  it('compiles an app’s font import into absolute font addresses', async () => {
    const out = await tailwind('@import "tailwindcss";\n@import "atelier-kit/tailwind.css";\n@import "atelier-kit/fonts/fraunces.css";\n', ['font-display'])
    expect(out).toContain(`url(${BASE}/atelier-kit/fonts/files/fraunces-latin-wght-normal.woff2)`)
  })

  it('fills in tokens ui.css doesn’t have yet and reads only its tokens layer', () => {
    const root = join(dir, 'stub')
    mkdirSync(join(root, 'src', 'kit'), { recursive: true })
    writeFileSync(
      join(root, 'src', 'kit', 'ui.css'),
      `@layer atelier.tokens {\n  /* a { brace } in a comment */\n  :root {\n    --text-primary: #111;\n    --font: 'Inter Variable', sans-serif;\n    --shadow-sm: 0 1px 2px #0002;\n  }\n}\n@layer atelier.base {\n  body { color: red; }\n}\n`,
    )
    cpSync(join(ROOT, 'src', 'kit', 'tailwind.css'), join(root, 'src', 'kit', 'tailwind.css'))
    symlinkSync(join(ROOT, 'node_modules'), join(root, 'node_modules'), 'junction')
    const css = vendor.tailwindTheme(root)
    expect(css).toContain('--brand: var(--text-primary);')
    expect(css).toContain('--tone-violet:')
    expect(css).toContain('--shadow-sm: 0 1px 2px #0002;')
    expect(css).not.toContain('color: red')
    writeFileSync(join(root, 'src', 'kit', 'ui.css'), ':root { --text-primary: #111; }\n')
    expect(() => vendor.tailwindTheme(root)).toThrow(/atelier\.tokens/)
  })
})
