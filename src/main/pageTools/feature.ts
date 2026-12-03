/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, statSync } from 'node:fs'
import type { MenuItemConstructorOptions } from 'electron'
import { mediaTypeOf } from '@shared/fileKinds'
import { fileViewerUrl } from '@shared/files'
import { OMNIBOX_GROUPS, matchRanges, textScore } from '@shared/omnibox'
import type { OpenWithSubject, OpenWithTargetView } from '@shared/openWith'
import { IMAGE_FORMATS, type ImageFormat } from '@shared/pageTools'
import { downloadManager } from '../downloads'
import { mainT } from '../i18n/mainT'
import { log } from '../log'
import { omnibox } from '../omnibox'
import { openWithTarget, openWithTargets, registerOpenWith, type OpenWithFile } from '../openWith'
import { registerPageMenuSection } from '../pageMenu'
import type { AppContext, Feature, ServiceParts, WindowContext } from '../features/types'
import { openPageCapture } from './capture'
import { openImageWith, saveImageAs } from './images'
import { toast } from './feedback'

// The page tools feature: small native tools that work on what's in front of
// the person, with nothing to install and nothing running until they're used.
// - PT-01 Save image as: the original, or PNG, JPEG or WebP without metadata,
//   converted in the sandboxed preprocessing renderer chat attachments use.
// - PT-02 Screenshots: an area, the visible part or the whole page; copy or save.
// - PT-03 The colour picker: a loupe over a still of the page; a click copies.
// - PT-04 Open with: one list of the places a file can open, the browser's own
//   file viewer and every pack that declares contributes.openWith, on
//   downloads, in the file viewer and on images in a page.
// Each tool is a command (the command bar and the main menu) as well as a menu item,
// so it is reachable the same ways as everything else.

/** Which file a surface's subject is, with its bytes' whereabouts; `win` is the window asking. */
function fileOf(ctx: AppContext, subject: OpenWithSubject, win: WindowContext): OpenWithFile {
  if (subject.kind === 'download') {
    const d = downloadManager()?.list().find((x) => x.id === subject.id)
    // A private window's download is listed in private windows only (SH-32b), which offer no pack's app (below).
    if (!d || (d.private && win.kind !== 'private')) throw new Error(mainT('pageTools.openWith.gone'))
    if (d.state !== 'completed') throw new Error(mainT('pageTools.openWith.notReady'))
    if (!d.path || !existsSync(d.path)) throw new Error(mainT('pageTools.openWith.gone'))
    // Servers often send files as octet-stream: then the name says more about what it is.
    const type = !d.mime || d.mime === 'application/octet-stream' ? mediaTypeOf(d.filename) : d.mime
    return { name: d.filename, type, size: statSync(d.path).size, path: d.path }
  }
  if (subject.kind === 'library') {
    const ref = ctx.content.libraryFiles.get(subject.id)
    if (!ref || ref.state !== 'ready') throw new Error(mainT('pageTools.openWith.gone'))
    const path = ctx.content.libraryFiles.pathOf(ref.id)
    if (!existsSync(path)) throw new Error(mainT('pageTools.openWith.gone'))
    return { name: ref.name, type: ref.mediaType || mediaTypeOf(ref.name), size: statSync(path).size, path }
  }
  const served = ctx.content.viewer.served(subject.token)
  if (!served) throw new Error(mainT('pageTools.openWith.gone'))
  if (served.path) {
    if (!existsSync(served.path)) throw new Error(mainT('pageTools.openWith.gone'))
    return { name: served.name, type: served.mediaType || mediaTypeOf(served.name), size: statSync(served.path).size, path: served.path }
  }
  const bytes = new TextEncoder().encode(served.text ?? '')
  return { name: served.name, type: served.mediaType || mediaTypeOf(served.name), size: bytes.length, bytes }
}

const viewOf = (t: { id: string; title: string; owner: string | null; icon: string | null }): OpenWithTargetView => ({ id: t.id, title: t.title, owner: t.owner, icon: t.icon })

/** A private window keeps nothing, while a pack's app keeps what it's sent: only the browser's own targets there (PT-04). */
const allowedIn = (win: WindowContext, target: { owner: string | null }): boolean => win.kind !== 'private' || target.owner === null

/** The places a subject can open from a window, without the one it's already in (the viewer doesn't offer itself). */
function targetsFor(ctx: AppContext, subject: OpenWithSubject, win: WindowContext): OpenWithTargetView[] {
  let file: OpenWithFile
  try {
    file = fileOf(ctx, subject, win)
  } catch {
    return []
  }
  return openWithTargets([file])
    .filter((t) => !(subject.kind === 'viewer' && t.id === VIEWER_TARGET))
    .filter((t) => !t.local || Boolean(file.path))
    .filter((t) => allowedIn(win, t))
    .map(viewOf)
}

const VIEWER_TARGET = 'files:viewer'

/** The kinds the built-in file viewer shows well (OV-32). */
const VIEWER_ACCEPT = ['image/*', 'video/*', 'audio/*', 'application/pdf', 'text/*', 'application/json', 'application/xml', 'application/yaml', '.md', '.csv', '.tsv', '.log', '.txt']

