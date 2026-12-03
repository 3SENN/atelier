/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The privacy pack's contract (Settings › Privacy, the site info popover):
// HTTPS-First, hidden cookie banners with optional downloaded lists, and the
// per-site privacy summary. Main implements it in src/main/privacy/.

export type PrivacyExceptionKind = 'https' | 'cookieBanners' | 'forget'

/** Hosts, sorted: sites allowed without HTTPS, sites whose cookie banners Atelier leaves alone, and sites forgotten when their last tab closes (PV-18, by registrable domain). */
export interface PrivacyExceptions {
  https: string[]
  cookieBanners: string[]
  forget: string[]
}

export type CookieListId = 'easylist-cookie' | 'ublock-cookies'

export interface CookieListInfo {
  id: CookieListId
  /** The list's own name (a proper noun, not translated). */
  name: string
  /** Where Atelier downloads it from; only when the person turns it on. */
  url: string
  /** The host the settings row names. */
  source: string
  /** Its licence, as the maintainers state it. */
  licence: string
}

/**
 * Community lists the person can add. Atelier never bundles them: each is
 * downloaded from its maintainers when turned on and refreshed weekly, and
 * only its element-hiding rules are used.
 */
export const COOKIE_LISTS: readonly CookieListInfo[] = [
  { id: 'easylist-cookie', name: 'EasyList Cookie List', url: 'https://secure.fanboy.co.nz/fanboy-cookiemonster.txt', source: 'secure.fanboy.co.nz', licence: 'GPL-3.0 / CC BY-SA 3.0' },
  { id: 'ublock-cookies', name: 'uBlock filters – Cookie Notices', url: 'https://ublockorigin.github.io/uAssets/filters/annoyances-cookies.txt', source: 'ublockorigin.github.io', licence: 'GPL-3.0' },
]

export const COOKIE_LIST_IDS = COOKIE_LISTS.map((l) => l.id) as [CookieListId, ...CookieListId[]]

export interface CookieListStatus {
  id: CookieListId
  enabled: boolean
  /** When the copy on disk was downloaded (ms), or null before the first download. */
  updatedAt: number | null
  /** Hiding rules Atelier took from it. */
  rules: number
  state: 'idle' | 'updating' | 'failed'
}

// ── filter lists (PV-12, PV-13) ──

export type AdListId = 'easylist-germany' | 'easylist-dutch' | 'liste-fr' | 'easylist-italy' | 'easylist-spanish' | 'fanboy-annoyance' | 'ublock-annoyances'

export interface AdListInfo {
  id: AdListId
  /** The list's own name (a proper noun, not translated). */
  name: string
  url: string
  source: string
  licence: string
  /** Regional lists block what the main lists miss on sites in that language; annoyance lists hide pop-ups, newsletter prompts and social widgets. */
  kind: 'regional' | 'annoyances'
  /** The language a regional list is for (BCP 47), so Settings can point out the one that fits. */
  lang?: string
}

/**
 * Lists the person can add to the ad and tracker blocker, as in Brave's
 * filter list settings. Downloaded only once turned on, from their
 * maintainers (uBlock's Annoyances from Ghostery's copy, as the main lists
 * are), then refreshed with the main lists.
 */
export const AD_LISTS: readonly AdListInfo[] = [
  { id: 'easylist-germany', name: 'EasyList Germany', url: 'https://easylist.to/easylistgermany/easylistgermany.txt', source: 'easylist.to', licence: 'GPL-3.0 / CC BY-SA 3.0', kind: 'regional', lang: 'de' },
  { id: 'easylist-dutch', name: 'EasyList Dutch', url: 'https://easylist-downloads.adblockplus.org/easylistdutch.txt', source: 'easylist-downloads.adblockplus.org', licence: 'GPL-3.0 / CC BY-SA 3.0', kind: 'regional', lang: 'nl' },
  { id: 'liste-fr', name: 'Liste FR', url: 'https://easylist-downloads.adblockplus.org/liste_fr.txt', source: 'easylist-downloads.adblockplus.org', licence: 'GPL-3.0 / CC BY-SA 3.0', kind: 'regional', lang: 'fr' },
  { id: 'easylist-italy', name: 'EasyList Italy', url: 'https://easylist-downloads.adblockplus.org/easylistitaly.txt', source: 'easylist-downloads.adblockplus.org', licence: 'GPL-3.0 / CC BY-SA 3.0', kind: 'regional', lang: 'it' },
  { id: 'easylist-spanish', name: 'EasyList Spanish', url: 'https://easylist-downloads.adblockplus.org/easylistspanish.txt', source: 'easylist-downloads.adblockplus.org', licence: 'GPL-3.0 / CC BY-SA 3.0', kind: 'regional', lang: 'es' },
  { id: 'fanboy-annoyance', name: 'Fanboy’s Annoyance List', url: 'https://secure.fanboy.co.nz/fanboy-annoyance.txt', source: 'secure.fanboy.co.nz', licence: 'GPL-3.0 / CC BY-SA 3.0', kind: 'annoyances' },
  { id: 'ublock-annoyances', name: 'uBlock filters – Annoyances', url: 'https://raw.githubusercontent.com/ghostery/adblocker/master/packages/adblocker/assets/ublock-origin/annoyances-others.txt', source: 'raw.githubusercontent.com/ghostery', licence: 'GPL-3.0', kind: 'annoyances' },
]

export const AD_LIST_IDS = AD_LISTS.map((l) => l.id) as [AdListId, ...AdListId[]]

/** Your own filters (Settings › Privacy): at most this many characters, in Adblock Plus and uBlock Origin syntax. */
export const CUSTOM_FILTERS_MAX = 100_000

