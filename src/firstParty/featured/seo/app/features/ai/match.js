/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Reading AI answers without a DOM: engines and prices, prose and cited pages, and whether a brand is named or cited.
// Rules from OpenSEO's dataforseoEvidence.ts and aiVisibilityMatching.ts (MIT).
import { bareDomain } from '../../core/dfs.js'
import { isoFor } from '../../core/markets.js'

export const ENGINES = ['chatgpt', 'gemini', 'google_ai_overview', 'google_ai_mode', 'claude', 'perplexity']
export const ENGINE_LABELS = { chatgpt: 'ChatGPT', gemini: 'Gemini', google_ai_overview: 'Google AI Overviews', google_ai_mode: 'Google AI Mode', claude: 'Claude', perplexity: 'Perplexity' }
/** Prompt explorer's models (DataForSEO LLM Responses slugs). */
export const MODELS = ['chat_gpt', 'claude', 'gemini', 'perplexity']
export const MODEL_LABELS = { chat_gpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', perplexity: 'Perplexity' }
export const DEFAULT_TOPIC = 'General'
/** Claude and Perplexity have no app scraper: their answers come from the model's API, which takes prompts up to 500 characters. */
export const usesModelApi = (engine) => engine === 'claude' || engine === 'perplexity'
export const MODEL_PROMPT_MAX = 500

// Raw DataForSEO dollars; model answers at OpenSEO's measured ceilings for 4,096 tokens, [with web search, without].
// An app or Google answer costs 0.0012 queued and 0.004 asked live; AI keyword volume is 0.01 a call plus 0.0001 a keyword.
export const PRICE = { queued: 0.0012, live: 0.004, research: 0.2, brandLookup: 0.85, brandCompetitors: 0.2, volume: 0.01, volumeKeyword: 0.0001 }
const LLM_USD = { chat_gpt: [0.09, 0.05], claude: [0.18, 0.08], gemini: [0.11, 0.05], perplexity: [0.04, 0.04] }
export const llmUsd = (model, webSearch = true) => (LLM_USD[model] ?? [0.2, 0.1])[webSearch ? 0 : 1]
export const answerUsd = (engine, live = false) => (usesModelApi(engine) ? llmUsd(engine) : live ? PRICE.live : PRICE.queued)

// Countries the ChatGPT scraper can't collect in, and the web-search countries Claude documents (OpenSEO, Nov 2026).
const CHATGPT_MISSING = new Set([2016, 2162, 2166, 2184, 2275, 2316, 2344, 2446, 2531, 2534, 2535, 2570, 2574, 2580, 2612, 2772, 2831, 2832, 2833, 2862])
const CLAUDE_COUNTRIES = new Set('AR AT AU BE BR CA CH CL CN DE DK ES FI FR GB HK ID IN IT JP KR MX MY NL NO NZ PH PL PT RU SA SE TR TW US ZA'.split(' '))
export const isoOf = (locationCode) => isoFor(locationCode).toUpperCase()

export function engineMissesCountry(engine, locationCode) {
  if (engine === 'chatgpt') return CHATGPT_MISSING.has(Number(locationCode))
  return engine === 'claude' && !CLAUDE_COUNTRIES.has(isoOf(locationCode))
}

/** Gemini answers without a country; ChatGPT and Perplexity take any, Claude its list. */
export const modelTakesCountry = (model, iso) => model !== 'gemini' && (model === 'claude' ? CLAUDE_COUNTRIES.has(iso) : /^[A-Z]{2}$/.test(iso))
/** The project's country as a search hint, or '' when a chosen model can't use it (never failing a model the person picked). */
export function projectSearchCountry(locationCode, models) {
  const iso = isoOf(locationCode)
  return models.every((m) => m === 'gemini' || modelTakesCountry(m, iso)) ? iso : ''
}

/** The scrapers name three languages their own way; Gemini and AI Mode only have Brazilian Portuguese. */
export function providerLanguage(engine, code) {
  if (engine === 'google_ai_overview') return code
  return { nb: 'no', tl: 'fil' }[code] ?? (code === 'pt' && engine !== 'chatgpt' ? 'pt-BR' : code)
}

// A pinned model while DataForSEO lists it, else the newest plain family alias, else a known name:
// an unknown model_name fails as a billed task.
const PINNED = { chat_gpt: 'gpt-5.6-luna', claude: 'claude-sonnet-5', gemini: 'gemini-3.5-flash' }
const FALLBACK = { chat_gpt: ['gpt-5.6-luna', 'gpt-5.5', 'gpt-5'], claude: ['claude-sonnet-5', 'claude-sonnet-4-6'], gemini: ['gemini-3.5-flash'], perplexity: ['sonar-reasoning-pro', 'sonar-pro', 'sonar'] }
const LATEST = { chat_gpt: /^gpt-(\d+(?:\.\d+)*)$/, claude: /^claude-sonnet-(\d+(?:-\d+)*)$/, gemini: /^gemini-(\d+(?:\.\d+)*)-flash$/, perplexity: /^sonar-reasoning-pro()$/ }

const newer = (v, w) => {
  for (let i = 0; i < Math.max(v.length, w.length); i++) if ((v[i] ?? 0) !== (w[i] ?? 0)) return (v[i] ?? 0) > (w[i] ?? 0)
  return false
}

export function pickModel(slug, names) {
  if (names.includes(PINNED[slug])) return PINNED[slug]
  let best = null
  for (const name of names) {
    const m = LATEST[slug]?.exec(name)
    const v = m ? (m[1] || '0').split(/[.-]/).map(Number) : null
    if (v && (!best || newer(v, best.v))) best = { name, v }
  }
  return best?.name ?? FALLBACK[slug]?.find((n) => names.includes(n)) ?? FALLBACK[slug]?.[0]
}

// ---- reading answers ----

/** An http(s) URL or null: models can be coaxed into javascript: links. */
export function safeHttpUrl(value) {
  try {
    const url = new URL(String(value ?? ''))
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}
export const hostOfUrl = (url) => {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/** Reasoning models put their thinking in <think> tags; it is not the answer. */
export function splitThink(markdown) {
  const parts = []
  const answer = String(markdown ?? '').replace(/<think>([\s\S]*?)(?:<\/think>|$)/g, (_, inner) => (parts.push(inner.trim()), ''))
  return { thinking: parts.filter(Boolean).join('\n\n') || null, answer: answer.trim() }
}

/** [1] or [example.com] linking to that site: a source marker, not prose. */
export const isPill = (label, url) => /^\d+$/.test(label.replace(/^\[|\]$/g, '').trim()) || label.replace(/^\[|\]$/g, '').trim().toLowerCase().replace(/^www\./, '') === hostOfUrl(url).replace(/^www\./, '')

/** Plain prose for brand matching: citation pills are sources, not mentions. */
export function markdownToText(markdown) {
  return splitThink(markdown).answer
    .replace(/!\[[^\]]*\]\([^)\s]*\)/g, '')
    .replace(/\[((?:[^[\]]|\[[^\]]*\])*)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, url) => (isPill(label, url) ? '' : label))
    .replace(/\*\*|__|`/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^(\s*)[*+-]\s+/gm, '$1')
}

/** Cited pages: safe, without tracking parameters or fragments, once each, in the engine's order. */
export function citationsFrom(list) {
  const out = new Map()
  for (const item of list ?? []) {
    const safe = safeHttpUrl(item?.url)
    if (!safe || safe.length > 4096) continue
    const url = new URL(safe)
    url.hash = ''
    for (const key of [...url.searchParams.keys()]) if (/^(utm_.*|gclid|fbclid|msclkid)$/i.test(key)) url.searchParams.delete(key)
    const title = typeof item.title === 'string' ? item.title.replaceAll('\0', '').slice(0, 300) : null
    const seen = out.get(url.href)
    if (seen) seen.title ??= title
    else out.set(url.href, { url: url.href, domain: url.hostname, title, position: out.size + 1 })
  }
  return [...out.values()]
}

const dateOf = (v) => (v ? Date.parse(String(v).replace(' +00:00', 'Z').replace(/^(\d{4}-\d\d-\d\d) /, '$1T')) || null : null)

function answerOf(markdown, sources, extra = {}) {
  const md = markdown ? String(markdown).replaceAll('\0', '').slice(0, 400_000) : ''
  const text = md ? markdownToText(md).trim() : ''
  return { markdown: text ? md : null, text, citations: citationsFrom(sources), ...extra }
}

/** A scraper or SERP result as { markdown (null: no answer), text, citations, collectedAt }, or null when unreadable. */
export function parseScraperAnswer(raw, engine) {
  if (raw === null || raw === undefined) return answerOf(null, [], { collectedAt: null })
  if (typeof raw !== 'object') return null
  if (engine === 'google_ai_overview' || engine === 'google_ai_mode') {
    const box = (Array.isArray(raw.items) ? raw.items : []).find((it) => it?.type === 'ai_overview')
    const md = typeof box?.markdown === 'string' ? withProductCards(box.markdown, box.items ?? []) : null
    const linked = md ? [...md.matchAll(/(?<!!)\[(?:[^[\]]|\[[^\]]*\])*\]\((https?:\/\/[^)\s]+)\)/g)].map(([, url]) => ({ url })).filter(({ url }) => !/^https?:\/\/([a-z0-9-]+\.)*google\.com\//i.test(url)) : []
    return answerOf(md, [...(box?.references ?? []), ...(box?.items ?? []).flatMap((it) => it?.references ?? []), ...linked], { collectedAt: dateOf(raw.datetime) })
  }
  return answerOf(typeof raw.markdown === 'string' ? raw.markdown : null, Array.isArray(raw.sources) ? raw.sources : [], { collectedAt: dateOf(raw.datetime) })
}

/** A shopping element's product card: [![name](image)](product page). */
const CARD = /\[!\[([^\]]*)\]\([^)\s]*\)\]\([^)\s]*\)\s*/g

/** AI Mode's product cards sit in a shopping element (the answer's text with the cards in place), not the answer: each
 * goes back as its product and store, which the answer shows, so brands there count (OpenSEO's withProductCards). */
export function withProductCards(markdown, elements) {
  for (const el of elements) {
    if (el?.type !== 'ai_overview_shopping' || typeof el.markdown !== 'string') continue
    markdown = markdown.replace(el.markdown.replace(CARD, ''), () => {
      let i = 0
      // Cards and products come in one order; a card's name is HTML-escaped, so the product's title wins.
      return el.markdown.replace(CARD, (_, name) => {
        const p = el.items?.[i++]
        return `**${p?.title ?? name}**${p?.seller ? ` · ${p.seller}` : ''}\n\n`
      })
    })
  }
  return markdown
}

/** An LLM Responses result: message sections are the answer, their annotations the cited pages. */
export function parseLlmResponse(result) {
  const sections = (result?.items ?? []).filter((it) => it?.type === 'message').flatMap((it) => it.sections ?? [])
  const notes = sections.flatMap((s) => s?.annotations ?? [])
  // Perplexity can leave its annotations empty and list the pages it read (its numbered sources) in search_results.
  return answerOf(sections.map((s) => (typeof s?.text === 'string' ? s.text : '')).filter(Boolean).join('\n\n'), notes.length ? notes : result?.search_results ?? [], {
    collectedAt: dateOf(result?.datetime),
    fanOut: (result?.fan_out_queries ?? []).filter((q) => typeof q === 'string').slice(0, 20),
    webSearch: Boolean(result?.web_search),
    modelName: typeof result?.model_name === 'string' ? result.model_name : null,
  })
}

// ---- brands ----

/** Whether a host is a brand's domain or one of its subdomains. */
export function ownedDomain(host, domain) {
  const h = String(host ?? '').toLowerCase().replace(/^www\./, '')
  const d = String(domain ?? '').toLowerCase().replace(/^www\./, '')
  return Boolean(d) && (h === d || h.endsWith(`.${d}`))
}

/** Where names appear as whole words, ignoring case and accents; URLs and e-mail addresses are blanked first (same length). */
export function mentionSpans(text, names) {
  const prose = String(text ?? '').replace(/(?:https?:\/\/|www\.)[^\s<>]+|[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/giu, (v) => ' '.repeat(v.length))
  let normalized = ''
  const starts = []
  const ends = []
  let offset = 0
  for (const ch of prose) {
    const d = ch.normalize('NFD').replace(/\p{M}/gu, '')
    normalized += d
    for (let i = 0; i < d.length; i++) starts.push(offset), ends.push(offset + ch.length)
    offset += ch.length
  }
  const found = new Map()
  for (const name of new Set(names.map((n) => String(n ?? '').trim()).filter((n) => n.length >= 2))) {
    const escaped = name.normalize('NFD').replace(/\p{M}/gu, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
    for (const m of normalized.matchAll(new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])${escaped}(?![\\p{L}\\p{M}\\p{N}_])`, 'giu'))) {
      const s = { start: starts[m.index], end: ends[m.index + m[0].length - 1] }
      found.set(`${s.start}:${s.end}`, s)
    }
  }
  const spans = [...found.values()].sort((a, b) => a.start - b.start || b.end - a.end)
  return spans.filter((s, i) => !spans.slice(0, i).some((o) => o.start <= s.start && o.end >= s.end))
}

