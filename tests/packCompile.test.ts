/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false },
  session: { fromPartition: () => ({}) },
}))

import { PACK_APP_BUILDS, PACK_MANIFEST_FILE, packAppAt, type PackApp, type PackManifest } from '@shared/packs'
import {
  clearCompiled,
  compileCounts,
  compileProblems,
  compileProblemsAsync,
  cssSyntaxProblems,
  errorModule,
  errorStylesheet,
  exportedNames,
  findImports,
  localImportProblems,
  parseLucideExports,
  rebaseCssUrls,
  rewriteImports,
  serveReactFile,
  tailwindCandidates,
  transformModule,
  withKitTheme,
  type ImportContext,
  type ReactAppFiles,
} from '../src/main/packs/compile'
import { isReviewedCode, validatePack, type PackFiles } from '../src/main/packs/manifest'
import { packContentType, servePack, type PackFileSource } from '../src/main/packs/sandbox'

// React apps (docs/apps.md › React apps): Atelier compiles an app's TSX and
// Tailwind as it serves them. A kit folder of our own stands in for the built
// kit (scripts/kit/vendor.mjs), so these don't depend on it.

const kitDir = mkdtempSync(join(tmpdir(), 'atelier-pack-compile-kit-'))
const put = (rel: string, text: string): void => {
  const full = join(kitDir, ...rel.split('/'))
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, text)
}
put('1/lucide-react/exports.json', JSON.stringify({ ArrowRight: 'icons/arrow-right.js', ArrowRightIcon: 'icons/arrow-right.js', LucideArrowRight: 'icons/arrow-right.js', Check: 'icons/check.js', LucideProvider: 'context.js', createLucideIcon: 'createLucideIcon.js', icons: 'icons/index.js' }))
put('1/date-fns/format.js', 'export function format() {}\nexport default format\n')
put('1/date-fns/addDays.js', 'export function addDays() {}\nexport default addDays\n')
put('1/date-fns/index.js', "export * from './format.js'\n")
put('1/atelier-kit/tailwind.css', '@theme inline {\n  --color-primary: var(--brand);\n  --color-primary-foreground: var(--brand-ink);\n  --color-muted-foreground: var(--text-secondary);\n}\n:root { --brand: #1d1d1b; }\n')
put('1/atelier-kit/fonts/geist.css', "@font-face {\n  font-family: 'Geist';\n  src: url(/__atelier/kit/1/atelier-kit/fonts/geist.woff2) format('woff2');\n}\n")
put('1/tw-animate-css/tw-animate.css', '@utility animate-in {\n  animation: enter 150ms;\n}\n')
afterAll(() => rmSync(kitDir, { recursive: true, force: true }))
beforeEach(() => clearCompiled())

/** The kit fixture as the sandbox hands it to the compiler: `<path>` under kit 1. */
const kitFile = (rel: string): string => join(kitDir, '1', ...rel.split('/').filter(Boolean))

const ctx = (files: string[], from = 'app/src/App.tsx'): ImportContext => ({
  from,
  root: 'app',
  exists: (p) => files.includes(p),
  kitBase: '/__atelier/kit/1',
  lucide: parseLucideExports({ ArrowRight: 'icons/arrow-right.js', Check: 'icons/check.js', LucideProvider: 'context.js', createLucideIcon: 'createLucideIcon.js', icons: 'icons/index.js' }),
  dateFns: (n) => n === 'format' || n === 'addDays',
})

