/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { execFile } from 'node:child_process'
import { powerMonitor } from 'electron'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AutoGroupResult, SplitServiceAdditions, TabServices, TabsServiceAdditions, TidyResult } from '@shared/services/tabs'
import { UI, type Settings } from '@shared/ipc'
import { OMNIBOX_GROUPS, matchRanges, textScore } from '@shared/omnibox'
import { isInternalUrl, samePage } from '@shared/url'
import type { CloseAfter, SplitZonesBlock } from '@shared/tabs'
import { APP_ORIGIN, devRendererUrl } from '../appProtocol'
import type { CommandOptions } from '../commands'
import { decider } from '../decisions/service'
import { toasts } from '../dialogs'
import { mainT } from '../i18n/mainT'
import { log } from '../log'
import { omnibox } from '../omnibox'
import { groupTabs } from '../tabAutoGroup'
import { closeAfterMs, closesAt, duplicateTabs, idleGroups, oneRunAtATime, staleTabs, type TidyTab } from '../tabCleanup'
import type { Tab } from '../tabs'
import { organizeTarget, registerOrganizeTabs } from '../agent/tools/organizeTabs'
import { captureTracker } from '../capture'
import { MediaSessions } from '../mediaSessions'
import { AutoPip } from '../pip'
import { chatIdOf } from '../tabState'
import { EDITED_FORMS_SCRIPT, TabSleeper, canSleep, keptActive } from '../tabSleep'
import { ResourceWatch, onResourceChange, readPressure, resourceState, setResourceWatch, sleepMinutesNow } from '../resourceSaver'
import { isServing } from '../packs/serving'
import { TearOff } from '../tearOff'
import { SETTLE_MS, ThumbnailCache } from '../thumbnails'
import { stubs } from './stub'
import type { AppContext, Feature, ServiceParts, WindowContext } from './types'

// Tabs, groups, the sidebar and split. Every service acts on the
// window that asked (WindowContext); the commands act on the focused one.

/** Stand-ins, kept for tests that build services without a window. */
export const TABS_ADDITIONS: TabsServiceAdditions = stubs<TabsServiceAdditions>(['setSelection', 'moveToNewWindow', 'moveToWindow', 'thumbnail', 'recent', 'switcherHover'])

export const SPLIT_ADDITIONS: SplitServiceAdditions = stubs<SplitServiceAdditions>(['openUrl', 'setRatio', 'reset', 'closeSide', 'separate', 'choose'])

/** The isolated world the edited-forms check runs in. */
const FORMS_WORLD = 1006

interface WindowParts {
  thumbnails: ThumbnailCache
  dispose(): void
}

let app: AppContext | null = null
let tearOff: TearOff | null = null
/** A check can't move a real drag's pointer, so smoke steers the tear-off's (screen px); null hands it back. */
let smokeCursor: { x: number; y: number } | null = null
export function steerTabDrag(point: { x: number; y: number } | null): void {
  smokeCursor = point
}
const perWindow = new Map<number, WindowParts>()
const appDisposers: (() => void)[] = []

function windowOf(win: WindowContext | null): WindowContext | null {
  return win ?? app?.windows.focused() ?? null
}

/** SH-72: the tab Keep open acts on: the one in front, unless it is pinned or a destination covers it. */
function keepable(win: WindowContext | null): Tab | null {
  const tab = win?.tabs.active() ?? null
  return tab && !tab.pinned && win?.tabs.rail() === null ? tab : null
}

/** Why a dragged tab can't drop on the split zones right now (SH-30). */
function splitBlock(win: WindowContext, tabId: string): SplitZonesBlock {
  if (win.tabs.split()) return 'already-split'
  const tab = win.tabs.find(tabId)
  if (tab?.agentControlled) return 'agent'
  const active = win.tabs.active()
  const chatIds = [tab?.agentChatId ?? null, chatIdOf(active?.internalUrl ?? null)].filter((id): id is string => id !== null)
  if (chatIds.some((id) => app?.agent.isRunning(id))) return 'replying'
  return null
}