export function createPageToolsFeature(): Feature {
  const offs: Array<() => void> = []
  let appCtx: AppContext | null = null

  const focused = (): WindowContext | null => appCtx?.windows.focused() ?? appCtx?.windows.all()[0] ?? null
  const capture = (win: WindowContext | null, mode: 'screenshot' | 'color'): boolean => {
    const target = win ?? focused()
    const tab = target?.tabs.active()
    if (!target || !tab) return false
    void openPageCapture(target, tab, mode)
    return true
  }

  return {
    name: 'page-tools',
    app(ctx) {
      appCtx = ctx

      // PT-04: the built-in file viewer is a place files open, next to every pack's apps.
      offs.push(
        registerOpenWith({
          id: VIEWER_TARGET,
          title: mainT('pageTools.openWith.viewer'),
          owner: null,
          icon: null,
          accept: VIEWER_ACCEPT,
          local: true,
          open(files, win) {
            const target = win ?? focused()
            if (!target) throw new Error(mainT('pageTools.openWith.failed'))
            for (const f of files) {
              const granted = f.path ? ctx.content.viewer.grantLocal(f.path) : null
              if (!granted) throw new Error(mainT('pageTools.openWith.failed'))
              target.tabs.openInternal(fileViewerUrl(granted, { name: f.name }), { newTab: true })
            }
          },
        }),
      )

      // PT-01 and PT-04 on images in a page: Save image as, then Open image with, right after Copy image.
      offs.push(
        registerPageMenuSection({
          id: 'page-tools.image',
          order: 11,
          build(params, tab, win) {
            if (params.mediaType !== 'image' || !/^(https?|data|blob):/i.test(params.srcURL)) return []
            if (tab.internalUrl || tab.sandbox || tab.view.webContents.isDestroyed()) return []
            const save = (format: ImageFormat | 'original'): void => void saveImageAs(win, tab, params.srcURL, format)
            const items: MenuItemConstructorOptions[] = [
              {
                label: mainT('pageTools.image.saveAs'),
                submenu: [
                  { label: mainT('pageTools.image.original'), click: () => save('original') },
                  { type: 'separator' },
                  ...(Object.keys(IMAGE_FORMATS) as ImageFormat[]).map((f) => ({ label: mainT(`pageTools.image.${f}`), click: () => save(f) })),
                ],
              },
            ]
            // Packs that open pictures (Open with), offered for the picture in hand; the viewer is left out, Open image in new tab is that.
            const guess = mediaTypeOf(params.srcURL.split(/[?#]/)[0] ?? '')
            const type = guess.startsWith('image/') ? guess : 'image/png'
            const targets = win.kind === 'private' ? [] : openWithTargets([{ name: 'image', type }]).filter((t) => !t.local)
            if (targets.length > 0) {
              items.push({
                label: mainT('pageTools.image.openWith'),
                submenu: targets.map((t) => ({ label: t.title, click: () => void openImageWith(win, tab, params.srcURL, t.id) })),
              })
            }
            return items
          },
        }),
      )

      // PT-02, PT-03: commands, so the main menu and the command bar run them like any other.
      if (typeof ctx.commands?.register === 'function') {
        const webTab = (win: WindowContext | null): boolean => {
          const tab = (win ?? focused())?.tabs.active()
          return Boolean(tab && !tab.view.webContents.isDestroyed())
        }
        offs.push(
          ctx.commands.register('take-screenshot', (win) => capture(win, 'screenshot'), { enabled: webTab }),
          ctx.commands.register('pick-color', (win) => capture(win, 'color'), { enabled: webTab }),
        )
        const rows = [
          { id: 'take-screenshot' as const, title: () => mainT('pageTools.command.screenshot') },
          { id: 'pick-color' as const, title: () => mainT('pageTools.command.color') },
        ]
        try {
          offs.push(
            omnibox.registerProvider({
              id: 'page-tools',
              group: OMNIBOX_GROUPS.commands,
              order: 82,
              maxRows: 2,
              query: async (text) =>
                rows
                  .map((r) => ({ r, title: r.title() }))
                  .filter(({ title }) => textScore(title, '', text) >= 55)
                  .map(({ r, title }) => ({ id: `commands:command:${r.id}`, group: OMNIBOX_GROUPS.commands, title, subtitle: mainT('pageTools.command.subtitle'), icon: 'command' as const, match: matchRanges(title, text.trim()), action: { kind: 'command' as const, id: r.id } })),
            }),
          )
        } catch (err) {
          log.warn('page-tools', 'The command bar rows were already registered', { error: err instanceof Error ? err.message : String(err) })
        }
      }
    },
    window(win): ServiceParts {
      return {
        openWith: {
          targets: (subject) => (appCtx ? targetsFor(appCtx, subject, win) : []),
          async open(subject, targetId) {
            if (!appCtx) throw new Error(mainT('pageTools.openWith.failed'))
            const target = openWithTarget(targetId)
            if (!target || !allowedIn(win, target)) throw new Error(mainT('pageTools.openWith.failed'))
            const file = fileOf(appCtx, subject, win)
            try {
              await target.open([file], win)
            } catch (err) {
              log.warn('page-tools', 'Open with failed', { target: targetId, error: err instanceof Error ? err.message : String(err) })
              toast(win, err instanceof Error && err.message ? err.message : mainT('pageTools.openWith.failed'), 'error')
              throw err
            }
          },
        },
      }
    },
    dispose() {
      for (const off of offs.splice(0)) off()
      appCtx = null
    },
  }
}
