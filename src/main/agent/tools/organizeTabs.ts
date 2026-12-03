/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { z } from 'zod'
import { GROUP_COLORS, GROUP_NAME_MAX, type TabGroup } from '@shared/tabs'
import type { AutoGroupResult, TidyResult } from '@shared/services/tabs'
import type { AppContext, WindowContext } from '../../features/types'
import { chatIdOf } from '../../tabState'
import { untrusted } from '../untrusted'
import { CLIENT_TOOL_RESULT_MAX, clientTool, registerClientTool, type ClientToolResult } from './registry'

// organize_tabs (CH-51): the companion sees the tabs and groups of the window
// its chat belongs to and arranges them as you would in the sidebar: make a
// group, add or take out tabs, rename, recolour, fold, end a group, Group tabs
// (DC-18) and Tidy tabs (SH-69). Grouping never closes anything; Tidy closes
// duplicates only, never a tab you keep open (SH-72), and both automatic runs
// show their toast with Undo.

export const ORGANIZE_TABS = 'organize_tabs'

const ACTIONS = ['list', 'group', 'remove_from_group', 'update_group', 'ungroup', 'group_automatically', 'tidy'] as const
type Action = (typeof ACTIONS)[number]

/** At most this many tabs are listed or moved in one call. */
export const ORGANIZE_TABS_MAX = 200
/** A listed title and address are cut to these lengths, and the whole list stays under the result cap with room for its block. */
const LIST_TITLE_MAX = 160
const LIST_URL_MAX = 400
const LIST_BODY_MAX = CLIENT_TOOL_RESULT_MAX - 600

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

const TAB_ID = /^t\d{1,12}$/

const inputSchema = z
  .object({
    action: z.enum(ACTIONS),
    tab_ids: z.array(z.string().regex(TAB_ID)).min(1).max(ORGANIZE_TABS_MAX).optional(),
    group_id: z.string().min(1).max(128).optional(),
    name: z.string().trim().max(GROUP_NAME_MAX).optional(),
    color: z.enum(GROUP_COLORS).optional(),
    collapsed: z.boolean().optional(),
  })
  .strict()
export type OrganizeTabsInput = z.infer<typeof inputSchema>

export interface OrganizeTabsDeps {
  /** The window a chat arranges (organizeTarget), or null when there is none it may touch. */
  window(chatId: string, isPrivate: boolean): WindowContext | null
  autoGroup(win: WindowContext, only?: readonly string[]): Promise<AutoGroupResult>
  tidy(win: WindowContext): Promise<TidyResult>
  now?(): number
}

/**
 * The window a chat's organize_tabs works in: the one holding the chat's own
 * tab or its page, else the front window, else any normal one. A private
 * window only for a private chat (every chat made in one is private, CH-30),
 * so a normal chat never sees what is open there.
 */
export function organizeTarget(app: Pick<AppContext, 'windows' | 'tabsRegistry'>, chatId: string, isPrivate: boolean): WindowContext | null {
  const owned = app.tabsRegistry.all().find((t) => t.agentChatId === chatId || chatIdOf(t.internalUrl) === chatId)
  const ownedWin = owned ? app.windows.get(app.tabsRegistry.windowOf(owned.id) ?? -1) : undefined
  const allowed = (w: WindowContext | null | undefined): w is WindowContext => !!w && !w.window.isDestroyed() && (w.kind === 'normal' || (w.kind === 'private' && isPrivate))
  return [ownedWin, app.windows.focused(), ...app.windows.all()].find(allowed) ?? null
}

const ok = (value: unknown): ClientToolResult => ({ content: JSON.stringify(value) })
const fail = (message: string): ClientToolResult => ({ content: message, isError: true })

function groupView(g: TabGroup, count: number): Record<string, unknown> {
  return { group_id: g.id, name: g.name, color: g.color, collapsed: g.collapsed, tabs: count }
}

