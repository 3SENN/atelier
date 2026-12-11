/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// React apps (docs/apps.md › React apps): Atelier compiles an app's TSX, TS and JSX and its Tailwind CSS
// itself, one file at a time as it serves them. There is no bundler: imports stay imports, bare ones
// resolve through the kit's import map, and the rest are rewritten here to addresses in the pack or the
// kit. The pack holds only the readable sources; what is compiled lives in memory, kept by hash, and is
// never part of a signed package or a share. A file that doesn't compile is served as a module that
// throws (or a stylesheet that says so), naming the file and line, so the console, test_pack and the
// Studio all see it.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, posix, resolve, sep } from 'node:path'
import { BRAND_NAME } from '@shared/branding'

/** The kit major a React app gets when its manifest names none: the first with React's libraries. */
export const REACT_KIT_MAJOR = 1

// Loaded on first use, so starting Atelier never pays for them.
const load = createRequire(__filename)
type Oxc = typeof import('oxc-transform')
type Sucrase = typeof import('sucrase')
type Tailwind = typeof import('tailwindcss')
let sucrase: Sucrase | null = null
let tailwind: Tailwind | null = null
const sucraseLib = (): Sucrase => (sucrase ??= load('sucrase') as Sucrase)
const tailwindLib = (): Tailwind => (tailwind ??= load('tailwindcss') as Tailwind)

// oxc-transform (Rust) compiles TS and JSX through a native binding, one per platform
// (scripts/release/oxcBinding.mjs puts the right one in each build). Where it can't load,
// sucrase (JavaScript) does the same job more slowly, so apps never depend on the binding.
const loadOxcDefault = (): Oxc => {
  const lib = load('oxc-transform') as Oxc
  if (typeof lib.transformSync !== 'function') throw new Error('it has no transformSync')
  return lib
}
let loadOxc = loadOxcDefault
/** The loaded library, null once it failed to load, undefined before the first try. */
let oxc: Oxc | null | undefined
let engineName: string | null = null

function oxcLib(): Oxc | null {
  if (oxc !== undefined) return oxc
  try {
    oxc = loadOxc()
  } catch (err) {
    oxc = null
    // Its first sentence: napi-rs goes on with advice for npm users.
    const why = (err instanceof Error ? err.message : String(err)).split('\n')[0]?.replace(/^(.*?\.)\s.*$/, '$1')
    console.warn(`oxc-transform didn’t load here, so React apps compile with sucrase: ${why}`)
  }
  return oxc
}

/** For tests: how oxc-transform is loaded (a loader that throws stands for a platform without its binding); null for the real one. */
export function setOxcLoader(loader: (() => unknown) | null): void {
  loadOxc = loader ? (loader as () => Oxc) : loadOxcDefault
  oxc = undefined
  engineName = null
  transformed.clear()
}

/** A problem in one file, at a line (1-based). */
export interface CompileError {
  file: string
  line: number
  message: string
}

/** A problem as one line: "app/src/App.tsx:12: Unexpected token". */
export const describeCompileError = (e: CompileError): string => `${e.file}:${e.line}: ${e.message}`

const sha = (...parts: string[]): string => {
  const h = createHash('sha256')
  for (const p of parts) h.update(p).update('\u0000')
  return h.digest('hex')
}

/** A bounded map that forgets what was used longest ago, by count and by total size. */
class Kept<V> {
  readonly #map = new Map<string, { value: V; size: number }>()
  #total = 0
  constructor(
    readonly maxEntries: number,
    readonly maxSize: number,
  ) {}
  get(key: string): V | undefined {
    const hit = this.#map.get(key)
    if (!hit) return undefined
    this.#map.delete(key)
    this.#map.set(key, hit)
    return hit.value
  }
  set(key: string, value: V, size: number): void {
    const old = this.#map.get(key)
    if (old) {
      this.#total -= old.size
      this.#map.delete(key)
    }
    if (size > this.maxSize) return
    this.#map.set(key, { value, size })
    this.#total += size
    while (this.#map.size > this.maxEntries || this.#total > this.maxSize) {
      const first = this.#map.keys().next().value as string
      this.#total -= this.#map.get(first)?.size ?? 0
      this.#map.delete(first)
    }
  }
  clear(): void {
    this.#map.clear()
    this.#total = 0
  }
}

// ---- TS and JSX ----

/** The files the TS/JSX transform compiles. */
export const isReactSource = (path: string): boolean => /\.(tsx|ts|jsx|mts)$/i.test(path)

/** The engine that turns TS and JSX into JavaScript, with its version: part of every key a result is kept under. */
export function transformEngine(): string {
  if (engineName === null) {
    const version = oxcLib() ? (load('oxc-transform/package.json') as { version: string }).version : null
    engineName = version ? `oxc-transform ${version}` : `sucrase ${sucraseLib().getVersion()}`
  }
  return engineName
}

/** How many times the engine actually ran (tests count cache hits with it). */
export const compileCounts = { transform: 0, tailwind: 0 }

type Compiled = { code: string | null; errors: CompileError[] }
type Lang = 'ts' | 'tsx' | 'jsx'

const transformed = new Kept<Compiled>(512, 24 * 1024 * 1024)

/** Sucrase's "Error transforming x: Unexpected token (2:1)" as a file, a line and the message alone. */
function sucraseError(path: string, err: unknown): CompileError {
  const raw = err instanceof Error ? err.message : String(err)
  const loc = (err as { loc?: { line?: number } } | null)?.loc
  const at = /\((\d+):(\d+)\)\s*$/.exec(raw)
  const line = typeof loc?.line === 'number' ? loc.line : at ? Number(at[1]) : 1
  const message = raw.replace(/^Error transforming [^\n]*?: /, '').replace(/\s*\(\d+:\d+\)\s*$/, '') || 'does not compile'
  return { file: path, line, message }
}

function runSucrase(path: string, text: string, lang: Lang): Compiled {
  try {
    const code = sucraseLib().transform(text, {
      transforms: [...(lang === 'jsx' ? [] : (['typescript'] as const)), ...(lang === 'ts' ? [] : (['jsx'] as const))],
      jsxRuntime: 'automatic',
      production: true,
      // Atelier's Chromium runs today's JavaScript: only types and JSX go.
      disableESTransforms: true,
      filePath: path,
    }).code
    return { code, errors: [] }
  } catch (err) {
    return { code: null, errors: [sucraseError(path, err)] }
  }
}

interface OxcDiagnostic {
  severity: string
  message: string
  labels?: Array<{ message?: string | null; start: number; end: number }>
  helpMessage?: string | null
}

/**
 * oxc's first error as a file, a line and a message. Its offsets count UTF-8
 * bytes; a second label ("Opened here") goes in the message with its line.
 */
function oxcError(path: string, text: string, d: OxcDiagnostic): CompileError {
  const bytes = Buffer.from(text, 'utf8')
  const lineAt = (offset: number): number => {
    let line = 1
    for (let i = 0; i < offset && i < bytes.length; i++) if (bytes[i] === 10) line++
    return line
  }
  const [first, ...rest] = d.labels ?? []
  const notes = rest
    .filter((l) => typeof l.message === 'string' && l.message.trim() !== '')
    .map((l) => {
      const what = (l.message as string).trim().replace(/\s+here\.?$/i, '')
      return ` (${what.charAt(0).toLowerCase()}${what.slice(1)} at line ${lineAt(l.start)})`
    })
  const help = d.helpMessage?.trim() ? `. ${d.helpMessage.trim()}` : ''
  return { file: path, line: first ? lineAt(first.start) : 1, message: `${d.message.trim() || 'does not compile'}${notes.join('')}${help}` }
}

function runOxc(lib: Oxc, path: string, text: string, lang: Lang, hot: boolean): Compiled {
  // Types and JSX only (no target, so nothing is lowered): Atelier's Chromium runs today's JavaScript.
  // Hot, components also register for React Fast Refresh ($RefreshReg$, $RefreshSig$; hotModulePrefix).
  const jsx = { runtime: 'automatic' as const, development: false, ...(hot ? { refresh: {} } : {}) }
  const out = lib.transformSync(path, text, { lang, sourceType: 'module', jsx, sourcemap: true })
  const error = (out.errors as OxcDiagnostic[]).find((d) => d.severity === 'Error')
  if (error) return { code: null, errors: [oxcError(path, text, error)] }
  const code = alignLines(out.code, out.map?.mappings ?? '')
  return { code: hot ? hotModulePrefix(path) + code : code, errors: [] }
}

