/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false },
  session: { fromPartition: () => ({}) },
  ipcMain: { handle: () => undefined, on: () => undefined, removeHandler: () => undefined, off: () => undefined },
}))

import { PACK_MANIFEST_FILE, type PackManifest } from '@shared/packs'
import { compileProblems, compileTailwind, exportedNames, findImports, parseLucideExports, tailwindCandidates } from '../src/main/packs/compile'
import { validatePack } from '../src/main/packs/manifest'
import { REACT_STARTERS, STARTER_SUMMARIES, STARTERS, starterEntry, starterFiles } from '../src/main/packs/starters'
import { reactTemplateFiles } from '../src/main/packs/templates/react'
import { REACT_UI_COMPONENTS, REACT_UI_FILES } from '../src/main/packs/templates/shared'
import { atelierThemeCss, VITE_DEPENDENCIES, VITE_DEV_DEPENDENCIES, viteTemplateFiles } from '../src/main/packs/templates/vite'

// The starters a companion builds apps from and the project templates
// (docs/apps.md › Starters): each passes the pack rules as it is, every file
// compiles as Atelier serves it, the classes they use exist in Atelier's
// Tailwind theme, and the component set has the names the guidance uses.

const ROOT = join(__dirname, '..')
const KIT = join(ROOT, 'out', 'kit', '1')
const BASE = { id: 'starter-test', name: 'Field notes', description: 'A starter under test.' }
const text = (files: ReadonlyMap<string, Buffer | string>, path: string): string => files.get(path)?.toString() ?? ''

/** Every string literal's text (a double-quoted class list keeps the single quotes inside it), as Tailwind reads classes. */
function literals(code: string): string[] {
  const out: string[] = []
  for (let i = 0; i < code.length; i++) {
    const q = code[i]
    if (q !== '"' && q !== "'" && q !== '`') continue
    const end = code.indexOf(q, i + 1)
    if (end < 0) break
    out.push(code.slice(i + 1, end))
    i = end
  }
  return out
}

/** The names an import brings in, `A, { B, type C, D as E }` → A, B, type C, D; with `values`, without the types. */
function importedNames(clause: string, values = false): string[] {
  const typeOnly = /^type\s/.test(clause.trim())
  if (typeOnly && values) return []
  return clause
    .replace(/^\s*type\s+/, '')
    .replace(/[{}]/g, ',')
    .split(',')
    .map((n) => n.trim().split(/\s+as\s+/)[0]!.trim())
    .filter((n) => n && n !== '*' && !(values && n.startsWith('type ')))
    .map((n) => (typeOnly && !n.startsWith('type ') ? `type ${n}` : n))
}

/** Whether a module exports a name: a value, or a type (`type C`). */
const exports_ = (code: string, name: string): boolean =>
  name.startsWith('type ') ? new RegExp(`export (type|interface) ${name.slice(5)}\\b`).test(code) : exportedNames(code).names.includes(name)

/** A React starter's or template's app sources, by path. */
const sourcesOf = (files: ReadonlyMap<string, Buffer | string>): Array<[string, string]> => [...files].filter(([path]) => /\.(tsx?|css)$/.test(path)).map(([path, data]) => [path, data.toString()])

let dir: string
/** Atelier's Tailwind theme as the kit serves it, built from this checkout. */
let kitFile: (rel: string) => string | null

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'atelier-starters-'))
  const vendor = (await import(pathToFileURL(join(ROOT, 'scripts', 'kit', 'vendor.mjs')).href)) as { tailwindTheme(root: string): string }
  // A kit as out/kit/<major> is, with the theme and tw-animate-css.
  const major = join(dir, 'out', 'kit', '1')
  mkdirSync(join(major, 'atelier-kit'), { recursive: true })
  mkdirSync(join(major, 'tw-animate-css'), { recursive: true })
  writeFileSync(join(major, 'atelier-kit', 'tailwind.css'), vendor.tailwindTheme(ROOT))
  writeFileSync(join(major, 'tw-animate-css', 'tw-animate.css'), readFileSync(join(ROOT, 'node_modules', 'tw-animate-css', 'dist', 'tw-animate.css')))
  kitFile = (rel) => join(major, ...rel.split('/').filter(Boolean))
})

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
})

