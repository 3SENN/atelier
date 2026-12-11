/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */
// The kit's libraries for React apps (docs/apps.md › React apps), built into out/kit/<major>/ by
// scripts/kit/build.mjs, which merges the import-map entries this returns into importmap.json.
// Prebuilt with esbuild (ES modules, production, minified); every library imports bare `react`,
// so a page has one React however many libraries it loads.
//
//   react/index.js, react/jsx-runtime.js     React (MIT) as ES modules, with named exports
//   react-dom/index.js, react-dom/client.js  React DOM (MIT); client imports react-dom, so the two share their internals
//   react/development/, react-dom/development/, react-refresh/runtime.js
//                                            React's development build and React Fast Refresh's runtime (MIT), for hot
//                                            updates in the Studio only; hot.json lists the import-map entries a hot page
//                                            gets instead (src/main/packs/hotClient.ts)
//   radix-ui/index.js, radix-ui/react-*.js   Radix Primitives (MIT), also under each @radix-ui/react-* name
//   base-ui/index.js, base-ui/<part>.js      Base UI (MIT), also under each @base-ui/react/<part> name
//   recharts/ motion/ sonner/ cmdk/ vaul/ tanstack-react-table/ react-day-picker/ react-hook-form/
//   hookform-resolvers/ zod/ zustand/ react-router/ clsx/ tailwind-merge/ class-variance-authority/
//                                            the other libraries, one entry file per name an app imports
//   chunks/                                  code those entries share (Radix inside cmdk and vaul, zod's core), loaded once
//   lucide-react/icons/<name>.js             lucide (ISC), one icon per file; exports.json maps each export name to its file
//   lucide-react/index.js                    the whole set, for `import * as`; it shares the per-icon files' context
//   date-fns/<name>.js, date-fns/locale/     date-fns (MIT), one function per file, and the locales
//   tw-animate-css/tw-animate.css            animation utilities for Tailwind (MIT), for the app's CSS to import
//   atelier-kit/tailwind.css                 the Tailwind theme on Atelier's tokens (src/kit/tailwind.css)
//   atelier-kit/fonts/<family>.css           type families an app may choose (OFL-1.1), latin and latin-ext; index.json lists them
//
// Each library's licence sits next to it, with THIRD-PARTY-NOTICES.txt for what it bundles.
import { build } from 'esbuild'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, relative, resolve, sep } from 'node:path'
import { gzipSync } from 'node:zlib'

/** React's modules: the production CommonJS each is built from, and where it lands. */
const REACT = [
  { id: 'react', file: 'react/cjs/react.production.js', out: 'react/index' },
  { id: 'react/jsx-runtime', file: 'react/cjs/react-jsx-runtime.production.js', out: 'react/jsx-runtime' },
  { id: 'react-dom', file: 'react-dom/cjs/react-dom.production.js', out: 'react-dom/index' },
  { id: 'react-dom/client', file: 'react-dom/cjs/react-dom-client.production.js', out: 'react-dom/client' },
]
const REACT_IDS = new Set(REACT.map((r) => r.id))

/**
 * Hot updates (docs/studio.md › Hot updates): React Fast Refresh needs React's development build (the
 * production one has no refresh hooks), so a hot page's import map points React's names here instead,
 * and adds the runtime. Only Studio drafts and linked folders are served hot; installed apps never are.
 */
const HOT = [
  { id: 'react', file: 'react/cjs/react.development.js', out: 'react/development/index' },
  { id: 'react/jsx-runtime', file: 'react/cjs/react-jsx-runtime.development.js', out: 'react/development/jsx-runtime' },
  { id: 'react-dom', file: 'react-dom/cjs/react-dom.development.js', out: 'react-dom/development/index' },
  { id: 'react-dom/client', file: 'react-dom/cjs/react-dom-client.development.js', out: 'react-dom/development/client' },
  { id: 'react-refresh/runtime', file: 'react-refresh/cjs/react-refresh-runtime.development.js', out: 'react-refresh/runtime' },
]

