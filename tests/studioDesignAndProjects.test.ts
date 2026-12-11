/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createElement, type FunctionComponent, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { DesignFinding } from '@shared/appDesign'
import type { StudioCheck, StudioDraftView } from '@shared/studio'

// The Studio's Checks show what the design check found (what · where · fix,
// hints muted), and a draft built in a project folder has read-only Files
// with a note saying where it is edited.

// What the Studio's loads answer, by the method they call.
const answers: Record<string, unknown> = {
  files: [{ path: 'app/src/App.tsx', bytes: 40, text: true }],
  readFile: { text: 'export const App = () => null\n', bytes: 40, image: null },
}
let lastMethod = ''
vi.mock('../src/renderer/src/api', () => ({
  atelier: { agent: { send: vi.fn() }, onAppEvent: () => () => undefined },
  call: (_ns: string, method: string) => {
    lastMethod = method
    return Promise.resolve(answers[method] ?? null)
  },
  errorText: (e: unknown) => String(e),
  formatBytes: (n: number) => `${n} B`,
}))
vi.mock('../src/renderer/src/studio/useStudio', () => ({
  closeStudioSheet: vi.fn(),
  // Loaded at once, so the markup shows the loaded state.
  useStudioData: (id: string, load: (id: string) => Promise<unknown>) => {
    void load(id)
    return { data: answers[lastMethod] ?? null, error: null, reload: async () => undefined }
  },
}))
// Rendered on the server, where an external store needs a snapshot for it: the edits not saved yet are none.
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot() }))
vi.mock('../src/renderer/src/i18n/useT', () => ({ useT: () => (key: string) => key, useLanguage: () => ({ language: 'en', locale: 'en-GB', pseudo: false }) }))
vi.mock('../src/renderer/src/packs/PermissionList', () => ({ PermissionList: () => null }))
vi.mock('../src/renderer/src/ui', () => {
  const plain = ({ children }: { children?: ReactNode }) => createElement('span', null, children)
  return {
    Button: ({ children, disabled }: { children?: ReactNode; disabled?: boolean }) => createElement('button', { disabled }, children),
    IconButton: ({ label }: { label: string }) => createElement('button', { 'aria-label': label }),
    EmptyState: ({ title }: { title: string }) => createElement('p', null, title),
    InlineRename: ({ value }: { value: string }) => createElement('span', null, value),
    SkeletonRows: plain,
    cx: (...parts: unknown[]) => parts.filter(Boolean).join(' '),
    isMac: true,
    showMenu: vi.fn(),
    toast: { show: vi.fn() },
    useConfirm: () => vi.fn(),
    formatRelative: () => 'just now',
    useNow: () => 0,
  }
})

// The components are JSX, which the node test project does not compile, so they are loaded by path and typed here.
const checksModule = '../src/renderer/src/studio/StudioChecks'
const filesModule = '../src/renderer/src/studio/StudioFiles'
const { StudioChecks } = (await import(/* @vite-ignore */ checksModule)) as { StudioChecks: FunctionComponent<{ view: StudioDraftView }> }
const { StudioFiles } = (await import(/* @vite-ignore */ filesModule)) as { StudioFiles: FunctionComponent<{ view: StudioDraftView; focus: string | null; readOnly?: boolean }> }

const check = (design: DesignFinding[]): StudioCheck =>
  ({ at: 0, by: 'companion', ok: true, problems: [], permissions: [], panels: [], results: [], playtest: null, images: [], log: [], run: null, design }) as unknown as StudioCheck
const view = (lastCheck: StudioCheck | null): StudioDraftView => ({ id: 'tips', name: 'Tips', problems: [], lastCheck, chatId: null }) as unknown as StudioDraftView

describe('the design check in Checks', () => {
  it('lists each finding as what · where · fix, with hints muted and named', () => {
    const html = renderToStaticMarkup(
      createElement(StudioChecks, {
        view: view(
          check([
            { rule: 'contrast', what: 'Text is hard to read', where: 'button.save “Save”', fix: 'Use text-primary-foreground on bg-primary' },
            { rule: 'palette', what: 'Tailwind’s default colours', where: '', fix: 'Use the theme’s names', hint: true },
          ]),
        ),
      }),
    )
    expect(html).toContain('<h3>studio.checks.design</h3>')
    expect(html).toContain('Text is hard to read · <span class="studio-mono">button.save “Save”</span> · Use text-primary-foreground on bg-primary')
    expect(html).toMatch(/<li class="studio-muted">studio\.checks\.hint: Tailwind’s default colours · Use the theme’s names<\/li>/)
  })

  it('shows no Design section without findings, or for a check kept from before it', () => {
    expect(renderToStaticMarkup(createElement(StudioChecks, { view: view(check([])) }))).not.toContain('studio.checks.design')
    const old = { ...check([]), design: undefined } as unknown as StudioCheck
    expect(renderToStaticMarkup(createElement(StudioChecks, { view: view(old) }))).not.toContain('studio.checks.design')
  })
})

describe('a project draft’s Files', () => {
  it('are read-only, with the note, and no way to add, save, rename or delete', () => {
    const html = renderToStaticMarkup(createElement(StudioFiles, { view: view(null), focus: 'app/src/App.tsx', readOnly: true }))
    expect(html).toContain('projects.studio.readOnly')
    expect(html).toMatch(/<textarea[^>]*readOnly=""/i)
    for (const key of ['studio.files.new', 'studio.files.add', 'studio.files.save', 'studio.files.discard', 'studio.files.more']) expect(html, key).not.toContain(key)
  })

  it('stay editable for a draft built in the Studio', () => {
    const html = renderToStaticMarkup(createElement(StudioFiles, { view: view(null), focus: 'app/src/App.tsx' }))
    expect(html).not.toContain('projects.studio.readOnly')
    expect(html).not.toMatch(/readOnly/i)
    for (const key of ['studio.files.new', 'studio.files.save', 'studio.files.more']) expect(html, key).toContain(key)
  })
})