function registerCommands(ctx: AppContext): void {
  // Test contexts can come without a command registry.
  if (typeof ctx.commands?.register !== 'function') return
  const register = (id: Parameters<typeof ctx.commands.register>[0], run: (win: WindowContext) => void, opts?: CommandOptions): void => {
    try {
      appDisposers.push(ctx.commands.register(id, (w) => {
        const win = windowOf(w)
        if (win) run(win)
      }, opts))
    } catch (err) {
      // Another feature registered it first; theirs stays.
      log.warn('tabs', `Command ${id} was already registered`, { error: err instanceof Error ? err.message : String(err) })
    }
  }
  register('new-tab-in-group', (win) => {
    win.tabs.newTabInGroup()
    // After the batched tab snapshot, so the bar opens on the new tab (see menu.ts focusAddressAfterTabs).
    setImmediate(() => {
      if (!win.chrome.isDestroyed()) win.chrome.send(UI.command, 'focus-omnibox')
    })
  })
  register('move-tab-up', (win) => win.tabs.moveActive(-1))
  register('move-tab-down', (win) => win.tabs.moveActive(1))
  register('toggle-split', (win) => (win.tabs.split() ? win.tabs.closeSplit() : win.tabs.openSplit()))
  register('group-tabs', (win) => void autoGroup(win).catch((err: unknown) => log.warn('tabs', 'Group tabs failed', { error: err instanceof Error ? err.message : String(err) })))
  register('tidy-tabs', (win) => void tidyTabs(win).catch((err: unknown) => log.warn('tabs', 'Tidy tabs failed', { error: err instanceof Error ? err.message : String(err) })))
  // SH-72: Keep open for the tab in front, from the Tabs menu (a checkbox) and the command bar. A pinned tab is kept already.
  register('keep-tab', (win) => {
    const tab = keepable(win)
    if (tab) win.tabs.setKept(tab.id, !tab.kept)
  }, {
    enabled: (w) => keepable(windowOf(w)) !== null,
    checked: (w) => keepable(windowOf(w))?.kept === true,
  })
  // ⌘W with a selection closes the selection, before the active tab (never more than one target per press).
  appDisposers.push(
    ctx.commands.intercept('close-tab', {
      when: (w) => {
        const win = windowOf(w)
        return win !== null && win.tabs.rail() === null && win.tabs.selection().length > 1 && win.window.isFocused()
      },
      run: (w) => {
        windowOf(w)?.tabs.closeSelection()
      },
    }),
  )
}

// ── DC-18 Group tabs ──
const autoUndo = new Map<string, () => void>()
/** Undo stays offered for the last few runs only. */
const AUTO_UNDO_KEEP = 10
const autoRuns = new Map<number, Promise<AutoGroupResult>>()

/**
 * "Group tabs" in a window, for the tab menus, the command and the command
 * bar (src/main/tabAutoGroup.ts): one run per window at a time, its outcome
 * in a toast with Undo.
 */
function autoGroup(win: WindowContext, only?: readonly string[]): Promise<AutoGroupResult> {
  const running = autoRuns.get(win.id)
  if (running) return running
  const run = (async (): Promise<AutoGroupResult> => {
    const { tabs } = win
    const done = await groupTabs(tabs, tabs.all().map((t) => tabs.info(t)), {
      isPrivate: win.kind === 'private',
      only,
      topicName: (topic) => mainT(`tabs.topic.${topic}`),
      // The model takes a few seconds for many tabs; the result's toast replaces this one.
      asking: () => void toasts.show(win, { kind: 'info', text: mainT('tabs.autoGroup.working') }).catch(() => undefined),
    })
    let undo: string | null = null
    if (done.tabs > 0) {
      const id = randomUUID()
      undo = id
      autoUndo.set(id, () => {
        if (!win.window.isDestroyed()) done.undo()
      })
      for (const old of [...autoUndo.keys()].slice(0, -AUTO_UNDO_KEEP)) autoUndo.delete(old)
    }
    if (!win.window.isDestroyed()) {
      const text = done.tabs > 0 ? mainT('tabs.autoGroup.done', { tabs: done.tabs, groups: done.groups }) : mainT(done.byTopic ? 'tabs.autoGroup.nothingTopic' : 'tabs.autoGroup.nothing')
      void toasts.show(win, { kind: done.tabs > 0 ? 'success' : 'info', text, ...(undo ? { undo: () => undoAutoGroup(undo) } : {}) }).catch(() => undefined)
    }
    return { tabs: done.tabs, groups: done.groups, undo }
  })().finally(() => autoRuns.delete(win.id))
  autoRuns.set(win.id, run)
  return run
}