/** The names a React app imports libraries by, and their entry files. */
const LIBRARIES = [
  { id: 'radix-ui', out: 'radix-ui/index' },
  { id: '@base-ui/react', out: 'base-ui/index' },
  { id: 'recharts', out: 'recharts/index' },
  { id: 'motion', out: 'motion/index' },
  { id: 'motion/react', out: 'motion/react' },
  { id: 'sonner', out: 'sonner/index' },
  { id: 'cmdk', out: 'cmdk/index' },
  { id: 'vaul', out: 'vaul/index' },
  { id: '@tanstack/react-table', out: 'tanstack-react-table/index' },
  { id: 'react-day-picker', out: 'react-day-picker/index' },
  { id: 'react-hook-form', out: 'react-hook-form/index' },
  { id: '@hookform/resolvers', out: 'hookform-resolvers/index' },
  { id: '@hookform/resolvers/zod', out: 'hookform-resolvers/zod' },
  { id: '@hookform/resolvers/standard-schema', out: 'hookform-resolvers/standard-schema' },
  { id: 'zod', out: 'zod/index' },
  { id: 'zod/v4', out: 'zod/v4' },
  { id: 'zod/mini', out: 'zod/mini' },
  { id: 'zod/v4/core', out: 'zod/v4-core' },
  { id: 'zustand', out: 'zustand/index' },
  { id: 'zustand/middleware', out: 'zustand/middleware' },
  { id: 'zustand/shallow', out: 'zustand/shallow' },
  { id: 'zustand/react/shallow', out: 'zustand/react-shallow' },
  { id: 'zustand/vanilla', out: 'zustand/vanilla' },
  { id: 'zustand/traditional', out: 'zustand/traditional' },
  // HashRouter and createHashRouter: a pack's pages have no server to route paths.
  { id: 'react-router', out: 'react-router/index' },
  { id: 'react-router/dom', out: 'react-router/dom' },
  { id: 'clsx', out: 'clsx/index' },
  { id: 'tailwind-merge', out: 'tailwind-merge/index' },
  { id: 'class-variance-authority', out: 'class-variance-authority/index' },
]

/** Other names apps write for the same modules: motion's and React Router's older package names. */
const ALIASES = { 'framer-motion': 'motion/react', 'react-router-dom': 'react-router' }

/** Type families an app may choose (OFL-1.1); Inter, the default, is in ui.css and tailwind.css already. */
const FONTS = [
  '@fontsource-variable/geist',
  '@fontsource-variable/geist-mono',
  '@fontsource-variable/plus-jakarta-sans',
  '@fontsource-variable/dm-sans',
  '@fontsource-variable/manrope',
  '@fontsource-variable/outfit',
  '@fontsource-variable/space-grotesk',
  '@fontsource-variable/fraunces',
  '@fontsource-variable/ibm-plex-sans',
  '@fontsource-variable/jetbrains-mono',
  '@fontsource-variable/source-serif-4',
  '@fontsource/instrument-serif',
]

/** lucide-react's modules that aren't one icon: the whole set's index, the icon barrel and the dynamic loader. */
const LUCIDE_SKIP = new Set(['lucide-react.mjs', 'icons/index.mjs', 'DynamicIcon.mjs', 'dynamicIconImports.mjs'])
/** lucide-react's shared modules: the whole set imports them from the per-icon tree, so both use one context. */
const LUCIDE_SHARED = new Set(['context.mjs', 'createLucideIcon.mjs', 'Icon.mjs'])

const BUILD = { format: 'esm', platform: 'browser', target: 'es2022', minify: true, legalComments: 'eof', logLevel: 'error', define: { 'process.env.NODE_ENV': '"production"' } }

