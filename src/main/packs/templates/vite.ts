/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The "Vite project" template: an ordinary npm project (Vite, React,
// TypeScript, Tailwind) whose build output Atelier runs as a bundled app
// (`app.build: 'bundled'`, its folder dist/). Atelier never runs npm: the
// person does, or Claude Code does in its sandbox. It has the React apps'
// component set and, so a build looks the same as an app Atelier compiles, a
// copy of Atelier's Tailwind theme, taken from the kit when the folder is made.
import { BRAND_NAME } from '@shared/branding'
import { NO_PACK_PERMISSIONS, PACK_FORMAT, PACK_MANIFEST_FILE, PACK_MANIFEST_VERSION } from '@shared/packs'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { appRoot } from '../../resources'
import { REACT_KIT_MAJOR } from '../compile'
import { DESIGN_DIRECTION, type TemplateBase, withAppName } from './react'
import { REACT_APP_CSS, REACT_UI_COMPONENTS, reactUiFiles } from './shared'
import appTsx from './.starters/template/App.tsx?raw'
import designMd from './.starters/template/design.md?raw'

/** Where Vite writes the build, and the folder the app runs from. */
export const VITE_APP_ROOT = 'dist'

export function viteManifest(base: TemplateBase): Record<string, unknown> {
  return {
    format: PACK_FORMAT,
    manifestVersion: PACK_MANIFEST_VERSION,
    id: base.id,
    name: base.name,
    version: '0.1.0',
    description: base.description,
    contributes: { apps: [{ id: 'main', name: base.name, root: VITE_APP_ROOT, entry: 'index.html', build: 'bundled', kind: 'tool', sidebar: true }] },
    permissions: { ...NO_PACK_PERMISSIONS },
  }
}

/**
 * The npm packages, on the same majors as the libraries in Atelier's kit, so
 * code moves between a Vite project and an app Atelier compiles unchanged
 * (tests/packStarters.test.ts keeps them on the installed majors).
 */
export const VITE_DEPENDENCIES: Record<string, string> = {
  '@base-ui/react': '^1.9.0',
  '@hookform/resolvers': '^7.0.13',
  '@tanstack/react-table': '^8.21.3',
  'class-variance-authority': '^0.7.1',
  clsx: '^2.1.1',
  cmdk: '^1.1.1',
  'date-fns': '^4.4.0',
  'lucide-react': '^1.83.0',
  motion: '^15.0.2',
  'radix-ui': '^1.8.4',
  react: '^19.3.1',
  'react-day-picker': '^9.14.0',
  'react-dom': '^19.3.1',
  'react-hook-form': '^7.93.0',
  'react-router': '^8.5.4',
  recharts: '^3.11.3',
  sonner: '^2.0.8',
  'tailwind-merge': '^3.7.3',
  vaul: '^1.1.2',
  zod: '^4.6.7',
  zustand: '^5.1.0',
}

export const VITE_DEV_DEPENDENCIES: Record<string, string> = {
  '@tailwindcss/vite': '^4.3.5',
  '@types/react': '^19.3.3',
  '@types/react-dom': '^19.3.0',
  '@vitejs/plugin-react': '^6.3.0',
  tailwindcss: '^4.3.5',
  'tw-animate-css': '^1.4.0',
  typescript: '^7.0.2',
  vite: '^8.4.0',
}

/** package.json; the pack id (lowercase, dashes) is already a valid npm name. */
const PACKAGE = (base: TemplateBase): string =>
  `${JSON.stringify(
    {
      name: base.id,
      private: true,
      version: '0.1.0',
      type: 'module',
      scripts: { build: 'vite build', watch: 'vite build --watch' },
      dependencies: VITE_DEPENDENCIES,
      devDependencies: VITE_DEV_DEPENDENCIES,
    },
    null,
    2,
  )}\n`

const VITE_CONFIG = `import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// base './': ${BRAND_NAME} serves the build from the pack's ${VITE_APP_ROOT}/ folder, not from a site's root.
export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: { outDir: '${VITE_APP_ROOT}', emptyOutDir: true },
})
`

const TSCONFIG = `${JSON.stringify(
  {
    compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', jsx: 'react-jsx', strict: true, noEmit: true, skipLibCheck: true, lib: ['ES2022', 'DOM', 'DOM.Iterable'], types: ['vite/client'], paths: { '@/*': ['./src/*'] } },
    include: ['src'],
  },
  null,
  2,
)}\n`

const INDEX = (name: string): string =>
  withAppName(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>%APP_TITLE%</title>
</head>
<body>
<div id="root"></div>
<script type="module" src="/src/main.tsx"></script>
</body>
</html>
`,
    name,
  )

const MAIN = `import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { App } from './App'
import './app.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TooltipProvider>
      <App />
      <Toaster />
    </TooltipProvider>
  </StrictMode>,
)
`

/** The React apps' app.css, with the theme (and a font of the app's own) from this folder instead of the kit. */
const CSS = REACT_APP_CSS.replace('@import "atelier-kit/tailwind.css";', '@import "./atelier-theme.css";').replace(
  'with @import "atelier-kit/fonts/fraunces.css"; above.',
  'with the font loaded here (an @font-face, or an npm font package imported in main.tsx).',
)

/**
 * Atelier's Tailwind theme as the kit serves it to apps (scripts/kit/vendor.mjs
 * builds it from src/kit/tailwind.css and the tokens in ui.css, with Inter
 * inlined), from the first of `roots` (app folders) whose kit is built. The
 * packaged app always has it; without one, a note saying where it comes from.
 */
export function atelierThemeCss(roots: readonly string[] = defaultRoots()): string {
  for (const root of roots) {
    try {
      return readFileSync(join(root, 'out', 'kit', String(REACT_KIT_MAJOR), 'atelier-kit', 'tailwind.css'), 'utf8')
    } catch {
      // Not built here: try the next.
    }
  }
  return `/* ${BRAND_NAME}'s kit wasn't built when this project was made. Copy its theme here:
   out/kit/${REACT_KIT_MAJOR}/atelier-kit/tailwind.css in ${BRAND_NAME}'s source (npm run build makes it). */
@theme {}
`
}

function defaultRoots(): string[] {
  const roots: string[] = []
  try {
    roots.push(appRoot())
  } catch {
    // Outside Electron (tests): the working folder only.
  }
  roots.push(process.cwd())
  return roots
}

const THEME_HEADER = `/* ${BRAND_NAME}'s theme, copied from its kit when this project was made, so the build looks the
   same as an app ${BRAND_NAME} compiles. Leave it as it is: give the app its own look in app.css. */
`

const GITIGNORE = `node_modules/
dist/
.npm-cache/
.claude/
.env*
`

const CLAUDE = (name: string): string => `# ${name}

An app for ${BRAND_NAME}, made from the "Vite project" template. This file is for whoever builds
it, a person or Claude Code.

## Start with the brief
\`design.md\` is the app's design brief: who it's for and the one job, the mode, the brand colour
and fonts, the density, the layout, the key screens and their states, and the sample data. Fill it
in before building anything bigger than one screen, then build to it.

## How it runs
- ${BRAND_NAME} runs the build in \`${VITE_APP_ROOT}/\` (\`${PACK_MANIFEST_FILE}\`: \`build: "bundled"\`, root
  \`${VITE_APP_ROOT}\`) and reloads it a moment after the build changes. There is no dev server to start.
- ${BRAND_NAME} never runs npm. First run \`npm install\`, then keep \`npm run build -- --watch\`
  running in the background, so every save rebuilds \`${VITE_APP_ROOT}/\`.
- In Claude Code's sandbox, the shell reaches only the npm registry, and writes only inside
  this folder. npm's cache is \`.npm-cache/\` here.
- Install scripts of packages run when npm installs them: add only packages you trust.

## Where things are
- \`index.html\`, \`src/main.tsx\`, \`src/App.tsx\`. \`@/\` is \`src/\`.
- \`src/app.css\`: Tailwind, tw-animate-css and ${BRAND_NAME}'s theme; an app's brand goes here.
  \`src/atelier-theme.css\` is the theme itself: leave it as it is.
- \`src/components/ui/\`: the component set, shadcn-style on Radix: ${REACT_UI_COMPONENTS.join(', ')}.
- \`src/lib/\`: \`cn()\`, \`useStoredState\` (saved with atelier.storage), \`window.atelier\`.
- \`vite.config.ts\`: \`base: './'\` keeps the build's addresses relative; keep it.
- \`package.json\`: the libraries are on the same majors as ${BRAND_NAME}'s kit.

## Design
${DESIGN_DIRECTION}

## Checking and sharing
- The Studio shows the build in light, dark and at phone width, with its checks.
- \`test_pack\` runs the build in its sandbox and returns its console errors and pictures.
- \`propose_pack\` hands the person the review card to install or share it. ${BRAND_NAME} packs
  \`${PACK_MANIFEST_FILE}\` and \`${VITE_APP_ROOT}/\` only: never the sources, node_modules or dotfiles.
`

/** The template's files, by path in the project folder. */
export function viteTemplateFiles(base: TemplateBase): Map<string, string> {
  return new Map([
    [PACK_MANIFEST_FILE, `${JSON.stringify(viteManifest(base), null, 2)}\n`],
    ['CLAUDE.md', CLAUDE(base.name)],
    ['design.md', withAppName(designMd, base.name)],
    ['.gitignore', GITIGNORE],
    ['package.json', PACKAGE(base)],
    ['vite.config.ts', VITE_CONFIG],
    ['tsconfig.json', TSCONFIG],
    ['index.html', INDEX(base.name)],
    ['src/main.tsx', MAIN],
    ['src/App.tsx', withAppName(appTsx, base.name)],
    ['src/app.css', CSS],
    ['src/atelier-theme.css', THEME_HEADER + atelierThemeCss()],
    ...reactUiFiles('src'),
  ])
}
