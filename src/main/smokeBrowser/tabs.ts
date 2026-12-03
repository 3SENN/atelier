/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { GROUP_COLORS } from '@shared/tabs'
import { core } from '../app'
import type { WindowContext } from '../features/types'
import { Chrome, assert, sleep, waitFor } from '../smokeKit'
import { tidyTabs, undoTidy } from '../features/tabs'
import { registerScenario } from '../smokeClient'
import type { ShotSpec, SmokeCheck, SmokeContext } from './types'

// The tabs smoke checks and light and dark shots: groups
// collapse and skip their tabs in ⌘1–8, the selection drives bulk close,
// split view takes its ratio and the empty pane's chooser, and the strip
// sizes tabs. Every page is local (about:blank and atelier://); nothing
// reaches the network.

function firstWindow(ctx: SmokeContext): WindowContext {
  const win = core()?.windows.all().find((w) => w.chrome === ctx.chrome.ui)
  assert(win, 'the first window')
  return win
}

async function drawn(win: WindowContext, selector: string): Promise<void> {
  await waitFor(
    async () => {
      const wc = win.overlay.tierWebContents('interactive')
      if (!wc || wc.isDestroyed()) return false
      return new Chrome(wc).js<boolean>(`return Boolean(document.querySelector(${JSON.stringify(selector)}))`).catch(() => false)
    },
    8000,
    `${selector} in the overlay`,
  )
}

/** Opens `n` blank tabs and returns their ids; the caller closes them. */
function openTabs(ctx: SmokeContext, n: number): string[] {
  return Array.from({ length: n }, () => ctx.tabs.create('about:blank', { activate: false }).id)
}

function closeAll(ctx: SmokeContext, ids: readonly string[]): void {
  for (const id of ids) if (ctx.tabs.find(id)) ctx.tabs.close(id)
}

const groups: SmokeCheck = {
  name: 'a collapsed group hides its tabs and its row counts them',
  async run(ctx) {
    const ids = openTabs(ctx, 3)
    try {
      const group = ctx.tabs.createGroup(ids.slice(0, 2), 'Smoke')
      await ctx.chrome.until(`return document.querySelector('[data-group-row="${group.id}"]') ? true : null`, 5000, 'the group row')
      ctx.tabs.updateGroup(group.id, { collapsed: true })
      await ctx.chrome.until(`return document.querySelector('[data-tab-ids~="${ids[0]}"]') ? null : true`, 5000, 'the grouped tab hidden')
      assert(ctx.tabs.snapshot().groups.some((g) => g.id === group.id && g.collapsed), 'the snapshot carries the collapsed group')
      ctx.tabs.ungroup(group.id)
      assert(ctx.tabs.snapshot().groups.every((g) => g.id !== group.id), 'ungroup keeps the tabs and drops the group')
      assert(ids.every((id) => ctx.tabs.find(id)), 'the tabs stay')
    } finally {
      closeAll(ctx, ids)
    }
  },
}

const selection: SmokeCheck = {
  name: 'the selection is held in main and bulk close skips pinned tabs',
  async run(ctx) {
    const ids = openTabs(ctx, 3)
    try {
      ctx.tabs.setPinned(ids[0] ?? '', true)
      ctx.tabs.setSelection(ids)
      assert(ctx.tabs.snapshot().selection.length === 3, 'three tabs selected')
      ctx.tabs.closeSelection()
      assert(ctx.tabs.find(ids[0] ?? '') !== undefined, 'the pinned tab stays')
      assert(!ctx.tabs.find(ids[1] ?? '') && !ctx.tabs.find(ids[2] ?? ''), 'the others close')
    } finally {
      const pinned = ctx.tabs.find(ids[0] ?? '')
      if (pinned) ctx.tabs.setPinned(pinned.id, false)
      closeAll(ctx, ids)
    }
  },
}

const split: SmokeCheck = {
  name: 'split view keeps its ratio, offers the chooser and separates',
  async run(ctx) {
    const ids = openTabs(ctx, 2)
    try {
      const [a, b] = ids
      assert(a && b, 'two tabs')
      ctx.tabs.openSplitWith(a, b)
      ctx.tabs.setSplitRatio(0.3)
      assert(Math.abs((ctx.tabs.snapshot().splitRatio ?? 0) - 0.3) < 0.01, 'the ratio is saved')
      await ctx.chrome.until('return document.querySelector(".content--split .split-seam") ? true : null', 5000, 'the seam')
      await ctx.chrome.until('return document.querySelector(".split-chooser") ? true : null', 5000, 'the empty pane chooser')
      ctx.tabs.closeSplit()
      assert(ctx.tabs.split() === null, 'the split ends with both tabs kept')
    } finally {
      ctx.tabs.closeSplit()
      closeAll(ctx, ids)
    }
  },
}