/** Builds the vendored libraries into `out` and returns the import-map entries they add. */
export default async function vendor({ root, out: outDir, base }) {
  // esbuild reads a relative outdir from the working directory it is given (root), so make it absolute.
  const out = resolve(outDir)
  const modules = join(root, 'node_modules')
  const pkg = (name) => join(modules, ...name.split('/'))
  const map = {}
  const notices = new Map()

  // React: named exports from the production build's own keys, so `import { useState } from 'react'` links.
  const require = createRequire(join(root, 'package.json'))
  const reactEntries = REACT.map((r) => {
    const names = Object.keys(require(join(modules, r.file))).filter((n) => n !== 'default' && /^[A-Za-z_$][\w$]*$/.test(n))
    return { ...r, code: `import M from ${JSON.stringify(r.id)};\nexport default M;\nexport const { ${names.join(', ')} } = M;\n` }
  })
  const react = await build({
    ...BUILD,
    absWorkingDir: root,
    bundle: true,
    write: true,
    metafile: true,
    outdir: out,
    entryPoints: reactEntries.map((r) => ({ in: `react-entry:${r.id}`, out: r.out })),
    plugins: [
      {
        name: 'react-entries',
        setup(b) {
          b.onResolve({ filter: /^react-entry:/ }, (a) => ({ path: a.path.slice('react-entry:'.length), namespace: 'react-entry' }))
          b.onLoad({ filter: /.*/, namespace: 'react-entry' }, (a) => ({ contents: reactEntries.find((r) => r.id === a.path).code, resolveDir: root, loader: 'js' }))
          // The entry's own module is built in; every other React module stays outside.
          b.onResolve({ filter: /^react(-dom)?(\/(jsx-runtime|client))?$/ }, (a) => (a.namespace === 'react-entry' && a.path === a.importer ? { path: join(modules, REACT.find((r) => r.id === a.path).file) } : undefined))
        },
      },
      sharedReact(),
    ],
  })
  collectNotices(react.metafile, notices, ['react', 'react-dom'])
  for (const r of REACT) map[r.id] = `${base}/${r.out}.js`
  copyLicense(pkg('react'), join(out, 'react'))
  copyLicense(pkg('react-dom'), join(out, 'react-dom'))

  // For hot updates: each development build as an ES module, its names read from its `exports.x =` lines
  // (they run only outside production, so requiring one here could export nothing); readable, not mangled.
  const hotEntries = HOT.map((r) => {
    const names = [...new Set([...readFileSync(join(modules, r.file), 'utf8').matchAll(/\bexports\.([A-Za-z_$][\w$]*)\s*=/g)].map((m) => m[1]))]
    if (!names.length) throw new Error(`no exports found in ${r.file}`)
    return { ...r, code: `import M from ${JSON.stringify(join(modules, r.file))};\nexport default M;\nexport const { ${names.join(', ')} } = M;\n` }
  })
  const hot = await build({
    ...BUILD,
    minify: false,
    minifyWhitespace: true,
    minifySyntax: true,
    define: { 'process.env.NODE_ENV': '"development"' },
    absWorkingDir: root,
    bundle: true,
    write: true,
    metafile: true,
    outdir: out,
    entryPoints: hotEntries.map((r) => ({ in: `hot-entry:${r.id}`, out: r.out })),
    plugins: [
      {
        name: 'hot-entries',
        setup(b) {
          b.onResolve({ filter: /^hot-entry:/ }, (a) => ({ path: a.path.slice('hot-entry:'.length), namespace: 'hot-entry' }))
          b.onLoad({ filter: /.*/, namespace: 'hot-entry' }, (a) => ({ contents: hotEntries.find((r) => r.id === a.path).code, resolveDir: root, loader: 'js' }))
        },
      },
      sharedReact(),
    ],
  })
  collectNotices(hot.metafile, notices, ['react', 'react-dom'], HOT.filter((r) => r.out.startsWith('react-dom/')).map((r) => `${r.out}.js`), 'react-dom')
  copyLicense(pkg('react-refresh'), join(out, 'react-refresh'))
  const hotImports = Object.fromEntries(HOT.map((r) => [r.id, `${base}/${r.out}.js`]))
  writeFileSync(join(out, 'hot.json'), `${JSON.stringify({ imports: hotImports }, null, 2)}\n`)

  // The part names of radix-ui and Base UI (shadcn-style code imports @radix-ui/react-dialog or
  // @base-ui/react/dialog): what each exports, so a small module can hand out the main entry's own
  // components under that name and one copy loads.
  const radix = [...readFileSync(join(pkg('radix-ui'), 'dist', 'index.mjs'), 'utf8').matchAll(/import \* as (\w+) from "(@radix-ui\/react-[\w-]+)"/g)].map((m) => ({ id: m[2], namespace: m[1] }))
  const baseUi = Object.keys(JSON.parse(readFileSync(join(pkg('@base-ui/react'), 'package.json'), 'utf8')).exports)
    .filter((k) => /^\.\/[\w-]+$/.test(k) && k !== './package.json' && k !== './types')
    .map((k) => ({ id: `@base-ui/react/${k.slice(2)}` }))
  const parts = await entryExports(root, ['@base-ui/react', ...radix.map((r) => r.id), ...baseUi.map((b) => b.id)])
  const baseUiMain = new Set(parts.get('@base-ui/react'))
  // A Base UI part with names the main entry lacks (unstable-use-media-query) is built as an entry of its own.
  const libraries = [...LIBRARIES]
  for (const b of baseUi) if (!parts.get(b.id).every((n) => baseUiMain.has(n))) libraries.push({ id: b.id, out: `base-ui/${b.id.slice('@base-ui/react/'.length)}` })

  // The libraries, in one build so what they share (Radix inside cmdk and vaul, zod's core) is one chunk, loaded once.
  const libs = await build({
    ...BUILD,
    absWorkingDir: root,
    bundle: true,
    splitting: true,
    write: true,
    metafile: true,
    outdir: out,
    chunkNames: 'chunks/[name]-[hash]',
    entryPoints: libraries.map((l) => ({ in: `library:${l.id}`, out: l.out })),
    plugins: [libraryEntries(root), sharedReact()],
  })
  for (const l of libraries) map[l.id] = `${base}/${l.out}.js`
  for (const [alias, id] of Object.entries(ALIASES)) map[alias] = map[id]
  for (const r of radix) {
    const file = `radix-ui/${r.id.slice('@radix-ui/'.length)}.js`
    writeFileSync(join(out, ...file.split('/')), `import { ${r.namespace} as M } from './index.js'\nexport const { ${parts.get(r.id).join(', ')} } = M\n`)
    map[r.id] = `${base}/${file}`
  }
  for (const b of baseUi) {
    if (map[b.id]) continue
    const file = `base-ui/${b.id.slice('@base-ui/react/'.length)}.js`
    writeFileSync(join(out, ...file.split('/')), `export { ${parts.get(b.id).join(', ')} } from './index.js'\n`)
    map[b.id] = `${base}/${file}`
  }
  const folders = new Map(libraries.map((l) => [l.out.split('/')[0], packageName(l.id)]))
  for (const [folder, own] of folders) {
    copyLicense(pkg(own), join(out, folder))
    const entries = libraries.filter((l) => l.out.split('/')[0] === folder).map((l) => `${l.out}.js`)
    collectNotices(libs.metafile, notices, [own, 'react', 'react-dom', ...(own === 'radix-ui' ? radix.map((r) => r.id) : [])], entries, folder)
  }
  // react-day-picker's own stylesheet, for an app that uses its default look.
  const dayPickerCss = join(pkg('react-day-picker'), 'src', 'style.css')
  if (existsSync(dayPickerCss)) {
    cpSync(dayPickerCss, join(out, 'react-day-picker', 'style.css'))
    map['react-day-picker/style.css'] = `${base}/react-day-picker/style.css`
  }

  // lucide-react: one module per icon, readable names, relative imports kept and React bare.
  // Real paths: esbuild resolves through node_modules links, and the whole set's plugin compares paths.
  const lucide = realpathSync(join(pkg('lucide-react'), 'dist', 'esm'))
  const lucideOut = join(out, 'lucide-react')
  const lucideFiles = walk(lucide).filter((f) => f.endsWith('.mjs') && !LUCIDE_SKIP.has(f))
  await build({
    ...BUILD,
    absWorkingDir: root,
    bundle: false,
    write: true,
    outdir: lucideOut,
    outbase: lucide,
    entryPoints: lucideFiles.map((f) => join(lucide, ...f.split('/'))),
    plugins: [{ name: 'mjs-to-js', setup: (b) => b.onLoad({ filter: /\.mjs$/ }, (a) => ({ contents: jsSpecifiers(readFileSync(a.path, 'utf8')), loader: 'js' })) }],
  })
  // The whole set in one file; its icons use the per-icon tree's createLucideIcon, Icon and context.
  await build({
    ...BUILD,
    absWorkingDir: root,
    bundle: true,
    write: true,
    outfile: join(lucideOut, 'index.js'),
    entryPoints: [join(lucide, 'lucide-react.mjs')],
    plugins: [
      {
        name: 'lucide-shared',
        setup(b) {
          // Through one stand-in module per shared file, so the bundle imports each once, not once per icon.
          b.onResolve({ filter: /^\.\.?\// }, (a) => {
            if (a.namespace === 'lucide-shared') return { path: a.path, external: true }
            const rel = relative(lucide, join(a.resolveDir, a.path)).split(sep).join('/')
            return LUCIDE_SHARED.has(rel) ? { path: rel, namespace: 'lucide-shared' } : undefined
          })
          b.onLoad({ filter: /.*/, namespace: 'lucide-shared' }, (a) => {
            const file = `./${a.path.replace(/\.mjs$/, '.js')}`
            const hasDefault = /\bas default\b|export default/.test(readFileSync(join(lucide, a.path), 'utf8'))
            return { contents: `export * from '${file}'\n${hasDefault ? `export { default } from '${file}'\n` : ''}`, loader: 'js', resolveDir: lucide }
          })
        },
      },
      sharedReact(),
    ],
  })
  const lucideExports = {}
  const named = []
  for (const m of readFileSync(join(lucide, 'lucide-react.mjs'), 'utf8').matchAll(/export\s*\{([^}]*)\}\s*from\s*'\.\/([^']+)\.mjs'/g)) {
    for (const spec of m[1].split(',').map((s) => s.trim()).filter(Boolean)) {
      const [from, as = from] = spec.split(/\s+as\s+/)
      if (from === 'default') lucideExports[as] = `${m[2]}.js`
      else named.push({ from, as, file: `${m[2]}.js` })
    }
  }
  // Every entry is its file's default export: a named one (LucideProvider) gets a one-line module that makes it so.
  for (const n of named) {
    mkdirSync(join(lucideOut, 'named'), { recursive: true })
    writeFileSync(join(lucideOut, 'named', `${n.as}.js`), `export { ${n.from} as default } from '../${n.file}'\n`)
    lucideExports[n.as] = `named/${n.as}.js`
  }
  writeFileSync(join(lucideOut, 'exports.json'), `${JSON.stringify(lucideExports)}\n`)
  copyLicense(pkg('lucide-react'), lucideOut)
  map['lucide-react'] = `${base}/lucide-react/index.js`
  map['lucide-react/'] = `${base}/lucide-react/`

  // date-fns: one module per function (imports already carry .js), and the locales; not the fp variants or CDN builds.
  const dateFns = pkg('date-fns')
  const dateFiles = walk(dateFns).filter((f) => f.endsWith('.js') && !/(^|\/)cdn(\.min)?\.js$/.test(f) && !/^(fp|docs)(\/|\.js$)/.test(f))
  await build({ ...BUILD, absWorkingDir: root, bundle: false, write: true, outdir: join(out, 'date-fns'), outbase: dateFns, entryPoints: dateFiles.map((f) => join(dateFns, ...f.split('/'))) })
  copyLicense(dateFns, join(out, 'date-fns'))
  map['date-fns'] = `${base}/date-fns/index.js`
  map['date-fns/'] = `${base}/date-fns/`
  map['date-fns/locale'] = `${base}/date-fns/locale.js`

  // tw-animate-css: the enter/exit animation utilities shadcn-style components use, for the app's CSS to import.
  const twAnimate = pkg('tw-animate-css')
  mkdirSync(join(out, 'tw-animate-css'), { recursive: true })
  cpSync(join(twAnimate, 'dist', 'tw-animate.css'), join(out, 'tw-animate-css', 'tw-animate.css'))
  copyLicense(twAnimate, join(out, 'tw-animate-css'))

  // atelier-kit/tailwind.css: the theme on Atelier's tokens, read from ui.css now so the two can't drift.
  mkdirSync(join(out, 'atelier-kit'), { recursive: true })
  writeFileSync(join(out, 'atelier-kit', 'tailwind.css'), tailwindTheme(root))

  // atelier-kit/fonts/: the type families an app may choose.
  vendorFonts(modules, out, base)

  for (const [folder, list] of notices) writeNotices(join(out, folder), list, modules)

  const sizes = vendorSizes(out, ['react', 'react-dom', 'react-refresh', ...folders.keys(), 'chunks', 'lucide-react', 'date-fns', 'tw-animate-css', 'atelier-kit/fonts'])
  const total = Object.values(sizes).reduce((t, s) => ({ files: t.files + s.files, bytes: t.bytes + s.bytes }), { files: 0, bytes: 0 })
  console.log(`React libraries for apps: ${Object.keys(map).length} import-map names, ${total.files} files, ${(total.bytes / 1048576).toFixed(1)} MB.`)
  return map
}

