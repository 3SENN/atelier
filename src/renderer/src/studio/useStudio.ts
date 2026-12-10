/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The Studio's state in the chrome (docs/studio.md): which draft a chat
// builds, the sheet's open section per chat, and loads that follow main's
// 'studio' event. Opening a draft runs it in a tab and holds its chat there.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { packsPageUrl } from '@shared/packs'
import type { ProjectView } from '@shared/projects'
import type { StudioDraftView } from '@shared/studio'
import { chatUrl } from '@shared/url'
import { atelier, call } from '../api'
import { whenTabs } from '../chat/hooks'
import { canHoldChat } from '../chat/logic/inTab'
import { holdChatInTab } from '../chat/surfaces'

export type StudioSection = 'files' | 'changes' | 'checks' | 'connect' | 'content'

interface SheetState {
  /** The chat whose Studio sheet is open, or null. */
  chatId: string | null
  section: StudioSection
  /** A file or change to show first, when the sheet opened for one. */
  focus: string | null
}

let sheet: SheetState = { chatId: null, section: 'files', focus: null }
const listeners = new Set<() => void>()

function setSheet(next: SheetState): void {
  sheet = next
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useStudioSheet(): SheetState {
  return useSyncExternalStore(subscribe, () => sheet)
}

/** Opens the Studio sheet of a chat at a section. */
export function openStudioSheet(chatId: string, section: StudioSection = sheet.section, focus: string | null = null): void {
  setSheet({ chatId, section, focus })
}

export function closeStudioSheet(): void {
  if (sheet.chatId !== null) setSheet({ ...sheet, chatId: null, focus: null })
}

export function setStudioSection(section: StudioSection): void {
  if (sheet.section !== section || sheet.focus !== null) setSheet({ ...sheet, section, focus: null })
}

/** Calls `listener` (always the latest one) on each 'studio' event from main. */
export function useStudioEvent(listener: (draftId: string) => void): void {
  const latest = useRef(listener)
  latest.current = listener
  useEffect(
    () =>
      atelier.onAppEvent((event) => {
        if (event.type === 'studio') latest.current(event.draftId)
      }),
    [],
  )
}

/** The draft a chat builds, kept in step with its changes; null when it builds none. `revision` asks again (the log grew, say). */
export function useStudioForChat(chatId: string, revision: number): StudioDraftView | null {
  const [view, setView] = useState<StudioDraftView | null>(null)
  const ask = useCallback(() => {
    let live = true
    call('studio', 'forChat', chatId)
      .then((v) => live && setView(v))
      .catch(() => live && setView(null))
    return () => {
      live = false
    }
  }, [chatId])
  useEffect(ask, [ask, revision])
  // Any draft's change can be this chat's: a new draft, or one deleted or installed.
  useStudioEvent(() => void ask())
  return view
}

/** Loads something of a draft and loads it again on each of its changes. */
export function useStudioData<T>(draftId: string, load: (id: string) => Promise<T>, deps: readonly unknown[] = []): { data: T | null; error: string | null; reload(): Promise<void> } {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)
  const reload = useCallback((): Promise<void> => {
    const mine = ++seq.current
    return load(draftId)
      .then((value) => {
        if (mine !== seq.current) return
        setData(value)
        setError(null)
      })
      .catch((err: unknown) => {
        if (mine !== seq.current) return
        setError(err instanceof Error ? err.message : String(err))
      })
    // `load` is a fresh closure each render; what it reads is in deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftId, ...deps])
  useEffect(() => void reload(), [reload])
  useStudioEvent((id) => {
    if (id === draftId) void reload()
  })
  return { data, error, reload }
}

/** The project folder a draft is built in (developer mode), or null for a draft built in the Studio. */
export function useDraftProject(draftId: string): ProjectView | null {
  return useStudioData(draftId, (id) => call('projectFolders', 'forDraft', id)).data
}

/**
 * Runs a draft and shows it beside its chat: its app's tab holds the chat
 * (DS-65). A draft with nothing to show (or no version that runs yet) opens
 * its chat page instead. With AI off and no chat of its own, the app opens on
 * its own, or the draft on the Packs page when it has nothing to show.
 * Resolves to the chat's id, or null.
 */
export async function openStudio(draftId: string): Promise<string | null> {
  const { tabId, chatId } = await call('studio', 'open', draftId)
  if (tabId) {
    // Main has brought the tab to the front; with no chat there is nothing more to do.
    if (!chatId) return null
    // The tab is new: hold the chat once the chrome knows it and its address.
    const ready = await whenTabs((s) => (s.tabs.some((tab) => tab.id === tabId && canHoldChat(tab.url)) ? true : null))
    if (ready) {
      holdChatInTab(tabId, chatId)
      return chatId
    }
  }
  if (!chatId) {
    await call('pages', 'open', packsPageUrl({ draft: draftId }))
    return null
  }
  await call('pages', 'open', chatUrl(chatId))
  return chatId
}