function runEngine(path: string, text: string, lang: Lang, hot = false): Compiled {
  compileCounts.transform++
  const lib = oxcLib()
  if (lib) {
    try {
      return runOxc(lib, path, text, lang, hot)
    } catch (err) {
      // The engine itself failed (not the file): this file goes through sucrase.
      console.warn(`oxc-transform failed on ${path}, compiled with sucrase instead: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return runSucrase(path, text, lang)
}

/** Base64 digits by character code, for source maps' VLQ numbers. */
const BASE64 = new Int8Array(128).fill(-1)
for (const [i, c] of [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'].entries()) BASE64[c.charCodeAt(0)] = i

/** From a source map's mappings: each generated line's first source line (1-based), or 0 where it has none. */
export function firstSourceLines(mappings: string): number[] {
  const lines: number[] = []
  let source = 0
  let first = 0
  let field = 0
  let value = 0
  let shift = 0
  for (let i = 0; i <= mappings.length; i++) {
    const c = i < mappings.length ? mappings.charCodeAt(i) : 59
    if (c === 44 || c === 59) {
      field = 0
      if (c === 59) {
        lines.push(first)
        first = 0
      }
      continue
    }
    const digit = Math.max(0, BASE64[c] ?? 0)
    value += (digit & 31) * 2 ** shift
    if (digit & 32) {
      shift += 5
      continue
    }
    const delta = value % 2 === 1 ? -Math.floor(value / 2) : value / 2
    value = 0
    shift = 0
    if (field === 2) {
      source += delta
      if (first === 0) first = source + 1
    }
    field++
  }
  return lines
}

/**
 * Generated code laid out on its source's lines, from its source map, as far
 * as line breaks allow: a line moves down to its source line, and a line that
 * would land past it, or that has no source line (code the engine adds, such
 * as the JSX runtime's import or Fast Refresh's registrations), joins the line
 * before. Breaks inside strings, templates and comments stay as they are, a
 * comment or an empty line with no source line keeps its own, and a line never
 * joins a // comment. Errors and stack traces then name the line the author wrote.
 */
export function alignLines(code: string, mappings: string): string {
  if (!mappings) return code
  const targets = firstSourceLines(mappings)
  const inside = new Set<number>()
  const afterComment = new Set<number>()
  maskCode(code, (at, kind) => (kind === 'inside' ? inside : afterComment).add(at))
  const lines = code.split('\n')
  const firstTarget = targets[0] ?? 0
  let line = Math.max(1, firstTarget)
  let out = '\n'.repeat(line - 1) + (lines[0] as string)
  // Where the break before each line is, in the generated code.
  let at = (lines[0] as string).length
  for (let i = 1; i < lines.length; i++) {
    const text = lines[i] as string
    const breakAt = at
    at += 1 + text.length
    const target = targets[i] ?? 0
    // A line with no source line keeps its own when it is empty or a comment (the end, a note).
    if (inside.has(breakAt) || (target === 0 && /^\s*(\/[/*]|$)/.test(text))) {
      out += `\n${text}`
      line++
    } else if (target > line) {
      out += '\n'.repeat(target - line) + text
      line = target
    } else if (afterComment.has(breakAt)) {
      out += `\n${text}`
      line++
    } else {
      out += ` ${text.trimStart()}`
    }
  }
  return out
}

/**
 * The one place TS and JSX become JavaScript (by the file's extension), kept
 * by a hash of the engine, the path, the text and whether it is hot. Lines
 * stay where they were (alignLines), so a line in an error is a line in the
 * source. Hot (a Studio draft, a linked folder: docs/studio.md › Hot updates),
 * oxc-transform adds React Fast Refresh's registrations, set up on line 1;
 * sucrase has no Fast Refresh, so what it compiles is never hot.
 */
export function transformModule(path: string, text: string, options: { hot?: boolean } = {}): Compiled {
  const hot = options.hot === true
  const key = sha(transformEngine(), path, text, hot ? 'refresh' : '')
  const kept = transformed.get(key)
  if (kept) return kept
  const ext = /\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase() ?? ''
  const lang: Lang = ext === 'tsx' ? 'tsx' : ext === 'jsx' ? 'jsx' : 'ts'
  const result = runEngine(path, text, lang, hot)
  // JSX in a .ts file is the usual slip: say so, rather than "Unexpected token".
  const error = result.errors[0]
  if (error && lang === 'ts' && runEngine(path, text, 'tsx').code !== null) error.message = `${error.message}. JSX needs a .tsx file: rename it, or move the JSX to one`
  transformed.set(key, result, (result.code?.length ?? 0) + 200)
  return result
}

/**
 * The names a module exports, read from its text (compiled or not) by a
 * token scan; types are left out, since their imports are compiled away.
 */
export function exportedNames(text: string): { names: string[]; hasDefault: boolean } {
  const masked = maskCode(text)
  const names = new Set<string>()
  let hasDefault = false
  for (const m of masked.matchAll(/(?<![\w$.])export\s+(?:declare\s+)?(?:async\s+)?(?:function\s*\*?|abstract\s+class|class|const\s+enum|enum)\s*([\w$]+)/g)) names.add(m[1] as string)
  for (const m of masked.matchAll(/(?<![\w$.])export\s+(?:declare\s+)?(?:const|let|var)(?![\w$])(?!\s+enum\b)/g)) for (const name of declaredNames(masked, m.index + m[0].length)) names.add(name)
  if (/(?<![\w$.])export\s+default\b/.test(masked)) hasDefault = true
  for (const m of masked.matchAll(/(?<![\w$.])export\s*(?!type\b)\{([^}]*)\}/g)) {
    for (const part of (m[1] ?? '').split(',')) {
      if (/^\s*type\s/.test(part)) continue
      const name = (/\bas\s+([\w$]+)\s*$/.exec(part)?.[1] ?? part).trim()
      if (name === 'default') hasDefault = true
      else names.add(name)
    }
  }
  for (const m of masked.matchAll(/(?<![\w$.])export\s*\*\s*as\s+([\w$]+)/g)) names.add(m[1] as string)
  return { names: [...names].filter((n) => /^[A-Za-z_$][\w$]*$/.test(n) && n !== 'default'), hasDefault }
}

/** The names bound by a destructuring pattern's text, from its opening bracket to its closing one. */
function patternNames(pattern: string): string[] {
  const inner = pattern.slice(1, -1)
  const parts: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i <= inner.length; i++) {
    const c = inner[i]
    if (c === '{' || c === '[' || c === '(') depth++
    else if (c === '}' || c === ']' || c === ')') depth--
    else if ((c === ',' || c === undefined) && depth === 0) {
      parts.push(inner.slice(from, i))
      from = i + 1
    }
  }
  const names: string[] = []
  for (const raw of parts) {
    let part = raw.replace(/^\s*\.\.\./, '')
    // A key with a pattern after it: the names are in the pattern.
    const nested = /^[^{[]*:\s*([{[][\s\S]*[}\]])/.exec(part)?.[1] ?? (/^\s*[{[]/.test(part) ? part.trim().replace(/\s*=[^}\]]*$/, '') : null)
    if (nested) {
      names.push(...patternNames(nested))
      continue
    }
    if (pattern.startsWith('{')) part = part.split(':').pop() ?? ''
    names.push(part.replace(/=[\s\S]*$/, '').trim())
  }
  return names
}

/**
 * The names a `const`/`let`/`var` list declares, read from `at` (just past
 * the keyword) to the end of the statement: every declarator, not only the
 * first (`export const A = 1, B = 2` exports both).
 */
function declaredNames(masked: string, at: number): string[] {
  const names: string[] = []
  const n = masked.length
  const opens = '([{'
  const closes = ')]}'
  let i = at
  for (;;) {
    while (i < n && /\s/.test(masked[i] as string)) i++
    const c = masked[i]
    if (c === '{' || c === '[') {
      // A pattern: read to its closing bracket.
      let depth = 0
      let j = i
      for (; j < n; j++) {
        const d = masked[j] as string
        if (opens.includes(d)) depth++
        else if (closes.includes(d) && --depth === 0) break
      }
      names.push(...patternNames(masked.slice(i, j + 1)))
      i = j + 1
    } else {
      const name = /^[A-Za-z_$][\w$]*/.exec(masked.slice(i, i + 256))?.[0]
      if (!name) return names
      i += name.length
      // A name, not a word inside an expression: what follows has to fit a declarator.
      if (!/^\s*(?:[!:=,;]|\n|$)/.test(masked.slice(i, i + 64))) return names
      names.push(name)
    }
    // Skip the type and the value, to the next declarator at this level or the statement's end.
    let depth = 0
    let angle = 0
    let typed = /^\s*!?\s*:/.test(masked.slice(i, i + 64))
    for (;;) {
      if (i >= n) return names
      const d = masked[i] as string
      if (opens.includes(d)) depth++
      else if (closes.includes(d)) {
        if (--depth < 0) return names
      } else if (depth === 0) {
        if (typed && d === '<') angle++
        else if (typed && d === '>' && masked[i - 1] !== '=' && angle > 0) angle--
        else if (d === '=' && masked[i + 1] !== '>' && angle === 0) typed = false
        else if (d === ',' && angle === 0) {
          i++
          break
        } else if (d === ';') return names
        else if (d === '\n' && angle === 0) {
          // A line break ends the statement unless the code goes on across it.
          const before = /(\S)\s*$/.exec(masked.slice(Math.max(at, i - 200), i))?.[1] ?? ''
          const after = /^\s*(\S)/.exec(masked.slice(i, i + 200))?.[1] ?? ''
          if (!',=+-*/%&|^!?:<>(.[{'.includes(before) && !',.?:+-*/%&|^=<>'.includes(after)) return names
        }
      }
      i++
    }
  }
}

// ---- hot updates (React Fast Refresh) ----

/**
 * What a hot module starts with, on its first line so no line moves: the
 * $RefreshReg$ and $RefreshSig$ its registrations call, handed to the page's
 * hot client (src/main/packs/hotClient.ts) with the module's path in each id.
 * A page without the client (an older kit) gets ones that do nothing.
 */
export function hotModulePrefix(path: string): string {
  const hook = 'globalThis[Symbol.for("atelier.hot")]'
  return `const $RefreshReg$ = (type, id) => ${hook}?.register(type, ${JSON.stringify(`${path} `)} + id), $RefreshSig$ = () => ${hook}?.signature() ?? ((type) => type);`
}

/** Whether the TS/JSX engine here can compile for hot updates (oxc-transform; sucrase has no Fast Refresh). */
export const hotTransformAvailable = (): boolean => oxcLib() !== null

/** A name React Fast Refresh takes for a component's: a capital first, and not a CONSTANT. */
const componentName = (name: string): boolean => /^[A-Z][\w$]*$/.test(name) && /[a-z]/.test(name)

/**
 * Whether a module is a Fast Refresh boundary, read from its text: it exports
 * something and every export is a component (a function or class with a
 * component's name, or memo() or forwardRef() of one). Such a module is
 * imported again in place; anything else (main.tsx, a hook or a helper that
 * other modules hold on to, a module that re-exports another, one that
 * renders a root) reloads the page. The page checks the exports again (the
 * hot client), so a capitalised context or enum still reloads.
 */
export function isRefreshBoundary(text: string): boolean {
  const masked = maskCode(text)
  if (/(?<![\w$.])export\s*\*/.test(masked)) return false
  // The app's entry renders its root: running it again would render a second.
  if (/(?<![\w$])(createRoot|hydrateRoot)\s*\(|(?<![\w$])ReactDOM\s*\.\s*render\s*\(/.test(masked)) return false
  const { names, hasDefault } = exportedNames(text)
  if ((names.length === 0 && !hasDefault) || !names.every(componentName)) return false
  if (!hasDefault) return true
  const def = /(?<![\w$.])export\s+default\s+(?:async\s+)?(?:function\s*\*?\s*([\w$]+)?|class\s+([\w$]+)?|((?:React\s*\.\s*)?(?:memo|forwardRef))\s*\(|([\w$]+)\s*(?:;|$|\n))/.exec(masked)
  if (def) return def[3] !== undefined || componentName(def[1] ?? def[2] ?? def[4] ?? '')
  // export { App as default }
  for (const m of masked.matchAll(/(?<![\w$.])export\s*(?!type\b)\{([^}]*)\}/g)) {
    for (const part of (m[1] ?? '').split(',')) {
      const as = /^\s*([\w$]+)\s+as\s+default\s*$/.exec(part)
      if (as) return componentName(as[1] as string)
    }
  }
  return false
}

/**
 * A module that shows and throws its file's compile problems, so the page,
 * its console, test_pack and the Studio see them. It declares the names the
 * file exports (`source`), so the modules importing it still link and this
 * module's own error is the one reported.
 */
export function errorModule(errors: readonly CompileError[], source = ''): string {
  const message = errors.map(describeCompileError).join('\n')
  const title = `${BRAND_NAME} couldn’t compile this app`
  const exported = exportedNames(source)
  const declared = [...(exported.names.length > 0 ? [`export let ${exported.names.join(', ')}`] : []), ...(exported.hasDefault ? ['export default undefined'] : [])].join('\n')
  // Its own names are ones no app exports, since the file's exports are declared beside them.
  return `const __atelierProblem = ${JSON.stringify(message)}
if (typeof document !== 'undefined') {
  const box = document.getElementById('atelier-compile-error') ?? document.createElement('pre')
  box.id = 'atelier-compile-error'
  box.textContent = (box.textContent ? box.textContent + '\\n' : ${JSON.stringify(`${title}\n\n`)}) + __atelierProblem
  Object.assign(box.style, { position: 'fixed', left: '0', right: '0', bottom: '0', zIndex: '2147483647', margin: '0', padding: '12px 16px', maxHeight: '50vh', overflow: 'auto', whiteSpace: 'pre-wrap', font: '13px/1.5 ui-monospace, Menlo, monospace', background: '#fff5f5', color: '#8a1c1c', borderTop: '2px solid #d33' })
  ;(document.body ?? document.documentElement).append(box)
}
throw new Error(__atelierProblem)
${declared}
`
}

// ---- imports ----

/** One import or export ... from in compiled code, found by a token scan (no parser, so any engine's output will do). */
export interface FoundImport {
  kind: 'import' | 'export' | 'dynamic'
  /** Where the statement starts (its keyword) and where its specifier's closing quote ends. */
  start: number
  end: number
  /** What is imported: "React, { useState }"; empty for a side-effect import or a dynamic one. */
  clause: string
  spec: string
  line: number
}

/** Words after which a slash starts a regular expression, not a division. */
const BEFORE_REGEX = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await'])

/**
 * The code with comments, the insides of strings, template literals and
 * regular expressions blanked (newlines kept), so offsets stay the same and a
 * search for import statements finds only real ones. `fixedBreak` hears of
 * each line break code can't do without: one inside what is blanked
 * ('inside'), or one ending a // comment ('comment').
 */
export function maskCode(code: string, fixedBreak?: (at: number, kind: 'inside' | 'comment') => void): string {
  const n = code.length
  // What to blank, as [from, to) pairs in order; the text is built once at the end.
  const ranges: number[] = []
  const blank = (from: number, to: number): void => {
    const end = Math.min(to, n)
    if (end <= from) return
    ranges.push(from, end)
    if (fixedBreak) for (let k = code.indexOf('\n', from); k >= 0 && k < end; k = code.indexOf('\n', k + 1)) fixedBreak(k, 'inside')
  }
  // Each open ${ in a template literal remembers the brace depth around it.
  const templates: number[] = []
  let depth = 0
  let prev = ''
  let word = ''
  /** Scans a template literal's text from `at`; returns where code resumes and whether it was a ${. */
  const template = (at: number): { next: number; expr: boolean } => {
    let j = at
    while (j < n) {
      const c = code.charCodeAt(j)
      if (c === 92) j += 2
      else if (c === 96) {
        blank(at, j)
        return { next: j + 1, expr: false }
      } else if (c === 36 && code.charCodeAt(j + 1) === 123) {
        blank(at, j)
        return { next: j + 2, expr: true }
      } else j++
    }
    blank(at, n)
    return { next: n, expr: false }
  }
  const afterTemplate = (t: { next: number; expr: boolean }): number => {
    if (t.expr) {
      templates.push(depth)
      depth = 0
      prev = '{'
    } else prev = '`'
    word = ''
    return t.next
  }
  let i = 0
  while (i < n) {
    const c = code.charCodeAt(i)
    const next = code.charCodeAt(i + 1)
    if (c === 47 && next === 47) {
      const end = code.indexOf('\n', i)
      blank(i, end < 0 ? n : end)
      if (end >= 0) fixedBreak?.(end, 'comment')
      i = end < 0 ? n : end
    } else if (c === 47 && next === 42) {
      const end = code.indexOf('*/', i + 2)
      const stop = end < 0 ? n : end + 2
      blank(i, stop)
      i = stop
    } else if (c === 34 || c === 39) {
      let j = i + 1
      while (j < n && code.charCodeAt(j) !== c && code.charCodeAt(j) !== 10) j += code.charCodeAt(j) === 92 ? 2 : 1
      blank(i + 1, j)
      i = j < n && code.charCodeAt(j) === c ? j + 1 : j
      prev = String.fromCharCode(c)
      word = ''
    } else if (c === 96) {
      i = afterTemplate(template(i + 1))
    } else if (c === 47 && (prev === '' || (prev === 'a' ? BEFORE_REGEX.has(word) : !/[)\]`'"]/.test(prev)))) {
      let j = i + 1
      let inClass = false
      while (j < n && code.charCodeAt(j) !== 10) {
        const r = code.charCodeAt(j)
        if (r === 92) {
          j += 2
          continue
        }
        if (r === 91) inClass = true
        else if (r === 93) inClass = false
        else if (r === 47 && !inClass) break
        j++
      }
      blank(i + 1, j)
      i = j + 1
      prev = 'a'
      word = ''
    } else if (isWordCode(c)) {
      let j = i + 1
      while (j < n && isWordCode(code.charCodeAt(j))) j++
      word = code.slice(i, j)
      prev = 'a'
      i = j
    } else if (isSpaceCode(c)) {
      i++
    } else {
      if (c === 123) depth++
      else if (c === 125) {
        if (depth === 0 && templates.length > 0) {
          depth = templates.pop() as number
          i = afterTemplate(template(i + 1))
          continue
        }
        depth = Math.max(0, depth - 1)
      }
      prev = code[i] as string
      word = ''
      i++
    }
  }
  if (ranges.length === 0) return code
  let out = ''
  let last = 0
  for (let r = 0; r < ranges.length; r += 2) {
    const from = ranges[r] as number
    const to = ranges[r + 1] as number
    out += code.slice(last, from) + code.slice(from, to).replace(/[^\n]/g, ' ')
    last = to
  }
  return out + code.slice(last)
}

/** [A-Za-z0-9_$], as \w and $ match them. */
const isWordCode = (c: number): boolean => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95 || c === 36
/** What \s matches. */
const isSpaceCode = (c: number): boolean => c === 32 || (c >= 9 && c <= 13) || (c > 127 && /\s/.test(String.fromCharCode(c)))

const STATIC_IMPORT = /(?<![\w$.])import\s*(?:([\w$*{}\s,]+?)\s*\bfrom\s*)?(["'])/g
const EXPORT_FROM = /(?<![\w$.])export\s*(\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})\s*from\s*(["'])/g
const DYNAMIC_IMPORT = /(?<![\w$.])import\s*\(\s*(["'])/g

/** The imports and re-exports in compiled code, in order. */
export function findImports(code: string): FoundImport[] {
  const masked = maskCode(code)
  const lineStarts = [0]
  for (let k = code.indexOf('\n'); k >= 0; k = code.indexOf('\n', k + 1)) lineStarts.push(k + 1)
  const lineAt = (at: number): number => {
    let lo = 0
    let hi = lineStarts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if ((lineStarts[mid] as number) <= at) lo = mid
      else hi = mid - 1
    }
    return lo + 1
  }
  const found: FoundImport[] = []
  const scan = (re: RegExp, kind: FoundImport['kind'], clauseGroup: number | null): void => {
    re.lastIndex = 0
    for (let m = re.exec(masked); m; m = re.exec(masked)) {
      const open = m.index + m[0].length - 1
      const quote = masked[open] as string
      const close = masked.indexOf(quote, open + 1)
      if (close < 0 || masked.slice(open + 1, close).includes('\n')) continue
      found.push({ kind, start: m.index, end: close + 1, clause: clauseGroup === null ? '' : (m[clauseGroup] ?? '').trim(), spec: code.slice(open + 1, close), line: lineAt(m.index) })
    }
  }
  scan(STATIC_IMPORT, 'import', 1)
  scan(EXPORT_FROM, 'export', 1)
  scan(DYNAMIC_IMPORT, 'dynamic', null)
  return found.sort((a, b) => a.start - b.start)
}

/** What an import's clause names: a default, a namespace and named imports (imported → local). */
interface Clause {
  def: string | null
  ns: string | null
  named: Array<{ name: string; local: string }>
}

function parseClause(clause: string): Clause {
  const out: Clause = { def: null, ns: null, named: [] }
  const braces = /\{([^}]*)\}/.exec(clause)
  if (braces) {
    for (const part of (braces[1] ?? '').split(',')) {
      const m = /^\s*([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(part)
      if (m) out.named.push({ name: m[1] as string, local: m[2] ?? (m[1] as string) })
    }
  }
  const ns = /\*\s*as\s+([\w$]+)/.exec(clause)
  if (ns) out.ns = ns[1] as string
  const def = /^\s*([\w$]+)\s*(?:,|$)/.exec(clause.replace(/\{[^}]*\}/, ''))
  if (def && def[1] !== 'as') out.def = def[1] as string
  return out
}

function clauseText(c: Clause): string {
  const named = c.named.length > 0 ? `{ ${c.named.map((s) => (s.name === s.local ? s.name : `${s.name} as ${s.local}`)).join(', ')} }` : null
  return [c.def, c.ns ? `* as ${c.ns}` : named].filter(Boolean).join(', ')
}

/** lucide-react's exports in the kit: each name's file under lucide-react/, and what that file exports it as. */
export type LucideExports = ReadonlyMap<string, { file: string; name: string }>

/**
 * Reads the kit's lucide-react/exports.json (name → file, or name → { file,
 * export }). An icon's file exports it as its default, as do the files named
 * after their one export (createLucideIcon, Icon); the namespace `icons` stays
 * with the whole set.
 */
export function parseLucideExports(json: unknown): LucideExports {
  const out = new Map<string, { file: string; name: string }>()
  if (!json || typeof json !== 'object') return out
  for (const [name, value] of Object.entries(json as Record<string, unknown>)) {
    if (name === 'icons') continue
    const file = typeof value === 'string' ? value : value && typeof value === 'object' ? ((value as { file?: unknown; path?: unknown }).file ?? (value as { path?: unknown }).path) : null
    if (typeof file !== 'string' || file.includes('..') || file.startsWith('/')) continue
    const given = value && typeof value === 'object' ? ((value as { export?: unknown; name?: unknown }).export ?? (value as { name?: unknown }).name) : null
    const base = (file.split('/').pop() ?? '').replace(/\.m?js$/, '')
    const named = typeof given === 'string' ? given : (/^icons\//.test(file) && !/^icons\/index\./.test(file)) || base === name ? 'default' : name
    out.set(name, { file, name: named })
  }
  return out
}

/** The radix-ui namespaces, by the one-package name an app may still import them under (@radix-ui/react-dialog). */
const RADIX = new Set(['accessible-icon', 'accordion', 'alert-dialog', 'aspect-ratio', 'avatar', 'checkbox', 'collapsible', 'context-menu', 'dialog', 'direction', 'dropdown-menu', 'form', 'hover-card', 'label', 'menubar', 'navigation-menu', 'popover', 'portal', 'progress', 'radio-group', 'scroll-area', 'select', 'separator', 'slider', 'slot', 'switch', 'tabs', 'toast', 'toggle', 'toggle-group', 'toolbar', 'tooltip', 'visually-hidden'])
const radixName = (part: string): string => part.replace(/(^|-)([a-z])/g, (_m, _d, ch: string) => ch.toUpperCase())

/** Bare names an app may write by habit, and the kit's name for the same library. */
const ALIASES: Record<string, string> = { 'framer-motion': 'motion/react' }

/** What an import inside a React app is rewritten against. */
export interface ImportContext {
  /** The importing file's path in the pack. */
  from: string
  /** The app's folder: `@/` is its src/ folder. */
  root: string
  /** Whether the pack has a file. */
  exists(path: string): boolean
  /** The kit's address in the page: /__atelier/kit/<major>. */
  kitBase: string
  /** lucide-react's per-icon files, or null when the kit has no list of them. */
  lucide: LucideExports | null
  /** Whether the kit has date-fns/<name>.js. */
  dateFns(name: string): boolean
  /** A file's address in the page, or null when the page can't reach it (an app's server serves one folder); by default /<path>. */
  href?(path: string): string | null
}

const STYLE_EXT = /\.css$/i
const JSON_EXT = /\.json$/i
const MODULE_EXT = /\.(m?js|jsx|tsx?|mts)$/i
const PROBES = ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.mts', '/index.tsx', '/index.ts', '/index.jsx', '/index.js']

/** A local import's file in the pack, probing extensions the way build tools do; null when there is none. */
export function resolveLocal(spec: string, ctx: Pick<ImportContext, 'from' | 'root' | 'exists'>): string | null {
  const bases: string[] = []
  if (spec.startsWith('@/')) bases.push(posix.join(ctx.root, 'src', spec.slice(2)))
  else if (spec.startsWith('/')) bases.push(posix.normalize(spec.slice(1)), posix.join(ctx.root, spec.slice(1)))
  else bases.push(posix.normalize(posix.join(posix.dirname(ctx.from), spec)))
  for (const raw of bases) {
    const base = raw.replace(/\/+$/, '')
    if (!base || base === '.' || base.startsWith('../')) continue
    const ext = /\.[A-Za-z0-9]+$/.test(base.split('/').pop() ?? '')
    if (ext && ctx.exists(base)) return base
    // TypeScript's own habit: ./x.js names ./x.ts.
    const swapped = /\.(m?)jsx?$/.exec(base)
    if (swapped) {
      const stem = base.slice(0, swapped.index)
      for (const alt of swapped[1] ? ['.mts'] : ['.ts', '.tsx']) if (ctx.exists(stem + alt)) return stem + alt
    }
    for (const probe of PROBES) if (ctx.exists(base + probe)) return base + probe
  }
  return null
}

const urlOf = (path: string): string => `/${encodeURI(path)}`

/** Adds a stylesheet once per page and waits for it, so the app never draws unstyled; a stylesheet that says it didn't compile makes the import fail with its problem. */
const STYLE_LOADER =
  '((seen) => (u) => seen.get(u) ?? (seen.set(u, new Promise((ok, fail) => { const l = document.createElement("link"); l.rel = "stylesheet"; l.href = u; ' +
  'l.onload = () => { const r = l.sheet && l.sheet.cssRules[0]; const e = r && r.style ? r.style.getPropertyValue("--atelier-compile-error").trim() : ""; if (!e) return ok(); let m = e; try { m = JSON.parse(e) } catch {} fail(new Error(m)) }; ' +
  'l.onerror = () => fail(new Error("Couldn’t load the stylesheet " + u)); document.head.append(l) })), seen.get(u)))(new Map())'
const styleImport = (url: string): string => `await (globalThis[Symbol.for("atelier.styles")] ??= ${STYLE_LOADER})(${JSON.stringify(url)});`

/**
 * Rewrites a compiled module's imports for the browser: local ones (./, ../,
 * /, @/) to the files they name, stylesheets to a <link> added once, JSON with
 * its import attribute, other files to their address; named lucide-react and
 * date-fns imports to one file each; old package names to the kit's. Bare
 * names otherwise stay for the import map. A local import that names nothing
 * is a problem, at its line. Line breaks stay where they were.
 */
export function rewriteImports(code: string, ctx: ImportContext): { code: string; errors: CompileError[] } {
  const errors: CompileError[] = []
  const imports = findImports(code)
  let out = ''
  let at = 0
  for (const imp of imports) {
    const replacement = rewriteOne(imp, code, ctx, errors)
    if (replacement === null) continue
    const original = code.slice(imp.start, imp.end)
    out += code.slice(at, imp.start) + replacement + '\n'.repeat((original.match(/\n/g) ?? []).length)
    at = imp.end
  }
  return { code: out + code.slice(at), errors }
}

function rewriteOne(imp: FoundImport, code: string, ctx: ImportContext, errors: CompileError[]): string | null {
  const { spec, clause } = imp
  const head = (to: string): string => code.slice(imp.start, imp.end).replace(/(["'])[^"']*\1$/, JSON.stringify(to))
  // The kit and Atelier's own files are addresses already.
  if (spec.startsWith('/__atelier/')) return null
  if (/^(\.{1,2}\/|\/(?!\/)|@\/)/.test(spec)) {
    const path = resolveLocal(spec, ctx)
    if (!path) {
      if (imp.kind !== 'dynamic') errors.push({ file: ctx.from, line: imp.line, message: `can't find "${spec}" in the pack (looked for it as written and with ${PROBES.slice(0, 4).join(', ')} and /index.*)` })
      return null
    }
    const url = ctx.href ? ctx.href(path) : urlOf(path)
    if (url === null) {
      errors.push({ file: ctx.from, line: imp.line, message: `"${spec}" is outside the folder this page is served from: move it in, or serve a folder that holds both` })
      return null
    }
    if (STYLE_EXT.test(path)) {
      if (imp.kind === 'dynamic') return null
      if (clause || imp.kind === 'export') {
        errors.push({ file: ctx.from, line: imp.line, message: `"${spec}" is a stylesheet: import it for its effect alone (import "${spec}"), and use its classes by name` })
        return null
      }
      return styleImport(url)
    }
    if (JSON_EXT.test(path) && imp.kind === 'import' && clause) {
      const attributed = /^\s*(with|assert)\s*\{/.test(code.slice(imp.end))
      return attributed ? head(url) : `${head(url)} with { type: "json" }`
    }
    if (!MODULE_EXT.test(path) && !JSON_EXT.test(path) && imp.kind === 'import') {
      // A picture, a font, a sound: its address, the way build tools give it.
      if (!clause) return ';'
      const c = parseClause(clause)
      if (!c.def || c.ns || c.named.length > 0) {
        errors.push({ file: ctx.from, line: imp.line, message: `"${spec}" is a file, not a module: import its address as a default (import src from "${spec}")` })
        return null
      }
      return `const ${c.def} = ${JSON.stringify(url)};`
    }
    return head(url)
  }
  const alias = ALIASES[spec]
  if (alias) return head(alias)
  const radix = /^@radix-ui\/react-([a-z-]+)$/.exec(spec)
  if (radix && RADIX.has(radix[1] as string) && imp.kind === 'import' && clause) {
    const name = radixName(radix[1] as string)
    const c = parseClause(clause)
    const local = c.ns ?? `__radix${name}`
    const named = c.named.map((s) => (s.name === s.local ? s.name : `${s.name}: ${s.local}`))
    return `import { ${name} as ${local} } from "radix-ui";${named.length > 0 ? ` const { ${named.join(', ')} } = ${local};` : ''}${c.def ? ` const ${c.def} = ${local};` : ''}`
  }
  // A subpath of a package the kit vendors one module per file (date-fns/format, date-fns/locale/en-US,
  // lucide-react/icons/house): that file, which ends in .js where a bundler would have found it without.
  const sub = /^(date-fns|lucide-react)\/([\w-]+(?:\/[\w-]+)*)$/.exec(spec)
  if (sub && spec !== 'date-fns/locale') return head(`${ctx.kitBase}/${sub[1]}/${sub[2]}.js`)
  if (imp.kind !== 'import' || !clause) return null
  if (spec === 'lucide-react' && ctx.lucide) {
    const lucide = ctx.lucide
    const c = parseClause(clause)
    const lines: string[] = []
    const rest: Clause = { def: c.def, ns: c.ns, named: [] }
    for (const s of c.named) {
      const hit = lucide.get(s.name)
      if (!hit) {
        rest.named.push(s)
        continue
      }
      const url = `${ctx.kitBase}/lucide-react/${hit.file}`
      lines.push(hit.name === 'default' ? `import ${s.local} from ${JSON.stringify(url)};` : `import { ${hit.name === s.local ? hit.name : `${hit.name} as ${s.local}`} } from ${JSON.stringify(url)};`)
    }
    if (lines.length === 0) return null
    const left = clauseText(rest)
    return [...lines, ...(left ? [`import ${left} from "lucide-react";`] : [])].join(' ')
  }
  if (spec === 'date-fns') {
    const c = parseClause(clause)
    const lines: string[] = []
    const rest: Clause = { def: c.def, ns: c.ns, named: [] }
    for (const s of c.named) {
      if (!/^[A-Za-z]\w*$/.test(s.name) || !ctx.dateFns(s.name)) {
        rest.named.push(s)
        continue
      }
      lines.push(`import { ${s.name === s.local ? s.name : `${s.name} as ${s.local}`} } from ${JSON.stringify(`${ctx.kitBase}/date-fns/${s.name}.js`)};`)
    }
    if (lines.length === 0) return null
    const left = clauseText(rest)
    return [...lines, ...(left ? [`import ${left} from "date-fns";`] : [])].join(' ')
  }
  return null
}

// ---- Tailwind ----

/** A stylesheet Tailwind builds: one that imports tailwindcss. */
export const isTailwindCss = (text: string): boolean => /@import\s+(?:url\(\s*)?["']tailwindcss(?:\/[^"']*)?["']/.test(text)

/** The files an app's class names are found in. */
const CANDIDATE_FILE = /\.(html?|tsx?|jsx|m?js|mts|css)$/i
const CANDIDATES_MAX = 80_000
/** One file adds at most this many new ones, so a big data file (a word list, a catalogue) can't use up the room. */
const CANDIDATES_PER_FILE = 16_000

const CANDIDATE_MAX_LENGTH = 200

/** A string literal on one line ('…', "…") or a template literal (`…`, over lines). */
const STRING_LITERAL = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g

/**
 * Every token in these texts that could be a class name, as Tailwind's
 * candidates. A bracket keeps what is inside it whole, quotes and all, so
 * `[&_svg:not([class*='size-'])]:size-4`, `has-[>svg]:px-3` and
 * `w-[calc(var(--x)-1rem)]` stay one candidate. Two passes, kept together:
 * the whole text cut at spaces, quotes and code's punctuation outside
 * brackets; and each string literal's text cut at spaces outside brackets
 * (class lists in arrays and templates). Tokens that aren't classes cost
 * nothing; Tailwind skips them.
 */
export function tailwindCandidates(texts: Iterable<string>): string[] {
  const out = new Set<string>()
  let fromThis = 0
  const keep = (token: string): void => {
    if (out.has(token) || fromThis >= CANDIDATES_PER_FILE || out.size >= CANDIDATES_MAX) return
    out.add(token)
    fromThis++
  }
  const add = (token: string): void => {
    if (!token || token.length > CANDIDATE_MAX_LENGTH) return
    keep(token)
    // `{ hidden: open }` and "… use flex." name classes too.
    const bare = token.replace(/[:.,]+$/, '')
    if (bare && bare !== token) keep(bare)
  }
  for (const text of texts) {
    fromThis = 0
    splitCandidates(text, true, add)
    for (const m of text.matchAll(STRING_LITERAL)) {
      const inner = m[0].slice(1, -1)
      splitCandidates(inner, false, add)
      // A template's ${…} holds strings of its own.
      if (m[0][0] === '`' && inner.includes('${')) for (const n of inner.matchAll(STRING_LITERAL)) splitCandidates(n[0].slice(1, -1), false, add)
    }
    if (out.size >= CANDIDATES_MAX) break
  }
  return [...out]
}

/** Characters that end a candidate outside brackets, in code: quotes and punctuation (spaces always do). */
const CODE_CUT = new Set([...'"\'`{}();,=<>)]'])

/**
 * Cuts text into candidates at spaces, and in code also at quotes and
 * punctuation, never inside [ ] (nor inside the ( ) of `bg-(--x)`), so
 * arbitrary values and variants stay whole. A line break ends any bracket.
 */
function splitCandidates(text: string, code: boolean, add: (token: string) => void): void {
  let start = -1
  let depth = 0
  const n = text.length
  for (let i = 0; i <= n; i++) {
    const c = i < n ? (text[i] as string) : '\n'
    if (c === '\n' || c === ' ' || c === '\t' || c === '\r' || (depth > 0 && i - start > CANDIDATE_MAX_LENGTH)) {
      if (start >= 0) add(text.slice(start, i))
      start = -1
      depth = 0
      continue
    }
    if (depth > 0) {
      if (c === '[' || c === '(') depth++
      else if (c === ']' || c === ')') depth--
      continue
    }
    if (c === '[' || (c === '(' && start >= 0 && text[i - 1] === '-')) {
      if (start < 0) start = i
      depth = 1
      continue
    }
    if (code && CODE_CUT.has(c)) {
      if (start >= 0) add(text.slice(start, i))
      start = -1
      continue
    }
    if (start < 0) start = i
  }
}

/** What a Tailwind stylesheet reads besides itself. */
export interface StyleSource {
  /** One of the pack's files, or null. */
  read(path: string): Promise<Buffer | null> | Buffer | null
  /** Where one of the kit's files would be on disk, a path under its major's folder; null for one it can't have. */
  kitFile(path: string): string | null
}

const STYLESHEETS_MAX = 64

/** tailwindcss's own folder (its index.css, theme.css, preflight.css). */
const tailwindDir = (): string => dirname(load.resolve('tailwindcss/package.json'))

/** Where an @import of a Tailwind stylesheet is: on disk (tailwindcss, the kit) or in the pack. */
function locateStylesheet(id: string, base: string, src: StyleSource | null): { disk: string } | { pack: string } | null {
  const plain = id.replace(/^url\(\s*["']?|["']?\s*\)$/g, '')
  if (plain === 'tailwindcss') return { disk: join(tailwindDir(), 'index.css') }
  if (plain.startsWith('tailwindcss/')) {
    try {
      return { disk: load.resolve(plain) }
    } catch {
      return null
    }
  }
  if (plain.startsWith('atelier-kit/') || plain === 'tw-animate-css' || plain.startsWith('tw-animate-css/')) {
    if (!src || plain.split('/').includes('..')) return null
    const tries = plain === 'tw-animate-css' ? ['tw-animate-css/tw-animate.css', 'tw-animate-css/dist/tw-animate.css', 'tw-animate-css/index.css'] : [/\.css$/.test(plain) ? plain : `${plain}.css`, plain]
    for (const rel of tries) {
      const disk = src.kitFile(rel)
      if (disk && existsSync(disk)) return { disk }
    }
    return null
  }
  if (base.startsWith('pack:')) {
    const dir = base.slice('pack:'.length)
    if (/^(\.{1,2}\/|@\/|\/(?!\/))/.test(plain) || !plain.includes(':')) {
      const root = dir.split('/')[0] ?? ''
      const path = plain.startsWith('@/') ? posix.join(root, 'src', plain.slice(2)) : plain.startsWith('/') ? posix.normalize(plain.slice(1)) : posix.normalize(posix.join(dir, plain))
      return path.startsWith('../') || path === '..' ? null : { pack: /\.css$/i.test(path) ? path : `${path}.css` }
    }
    return null
  }
  // A stylesheet on disk importing its neighbours: only inside tailwindcss's folder or the kit's.
  if (!/^\.{1,2}\//.test(plain)) return null
  const disk = resolve(base, plain)
  const kitRoot = src?.kitFile('') ?? null
  const roots = [tailwindDir(), ...(kitRoot ? [resolve(kitRoot)] : [])]
  return roots.some((r) => disk.startsWith(r + sep)) ? { disk } : null
}

/** Tailwind's error as a file, a line and a message: its syntax errors say where; others are found by what they name. */
function tailwindError(path: string, css: string, err: unknown): CompileError {
  const raw = (err instanceof Error ? err.message : String(err)).split('\nRequire stack:')[0] as string
  const at = /^(.+?):(\d+):(\d+): ([\s\S]*)$/.exec(raw)
  if (at) return { file: at[1] as string, line: Number(at[2]), message: (at[4] as string).trim() }
  // A plugin or a config file would be JavaScript from the pack running here: never loaded.
  const plugin = /No `loadModule` function/.test(raw)
  const message = plugin ? `@plugin and @config load JavaScript, which ${BRAND_NAME} doesn't run in a stylesheet. Use @theme, @utility and @custom-variant in the CSS instead` : raw.trim()
  const named = plugin ? null : (/`([^`]+)`/.exec(raw)?.[1] ?? null)
  const index = css.split('\n').findIndex((l) => (plugin ? /@(plugin|config)\b/.test(l) : named ? l.includes(named) : false))
  return { file: path, line: index >= 0 ? index + 1 : 1, message: message.split('\n')[0] as string }
}

/** The kit's Tailwind theme, as an app imports it. */
const KIT_THEME = 'atelier-kit/tailwind.css'

/** The CSS with its comments blanked (newlines kept), so a search finds only real statements. */
const maskCss = (css: string): string => css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, (c) => c.replace(/[^\n]/g, ' '))

/**
 * A stylesheet that imports tailwindcss but not the kit's theme gets the theme
 * right after Tailwind (on the same line, so lines in errors stay true), so
 * bg-primary, text-muted-foreground and the rest always exist. The app's own
 * @theme comes later in the file, so it still wins.
 */
export function withKitTheme(css: string): string {
  const masked = maskCss(css)
  if (/@import\s+(?:url\(\s*)?["']atelier-kit\/tailwind(?:\.css)?["']/.test(masked)) return css
  let end = -1
  for (const m of masked.matchAll(/@import\s+(?:url\(\s*)?["']tailwindcss(?:\/[^"']*)?["'][^;]*;/g)) end = m.index + m[0].length
  return end < 0 ? css : `${css.slice(0, end)} @import "${KIT_THEME}";${css.slice(end)}`
}

/** Whether a url() in CSS names a file beside the stylesheet (not an address, a data: URL, a #fragment or /root). */
const relativeUrl = (value: string): boolean => value.length > 0 && !/^([a-z][a-z0-9+.-]*:|\/|#)/i.test(value)

/**
 * A stylesheet imported from another folder of the pack, with its relative
 * url()s rewritten to work from the folder of the stylesheet it ends up in
 * (Tailwind inlines imports). @import url()s are left for Tailwind to resolve.
 */
export function rebaseCssUrls(css: string, fromDir: string, toDir: string): string {
  if (fromDir === toDir) return css
  return css.replace(/url\(\s*(?:(["'])([^"'\n]*)\1|([^)"'\s]+))\s*\)/g, (whole: string, quote: string | undefined, quoted: string | undefined, bare: string | undefined, at: number) => {
    const value = quoted ?? bare ?? ''
    if (!relativeUrl(value) || /@import\s*$/.test(css.slice(Math.max(0, at - 16), at))) return whole
    // Both from the pack's root, so nothing depends on the working folder.
    let rel = posix.relative(posix.join('/', toDir), posix.join('/', fromDir, value))
    if (!rel.startsWith('.')) rel = `./${rel}`
    return `url(${quote ?? '"'}${rel}${quote ?? '"'})`
  })
}

/** Compiles a Tailwind stylesheet with these candidates. Nothing in a pack runs here: plugins and config files are refused. */
export async function compileTailwind(path: string, css: string, candidates: readonly string[], src: StyleSource | null): Promise<{ css: string } | { error: CompileError }> {
  compileCounts.tailwind++
  let loaded = 0
  // The kit's theme goes in only when this kit has it (a check without a kit compiles the file as written).
  const themed = src && locateStylesheet(KIT_THEME, `pack:${posix.dirname(path)}`, src) ? withKitTheme(css) : css
  try {
    const compiler = await tailwindLib().compile(themed, {
      base: `pack:${posix.dirname(path)}`,
      from: path,
      loadStylesheet: async (id, base) => {
        if (++loaded > STYLESHEETS_MAX) throw new Error(`${path} imports more than ${STYLESHEETS_MAX} stylesheets`)
        const where = locateStylesheet(id, base, src)
        if (where && 'disk' in where) {
          try {
            return { path: where.disk, base: dirname(where.disk), content: await readFile(where.disk, 'utf8') }
          } catch {
            throw new Error(`Can't find \`${id}\``)
          }
        }
        if (where && src) {
          const data = await src.read(where.pack)
          // Inlined into this stylesheet: its url()s must work from here.
          if (data) return { path: where.pack, base: `pack:${posix.dirname(where.pack)}`, content: rebaseCssUrls(data.toString('utf8'), posix.dirname(where.pack), posix.dirname(path)) }
        }
        if (id.startsWith('atelier-kit/') || id.startsWith('tw-animate-css')) throw new Error(`Can't find \`${id}\` in the ${BRAND_NAME} kit`)
        throw new Error(`Can't find \`${id}\``)
      },
    })
    return { css: compiler.build([...candidates]) }
  } catch (err) {
    return { error: tailwindError(path, css, err) }
  }
}

/** A stylesheet that shows its file's problem on the page, and says it to the import that loads it (STYLE_LOADER). */
export function errorStylesheet(error: CompileError): string {
  // One line, only \" and \\ escaped: the same text as a CSS string and as JSON.
  const text = JSON.stringify(describeCompileError(error).replace(/[\u0000-\u001f\u007f]+/g, ' '))
  return `:root { --atelier-compile-error: ${text}; }
html::before { content: ${JSON.stringify(`${BRAND_NAME} couldn’t compile this stylesheet: `)} ${text}; position: fixed; left: 0; right: 0; bottom: 0; z-index: 2147483647; padding: 12px 16px; white-space: pre-wrap; font: 13px/1.5 ui-monospace, Menlo, monospace; background: #fff5f5; color: #8a1c1c; border-top: 2px solid #d33; }
`
}

/**
 * Syntax problems Tailwind would refuse (a brace without its pair, a string
 * left open), found without compiling, and Tailwind 3's directives.
 */
export function cssSyntaxProblems(path: string, css: string): CompileError[] {
  const open: number[] = []
  let line = 1
  for (let i = 0; i < css.length; i++) {
    const c = css[i]
    if (c === '\n') line++
    else if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      const stop = end < 0 ? css.length : end + 2
      for (let k = i; k < stop; k++) if (css[k] === '\n') line++
      i = stop - 1
    } else if (c === '"' || c === "'") {
      let j = i + 1
      while (j < css.length && css[j] !== c && css[j] !== '\n') j += css[j] === '\\' ? 2 : 1
      if (j >= css.length || css[j] === '\n') return [{ file: path, line, message: `Unterminated string: ${css.slice(i, Math.min(j, i + 40))}` }]
      i = j
    } else if (c === '{') open.push(line)
    else if (c === '}') {
      if (open.length === 0) return [{ file: path, line, message: 'Missing opening {' }]
      open.pop()
    }
  }
  if (open.length > 0) return [{ file: path, line: open[open.length - 1] as number, message: 'Missing closing } for the { here' }]
  const v3 = /@tailwind\s+(base|components)\b/.exec(css)
  if (v3) return [{ file: path, line: css.slice(0, v3.index).split('\n').length, message: '@tailwind base and components are Tailwind 3. Tailwind 4 starts with @import "tailwindcss";' }]
  return []
}

// ---- serving ----

/** What a React app's files are served from (src/main/packs/sandbox.ts). */
export interface ReactAppFiles extends StyleSource {
  /** The app's folder in the pack. */
  root: string
  /** The kit's address in the page: /__atelier/kit/<major>. */
  kitBase: string
  /** Whether the pack has a file. */
  exists(path: string): boolean
  /** Every file of the pack, for the class names its app's files use. */
  list(): string[]
  /** The pack's version when its files can't change under it, so compiled CSS is kept by it; null to key by content alone. */
  stamp: string | null
  /** A file's address in the page, when it isn't /<path> (an app's own server, ImportContext.href). */
  href?(path: string): string | null
  /** Served for hot updates (a Studio draft, a linked folder): modules register their components for Fast Refresh. */
  hot?: boolean
}

/** The files of a React app that go through the compiler when served: sources, plain modules (their imports) and stylesheets. */
export const compiledInReactApp = (path: string): boolean => /\.(tsx|ts|jsx|mts|m?js|css)$/i.test(path)

const JS_TYPE = 'text/javascript; charset=utf-8'
const CSS_TYPE = 'text/css; charset=utf-8'

const lucideLists = new Map<string, LucideExports | null>()
const dateFnsLists = new Map<string, Set<string>>()

function lucideOf(src: StyleSource): LucideExports | null {
  const file = src.kitFile('lucide-react/exports.json')
  if (!file) return null
  if (!lucideLists.has(file)) {
    let list: LucideExports | null = null
    try {
      list = parseLucideExports(JSON.parse(readFileSync(file, 'utf8')))
    } catch {
      // No list in this kit: named imports go to the whole set.
    }
    lucideLists.set(file, list)
  }
  return lucideLists.get(file) ?? null
}

function dateFnsOf(src: StyleSource): Set<string> {
  const dir = src.kitFile('date-fns')
  if (!dir) return new Set()
  let names = dateFnsLists.get(dir)
  if (!names) {
    names = new Set()
    try {
      for (const f of readdirSync(dir)) if (/^[A-Za-z]\w*\.js$/.test(f)) names.add(f.slice(0, -3))
    } catch {
      // No date-fns in this kit: named imports go to its index.
    }
    dateFnsLists.set(dir, names)
  }
  return names
}

/** A module's imports rewritten for the page, or the module that reports why it can't be. */
function servedModule(path: string, code: string, files: ReactAppFiles): string {
  const dates = dateFnsOf(files)
  const rewritten = rewriteImports(code, { from: path, root: files.root, exists: (p) => files.exists(p), kitBase: files.kitBase, lucide: lucideOf(files), dateFns: (n) => dates.has(n), ...(files.href ? { href: files.href } : {}) })
  return rewritten.errors.length > 0 ? errorModule(rewritten.errors, code) : rewritten.code
}

/** Compiled stylesheets: by pack version and path when there is one, and by everything they're built from. */
const stylesByStamp = new Kept<string>(32, 24 * 1024 * 1024)
const stylesByContent = new Kept<string>(32, 24 * 1024 * 1024)
/** Tailwind's verdict on a stylesheet as served (its problems don't depend on the classes), for compileProblems. */
const styleProblems = new Kept<CompileError[]>(256, 1024 * 1024)
const stylesPending = new Map<string, Promise<string>>()

async function servedStylesheet(path: string, css: string, files: ReactAppFiles): Promise<string> {
  const byStamp = files.stamp === null ? null : sha(files.stamp, path)
  const quick = byStamp ? stylesByStamp.get(byStamp) : undefined
  if (quick !== undefined) return quick
  const syntax = cssSyntaxProblems(path, css)
  if (syntax.length > 0) return errorStylesheet(syntax[0] as CompileError)
  // The class names: every token in the app's text files.
  // Markup first (components, pages, stylesheets), then plain scripts, where big data usually lives.
  const markup = (p: string): number => (/\.(tsx|jsx|html?|css)$/i.test(p) ? 0 : 1)
  const sources = files
    .list()
    .filter((p) => p.startsWith(`${files.root}/`) && CANDIDATE_FILE.test(p))
    .sort((a, b) => markup(a) - markup(b) || (a < b ? -1 : a > b ? 1 : 0))
  const texts: string[] = []
  const hashes: string[] = []
  for (const p of sources) {
    const data = p === path ? Buffer.from(css) : await files.read(p)
    if (!data || data.length > 2 * 1024 * 1024) continue
    const text = data.toString('utf8')
    texts.push(text)
    hashes.push(`${p} ${sha(text)}`)
  }
  if (!sources.includes(path)) texts.push(css)
  // A stylesheet can @import one from elsewhere in the pack (a shared theme): those are part of what it's built from.
  for (const p of files.list().filter((f) => !f.startsWith(`${files.root}/`) && /\.css$/i.test(f)).sort()) {
    const data = await files.read(p)
    if (data) hashes.push(`${p} ${sha(data.toString('utf8'))}`)
  }
  const key = sha(`tailwindcss ${tailwindVersion()}`, path, css, ...hashes)
  let body = stylesByContent.get(key)
  if (body === undefined) {
    let pending = stylesPending.get(key)
    if (!pending) {
      pending = compileTailwind(path, css, tailwindCandidates(texts), files).then((r) => {
        styleProblems.set(sha(path, css), 'error' in r ? [r.error] : [], 200)
        return 'error' in r ? errorStylesheet(r.error) : r.css
      })
      stylesPending.set(key, pending)
      pending.finally(() => stylesPending.delete(key)).catch(() => undefined)
    }
    body = await pending
    stylesByContent.set(key, body, body.length)
  }
  if (byStamp) stylesByStamp.set(byStamp, body, body.length)
  return body
}

let twVersion: string | null = null
const tailwindVersion = (): string => (twVersion ??= (load('tailwindcss/package.json') as { version: string }).version)

/**
 * A React app's file as the page gets it: TS and JSX compiled, imports
 * rewritten, Tailwind built. Any other stylesheet is served as it is.
 */
export async function serveReactFile(path: string, data: Buffer, files: ReactAppFiles): Promise<{ type: string; body: string }> {
  const text = data.toString('utf8')
  if (/\.css$/i.test(path)) return { type: CSS_TYPE, body: isTailwindCss(text) ? await servedStylesheet(path, text, files) : text }
  if (!isReactSource(path)) return { type: JS_TYPE, body: servedModule(path, text, files) }
  const compiled = transformModule(path, text, { hot: files.hot === true })
  if (compiled.code === null) return { type: JS_TYPE, body: errorModule(compiled.errors, text) }
  return { type: JS_TYPE, body: servedModule(path, compiled.code, files) }
}

// ---- problems ----

/** The kit that checks resolve atelier-kit/ and tw-animate-css against, set where packs are served. */
let checkKit: ((path: string) => string | null) | null = null

/** Sets the kit stylesheet checks read (`<path>` under the React kit major's folder). */
export function setCheckKit(kitFile: ((path: string) => string | null) | null): void {
  checkKit = kitFile
}

/** The pack's other files, for the checks that look past one file: whether a file is there, and its text. */
export interface PackFileLookup {
  exists(path: string): boolean
  /** The file's bytes or text, or null when it isn't there; read only for the files a check needs. */
  read(path: string): string | Buffer | null
  /** The app's folder ("@/" is its src/); by default the part of the path before its first /src/. */
  root?: string
}

/** A module the pack serves as JavaScript: what its importers' names are checked against. */
const SCRIPT_FILE = /\.(m?js|jsx|tsx?|mts)$/i

/**
 * The local imports in a compiled module that the pack can't satisfy: a
 * relative or "@/" path that names no file, and a name the file it names
 * doesn't export (types are compiled away first, so only values count). A
 * file that re-exports everything from another (export * from) isn't
 * checked by name. Synchronous; reads only the files imported.
 */
export function localImportProblems(path: string, code: string, files: PackFileLookup): CompileError[] {
  const src = path.indexOf('/src/')
  const root = files.root ?? (src > 0 ? path.slice(0, src) : null)
  const texts = new Map<string, string | null>()
  const textOf = (p: string): string | null => {
    if (!texts.has(p)) {
      const data = files.read(p)
      texts.set(p, data === null ? null : typeof data === 'string' ? data : data.toString('utf8'))
    }
    return texts.get(p) ?? null
  }
  const errors: CompileError[] = []
  for (const imp of findImports(code)) {
    if (imp.kind === 'dynamic' || imp.spec.startsWith('/__atelier/') || !/^(\.{1,2}\/|\/(?!\/)|@\/)/.test(imp.spec)) continue
    if (imp.spec.startsWith('@/') && root === null) continue
    const target = resolveLocal(imp.spec, { from: path, root: root ?? '', exists: (p) => files.exists(p) })
    if (!target) {
      errors.push({ file: path, line: imp.line, message: `can't find "${imp.spec}" in the pack (looked for it as written and with ${PROBES.slice(0, 4).join(', ')} and /index.*)` })
      continue
    }
    if (!imp.clause || !SCRIPT_FILE.test(target)) continue
    const c = parseClause(imp.clause)
    if (c.ns || (!c.def && c.named.length === 0)) continue
    const text = textOf(target)
    if (text === null || /(?<![\w$.])export\s*\*\s*from\b/.test(maskCode(text))) continue
    const { names, hasDefault } = exportedNames(text)
    const has = new Set(names)
    const offer = names.length > 0 ? ` (it exports ${names.slice(0, 8).join(', ')}${names.length > 8 ? ', …' : ''})` : ''
    if (c.def && imp.kind === 'import' && !hasDefault) errors.push({ file: path, line: imp.line, message: `"${imp.spec}" has no default export${offer}: import a name in braces, as in import { ${names[0] ?? c.def} } from "${imp.spec}"` })
    const missing = c.named.filter((n) => !(n.name === 'default' ? hasDefault : has.has(n.name))).map((n) => n.name)
    if (missing.length > 0) errors.push({ file: path, line: imp.line, message: `"${imp.spec}" doesn't export ${missing.map((n) => `"${n}"`).join(', ')}${offer}` })
  }
  return errors
}

/**
 * The compile problems in one file of a React app, as short lines with the
 * file and line ("app/src/App.tsx:12: Unexpected token"); none when it
 * compiles. Fast enough for every write: TS and JSX are compiled (and kept);
 * a Tailwind stylesheet is checked for syntax, plus what Tailwind said when it
 * was last served. compileProblemsAsync runs Tailwind itself. Given the
 * pack's files, a module's local imports are checked too (localImportProblems).
 */
export function compileProblems(path: string, text: string, files?: PackFileLookup): string[] {
  if (isReactSource(path)) {
    const compiled = transformModule(path, text)
    if (compiled.code === null || !files) return compiled.errors.map(describeCompileError)
    return [...compiled.errors, ...localImportProblems(path, compiled.code, files)].map(describeCompileError)
  }
  if (!/\.css$/i.test(path) || !isTailwindCss(text)) return []
  const syntax = cssSyntaxProblems(path, text)
  if (syntax.length > 0) return syntax.map(describeCompileError)
  return (styleProblems.get(sha(path, text)) ?? []).map(describeCompileError)
}

/**
 * compileProblems, with a Tailwind stylesheet compiled by Tailwind (unknown
 * classes in @apply, imports it can't find, @theme mistakes). `read` gives
 * the pack's other files for its relative imports; without it they count as
 * empty. The kit comes from `kitFile`, else the one packs are served with.
 */
export async function compileProblemsAsync(path: string, text: string, ctx: { read?(path: string): Promise<Buffer | null> | Buffer | null; kitFile?(path: string): string | null } = {}): Promise<string[]> {
  const quick = compileProblems(path, text)
  if (quick.length > 0 || !/\.css$/i.test(path) || !isTailwindCss(text)) return quick
  const kitFile = ctx.kitFile ?? checkKit
  // Without the kit, @apply of its theme's names would look wrong: syntax is all that can be said.
  if (!kitFile && /["']atelier-kit\//.test(text)) return []
  const result = await compileTailwind(path, text, [], { read: ctx.read ?? (() => Buffer.alloc(0)), kitFile: kitFile ?? (() => null) })
  return 'error' in result ? [describeCompileError(result.error)] : []
}

/** Forgets everything compiled (tests; a kit rebuilt while running). */
export function clearCompiled(): void {
  transformed.clear()
  stylesByStamp.clear()
  stylesByContent.clear()
  styleProblems.clear()
  lucideLists.clear()
  dateFnsLists.clear()
}
