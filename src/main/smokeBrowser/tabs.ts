/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { GROUP_COLORS } from '@shared/tabs'
import { core } from '../app'
import { commands } from '../commands'
import type { WindowContext } from '../features/types'
import { mainT } from '../i18n/mainT'
import { answerPopupMenus } from '../menu'
import { Chrome, assert, sleep, waitFor } from '../smokeKit'
import { closeUnusedTabs, tidyTabs, undoTidy } from '../features/tabs'
import { registerScenario } from '../smokeClient'
import { pressUndo } from './clear'
import type { ShotSpec, SmokeCheck, SmokeContext } from './types'

// The tabs smoke checks and light and dark shots: groups
// collapse and skip their tabs in ⌘1–8, the selection drives bulk close,
// split view takes its ratio and the empty pane's chooser, links join their
// opener's group, tabs close by age with Undo, Keep open holds a tab and the
// closing-soon marks warn first (SH-72, SH-73), and the strip sizes tabs.
// Every page is local (about:blank, atelier:// and the fixture server);
// nothing reaches the network.

const DAY = 24 * 60 * 60_000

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

const tidyUp: SmokeCheck = {
  name: 'Tidy up beside Your tabs and at the strip’s end closes a duplicate, and Undo brings it back (SH-69a)',
  async run(ctx) {
    ctx.server.route('/tidy-up', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<!doctype html><title>Tidy up fixture</title><p>A page to tidy.</p>')
    })
    const url = `${ctx.server.http}/tidy-up`
    const win = firstWindow(ctx)
    const layout = ctx.settings.get().layout
    const copies = (): string[] => ctx.tabs.all().filter((t) => ctx.tabs.info(t).url.includes('tidy-up?dup')).map((t) => t.id)
    const loaded = async (id: string): Promise<void> => {
      await waitFor(async () => {
        const wc = ctx.tabs.find(id)?.view.webContents
        return Boolean(wc && !wc.isDestroyed() && !wc.isLoading() && wc.getURL().includes('tidy-up'))
      }, 8000, `the fixture page in ${id}`)
    }
    // An earlier check's toast may still show, saying much the same ("Tidied up: …"): close it first, so Undo is this one's.
    const noToasts = async (): Promise<void> => {
      await waitFor(
        async () => {
          const docs = [win.overlay.tierWebContents('interactive'), win.overlay.tierWebContents('passive'), win.chrome].filter((wc) => wc && !wc.isDestroyed()).map((wc) => new Chrome(wc!))
          let left = 0
          for (const doc of docs) left += await doc.js<number>(`const open = [...document.querySelectorAll('.tst, .ui-toast')]; for (const t of open) t.querySelector('.tst__close, .ui-toast__close')?.click(); return open.length`).catch(() => 0)
          return left === 0
        },
        8000,
        'earlier toasts to close',
      )
    }
    const press = async (where: string): Promise<void> => {
      await noToasts()
      const selector = JSON.stringify(`${where} [data-tidy-up]`)
      await ctx.chrome.until(`return document.querySelector(${selector}) ? true : null`, 6000, `Tidy up in ${where}`)
      await ctx.chrome.js(`document.querySelector(${selector}).click()`)
      await waitFor(() => copies().length === 1, 8000, `Tidy up in ${where} to close a copy`)
      // The copy closes before grouping is done and the toast shows: wait for this run's own toast.
      await pressUndo(win, mainT('tabs.tidy.done', { parts: '' }).trim())
      await waitFor(() => copies().length === 2, 5000, `the copy back after Undo (${where})`)
    }
    try {
      const first = ctx.tabs.create(`${url}?dup`, { activate: false })
      const second = ctx.tabs.create(`${url}?dup#again`, { activate: false })
      await loaded(first.id)
      await loaded(second.id)
      await useLayout(ctx, 'sidebar')
      // The sidebar's own toast covers tabs and chats, so main shows none of its own: one Undo brings the tab back.
      await press('.sidebar .tabs-section')
      await useLayout(ctx, 'horizontal')
      await press('.tabstrip')
    } finally {
      await useLayout(ctx, layout)
      const leftover = ctx.tabs.all().filter((t) => ctx.tabs.info(t).url.includes('tidy-up')).map((t) => t.id)
      for (const id of leftover) if (ctx.tabs.find(id) && ctx.tabs.all().length > 1) ctx.tabs.close(id)
    }
  },
}