const tidy: SmokeCheck = {
  name: 'links join their opener’s group, Tidy tabs closes a duplicate, and its Undo brings it back (SH-23a, SH-69)',
  async run(ctx) {
    ctx.server.route('/tidy-fixture', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<!doctype html><title>Tidy fixture</title><p>A page to tidy.</p>')
    })
    const url = `${ctx.server.http}/tidy-fixture`
    const win = firstWindow(ctx)
    const urlOf = (id: string): string => {
      const t = ctx.tabs.find(id)
      return t ? ctx.tabs.info(t).url : ''
    }
    const copies = (): string[] => ctx.tabs.all().filter((t) => ctx.tabs.info(t).url.includes('tidy-fixture?dup')).map((t) => t.id)
    const loaded = async (id: string): Promise<void> => {
      await waitFor(async () => {
        const wc = ctx.tabs.find(id)?.view.webContents
        return Boolean(wc && !wc.isDestroyed() && !wc.isLoading() && wc.getURL().includes('tidy-fixture'))
      }, 8000, `the fixture page in ${id}`)
    }
    try {
      // SH-23a: a tab a grouped page opens joins its group; one you open next to it yourself stays out.
      const opener = ctx.tabs.create(`${url}?a`, { activate: false })
      const group = ctx.tabs.createGroup([opener.id], 'Smoke tidy')
      const child = ctx.tabs.create(`${url}?b`, { activate: false, afterId: opener.id, inheritGroup: true })
      const own = ctx.tabs.create(`${url}?c`, { activate: false, afterId: opener.id })
      assert(ctx.tabs.groupOf(child.id) === group.id, 'the opened tab joins the opener’s group')
      assert(ctx.tabs.groupOf(own.id) === null, 'a tab you open yourself stays out of it')
      // SH-69: two copies of a page (the fragment aside): one closes, and Undo brings it back.
      const first = ctx.tabs.create(`${url}?dup`, { activate: false })
      const second = ctx.tabs.create(`${url}?dup#again`, { activate: false })
      await loaded(first.id)
      await loaded(second.id)
      const done = await tidyTabs(win)
      assert(done.closed >= 1, `a duplicate closed (${JSON.stringify(done)})`)
      assert(copies().length === 1, 'one copy stays')
      assert(done.undo !== null, 'the tidy-up can be undone')
      undoTidy(done.undo ?? '')
      await waitFor(() => copies().length === 2, 5000, 'the closed copy back after Undo')
      assert(urlOf(opener.id).includes('?a'), 'the other tabs are left as they were')
    } finally {
      // Ids first: closing while walking the live list would skip tabs.
      const leftover = ctx.tabs.all().filter((t) => ctx.tabs.info(t).url.includes('tidy-fixture')).map((t) => t.id)
      for (const id of leftover) if (ctx.tabs.find(id) && ctx.tabs.all().length > 1) ctx.tabs.close(id)
      for (const g of ctx.tabs.groups()) if (g.name === 'Smoke tidy') ctx.tabs.ungroup(g.id)
    }
  },
}

export const checks: SmokeCheck[] = [groups, selection, split, tidy]

const groupColours: ShotSpec = {
  name: 'tabs-group-colours',
  async run(ctx) {
    const ids = openTabs(ctx, GROUP_COLORS.length)
    const made: string[] = []
    try {
      for (const [i, color] of GROUP_COLORS.entries()) {
        const g = ctx.tabs.createGroup([ids[i] ?? ''], color)
        ctx.tabs.updateGroup(g.id, { color })
        made.push(g.id)
      }
      await sleep(400)
      await ctx.shot('tabs-group-colours')
    } finally {
      for (const id of made) ctx.tabs.ungroup(id)
      closeAll(ctx, ids)
    }
  },
}

const splitMenu: ShotSpec = {
  name: 'tabs-split-menu',
  async run(ctx) {
    const ids = openTabs(ctx, 2)
    const win = firstWindow(ctx)
    try {
      const [a, b] = ids
      if (!a || !b) return
      ctx.tabs.openSplitWith(a, b)
      await sleep(300)
      await ctx.chrome.js('document.querySelector(".split-btn")?.click()')
      await drawn(win, '.split-menu')
      await sleep(200)
      await ctx.shot('tabs-split-menu')
      win.overlay.closeAll((s) => s === 'split-menu')
    } finally {
      ctx.tabs.closeSplit()
      closeAll(ctx, ids)
    }
  },
}

/** Pages for the tidy tour, served locally: a trip, a report (opened twice) and some reading. */
const TOUR_PAGES: ReadonlyArray<readonly [path: string, title: string]> = [
  ['flights', 'Flights to Lisbon · Skyline'],
  ['stay', 'Alfama loft, three nights · Stays'],
  ['tram', 'Tram 28 timetable · Carris'],
  ['report', 'Q4 report draft · Docs'],
  ['budget', 'Budget 2027 · Sheets'],
  ['standup', 'Standup notes · Docs'],
  ['report', 'Q4 report draft · Docs'],
  ['reading', 'The week in browsers · Daily'],
]

