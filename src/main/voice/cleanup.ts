/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Dictation clean-up without a model (MV-15): the text a recognizer heard,
// made ready to type. Fixed rules, in order: spoken formatting ("new line",
// "bullet point"), fillers (um, uh), repeated little words ("the the"),
// taken-back words ("scratch that", "three, no wait, four"), spoken email
// addresses and percentages, learned words, names as the page spells them,
// then the fit with the field (spacing and capitals around the caret, one
// line, no full stop on a search line).
//
// Every word-changing stage passes a guard: it may drop words and put back
// words it already had, and only the stages that make new words (an email
// address, a learned spelling, a name) may add those. A stage that breaks
// the rule is undone, so a bad rule can never glue words together or invent
// one. Rules cover English and Dutch; other languages get the
// language-neutral ones. Pure: no Electron, unit-tested
// (tests/voiceCleanup.test.ts) and scored on a replay set
// (tests/fixtures/dictation/replay.json).

/** A word the person taught Atelier by correcting it (MV-17): `from` (lower case, one to three words) is typed as `to`. */
export interface LearnedWord {
  from: string
  to: string
}

/** How the person writes on one site, learned from their corrections (MV-17). */
export interface SiteHabits {
  /** They take the full stop off the end. */
  noFinalStop: boolean
  /** They start with a small letter. */
  lowerStart: boolean
}

export interface CleanupContext {
  /** The field's text before the caret (its end is enough), or null when unknown. */
  before: string | null
  /** The field's text after the caret (its start is enough), or null when unknown. */
  after: string | null
  /** One line only: an input, not a text area or an editor. */
  singleLine: boolean
  /** A search, subject, title or address line: no full stop at the end. */
  noFinalStop: boolean
  /** Names as the page spells them (MV-16). */
  names: readonly string[]
  /** Words learned from corrections. */
  learned: readonly LearnedWord[]
  /** This site's habits, or null. */
  habits: SiteHabits | null
  /** The language listened in ('en', 'nl', …); rules that only fit one language are left out of others. */
  language: string
}

export interface CleanupResult {
  text: string
  /** The stages that changed the text, for the log (never the text). */
  stages: string[]
}

// ── pieces: the text as words and the separators around them ──