export interface FilterListsStatus {
  /** When the engine in use was built from fresh downloads (ms); null while it is the first one Atelier fetched. */
  updatedAt: number | null
  /** Network and cosmetic rules in the engine. */
  rules: number
  /** Rules taken from your own filters. */
  customRules: number
  state: 'idle' | 'updating' | 'failed'
}

// ── WebRTC (PV-17) ──

/** Chromium's WebRTC IP handling policies, in Brave's order; 'default' is Chromium's and Brave's own. */
export const WEBRTC_POLICIES = ['default', 'default_public_and_private_interfaces', 'default_public_interface_only', 'disable_non_proxied_udp'] as const
export type WebrtcPolicy = (typeof WEBRTC_POLICIES)[number]

// ── dangerous sites (PV-14) ──

export type ThreatListId = 'malware' | 'phishing'

export interface ThreatListInfo {
  id: ThreatListId
  name: string
  /** The address first, then mirrors tried in order when it fails. */
  urls: readonly string[]
  source: string
  licence: string
}

/**
 * The dangerous-site lists, as uBlock Origin offers them: malware-filter's
 * hosts lists, made every 12 hours from URLhaus (malware) and from OpenPhish,
 * PhishTank and IPThreat (phishing), with popular domains left out so a
 * well-known site is never refused for one bad page. Downloaded straight from
 * the project and checked on this computer: the sites you visit are never sent
 * anywhere to be checked.
 */
export const THREAT_LISTS: readonly ThreatListInfo[] = [
  {
    id: 'malware',
    name: 'Online Malicious Hosts Blocklist',
    urls: ['https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-hosts-online.txt', 'https://curbengh.github.io/urlhaus-filter/urlhaus-filter-hosts-online.txt', 'https://urlhaus-filter.pages.dev/urlhaus-filter-hosts-online.txt'],
    source: 'malware-filter.gitlab.io',
    licence: 'CC0 / MIT',
  },
  {
    id: 'phishing',
    name: 'Phishing Hosts Blocklist',
    urls: ['https://malware-filter.gitlab.io/malware-filter/phishing-filter-hosts.txt', 'https://curbengh.github.io/phishing-filter/phishing-filter-hosts.txt', 'https://phishing-filter.pages.dev/phishing-filter-hosts.txt'],
    source: 'malware-filter.gitlab.io',
    licence: 'CC BY-SA 4.0',
  },
]

export interface ThreatListStatus {
  id: ThreatListId
  /** Hosts in the copy in use. */
  hosts: number
  updatedAt: number | null
  state: 'idle' | 'updating' | 'failed'
}

/** How the page in the tab was reached. */
export type ConnectionSummary =
  /** Over https, as asked. */
  | 'https'
  /** Asked for http; HTTPS-First opened the https version. */
  | 'upgraded'
  /** Over http, on a site the person let load without HTTPS. */
  | 'http-allowed'
  /** Over http: HTTPS-First is off, or the address is local. */
  | 'http'
  /** Not a website (atelier:// pages, files, the new tab). */
  | 'none'

export type CookieBannerState =
  /** Atelier pressed the banner's Reject button. */
  | 'rejected'
  /** A banner was there and is hidden. */
  | 'hidden'
  /** Still watching the page (consent tools load late). */
  | 'checking'
  /** No banner Atelier knows. */
  | 'none'
  /** The person lets this site show its banner. */
  | 'allowed'
  /** Hide cookie banners is off. */
  | 'off'

/**
 * SH-37b: the protection state the address pill shows for a page, as Brave's
 * Shields icon does: how many ads and trackers the blocker stopped on it, or
 * that blocking is off on this site while it is on everywhere else. Null in
 * TabInfo when there is nothing to show (no website, nothing blocked yet, or
 * blocking off everywhere).
 */
export interface TabShield {
  blocked: number
  /** The site is set to allow ads and trackers while blocking is on elsewhere. */
  off: boolean
}

export interface PrivacySummary {
  host: string
  connection: ConnectionSummary
  /** Ads and trackers the blocker stopped on this page. */
  trackersBlocked: number
  /** Whether the ad and tracker blocker runs on this page. */
  blocking: boolean
  cookieBanner: CookieBannerState
  /** PV-15: fingerprinting protection applies here (the switch is on and the site's protections aren't down). */
  fingerprinting: boolean
  /** PV-18: the site is forgotten when its last tab closes. */
  forget: boolean
}

export interface PrivacyPackServices {
  privacy: {
    /** The tab's page: connection, trackers blocked and its cookie banner; null when the tab is gone or not a website. */
    summary(tabId: string): Promise<PrivacySummary | null>
    /** This window's profile's exceptions. */
    exceptions(): Promise<PrivacyExceptions>
    /** Adds or removes one; open pages of that site follow at once (cookie banners) or on their next load (https). */
    setException(kind: PrivacyExceptionKind, host: string, on: boolean): Promise<PrivacyExceptions>
    cookieLists(): Promise<CookieListStatus[]>
    /** Downloads every enabled list again now. */
    updateCookieLists(): Promise<CookieListStatus[]>
    /** PV-09: an address without its tracking (Copy clean link); the address itself when there is none. */
    cleanLink(url: string): Promise<string>
    /** PV-12: the ad and tracker blocker's lists: when they were last fetched, and how many rules are in use. */
    filterLists(): Promise<FilterListsStatus>
    /** Fetches every list again now and rebuilds the blocker (also after the extra lists or your own filters change). */
    updateFilterLists(): Promise<FilterListsStatus>
    /** PV-14: the dangerous-site lists. */
    threatLists(): Promise<ThreatListStatus[]>
    updateThreatLists(): Promise<ThreatListStatus[]>
  }
}
