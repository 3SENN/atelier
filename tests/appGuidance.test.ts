/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false },
  session: { fromPartition: () => ({}) },
  ipcMain: { handle: () => undefined, on: () => undefined, removeHandler: () => undefined, off: () => undefined },
}))

import { APP_DESIGN_NOTES, BRAND_RECIPE, PACK_DESIGN_NOTES } from '@shared/appDesign'
import { BRAND_NAME } from '@shared/branding'
import { resetClientToolsForTests, runClientTool, type ClientToolContext } from '../src/main/agent/tools/registry'
import { BUILDER_TOOL_NAMES } from '../src/main/packs/agentTools'
import { registerPackBuilderTools } from '../src/main/packs/builder'
import { BUILD_GUIDES, GUIDE_TOPICS } from '../src/main/packs/buildGuides'
import { compileProblems, compileProblemsAsync } from '../src/main/packs/compile'
import { BUILD_CONTEXT } from '../src/main/packs/service'
import { REACT_STARTERS, STARTERS, starterFiles } from '../src/main/packs/starters'
import { PackStore } from '../src/main/packs/store'
import { DESIGN_DIRECTION, reactTemplateFiles } from '../src/main/packs/templates/react'
import { REACT_APP_CSS } from '../src/main/packs/templates/shared'

// The guidance a companion builds apps from (docs/apps.md › Companions as
// builders): the build guide says how to choose a build, lay out files, brief
// and test, the full guide is sent once, and the app-design skill's code
// compiles as a React app's would.

const SKILL = readFileSync(join(__dirname, '..', 'src/main/skills/builtin/app-design/SKILL.md'), 'utf8')
/** The skill's fenced code blocks of one language. */
const blocks = (lang: string): string[] => [...SKILL.matchAll(new RegExp('```' + lang + '\\n([\\s\\S]*?)```', 'g'))].map((m) => m[1]!)

/** Bare names the kit's import map serves to React and kit apps (scripts/kit/vendor.mjs, scripts/kit/build.mjs). */
const KIT_NAMES = ['react', 'react-dom/client', 'radix-ui', 'lucide-react', 'recharts', '@tanstack/react-table', 'react-hook-form', '@hookform/resolvers/zod', 'zod', 'sonner', 'cmdk', 'vaul', 'motion/react', 'zustand', 'react-router', 'date-fns', 'clsx', 'tailwind-merge', 'class-variance-authority']
const KIT = join(__dirname, '..', 'out', 'kit', '1')

describe('the build guide', () => {
  it('says how to choose a build, starts from a starter, briefs first and tests with the new tools', () => {
    const apps = BUILD_GUIDES.apps
    expect(apps).toMatch(/build: "react" \| "kit" \| "bundled"/)
    expect(apps).toMatch(/"react", the default for any app with real UI/)
    expect(apps).toContain('write_pack_files')
    expect(apps).toContain('edits: [{ old, new }]')
    expect(apps).toContain('design.md')
    expect(apps).toMatch(/light, dark and a 390×844 phone/)
    expect(apps).toContain('{ click: "Add expense" }')
    expect(GUIDE_TOPICS).toEqual(expect.arrayContaining(['react', 'ui', 'design']))
    expect(BUILD_GUIDES.react).toMatch(/@import "tailwindcss";/)
    expect(BUILD_GUIDES.react).toContain('@tanstack/react-table v8')
    expect(BUILD_GUIDES.react).toContain('react-day-picker v9')
    expect(BUILD_GUIDES.react).toMatch(/Refused: npm packages outside the kit, CSS modules, \?raw/)
    expect(BUILD_GUIDES.ui).toContain('.ax-shell')
    expect(BUILD_GUIDES.ui).toContain("'atelier-kit/chart.js'")
    expect(BUILD_GUIDES.kit).toContain("from 'pdf-lib'")
    expect(PACK_DESIGN_NOTES).toContain('write design.md in the pack before you build')
  })

  it('has the core rules right: manifest version 2, inline app scripts by hash, every file tool, React allowed', () => {
    expect(BUILD_CONTEXT).toContain('manifestVersion 2;')
    expect(BUILD_CONTEXT).not.toMatch(/manifestVersion 1/)
    expect(BUILD_CONTEXT).not.toMatch(/no TypeScript/)
    expect(BUILD_CONTEXT).toMatch(/allowed by hash/)
    expect(BUILD_CONTEXT).toMatch(/design\.md brief/)
    for (const name of BUILDER_TOOL_NAMES.filter((n) => n !== 'atelier_inspect')) expect(BUILD_CONTEXT, name).toContain(name)
  })

  it('keeps the rules build_app carries in every chat short', () => {
    expect(APP_DESIGN_NOTES.length).toBeLessThan(4_500)
    for (const tell of ['gradient text', 'several primary buttons', 'lorem ipsum', 'tabular-nums', '390 px', '256 px']) expect(APP_DESIGN_NOTES).toContain(tell)
  })
})