/** A word: letters and digits, with apostrophes, hyphens and inner dots or @ (e-mail, don't, 3.5, gmail.com). */
const WORD = /[\p{L}\p{N}](?:[\p{L}\p{N}'’_-]|[.@](?=[\p{L}\p{N}]))*/gu

interface Pieces {
  /** seps[i] comes before words[i]; the last separator follows the last word. */
  seps: string[]
  words: string[]
}

function split(text: string): Pieces {
  const seps: string[] = []
  const words: string[] = []
  let at = 0
  for (const m of text.matchAll(WORD)) {
    seps.push(text.slice(at, m.index))
    words.push(m[0])
    at = (m.index ?? 0) + m[0].length
  }
  seps.push(text.slice(at))
  return { seps, words }
}

function join(p: Pieces): string {
  let out = p.seps[0] ?? ''
  for (let i = 0; i < p.words.length; i++) out += p.words[i] + (p.seps[i + 1] ?? '')
  return out
}

const SENTENCE_END = /[.!?…]/
const lower = (s: string): string => s.toLocaleLowerCase()

/**
 * The separator left when the words between two separators go: a sentence
 * end wins, then a newline. Commas go: around a dropped word they were the
 * recognizer's pause ("we should, uh, meet").
 */
function mergeSeps(left: string, right: string, atStart: boolean, atEnd: boolean): string {
  // A dictated bullet stays with the word that follows ("bullet point, um, milk"), after any sentence end before it.
  if (/(?:^|\n)- $/.test(left) && !atEnd) return `${left.replace(/[^\n.!?…]/g, '')}- `
  if (atStart) return (left + right).replace(/[^\n]/g, '')
  const lp = left.replace(/\s/g, '')
  const rp = right.replace(/\s/g, '')
  const newline = right.includes('\n') ? right.replace(/[^\n]/g, '') : left.includes('\n') ? left.replace(/[^\n]/g, '') : ''
  let punct = ''
  if (SENTENCE_END.test(rp)) punct = rp.replace(/[^.!?…]/g, '')
  else if (SENTENCE_END.test(lp)) punct = lp.replace(/[^.!?…]/g, '')
  else if (/[;:]/.test(lp)) punct = lp.replace(/[^;:]/g, '').slice(0, 1)
  if (atEnd) return punct + newline
  return punct + (newline || ' ')
}

/** Removes words [from, to) and joins the separators on either side. */
function removeWords(p: Pieces, from: number, to: number): void {
  if (to <= from) return
  const atStart = from === 0 && p.seps[0]?.trim() === ''
  const atEnd = to === p.words.length
  const merged = mergeSeps(p.seps[from] ?? '', p.seps[to] ?? '', atStart, atEnd)
  p.words.splice(from, to - from)
  p.seps.splice(from, to - from + 1, merged)
}

/** Whether the word at i starts a sentence (the text, or after a sentence end or a newline). */
function startsSentence(p: Pieces, i: number): boolean {
  if (i === 0) return true
  const sep = p.seps[i] ?? ''
  return SENTENCE_END.test(sep) || sep.includes('\n')
}

// ── the guard ──

const wordsOf = (text: string): string[] => [...text.matchAll(WORD)].map((m) => lower(m[0]))

/**
 * Whether `after` only drops words of `before` and puts back words it had
 * (in any case), apart from new words `allowNew` accepts. A stage that
 * glues two words into one, splits one, or invents one fails.
 */
export function keepsWords(before: string, after: string, allowNew: (word: string) => boolean = () => false): boolean {
  const had = new Map<string, number>()
  for (const w of wordsOf(before)) had.set(w, (had.get(w) ?? 0) + 1)
  for (const w of wordsOf(after)) {
    const n = had.get(w) ?? 0
    if (n > 0) had.set(w, n - 1)
    else if (!allowNew(w)) return false
  }
  return true
}

// ── word lists ──

/** Fillers in any language Atelier knows; `er` and `erm` only in English (Dutch `er` means "there"). */
const FILLERS = new Set(['um', 'umm', 'ummm', 'uh', 'uhh', 'uhm', 'uhmm', 'hmm', 'hmmm', 'mm', 'mmm', 'ehm', 'ehmm', 'eh', 'ehh', 'euh', 'öhm', 'ähm'])
const ENGLISH_FILLERS = new Set(['er', 'erm', 'errr'])

/** Little words that are never said twice on purpose ("the the"); "that that" and Dutch "dat dat" are real, so they aren't here. */
const NO_REPEAT = new Set([
  'the', 'a', 'an', 'i', 'to', 'of', 'and', 'in', 'on', 'for', 'with', 'at', 'it', 'we', 'you', 'my', 'our', 'your', 'they', 'but', 'or', 'so', 'if', 'as', 'from', 'by', 'about',
  'de', 'het', 'een', 'ik', 'je', 'jij', 'wij', 'en', 'van', 'op', 'met', 'voor', 'te', 'naar', 'aan', 'om', 'bij', 'maar', 'of', 'als', 'mijn', 'ons', 'onze', 'jouw', 'uw',
])

/**
 * "Scratch that": the sentence so far (or, said at the start of one, the
 * sentence before) goes. Only "scratch that" works mid-sentence, and not
 * where it is plain English ("scratch that itch"); the others mean something
 * else inside a sentence ("please delete that", "laat maar zien"), so they
 * count only as a sentence of their own: at its start, before a pause or the end.
 */
const SCRATCH = [['scratch', 'that'], ['delete', 'that'], ['strike', 'that'], ['schrap', 'dat'], ['streep', 'dat', 'door'], ['laat', 'maar']]
const SCRATCH_ANYWHERE = 'scratch that'
/** Words after "scratch that" that make it plain English rather than a command. */
const SCRATCH_LITERAL = new Set(['itch', 'off', 'out', 'surface', 'part', 'one', 'up', 'record', 'disc', 'paint', 'car', 'screen', 'lottery', 'ticket', 'card'])

/** "three, no wait, four": one word swapped for the next. */
const SWAP = [['no', 'wait'], ['wait', 'no'], ['i', 'mean'], ['sorry', 'i', 'mean'], ['nee', 'wacht'], ['wacht', 'nee'], ['ik', 'bedoel'], ['sorry', 'ik', 'bedoel']]

/** Words a spoken "new line" can't follow ("our new line of shoes"). */
const DETERMINERS = new Set(['a', 'an', 'the', 'our', 'my', 'your', 'his', 'her', 'their', 'its', 'this', 'that', 'de', 'het', 'een', 'onze', 'ons', 'mijn', 'jouw', 'zijn', 'haar', 'hun', 'deze', 'die', 'dit'])

const FORMATTING: Array<{ words: string[]; insert: string }> = [
  { words: ['new', 'paragraph'], insert: '\n\n' },
  { words: ['nieuwe', 'alinea'], insert: '\n\n' },
  { words: ['new', 'line'], insert: '\n' },
  { words: ['next', 'line'], insert: '\n' },
  { words: ['nieuwe', 'regel'], insert: '\n' },
  { words: ['bullet', 'point'], insert: '\n- ' },
  { words: ['opsommingsteken'], insert: '\n- ' },
]

const NUMBER_WORDS = new Set([
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety', 'hundred', 'thousand',
  'nul', 'twee', 'drie', 'vier', 'vijf', 'zes', 'zeven', 'acht', 'negen', 'tien', 'elf', 'twaalf', 'dertien', 'veertien', 'vijftien', 'zestien', 'zeventien', 'achttien', 'negentien', 'twintig', 'dertig', 'veertig', 'vijftig', 'zestig', 'zeventig', 'tachtig', 'negentig', 'honderd', 'duizend',
])

/** Common words that are never someone's name, so a page's capitalised "The" or "Meeting" isn't used as one. */
const COMMON = new Set([
  ...NO_REPEAT, ...DETERMINERS, ...NUMBER_WORDS,
  'is', 'are', 'was', 'be', 'have', 'has', 'had', 'do', 'not', 'no', 'yes', 'all', 'new', 'more', 'home', 'search', 'sign', 'log', 'menu', 'help', 'about', 'contact', 'more', 'next', 'back', 'today', 'tomorrow', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
  'meeting', 'send', 'reply', 'share', 'edit', 'view', 'open', 'close', 'save', 'cancel', 'delete', 'settings', 'account', 'message', 'messages', 'inbox', 'chat', 'call', 'mark', 'will', 'bill', 'rose', 'grace', 'hope', 'joy', 'dawn', 'faith',
  'niet', 'geen', 'ja', 'nee', 'wel', 'ook', 'nog', 'al', 'is', 'zijn', 'was', 'heb', 'heeft', 'hebben', 'nieuw', 'zoeken', 'inloggen', 'vandaag', 'morgen', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag', 'zondag',
])

/** Words a sentence goes on with: a capital the recognizer put on the first one is dropped when the field is mid-sentence. */
const CONTINUING = new Set([
  'the', 'a', 'an', 'and', 'but', 'so', 'or', 'then', 'to', 'it', 'we', 'you', 'they', 'this', 'that', 'there', 'which', 'because', 'if', 'when', 'with', 'for', 'in', 'on', 'at', 'of', 'my', 'our', 'your', 'he', 'she', 'his', 'her', 'their', 'also', 'not', 'is', 'are', 'was', 'will', 'can',
  'go', 'get', 'make', 'take', 'see', 'come', 'do', 'have', 'be', 'send', 'call', 'check', 'let', 'give', 'find', 'tell', 'ask', 'use', 'try', 'keep', 'put', 'look', 'think', 'know', 'want', 'need', 'like', 'add', 'buy', 'pay', 'meet', 'start', 'stop', 'finish', 'write', 'read', 'book', 'please', 'maybe', 'just', 'still', 'all', 'some', 'more',
  'de', 'het', 'een', 'en', 'maar', 'dus', 'of', 'dan', 'te', 'ik', 'je', 'jij', 'we', 'wij', 'zij', 'ze', 'hij', 'dat', 'die', 'dit', 'er', 'want', 'omdat', 'als', 'met', 'voor', 'in', 'op', 'van', 'mijn', 'onze', 'ook', 'niet', 'is', 'zijn', 'wordt',
  'ga', 'gaan', 'kom', 'komen', 'doe', 'doen', 'heb', 'hebben', 'maak', 'maken', 'zie', 'zien', 'stuur', 'sturen', 'bel', 'bellen', 'kijk', 'kijken', 'wil', 'willen', 'moet', 'moeten', 'kan', 'kunnen', 'graag', 'misschien', 'even', 'nog', 'alle', 'meer',
  // When: small words in both languages (weekdays and months stay capitalised in English, so they aren't here).
  'today', 'tomorrow', 'tonight', 'yesterday', 'now', 'later', 'soon', 'here', 'again', 'too', 'first', 'next', 'last', 'every',
  'vandaag', 'morgen', 'vanavond', 'gisteren', 'nu', 'straks', 'hier', 'weer', 'eerst', 'volgende', 'vorige', 'elke', 'iedere',
])

/** A small or everyday word (articles, pronouns, common verbs, days): never one to learn a fixed spelling for (MV-17). */
export function isCommonWord(word: string): boolean {
  const w = lower(word)
  return COMMON.has(w) || CONTINUING.has(w) || NO_REPEAT.has(w)
}

const TLDS = new Set(['com', 'nl', 'org', 'net', 'io', 'be', 'de', 'eu', 'co', 'uk', 'dev', 'app', 'ai', 'fr', 'es', 'it', 'edu', 'gov', 'info', 'me', 'us', 'ch', 'at', 'se', 'no', 'dk', 'fi', 'pl'])

/** Mail services whose addresses are safe to recognise without the word "email" nearby. */
const MAIL_DOMAINS = new Set(['gmail', 'googlemail', 'outlook', 'hotmail', 'live', 'msn', 'icloud', 'me', 'yahoo', 'proton', 'protonmail', 'pm', 'gmx', 'ziggo', 'kpnmail', 'kpnplanet', 'xs4all', 'planet', 'telenet', 'hey', 'fastmail', 'zoho', 'aol', 'web', 'mail'])

/** Words that say an address follows ("my email is …"). */
const MAIL_CUES = /\b(?:e-?mail|mail|mailen|mailadres|address|adres)\b/i

const isNumber = (w: string): boolean => /^\d+(?:[.,]\d+)?$/.test(w) || NUMBER_WORDS.has(lower(w))
const isCapitalised = (w: string): boolean => /^\p{Lu}/u.test(w)
const isAllLower = (w: string): boolean => w === lower(w)
const capitalise = (w: string): string => (w ? w[0]!.toLocaleUpperCase() + w.slice(1) : w)

function matchAt(p: Pieces, i: number, phrase: readonly string[]): boolean {
  for (let k = 0; k < phrase.length; k++) if (lower(p.words[i + k] ?? '') !== phrase[k]) return false
  return true
}

/** Whether nothing but spaces separates the words of a phrase starting at i (a comma or a full stop splits it). */
function tight(p: Pieces, i: number, length: number): boolean {
  for (let k = 1; k < length; k++) if ((p.seps[i + k] ?? '').trim() !== '') return false
  return true
}

// ── the stages ──

function spokenFormatting(p: Pieces, oneLine: boolean): void {
  for (let i = 0; i < p.words.length; i++) {
    const rule = FORMATTING.find((f) => matchAt(p, i, f.words) && tight(p, i, f.words.length))
    if (!rule) continue
    if (i > 0 && DETERMINERS.has(lower(p.words[i - 1]!))) continue
    const end = i + rule.words.length
    // Punctuation the recognizer put around the spoken command goes; a sentence end before it stays.
    const left = p.seps[i] ?? ''
    const keep = i === 0 ? '' : left.replace(/[^.!?…]/g, '')
    // A one-line field has no lines: the command is only taken out.
    const insert = oneLine ? (i === 0 ? '' : ' ') : i === 0 && rule.insert.startsWith('\n- ') ? '- ' : rule.insert
    p.words.splice(i, end - i)
    p.seps.splice(i, end - i + 1, keep + insert)
    // The line after starts with a capital.
    if (!oneLine && p.words[i] && isAllLower(p.words[i]!) && !insert.endsWith('- ')) p.words[i] = capitalise(p.words[i]!)
    i--
  }
}

function fillers(p: Pieces, language: string): void {
  for (let i = 0; i < p.words.length; i++) {
    const w = lower(p.words[i]!)
    if (FILLERS.has(w) || (language === 'en' && ENGLISH_FILLERS.has(w))) {
      removeWords(p, i, i + 1)
      i--
    }
  }
}

function repeats(p: Pieces): void {
  for (let i = 1; i < p.words.length; i++) {
    const w = lower(p.words[i]!)
    if (w === lower(p.words[i - 1]!) && NO_REPEAT.has(w) && (p.seps[i] ?? '').trim() === '') {
      removeWords(p, i, i + 1)
      i--
    }
  }
}

function sentenceStart(p: Pieces, i: number): number {
  let s = i
  while (s > 0 && !startsSentence(p, s)) s--
  return s
}

function takeBacks(p: Pieces): void {
  // "Scratch that": the sentence so far, or the one before when it starts a sentence.
  for (let i = 0; i < p.words.length; i++) {
    const phrase = SCRATCH.find((s) => matchAt(p, i, s) && tight(p, i, s.length))
    if (!phrase) continue
    const end = i + phrase.length
    const alone = end === p.words.length || /[.,!?;:…\n]/.test(p.seps[end] ?? '')
    if (phrase.join(' ') === SCRATCH_ANYWHERE) {
      if (!alone && SCRATCH_LITERAL.has(lower(p.words[end] ?? ''))) continue
    } else if (!alone || !startsSentence(p, i)) continue
    let from = sentenceStart(p, i)
    if (from === i && i > 0) from = sentenceStart(p, i - 1)
    removeWords(p, from, end)
    // What follows starts a sentence now.
    if (p.words[from] && startsSentence(p, from) && isAllLower(p.words[from]!)) p.words[from] = capitalise(p.words[from]!)
    i = from - 1
  }
  // "at three no wait four": the word before is replaced by the word after, when both are numbers or both names.
  for (let i = 1; i < p.words.length; i++) {
    const phrase = SWAP.find((s) => matchAt(p, i, s) && tight(p, i, s.length))
    if (!phrase) continue
    const prev = p.words[i - 1]!
    const nextAt = i + phrase.length
    const next = p.words[nextAt]
    if (!next) continue
    const after = p.seps[nextAt + 1] ?? ''
    const ends = nextAt + 1 === p.words.length || /[.,!?;:…\n]/.test(after)
    const numbers = isNumber(prev) && isNumber(next)
    const names = isCapitalised(prev) && isCapitalised(next) && !COMMON.has(lower(next))
    // A number may go on ("four o'clock"); a name must end the phrase.
    if (!numbers && !(names && ends)) continue
    // Keep the separator before the taken-back word; drop it, the phrase and the pause after.
    p.words.splice(i - 1, nextAt - i + 2, next)
    p.seps.splice(i, nextAt - i + 1)
    i -= 1
  }
}

/** Spoken addresses ("anna dot devries at gmail dot com") and percentages ("50 percent"). */
function emailsAndPercent(p: Pieces): { made: Set<string> } {
  const made = new Set<string>()
  const AT = new Set(['at', 'apenstaartje'])
  const DOT = new Set(['dot', 'punt'])
  for (let i = 0; i < p.words.length; i++) {
    if (!AT.has(lower(p.words[i]!)) || i === 0) continue
    // The domain: word (dot word)+, ending in a known top-level domain.
    let j = i + 1
    const domain: string[] = []
    while (p.words[j] && /^[\p{L}\p{N}-]+$/u.test(p.words[j]!)) {
      domain.push(lower(p.words[j]!))
      if (p.words[j + 1] && DOT.has(lower(p.words[j + 1]!)) && tight(p, j, 2) && tight(p, j + 1, 2)) j += 2
      else break
    }
    if (domain.length < 2 || !TLDS.has(domain.at(-1)!)) continue
    // The name: word (dot word)* right before "at", nothing but spaces between.
    let s = i - 1
    const name: string[] = [lower(p.words[s]!)]
    while (s >= 2 && DOT.has(lower(p.words[s - 1]!)) && tight(p, s - 2, 3)) {
      name.unshift(lower(p.words[s - 2]!))
      s -= 2
    }
    if (!tight(p, s, i - s + 1) || !tight(p, i, j - i + 1)) continue
    if (!name.every((n) => /^[\p{L}\p{N}_-]+$/u.test(n))) continue
    // "anna dot de vries at …": a spoken name with a space in it can't be told; it stays as said rather than half an address.
    if (s >= 2 && DOT.has(lower(p.words[s - 2]!)) && tight(p, s - 2, 3)) continue
    // "look at google dot com" is not an address: a known mail service, a dotted name or the word "email" nearby makes it one.
    const cue = MAIL_CUES.test(p.words.slice(Math.max(0, s - 6), s).join(' '))
    if (!MAIL_DOMAINS.has(domain[0]!) && name.length < 2 && !cue) continue
    if (COMMON.has(name[0]!) && name.length < 2) continue
    const address = `${name.join('.')}@${domain.join('.')}`
    made.add(address)
    p.words.splice(s, j - s + 1, address)
    p.seps.splice(s + 1, j - s)
    i = s
  }
  for (let i = 1; i < p.words.length; i++) {
    const w = lower(p.words[i]!)
    if ((w === 'percent' || w === 'procent') && /^\d+(?:[.,]\d+)?$/.test(p.words[i - 1]!) && tight(p, i - 1, 2)) {
      const made1 = `${p.words[i - 1]}%`
      p.words.splice(i - 1, 2, made1)
      p.seps.splice(i, 1)
      // The % isn't a word character, so the guard sees the number only.
      i--
    }
  }
  return { made }
}

function learnedWords(p: Pieces, learned: readonly LearnedWord[]): Set<string> {
  const made = new Set<string>()
  if (!learned.length) return made
  const rules = learned
    .map((l) => ({ from: lower(l.from).split(/\s+/).filter(Boolean), to: l.to }))
    .filter((r) => r.from.length > 0 && r.from.length <= 3 && r.to.trim())
    .sort((a, b) => b.from.length - a.from.length)
  for (let i = 0; i < p.words.length; i++) {
    const rule = rules.find((r) => matchAt(p, i, r.from) && tight(p, i, r.from.length))
    if (!rule) continue
    let to = rule.to
    // A learned small-letter word still starts a sentence with a capital.
    if (startsSentence(p, i) && isAllLower(to)) to = capitalise(to)
    const end = i + rule.from.length
    p.words.splice(i, end - i, to)
    p.seps.splice(i + 1, end - i - 1)
    for (const w of wordsOf(to)) made.add(w)
  }
  return made
}

/** Edit distance, capped: anything past `max` counts as max + 1. */
export function distance(a: string, b: string, max = 2): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    let best = i
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
      cur.push(v)
      if (v < best) best = v
    }
    if (best > max) return max + 1
    prev = cur
  }
  return prev[b.length]!
}