/** The package an import name belongs to: `@scope/name` or `name`. */
function packageName(id) {
  return id.split('/').slice(0, id.startsWith('@') ? 2 : 1).join('/')
}

/** The names each of `ids` exports, from a build that writes nothing. */
async function entryExports(root, ids) {
  const result = await build({
    absWorkingDir: root,
    bundle: true,
    splitting: true,
    write: false,
    metafile: true,
    format: 'esm',
    logLevel: 'error',
    outdir: join(root, 'out', 'vendor-exports'),
    entryPoints: ids.map((id, i) => ({ in: `library:${id}`, out: `e${i}` })),
    plugins: [libraryEntries(root), sharedReact()],
  })
  const outputs = Object.entries(result.metafile.outputs)
  return new Map(ids.map((id, i) => {
    const names = outputs.find(([path]) => path.endsWith(`/e${i}.js`))?.[1].exports ?? []
    if (!names.length) throw new Error(`no exports found for ${id}`)
    return [id, names]
  }))
}

/** Entry points named `library:<package>`, resolved as an app's import of that package would be. */
function libraryEntries(root) {
  return {
    name: 'library-entries',
    setup(b) {
      b.onResolve({ filter: /^library:/ }, async (a) => {
        const found = await b.resolve(a.path.slice('library:'.length), { kind: 'entry-point', resolveDir: root })
        return found.errors.length ? { errors: found.errors } : { path: found.path }
      })
    },
  }
}

