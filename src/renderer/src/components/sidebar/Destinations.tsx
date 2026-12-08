/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useRef, type ButtonHTMLAttributes, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactElement } from 'react'
import type { SidebarOptions } from '@shared/ipc'
import type { Routine } from '@shared/services'
import { DESTINATIONS, destinationOrder, moveDestination, type Destination, type DestinationSlot } from '@shared/url'
import { AudioLines, CalendarClock, Ellipsis, MessagesSquare, Plug, SlidersHorizontal, WandSparkles, type LucideIcon } from 'lucide-react'
import { atelier, call, errorText } from '../../api'
import { useLanguageVersion } from '../../i18n/useT'
import { BookOpen, FolderOpen, LayoutGrid, Package } from 'lucide-react'
import { currentLocale, t, type MessageKey } from '@shared/i18n/core'
import { StatusDot, cx, formatDuration, menuSeparator, showContextMenu, showPopoverMenu, toast, useNow, useReducedMotion, type MenuItemSpec, type PopoverItem } from '../../ui'
import { currentDrag, useDragSource, useDropZone } from './dnd'
import { CompanionAvatarById } from './CompanionAvatar'
import { nextRoutineRun } from './logic/order'
import { routinesCard } from './cardContent'
import { ROUTINES_DWELL_MS, closeCard, hoverRow, leaveRow } from './hoverCard'
import { routineUrl } from '@shared/url'
import { RoutineRunningDot } from '../RoutineRunningDot'
import { useMeetingLive } from '../../meetings/status'
import { ConnectorsBadge } from '../../connectors/SidebarBadge'

// The sidebar's destination rows. Each opens its atelier:// page on the
// window-level destination surface (DS-99), never as a tab; clicking the
// active one again takes it back to its root view. They activate on
// pointer-down so they feel instant. Status is only ever a dot or a faint
// countdown, never a number. SH-07b: the rows, the overflow row among them,
// stand in the person's order: drag one, press Alt+↑/↓ on it, or use Move
// Up/Down in its menu.

/** A row's label is read when it is shown, so it follows the app language. */
const info = (key: MessageKey, icon: LucideIcon): { readonly label: string; icon: LucideIcon } => ({
  get label() {
    return t(key)
  },
  icon,
})

export const DESTINATION_INFO: Record<Destination, { readonly label: string; icon: LucideIcon }> = {
  chats: info('tabs.destination.chats', MessagesSquare),
  routines: info('tabs.destination.routines', CalendarClock),
  connectors: info('tabs.destination.connectors', Plug),
  skills: info('tabs.destination.skills', WandSparkles),
  // The meetings page, with its live dot.
  meetings: info('meetings.destination', AudioLines),
  // SH-07
  workspace: info('workspace.title', LayoutGrid),
  // SH-07
  guides: info('firstRun.guides.title', BookOpen),
  // Library › Files, in the overflow by default.
  files: info('files.page.title', FolderOpen),
  // AP-02: the packs you added (atelier://packs), in the overflow by default.
  packs: info('packs.page.title', Package),
}

// SH-07: a dot, never a count, while a recording runs
function MeetingsBadge(): ReactElement | null {
  const live = useMeetingLive()
  return live ? <StatusDot status="error" size={6} label={t('meetings.destination.recording')} pulse={false} /> : null
}

/** A chat that arrived in the background: its companion's face drops into the All chats icon. */
export interface Arrival {
  companionId: string
  /** Changes for every arrival, so the sequence plays again. */
  key: number
}

interface DestinationsProps {
  options: SidebarOptions
  /** ST-71: destinations gone with their feature (AI's, with AI off): no row, and not in More either. */
  off?: ReadonlySet<Destination>
  /** ST-77: destinations whose feature is off but stays findable (Meetings): in More, marked off; the page turns it on. */
  offered?: ReadonlySet<Destination>
  /** The destination the active tab shows, if any. */
  current: Destination | null
  activeTabId: string | null
  unread: number
  needsInput: number
  routines: Routine[]
  /** A routine result arrived that you haven't opened. */
  routineUnread: boolean
  arrival: Arrival | null
  focusId: string | null
  onOpenOptions(): void
  /** Remounts the page, clearing its search (a click on the active destination). */
  onReset(tabId: string): void
}