/** Names the page spells differently from the recognizer ("Nick" while "Nik Patel" is on screen) take the page's spelling. */
function pageNames(p: Pieces, names: readonly string[]): Set<string> {
  const made = new Set<string>()
  const usable = names.filter((n) => n.length >= 3 && isCapitalised(n) && !COMMON.has(lower(n)))
  if (!usable.length) return made
  const exact = new Set(usable.map(lower))
  for (let i = 0; i < p.words.length; i++) {
    const w = p.words[i]!
    // A sentence's first word has a capital anyway ("Dear", "Thanks"): only a capital mid-sentence says it's a name.
    if (w.length < 3 || !isCapitalised(w) || exact.has(lower(w)) || COMMON.has(lower(w)) || startsSentence(p, i)) continue
    const max = w.length <= 5 ? 1 : 2
    let best: string | null = null
    let bestD = max + 1
    let tie = false
    for (const n of usable) {
      if (lower(n[0]!) !== lower(w[0]!)) continue
      const d = distance(lower(w), lower(n), max)
      if (d < bestD) {
        best = n
        bestD = d
        tie = false
      } else if (d === bestD && best && lower(best) !== lower(n)) tie = true
    }
    if (best && bestD <= max && !tie) {
      p.words[i] = best
      made.add(lower(best))
    }
  }
  return made
}