/** "www.acme.co.uk" → "acme"; subdomains and non-domains → null. */
function rootStem(value) {
  const host = bareDomain(value)
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return null
  const parts = host.split('.')
  const suffix = parts.length >= 3 && parts.at(-1).length === 2 && /^(co|com|org|net|ac|gov|edu|ne|or|gv)$/.test(parts.at(-2)) ? 2 : 1
  return parts.length === suffix + 1 ? parts[0] : null
}

export const brandLabel = (brand) => String(brand?.name ?? '').trim() || String(brand?.domain ?? '')

/** What counts as naming a brand: its name, domain, "acme" for a brand called acme.com, and other spellings. */
export function brandNames(brand) {
  const label = brandLabel(brand)
  const stem = rootStem(label)
  return [label, brand.domain, stem && stem === rootStem(brand.domain) ? stem : null, ...(brand.aliases ?? [])].filter(Boolean)
}

/** Mentioned: named in the prose. Cited: a cited page is on its domain. firstMention: where it is first named. */
export function matchBrand(answer, brand) {
  const spans = mentionSpans(answer.text, brandNames(brand))
  return { mentioned: spans.length > 0, cited: answer.citations.some((c) => ownedDomain(c.domain, brand.domain)), firstMention: spans[0]?.start ?? null }
}

/** A prompt that names the brand always gets it named, so rates leave it out. */
export function promptIsBranded(prompt, brand) {
  if (!brand?.domain) return false
  if (mentionSpans(prompt, brandNames(brand).filter((n) => n !== brand.domain)).length) return true
  // Domain labels must end here: acme.com.evil.example is another site.
  const domain = brand.domain.replace(/^www\./i, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_-])${domain}(?![\\p{L}\\p{M}\\p{N}_.-])`, 'iu').test(prompt)
}

export const brandResults = (answer, brands) => brands.map((b) => ({ name: brandLabel(b), domain: b.domain, own: Boolean(b.own), ...matchBrand(answer, b) }))

// ---- prompt text ----

export const normalizeSuggestion = (text) => String(text ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
/** Lowercase words, a trailing plural "s" dropped: "CRM tools" and "crm tool" read the same. */
export const words = (text) => normalizeSuggestion(text).replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean).map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))

/** A short stable hash, for cache keys built from long text. */
export function hash(text) {
  let a = 0x811c9dc5
  let b = 0x01000193
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 16777619)
    b = Math.imul(b ^ text.charCodeAt(i), 2246822519)
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36)
}