function RoutineCountdown({ routines }: { routines: Routine[] }): ReactElement | null {
  const now = useNow()
  const next = nextRoutineRun(routines)
  if (next === null) return null
  const label = next <= now ? t('tabs.destination.due') : t('tabs.destination.in', { time: formatDuration(next - now, 'short') })
  return (
    <span className="side-row__time side-row__time--rest" title={t('tabs.destination.nextRoutine', { when: new Date(next).toLocaleString(currentLocale(), { weekday: 'short', hour: 'numeric', minute: '2-digit' }) })}>
      {label}
    </span>
  )
}

/**
 * The All chats icon. On an arrival the icon shrinks away, the arriving
 * companion's mini face drops in with a small squash and settles, holds, and
 * the icon springs back. Reduce Motion skips the whole sequence.
 */
function ChatsIcon({ arrival }: { arrival: Arrival | null }): ReactElement {
  const reduced = useReducedMotion()
  const playing = arrival !== null && !reduced
  return (
    <span className={cx('side-row__icon dest-row__icon', playing && 'dest-row__icon--arrival')} key={playing ? arrival.key : 'rest'}>
      <MessagesSquare size={16} aria-hidden className="dest-row__glyph" />
      {playing && (
        <span className="dest-row__arrival" aria-hidden>
          <CompanionAvatarById id={arrival.companionId} size={16} label="" mood="happy" mark={null} />
        </span>
      )}
    </span>
  )
}

/** The Move Up/Down entries of a top row's menu (SH-07b). */
function moveItems(at: number, count: number): MenuItemSpec[] {
  if (count < 2) return []
  return [menuSeparator(), { id: 'move-up', label: t('tabs.destination.moveUp'), enabled: at > 0 }, { id: 'move-down', label: t('tabs.destination.moveDown'), enabled: at < count - 1 }]
}

interface SlotButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  slot: DestinationSlot
  /** More than one row, so it can move. */
  movable: boolean
  /** A dragged row would land here: the rows part. */
  gapBefore: boolean
  dragging: boolean
  onMove(step: -1 | 1): void
}