describe('starters', () => {
  it('each passes the pack rules as it is, with a design brief, a summary and its entry file', () => {
    expect(STARTERS).toEqual(expect.arrayContaining(['app', 'dashboard', 'list-detail', 'tool', 'kit-app', 'game-3d', 'game-2d', 'story', 'phone-controller', 'sorter']))
    for (const starter of STARTERS) {
      const files = starterFiles(starter, BASE)
      const check = validatePack(files)
      expect(check.ok ? [] : check.problems, starter).toEqual([])
      expect(text(files, 'design.md'), starter).toMatch(/^# Field notes\b/)
      expect(STARTER_SUMMARIES[starter], starter).toBeTruthy()
      expect(files.has(starterEntry(starter)), starter).toBe(true)
      const manifest = JSON.parse(text(files, PACK_MANIFEST_FILE)) as PackManifest
      expect(manifest.contributes.apps?.[0]?.build ?? 'kit', starter).toBe(REACT_STARTERS.includes(starter) ? 'react' : 'kit')
      // The tool asks the model; the React apps that don't, ask for nothing.
      if (['app', 'dashboard', 'list-detail', 'kit-app'].includes(starter)) expect(manifest.permissions.model ?? false, starter).toBe(false)
      for (const [path, data] of files) if (/\.(tsx?|html|md|css|js)$/.test(path)) expect(data.toString(), `${starter} ${path}`).not.toContain('%APP_')
    }
    expect(text(starterFiles('tool', BASE), 'app/src/App.tsx')).toContain('atelier.ai')
    expect((JSON.parse(text(starterFiles('tool', BASE), PACK_MANIFEST_FILE)) as PackManifest).permissions.model).toBeTruthy()
  })

  it('React starters: every file compiles and imports only the kit and the app’s own files', () => {
    const lucide = existsSync(join(KIT, 'lucide-react', 'exports.json')) ? parseLucideExports(JSON.parse(readFileSync(join(KIT, 'lucide-react', 'exports.json'), 'utf8'))) : null
    const map = existsSync(join(KIT, 'importmap.json')) ? (JSON.parse(readFileSync(join(KIT, 'importmap.json'), 'utf8')) as { imports: Record<string, string> }).imports : null
    for (const starter of REACT_STARTERS) {
      const files = starterFiles(starter, BASE)
      for (const [path, code] of sourcesOf(files)) {
        expect(compileProblems(path, code), `${starter} ${path}`).toEqual([])
        if (path.endsWith('.css')) continue
        for (const imp of findImports(code)) {
          if (imp.spec.startsWith('@/') || imp.spec.startsWith('./')) {
            const local = imp.spec.startsWith('@/') ? `app/src/${imp.spec.slice(2)}` : posix.join(path, '..', imp.spec)
            expect(['', '.ts', '.tsx', '.css'].some((ext) => files.has(local + ext)), `${starter} ${path}: ${imp.spec}`).toBe(true)
          } else if (map) expect(map[imp.spec], `${starter} ${path}: ${imp.spec}`).toBeTruthy()
          if (imp.spec === 'lucide-react' && lucide) for (const name of importedNames(imp.clause, true)) expect(lucide.has(name), `${starter} ${path}: lucide ${name}`).toBe(true)
        }
      }
    }
  })

  it('React starters: their stylesheet compiles with the real theme, and the classes they use exist in it', async () => {
    for (const starter of REACT_STARTERS) {
      const files = starterFiles(starter, BASE)
      const sources = sourcesOf(files).map(([, code]) => code)
      const candidates = [...new Set([...tailwindCandidates(sources), ...sources.flatMap(literals).flatMap((s) => s.split(/\s+/))])]
      const result = await compileTailwind('app/src/app.css', text(files, 'app/src/app.css'), candidates, { read: (p) => (files.get(p) as Buffer | undefined) ?? null, kitFile })
      if ('error' in result) throw new Error(`${starter}: ${result.error.message}`)
      const css = result.css
      // Atelier's names (brand, companion, density, tones, charts, its own animation) and shadcn's.
      for (const rule of ['.bg-primary', '.text-muted-foreground', '.bg-card', '.border-input', '.h-\\(--control-md\\)', '.font-display', '.motion-safe\\:animate-rise', "svg\\:not\\(\\[class\\*\\=\\'size-\\'\\]\\)\\]\\:size-4"]) {
        expect(css, `${starter}: ${rule}`).toContain(rule)
      }
      expect(css, starter).toContain('--control-accent')
    }
  })
})

describe('the component set', () => {
  it('is shadcn’s names on Radix, with cn() from @/lib/utils', () => {
    const names = (path: string): string[] => exportedNames(REACT_UI_FILES.get(path) ?? '').names
    expect(names('lib/utils.ts')).toContain('cn')
    expect(names('components/ui/button.tsx')).toEqual(expect.arrayContaining(['Button', 'buttonVariants']))
    expect(names('components/ui/sheet.tsx')).toEqual(expect.arrayContaining(['Sheet', 'SheetTrigger', 'SheetContent', 'SheetHeader', 'SheetTitle', 'SheetDescription']))
    expect(names('components/ui/table.tsx')).toEqual(expect.arrayContaining(['Table', 'TableHeader', 'TableBody', 'TableRow', 'TableHead', 'TableCell']))
    expect(names('components/ui/dialog.tsx')).toEqual(expect.arrayContaining(['Dialog', 'DialogTrigger', 'DialogContent', 'DialogHeader', 'DialogTitle', 'DialogDescription', 'DialogFooter']))
    expect(names('components/ui/field.tsx')).toEqual(expect.arrayContaining(['Field', 'FieldLabel', 'FieldDescription', 'FieldError']))
    expect(names('components/ui/chart.tsx')).toEqual(expect.arrayContaining(['ChartContainer', 'ChartTooltip', 'ChartTooltipContent']))
    expect(exports_(REACT_UI_FILES.get('components/ui/chart.tsx')!, 'type ChartConfig')).toBe(true)
    for (const [path, code] of REACT_UI_FILES) expect(compileProblems(`app/src/${path}`, code), path).toEqual([])
  })

  it('has every component and name the app-design skill’s examples import', () => {
    const skill = readFileSync(join(ROOT, 'src', 'main', 'skills', 'builtin', 'app-design', 'SKILL.md'), 'utf8')
    const code = [...skill.matchAll(/```tsx?\n([\s\S]*?)```/g)].map((m) => m[1]!)
    expect(code.length).toBeGreaterThan(0)
    for (const block of code) {
      for (const imp of findImports(block)) {
        if (!imp.spec.startsWith('@/')) continue
        const path = [`${imp.spec.slice(2)}.tsx`, `${imp.spec.slice(2)}.ts`].find((p) => REACT_UI_FILES.has(p))
        expect(path, imp.spec).toBeTruthy()
        for (const name of importedNames(imp.clause)) expect(exports_(REACT_UI_FILES.get(path!)!, name), `${imp.spec}: ${name}`).toBe(true)
      }
    }
  })
})

describe('project templates', () => {
  it('the React template: the component set, a brief, and files that compile', () => {
    const files = reactTemplateFiles(BASE)
    expect(validatePack(new Map([...files].map(([p, d]) => [p, Buffer.from(d)]))).ok).toBe(true)
    for (const name of REACT_UI_COMPONENTS) expect(files.has(`app/src/components/ui/${name}.tsx`), name).toBe(true)
    expect(text(files, 'design.md')).toMatch(/^# Field notes\b/)
    expect(text(files, 'CLAUDE.md')).toContain('components/ui')
    for (const [path, code] of sourcesOf(files)) {
      expect(compileProblems(path, code), path).toEqual([])
      expect(code, path).not.toContain('%APP_')
    }
  })

  it('takes an app name with $ in it as written, in every starter and the React template', () => {
    const name = "Tom's $' $& $$ list"
    for (const starter of REACT_STARTERS) {
      const files = starterFiles(starter, { ...BASE, name })
      expect(text(files, 'app/index.html'), starter).toContain("<title>Tom's $' $&amp; $$ list</title>")
      for (const [path, data] of files) if (/\.tsx?$/.test(path)) expect(data.toString(), `${starter} ${path}`).not.toContain("'%APP_NAME%'")
    }
    expect(text(reactTemplateFiles({ ...BASE, name } as never), 'app/index.html')).toContain("<title>Tom's $' $&amp; $$ list</title>")
  })

  it('the Vite template: the kit’s majors pinned, a relative base, the @ alias and a copy of the theme', () => {
    const files = viteTemplateFiles(BASE)
    const pkg = JSON.parse(text(files, 'package.json')) as { name: string; dependencies: Record<string, string>; devDependencies: Record<string, string> }
    expect(pkg.name).toBe(BASE.id)
    const major = (v: string): string => (/^\^?0\./.test(v) ? v.replace(/^\^/, '').split('.').slice(0, 2).join('.') : v.replace(/^\^/, '').split('.')[0]!)
    for (const [name, pin] of Object.entries({ ...VITE_DEPENDENCIES, ...VITE_DEV_DEPENDENCIES })) {
      const installed = join(ROOT, 'node_modules', name, 'package.json')
      if (existsSync(installed)) expect(major(pin), name).toBe(major((JSON.parse(readFileSync(installed, 'utf8')) as { version: string }).version))
    }
    // Everything the component set and the app import is in package.json.
    for (const [path, code] of sourcesOf(files)) {
      if (path.endsWith('.css')) continue
      for (const imp of findImports(code)) {
        if (/^(\.|@\/|node:)/.test(imp.spec)) continue
        const name = imp.spec.startsWith('@') ? imp.spec.split('/').slice(0, 2).join('/') : imp.spec.split('/')[0]!
        expect({ ...pkg.dependencies, ...pkg.devDependencies }[name], `${path}: ${imp.spec}`).toBeTruthy()
      }
    }
    expect(text(files, 'vite.config.ts')).toContain("base: './'")
    expect(text(files, 'vite.config.ts')).toContain("'@vitejs/plugin-react'")
    expect(text(files, 'tsconfig.json')).toContain('"@/*"')
    expect(text(files, 'src/app.css')).toContain('@import "./atelier-theme.css";')
    expect(text(files, 'src/app.css')).not.toContain('atelier-kit/')
    // The theme comes from the built kit (npm run build); CI tests before building, and then the copy says where to get it.
    const theme = text(files, 'src/atelier-theme.css')
    if (existsSync(join(ROOT, 'out', 'kit', '1', 'atelier-kit', 'tailwind.css'))) {
      expect(theme).toContain('--color-primary')
      expect(theme).toContain('--control-accent')
    } else expect(theme).toContain('out/kit/1/atelier-kit/tailwind.css')
    expect(text(files, 'index.html')).toContain('<title>Field notes</title>')
    expect(files.has('src/components/ui/button.tsx')).toBe(true)
    expect(text(files, 'design.md')).toMatch(/^# Field notes\b/)
  })

  it('the theme copy is the built kit’s, or says where to get it', () => {
    expect(atelierThemeCss([join(dir, 'missing'), dir])).toBe(readFileSync(join(dir, 'out', 'kit', '1', 'atelier-kit', 'tailwind.css'), 'utf8'))
    expect(atelierThemeCss([join(dir, 'missing')])).toContain('out/kit/1/atelier-kit/tailwind.css')
  })
})