describe('compiling TS and JSX', () => {
  it('turns TSX into JavaScript with the automatic JSX runtime, types gone, lines kept', () => {
    const src = "import { useState } from 'react'\ntype P = { n: number }\nexport function App({ n }: P) {\n  const [c] = useState<number>(n)\n  return <div className=\"p-4\">{c}</div>\n}\n"
    const out = transformModule('app/src/App.tsx', src)
    expect(out.errors).toEqual([])
    expect(out.code).toContain('from "react/jsx-runtime"')
    expect(out.code).not.toMatch(/type P|: P|<number>/)
    expect(out.code?.split('\n').length).toBe(src.split('\n').length)
  })

  it('compiles .ts without JSX and .jsx without types', () => {
    expect(transformModule('app/src/x.ts', 'export const n: number = 1 as number\n').code).toContain('export const n = 1')
    expect(transformModule('app/src/x.jsx', 'export const v = <b>hi</b>\n').code).toContain('jsx-runtime')
  })

  it('reports a syntax error as file:line: message', () => {
    // The <div> left open on line 2.
    expect(compileProblems('app/src/App.tsx', 'export const a = 1\nconst b = <div>\nlet c = 2\n')).toEqual([expect.stringMatching(/^app\/src\/App\.tsx:2: /)])
    expect(compileProblems('app/src/App.tsx', 'export const a = <div />\n')).toEqual([])
  })

  it('says JSX needs a .tsx file', () => {
    const [problem] = compileProblems('app/src/view.ts', 'export const v = <div>hi</div>\n')
    expect(problem).toMatch(/^app\/src\/view\.ts:1: .*JSX needs a \.tsx file/)
  })

  it('keeps what it compiled, by the engine, the path and the text', () => {
    const before = compileCounts.transform
    transformModule('app/src/a.tsx', 'export const a = <i />\n')
    transformModule('app/src/a.tsx', 'export const a = <i />\n')
    expect(compileCounts.transform - before).toBe(1)
    transformModule('app/src/a.tsx', 'export const a = <b />\n')
    expect(compileCounts.transform - before).toBe(2)
  })
})