/**
 * React and React DOM stay outside every bundle, so the page has one of each. ES imports stay bare
 * (the import map points them at one file); a CommonJS `require('react')` inside a library becomes an
 * import of that same module, since a browser has no require.
 */
function sharedReact() {
  return {
    name: 'shared-react',
    setup(b) {
      b.onResolve({ filter: /^react(-dom)?(\/(jsx-runtime|client))?$/ }, (a) => {
        if (!REACT_IDS.has(a.path)) return undefined
        return a.kind === 'require-call' ? { path: a.path, namespace: 'require-react' } : { path: a.path, external: true }
      })
      b.onLoad({ filter: /.*/, namespace: 'require-react' }, (a) => ({ contents: `export * from ${JSON.stringify(a.path)}\n`, loader: 'js' }))
    },
  }
}

/** `.mjs` specifiers in lucide's relative imports and exports, as the `.js` files they become. */
function jsSpecifiers(code) {
  return code.replace(/((?:from|import)\s*['"]\.{1,2}\/[^'"]+)\.mjs(['"])/g, '$1.js$2').replace(/\/\/# sourceMappingURL=\S+\s*$/, '')
}

/** Files under `dir`, as forward-slash paths relative to it. */
function walk(dir, rel = '') {
  const out = []
  for (const name of readdirSync(join(dir, rel))) {
    const path = rel ? `${rel}/${name}` : name
    if (statSync(join(dir, path)).isDirectory()) out.push(...walk(dir, path))
    else out.push(path)
  }
  return out
}

function licenseFile(dir) {
  return readdirSync(dir).find((f) => /^licen[cs]e(\.md|\.txt)?$/i.test(f)) ?? null
}

function copyLicense(from, to) {
  const file = licenseFile(from)
  if (!file) throw new Error(`no licence file in ${from}`)
  mkdirSync(to, { recursive: true })
  cpSync(join(from, file), join(to, file))
}

/** The package a bundled file came from, by the last node_modules folder in its path. */
function packageOf(input) {
  const m = /node_modules\/((?:@[^/]+\/)?[^/]+)\/(?!.*node_modules\/)/.exec(input.split(sep).join('/'))
  return m ? m[1] : null
}

/** Records, per output folder, the packages bundled into `entries` (and the chunks they import) that aren't the folder's own. */
function collectNotices(metafile, notices, own, entries = null, folder = null) {
  const outputs = Object.entries(metafile.outputs)
  const reached = new Set()
  const visit = (path) => {
    if (reached.has(path)) return
    reached.add(path)
    for (const imp of metafile.outputs[path]?.imports ?? []) if (!imp.external) visit(imp.path)
  }
  for (const [path] of outputs) if (!entries || entries.some((e) => path.endsWith(`/${e}`) || path === e)) visit(path)
  for (const path of reached) {
    const target = folder ?? path.split('/').slice(-2, -1)[0]
    for (const input of Object.keys(metafile.outputs[path]?.inputs ?? {})) {
      const name = packageOf(input)
      if (!name || own.includes(name)) continue
      if (!notices.has(target)) notices.set(target, new Set())
      notices.get(target).add(name)
    }
  }
}

function writeNotices(dir, names, modules) {
  const parts = [...names].sort().map((name) => {
    const at = join(modules, ...name.split('/'))
    const meta = JSON.parse(readFileSync(join(at, 'package.json'), 'utf8'))
    const file = licenseFile(at)
    const text = file ? readFileSync(join(at, file), 'utf8').trim() : `${meta.license} (no licence file in the package)`
    return `${name} ${meta.version} (${meta.license})\n\n${text}\n`
  })
  if (parts.length) writeFileSync(join(dir, 'THIRD-PARTY-NOTICES.txt'), `Bundled in these files:\n\n${parts.join('\n---\n\n')}`)
}

/**
 * atelier-kit/fonts/<family>.css for each of FONTS: latin and latin-ext, woff2, upright and (where the
 * family has one) italic, with the files in fonts/files/ and each licence in fonts/licenses/. The
 * url()s are whole kit addresses: Tailwind inlines an imported stylesheet into the app's own CSS,
 * where a relative url() would point into the app.
 */
function vendorFonts(modules, out, base) {
  const dir = join(out, 'atelier-kit', 'fonts')
  mkdirSync(join(dir, 'files'), { recursive: true })
  mkdirSync(join(dir, 'licenses'), { recursive: true })
  const index = []
  for (const name of FONTS) {
    const at = join(modules, ...name.split('/'))
    const id = name.slice(name.indexOf('/') + 1)
    const sheets = (name.startsWith('@fontsource-variable/') ? ['index.css', 'wght-italic.css'] : ['index.css', '400-italic.css']).filter((f) => existsSync(join(at, f)))
    const faces = []
    let family = null
    const styles = new Set()
    for (const sheet of sheets) {
      for (const face of readFileSync(join(at, sheet), 'utf8').match(/@font-face\s*\{[^}]*\}/g) ?? []) {
        const [, file, format] = /url\(\.\/files\/([^)]+\.woff2)\)\s*format\('([^']+)'\)/.exec(face) ?? []
        if (!file || !new RegExp(`^${id}-latin-(ext-)?`).test(file)) continue
        cpSync(join(at, 'files', file), join(dir, 'files', file))
        family ??= /font-family:\s*'([^']+)'/.exec(face)?.[1] ?? null
        styles.add(/font-style:\s*(\w+)/.exec(face)?.[1] ?? 'normal')
        faces.push(face.replace(/src:[^;]+;/, `src: url(${base}/atelier-kit/fonts/files/${file}) format('${format}');`).replace(/font-display:\s*\w+/, 'font-display: swap'))
      }
    }
    if (!family || !faces.length) throw new Error(`no latin woff2 faces in ${name}`)
    const meta = JSON.parse(readFileSync(join(at, 'package.json'), 'utf8'))
    const category = JSON.parse(readFileSync(join(at, 'metadata.json'), 'utf8')).category ?? null
    cpSync(join(at, licenseFile(at)), join(dir, 'licenses', `${id}.txt`))
    writeFileSync(join(dir, `${id}.css`), `/* ${family} (${meta.license}, licenses/${id}.txt), from ${name} ${meta.version}: latin and latin-ext. */\n${faces.join('\n')}\n`)
    index.push({ id, family, css: `atelier-kit/fonts/${id}.css`, category, weight: /font-weight:\s*([^;]+);/.exec(faces[0])?.[1].trim() ?? null, styles: [...styles], license: meta.license })
  }
  writeFileSync(join(dir, 'index.json'), `${JSON.stringify(index, null, 2)}\n`)
}