function undoAutoGroup(id: string): void {
  const undo = autoUndo.get(id)
  autoUndo.delete(id)
  undo?.()
}

// ── SH-69 Tidy tabs, SH-70 tabs that close by themselves ──
const tidyUndo = new Map<string, () => void>()
const tidyRuns = new Map<number, Promise<TidyResult>>()
/** How often a window looks for tabs to close by age; the first look comes a minute after it opens. */
const AUTO_CLOSE_CHECK_MS = 10 * 60_000
const AUTO_CLOSE_FIRST_MS = 60_000
/** A page that doesn't answer the edited-forms check in time counts as edited, so it stays open. */
const FORMS_CHECK_MS = 1_500

/**
 * One tab as a tidy-up sees it (tabCleanup.ts); `keep` marks a tab it must
 * never close right now. Built without the tab's info, so the closesAt
 * decorator can use it too.
 */
function tidyTabOf(win: WindowContext, t: Tab): TidyTab {
  const { tabs } = win
  const split = tabs.split()
  const visible = t.id === tabs.activeId() || (split !== null && (split.primaryId === t.id || split.secondaryId === t.id))
  const wc = t.view.webContents
  const alive = !wc.isDestroyed()
  const capture = captureTracker.state(t.id)
  const busy = (alive && wc.isCurrentlyAudible()) || capture.camera || capture.microphone || capture.screen || captureTracker.isShared(t.id) || (alive && isServing(wc.id))
  return { id: t.id, url: tabs.urlOf(t), pinned: t.pinned, kept: t.kept, groupId: tabs.groupOf(t.id), lastActiveAt: t.lastActiveAt, keep: visible || busy || t.agentControlled || t.sandbox !== undefined }
}

/** The window's tabs as a tidy-up sees them. */
function tidyTabsOf(win: WindowContext): TidyTab[] {
  return win.tabs.all().map((t) => tidyTabOf(win, t))
}

/**
 * SH-70, SH-73: the tabs closing by age may take, on top of tabCleanup's
 * rules: normal windows only (not private, app or popup windows), and never
 * a site you keep active (SS-07b). closeUnusedTabs and the closing-soon cue
 * both ask here, so the cue shows what the next check will do.
 */
function ageCandidates(win: WindowContext, tabs: readonly TidyTab[], keepSites: readonly string[]): TidyTab[] {
  if (win.kind !== 'normal') return []
  return tabs.filter((t) => !keptActive(t.url, keepSites))
}

/** SH-73: when closing by age takes this tab (TabInfo.closesAt), or null when it won't. */
function closesAtOf(win: WindowContext, t: Tab, choice: CloseAfter, keepSites: readonly string[]): number | null {
  const limit = closeAfterMs(choice)
  if (limit === null) return null
  const [candidate] = ageCandidates(win, [tidyTabOf(win, t)], keepSites)
  return candidate ? closesAt(candidate, limit) : null
}

/** These tabs without the ones whose page has edited form fields: closing those would lose what you typed. */
async function withoutEditedForms(win: WindowContext, ids: readonly string[]): Promise<string[]> {
  const out: string[] = []
  for (const id of ids) {
    // A sleeping tab has no live page, so nothing typed to lose.
    if (win.tabs.isAsleep(id)) {
      out.push(id)
      continue
    }
    const wc = win.tabs.find(id)?.view.webContents
    if (!wc || wc.isDestroyed()) continue
    const check = wc.executeJavaScriptInIsolatedWorld(FORMS_WORLD, [{ code: EDITED_FORMS_SCRIPT }]).then((v) => v === true, () => true)
    const edited = await Promise.race([check, new Promise<boolean>((resolve) => setTimeout(() => resolve(true), FORMS_CHECK_MS).unref?.())])
    if (!edited) out.push(id)
  }
  return out
}

/**
 * "Tidy tabs" in a window (SH-69), for the menus, the command bar and the
 * companion (organize_tabs): closes duplicates, groups loose tabs as Group
 * tabs does (DC-18) and folds away groups nobody used for an hour. One run per
 * window at a time; the outcome in a toast with one Undo for all of it, unless
 * `toast` is false: the sidebar's Tidy up (SH-69a) shows its own, with chats.
 */
