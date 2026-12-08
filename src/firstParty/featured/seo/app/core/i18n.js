/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The pack's words in the person's language (Atelier passes its language to
// every page as navigator.language). The English text is the key, so code
// stays readable, and a word missing here shows in English. Each feature keeps
// its Dutch in an nl.json next to its modules (wordsFor); core/nl.json has the
// words every part shares.
// Numbers, money, dates and percentages are written the person's way too.
// No DOM is needed except by translatePage, so the service modules use it.

export const locale = (globalThis.navigator?.language || 'en').toString()
export const lang = locale.toLowerCase().startsWith('nl') ? 'nl' : 'en'

const WORDS = new Map()

/** Adds a feature's Dutch words: { 'English text': 'Nederlandse tekst' }. */
export function addWords(nl) {
  if (lang !== 'nl') return
  for (const [en, text] of Object.entries(nl)) WORDS.set(en, text)
}

const lists = new Map()
/**
 * Adds the Dutch words in the nl.json next to a feature's module, read once
 * per folder: `await wordsFor(import.meta.url)`. Kept as data so the words
 * don't count as code; a list that can't be read leaves the English.
 */
export function wordsFor(moduleUrl) {
  if (lang !== 'nl') return Promise.resolve()
  const href = new URL('./nl.json', moduleUrl).href
  if (!lists.has(href)) lists.set(href, fetch(href).then((r) => (r.ok ? r.json() : {})).then(addWords, () => {}))
  return lists.get(href)
}

/** The text in the person's language, with {name} filled from vars. */
export function t(text, vars) {
  const out = (lang === 'nl' && WORDS.get(text)) || text
  if (!vars) return out
  return out.replace(/\{(\w+)\}/g, (m, name) => (vars[name] === undefined || vars[name] === null ? m : String(vars[name])))
}

/** One or many: t(n === 1 ? one : many) with {n} written the person's way. */
export function plural(n, one, many, vars = {}) {
  return t(n === 1 ? one : many, { ...vars, n: formatNumber(n) })
}

/** Translates the page's own HTML: data-t for text, data-t-label for aria-label, data-t-placeholder and data-t-title. */
export function translatePage(root = document) {
  if (root === document) document.documentElement.lang = lang
  for (const node of root.querySelectorAll('[data-t]')) node.textContent = t(node.textContent.trim())
  for (const node of root.querySelectorAll('[data-t-label]')) node.setAttribute('aria-label', t(node.getAttribute('aria-label') || ''))
  for (const node of root.querySelectorAll('[data-t-placeholder]')) node.setAttribute('placeholder', t(node.getAttribute('placeholder') || ''))
  for (const node of root.querySelectorAll('[data-t-title]')) node.setAttribute('title', t(node.getAttribute('title') || ''))
}

const formats = new Map()
function format(kind, options, make) {
  const key = `${kind}:${JSON.stringify(options)}`
  let f = formats.get(key)
  if (!f) {
    try {
      f = make(locale, options)
    } catch {
      f = make('en', options)
    }
    formats.set(key, f)
  }
  return f
}

/** A number the person's way (1,234.5 or 1.234,5); '–' for nothing. */
export function formatNumber(n, options = {}) {
  if (n === null || n === undefined || Number.isNaN(n)) return '–'
  return format('n', options, (l, o) => new Intl.NumberFormat(l, o)).format(n)
}

/** A big count shortly: 1.2K, 34M. */
export function formatCompact(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return '–'
  return formatNumber(n, Math.abs(n) >= 10_000 ? { notation: 'compact', maximumFractionDigits: 1 } : { maximumFractionDigits: 0 })
}

/** Dollars, as DataForSEO charges them: small amounts keep their cents' fractions. */
export function formatMoney(usd, digits) {
  if (usd === null || usd === undefined || Number.isNaN(usd)) return '–'
  const d = digits ?? (Math.abs(usd) > 0 && Math.abs(usd) < 0.1 ? 4 : 2)
  return formatNumber(usd, { style: 'currency', currency: 'USD', minimumFractionDigits: d, maximumFractionDigits: d })
}

/** A share: 0.123 → 12.3%. */
export function formatPercent(share, digits = 1) {
  if (share === null || share === undefined || Number.isNaN(share)) return '–'
  return formatNumber(share, { style: 'percent', maximumFractionDigits: digits })
}

/** A date (and time with time: true), from a timestamp, a Date or an ISO text. */
export function formatDate(value, { time = false, short = false } = {}) {
  if (value === null || value === undefined || value === '') return '–'
  const d = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(d.getTime())) return String(value)
  const options = short ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' }
  if (time) Object.assign(options, { hour: '2-digit', minute: '2-digit' })
  return format('d', options, (l, o) => new Intl.DateTimeFormat(l, o)).format(d)
}

/** How long ago: "3 minutes ago", "yesterday". */
export function formatAgo(value) {
  const at = value instanceof Date ? value.getTime() : new Date(value).getTime()
  if (!Number.isFinite(at)) return '–'
  const rtf = format('r', { numeric: 'auto' }, (l, o) => new Intl.RelativeTimeFormat(l, o))
  const s = Math.round((at - Date.now()) / 1000)
  const abs = Math.abs(s)
  if (abs < 60) return rtf.format(s, 'second')
  if (abs < 3600) return rtf.format(Math.round(s / 60), 'minute')
  if (abs < 86_400) return rtf.format(Math.round(s / 3600), 'hour')
  if (abs < 30 * 86_400) return rtf.format(Math.round(s / 86_400), 'day')
  return formatDate(at)
}

/** A duration in milliseconds: 850 ms, 2.4 s, 3 min. */
export function formatDuration(ms) {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return '–'
  if (ms < 1000) return `${formatNumber(Math.round(ms))} ms`
  if (ms < 60_000) return `${formatNumber(ms / 1000, { maximumFractionDigits: 1 })} s`
  return `${formatNumber(Math.round(ms / 60_000))} min`
}

/** A size in bytes: 512 B, 2.1 KB, 48 MB. */
export function formatBytes(bytes) {
  if (bytes === null || bytes === undefined) return '–'
  if (bytes < 1024) return `${formatNumber(bytes)} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${formatNumber(value, { maximumFractionDigits: value < 10 ? 1 : 0 })} ${units[unit]}`
}

// Words every part of the pack uses (core/nl.json), read before any module that imports this one runs.
await wordsFor(import.meta.url)