/** Bytes and gzipped bytes per vendored folder. */
export function vendorSizes(out, folders) {
  const sizes = {}
  for (const folder of folders) {
    const dir = join(out, folder)
    if (!existsSync(dir)) continue
    let bytes = 0
    let gzip = 0
    const files = walk(dir)
    for (const f of files) {
      const data = readFileSync(join(dir, ...f.split('/')))
      bytes += data.length
      if (/\.(js|css|json)$/.test(f)) gzip += gzipSync(data).length
    }
    sizes[folder] = { files: files.length, bytes, gzip }
  }
  return sizes
}

/**
 * Tokens the theme needs that ui.css may not have yet, with the values they fall back to.
 * ui.css's own value always wins; these only fill a gap.
 */
const TOKEN_FALLBACKS = [
  ['--brand', 'var(--text-primary)'],
  ['--brand-ink', 'var(--bg-raised)'],
  ['--brand-soft', 'color-mix(in srgb, var(--brand) 8%, transparent)'],
  ['--font-body', 'var(--font)'],
  ['--font-display', 'var(--font-body)'],
  ['--tone-green', 'var(--status-success)'],
  ['--tone-green-soft', 'var(--status-success-soft)'],
  ['--tone-blue', 'var(--status-working)'],
  ['--tone-blue-soft', 'var(--status-working-soft)'],
  ['--tone-amber', 'var(--status-needs-input)'],
  ['--tone-amber-soft', 'var(--status-needs-input-soft)'],
  ['--tone-red', 'var(--status-error)'],
  ['--tone-red-soft', 'var(--status-error-soft)'],
  ['--tone-violet', 'light-dark(#6a4fd6, #a796ff)'],
  ['--tone-violet-soft', 'light-dark(#efebfd, #2a2448)'],
  ['--tone-teal', 'light-dark(#0d7d80, #45c4c1)'],
  ['--tone-teal-soft', 'light-dark(#e3f4f3, #163533)'],
  ['--tone-pink', 'light-dark(#b8376f, #f07aab)'],
  ['--tone-pink-soft', 'light-dark(#fbe9f0, #3b1f2c)'],
  ['--tone-gray', 'var(--text-secondary)'],
  ['--tone-gray-soft', 'var(--bg-muted)'],
  ['--chart-1', 'var(--tone-blue)'],
  ['--chart-2', 'var(--tone-teal)'],
  ['--chart-3', 'var(--tone-amber)'],
  ['--chart-4', 'var(--tone-violet)'],
  ['--chart-5', 'var(--tone-pink)'],
]

