/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The component set every React app starts with (the React starters and the
// "Atelier React" and "Vite project" templates): shadcn-style components on
// Radix and Tailwind, written against Atelier's theme names, plus cn(), the
// app storage hook, the window.atelier helpers and a phone-width hook.
//
// The sources are real files in ./.react-src/, laid out as they sit in an
// app's src/ folder, so they read and diff like code. The folder's name starts
// with a dot so the repo's typecheck leaves them alone (they import "@/…" and
// packages only an app has); they're bundled here as text. They're copied into
// people's apps as their own code, so they carry no licence header. The
// stylesheet is text here: Vitest reads every .css import, ?raw too, as empty.
import { BRAND_RECIPE } from '@shared/appDesign'
import { BRAND_NAME } from '@shared/branding'
import appShell from './.react-src/components/ui/app-shell.tsx?raw'
import avatar from './.react-src/components/ui/avatar.tsx?raw'
import badge from './.react-src/components/ui/badge.tsx?raw'
import button from './.react-src/components/ui/button.tsx?raw'
import card from './.react-src/components/ui/card.tsx?raw'
import chart from './.react-src/components/ui/chart.tsx?raw'
import checkbox from './.react-src/components/ui/checkbox.tsx?raw'
import command from './.react-src/components/ui/command.tsx?raw'
import dialog from './.react-src/components/ui/dialog.tsx?raw'
import dropdownMenu from './.react-src/components/ui/dropdown-menu.tsx?raw'
import empty from './.react-src/components/ui/empty.tsx?raw'
import field from './.react-src/components/ui/field.tsx?raw'
import input from './.react-src/components/ui/input.tsx?raw'
import label from './.react-src/components/ui/label.tsx?raw'
import pageHeader from './.react-src/components/ui/page-header.tsx?raw'
import popover from './.react-src/components/ui/popover.tsx?raw'
import progress from './.react-src/components/ui/progress.tsx?raw'
import radioGroup from './.react-src/components/ui/radio-group.tsx?raw'
import sampleNotice from './.react-src/components/ui/sample-notice.tsx?raw'
import scrollArea from './.react-src/components/ui/scroll-area.tsx?raw'
import select from './.react-src/components/ui/select.tsx?raw'
import separator from './.react-src/components/ui/separator.tsx?raw'
import sheet from './.react-src/components/ui/sheet.tsx?raw'
import skeleton from './.react-src/components/ui/skeleton.tsx?raw'
import sonner from './.react-src/components/ui/sonner.tsx?raw'
import statCard from './.react-src/components/ui/stat-card.tsx?raw'
import switchControl from './.react-src/components/ui/switch.tsx?raw'
import table from './.react-src/components/ui/table.tsx?raw'
import tabs from './.react-src/components/ui/tabs.tsx?raw'
import textarea from './.react-src/components/ui/textarea.tsx?raw'
import tooltip from './.react-src/components/ui/tooltip.tsx?raw'
import atelier from './.react-src/lib/atelier.ts?raw'
import storage from './.react-src/lib/storage.ts?raw'
import utils from './.react-src/lib/utils.ts?raw'
import useMobile from './.react-src/hooks/use-mobile.ts?raw'

/** A template's text with the product's name where it says %BRAND%. */
export const withBrand = (text: string): string => text.replaceAll('%BRAND%', BRAND_NAME)

/** The shared sources, by path under an app's src/ folder, with the product's name filled in. */
export const REACT_UI_FILES: ReadonlyMap<string, string> = new Map(
  (
    [
      ['components/ui/app-shell.tsx', appShell],
      ['components/ui/avatar.tsx', avatar],
      ['components/ui/badge.tsx', badge],
      ['components/ui/button.tsx', button],
      ['components/ui/card.tsx', card],
      ['components/ui/chart.tsx', chart],
      ['components/ui/checkbox.tsx', checkbox],
      ['components/ui/command.tsx', command],
      ['components/ui/dialog.tsx', dialog],
      ['components/ui/dropdown-menu.tsx', dropdownMenu],
      ['components/ui/empty.tsx', empty],
      ['components/ui/field.tsx', field],
      ['components/ui/input.tsx', input],
      ['components/ui/label.tsx', label],
      ['components/ui/page-header.tsx', pageHeader],
      ['components/ui/popover.tsx', popover],
      ['components/ui/progress.tsx', progress],
      ['components/ui/radio-group.tsx', radioGroup],
      ['components/ui/sample-notice.tsx', sampleNotice],
      ['components/ui/scroll-area.tsx', scrollArea],
      ['components/ui/select.tsx', select],
      ['components/ui/separator.tsx', separator],
      ['components/ui/sheet.tsx', sheet],
      ['components/ui/skeleton.tsx', skeleton],
      ['components/ui/sonner.tsx', sonner],
      ['components/ui/stat-card.tsx', statCard],
      ['components/ui/switch.tsx', switchControl],
      ['components/ui/table.tsx', table],
      ['components/ui/tabs.tsx', tabs],
      ['components/ui/textarea.tsx', textarea],
      ['components/ui/tooltip.tsx', tooltip],
      ['lib/utils.ts', utils],
      ['lib/storage.ts', storage],
      ['lib/atelier.ts', atelier],
      ['hooks/use-mobile.ts', useMobile],
    ] as const
  ).map(([path, text]) => [path, withBrand(text)]),
)

/** The names of the components in components/ui/, for guides and checks. */
export const REACT_UI_COMPONENTS: readonly string[] = [...REACT_UI_FILES.keys()].filter((p) => p.startsWith('components/ui/')).map((p) => p.slice('components/ui/'.length).replace(/\.tsx$/, ''))

/** The shared sources placed under an app's folder (`app/src/…`), as files of a pack or a project. */
export function reactUiFiles(srcDir: string): Map<string, string> {
  return new Map([...REACT_UI_FILES].map(([path, text]) => [`${srcDir}/${path}`, text]))
}

/** src/app.css of a React app: Tailwind, tw-animate-css, the kit's theme, the rise animation, the body's size. */
export const REACT_APP_CSS = `@import "tailwindcss";
@import "tw-animate-css";
@import "atelier-kit/tailwind.css";

/* The look (design.md): ${BRAND_NAME}'s paper and ink, Inter, compact, the companion's colour for what's
   selected. For an app of its own (client-facing), give it a brand: its colour in light, then in dark
   (calmer there: lighter, less saturated), the text on it, and the controls and first chart series in it.

${BRAND_RECIPE.replace(/^/gm, '   ')}

   Fonts: --font-display: "Fraunces Variable", serif; on :root for titles (--font-body for the rest; Inter by
   default), with @import "atelier-kit/fonts/fraunces.css"; above. A comfortable density for client-facing apps:
   <html data-density="comfortable">. */

/* Things arriving: 300 ms with a 6 px rise (motion-safe:animate-rise, so it's still for people who ask
   for less motion). Feedback on a press or a hover is quicker: 150 ms or less. */
@theme {
  --animate-rise: rise 300ms var(--ease-out) both;

  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(6px);
    }
  }
}

@layer base {
  body {
    font-size: var(--text-md);
  }
}
`