export function tidyTabs(win: WindowContext, { toast = true }: { toast?: boolean } = {}): Promise<TidyResult> {
  // A caller that joins a run in progress gets its counts marked `joined` and no Undo of its own: the run's own
  // caller reports it, in one toast with one Undo.
  return oneRunAtATime(tidyRuns, win.id, () => tidyRun(win, toast), (result) => ({ ...result, undo: null, joined: true }))
}

async function tidyRun(win: WindowContext, toast: boolean): Promise<TidyResult> {
  const { tabs } = win
  const dupes = await withoutEditedForms(win, duplicateTabs(tidyTabsOf(win)))
  const closed = dupes.length > 0 ? tabs.closeWithUndo(dupes) : null
  const grouped = await groupTabs(tabs, tabs.all().map((t) => tabs.info(t)), {
    isPrivate: win.kind === 'private',
    topicName: (topic) => mainT(`tabs.topic.${topic}`),
    asking: () => void toasts.show(win, { kind: 'info', text: mainT('tabs.autoGroup.working') }).catch(() => undefined),
  })
  // Groups this run just made or added to stay open, so the tabs it moved are in view.
  const fresh = new Set(grouped.touched)
  const folded = idleGroups(tabs.groups(), tidyTabsOf(win), Date.now()).filter((id) => !fresh.has(id))
  for (const id of folded) tabs.updateGroup(id, { collapsed: true })
  const result: TidyResult = { closed: closed?.closed ?? 0, grouped: grouped.tabs, groups: grouped.groups, folded: folded.length, undo: null }
  if (result.closed + result.grouped + result.folded > 0) {
    const id = randomUUID()
    result.undo = id
    tidyUndo.set(id, () => {
      if (win.window.isDestroyed()) return
      const live = new Set(tabs.groups().map((g) => g.id))
      for (const g of folded) if (live.has(g)) tabs.updateGroup(g, { collapsed: false })
      grouped.undo()
      if (closed) tabs.undoClear(closed.id)
    })
    for (const old of [...tidyUndo.keys()].slice(0, -AUTO_UNDO_KEEP)) tidyUndo.delete(old)
  }
  if (toast && !win.window.isDestroyed()) {
    const parts = [
      ...(result.closed > 0 ? [mainT('tabs.tidy.closed', { count: result.closed })] : []),
      ...(result.grouped > 0 ? [mainT('tabs.tidy.grouped', { count: result.grouped })] : []),
      ...(result.folded > 0 ? [mainT('tabs.tidy.folded', { count: result.folded })] : []),
    ]
    const undo = result.undo
    const text = parts.length > 0 ? mainT('tabs.tidy.done', { parts: parts.join(', ') }) : mainT('tabs.tidy.nothing')
    void toasts.show(win, { kind: parts.length > 0 ? 'success' : 'info', text, ...(undo ? { undo: () => undoTidy(undo) } : {}) }).catch(() => undefined)
  }
  return result
}

export function undoTidy(id: string): void {
  const undo = tidyUndo.get(id)
  tidyUndo.delete(id)
  undo?.()
}

/**
 * SH-70: closes the window's ungrouped, unpinned tabs nobody used for the
 * chosen time (Settings › General › Tabs), with a toast whose Undo brings them
 * back asleep. Normal windows only; never a tab you keep open (SH-72), in
 * view, playing, sharing, driven by a companion or with edited form fields.
 * Returns how many closed.
 */
export async function closeUnusedTabs(win: WindowContext, choice: CloseAfter, now = Date.now()): Promise<number> {
  const limit = closeAfterMs(choice)
  if (limit === null || win.kind !== 'normal' || win.window.isDestroyed()) return 0
  const keepSites = app?.settings.get().tabSleepExceptions ?? []
  const ids = await withoutEditedForms(win, staleTabs(ageCandidates(win, tidyTabsOf(win), keepSites), now, limit))
  if (ids.length === 0 || win.window.isDestroyed()) return 0
  const done = win.tabs.closeWithUndo(ids)
  if (!done) return 0
  const age = choice as Exclude<CloseAfter, 'never'>
  const text = mainT('tabs.autoClose.done', { count: done.closed, age: mainT(`tabs.autoClose.age.${age}`) })
  void toasts.show(win, { kind: 'info', text, undo: () => void win.tabs.undoClear(done.id) }).catch(() => undefined)
  return done.closed
}