describe('one way to say it everywhere', () => {
  const flat = (text: string): string => text.replace(/^[ \t]+/gm, '').replace(/\s+/g, ' ')

  it('gives a brand the same block, light then dark, controls and the first chart series included', () => {
    expect(BRAND_RECIPE).toMatch(/--brand: light-dark\(/)
    for (const name of ['--brand-ink', '--control-accent: var(--brand)', '--control-accent-ink: var(--brand-ink)', '--chart-1: var(--brand)']) expect(BRAND_RECIPE).toContain(name)
    const places: Record<string, string> = { 'guide react': BUILD_GUIDES.react, 'guide ui': BUILD_GUIDES.ui, 'the skill': blocks('css')[0]!, 'app.css': REACT_APP_CSS, 'CLAUDE.md': DESIGN_DIRECTION }
    for (const [where, text] of Object.entries(places)) expect(flat(text), where).toContain(flat(BRAND_RECIPE))
    // A brand written any other way (a bare hex --brand) is nowhere.
    for (const [where, text] of Object.entries({ ...places, design: PACK_DESIGN_NOTES, skill: SKILL })) expect(text, where).not.toMatch(/--brand:\s*#/)
  })

  it('says what the person sees on the guides: fonts, density, links, the starter for several sections, locale', () => {
    expect(BUILD_GUIDES.react).toContain('--font-body')
    expect(BUILD_GUIDES.react).toMatch(/instrument-serif \("Instrument Serif", 400 only: titles in font-normal\)/)
    expect(BUILD_GUIDES.react).toMatch(/text-xs to text-4xl 1 px larger, the spacing scale .* 10% larger/)
    expect(BUILD_GUIDES.react).toContain('@container')
    expect(BUILD_GUIDES.react).toContain('navigator.language')
    // Links are real links that open a tab from a click; any website needs permissions.links (links.ts).
    expect(BUILD_GUIDES.apps).toMatch(/<a href="https:\/\/…" target="_blank"> \(or atelier\.open\(url\) from a click\) opens a tab on a click/)
    expect(BUILD_GUIDES.apps).toMatch(/permissions: \{ links: "any" \}/)
    expect(BUILD_GUIDES.apps).toContain('atelier.open(url)')
    expect(BUILD_GUIDES.apps).toMatch(/"app" \(the default, and the one for an app with several sections/)
    expect(BUILD_GUIDES.apps).toMatch(/"dashboard" \(one page/)
    for (const text of [PACK_DESIGN_NOTES, APP_DESIGN_NOTES]) {
      expect(text).toContain('Centrepiece')
      expect(text).toMatch(/Statuses take green, amber and red/)
      expect(text).toMatch(/sample data first .* marked as sample, with a way to clear it; then a real empty state/)
      expect(text).toMatch(/container queries \(@container, @3xl:\)/)
      expect(text).toMatch(/labels in sentence case \(an uppercase eyebrow only over a title or a section, never on every tile\)/)
      expect(text).not.toMatch(/small uppercase eyebrow labels over a group/)
    }
    expect(SKILL).not.toMatch(/Instrument Serif over Inter/)
    expect(SKILL).toMatch(/Instrument Serif, which has one \(400\)/)
    expect(SKILL).not.toMatch(/uppercase tracking-wider text-muted-foreground">/)
  })

  it('fills in the product’s name and the person’s locale in every starter and template', () => {
    for (const starter of STARTERS) {
      const files = starterFiles(starter, { id: 'probe', name: 'Probe', description: 'A probe.' })
      for (const [path, data] of files) {
        const text = data.toString('utf8')
        expect(text, `${starter} ${path}`).not.toContain('%BRAND%')
        expect(text, `${starter} ${path}`).not.toMatch(/'en-(GB|IE|US)'/)
      }
      if (REACT_STARTERS.includes(starter) || starter === 'kit-app') expect(files.get('design.md')!.toString(), starter).toMatch(/\*\*Centrepiece:\*\*/)
    }
    expect(starterFiles('app', { id: 'probe', name: 'Probe', description: 'A probe.' }).get('design.md')!.toString()).toContain(`**Mode:** ${BRAND_NAME} tool. ${BRAND_NAME}'s paper and ink`)
    for (const [path, text] of reactTemplateFiles({ id: 'probe', name: 'Probe', description: 'A probe.' })) expect(text, path).not.toContain('%BRAND%')
    expect(reactTemplateFiles({ id: 'probe', name: 'Probe', description: 'A probe.' }).get('design.md')).toMatch(/\*\*Centrepiece:\*\*/)
  })
})

describe('create_pack', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })
  beforeEach(() => resetClientToolsForTests())

  const ctx: ClientToolContext = { chatId: 'c1', companionId: 'nova', isPrivate: false, isRoutine: false, signal: new AbortController().signal, emit: () => undefined, turnId: 't1', ask: () => Promise.reject(new Error('no')) }
  const register = (): void => {
    const dir = mkdtempSync(join(tmpdir(), 'atelier-guidance-'))
    dirs.push(dir)
    registerPackBuilderTools({ store: new PackStore(dir), runtime: {} as never, app: {} as never, companionName: () => 'Nova', isOwn: () => true })
  }

  it('lists local imports a write can’t satisfy, after every file in the call is written', async () => {
    register()
    await runClientTool('create_pack', { id: 'imports', name: 'Imports', description: 'Imports.', starter: 'app' }, ctx)
    const files = [
      { path: 'app/src/Page.tsx', content: "import { Thing } from './thing'\nimport { Nope } from '@/components/ui/button'\nimport { Card } from '@/components/ui/carrd'\nexport const Page = () => [Thing, Nope, Card]\n" },
      { path: 'app/src/thing.ts', content: 'export const Thing = 1\n' },
    ]
    const many = JSON.parse((await runClientTool('write_pack_files', { id: 'imports', files }, ctx)).content) as { compile?: string[] }
    expect(many.compile).toEqual([expect.stringMatching(/^app\/src\/Page\.tsx:2: "@\/components\/ui\/button" doesn't export "Nope" \(it exports Button, buttonVariants\)/), expect.stringMatching(/^app\/src\/Page\.tsx:3: can't find "@\/components\/ui\/carrd"/)])
    const edit = JSON.parse((await runClientTool('edit_pack_file', { id: 'imports', path: 'app/src/Page.tsx', edits: [{ old: 'Nope', new: 'Button', all: true }, { old: 'carrd', new: 'card' }] }, ctx)).content) as { compile?: string[] }
    expect(edit.compile).toBeUndefined()
  })

  it('points at the guide the chat already has instead of sending it again', async () => {
    register()
    for (const input of [{ id: 'notes', name: 'Notes', description: 'Notes.' }, { id: 'helper', name: 'Helper', description: 'A helper.', starter: 'tool' }]) {
      const result = await runClientTool('create_pack', input, ctx)
      const body = JSON.parse(result.content) as { guide: string; next: string }
      expect(result.content).not.toContain(BUILD_CONTEXT.slice(0, 80))
      expect(body.guide).toMatch(/came with Creator mode/)
      expect(body.guide).toContain('atelier_inspect({ guide: "<part>" })')
      expect(body.next).toMatch(/write_pack_files/)
    }
  })
})

describe('the app-design skill', () => {
  it('has React examples that compile, importing only the kit and the app’s own files', () => {
    const tsx = blocks('tsx')
    expect(tsx.length).toBeGreaterThanOrEqual(5)
    for (const [i, code] of tsx.entries()) {
      expect(compileProblems(`app/src/example-${i}.tsx`, code), code.slice(0, 120)).toEqual([])
      for (const m of code.matchAll(/^import\s[^'"]*['"]([^'"]+)['"]/gm)) {
        const name = m[1]!
        if (!name.startsWith('@/')) expect(KIT_NAMES, `${name} in example ${i}`).toContain(name)
      }
    }
    const map = join(KIT, 'importmap.json')
    if (existsSync(map)) {
      const imports = (JSON.parse(readFileSync(map, 'utf8')) as { imports: Record<string, string> }).imports
      for (const name of KIT_NAMES) expect(imports[name], name).toBeTruthy()
    }
  })

  it('has a stylesheet that compiles with the kit theme, and a kit example on the shell', async () => {
    const [css] = blocks('css')
    expect(css).toMatch(/^@import "tailwindcss";/)
    const kitFile = existsSync(join(KIT, 'atelier-kit', 'tailwind.css')) ? (rel: string): string => join(KIT, ...rel.split('/').filter(Boolean)) : undefined
    expect(await compileProblemsAsync('app/src/app.css', css!, kitFile ? { kitFile } : {})).toEqual([])
    const [html] = blocks('html')
    expect(html).toContain('class="ax-shell"')
    expect(html).toContain('/__atelier/kit/1/atelier-kit/ui.css')
    const [js] = blocks('js')
    expect(js).toContain("from 'atelier-kit/ui.js'")
    expect(js).toContain("from 'atelier-kit/chart.js'")
  })
})
