/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false },
  session: { fromPartition: () => ({}) },
}))

import { alignLines, clearCompiled, compileProblems, compileTailwind, findImports, maskCode, rewriteImports, setOxcLoader, tailwindCandidates, transformEngine, transformModule } from '../src/main/packs/compile'

// React apps compile with oxc-transform (Rust) when its native binding loads, and with sucrase where it
// doesn't (src/main/packs/compile.ts). These check oxc's output, that lines in errors and in the
// compiled code are the source's, the fallback, and the Tailwind class scan.

const oxc = createRequire(import.meta.url)('oxc-transform') as typeof import('oxc-transform')
/** Code as oxc prints it, so two texts compare by what they do, not by their layout. */
const printed = (code: string): string => oxc.transformSync('x.js', code, { sourceType: 'module' }).code

beforeEach(() => clearCompiled())
afterEach(() => setOxcLoader(null))

const lineOf = (code: string, needle: string): number => code.slice(0, code.indexOf(needle)).split('\n').length

describe('compiling with oxc-transform', () => {
  it('is the engine here, by name and version', () => {
    expect(transformEngine()).toMatch(/^oxc-transform \d+\.\d+\.\d+$/)
  })

  it('compiles TSX: automatic JSX, enums, satisfies, generics, import type', () => {
    const src = [
      "import { useState, type ReactNode } from 'react'",
      "import type { Row } from './types'",
      'enum Tone { Calm, Loud = "loud" }',
      'const sizes = { sm: 8, lg: 12 } satisfies Record<string, number>',
      'export function List<T,>({ items, render }: { items: T[]; render: (t: T) => ReactNode }) {',
      '  const [open] = useState<boolean>(false)',
      '  return <ul data-open={open}>{items.map((t, i) => <li key={i}>{render(t)}</li>)}</ul>',
      '}',
      'export const pick = <K extends keyof typeof sizes>(k: K): number => sizes[k]',
      'export const loud = Tone.Loud as string',
      'export type { Row }',
      '',
    ].join('\n')
    const out = transformModule('app/src/List.tsx', src)
    expect(out.errors).toEqual([])
    const code = out.code as string
    expect(code).toContain('from "react/jsx-runtime"')
    expect(code).not.toMatch(/import type|type ReactNode|satisfies|<T,>|<boolean>|: number|as string|\.\/types/)
    expect(code).toMatch(/Tone\["Calm"\] = 0/)
    expect(code).toMatch(/_jsx\("li", \{/)
    // Lines are the source's.
    expect(lineOf(code, 'export function List')).toBe(5)
    expect(lineOf(code, 'useState(false)')).toBe(6)
    expect(lineOf(code, 'export const pick')).toBe(9)
    expect(lineOf(code, 'export const loud')).toBe(10)
  })

  it('compiles .ts and .jsx by their own rules, and leaves modern JavaScript as it is', () => {
    expect(transformModule('app/src/x.ts', 'export const n: number = 1 as number\nexport const f = async (a?: string) => a?.length ?? 0\n').code).toBe('export const n = 1;\nexport const f = async (a) => a?.length ?? 0;\n')
    expect(transformModule('app/src/x.jsx', 'export const v = <b>hi</b>\n').code).toContain('jsx-runtime')
    expect(transformModule('app/src/x.jsx', 'export const v: number = 1\n').errors).toHaveLength(1)
  })

  it('names the line of a mistake, with where a tag was opened', () => {
    const [problem] = compileProblems('app/src/A.tsx', "import { useState } from 'react'\nexport function A() {\n  return (\n    <div><span>hi</div>\n  )\n}\n")
    expect(problem).toBe("app/src/A.tsx:4: Expected corresponding JSX closing tag for 'span'. (opened at line 4)")
    expect(compileProblems('app/src/B.ts', 'export const n = 1\nconst x: = 5\n')).toEqual(['app/src/B.ts:2: Unexpected token'])
    expect(compileProblems('app/src/C.ts', 'let a = 1\nlet a = 2\n')).toEqual(['app/src/C.ts:1: Identifier `a` has already been declared (it can not be redeclared at line 2)'])
  })

  it('counts lines right after text that isn’t ASCII', () => {
    const [problem] = compileProblems('app/src/D.tsx', 'const s = "héllo 😀 wörld — ✓"\nconst t = "naïve"\nexport const x = <div>{s</div>\n')
    expect(problem).toMatch(/^app\/src\/D\.tsx:3: /)
  })

  it('still says JSX needs a .tsx file', () => {
    expect(compileProblems('app/src/view.ts', 'export const v = <div>hi</div>\n')[0]).toMatch(/^app\/src\/view\.ts:1: .*JSX needs a \.tsx file/)
  })

  it('puts a missing import’s problem on its source line', () => {
    const src = "import { useState } from 'react'\nimport type { X } from './x'\n\n// the card\nimport { Card } from './card'\nexport const A = () => <Card />\n"
    const code = transformModule('app/src/A.tsx', src).code as string
    const { errors } = rewriteImports(code, { from: 'app/src/A.tsx', root: 'app', exists: () => false, kitBase: '/__atelier/kit/1', lucide: null, dateFns: () => false })
    expect(errors.map((e) => e.line)).toEqual([5])
  })
})

describe('keeping lines', () => {
  it('moves lines down to their source line and joins what would land past it, without changing what the code does', () => {
    const src = [
      "import { a } from './a'",
      '',
      '/** Kept. */',
      'enum E { A, B, C }',
      'export class K {',
      '  constructor(private x: number, public y = 2) {}',
      '}',
      'const t = `one',
      '${a}',
      'three`',
      '// a note',
      'export const z = E.B + t.length',
      '',
    ].join('\n')
    const raw = oxc.transformSync('k.ts', src, { sourcemap: true })
    const aligned = alignLines(raw.code, raw.map?.mappings ?? '')
    expect(printed(aligned)).toBe(printed(raw.code))
    expect(lineOf(aligned, 'export class K')).toBe(5)
    expect(lineOf(aligned, 'export const z')).toBe(12)
    // A template's lines stay its own.
    expect(aligned).toContain('`one\n${a}\nthree`')
  })

  it('never joins a line onto a // comment', () => {
    const code = 'const a = 1; // one\nconst b = 2;\n'
    const breaks: Array<[number, string]> = []
    maskCode(code, (at, kind) => breaks.push([at, kind]))
    expect(breaks).toEqual([[code.indexOf('\n'), 'comment']])
    // Both lines from source line 1: the second would join, but the comment holds it.
    expect(alignLines(code, 'AAAA;AACA')).toBe(code)
  })

  it('masks code as before', () => {
    expect(maskCode('const s = "a\\"b" // c\nconst t = `x${y}z`\n')).toBe('const s = "    "     \nconst t = ` ${y} `\n')
    expect(findImports("import x from './x' // y\nconst z = '/* not */'\n").map((i) => i.spec)).toEqual(['./x'])
  })
})

describe('without the native binding', () => {
  it('compiles with sucrase, says so once, and keys what it keeps by that engine', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    setOxcLoader(() => {
      throw new Error('Cannot find native binding.')
    })
    expect(transformEngine()).toMatch(/^sucrase /)
    const out = transformModule('app/src/A.tsx', "import { useState } from 'react'\ntype P = { n: number }\nexport const A = ({ n }: P) => <b>{useState(n)[0]}</b>\n")
    expect(out.errors).toEqual([])
    expect(out.code).toContain('react/jsx-runtime')
    expect(out.code?.split('\n')).toHaveLength(4)
    expect(compileProblems('app/src/B.tsx', 'export const a = 1\nconst b = <div>\nlet c = 2\n')[0]).toMatch(/^app\/src\/B\.tsx:\d: /)
    transformModule('app/src/C.tsx', 'export const c = <i />\n')
    expect(warn.mock.calls.filter(([m]) => String(m).includes('didn’t load'))).toHaveLength(1)
    warn.mockRestore()
  })

  it('uses sucrase for a file the engine itself fails on', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    setOxcLoader(() => ({ transformSync: () => { throw new Error('panicked') } }))
    expect(transformModule('app/src/A.tsx', 'export const a = <i />\n').code).toContain('jsx-runtime')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('compiled with sucrase instead'))
    warn.mockRestore()
  })
})