/** The command bar's Group tabs row, saying how it will group in this window. */
function registerGroupRow(ctx: AppContext): void {
  try {
    appDisposers.push(
      omnibox.registerProvider({
        id: 'tabs.group',
        group: OMNIBOX_GROUPS.commands,
        order: 81,
        maxRows: 1,
        query: async (text, q) => {
          const title = mainT('tabs.autoGroup.command')
          // Word starts only, so short fragments don't keep offering it.
          if (textScore(title, '', text) < 55) return []
          // Compare mode asks the model but keeps grouping by site.
          const byTopic = decider().active('tabs') && ctx.settings.get().decisions.mode === 'use' && ctx.windows.get(q.windowId)?.kind !== 'private'
          return [{ id: 'commands:command:group-tabs', group: OMNIBOX_GROUPS.commands, title, subtitle: mainT(byTopic ? 'tabs.autoGroup.byTopic' : 'tabs.autoGroup.bySite'), icon: 'command', match: matchRanges(title, text.trim()), action: { kind: 'command', id: 'group-tabs' } }]
        },
      }),
    )
  } catch (err) {
    log.warn('tabs', 'The Group tabs row was already registered', { error: err instanceof Error ? err.message : String(err) })
  }
  // SH-69: the command bar's Tidy tabs row.
  try {
    appDisposers.push(
      omnibox.registerProvider({
        id: 'tabs.tidy',
        group: OMNIBOX_GROUPS.commands,
        order: 82,
        maxRows: 1,
        query: async (text) => {
          const title = mainT('tabs.tidy.command')
          if (textScore(title, '', text) < 55) return []
          return [{ id: 'commands:command:tidy-tabs', group: OMNIBOX_GROUPS.commands, title, subtitle: mainT('tabs.tidy.subtitle'), icon: 'command', match: matchRanges(title, text.trim()), action: { kind: 'command', id: 'tidy-tabs' } }]
        },
      }),
    )
  } catch (err) {
    log.warn('tabs', 'The Tidy tabs row was already registered', { error: err instanceof Error ? err.message : String(err) })
  }
  // SH-72: the command bar's Keep open row for the tab in front, worded for what it will do.
  try {
    appDisposers.push(
      omnibox.registerProvider({
        id: 'tabs.keep',
        group: OMNIBOX_GROUPS.commands,
        order: 83,
        maxRows: 1,
        query: async (text, q) => {
          const tab = keepable(ctx.windows.get(q.windowId) ?? null)
          if (!tab) return []
          const title = mainT(tab.kept ? 'tabs.keep.commandOff' : 'tabs.keep.command')
          if (textScore(title, '', text) < 55) return []
          return [{ id: 'commands:command:keep-tab', group: OMNIBOX_GROUPS.commands, title, subtitle: mainT(tab.kept ? 'tabs.keep.subtitleOff' : 'tabs.keep.subtitle'), icon: 'command', match: matchRanges(title, text.trim()), action: { kind: 'command', id: 'keep-tab' } }]
        },
      }),
    )
  } catch (err) {
    log.warn('tabs', 'The Keep open row was already registered', { error: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * The services, acting on `current()`: the window itself for window-scoped
 * parts, the focused window for the app-wide fallbacks.
 */
function windowServices(ctx: AppContext, current: () => WindowContext): ServiceParts {
  const sameSessionWindow = (id: number): WindowContext => {
    const win = current()
    const target = ctx.windows.get(id)
    if (!target || target.window.isDestroyed()) throw new Error('That window is no longer open.')
    if (target.session !== win.session || target.kind === 'popup') throw new Error('Tabs can’t move between private and normal windows.')
    return target
  }
  const moveInto = (target: WindowContext, tabIds: readonly string[], index?: number): void => {
    const { tabs } = current()
    tabIds.forEach((id, i) => {
      if (!tabs.find(id)) return
      target.tabs.adopt(tabs.release(id), index === undefined ? undefined : index + i)
    })
  }
  const tabsOf = () => current().tabs
  const tabsParts: TabsServiceAdditions = {
    setSelection: (ids) => tabsOf().setSelection(ids),
    moveToNewWindow: (tabIds) => {
      const win = current()
      if (win.tabs.all().length <= 1) throw new Error('This is the window’s only tab.')
      const id = ctx.windows.open(win.kind === 'private' ? 'private' : 'normal')
      const target = sameSessionWindow(id)
      const starting = target.tabs.all().map((t) => t.id)
      moveInto(target, tabIds)
      for (const s of starting) if (target.tabs.find(s) && target.tabs.all().length > 1) target.tabs.close(s)
      return id
    },
    moveToWindow: (tabIds, windowId, index) => {
      if (windowId === current().id) return
      moveInto(sameSessionWindow(windowId), tabIds, index)
    },
    thumbnail: async (tabId) => {
      const win = current()
      const wc = win.tabs.get(tabId).view.webContents
      const cache = perWindow.get(win.id)?.thumbnails
      if (!cache) return win.tabs.capture(tabId, win.chrome)
      // A background tab playing video gets a throttled live frame while hovered.
      return cache.get(tabId, { live: !wc.isDestroyed() && wc.isCurrentlyAudible() })
    },
    recent: () => tabsOf().recent(),
    reveal: (tabId) => {
      const here = current()
      const owner = ctx.windows.get(ctx.tabsRegistry.windowOf(tabId) ?? -1)
      if (owner && !owner.window.isDestroyed() && owner.tabs.find(tabId)) {
        // The same kind of window only: a link never carries you between private and normal browsing.
        if ((owner.kind === 'private') !== (here.kind === 'private')) return 'gone'
        if (owner.id !== here.id) ctx.windows.focus(owner.id)
        owner.tabs.activate(tabId)
        return 'shown'
      }
      const closed = ctx.tabsRegistry.closedTab(tabId)
      if (!closed || closed.private !== (here.kind === 'private')) return 'gone'
      if (isInternalUrl(closed.url)) here.tabs.openInternal(closed.url, { newTab: true })
      else here.tabs.create(closed.url, { activate: true })
      return 'reopened'
    },
    revealUrl: (url) => {
      const here = current()
      const windows = [here, ...ctx.windows.all().filter((w) => w.id !== here.id && (w.kind === 'private') === (here.kind === 'private') && w.kind !== 'popup')]
      for (const win of windows) {
        const tab = win.tabs.all().find((t) => !t.sandbox && !t.view.webContents.isDestroyed() && samePage(t.view.webContents.getURL() || t.requestedUrl, url))
        if (!tab) continue
        if (win.id !== here.id) ctx.windows.focus(win.id)
        win.tabs.activate(tab.id)
        return true
      }
      return false
    },
    switcherHover: (index) => current().send({ type: 'recent-tabs-hover', index }),
  }
  const splitParts: SplitServiceAdditions = {
    openUrl: (url) => {
      tabsOf().openSplitUrl(url)
    },
    setRatio: (ratio) => tabsOf().setSplitRatio(ratio),
    reset: () => tabsOf().setSplitRatio(0.5),
    closeSide: (side) => tabsOf().closeSplitSide(side),
    separate: () => tabsOf().closeSplit(),
    choose: (tabId) => tabsOf().chooseSplit(tabId),
  }
  const groups: TabServices['tabGroups'] = {
    create: (tabIds, name) => tabsOf().createGroup(tabIds, name),
    update: (id, patch) => tabsOf().updateGroup(id, patch),
    ungroup: (id) => tabsOf().ungroup(id),
    close: (id) => void tabsOf().closeGroup(id),
    addTabs: (id, tabIds) => tabsOf().addToGroup(id, tabIds),
    removeTabs: (tabIds) => tabsOf().removeFromGroup(tabIds),
    newTab: (id) => void tabsOf().newTabInGroup(id),
    auto: (tabIds) => autoGroup(current(), tabIds),
    undoAuto: (id) => undoAutoGroup(id),
    tidy: (options) => tidyTabs(current(), options),
    undoTidy: (id) => undoTidy(id),
  }
  return {
    tabs: tabsParts,
    split: splitParts,
    tabGroups: groups,
    tabMedia: {
      control: (tabId, action) => void media.get(current().id)?.control(tabId, action),
    },
    tabDrag: {
      start: (tabId, list) => tearOff?.start(current(), tabId, list ?? null),
      end: (onList) => tearOff?.end(current(), onList),
      cancel: () => tearOff?.cancel(),
      // Only the window that started the drag can morph its ghost (TearOff checks the source).
      over: (zone) => tearOff?.over(current(), zone),
      // The split zones of any window take part: a tab can split into another window's page.
      zonesSeen: (session) => tearOff?.zonesSeen(session),
      dropOnZone: (session, side) => tearOff?.dropOnZone(current(), session, side),
    },
  }
}

function focusedWindow(): WindowContext {
  const win = app?.windows.focused()
  if (!win) throw new Error('No browser window is open.')
  return win
}

const media = new Map<number, MediaSessions>()

export const tabsFeature: Feature = {
  name: 'tabs',
  app(ctx): ServiceParts {
    app = ctx
    registerCommands(ctx)
    registerGroupRow(ctx)
    // SH-73: the times tabs close by age follow the setting and the sites you keep active.
    if (typeof ctx.settings?.on === 'function') {
      const onSettings = (next: Settings, previous: Settings): void => {
        if (next.autoCloseTabs === previous.autoCloseTabs && next.tabSleepExceptions === previous.tabSleepExceptions) return
        for (const w of ctx.windows.all()) if (!w.window.isDestroyed()) w.tabs.refresh()
      }
      ctx.settings.on('changed', onSettings)
      appDisposers.push(() => ctx.settings.off('changed', onSettings))
    }
    // CH-51: the companion arranges tabs and groups in its chat's window.
    registerOrganizeTabs({ window: (chatId, isPrivate) => organizeTarget(ctx, chatId, isPrivate), autoGroup: (win, only) => autoGroup(win, only), tidy: (win) => tidyTabs(win) })
    tearOff = new TearOff({
      windows: ctx.windows,
      preload: join(__dirname, '../preload/ui.js'),
      uiUrl: () => devRendererUrl() ?? `${APP_ORIGIN}/index.html`,
      thumbnails: (win) => perWindow.get(win.id)?.thumbnails,
      splitBlock,
      reduceMotion: () => ctx.settings.get().reduceMotion,
      cursor: () => (ctx.smoke ? smokeCursor : null),
      broadcast: (event) => {
        for (const w of ctx.windows.all()) w.send(event)
      },
    })
    // The ghost is pre-created once the app is up, so the first drag shows it at once (smoke runs skip it).
    if (!ctx.smoke && process.versions.electron) setTimeout(() => tearOff?.prewarm(), 3000).unref?.()
    // The memory and energy savers (resourceSaver.ts) go by the computer's memory pressure and its power source.
    // Smoke runs keep the state where no saver applies, so a run's tabs sleep by the setting alone.
    if (!ctx.smoke && process.versions.electron) {
      const watch = new ResourceWatch({
        pressure: () =>
          readPressure({
            platform: process.platform,
            sysctl: (name) => new Promise((resolve, reject) => execFile('/usr/sbin/sysctl', ['-n', name], { timeout: 2000 }, (err, out) => (err ? reject(err) : resolve(out)))),
            meminfo: () => readFile('/proc/meminfo', 'utf8'),
            system: () => process.getSystemMemoryInfo(),
          }),
        onBattery: () => powerMonitor.isOnBatteryPower(),
        onPower: (listener) => {
          powerMonitor.on('on-battery', listener)
          powerMonitor.on('on-ac', listener)
          return () => {
            powerMonitor.off('on-battery', listener)
            powerMonitor.off('on-ac', listener)
          }
        },
      })
      setResourceWatch(watch)
      watch.start()
    }
    return windowServices(ctx, focusedWindow)
  },
  window(win): ServiceParts {
    const ctx = app
    if (!ctx) return {}
    const { tabs } = win
    const thumbnails = new ThumbnailCache((id) => tabs.capture(id, win.chrome))
    // Refresh a tab's frame shortly after it is switched to, once it has painted.
    let settle: ReturnType<typeof setTimeout> | null = null
    const onActivated = (tab: { id: string }): void => {
      if (settle) clearTimeout(settle)
      settle = setTimeout(() => {
        if (tabs.activeId() === tab.id && !tabs.isHidden()) void thumbnails.refresh(tab.id)
      }, SETTLE_MS)
    }
    const onClosed = (tab: { id: string }): void => thumbnails.drop(tab.id)
    tabs.on('activated', onActivated)
    tabs.on('closed', onClosed)

    const sessions = new MediaSessions({ tabs, enabled: () => ctx.settings.get().mediaCard })
    media.set(win.id, sessions)
    tabs.setMediaSource(() => sessions.current())

    const pip = win.kind === 'popup' ? null : new AutoPip({ tabs, enabled: () => ctx.settings.get().autoPictureInPicture })

    // The person's setting, brought forward while memory is short or on battery (resourceSaver.ts).
    const sleepMinutes = (): number | null => {
      const s = ctx.settings.get()
      return sleepMinutesNow(s.tabSleepMinutes, resourceState(), { memorySaver: s.memorySaver, energySaver: s.energySaver })
    }
    const sleeper = new TabSleeper({
      minutes: sleepMinutes,
      candidates: (now) => {
        const split = tabs.split()
        const active = tabs.activeId()
        return tabs.all().filter((t) => {
          const info = tabs.info(t)
          const visible = t.id === active || (split !== null && (split.primaryId === t.id || split.secondaryId === t.id))
          const capture = info.capture
          return canSleep(
            {
              visible,
              pinned: t.pinned,
              audible: info.audible,
              // A tab whose screen is being shared stays awake until capture ends.
              // An app running a web server (atelier.server) stays awake too: sleeping would stop it and drop its phones.
              capturing: capture.camera || capture.microphone || capture.screen || captureTracker.isShared(t.id) || isServing(t.view.webContents.id),
              agentControlled: t.agentControlled,
              asleep: tabs.isAsleep(t.id),
              chromeDrawn: tabs.isChromeDrawn(t),
              // SS-07b: sites the person keeps active never sleep, whatever the savers say.
              keepActive: keptActive(t.view.webContents.getURL(), ctx.settings.get().tabSleepExceptions),
              lastActiveAt: t.lastActiveAt,
            },
            now,
            sleepMinutes(),
          )
        }).map((t) => t.id)
      },
      hasEditedForms: async (id) => {
        const wc = tabs.find(id)?.view.webContents
        if (!wc || wc.isDestroyed()) return true
        return (await wc.executeJavaScriptInIsolatedWorld(FORMS_WORLD, [{ code: EDITED_FORMS_SCRIPT }])) === true
      },
      sleep: (id) => tabs.sleep(id),
    })

    // SH-70: tabs nobody used for the chosen time close by themselves (normal windows). Smoke runs keep
    // the timers off and call closeUnusedTabs themselves (smokeBrowser/tabs.ts).
    const closeUnused = (): void =>
      void closeUnusedTabs(win, ctx.settings.get().autoCloseTabs).catch((err: unknown) => log.warn('tabs', 'Closing unused tabs failed', { error: err instanceof Error ? err.message : String(err) }))
    const autoClose = win.kind === 'normal' && !ctx.smoke ? setInterval(closeUnused, AUTO_CLOSE_CHECK_MS) : null
    const autoCloseFirst = autoClose ? setTimeout(closeUnused, AUTO_CLOSE_FIRST_MS) : null
    // SH-73: each tab says when closing by age will take it, from the same rules as closeUnusedTabs.
    const offClosesAt = tabs.decorate((tab) => {
      const s = ctx.settings.get()
      return { closesAt: closesAtOf(win, tab, s.autoCloseTabs, s.tabSleepExceptions) }
    })

    // Memory running short, or the power cable coming out: don't wait for the next minute's check.
    const offResources = onResourceChange((state, before) => {
      if (state.pressure !== 'normal' && state.pressure !== before.pressure) void sleeper.check()
      else if (state.onBattery && !before.onBattery) void sleeper.check()
    })

    const parts: WindowParts = {
      thumbnails,
      dispose: () => {
        if (settle) clearTimeout(settle)
        tabs.off('activated', onActivated)
        tabs.off('closed', onClosed)
        sessions.dispose()
        media.delete(win.id)
        tabs.setMediaSource(null)
        pip?.dispose()
        offResources()
        sleeper.dispose()
        if (autoClose) clearInterval(autoClose)
        if (autoCloseFirst) clearTimeout(autoCloseFirst)
        offClosesAt()
      },
    }
    perWindow.set(win.id, parts)
    win.window.once('closed', () => {
      parts.dispose()
      perWindow.delete(win.id)
    })
    return windowServices(ctx, () => win)
  },
  dispose(): void {
    tearOff?.dispose()
    tearOff = null
    for (const off of appDisposers.splice(0)) off()
    for (const parts of perWindow.values()) parts.dispose()
    perWindow.clear()
    app = null
  },
}