describe('checking local imports as files are written', () => {
  const pack = (files: Record<string, string>) => ({ exists: (p: string) => p in files, read: (p: string) => files[p] ?? null })
  const FILES = {
    'app/src/lib/utils.ts': 'export function cn(...a: string[]) { return a.join(" ") }\nexport type Tone = "gray"\nexport const tones = {}\n',
    'app/src/components/ui/button.tsx': 'export function Button() { return <button /> }\n',
    'app/src/App.tsx': 'export default function App() { return null }\n',
    'app/src/all.ts': 'export * from "./lib/utils"\n',
    'app/src/app.css': '@import "tailwindcss";\n',
  }

  it('says when a relative or @/ import names no file, at its line', () => {
    const code = "import { cn } from '@/lib/utils'\nimport { Card } from '@/components/ui/card'\nimport { x } from './missing'\nexport const a = cn('a')\nexport const b = [Card, x]\n"
    expect(compileProblems('app/src/Page.tsx', code, pack(FILES))).toEqual([
      expect.stringMatching(/^app\/src\/Page\.tsx:2: can't find "@\/components\/ui\/card" in the pack/),
      expect.stringMatching(/^app\/src\/Page\.tsx:3: can't find "\.\/missing" in the pack/),
    ])
    // Without the pack's files, only the file itself is checked.
    expect(compileProblems('app/src/Page.tsx', code)).toEqual([])
  })

  it('says when the file doesn’t export a name or has no default, and leaves types, namespaces and export * alone', () => {
    const code = [
      "import { cn, tones, cx, type Tone } from '@/lib/utils'",
      "import Button from '@/components/ui/button'",
      "import App from './App'",
      "import * as utils from './lib/utils'",
      "import { whatever } from './all'",
      "import './app.css'",
      "export const t: Tone = 'gray'",
      'export const all = [cn, tones, cx, Button, App, utils, whatever]',
      '',
    ].join('\n')
    expect(compileProblems('app/src/Page.tsx', code, pack(FILES))).toEqual([
      'app/src/Page.tsx:1: "@/lib/utils" doesn\'t export "cx" (it exports cn, tones)',
      expect.stringMatching(/^app\/src\/Page\.tsx:2: "@\/components\/ui\/button" has no default export \(it exports Button\): import a name in braces, as in import \{ Button \}/),
    ])
  })

  it('takes the app folder from the caller when its files aren’t under src/', () => {
    const files = pack({ 'game/lib/a.ts': 'export const a = 1\n' })
    expect(localImportProblems('game/main.ts', "import { a } from '@/lib/a'\nconsole.log(a)\n", { ...files, root: 'game' }).map((e) => e.message)).toEqual([expect.stringMatching(/can't find "@\/lib\/a"/)])
    expect(localImportProblems('game/main.ts', "import { a } from './lib/a'\nconsole.log(a)\n", files)).toEqual([])
  })
})

describe('finding imports', () => {
  it('finds static, re-export and dynamic imports, and nothing in strings, comments, templates or regexes', () => {
    const code = [
      'import React, { useState as useS } from "react";',
      "import './app.css'",
      '// import x from "./comment"',
      'const s = "import y from \'./string\'"',
      'const t = `import z from "./template" ${await import("./inside")}`',
      'const r = /import q from "\\.\\/regex"/',
      "export { a } from './a'",
      'export * from "./b"',
      'const lazy = () => import("./lazy")',
      'obj.import("./not")',
    ].join('\n')
    expect(findImports(code).map((i) => [i.kind, i.spec, i.line])).toEqual([
      ['import', 'react', 1],
      ['import', './app.css', 2],
      ['dynamic', './inside', 5],
      ['export', './a', 7],
      ['export', './b', 8],
      ['dynamic', './lazy', 9],
    ])
  })
})

describe('rewriting imports', () => {
  const files = ['app/src/App.tsx', 'app/src/components/ui/button.tsx', 'app/src/lib/utils.ts', 'app/src/hooks/index.ts', 'app/src/app.css', 'app/src/data.json', 'app/src/logo.svg']

  it('resolves relative imports by probing the pack, and @/ to the app’s src/', () => {
    const code = "import { Button } from './components/ui/button'\nimport { cn } from '@/lib/utils'\nimport { useX } from './hooks'\nimport { u } from './lib/utils.js'\n"
    const out = rewriteImports(code, ctx(files))
    expect(out.errors).toEqual([])
    expect(out.code).toBe('import { Button } from "/app/src/components/ui/button.tsx"\nimport { cn } from "/app/src/lib/utils.ts"\nimport { useX } from "/app/src/hooks/index.ts"\nimport { u } from "/app/src/lib/utils.ts"\n')
  })

  it('points named lucide-react imports at one file each, the rest at the whole set', () => {
    const out = rewriteImports("import { ArrowRight, Check as Tick, LucideProvider, icons } from 'lucide-react'\n", ctx(files)).code
    expect(out).toContain('import ArrowRight from "/__atelier/kit/1/lucide-react/icons/arrow-right.js";')
    expect(out).toContain('import Tick from "/__atelier/kit/1/lucide-react/icons/check.js";')
    expect(out).toContain('import { LucideProvider } from "/__atelier/kit/1/lucide-react/context.js";')
    expect(out).toContain('import { icons } from "lucide-react";')
    expect(out.split('\n').length).toBe(2)
  })

  it('points named date-fns imports at their files', () => {
    const out = rewriteImports("import { format, addDays as add, isWeekend } from 'date-fns'\n", ctx(files)).code
    expect(out).toContain('import { format } from "/__atelier/kit/1/date-fns/format.js";')
    expect(out).toContain('import { addDays as add } from "/__atelier/kit/1/date-fns/addDays.js";')
    expect(out).toContain('import { isWeekend } from "date-fns";')
  })

  it('points a date-fns or lucide-react subpath at its file, as a bundler would find it', () => {
    const out = rewriteImports("import { enUS } from 'date-fns/locale/en-US'\nimport format from 'date-fns/format'\nimport House from 'lucide-react/icons/house'\nimport { nl } from 'date-fns/locale'\n", ctx(files)).code
    expect(out).toContain('import { enUS } from "/__atelier/kit/1/date-fns/locale/en-US.js"')
    expect(out).toContain('import format from "/__atelier/kit/1/date-fns/format.js"')
    expect(out).toContain('import House from "/__atelier/kit/1/lucide-react/icons/house.js"')
    // date-fns/locale is in the import map as it is.
    expect(out).toContain("import { nl } from 'date-fns/locale'")
  })

  it('adds an imported stylesheet once and waits for it', () => {
    const out = rewriteImports("import './app.css'\nimport React from 'react'\n", ctx(files)).code
    expect(out).toMatch(/^await \(globalThis\[Symbol\.for\("atelier\.styles"\)\] \?\?= .*\)\("\/app\/src\/app\.css"\);\nimport React from 'react'\n$/)
  })

  it('gives JSON its import attribute and other files their address', () => {
    const out = rewriteImports("import data from './data.json'\nimport logo from './logo.svg'\n", ctx(files)).code
    expect(out).toBe('import data from "/app/src/data.json" with { type: "json" }\nconst logo = "/app/src/logo.svg";\n')
  })

  it('maps old package names to the kit’s', () => {
    const out = rewriteImports("import { motion } from 'framer-motion'\nimport * as DialogPrimitive from '@radix-ui/react-dialog'\nimport { Slot } from '@radix-ui/react-slot'\n", ctx(files)).code
    expect(out).toContain('import { motion } from "motion/react"')
    expect(out).toContain('import { Dialog as DialogPrimitive } from "radix-ui";')
    expect(out).toContain('import { Slot as __radixSlot } from "radix-ui"; const { Slot } = __radixSlot;')
  })

  it('leaves bare imports and the kit’s own addresses for the import map', () => {
    const code = "import { createRoot } from 'react-dom/client'\nimport { toast } from 'sonner'\nimport { icon } from '/__atelier/kit/1/atelier-kit/icons.js'\n"
    expect(rewriteImports(code, ctx(files))).toEqual({ code, errors: [] })
  })

  it('reports an import of a file that isn’t there, at its line', () => {
    const out = rewriteImports("import React from 'react'\nimport { Card } from './components/card'\n", ctx(files))
    expect(out.errors).toEqual([{ file: 'app/src/App.tsx', line: 2, message: expect.stringContaining('can\'t find "./components/card"') }])
  })

  it('refuses a stylesheet imported for its classes (CSS modules)', () => {
    expect(rewriteImports("import styles from './app.css'\n", ctx(files)).errors[0]?.message).toMatch(/is a stylesheet/)
  })
})

describe('the error module and stylesheet', () => {
  it('throws the problem, naming the file and line, and shows it on the page', () => {
    const code = errorModule([{ file: 'app/src/App.tsx', line: 12, message: 'Unexpected token' }])
    expect(code).toContain('throw new Error(__atelierProblem)')
    expect(code).toContain('"app/src/App.tsx:12: Unexpected token"')
    expect(code).toContain("box.id = 'atelier-compile-error'")
    expect(() => new Function(code)).not.toThrow()
    let thrown: unknown
    try {
      new Function(code)()
    } catch (err) {
      thrown = err
    }
    expect((thrown as Error).message).toBe('app/src/App.tsx:12: Unexpected token')
  })

  it('declares the names its file exports, so the modules importing it still link and its own error is the one shown', () => {
    const source = "export function App() {\n  return <main>\n}\nexport const useThing = 1, other = 2\nexport { a as alias, b, type T }\nexport default App\nexport type P = { x: number }\nconst s = 'export const notThis = 1'\n"
    expect(exportedNames(source)).toEqual({ names: ['App', 'useThing', 'other', 'alias', 'b'], hasDefault: true })
    const code = errorModule([{ file: 'app/src/App.tsx', line: 3, message: 'Unexpected token' }], source)
    expect(code).toMatch(/throw new Error\(__atelierProblem\)\nexport let App, useThing, other, alias, b\nexport default undefined\n$/)
  })

  it('reads every name a declaration list exports, past types, values and patterns', () => {
    const source = [
      'export const A = f(1, 2), B = { x: [1, 2] }, C = () => {',
      '  const inner = 1, notExported = 2',
      '  return inner',
      '}',
      'export let m: Map<string, number> = new Map(), n: (a: number, b: string) => void = () => {}',
      'export var { p, q: renamed, r = 3, ...rest } = obj, [s, , t = 1, ...u] = list',
      'export const v = 1 +',
      '  2, w = 3',
      'export declare const x: string, y: number',
      'export const enum E { One }',
      'let notThis = 1, norThis = 2',
      'export const z = 1',
      'other(a, b)',
    ].join('\n')
    expect(exportedNames(source).names.sort()).toEqual(['A', 'B', 'C', 'E', 'm', 'n', 'p', 'r', 'renamed', 'rest', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z'].sort())
  })

  it('puts a stylesheet’s problem in its first rule, as text that reads back as JSON', () => {
    const css = errorStylesheet({ file: 'app/src/app.css', line: 3, message: 'Cannot apply unknown utility class `x"y\\z`' })
    const value = /--atelier-compile-error: (.*); \}/.exec(css.split('\n')[0] as string)?.[1] as string
    expect(JSON.parse(value)).toBe('app/src/app.css:3: Cannot apply unknown utility class `x"y\\z`')
  })
})

describe('Tailwind', () => {
  const app = (extra: Record<string, string> = {}): Map<string, Buffer> =>
    new Map(
      Object.entries({
        'app/index.html': '<!doctype html><html><head></head><body><div id="root" class="min-h-dvh"></div><script type="module" src="/src/main.tsx"></script></body></html>',
        'app/src/main.tsx': "import './app.css'\nimport { createRoot } from 'react-dom/client'\nimport { App } from './App'\ncreateRoot(document.getElementById('root')!).render(<App />)\n",
        'app/src/App.tsx': 'export function App() {\n  return <button className="bg-primary text-primary-foreground hover:bg-primary/90 [&>svg]:size-4 animate-in">Add</button>\n}\n',
        'app/src/app.css': '@import "tailwindcss";\n@import "atelier-kit/tailwind.css";\n@import "tw-animate-css";\n',
        ...extra,
      }).map(([k, v]) => [k, Buffer.from(v)]),
    )
  const filesOf = (pack: Map<string, Buffer>, stamp: string | null = null): ReactAppFiles => ({
    root: 'app',
    kitBase: '/__atelier/kit/1',
    exists: (p) => pack.has(p),
    read: (p) => pack.get(p) ?? null,
    list: () => [...pack.keys()],
    kitFile,
    stamp,
  })

  it('keeps the classes of every file when one of them is a big data file', () => {
    const words = `export const WORDS = [${Array.from({ length: 120_000 }, (_, i) => `"w${i}"`).join(',')}]`
    const c = tailwindCandidates([words, '<div className="bg-red-500 rounded-xl" />'])
    expect(c).toEqual(expect.arrayContaining(['bg-red-500', 'rounded-xl']))
  })

  it('splits class names out of code, keeping arbitrary values whole', () => {
    const c = tailwindCandidates(['<div className={cn("flex [&>svg]:size-4", on && "grid-cols-[repeat(3,1fr)]")}>'])
    expect(c).toEqual(expect.arrayContaining(['flex', '[&>svg]:size-4', 'grid-cols-[repeat(3,1fr)]']))
  })

  it('builds the classes an app uses, on the Atelier theme, with tw-animate-css', async () => {
    const pack = app()
    const out = await serveReactFile('app/src/app.css', pack.get('app/src/app.css') as Buffer, filesOf(pack))
    expect(out.type).toBe('text/css; charset=utf-8')
    expect(out.body).toMatch(/\.bg-primary \{\s*background-color: var\(--brand\);/)
    expect(out.body).toContain('.min-h-dvh')
    expect(out.body).toContain('.animate-in')
    expect(out.body).toContain('svg')
    expect(out.body).not.toContain('.bg-red-500')
  })

  it('reads any atelier-kit/ stylesheet from the kit, such as its fonts', async () => {
    const pack = app({ 'app/src/app.css': '@import "tailwindcss";\n@import "atelier-kit/fonts/geist.css";\n@import "atelier-kit/tailwind.css";\n' })
    const out = await serveReactFile('app/src/app.css', pack.get('app/src/app.css') as Buffer, filesOf(pack))
    expect(out.body).toContain("font-family: 'Geist'")
    expect(out.body).toContain('url(/__atelier/kit/1/atelier-kit/fonts/geist.woff2)')
  })

  it('builds again when a stylesheet it imports from elsewhere in the pack changes', async () => {
    const pack = app({ 'app/src/app.css': '@import "tailwindcss";\n@import "atelier-kit/tailwind.css";\n@import "/shared/theme.css";\n', 'shared/theme.css': '.brand-mark { color: red; }\n' })
    const css = pack.get('app/src/app.css') as Buffer
    expect((await serveReactFile('app/src/app.css', css, filesOf(pack))).body).toContain('color: red')
    pack.set('shared/theme.css', Buffer.from('.brand-mark { color: blue; }\n'))
    expect((await serveReactFile('app/src/app.css', css, filesOf(pack))).body).toContain('color: blue')
  })

  it('keeps a compiled stylesheet by its content and by the pack’s version', async () => {
    const pack = app()
    const css = pack.get('app/src/app.css') as Buffer
    const before = compileCounts.tailwind
    await serveReactFile('app/src/app.css', css, filesOf(pack))
    await serveReactFile('app/src/app.css', css, filesOf(pack))
    expect(compileCounts.tailwind - before).toBe(1)
    // A source changed: its class names may have, so it builds again.
    pack.set('app/src/App.tsx', Buffer.from('export const App = () => <p className="text-muted-foreground" />\n'))
    const changed = await serveReactFile('app/src/app.css', css, filesOf(pack))
    expect(compileCounts.tailwind - before).toBe(2)
    expect(changed.body).toContain('.text-muted-foreground')
    // With a version, the second request reads nothing at all.
    const read = vi.fn((p: string) => pack.get(p) ?? null)
    await serveReactFile('app/src/app.css', css, { ...filesOf(pack, 'v1'), read })
    read.mockClear()
    await serveReactFile('app/src/app.css', css, { ...filesOf(pack, 'v1'), read })
    expect(read).not.toHaveBeenCalled()
  })

  it('serves a stylesheet Tailwind refuses as one that says why, and remembers it for compileProblems', async () => {
    const bad = '@import "tailwindcss";\n@import "atelier-kit/tailwind.css";\n.card {\n  @apply bg-primary nonsense-class;\n}\n'
    const pack = app({ 'app/src/app.css': bad })
    expect(compileProblems('app/src/app.css', bad)).toEqual([])
    const out = await serveReactFile('app/src/app.css', Buffer.from(bad), filesOf(pack))
    expect(out.body).toMatch(/^:root \{ --atelier-compile-error: "app\/src\/app\.css:4: Cannot apply unknown utility class `nonsense-class`"/)
    expect(compileProblems('app/src/app.css', bad)).toEqual(['app/src/app.css:4: Cannot apply unknown utility class `nonsense-class`'])
  })

  it('checks a stylesheet’s syntax on every write, and Tailwind itself when asked', async () => {
    expect(compileProblems('app/src/app.css', '@import "tailwindcss";\n.a {\n  color: red;\n')).toEqual(['app/src/app.css:2: Missing closing } for the { here'])
    expect(cssSyntaxProblems('a.css', '.a { content: "x; }\n')[0]?.message).toMatch(/Unterminated string/)
    expect(cssSyntaxProblems('a.css', '.a { }\n}\n')[0]).toEqual({ file: 'a.css', line: 2, message: 'Missing opening {' })
    expect(cssSyntaxProblems('a.css', '@tailwind base;\n')[0]?.message).toMatch(/Tailwind 4 starts with @import "tailwindcss"/)
    expect(compileProblems('app/src/plain.css', '.a {')).toEqual([])
    expect(await compileProblemsAsync('app/src/app.css', '@import "tailwindcss";\n@import "atelier-kit/tailwind.css";\n.x { @apply bg-primary; }\n', { kitFile })).toEqual([])
    // The kit's theme goes in by itself; without a kit, the theme's names are unknown.
    expect(await compileProblemsAsync('app/src/app.css', '@import "tailwindcss";\n.x { @apply bg-primary; }\n', { kitFile })).toEqual([])
    expect(await compileProblemsAsync('app/src/app.css', '@import "tailwindcss";\n.x { @apply bg-primary; }\n', { kitFile: () => null })).toEqual(['app/src/app.css:2: Cannot apply unknown utility class `bg-primary`'])
    expect(await compileProblemsAsync('app/src/app.css', '@import "tailwindcss";\n@plugin "@tailwindcss/typography";\n', { kitFile })).toEqual([expect.stringMatching(/^app\/src\/app\.css:2: @plugin and @config load JavaScript/)])
  })

  it('adds the kit’s theme right after tailwindcss when the app leaves it out, and the app’s own @theme still wins', async () => {
    expect(withKitTheme('@import "tailwindcss";\n.a {}\n')).toBe('@import "tailwindcss"; @import "atelier-kit/tailwind.css";\n.a {}\n')
    expect(withKitTheme('@import "tailwindcss/theme.css" layer(theme);\n@import "tailwindcss/utilities.css" layer(utilities);\n')).toBe('@import "tailwindcss/theme.css" layer(theme);\n@import "tailwindcss/utilities.css" layer(utilities); @import "atelier-kit/tailwind.css";\n')
    const both = '@import "tailwindcss";\n@import "atelier-kit/tailwind.css";\n'
    expect(withKitTheme(both)).toBe(both)
    expect(withKitTheme('/* @import "tailwindcss"; */\n.a {}\n')).toBe('/* @import "tailwindcss"; */\n.a {}\n')
    const pack = app({ 'app/src/app.css': '@import "tailwindcss";\n@theme inline {\n  --color-muted-foreground: #123456;\n}\n' })
    const out = await serveReactFile('app/src/app.css', pack.get('app/src/app.css') as Buffer, filesOf(pack))
    expect(out.body).toMatch(/\.bg-primary \{\s*background-color: var\(--brand\);/)
    pack.set('app/src/App.tsx', Buffer.from('export const App = () => <p className="text-muted-foreground" />\n'))
    const own = await serveReactFile('app/src/app.css', pack.get('app/src/app.css') as Buffer, filesOf(pack))
    expect(own.body).toMatch(/\.text-muted-foreground \{\s*color: #123456;/)
  })

  it('rebases url()s in a stylesheet imported from another folder', async () => {
    expect(rebaseCssUrls('a { background: url(./bg.png) } b { src: url("../fonts/x.woff2?v=2") } c { x: url(data:image/png;base64,AA) url(/abs.png) url(https://e.com/a.png) url(#f) }', 'app/src/styles', 'app/src')).toBe(
      'a { background: url("./styles/bg.png") } b { src: url("./fonts/x.woff2?v=2") } c { x: url(data:image/png;base64,AA) url(/abs.png) url(https://e.com/a.png) url(#f) }',
    )
    expect(rebaseCssUrls('@import url("./more.css");\n', 'app/src/styles', 'app/src')).toBe('@import url("./more.css");\n')
    expect(rebaseCssUrls("a { b: url('./x.png') }", 'app', 'app')).toBe("a { b: url('./x.png') }")
    const pack = app({
      'app/src/app.css': '@import "tailwindcss";\n@import "./styles/fonts.css";\n',
      'app/src/styles/fonts.css': "@font-face {\n  font-family: 'Brand';\n  src: url('../../fonts/brand.woff2') format('woff2');\n}\n.hero { background: url(./hero.png); }\n",
    })
    const out = await serveReactFile('app/src/app.css', pack.get('app/src/app.css') as Buffer, filesOf(pack))
    expect(out.body).toContain("url('../fonts/brand.woff2')")
    expect(out.body).toContain('url("./styles/hero.png")')
  })

  it('never reads files outside the pack, tailwindcss or the kit', async () => {
    const pack = app({ 'app/src/app.css': '@import "tailwindcss";\n@import "../../../../../etc/hosts";\n' })
    const out = await serveReactFile('app/src/app.css', pack.get('app/src/app.css') as Buffer, filesOf(pack))
    expect(out.body).toMatch(/--atelier-compile-error: "app\/src\/app\.css:2: Can't find/)
  })
})

describe('serving a React app', () => {
  const manifestFor = (app: Partial<PackApp>): PackManifest => ({
    format: 'atelier-pack',
    manifestVersion: 2,
    id: 'habits',
    name: 'Habits',
    version: '1.0.0',
    description: 'Habits, day by day.',
    author: { name: 'Test' },
    permissions: {},
    contributes: { apps: [{ id: 'main', name: 'Habits', build: 'react', ...app } as PackApp] },
  } as unknown as PackManifest)
  const files = (over: Record<string, string> = {}): PackFiles =>
    new Map(
      Object.entries({
        [PACK_MANIFEST_FILE]: JSON.stringify(manifestFor({})),
        'app/index.html': '<!doctype html><html><head><title>Habits</title><link rel="stylesheet" href="/src/app.css"></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>',
        'app/src/main.tsx': "import { createRoot } from 'react-dom/client'\nimport { App } from './App'\nimport './app.css'\ncreateRoot(document.getElementById('root')!).render(<App />)\n",
        'app/src/App.tsx': "import { Check } from 'lucide-react'\nimport { format } from 'date-fns'\nexport function App(): JSX.Element {\n  return <main className=\"flex gap-4 bg-primary\"><Check />{format(new Date(), 'PP')}</main>\n}\n",
        'app/src/app.css': '@import "tailwindcss";\n@import "atelier-kit/tailwind.css";\n',
        ...over,
      }).map(([k, v]) => [k, Buffer.from(v)]),
    )

  it('accepts a react app, with kit 1 when it names none', () => {
    expect(PACK_APP_BUILDS).toContain('react')
    const check = validatePack(files())
    expect(check.ok ? check.pack.manifest.contributes.apps?.[0] : check.problems).toMatchObject({ build: 'react', kit: 1 })
  })

  it('holds its sources to the readable-code rules, and the review shows them', () => {
    const check = validatePack(files({ 'app/src/App.tsx': `export const x = [${'1,'.repeat(3000)}]\n` }))
    expect(check.ok ? '' : check.problems.join('\n')).toMatch(/app\/src\/App\.tsx: looks minified/)
    for (const p of ['app/src/App.tsx', 'app/src/x.ts', 'app/src/x.jsx', 'app/src/x.mts']) expect(isReviewedCode(p)).toBe(true)
    expect(isReviewedCode('app/src/app.css')).toBe(false)
  })

  it('serves TS and JSX as JavaScript', () => {
    for (const p of ['a.tsx', 'a.ts', 'a.jsx', 'a.mts']) expect(packContentType(p)).toBe('text/javascript; charset=utf-8')
  })

  it('serves the page with the kit’s import map, modules compiled and rewritten, and Tailwind built, under a CSP without eval', async () => {
    const pack = files()
    const check = validatePack(pack)
    if (!check.ok) throw new Error(check.problems.join('\n'))
    const apps = check.pack.manifest.contributes.apps ?? []
    const map = '{"imports":{"react":"/__atelier/kit/1/react/react.js"}}'
    const src: PackFileSource = {
      file: (_i, p) => pack.get(p) ?? null,
      list: () => [...pack.keys()],
      appAt: (_i, p) => packAppAt(apps, p) ?? (pack.has(p) ? null : (apps[0] ?? null)),
      kit: (p) => join(kitDir, ...p.split('/')),
      kitImportMap: (major) => (major === 1 ? map : null),
      toolHost: () => null,
    }
    const page = await servePack(src, 'habits', 'atelier-pack://habits/app/index.html', 'draft', null, 'text/html')
    expect(await page.text()).toContain(`<script type="importmap">${map}</script>`)
    const csp = page.headers.get('content-security-policy') ?? ''
    expect(csp).not.toContain("'unsafe-eval'")
    expect(csp).toContain("font-src 'self' data:")
    expect(csp).toMatch(/script-src 'self'/)

    // The page asks for /src/main.tsx: in a pack with one app, that's the app's.
    const main = await servePack(src, 'habits', 'atelier-pack://habits/src/main.tsx', 'draft', null, '*/*')
    expect(main.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    const mainCode = await main.text()
    expect(mainCode).toContain('from "/app/src/App.tsx"')
    expect(mainCode).toContain('("/app/src/app.css");')
    expect(mainCode).toContain('from "react/jsx-runtime"')

    const appCode = await (await servePack(src, 'habits', 'atelier-pack://habits/app/src/App.tsx', 'draft')).text()
    expect(appCode).toContain('import Check from "/__atelier/kit/1/lucide-react/icons/check.js";')
    expect(appCode).toContain('import { format } from "/__atelier/kit/1/date-fns/format.js";')
    expect(appCode).not.toContain('JSX.Element')

    const css = await servePack(src, 'habits', 'atelier-pack://habits/src/app.css', 'draft')
    expect(css.headers.get('content-type')).toBe('text/css; charset=utf-8')
    expect(await css.text()).toMatch(/\.bg-primary \{\s*background-color: var\(--brand\);/)
  })

  it('serves a source that doesn’t compile as a module that throws', async () => {
    const pack = files({ 'app/src/App.tsx': 'export function App() {\n  return <main>\n}\n' })
    const apps = [{ id: 'main', name: 'Habits', root: 'app', entry: 'index.html', build: 'react', kind: 'tool', kit: 1 } as PackApp]
    const src: PackFileSource = { file: (_i, p) => pack.get(p) ?? null, appAt: (_i, p) => packAppAt(apps, p), toolHost: () => null }
    const res = await servePack(src, 'habits', 'atelier-pack://habits/app/src/App.tsx', 'draft')
    expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    const body = await res.text()
    expect(body).toMatch(/throw new Error\(__atelierProblem\)/)
    expect(body).toMatch(/app\/src\/App\.tsx:3: /)
  })

  it('leaves a kit app’s files as they are', async () => {
    const pack = new Map([['app/main.ts', Buffer.from('const a: number = 1\n')]])
    const apps = [{ id: 'main', name: 'Kit', root: 'app', entry: 'index.html', build: 'kit', kind: 'tool' } as PackApp]
    const src: PackFileSource = { file: (_i, p) => pack.get(p) ?? null, appAt: (_i, p) => packAppAt(apps, p), toolHost: () => null }
    expect(await (await servePack(src, 'kit', 'atelier-pack://kit/app/main.ts', 'draft')).text()).toBe('const a: number = 1\n')
  })
})
