/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The phone link as a feature (the link protocol document): builds the link
// in userData/phone-link/, wires its families to the tabs, the companion,
// the engines, apps' servers and Your details, registers the phone tools,
// asks the person here when a phone wants a task run or Your details, and
// gives Settings › Your phone its service.
import { execFileSync } from 'node:child_process'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { Notification, app as electronApp, safeStorage } from 'electron'
import { MODELS } from '@shared/settingsRegistry'
import { engineReady } from '@shared/engine'
import type { PhoneLinkAsk, PhoneLinkAskAnswer, PhoneLinkServices } from '@shared/phoneLink'
import { registerClientTool, unregisterClientTool } from '../agent/tools/registry'
import { mainT } from '../i18n/mainT'
import { log } from '../log'
import { lanServers, watchLanServers } from '../packs/serverAnnounce'
import type { AppContext, Feature, WindowContext } from '../features/types'
import { LinkFamiliesImpl, type LinkTab, type LinkTabs } from './families'
import { PhoneLink } from './link'
import { LINK_LIMITS, LinkError } from './protocol'
import { PHONE_TOOLS, createPhoneTools } from './tools'

/** The computer's name for people: macOS's own ("Robin's MacBook Pro"), else the host name. */
export function computerName(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') {
    try {
      const name = execFileSync('/usr/sbin/scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 1_500 }).trim()
      if (name) return name
    } catch {
      // The host name below.
    }
  }
  return hostname().replace(/\.local$/i, '')
}

/** What the person answers here: the questions waiting, each with its own end. */
export class PhoneAsks {
  readonly #open = new Map<string, { ask: PhoneLinkAsk; settle(answer: PhoneLinkAskAnswer): void; timer: ReturnType<typeof setTimeout> }>()
  readonly #changed: (asks: PhoneLinkAsk[]) => void
  readonly #shown: (ask: PhoneLinkAsk) => void
  #serial = 0

  constructor(changed: (asks: PhoneLinkAsk[]) => void, shown: (ask: PhoneLinkAsk) => void = () => undefined) {
    this.#changed = changed
    this.#shown = shown
  }