/**
 * After words went, each sentence starts with a capital again, and stray
 * punctuation is tidied. `midSentence`: the field goes on from a sentence,
 * so the first word gets no capital the recognizer didn't give it.
 */
function tidy(text: string, midSentence: boolean): string {
  let out = text
    .replace(/[ \t]+/g, ' ')
    .replace(/ +([,.;:!?…])/g, '$1')
    .replace(/([,;:])(?:\s*[,;:])+/g, '$1')
    .replace(/,\s*([.!?…])/g, '$1')
    .replace(/^[\s,;:]+(?=\S)/, (m) => m.replace(/[^\n]/g, ''))
    .replace(/ *\n */g, '\n')
  const p = split(out)
  for (let i = 0; i < p.words.length; i++) {
    if (i === 0 && midSentence && !(p.seps[0] ?? '').includes('\n')) continue
    if (startsSentence(p, i) && /^\p{Ll}[\p{Ll}'’-]*$/u.test(p.words[i]!)) p.words[i] = capitalise(p.words[i]!)
  }
  out = join(p)
  return out.replace(/\s+$/, (m) => m.replace(/[^\n]/g, ''))
}

function applyHabits(text: string, habits: SiteHabits | null): string {
  if (!habits) return text
  let out = text
  if (habits.noFinalStop) out = out.replace(/\.(\s*)$/, '$1')
  if (habits.lowerStart) out = out.replace(/^(\s*)(\p{Lu})(?=\p{Ll})/u, (_m, s: string, c: string) => s + c.toLocaleLowerCase())
  return out
}

/** Whether text typed after `before` starts a sentence (an empty field, a sentence end or a new line). */
function opensSentence(before: string): boolean {
  const trimmed = before.replace(/[ \t]+$/, '')
  return trimmed === '' || /[.!?…]["'”’)]*$/.test(trimmed) || /\n$/.test(before)
}

/** The text placed at the caret: spacing and capitals that fit what is already there. */
export function fitToField(text: string, ctx: Pick<CleanupContext, 'before' | 'after' | 'singleLine' | 'noFinalStop'> & { habits?: SiteHabits | null }): string {
  let out = text
  if (ctx.singleLine) out = out.replace(/\s*\n+\s*(?:- )?/g, ' ').trim()
  if (ctx.noFinalStop) out = out.replace(/\.$/, '')
  const before = ctx.before ?? null
  const after = ctx.after ?? ''
  if (before !== null) {
    const trimmed = before.replace(/[ \t]+$/, '')
    const sentence = opensSentence(before)
    const first = /^[\s]*([\p{L}][\p{L}'’-]*)/u.exec(out)?.[1] ?? ''
    // A site where the person starts with a small letter keeps it, even at the start.
    if (sentence && !ctx.habits?.lowerStart) out = out.replace(/^(\s*)(\p{Ll})/u, (_m, s: string, c: string) => s + c.toLocaleUpperCase())
    else if (/[\p{L}\p{N},;:]$/u.test(trimmed) && first && CONTINUING.has(lower(first)) && /^\p{Lu}\p{Ll}*$/u.test(first)) out = out.replace(first, lower(first))
    // A space between the text before and the dictation, unless one is already there or the text opens something.
    const needsSpace = before !== '' && !/\s$/.test(before) && !/[(\[{"'“‘@#/]$/.test(before) && /^[\p{L}\p{N}("'“‘-]/u.test(out)
    if (/^- /.test(out) && before !== '' && !/\n$/.test(before)) out = `\n${out}`
    else if (needsSpace) out = ` ${out}`
  }
  if (after) {
    // Mid-sentence: no full stop before a small letter (with or without a space first), and a space before the words that follow.
    const next = after.replace(/^[ \t]+/, '')
    if (/^\p{Ll}/u.test(next)) out = out.replace(/\.$/, '')
    if (/^[.,;:!?]/.test(next)) out = out.replace(/[.]$/, '')
    if (/^[\p{L}\p{N}]/u.test(after) && !/\s$/.test(out)) out = `${out} `
  }
  return out
}

const DEFAULTS: CleanupContext = { before: null, after: null, singleLine: false, noFinalStop: false, names: [], learned: [], habits: null, language: 'en' }

/** The language code a locale or language setting stands for ('nl-NL' → 'nl'). */
export function languageOf(locale: string | null | undefined): string {
  return lower(locale ?? 'en').split(/[-_]/)[0] || 'en'
}

/** Cleans one dictation; `ctx` says where it goes. With `tidy` off only the fit with the field is applied. */
export function cleanDictation(raw: string, ctx: Partial<CleanupContext> = {}, o: { tidy?: boolean } = {}): CleanupResult {
  const c = { ...DEFAULTS, ...ctx }
  const stages: string[] = []
  let text = raw.replace(/\s+/g, ' ').trim()
  if (!text) return { text: '', stages }
  const step = (name: string, run: (p: Pieces) => Set<string> | void, allow: (w: string, made: Set<string>) => boolean = () => false): void => {
    const p = split(text)
    const made = run(p) ?? new Set<string>()
    const next = join(p)
    if (next === text) return
    // Nothing that had words may come out empty, and no stage may glue, split or invent words.
    if ((wordsOf(text).length > 0 && wordsOf(next).length === 0) || !keepsWords(text, next, (w) => allow(w, made))) return
    text = next
    stages.push(name)
  }
  if (o.tidy !== false) {
    step('formatting', (p) => spokenFormatting(p, c.singleLine))
    step('fillers', (p) => fillers(p, c.language))
    step('repeats', repeats)
    step('take-backs', takeBacks)
    step('addresses', (p) => emailsAndPercent(p).made, (w, made) => made.has(w))
    step('learned', (p) => learnedWords(p, c.learned), (w, made) => made.has(w))
    step('names', (p) => pageNames(p, c.names), (w, made) => made.has(w))
    const tidied = tidy(text, c.before !== null && !opensSentence(c.before))
    if (tidied !== text && keepsWords(text, tidied)) {
      text = tidied
      stages.push('tidy')
    }
    const habits = applyHabits(text, c.habits)
    if (habits !== text) {
      text = habits
      stages.push('habits')
    }
  }
  const fitted = fitToField(text, c)
  if (fitted !== text) stages.push('fit')
  return { text: fitted, stages }
}