/** Theme names where Atelier's token is meant to win in Tailwind's utilities (they read the variable). */
const ATELIER_WINS = /^--(font-mono|ease-[\w-]+|shadow-[\w-]+|radius-[\w-]+)$/

/**
 * atelier-kit/tailwind.css as served: Inter, Atelier's tokens from ui.css (in Tailwind's base layer, so
 * they hold whatever Tailwind's theme emits), Atelier's shadows as Tailwind's shadow scale, Tailwind's own
 * values for its names a token shares (text-sm stays Tailwind's 14 px, not the browser's 12), then
 * src/kit/tailwind.css.
 */
export function tailwindTheme(root) {
  const ui = readFileSync(join(root, 'src', 'kit', 'ui.css'), 'utf8')
  const tokens = layerBody(ui, 'atelier.tokens')
  if (tokens === null) throw new Error('src/kit/ui.css has no @layer atelier.tokens block for the Tailwind theme to read')
  const values = rootValues(tokens)
  const missing = TOKEN_FALLBACKS.filter(([name]) => !values.has(name))
  const template = readFileSync(join(root, 'src', 'kit', 'tailwind.css'), 'utf8')
  const header = /^\/\*[\s\S]*?\*\/\s*/.exec(template)?.[0] ?? ''
  const mapped = new Set([...template.matchAll(/^\s*(--[\w-]+)\s*:/gm)].map((m) => m[1]))
  const shadows = [...values].filter(([name]) => /^--shadow-[\w-]+$/.test(name)).map(([name, value]) => `  ${name}: ${value};`)
  // Tailwind's defaults for its names that a token shares, inlined so utilities don't pick up the token.
  const tailwind = themeValues(readFileSync(join(root, 'node_modules', 'tailwindcss', 'theme.css'), 'utf8'))
  const kept = []
  for (const name of values.keys()) {
    if (!tailwind.has(name) || mapped.has(name) || ATELIER_WINS.test(name)) continue
    for (const [n, v] of tailwind) if (n === name || n.startsWith(`${name}--`)) kept.push(`  ${n}: ${v};`)
  }
  const inter = readFileSync(join(root, 'node_modules', '@fontsource-variable', 'inter', 'files', 'inter-latin-wght-normal.woff2')).toString('base64')
  return `${header}/* Built by scripts/kit/vendor.mjs from src/kit/tailwind.css and the tokens in src/kit/ui.css. */

@font-face {
  font-family: 'Inter Variable';
  font-style: normal;
  font-display: block;
  font-weight: 100 900;
  src: url(data:font/woff2;base64,${inter}) format('woff2-variations');
  unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD;
}

/* Atelier's tokens (src/kit/ui.css). */
@layer base {
${tokens.replace(/^\n+|\s+$/g, '')}
${missing.length ? `\n  /* Not in ui.css yet. */\n  :root {\n${missing.map(([n, v]) => `    ${n}: ${v};`).join('\n')}\n  }\n` : ''}}

/* Atelier's shadows as Tailwind's shadow scale, and Tailwind's own values where a token shares its name. */
@theme inline {
${[...shadows, ...kept].join('\n')}
}

${template.slice(header.length)}`
}

