/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The "Atelier React" template: an app with `app.build: 'react'`, which
// Atelier compiles itself as it serves it (TSX, TS and Tailwind; no bundler,
// no npm). Project folders (src/main/projects) scaffold it. It has the same
// component set as the React starters (./shared.ts), a design brief to fill
// in, and a CLAUDE.md with what whoever builds it needs to know. Everything in
// the folder is plain text the person owns; nothing here is fetched.
import { BRAND_RECIPE } from '@shared/appDesign'
import { BRAND_NAME } from '@shared/branding'
import { NO_PACK_PERMISSIONS, PACK_FORMAT, PACK_MANIFEST_FILE, PACK_MANIFEST_VERSION } from '@shared/packs'
import { REACT_APP_CSS, REACT_UI_COMPONENTS, reactUiFiles, withBrand } from './shared'
import indexHtml from './.starters/react/index.html?raw'
import mainTsx from './.starters/react/main.tsx?raw'
import appTsx from './.starters/template/App.tsx?raw'
import designMd from './.starters/template/design.md?raw'

/** What every template needs to name its pack. */
export interface TemplateBase {
  id: string
  name: string
  description: string
}

/** The app's folder in the pack, as the starters have it. */
export const REACT_APP_ROOT = 'app'

/** The template's manifest: one React app, no permissions until the app asks for them. */
export function reactManifest(base: TemplateBase): Record<string, unknown> {
  return {
    format: PACK_FORMAT,
    // Apps need the manifest's second version.
    manifestVersion: PACK_MANIFEST_VERSION,
    id: base.id,
    name: base.name,
    version: '0.1.0',
    description: base.description,
    contributes: { apps: [{ id: 'main', name: base.name, root: REACT_APP_ROOT, entry: 'index.html', build: 'react', kind: 'tool', kit: 1, sidebar: true }] },
    permissions: { ...NO_PACK_PERMISSIONS },
  }
}

export const escapeHtml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** The app's name in a template file: as text, in HTML, and as the string literal '%APP_NAME%' in code; the product's name for %BRAND%. */
export function withAppName(text: string, name: string): string {
  return withBrand(text.replaceAll("'%APP_NAME%'", () => JSON.stringify(name)).replaceAll('%APP_NAME%', () => name).replaceAll('%APP_TITLE%', () => escapeHtml(name)))
}

const GITIGNORE = `node_modules/
dist/
.npm-cache/
.claude/
.env*
`

/** The kit libraries an app imports, for the guides in CLAUDE.md. */
export const KIT_LIBRARIES = 'react 19, react-dom, radix-ui, lucide-react, recharts 3, @tanstack/react-table 8, react-hook-form with @hookform/resolvers/zod and zod 4, sonner, cmdk, vaul, motion/react, react-day-picker 9, date-fns, zustand, react-router 8 (HashRouter), clsx, tailwind-merge, class-variance-authority and @base-ui/react'

/** How an app should look, in short; ${BRAND_NAME}'s app-design skill has the rest. */
export const DESIGN_DIRECTION = `Clean, clear and professional. Two modes:
- ${BRAND_NAME} tool (the default): ${BRAND_NAME}'s paper and ink neutrals, Inter, compact density; the
  companion's colour (\`companion\`, \`--control-accent\`) only for what's selected and the companion's own actions.
- Own product (client-facing): a brand colour, as the block below in app.css (the dark colour calm: lighter
  and less saturated, never candy); a display and a body font from the kit (\`atelier-kit/fonts/<family>.css\`,
  \`--font-display\` and \`--font-body\`; Inter is the default); comfortable density (\`<html data-density="comfortable">\`).

${BRAND_RECIPE}

design.md names the centrepiece: the one view unique to the app (a timeline, a board, a preview, a
calendar), which gets the most room. Use the theme's names (bg-background, bg-card, text-foreground,
text-muted-foreground, bg-primary, border-border, bg-muted, the tone-* and chart-* colours), never
colours by hand or Tailwind's palette, so the app follows light, dark and its brand. Statuses are
green, amber and red; tags and categories take the other tones. Build on AppShell, PageHeader and
StatCard. One primary action per view; labels in sentence case; lucide icons at 16 or 20 px;
tabular-nums for figures; dates and numbers with Intl in navigator.language. Start with realistic
sample data, marked as sample (SampleNotice) with a way to clear it, so every state shows; the real
empty state comes after, with skeleton and error states. Inside a pane, container queries
(@container, @3xl:) rather than the window's breakpoints. Entrances of 300 ms with a 6 px rise
(motion-safe:animate-rise). No gradients, glow, glass or emoji as icons.
${BRAND_NAME}'s app-design skill has the full guidance and examples.`