/** SH-07b: a top row you can drag within the block, or move with Alt+↑/↓. */
function SlotButton({ slot, movable, gapBefore, dragging, onMove, className, onKeyDown, onDragStart, ...rest }: SlotButtonProps): ReactElement {
  const drag = useDragSource({ kind: 'destination', id: slot }, movable, true)
  return (
    <button
      {...rest}
      {...drag}
      onDragStart={(e) => {
        drag.onDragStart(e)
        if (!e.defaultPrevented) onDragStart?.(e)
      }}
      type="button"
      data-sidebar-row
      data-drop-row
      data-drop-id={slot}
      aria-keyshortcuts={movable ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
      className={cx(className, gapBefore && 'side-row--gap-before', dragging && 'side-row--dragging')}
      onKeyDown={(e: KeyboardEvent<HTMLButtonElement>) => {
        if (movable && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          // Before the sidebar's own arrow keys, which would move the focus instead.
          e.preventDefault()
          e.stopPropagation()
          onMove(e.key === 'ArrowUp' ? -1 : 1)
          return
        }
        onKeyDown?.(e)
      }}
    />
  )
}

function saveOrder(order: DestinationSlot[]): void {
  atelier.settings.set({ sidebar: { order } }).catch((err: unknown) => toast.show({ message: t('tabs.sidebarOptions.couldnTSave', { value: errorText(err) }), tone: 'error' }))
}

export function Destinations({ options, off, offered, current, activeTabId, unread, needsInput, routines, routineUnread, arrival, focusId, onOpenOptions, onReset }: DestinationsProps): ReactElement {
  useLanguageVersion() // relabels the rows when the app language changes
  const available = off ? DESTINATIONS.filter((d) => !off.has(d)) : DESTINATIONS
  const shown = available.filter((d) => options.destinations[d] && !offered?.has(d))
  const hidden = available.filter((d) => !shown.includes(d))
  // SH-07b: the rows on screen, More among them, in your order.
  const order = destinationOrder(options.order)
  const rows = order.filter((slot) => slot === 'more' || shown.includes(slot))
  const movable = rows.length > 1
  const move = (slot: DestinationSlot, index: number): void => {
    const next = moveDestination(order, rows, slot, index)
    if (next.join() !== order.join()) saveOrder(next)
  }
  const step = (slot: DestinationSlot, by: -1 | 1): void => {
    const at = rows.indexOf(slot) + by
    if (at >= 0 && at < rows.length) move(slot, at)
  }
  const drop = useDropZone('destinations', (entry, index) => move(entry.id as DestinationSlot, index))
  const dragged = currentDrag()
  const dragId = dragged?.kind === 'destination' ? dragged.id : null
  const menuMove = (slot: DestinationSlot, id: string | null): boolean => {
    if (id !== 'move-up' && id !== 'move-down') return false
    step(slot, id === 'move-up' ? -1 : 1)
    return true
  }
  // A press already opened it; the click that follows must not open it twice.
  const pressed = useRef<string | null>(null)

  const open = (dest: Destination): void => {
    if (current === dest && activeTabId) onReset(activeTabId)
    void call('pages', 'open', `atelier://${dest}`)
  }

  // DS-89: an in-window dropdown 4 px under the row: the hidden destinations, a hairline, then the options.
  const overflow = async (anchor: HTMLElement): Promise<void> => {
    const items: PopoverItem[] = [
      ...hidden.map((d) => {
        const Icon = DESTINATION_INFO[d].icon
        return { id: d, label: DESTINATION_INFO[d].label, icon: <Icon />, ...(offered?.has(d) ? { description: t('features.offered.description') } : {}) }
      }),
      ...(hidden.length > 0 ? [{ id: 'sep', label: '', kind: 'separator' as const }] : []),
      { id: 'options', label: t('tabs.destination.options'), icon: <SlidersHorizontal /> },
    ]
    const id = await showPopoverMenu(items, anchor, { label: t('tabs.destination.overflow'), width: 272, gap: 4, muted: true })
    if (id === 'options') onOpenOptions()
    else if (id && (DESTINATIONS as readonly string[]).includes(id)) open(id as Destination)
  }
  // A destination opened from the dropdown gives the overflow row the chip.
  const overflowActive = current !== null && hidden.includes(current)

  const onPress = (e: PointerEvent, dest: Destination): void => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    pressed.current = dest
    open(dest)
  }

  // The drag gap counts the rows other than the dragged one, as the chat and tab lists do.
  let visual = 0
  const gapAt = (slot: DestinationSlot): boolean => {
    if (slot === dragId) return false
    return drop.gap === visual++
  }

  return (
    <nav className="destinations" aria-label={t('tabs.destination.nav')} {...drop.props}>
      {rows.map((slot, at) => {
        const slotProps = {
          slot,
          movable,
          gapBefore: gapAt(slot),
          dragging: slot === dragId,
          onMove: (by: -1 | 1) => step(slot, by),
          // The press that began the drag opened the row; with no click to follow, forget it.
          onDragStart: () => {
            pressed.current = null
          },
        }
        if (slot === 'more') {
          // DS-89: the overflow row, even when nothing is hidden. It closes the block until you move it.
          return (
            <SlotButton
              key="more"
              {...slotProps}
              tabIndex={focusId === 'dest:more' ? 0 : -1}
              className={cx('side-row dest-row dest-row--more', overflowActive && 'side-row--active')}
              aria-haspopup="menu"
              aria-expanded={false}
              aria-current={overflowActive ? 'page' : undefined}
              onClick={(e) => void overflow(e.currentTarget)}
              onContextMenu={(e: MouseEvent) => {
                const items = moveItems(at, rows.length).slice(1)
                if (items.length === 0) return
                void showContextMenu(e, items).then((id) => menuMove(slot, id))
              }}
            >
              <span className="side-row__icon">
                <Ellipsis size={16} aria-hidden />
              </span>
              <span className="side-row__title">{overflowActive && current ? DESTINATION_INFO[current].label : t('tabs.destination.more')}</span>
            </SlotButton>
          )
        }
        const dest = slot
        const { label, icon: Icon } = DESTINATION_INFO[dest]
        return (
          <SlotButton
            key={dest}
            {...slotProps}
            tabIndex={focusId === `dest:${dest}` ? 0 : -1}
            className={cx('side-row dest-row', current === dest && 'side-row--active')}
            aria-current={current === dest ? 'page' : undefined}
            onPointerDown={(e) => {
              closeCard()
              onPress(e, dest)
            }}
            // SH-07: the Routines row lists the upcoming runs, each one clickable.
            onPointerEnter={(e) => {
              if (dest !== 'routines' || e.pointerType === 'touch') return
              hoverRow(e.currentTarget, {
                key: 'dest:routines',
                side: 'right',
                dwellMs: ROUTINES_DWELL_MS,
                build: async () => routinesCard(routines),
                onChoose: (value) => {
                  const id = (value as { routineId?: unknown } | null)?.routineId
                  if (typeof id === 'string') void call('pages', 'open', routineUrl(id))
                },
              })
            }}
            onPointerLeave={() => leaveRow(`dest:${dest}`)}
            onClick={(e) => {
              if (pressed.current === dest) {
                pressed.current = null
                return
              }
              if (e.metaKey || e.ctrlKey) void call('pages', 'open', `atelier://${dest}`, { newTab: true, background: true })
              else open(dest)
            }}
            onKeyDown={(e: KeyboardEvent) => {
              // Keyboard activation goes through click; drop any stale press.
              if (e.key === 'Enter' || e.key === ' ') pressed.current = null
            }}
            onAuxClick={(e) => {
              if (e.button === 1) void call('pages', 'open', `atelier://${dest}`, { newTab: true, background: true })
            }}
            onContextMenu={
              dest === 'chats'
                ? (e) => {
                    void showContextMenu(e, [
                      { id: 'read', label: t('tabs.destination.markAllRead'), enabled: unread > 0 },
                      { id: 'new-tab', label: t('tabs.destination.openInNewTab') },
                      ...moveItems(at, rows.length),
                    ]).then((id) => {
                      if (menuMove(slot, id)) return
                      if (id === 'read') void call('chats', 'markAllRead')
                      else if (id === 'new-tab') void call('pages', 'open', 'atelier://chats', { newTab: true })
                    })
                  }
                : (e) => {
                    void showContextMenu(e, [{ id: 'new-tab', label: t('tabs.destination.openInNewTab') }, ...moveItems(at, rows.length)]).then((id) => {
                      if (menuMove(slot, id)) return
                      if (id === 'new-tab') void call('pages', 'open', `atelier://${dest}`, { newTab: true })
                    })
                  }
            }
          >
            {dest === 'chats' ? (
              <ChatsIcon arrival={arrival} />
            ) : (
              <span className="side-row__icon">
                <Icon size={16} aria-hidden />
              </span>
            )}
            <span className="side-row__title">{label}</span>
            <span className="side-row__badges">
              {dest === 'chats' && (
                <>
                  {needsInput > 0 && <StatusDot status="needs-input" size={6} label={needsInput === 1 ? t('tabs.destination.waitingOne') : t('tabs.destination.waitingMany')} pulse={false} />}
                  {unread > 0 && <StatusDot status="unread" size={6} label={t('tabs.destination.unread')} pulse={false} />}
                </>
              )}
              {dest === 'routines' && (
                <>
                  <RoutineCountdown routines={routines} />
                  <RoutineRunningDot />
                  {routineUnread && <StatusDot status="unread" size={6} label={t('tabs.destination.routineUnread')} pulse={false} />}
                </>
              )}
              {/* SH-07: a recording dot while a meeting is being recorded. */}
              {dest === 'meetings' && <MeetingsBadge />}
              {/* A dot while a connector needs reconnecting. */}
              {dest === 'connectors' && <ConnectorsBadge />}
            </span>
          </SlotButton>
        )
      })}
      {drop.gap !== null && drop.gap >= visual && <div className="side-list__end-gap" aria-hidden />}
    </nav>
  )
}