/** The text inside `@layer <name> { … }`, or null; braces in comments and strings don't count. */
export function layerBody(css, name) {
  const start = css.search(new RegExp(`@layer\\s+${name.replace(/\./g, '\\.')}\\s*\\{`))
  if (start < 0) return null
  const open = css.indexOf('{', start)
  let depth = 0
  for (let i = open; i < css.length; i++) {
    const c = css[i]
    if (c === '/' && css[i + 1] === '*') {
      i = css.indexOf('*/', i + 2) + 1
      if (i === 0) return null
    } else if (c === '"' || c === "'") {
      i = css.indexOf(c, i + 1)
      if (i < 0) return null
    } else if (c === '{') depth++
    else if (c === '}' && --depth === 0) return css.slice(open + 1, i)
  }
  return null
}

/** The custom properties set in a block's first `:root {` rule, values with whitespace collapsed. */
function rootValues(css) {
  const start = css.indexOf(':root')
  const body = start < 0 ? '' : layerBody(`@layer x ${css.slice(css.indexOf('{', start))}`, 'x') ?? ''
  return new Map([...body.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].replace(/\s+/g, ' ').trim()]))
}

/** Tailwind's default theme variables (tailwindcss/theme.css). */
function themeValues(css) {
  const body = (css.match(/@theme default \{([\s\S]*)\}/) ?? [])[1] ?? ''
  return new Map([...body.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].replace(/\s+/g, ' ').trim()]))
}