const workingGlow: SmokeCheck = {
  name: 'a tab a companion works in has its glow circling, in the sidebar and the strip, and still while it waits for you (DS-26a)',
  async run(ctx) {
    const layout = ctx.settings.get().layout
    const tab = ctx.tabs.create('about:blank', { activate: false })
    // Whether the arc turns: its angle, read twice a moment apart, differs; in a window that paints no
    // frames, its endless animation still runs. Where the system asks for less motion (CI's Windows and
    // Linux runners do), the arc is hidden instead, so the glow stays still. Returns '' or what is wrong.
    const turning = async (where: string): Promise<string> =>
      ctx.chrome.js<string>(`return (async () => {
        const el = document.querySelector(${JSON.stringify(`${where} [data-tab-ids="${tab.id}"] [data-agent-sweep]`)})
        if (!el) return 'no arc'
        const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'reduced'
        const shown = getComputedStyle(el).display !== 'none'
        if (reduced) return shown ? 'shown although motion is reduced' : ''
        if (!shown) return 'hidden'
        const angle = () => getComputedStyle(el).getPropertyValue('--agent-sweep-angle').trim()
        const first = angle()
        await new Promise((r) => setTimeout(r, 250))
        if (angle() !== first) return ''
        const running = el.getAnimations().some((a) => a.animationName === 'agent-sweep' && a.playState === 'running' && a.effect?.getTiming().iterations === Infinity)
        return running ? '' : 'its angle stays ' + first + ' and no endless agent-sweep animation runs'
      })()`)
    try {
      await useLayout(ctx, 'sidebar')
      ctx.tabs.setAgentControlled(tab.id, true, null)
      await ctx.chrome.until(`return document.querySelector('.sidebar [data-tab-ids="${tab.id}"] [data-agent-sweep]') ? true : null`, 5000, 'the arc on the row')
      const row = await turning('.sidebar')
      assert(!row, `the arc on the row turns (${row})`)
      // Waiting for you: the arc goes, the still glow stays.
      ctx.tabs.setNeedsInput(tab.id, true)
      await ctx.chrome.until(`return document.querySelector('.sidebar [data-tab-ids="${tab.id}"] [data-agent-sweep]') ? null : true`, 5000, 'the arc gone while it waits')
      assert(await ctx.chrome.js<boolean>(`return Boolean(document.querySelector('.sidebar [data-tab-ids="${tab.id}"].tab-row--agent'))`), 'the still glow stays while it waits')
      ctx.tabs.setNeedsInput(tab.id, false)
      await useLayout(ctx, 'horizontal')
      await ctx.chrome.until(`return document.querySelector('.tabstrip [data-tab-ids="${tab.id}"] .tab__icon [data-agent-sweep]') ? true : null`, 5000, 'the arc round the strip’s favicon')
      const strip = await turning('.tabstrip')
      assert(!strip, `the arc in the strip turns (${strip})`)
      ctx.tabs.setAgentControlled(tab.id, false)
      // Only this tab's arc: another tab in the smoke window may be driven by a chat.
      await ctx.chrome.until(`return document.querySelector('[data-tab-ids="${tab.id}"] [data-agent-sweep]') ? null : true`, 5000, 'the arc gone when the work ends')
    } finally {
      if (ctx.tabs.find(tab.id)) {
        ctx.tabs.setNeedsInput(tab.id, false)
        ctx.tabs.setAgentControlled(tab.id, false)
        ctx.tabs.close(tab.id)
      }
      await useLayout(ctx, layout)
    }
  },
}

