/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The phone link (the link protocol document): what Settings › Your phone,
// the sidebar's phone button and the prompts read from main. Pure types and
// defaults, shared by both sides.

/** What a paired phone may do here, by message family; each one is the person's choice for that phone. */
export interface PhoneSwitches {
  /** See, open, focus and close this computer's tabs, and send pages either way. */
  tabs: boolean
  /** Talk to your companion here: recent chats, new messages, the answer as it comes. */
  companion: boolean
  /** Answer "needs you" questions on the phone. */
  approvals: boolean
  /** Think with this computer's engines from the phone. */
  engines: boolean
  /** Hand tasks either way. */
  tasks: boolean
  /** Open an app's phone page by itself when the app starts its server. */
  apps: boolean
  /** Be this computer's camera, scanner, microphone or location (the phone asks there each time). */
  sense: boolean
  /** Your details for a form on the phone: asked here each time, always given, or never. */
  details: 'ask' | 'always' | 'never'
}

export type PhoneSwitchName = keyof PhoneSwitches

export const DEFAULT_PHONE_SWITCHES: PhoneSwitches = { tabs: true, companion: true, approvals: true, engines: true, tasks: true, apps: true, sense: true, details: 'ask' }

export const PHONE_SWITCH_NAMES = ['tabs', 'companion', 'approvals', 'engines', 'tasks', 'apps', 'sense', 'details'] as const satisfies readonly PhoneSwitchName[]

export interface PairedPhoneView {
  id: string
  name: string
  pairedAt: number
  /** When it last signed in or was heard from; null before its first sign-in. */
  lastSeen: number | null
  connected: boolean
  /** The address it connects from (its own, on the Wi-Fi), while known. */
  address: string | null
  switches: PhoneSwitches
}

/** The pairing window, while it is open. */
export interface PhoneLinkPairing {
  /** The six-digit code, shown big. */
  code: string
  /** The QR code's text (atelier-link://pair?…), and the code drawn as an image data URL; null without a network address. */
  qrText: string | null
  qr: string | null
  /** Where a phone types it can reach this computer: IPv4:port; null without a network address. */
  address: string | null
  /** When the window closes by itself. */
  until: number
  failures: number
}

/** A task handed to or from a phone, while Atelier runs. */
export interface PhoneTaskView {
  id: string
  title: string
  /** Where it runs: 'here' for a task the phone handed over, 'phone' for one this computer handed to it. */
  place: 'here' | 'phone'
  phoneName: string
  status: 'running' | 'done' | 'needs_you' | 'blocked' | 'limit' | 'stopped' | 'failed'
  note: string
  /** The companion chat a task from the phone runs in. */
  chatId: string | null
  updatedAt: number
}

export interface PhoneLinkStatus {
  /** The link's server listens (a phone is paired or pairing is open). */
  running: boolean
  computer: { id: string; name: string }
  /** The address and port phones reach this computer at, while it listens; null without a network. */
  address: string | null
  port: number | null
  /** This computer's link certificate (base64url SHA-256), for the person to compare. */
  fingerprint: string | null
  /** Bonjour: advertised, not advertised (nothing to find), or not on this system (phones type the address). */
  bonjour: 'on' | 'off' | 'unsupported'
  /** Whether pairings outlive a restart (the system's secret store is there). */
  persistent: boolean
  pairing: PhoneLinkPairing | null
  phones: PairedPhoneView[]
  tasks: PhoneTaskView[]
  /** The approvals (by their id in the chat) a connected phone was asked too, for the note on the request tray. */
  askedOnPhone: string[]
  /** Why the server can't run, in words. */
  error: string | null
}

/** Something a phone asked that needs your OK here first. */
export interface PhoneLinkAsk {
  id: string
  kind: 'task' | 'details' | 'location'
  phoneId: string
  phoneName: string
  /** The task's title, or why the phone wants your details (its own words, shown as such). */
  title: string
  detail: string | null
  /** The site a details request is for. */
  host: string | null
  at: number
  /** When it is answered no by itself. */
  until: number
}

export type PhoneLinkAskAnswer = 'once' | 'always' | 'deny'

export type PhoneLinkEvent = { type: 'phone-link'; status: PhoneLinkStatus } | { type: 'phone-link-asks'; asks: PhoneLinkAsk[] }

export interface PhoneLinkServices {
  phoneLink: {
    status(): PhoneLinkStatus
    /** Opens the pairing window for five minutes (with a fresh code), starting the server if needed. */
    openPairing(): Promise<PhoneLinkStatus>
    closePairing(): PhoneLinkStatus
    /** Unpairs a phone: tells it when connected, then forgets its key and token. */
    unpair(phoneId: string): Promise<PhoneLinkStatus>
    setSwitch(phoneId: string, name: PhoneSwitchName, value: boolean | PhoneSwitches['details']): PhoneLinkStatus
    asks(): PhoneLinkAsk[]
    answer(askId: string, answer: PhoneLinkAskAnswer): void
    /** Sends a tab (the active one when omitted) to the connected phone. */
    sendTab(tabId: string | null): Promise<void>
    /** Hands a task in words to the connected phone. */
    sendTask(goal: string, url: string | null): Promise<string>
    stopTask(taskId: string): Promise<void>
  }
}