/**
 * The tidy tour (SH-69, CH-51, SH-70) for the feature overview: a window of
 * loose tabs; the companion sorting them with organize_tabs and tidying up,
 * its toast with Undo in view; and the Settings rows that close unused tabs
 * and quiet chats. The model is the offline client's script, the tool calls
 * are real.
 */
const tidyTour: ShotSpec = {
  name: 'tabs-tidy-tour',
  async run(ctx) {
    for (const [path, title] of TOUR_PAGES) {
      ctx.server.route(`/tour/${path}`, (_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(`<!doctype html><title>${title}</title><h1>${title}</h1>`)
      })
    }
    // What earlier checks left open folds into one collapsed group, so the shots show the tour's tabs.
    const before = ctx.tabs.all().filter((t) => !t.pinned && ctx.tabs.groupOf(t.id) === null).map((t) => t.id)
    let earlier: string | null = null
    if (before.length > 0) {
      earlier = ctx.tabs.createGroup(before, 'Earlier').id
      ctx.tabs.updateGroup(earlier, { collapsed: true, color: 'graphite' })
    }
    const opened = TOUR_PAGES.map(([path]) => ctx.tabs.create(`${ctx.server.http}/tour/${path}`, { activate: false }).id)
    const made: string[] = []
    let chatTab: string | null = null
    try {
      await waitFor(() => opened.every((id) => ctx.tabs.find(id)?.view.webContents.isLoading() === false), 8000, 'the tour pages')
      ctx.tabs.activate(opened[0] ?? '')
      await sleep(600)
      await ctx.shot('tidy-1-loose-tabs')
      const [flights, stay, tram, report, budget, standup, , reading] = opened
      registerScenario(/^Sort my tabs/, [
        { kind: 'thinking', text: 'Three tabs are about the Lisbon trip, three about the Q4 report, and the report draft is open twice.' },
        { kind: 'tool', name: 'organize_tabs', input: { action: 'list' } },
        { kind: 'tool', name: 'organize_tabs', input: { action: 'group', tab_ids: [flights, stay, tram], name: 'Trip to Lisbon', color: 'lagoon' } },
        { kind: 'tool', name: 'organize_tabs', input: { action: 'group', tab_ids: [report, budget, standup], name: 'Q4 report', color: 'iris' } },
        { kind: 'tool', name: 'organize_tabs', input: { action: 'group', tab_ids: [reading], name: 'Reading', color: 'honey' } },
        { kind: 'tool', name: 'organize_tabs', input: { action: 'tidy' } },
        { kind: 'text', text: 'Done. Your trip is in **Trip to Lisbon**, the report, budget and standup notes are in **Q4 report**, and the article is in **Reading**. I closed the second copy of the report draft; the message at the bottom has Undo if you want it back.' },
      ])
      const id = ctx.host.start('Sort my tabs into groups and close the duplicates')
      chatTab = ctx.tabs.create(`atelier://chat/${id}`, { activate: true }).id
      await waitFor(() => !ctx.host.isRunning(id), 10_000, 'the companion to finish sorting')
      await ctx.chrome.until(`return document.querySelector('.chat-view--page .chat-composer') ? true : null`, 8000, 'the chat page')
      made.push(...ctx.tabs.groups().filter((g) => ['Trip to Lisbon', 'Q4 report', 'Reading'].includes(g.name)).map((g) => g.id))
      await sleep(600)
      await ctx.shot('tidy-2-companion-sorted')
      ctx.tabs.openInternal('atelier://settings/general?highlight=close-unused-tabs')
      await waitFor(() => ctx.tabs.snapshot().tabs.some((t) => t.url.startsWith('atelier://settings/general')), 5000, 'Settings › General')
      await sleep(900)
      await ctx.shot('tidy-3-settings')
    } finally {
      if (chatTab && ctx.tabs.find(chatTab)) ctx.tabs.close(chatTab)
      for (const g of made) if (ctx.tabs.groups().some((x) => x.id === g)) ctx.tabs.ungroup(g)
      if (earlier && ctx.tabs.groups().some((g) => g.id === earlier)) ctx.tabs.ungroup(earlier)
      const leftover = ctx.tabs.all().filter((t) => ctx.tabs.info(t).url.includes('/tour/')).map((t) => t.id)
      for (const id of leftover) if (ctx.tabs.find(id) && ctx.tabs.all().length > 1) ctx.tabs.close(id)
    }
  },
}

export const shots: ShotSpec[] = [groupColours, splitMenu, tidyTour]