  list(): PhoneLinkAsk[] {
    return [...this.#open.values()].map((o) => o.ask)
  }

  /** Waits for the person; no answer before the phone gives up counts as no. */
  ask(input: Omit<PhoneLinkAsk, 'id' | 'at' | 'until'>, options: { always: boolean }, ms = LINK_LIMITS.personMs - 10_000): Promise<PhoneLinkAskAnswer> {
    const at = Date.now()
    const ask: PhoneLinkAsk = { ...input, id: `k${++this.#serial}`, at, until: at + ms }
    return new Promise((resolve) => {
      const settle = (answer: PhoneLinkAskAnswer): void => {
        const open = this.#open.get(ask.id)
        if (!open) return
        clearTimeout(open.timer)
        this.#open.delete(ask.id)
        this.#changed(this.list())
        resolve(answer === 'always' && !options.always ? 'once' : answer)
      }
      const timer = setTimeout(() => settle('deny'), ms)
      timer.unref?.()
      this.#open.set(ask.id, { ask, settle, timer })
      this.#changed(this.list())
      this.#shown(ask)
    })
  }

  answer(id: string, answer: PhoneLinkAskAnswer): void {
    const open = this.#open.get(id)
    if (!open) throw new Error('That question was already answered.')
    open.settle(answer)
  }

  /** A phone went away or was unpaired: its questions end as no. */
  dropFor(phoneId: string): void {
    for (const open of [...this.#open.values()]) if (open.ask.phoneId === phoneId) open.settle('deny')
  }
}

/** The tabs a phone may see: every normal window's web pages, never a private window's (or a popup's or a chat window's). */
export function windowTabs(ctx: Pick<AppContext, 'windows'>): LinkTabs {
  const normal = (): WindowContext[] => ctx.windows.all().filter((w) => w.kind === 'normal')
  const front = (): WindowContext | undefined => {
    const focused = ctx.windows.focused()
    return focused?.kind === 'normal' ? focused : normal()[0]
  }
  const where = (id: string): WindowContext | undefined => normal().find((w) => w.tabs.find(id) !== undefined)
  const web = (url: string): boolean => /^https?:\/\//i.test(url)
  const list = (): LinkTab[] => {
    const top = front()
    return normal().flatMap((w) => {
      const snap = w.tabs.snapshot()
      return snap.tabs.filter((t) => web(t.url)).map((t) => ({ id: t.id, title: t.title.slice(0, 300), url: t.url, active: w === top && snap.activeId === t.id }))
    })
  }
  return {
    list,
    open: (url, focus) => {
      const target = front()
      if (!target) throw new LinkError('unavailable', 'No browser window is open on this computer.')
      return target.tabs.create(url, { activate: focus }).id
    },
    focus: (id) => {
      const w = where(id)
      if (!w || !web(w.tabs.info(w.tabs.get(id)).url)) return false
      w.tabs.activate(id)
      ctx.windows.focus(w.id)
      return true
    },
    close: (id) => {
      const w = where(id)
      if (!w || !web(w.tabs.info(w.tabs.get(id)).url)) return false
      w.tabs.close(id)
      return true
    },
    active: () => list().find((t) => t.active) ?? null,
    get: (id) => list().find((t) => t.id === id) ?? null,
    onChange: (fn) => {
      const watched = new Map<number, () => void>()
      const follow = (): void => {
        const live = new Set<number>()
        for (const w of normal()) {
          live.add(w.id)
          if (watched.has(w.id)) continue
          const listener = (): void => fn()
          w.tabs.on('changed', listener)
          watched.set(w.id, () => w.tabs.off('changed', listener))
        }
        for (const [id, off] of watched) {
          if (live.has(id)) continue
          off()
          watched.delete(id)
        }
        fn()
      }
      const offWindows = ctx.windows.onChange(follow)
      follow()
      return () => {
        offWindows()
        for (const off of watched.values()) off()
        watched.clear()
      }
    },
  }
}

let current: { link: PhoneLink; families: LinkFamiliesImpl; asks: PhoneAsks } | null = null

/** The running link, for smoke checks. */
export function phoneLinkRuntime(): typeof current {
  return current
}

export function createPhoneLinkFeature(): Feature {
  return {
    name: 'phone-link',
    app(ctx: AppContext) {
      const dir = join(ctx.dataDir, 'phone-link')
      let statusTimer: ReturnType<typeof setTimeout> | null = null
      let link: PhoneLink | null = null
      const pushStatus = (): void => {
        if (statusTimer) return
        statusTimer = setTimeout(() => {
          statusTimer = null
          if (link) ctx.broadcast({ type: 'phone-link', status: link.status() })
        }, 40)
        statusTimer.unref?.()
      }
      const asks = new PhoneAsks(
        (list) => ctx.broadcast({ type: 'phone-link-asks', asks: list }),
        (ask) => {
          // Behind other apps the question would go unseen: the system says so too.
          if (ctx.windows.focused() || ctx.smoke || !Notification.isSupported()) return
          const n = new Notification({
            title: mainT('phoneLink.notify.title', { phone: ask.phoneName }),
            body: ask.kind === 'task' ? mainT('phoneLink.notify.task', { title: ask.title }) : ask.kind === 'details' ? mainT('phoneLink.notify.details') : mainT('phoneLink.notify.location'),
          })
          n.on('click', () => {
            const w = ctx.windows.all().find((x) => x.kind === 'normal')
            if (w) ctx.windows.focus(w.id)
          })
          n.show()
        },
      )
      const tabs = windowTabs(ctx)
      const chats = ctx.workspaceStores?.chats
      const families = new LinkFamiliesImpl({
        tabs,
        chats: {
          list: () => chats?.list() ?? [],
          summary: (id) => chats?.summary(id),
          log: (id) => {
            try {
              return chats?.load(id).log ?? []
            } catch {
              return []
            }
          },
        },
        agent: {
          start: (text) => {
            // ST-71: a phone can't start companion work while AI is off on this computer.
            if (!ctx.settings.get().aiEnabled) throw new Error(mainT('chat.mainErrors.aiOff'))
            return ctx.agent.start(text, {})
          },
          send: (chatId, text) => void ctx.agent.send(chatId, text),
          stop: (chatId) => void ctx.agent.stop(chatId),
          approve: (chatId, approvalId, allowed) => ctx.agent.approve(chatId, approvalId, allowed),
          isRunning: (chatId) => ctx.agent.isRunning(chatId),
          privateState: (chatId) => ctx.agent.privateState(chatId),
          onControl: (listener) => ctx.agent.onControl(listener),
        },
        engines: {
          ready: () => {
            const status = ctx.engineStatus?.()
            return status ? engineReady(status, status.engine) : false
          },
          models: () => [...MODELS],
          defaultModel: () => ctx.settings.get().model,
          stream: (r, onText) => ctx.quick.stream(r, onText),
          onChange: (fn) => {
            const listener = (next: { engine: string; model: string }, previous: { engine: string; model: string }): void => {
              if (next.engine !== previous.engine || next.model !== previous.model) fn()
            }
            ctx.settings.on('changed', listener)
            return () => void ctx.settings.off('changed', listener)
          },
        },
        apps: { list: lanServers, watch: watchLanServers },
        details: () => {
          try {
            return ctx.personal.wallet.mine()
          } catch {
            return null
          }
        },
        ask: (ask, options) => asks.ask(ask, options),
        tasksChanged: pushStatus,
        log: (level, message) => log[level]('phone-link', message),
      })
      link = new PhoneLink({
        dir,
        box: { available: () => safeStorage.isEncryptionAvailable(), encrypt: (text) => safeStorage.encryptString(text), decrypt: (data) => safeStorage.decryptString(data) },
        computerName: () => computerName(),
        platform: process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : process.platform,
        appVersion: electronApp.getVersion(),
        families: {
          answer: (s, t, b) => families.answer(s, t, b),
          heard: (s, t, b) => families.heard(s, t, b),
          connected: (s) => families.connected(s),
          disconnected: (s) => {
            families.disconnected(s)
            if (s.device) asks.dropFor(s.device.id)
          },
          engines: (req, res, route, phone) => families.engines(req, res, route, phone),
          enginesOn: () => families.enginesOn(),
          tasks: () => families.tasks(),
          askedOnPhone: () => families.askedOnPhone(),
          forgotten: (id) => {
            families.forgotten(id)
            asks.dropFor(id)
          },
        },
        changed: pushStatus,
        log: (level, message) => log[level]('phone-link', message),
        // Smoke runs stay on this machine: no Bonjour.
        ...(ctx.smoke ? { bonjour: false } : {}),
      })
      families.attach(link)
      current = { link, families, asks }
      const running = link
      // Started after the window is up: a paired phone can connect again at once.
      setTimeout(() => void running.start().catch((err: unknown) => log.warn('phone-link', `The phone link couldn’t start: ${err instanceof Error ? err.message : String(err)}`)), ctx.smoke ? 0 : 1_500).unref?.()

      for (const name of PHONE_TOOLS) unregisterClientTool(name)
      for (const tool of createPhoneTools({
        link: () => current?.link ?? null,
        families: () => current?.families ?? null,
        library: () => {
          try {
            return ctx.content.libraryFiles
          } catch {
            return null
          }
        },
        activeUrl: () => tabs.active()?.url ?? null,
        ask: (ask, options) => asks.ask(ask, options),
      }))
        registerClientTool(tool)

      const connectedFor = (need: 'tabs' | 'tasks') => {
        const session = running.sessions().find((s) => s.phone?.switches[need] && s.has(need))
        if (!session) throw new Error(mainT('phoneLink.error.noPhone'))
        return session
      }
      const services: PhoneLinkServices = {
        phoneLink: {
          status: () => running.status(),
          openPairing: async () => {
            await running.openPairing()
            return running.status()
          },
          closePairing: () => {
            running.closePairing()
            return running.status()
          },
          unpair: async (phoneId) => {
            await running.unpair(phoneId)
            return running.status()
          },
          setSwitch: (phoneId, name, value) => {
            running.setSwitch(phoneId, name, value)
            return running.status()
          },
          asks: () => asks.list(),
          answer: (askId, answer) => asks.answer(askId, answer),
          sendTab: async (tabId) => {
            const tab = tabId ? tabs.get(tabId) : tabs.active()
            if (!tab) throw new Error(mainT('phoneLink.error.noPage'))
            await connectedFor('tabs').request('tabs.open', { url: tab.url, focus: true }, LINK_LIMITS.personMs)
          },
          sendTask: (goal, url) => families.handTask(connectedFor('tasks'), { goal, url }),
          stopTask: (taskId) => families.stopTask(taskId),
        },
      }
      return services
    },
    async dispose() {
      const was = current
      current = null
      for (const name of PHONE_TOOLS) unregisterClientTool(name)
      was?.families.dispose()
      await was?.link.dispose()
    },
  }
}
