/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The phone link as the chrome sees it: one status and one list of questions
// waiting here, read once and then kept current by main's events, shared by
// Settings › Your phone, the sidebar's phone button, the request tray and the
// prompts.
import { useSyncExternalStore } from 'react'
import type { PhoneLinkAsk, PhoneLinkStatus } from '@shared/phoneLink'
import { atelier, call } from '../api'

let status: PhoneLinkStatus | null = null
let asks: PhoneLinkAsk[] = []
const listeners = new Set<() => void>()
let installed = false

function notify(): void {
  for (const listener of listeners) listener()
}

function install(): void {
  if (installed) return
  installed = true
  atelier.onAppEvent((event) => {
    if (event.type === 'phone-link') {
      status = event.status
      notify()
    } else if (event.type === 'phone-link-asks') {
      asks = event.asks
      notify()
    }
  })
  void refreshPhoneLink()
}

/** Reads the status and the questions again (after an action, or when a page opens). */
export async function refreshPhoneLink(): Promise<void> {
  try {
    const [s, a] = await Promise.all([call('phoneLink', 'status'), call('phoneLink', 'asks')])
    status = s
    asks = a
    notify()
  } catch {
    // Main isn't ready yet; its events fill this in.
  }
}

/** Keeps a status an action returned, until main's event confirms it. */
export function setPhoneLinkStatus(next: PhoneLinkStatus): void {
  status = next
  notify()
}

function subscribe(listener: () => void): () => void {
  install()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function usePhoneLink(): PhoneLinkStatus | null {
  return useSyncExternalStore(subscribe, () => status)
}

export function usePhoneAsks(): PhoneLinkAsk[] {
  return useSyncExternalStore(subscribe, () => asks)
}

/** The first connected phone, if any. */
export function connectedPhone(s: PhoneLinkStatus | null): { id: string; name: string; switches: PhoneLinkStatus['phones'][number]['switches'] } | null {
  return s?.phones.find((p) => p.connected) ?? null
}
