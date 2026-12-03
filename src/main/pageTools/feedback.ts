/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { join } from 'node:path'
import { ClipboardItem, app, clipboard, dialog, shell } from 'electron'
import { toasts } from '../dialogs'
import type { WindowContext } from '../features/types'
import { mainT } from '../i18n/mainT'

// How the page tools answer: the same toasts, save dialogs and clipboard
// writes the page actions use (OV-05), so every tool confirms the same way.

export function toast(win: WindowContext, text: string, kind: 'success' | 'error' | 'info' = 'success', tabId?: string, detail?: string): void {
  void toasts.show(win, { kind, text, ...(detail ? { detail } : {}), ...(tabId ? { tabId } : {}) })
}

/** A success toast with Show in Folder. */
export function savedToast(win: WindowContext, path: string, text: string, tabId?: string, detail?: string): void {
  void toasts.show(win, { kind: 'success', text, detail: detail ?? path, action: { id: 'reveal', label: mainT('menus.pageAction.showInFolder') }, ...(tabId ? { tabId } : {}) }).then((outcome) => {
    if (outcome === 'action') shell.showItemInFolder(path)
  })
}

/** Where to save, asked with the system dialog (Downloads first); null when the person cancels. */
export async function saveTarget(win: WindowContext, name: string, ext: string, filter: string): Promise<string | null> {
  const result = await dialog.showSaveDialog(win.window, { defaultPath: join(app.getPath('downloads'), `${name}.${ext}`), filters: [{ name: filter, extensions: [ext] }] })
  return result.canceled || !result.filePath ? null : result.filePath
}

/** Puts PNG bytes on the clipboard as a picture. */
export function copyPng(png: Uint8Array): Promise<void> {
  return clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })])
}