const CLAUDE = (name: string): string => `# ${name}

An app for ${BRAND_NAME}, made from the "${BRAND_NAME} React" template. This file is for whoever
builds it, a person or Claude Code.

## Start with the brief
\`design.md\` is the app's design brief: who it's for and the one job, its centrepiece, the mode, the
brand colour and fonts, the density, the layout, the key screens and their states, and the sample
data. Fill it in before building anything bigger than one screen, tell the person the direction in
two sentences, then build to it.

## How it runs
- ${BRAND_NAME} compiles the app itself as it serves it: TSX, TS and JSX per file, and Tailwind v4
  from the classes in your sources. There is no npm, no bundler and no dev server.
- ${BRAND_NAME} shows the app in the Studio beside the chat. A saved component change goes in
  without a reload, so what's on screen (a typed search, an open dialog) stays; any other change
  reloads it. Compile errors show on the page and in the Studio's checks.
- \`${PACK_MANIFEST_FILE}\` is the pack's manifest: the app (\`contributes.apps\`, \`build: "react"\`,
  its folder \`app/\`) and the permissions it asks for. It starts with none: ask only for what the
  app uses (\`model\` for an AI tool, the hosts of an API it calls).

## Where things are
- \`app/index.html\`: the page. It links \`src/app.css\` and loads \`src/main.tsx\`.
- \`app/src/main.tsx\`: mounts \`<App />\` with the Toaster and the TooltipProvider.
- \`app/src/App.tsx\`: the app. \`@/\` is \`app/src/\`.
- \`app/src/app.css\`: Tailwind, tw-animate-css and ${BRAND_NAME}'s theme; an app's brand goes here.
- \`app/src/components/ui/\`: the component set, shadcn-style on Radix: ${REACT_UI_COMPONENTS.join(', ')}.
  They're the app's own code: change them, and add yours beside them.
- \`app/src/lib/utils.ts\`: \`cn()\`, the tones, \`initials()\`. \`lib/storage.ts\`: \`storage\` and
  \`useStoredState\`, saved with atelier.storage. \`lib/atelier.ts\`: \`window.atelier\` and \`reportState()\`.
- \`app/src/hooks/use-mobile.ts\`: whether the window is phone-sized.

## Imports
Bare imports come from ${BRAND_NAME}'s kit, not from npm: ${KIT_LIBRARIES}. Nothing else resolves.

## Design
${DESIGN_DIRECTION}

## Seeing it
- The Studio, beside the chat, shows it in light, dark and at phone width, with its checks
  (compile problems and design findings). Fix both before proposing it.
- \`test_pack\` runs it in its sandbox: pictures in light, dark and at 390 px, clicks by text,
  steps, the console, and the state the app sends with \`reportState()\`.
- \`propose_pack\` hands the person the review card to install or share it.

## Don't
- add a package.json, run npm install, or import a package the kit doesn't have;
- use CSS modules, \`?raw\` or \`?url\` imports, or Tailwind's \`@plugin\` and \`@config\` (${BRAND_NAME} refuses them);
- write colours by hand, or put node_modules, dist or secrets in the folder (${BRAND_NAME} packs the sources only).
`

/** The template's files, by path in the project folder. */
export function reactTemplateFiles(base: TemplateBase): Map<string, string> {
  return new Map([
    [PACK_MANIFEST_FILE, `${JSON.stringify(reactManifest(base), null, 2)}\n`],
    ['CLAUDE.md', CLAUDE(base.name)],
    ['design.md', withAppName(designMd, base.name)],
    ['.gitignore', GITIGNORE],
    [`${REACT_APP_ROOT}/index.html`, withAppName(indexHtml, base.name)],
    [`${REACT_APP_ROOT}/src/main.tsx`, withBrand(mainTsx)],
    [`${REACT_APP_ROOT}/src/App.tsx`, withAppName(appTsx, base.name)],
    [`${REACT_APP_ROOT}/src/app.css`, REACT_APP_CSS],
    ...reactUiFiles(`${REACT_APP_ROOT}/src`),
  ])
}