describe('the Tailwind class scan', () => {
  // shadcn's button and friends: arbitrary variants with quotes, brackets and functions inside.
  const BUTTON = "const buttonVariants = cva(\"inline-flex items-center gap-2 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0\", {\n  variants: { size: { default: 'h-9 px-4 py-2 has-[>svg]:px-3', sm: \"h-8 rounded-md gap-1.5 px-3 has-[>svg]:px-2.5\" } },\n})"
  const OTHERS = [
    '<div className="w-[calc(var(--sidebar-width)-1rem)] max-h-(--radix-select-content-available-height) origin-(--radix-select-content-transform-origin) grid-cols-[repeat(3,minmax(0,1fr))]" />',
    'clsx({ hidden: !open }, `px-2 ${on ? "bg-accent text-accent-foreground" : "opacity-50"} py-1`)',
    "<p>Don't <a className=\"underline underline-offset-4\">sign up</a> if it's late</p>",
    '["[&>svg]:size-3 text-xs", "data-[state=open]:bg-accent"]',
  ]

  it('keeps arbitrary values and variants whole, quotes, brackets and functions inside', () => {
    const c = new Set(tailwindCandidates([BUTTON, ...OTHERS]))
    for (const want of [
      "[&_svg:not([class*='size-'])]:size-4",
      '[&_svg]:pointer-events-none',
      'has-[>svg]:px-3',
      'has-[>svg]:px-2.5',
      'w-[calc(var(--sidebar-width)-1rem)]',
      'max-h-(--radix-select-content-available-height)',
      'origin-(--radix-select-content-transform-origin)',
      'grid-cols-[repeat(3,minmax(0,1fr))]',
      'hidden',
      'bg-accent',
      'opacity-50',
      'underline-offset-4',
      '[&>svg]:size-3',
      'data-[state=open]:bg-accent',
    ])
      expect(c, want).toContain(want)
  })

  it('builds their rules', async () => {
    const out = await compileTailwind('app/src/app.css', '@import "tailwindcss";\n', tailwindCandidates([BUTTON, ...OTHERS]), null)
    const css = 'css' in out ? out.css : ''
    const rule = (selector: string): string => {
      const at = css.indexOf(`${selector} {`)
      return at < 0 ? '' : css.slice(at, css.indexOf('}', at))
    }
    expect(rule(String.raw`.\[\&_svg\:not\(\[class\*\=\'size-\'\]\)\]\:size-4 svg:not([class*='size-'])`)).toContain('width: calc(var(--spacing) * 4);')
    expect(rule(String.raw`.has-\[\>svg\]\:px-3:has( > svg)`)).toContain('padding-inline: calc(var(--spacing) * 3);')
    expect(rule(String.raw`.w-\[calc\(var\(--sidebar-width\)-1rem\)\]`)).toContain('width: calc(var(--sidebar-width) - 1rem);')
    expect(rule(String.raw`.max-h-\(--radix-select-content-available-height\)`)).toContain('max-height: var(--radix-select-content-available-height);')
    expect(css).toContain('.hidden {')
    expect(css).toContain('.underline-offset-4 {')
  })
})