/** A local page at `path` (its title and text), with `body` after it (links). */
function fixture(ctx: SmokeContext, path: string, body = ''): string {
  ctx.server.route(path, (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><title>${path}</title><p>${path}</p>${body}`)
  })
  return `${ctx.server.http}${path}`
}

const selfClose: SmokeCheck = {
  name: 'a page that closes itself (a sign-in’s “you can close this window”) takes its tab with it, and everything that reads the tabs keeps working',
  async run(ctx) {
    const url = fixture(ctx, '/self-close', '<p>Signed in. You can close this window.</p>')
    const thrown: string[] = []
    const onError = (err: unknown): void => void thrown.push(err instanceof Error ? err.message : String(err))
    process.on('uncaughtException', onError)
    process.on('unhandledRejection', onError)
    try {
      const tab = ctx.tabs.create(url, { activate: false })
      await waitFor(() => ctx.tabs.find(tab.id)?.view.webContents.isLoading() === false && ctx.tabs.info(tab).url.includes('/self-close'), 8000, 'the page that closes itself')
      const before = ctx.tabs.all().length
      // What the page's own script does: window.close(), allowed on a page with one entry in its history.
      void tab.view.webContents.executeJavaScript('window.close()', true).catch(() => undefined)
      await waitFor(() => !ctx.tabs.find(tab.id), 5000, 'the tab gone with its page')
      assert(ctx.tabs.all().length === before - 1, `${ctx.tabs.all().length} tabs after the page closed itself, ${before} before`)
      // The tab list, its snapshot and the extensions' view of the tabs (on a timer) all read every tab.
      for (const t of ctx.tabs.all()) ctx.tabs.info(t)
      ctx.tabs.snapshot()
      await sleep(500)
      assert(thrown.length === 0, `errors after the page closed itself: ${thrown.slice(0, 3).join(' | ')}`)
    } finally {
      process.off('uncaughtException', onError)
      process.off('unhandledRejection', onError)
    }
  },
}

const groupLinks: SmokeCheck = {
  name: 'a link a grouped page opens joins its group; one from a tab an agent drives stays out, after the group (SH-23a)',
  async run(ctx) {
    const child = fixture(ctx, '/group-links/child')
    const url = fixture(ctx, '/group-links/opener', `<a id="one" href="${child}?one" target="_blank">One</a><a id="two" href="${child}?two" target="_blank">Two</a>`)
    const opened = (query: string): string | undefined => ctx.tabs.all().find((t) => ctx.tabs.info(t).url.endsWith(`/group-links/child?${query}`))?.id
    const opener = ctx.tabs.create(url, { activate: false })
    const sibling = ctx.tabs.create(`${url}?sibling`, { activate: false })
    let group: string | null = null
    try {
      group = ctx.tabs.createGroup([opener.id, sibling.id], 'Smoke links').id
      await waitFor(() => !opener.view.webContents.isLoading() && opener.view.webContents.getURL() === url, 8000, 'the opener page')
      // A real click on a target=_blank link: the page's new tab goes through the window-open handler (app.ts).
      const click = (id: string): Promise<unknown> => opener.view.webContents.executeJavaScript(`document.getElementById(${JSON.stringify(id)}).click()`, true)
      await click('one')
      await waitFor(() => opened('one') !== undefined, 8000, 'the tab the link opened')
      assert(ctx.tabs.groupOf(opened('one') ?? '') === group, 'the link’s tab joins the opener’s group')
      // The same link while an agent drives the page: the agent's tab stays out, after the group's block.
      ctx.tabs.setAgentControlled(opener.id, true)
      await click('two')
      await waitFor(() => opened('two') !== undefined, 8000, 'the tab the agent’s page opened')
      const agents = opened('two') ?? ''
      assert(ctx.tabs.groupOf(agents) === null, 'a tab opened from a tab an agent drives joined its group')
      const ids = ctx.tabs.all().map((t) => t.id)
      const block = ids.flatMap((id, i) => (ctx.tabs.groupOf(id) === group ? [i] : []))
      const [first, last] = [Math.min(...block), Math.max(...block)]
      assert(last - first + 1 === block.length, `the group is no longer one block: ${JSON.stringify(block)}`)
      assert(ids.indexOf(agents) === last + 1, 'the agent’s tab goes right after the group')
    } finally {
      ctx.tabs.setAgentControlled(opener.id, false)
      const leftover = ctx.tabs.all().filter((t) => ctx.tabs.info(t).url.includes('/group-links/')).map((t) => t.id)
      for (const id of leftover) if (ctx.tabs.find(id) && ctx.tabs.all().length > 1) ctx.tabs.close(id)
      if (group && ctx.tabs.groups().some((g) => g.id === group)) ctx.tabs.ungroup(group)
    }
  },
}

const closeByAge: SmokeCheck = {
  name: 'tabs nobody used for a day close by themselves: normal windows only, not in view, grouped or kept active; Undo brings them back as used (SH-70, SH-71)',
  async run(ctx) {
    const app = core()
    assert(app, 'the app')
    const keepSites = ctx.settings.get().tabSleepExceptions
    const id = app.windows.open('normal', { url: fixture(ctx, '/unused/front') })
    try {
      await waitFor(() => Boolean(app.windows.get(id)), 8000, 'the window for closing by age')
      const win = app.windows.get(id)!
      await waitFor(() => !win.chrome.isLoading() && win.tabs.all().length === 1, 10_000, 'its chrome and first tab')
      const urlOf = (tabId: string): string => {
        const t = win.tabs.find(tabId)
        return t ? win.tabs.info(t).url : ''
      }
      const front = win.tabs.all()[0]!
      const loose = win.tabs.create(fixture(ctx, '/unused/loose'), { activate: false })
      const grouped = win.tabs.create(fixture(ctx, '/unused/grouped'), { activate: false })
      win.tabs.createGroup([grouped.id], 'Smoke unused')
      await waitFor(() => [loose.id, grouped.id].every((t) => urlOf(t).includes('/unused/') && win.tabs.find(t)?.view.webContents.isLoading() === false), 8000, 'the pages to load')
      // Every tab last used two days ago.
      for (const t of win.tabs.all()) t.lastActiveAt = Date.now() - 2 * DAY
      assert((await closeUnusedTabs({ ...win, kind: 'private' }, 'day')) === 0, 'a private window’s tabs closed by age')
      assert((await closeUnusedTabs(win, 'never')) === 0, 'tabs closed by age with the setting at never')
      // SS-07b: a site you keep active stays.
      ctx.settings.update({ tabSleepExceptions: ['127.0.0.1'] })
      assert((await closeUnusedTabs(win, 'day')) === 0, 'a site kept active closed by age')
      ctx.settings.update({ tabSleepExceptions: keepSites })
      const closed = await closeUnusedTabs(win, 'day')
      assert(closed === 1 && !win.tabs.find(loose.id), `only the loose tab closes (closed ${closed})`)
      assert(win.tabs.find(front.id) && win.tabs.find(grouped.id), 'the tab in view or the grouped one closed')
      await pressUndo(win)
      await waitFor(() => win.tabs.all().some((t) => urlOf(t.id).endsWith('/unused/loose')), 6000, 'the closed tab back after Undo')
      const back = win.tabs.all().find((t) => urlOf(t.id).endsWith('/unused/loose'))!
      assert(win.tabs.isAsleep(back.id), 'Undo brings the tab back asleep')
      // SH-71: Undo counts as using it, so the next check leaves it.
      assert(Date.now() - back.lastActiveAt < 60_000, 'the tab Undo brought back kept its old age')
      assert((await closeUnusedTabs(win, 'day')) === 0, 'the tab Undo brought back closed again at the next check')
    } finally {
      ctx.settings.update({ tabSleepExceptions: keepSites })
      app.windows.closeNow(id)
    }
  },
}

/** Switches the layout and waits for the chrome to draw it. */
async function useLayout(ctx: SmokeContext, layout: 'sidebar' | 'horizontal'): Promise<void> {
  if (ctx.settings.get().layout === layout) return
  ctx.settings.update({ layout })
  await ctx.chrome.until(`return document.querySelector('.app--${layout}') ? true : null`, 5000, `the ${layout} layout`)
  await sleep(300)
}

/** Right-clicks a tab's row or strip tab in this chrome, as a person would; the answered popup picks the item. */
async function rightClick(doc: Chrome, selector: string): Promise<void> {
  await doc.until(`return document.querySelector(${JSON.stringify(selector)}) ? true : null`, 6000, selector)
  await doc.js(`const el = document.querySelector(${JSON.stringify(selector)}); const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 8, clientY: r.top + 8 }))`)
}

/** A new normal window on a local page, its chrome loaded. */
async function openWindow(ctx: SmokeContext, path: string): Promise<{ id: number; win: WindowContext }> {
  const app = core()
  assert(app, 'the app')
  const id = app.windows.open('normal', { url: fixture(ctx, path) })
  await waitFor(() => Boolean(app.windows.get(id)), 8000, `the window for ${path}`)
  const win = app.windows.get(id)!
  await waitFor(() => !win.chrome.isLoading() && win.tabs.all().length === 1, 10_000, 'its chrome and first tab')
  return { id, win }
}

const keepOpen: SmokeCheck = {
  name: 'Keep open from the tab menu marks the tab in the sidebar and the strip, and closing by age and Clear leave it; the Tabs menu command toggles it (SH-72)',
  async run(ctx) {
    const app = core()
    assert(app, 'the app')
    const layout = ctx.settings.get().layout
    await useLayout(ctx, 'sidebar')
    const { id, win } = await openWindow(ctx, '/keep/front')
    const doc = new Chrome(win.chrome)
    const picked: string[][] = []
    try {
      const kept = win.tabs.create(fixture(ctx, '/keep/kept'), { activate: false })
      const loose = win.tabs.create(fixture(ctx, '/keep/loose'), { activate: false })
      await waitFor(() => [kept, loose].every((t) => win.tabs.find(t.id)?.view.webContents.isLoading() === false), 8000, 'the pages to load')
      // The real tab menu: its Keep Open item, picked from the popup the row's right-click opens.
      answerPopupMenus((items) => {
        picked.push(items.map((i) => i.id))
        return items.some((i) => i.id === 'keep') ? 'keep' : items.some((i) => i.id === 'unkeep') ? 'unkeep' : null
      })
      await rightClick(doc, `.sidebar [data-tab-ids="${kept.id}"]`)
      await waitFor(() => win.tabs.find(kept.id)?.kept === true, 5000, 'the tab kept from the sidebar’s tab menu')
      assert(picked.at(-1)?.includes('keep'), `the tab menu offers Keep Open (${JSON.stringify(picked.at(-1))})`)
      await doc.until(`return document.querySelector('.sidebar [data-tab-ids="${kept.id}"] [data-row-mark="kept"]') ? true : null`, 5000, 'the kept mark in the row')
      const label = await doc.js<string>(`return document.querySelector('.sidebar [data-tab-ids="${kept.id}"] [data-row-mark="kept"]').getAttribute('aria-label')`)
      assert(label === mainT('tabs.kept.tip'), `the mark says what it means (${label})`)
      assert(win.tabs.info(kept).pinned === false && win.tabs.all()[1]?.id === kept.id, 'Keep open moved the tab or pinned it')
      // Closing by age: both tabs two days unused; only the loose one goes.
      for (const t of [kept, loose]) t.lastActiveAt = Date.now() - 2 * DAY
      const closed = await closeUnusedTabs(win, 'day')
      assert(closed === 1 && !win.tabs.find(loose.id) && win.tabs.find(kept.id), `closing by age left the kept tab only (closed ${closed})`)
      // The sidebar's Clear leaves it too.
      win.tabs.create(fixture(ctx, '/keep/other'), { activate: false })
      await doc.until(`return document.querySelector('.sidebar .tabs-section .side-clear') ? true : null`, 6000, 'Clear in Your tabs')
      await doc.js(`document.querySelector('.sidebar .tabs-section .side-clear').click()`)
      await waitFor(() => win.tabs.all().length === 1, 5000, 'Clear to close the other tabs')
      assert(win.tabs.all()[0]?.id === kept.id, 'Clear closed the kept tab')
      // The Tabs menu's Keep Tab Open: a checkbox for the tab in front.
      win.tabs.activate(kept.id)
      assert(commands.available(win)['keep-tab']?.checked === true, 'the Tabs menu item is ticked for a kept tab')
      await commands.run('keep-tab', win)
      assert(win.tabs.find(kept.id)?.kept === false && commands.available(win)['keep-tab']?.checked === false, 'the Tabs menu command let the tab go')
      await commands.run('keep-tab', win)
      assert(win.tabs.find(kept.id)?.kept === true, 'the Tabs menu command kept the tab again')
      // The strip shows the mark too, and its tab menu lets it go.
      win.tabs.create(fixture(ctx, '/keep/strip'), { activate: true })
      await useLayout(ctx, 'horizontal')
      await doc.until(`return document.querySelector('.tabstrip [data-tab-ids="${kept.id}"] [data-row-mark="kept"]') ? true : null`, 5000, 'the kept mark in the strip')
      await rightClick(doc, `.tabstrip [data-tab-ids="${kept.id}"]`)
      await waitFor(() => win.tabs.find(kept.id)?.kept === false, 5000, 'the tab let go from the strip’s tab menu')
      assert(picked.at(-1)?.includes('unkeep'), 'the strip’s tab menu offers Don’t Keep Open')
      await doc.until(`return document.querySelector('.tabstrip [data-tab-ids="${kept.id}"] [data-row-mark]') ? null : true`, 5000, 'the mark gone from the strip')
    } finally {
      answerPopupMenus(null)
      await useLayout(ctx, layout)
      app.windows.closeNow(id)
    }
  },
}

const closingSoon: SmokeCheck = {
  name: 'a tab in its last stretch shows the hourglass, says when it closes, and its card’s Keep open keeps it; never with the setting at never (SH-73)',
  async run(ctx) {
    const app = core()
    assert(app, 'the app')
    const layout = ctx.settings.get().layout
    const choice = ctx.settings.get().autoCloseTabs
    await useLayout(ctx, 'sidebar')
    ctx.settings.update({ autoCloseTabs: 'week' })
    const { id, win } = await openWindow(ctx, '/soon/front')
    const doc = new Chrome(win.chrome)
    try {
      const old = win.tabs.create(fixture(ctx, '/soon/old'), { activate: false })
      const fresh = win.tabs.create(fixture(ctx, '/soon/fresh'), { activate: false })
      await waitFor(() => [old, fresh].every((t) => win.tabs.find(t.id)?.view.webContents.isLoading() === false), 8000, 'the pages to load')
      // Six days unused of a week: it closes in a day, inside the last 42 hours.
      old.lastActiveAt = Date.now() - 6 * DAY
      win.tabs.refresh()
      const at = win.tabs.info(old).closesAt
      assert(at !== null && Math.abs(at - (old.lastActiveAt + 7 * DAY)) < 1000, `closesAt is its last use plus a week (${at})`)
      assert(win.tabs.info(fresh).closesAt !== null, 'a loose tab has no closing time')
      assert(win.tabs.info(win.tabs.all()[0]!).closesAt === null, 'the tab in view has a closing time')
      const row = `.sidebar [data-tab-ids="${old.id}"]`
      await doc.until(`return document.querySelector('${row}.tab-row--closing [data-row-mark="closing"]') ? true : null`, 5000, 'the hourglass on the old tab')
      const words = mainT('tabs.closingSoon.tab', { when: mainT('tabs.closesIn.days', { count: 1 }) })
      const label = await doc.js<string>(`return document.querySelector('${row} [data-row-mark="closing"]').getAttribute('aria-label')`)
      assert(label === words, `the mark says when (${label})`)
      assert(!(await doc.js<boolean>(`return Boolean(document.querySelector('.sidebar [data-tab-ids="${fresh.id}"] [data-row-mark]'))`)), 'a tab used just now shows the hourglass')
      // Its tooltip, drawn in the overlay.
      await doc.js(`document.querySelector('${row} [data-row-mark="closing"]').dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }))`)
      await waitFor(() => win.overlay.openSurfaces().some((s) => s.surface === 'tooltip'), 5000, 'the hourglass’s tooltip')
      await doc.js(`document.querySelector('${row} [data-row-mark="closing"]').dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }))`)
      // The hover card says it too, and its Keep open keeps the tab.
      await doc.js(`document.querySelector('${row}').dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))`)
      await drawn(win, '.tab-card .tab-card__keep-action')
      const card = new Chrome(win.overlay.tierWebContents('interactive')!)
      const text = await card.js<string>(`return document.querySelector('.tab-card .tab-card__keep-text').textContent`)
      assert(text === words, `the card says when (${text})`)
      await card.js(`document.querySelector('.tab-card .tab-card__keep-action').click()`)
      await waitFor(() => win.tabs.find(old.id)?.kept === true, 5000, 'the card’s Keep open to keep the tab')
      assert(win.tabs.info(old).closesAt === null, 'a kept tab still has a closing time')
      await doc.until(`return document.querySelector('${row} [data-row-mark="kept"]') ? true : null`, 5000, 'the anchor instead of the hourglass')
      // With the setting at never nothing shows, and nothing has a time.
      win.tabs.setKept(old.id, false)
      await doc.until(`return document.querySelector('${row} [data-row-mark="closing"]') ? true : null`, 5000, 'the hourglass back')
      ctx.settings.update({ autoCloseTabs: 'never' })
      await doc.until(`return document.querySelector('.sidebar [data-row-mark="closing"]') ? null : true`, 5000, 'no hourglass with the setting at never')
      assert(win.tabs.all().every((t) => win.tabs.info(t).closesAt === null), 'a tab has a closing time with the setting at never')
    } finally {
      win.overlay.closeAll((s) => s === 'tab-hover-card' || s === 'tooltip')
      ctx.settings.update({ autoCloseTabs: choice })
      await useLayout(ctx, layout)
      app.windows.closeNow(id)
    }
  },
}

export const checks: SmokeCheck[] = [groups, selection, split, tidy, tidyUp, workingGlow, selfClose, groupLinks, closeByAge, keepOpen, closingSoon]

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

/** Pages for the keep tour: one you keep open, one in its last stretch, and two you use. */
const KEEP_PAGES: ReadonlyArray<readonly [path: string, title: string]> = [
  ['handbook', 'Team handbook · Docs'],
  ['forecast', 'Weekend forecast · Weather'],
  ['recipe', 'Shakshuka for two · Recipes'],
  ['tickets', 'Concert tickets, March · Events'],
]

/**
 * The keep tour (SH-72, SH-73) for the feature overview: a sidebar with a tab
 * kept open (the anchor) and one in its last stretch (the hourglass, dimmed),
 * its hover card saying when it closes with Keep open; then the Settings rows
 * for the automatic clean-up of tabs and chats.
 */
const keepTour: ShotSpec = {
  name: 'tabs-keep-tour',
  async run(ctx) {
    for (const [path, title] of KEEP_PAGES) {
      ctx.server.route(`/keep-tour/${path}`, (_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(`<!doctype html><title>${title}</title><h1>${title}</h1>`)
      })
    }
    const layout = ctx.settings.get().layout
    const choice = ctx.settings.get().autoCloseTabs
    await useLayout(ctx, 'sidebar')
    ctx.settings.update({ autoCloseTabs: 'week' })
    // What earlier checks left open folds into one collapsed group, so the shots show the tour's tabs.
    const before = ctx.tabs.all().filter((t) => !t.pinned && ctx.tabs.groupOf(t.id) === null).map((t) => t.id)
    let earlier: string | null = null
    if (before.length > 0) {
      earlier = ctx.tabs.createGroup(before, 'Earlier').id
      ctx.tabs.updateGroup(earlier, { collapsed: true, color: 'graphite' })
    }
    const opened = KEEP_PAGES.map(([path]) => ctx.tabs.create(`${ctx.server.http}/keep-tour/${path}`, { activate: false }).id)
    const win = firstWindow(ctx)
    let settingsTab: string | null = null
    try {
      await waitFor(() => opened.every((id) => ctx.tabs.find(id)?.view.webContents.isLoading() === false), 8000, 'the keep tour pages')
      const [handbook, forecast, recipe] = opened
      assert(handbook && forecast && recipe, 'the tour’s tabs')
      ctx.tabs.activate(forecast)
      ctx.tabs.setKept(handbook, true)
      // The recipe was last used six days ago: it closes in a day unless you use it.
      const old = ctx.tabs.get(recipe)
      old.lastActiveAt = Date.now() - 6 * DAY
      ctx.tabs.get(handbook).lastActiveAt = Date.now() - 20 * DAY
      ctx.tabs.refresh()
      const row = `.sidebar [data-tab-ids="${recipe}"]`
      await ctx.chrome.until(`return document.querySelector('${row} [data-row-mark="closing"]') && document.querySelector('.sidebar [data-tab-ids="${handbook}"] [data-row-mark="kept"]') ? true : null`, 6000, 'the anchor and the hourglass')
      await ctx.chrome.js(`document.querySelector('${row}').dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))`)
      await drawn(win, '.tab-card .tab-card__keep-action')
      await sleep(700)
      await ctx.shot('tidy-4-closing-soon')
      win.overlay.closeAll((s) => s === 'tab-hover-card')
      ctx.tabs.openInternal('atelier://settings/general?highlight=close-quiet-chats', { newTab: true })
      await waitFor(() => ctx.tabs.snapshot().tabs.some((t) => t.url.startsWith('atelier://settings/general')), 5000, 'Settings › General')
      settingsTab = ctx.tabs.snapshot().tabs.find((t) => t.url.startsWith('atelier://settings/general'))?.id ?? null
      await sleep(900)
      await ctx.shot('tidy-5-settings')
    } finally {
      win.overlay.closeAll((s) => s === 'tab-hover-card')
      if (settingsTab && ctx.tabs.find(settingsTab) && ctx.tabs.all().length > 1) ctx.tabs.close(settingsTab)
      const leftover = ctx.tabs.all().filter((t) => ctx.tabs.info(t).url.includes('/keep-tour/')).map((t) => t.id)
      for (const id of leftover) if (ctx.tabs.find(id) && ctx.tabs.all().length > 1) ctx.tabs.close(id)
      if (earlier && ctx.tabs.groups().some((g) => g.id === earlier)) ctx.tabs.ungroup(earlier)
      ctx.settings.update({ autoCloseTabs: choice })
      await useLayout(ctx, layout)
    }
  },
}

/**
 * DS-26a for the feature overview: a tab a companion works in, its glow
 * circling, as frames a moment apart in the sidebar (glow-side-*) and the
 * strip (glow-strip-*), so the movement can be seen.
 */
const workingGlowShots: ShotSpec = {
  name: 'tabs-working-glow',
  async run(ctx) {
    const layout = ctx.settings.get().layout
    ctx.server.route('/glow/report', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<!doctype html><title>Quarterly sales report</title><h1>Quarterly sales report</h1><p>Figures for the last three months.</p>')
    })
    const chat = ctx.host.start('Pull the figures from the quarterly report')
    await waitFor(() => !ctx.host.isRunning(chat), 10_000, 'the chat to settle')
    const tab = ctx.tabs.create(`${ctx.server.http}/glow/report`, { activate: false })
    const frames = async (prefix: string, count: number): Promise<void> => {
      for (let i = 0; i < count; i++) {
        await ctx.shot(`${prefix}-${String(i).padStart(2, '0')}`)
        await sleep(90)
      }
    }
    try {
      await useLayout(ctx, 'sidebar')
      ctx.tabs.setAgentControlled(tab.id, true, chat)
      await ctx.chrome.until(`return document.querySelector('.sidebar [data-tab-ids="${tab.id}"] [data-agent-sweep]') ? true : null`, 5000, 'the arc on the row')
      await sleep(400)
      await frames('glow-side', 10)
      await useLayout(ctx, 'horizontal')
      await ctx.chrome.until(`return document.querySelector('.tabstrip [data-tab-ids="${tab.id}"] [data-agent-sweep]') ? true : null`, 5000, 'the arc in the strip')
      await sleep(400)
      await frames('glow-strip', 6)
    } finally {
      if (ctx.tabs.find(tab.id)) {
        ctx.tabs.setAgentControlled(tab.id, false)
        ctx.tabs.close(tab.id)
      }
      ctx.chats.remove([chat])
      await useLayout(ctx, layout)
    }
  },
}

export const shots: ShotSpec[] = [groupColours, splitMenu, tidyTour, keepTour, workingGlowShots]