/** Runs one call against the window; pure apart from the window it is given, for tests. */
export async function organizeTabs(input: OrganizeTabsInput, win: WindowContext, deps: Pick<OrganizeTabsDeps, 'autoGroup' | 'tidy' | 'now'>): Promise<ClientToolResult> {
  const { tabs } = win
  const now = deps.now?.() ?? Date.now()
  const ids = input.tab_ids ?? []
  const unknown = ids.filter((id) => !tabs.find(id))
  if (unknown.length > 0) return fail(`These tabs aren’t in the window: ${unknown.join(', ')}. Call organize_tabs with action "list" for the current tab ids.`)
  const group = (id: string | undefined): TabGroup | undefined => (id ? tabs.groups().find((g) => g.id === id) : undefined)
  const needs = (what: string): ClientToolResult => fail(`The "${input.action}" action needs ${what}.`)
  const count = (id: string): number => tabs.all().filter((t) => tabs.groupOf(t.id) === id).length

  switch (input.action as Action) {
    case 'list': {
      const all = tabs.all().slice(0, ORGANIZE_TABS_MAX)
      const active = tabs.activeId()
      const split = tabs.split()
      const inView = new Set([active, split?.primaryId, split?.secondaryId])
      const list = all.map((t) => {
        const info = tabs.info(t)
        // Web pages only: an atelier:// page or a blank tab has no host ("atelier://history" would parse as one).
        let host = ''
        try {
          if (/^https?:/i.test(info.url)) host = new URL(info.url).hostname
        } catch {
          host = ''
        }
        return {
          tab_id: t.id,
          title: clip(info.title, LIST_TITLE_MAX),
          host,
          url: clip(info.url, LIST_URL_MAX),
          pinned: t.pinned,
          // SH-72: the user keeps this tab open; nothing closes it but the user.
          kept: t.kept,
          group_id: tabs.groupOf(t.id),
          active: t.id === active,
          // SH-71: the tab in view (a split side too) is in use now.
          minutes_since_used: inView.has(t.id) ? 0 : Math.max(0, Math.round((now - t.lastActiveAt) / 60_000)),
        }
      })
      // CH-53: the list fits whole, so the block's closing tag is never cut; tabs that don't fit are counted.
      const groups = tabs.groups().map((g) => groupView(g, count(g.id)))
      const bodyOf = (shown: typeof list): string => JSON.stringify({ window: win.kind, groups, tabs: shown, more_tabs: tabs.all().length - shown.length })
      let shown = list
      while (shown.length > 0 && bodyOf(shown).length > LIST_BODY_MAX) shown = shown.slice(0, -1)
      return { content: untrusted('the tab titles and addresses in this window', bodyOf(shown)) }
    }
    case 'group': {
      if (ids.length === 0) return needs('tab_ids')
      if (input.group_id) {
        const existing = group(input.group_id)
        if (!existing) return fail(`There’s no group ${input.group_id} in this window.`)
        tabs.addToGroup(existing.id, ids)
        const patched = input.name !== undefined || input.color !== undefined ? tabs.updateGroup(existing.id, { ...(input.name !== undefined ? { name: input.name } : {}), ...(input.color ? { color: input.color } : {}) }) : existing
        return ok({ grouped: ids.length, group: groupView(patched, count(patched.id)) })
      }
      let made: TabGroup
      try {
        made = tabs.createGroup(ids, input.name)
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err))
      }
      if (input.color) made = tabs.updateGroup(made.id, { color: input.color })
      return ok({ grouped: count(made.id), group: groupView(made, count(made.id)), note: 'Pinned tabs never join a group.' })
    }
    case 'remove_from_group': {
      if (ids.length === 0) return needs('tab_ids')
      tabs.removeFromGroup(ids)
      return ok({ removed: ids.length })
    }
    case 'update_group': {
      const existing = group(input.group_id)
      if (!existing) return input.group_id ? fail(`There’s no group ${input.group_id} in this window.`) : needs('group_id')
      if (input.name === undefined && input.color === undefined && input.collapsed === undefined) return needs('a name, a color or collapsed')
      const patched = tabs.updateGroup(existing.id, { ...(input.name !== undefined ? { name: input.name } : {}), ...(input.color ? { color: input.color } : {}), ...(input.collapsed !== undefined ? { collapsed: input.collapsed } : {}) })
      return ok({ group: groupView(patched, count(patched.id)) })
    }
    case 'ungroup': {
      const existing = group(input.group_id)
      if (!existing) return input.group_id ? fail(`There’s no group ${input.group_id} in this window.`) : needs('group_id')
      tabs.ungroup(existing.id)
      return ok({ ungrouped: existing.id, note: 'The tabs stay open, outside any group.' })
    }
    case 'group_automatically': {
      const done = await deps.autoGroup(win, ids.length > 0 ? ids : undefined)
      return ok({ tabs: done.tabs, groups: done.groups, note: done.tabs > 0 ? 'The user sees what changed in a message with Undo.' : 'Nothing to group: no two loose tabs share a site or topic.' })
    }
    case 'tidy': {
      const done = await deps.tidy(win)
      return ok({ closed_duplicates: done.closed, grouped: done.grouped, groups: done.groups, folded_groups: done.folded, note: 'The user sees what changed in a message with one Undo for all of it.' })
    }
  }
}

const DESCRIPTION = [
  'See and arrange the tabs and tab groups in the user’s browser window.',
  'Actions: "list" (tabs with ids, titles, hosts, groups and minutes since used, and the groups); "group" (tab_ids into a new group with an optional name and color, or into group_id); "remove_from_group" (tab_ids); "update_group" (group_id with name, color or collapsed to fold or open it); "ungroup" (group_id: ends the group, its tabs stay open); "group_automatically" (loose tabs by site or topic, or only tab_ids); "tidy" (closes duplicate tabs, groups loose tabs and folds groups unused for an hour).',
  'Grouping never closes a tab. Only "tidy" closes tabs, and only duplicates; use it when the user asked to clean up. The automatic runs tell the user what changed, with Undo.',
  'Tabs listed with "kept": true are ones the user chose to keep open: nothing here closes them, not even as a duplicate.',
  `Group colors: ${GROUP_COLORS.join(', ')}. Pinned tabs never join a group. Tab ids are the same as the browser tools' (t12).`,
].join(' ')

/** Registers organize_tabs (from the tabs feature); a second call is a no-op. */
export function registerOrganizeTabs(deps: OrganizeTabsDeps): void {
  if (clientTool(ORGANIZE_TABS)) return
  registerClientTool<OrganizeTabsInput>({
    name: ORGANIZE_TABS,
    group: 'tabs',
    description: DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: [...ACTIONS] },
        tab_ids: { type: 'array', items: { type: 'string' }, maxItems: ORGANIZE_TABS_MAX, description: 'Tab ids such as "t12", from "list".' },
        group_id: { type: 'string', description: 'A group id from "list".' },
        name: { type: 'string', maxLength: GROUP_NAME_MAX, description: 'A short group name, such as "Trip to Lisbon".' },
        color: { type: 'string', enum: [...GROUP_COLORS] },
        collapsed: { type: 'boolean', description: 'true folds the group away, false opens it.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    parse: inputSchema,
    // A chat that can use the browser; routines and other background runs never rearrange your window.
    enabled: (setup) => setup.browser && !setup.routine,
    run: async (input, ctx) => {
      const win = deps.window(ctx.chatId, ctx.isPrivate)
      if (!win) return fail('There’s no browser window open that this chat can arrange.')
      return organizeTabs(input, win, deps)
    },
  })
}
