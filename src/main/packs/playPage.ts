/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// What a playtest step does inside the app's page (docs/apps.md › Companions
// as builders): find a button by its text or a selector, scroll, check what
// has focus. pageStep runs in the page through executeJavaScript, so it is
// one self-contained function with no imports; main sends the real mouse
// events at the point it returns. When a step can't be done it says what
// the page shows instead, so the companion can pick another target.

/** What a step points at: visible text (a button's words, a label, a placeholder) or a CSS selector; orText falls back to the words when the selector finds nothing. */
export type PageTarget = { text: string } | { selector: string; orText?: boolean }

export type PageAction = { do: 'find'; target: PageTarget; why: 'click' | 'hover' | 'scroll' } | { do: 'scroll'; y: number } | { do: 'focused' }

export type PageAnswer =
  | { ok: true; x?: number; y?: number; name?: string; note?: string; editable?: boolean }
  | { ok: false; error: string }

/** The script that runs pageStep in the page. */
export function pageStepScript(action: PageAction): string {
  return `(${pageStep.toString()})(${JSON.stringify(action)})`
}

/** Runs in the page: one step's part there. Everything it uses is inside it. */
export function pageStep(action: PageAction): PageAnswer {
  const norm = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim()
  const short = (s: string, n = 40): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
  const shown = (el: Element): boolean => {
    const r = el.getBoundingClientRect()
    if (r.width < 2 || r.height < 2) return false
    const cs = getComputedStyle(el)
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05
  }
  const nameOf = (el: Element): string => {
    const aria = el.getAttribute('aria-label')
    if (norm(aria)) return norm(aria)
    const by = el.getAttribute('aria-labelledby')
    if (by) {
      const text = norm(by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' '))
      if (text) return text
    }
    const labels = (el as HTMLInputElement).labels
    if (labels && labels.length > 0) {
      const text = norm([...labels].map((l) => l.textContent).join(' '))
      if (text) return text
    }
    if (el instanceof HTMLInputElement && ['button', 'submit', 'reset'].includes(el.type)) return norm(el.value)
    const text = norm((el as HTMLElement).innerText ?? el.textContent)
    if (text) return text
    return norm(el.getAttribute('title') ?? el.getAttribute('placeholder') ?? el.querySelector('img[alt]')?.getAttribute('alt') ?? '')
  }
  const INTERACTIVE =
    'button, a[href], [role=button], [role=link], [role=tab], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=option], [role=checkbox], [role=radio], [role=switch], [role=treeitem], input:not([type=hidden]), select, textarea, summary, label, [contenteditable=""], [contenteditable=true]'
  const kindOf = (el: Element): string => {
    const role = el.getAttribute('role')
    if (role) return role
    const tag = el.tagName.toLowerCase()
    if (tag === 'a') return 'link'
    if (tag === 'input') return `${(el as HTMLInputElement).type || 'text'} field`
    if (tag === 'select' || tag === 'textarea') return 'field'
    return tag
  }
  /** What the page shows, for a step that couldn't be done. */
  const onScreen = (): string => {
    const names: string[] = []
    for (const el of document.querySelectorAll('button, a[href], [role=button], [role=tab], [role=menuitem], [role=link], input[type=submit], input[type=button], summary')) {
      if (!shown(el)) continue
      const name = nameOf(el)
      if (name && !names.includes(`"${short(name)}"`)) names.push(`"${short(name)}"`)
      if (names.length >= 12) break
    }
    const fields: string[] = []
    for (const el of document.querySelectorAll('input:not([type=hidden]):not([type=button]):not([type=submit]), select, textarea')) {
      if (!shown(el)) continue
      const name = nameOf(el) || norm(el.getAttribute('placeholder'))
      if (name && !fields.includes(`"${short(name)}"`)) fields.push(`"${short(name)}"`)
      if (fields.length >= 6) break
    }
    const heads: string[] = []
    for (const el of document.querySelectorAll('h1, h2, h3, [role=heading]')) {
      if (!shown(el)) continue
      const name = norm((el as HTMLElement).innerText ?? el.textContent)
      if (name) heads.push(`"${short(name)}"`)
      if (heads.length >= 5) break
    }
    const parts: string[] = []
    if (names.length > 0) parts.push(`buttons and links here: ${names.join(', ')}`)
    if (fields.length > 0) parts.push(`fields: ${fields.join(', ')}`)
    if (heads.length > 0) parts.push(`headings: ${heads.join(', ')}`)
    if (parts.length === 0) {
      const text = short(norm(document.body?.innerText ?? ''), 160)
      return text ? `the page shows no buttons, links or fields; its text starts "${text}"` : 'the page shows nothing yet'
    }
    return parts.join('; ')
  }
  const describe = (el: Element): string => {
    const name = nameOf(el)
    return `${kindOf(el)}${name ? ` "${short(name)}"` : ''}`
  }
  /** The element a target names: the first visible match, preferring controls and exact words. */
  // What a person can reach: not what an open modal hides (aria-hidden, inert), and the top modal's own controls first.
  const topModal = (): Element | null => {
    const open = [...document.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]')].filter((el) => {
      if (!shown(el)) return false
      if (el.tagName !== 'DIALOG') return true
      try {
        return el.matches(':modal')
      } catch {
        return true
      }
    })
    return open[open.length - 1] ?? null
  }
  const reachable = (els: Element[]): Element[] => {
    const live = els.filter((el) => !el.closest('[aria-hidden="true"], [inert]'))
    const list = live.length > 0 ? live : els
    const top = topModal()
    if (!top) return list
    return [...list.filter((el) => top.contains(el)), ...list.filter((el) => !top.contains(el))]
  }
  const find = (target: PageTarget): { el: Element; matches: number; others: Element[] } | { error: string } => {
    if ('selector' in target) {
      let all: Element[] = []
      let valid = true
      try {
        all = [...document.querySelectorAll(target.selector)]
      } catch {
        valid = false
      }
      const visible = reachable(all.filter(shown))
      if (visible.length > 0) return { el: visible[0] as Element, matches: visible.length, others: visible.slice(1) }
      if (target.orText) return find({ text: target.selector })
      if (!valid) return { error: `${JSON.stringify(target.selector)} is not a valid CSS selector` }
      return { error: all.length > 0 ? `${all.length} element${all.length === 1 ? '' : 's'} match ${JSON.stringify(target.selector)}, but none is visible; ${onScreen()}` : `nothing matches ${JSON.stringify(target.selector)}; ${onScreen()}` }
    }
    const want = norm(target.text).toLowerCase()
    if (!want) return { error: 'the text to find is empty' }
    const exact: Element[] = []
    const partial: Element[] = []
    for (const el of document.querySelectorAll(INTERACTIVE)) {
      if (!shown(el)) continue
      const names = [nameOf(el), norm(el.getAttribute('placeholder')), norm(el.getAttribute('title'))].map((n) => n.toLowerCase()).filter(Boolean)
      if (names.some((n) => n === want)) exact.push(el)
      else if (names.some((n) => n.includes(want))) partial.push(el)
    }
    // Plain text (a row, a card's title) when no control carries the words: the smallest element that does.
    const texts: Element[] = []
    if (exact.length === 0 && partial.length === 0) {
      for (const el of document.querySelectorAll('body *')) {
        if (!norm(el.textContent).toLowerCase().includes(want) || el.closest('script, style, noscript, template, svg')) continue
        const text = norm((el as HTMLElement).innerText ?? el.textContent).toLowerCase()
        if (!text.includes(want) || !shown(el)) continue
        texts.push(el)
      }
      texts.sort((a, b) => {
        const ra = a.getBoundingClientRect()
        const rb = b.getBoundingClientRect()
        const ea = norm((a as HTMLElement).innerText).toLowerCase() === want ? 0 : 1
        const eb = norm((b as HTMLElement).innerText).toLowerCase() === want ? 0 : 1
        return ea - eb || ra.width * ra.height - rb.width * rb.height
      })
    }
    const found = exact.length > 0 ? exact : partial.length > 0 ? partial : texts
    if (found.length === 0) return { error: `nothing on the page says "${short(norm(target.text))}"; ${onScreen()}` }
    // A piece of text inside a control stands for the control.
    const pool = reachable(found === texts ? [...new Set(texts.map((t) => t.closest(INTERACTIVE) ?? t))] : found)
    return { el: pool[0] as Element, matches: found === texts ? 1 : pool.length, others: pool.slice(1) }
  }
  const inView = (r: DOMRect): boolean => r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth

  if (action.do === 'focused') {
    const el = document.activeElement
    const editable = !!el && (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'image', 'hidden'].includes(el.type)) || (el as HTMLElement).isContentEditable)
    if (editable) return { ok: true, editable: true, name: describe(el as Element) }
    return { ok: false, error: `nothing to type into: focus is on ${el && el !== document.body ? describe(el) : 'the page'}. Click the field first (a { click: "its label" } step); ${onScreen()}` }
  }

  if (action.do === 'scroll') {
    const se = document.scrollingElement
    const scrolls = (el: Element): boolean => {
      const cs = getComputedStyle(el)
      return /(auto|scroll|overlay)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 1
    }
    let box: Element | null = se && se.scrollHeight > se.clientHeight + 1 ? se : null
    if (!box) {
      // A shell with a scrolling main: the biggest area that scrolls.
      let best = 0
      for (const el of document.querySelectorAll('body *')) {
        if (!scrolls(el) || !shown(el)) continue
        const area = el.clientWidth * el.clientHeight
        if (area > best) {
          best = area
          box = el
        }
      }
    }
    if (!box) return { ok: true, note: 'Nothing on the page scrolls: it all fits.' }
    const before = box.scrollTop
    box.scrollTop = before + action.y
    const moved = box.scrollTop - before
    const max = box.scrollHeight - box.clientHeight
    return { ok: true, note: moved === 0 ? `It is already at the ${action.y > 0 ? 'bottom' : 'top'}.` : `Scrolled ${box === se ? 'the page' : describe(box)} to ${Math.round(box.scrollTop)} of ${Math.round(max)} px.` }
  }

  const found = find(action.target)
  if ('error' in found) return { ok: false, error: found.error }
  const { el: first, matches, others } = found
  const noteFor = (name: string, nth: number): string | undefined => (matches > 1 ? `${matches} matches; used ${nth === 0 ? 'the first' : `number ${nth + 1}`}, ${name}. Give { selector } to pick another.` : undefined)
  const bring = (el: Element): DOMRect => {
    const r = el.getBoundingClientRect()
    if (inView(r)) return r
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior })
    return el.getBoundingClientRect()
  }
  if (action.why === 'scroll') {
    bring(first)
    const name = describe(first)
    const note = noteFor(name, 0)
    return { ok: true, name, ...(note ? { note } : {}) }
  }
  // The first match a click reaches: its centre, or another point of it when something lies over the centre.
  let cover: Element | null = null
  const tries = [first, ...others].slice(0, 8)
  for (const [nth, el] of tries.entries()) {
    const r = bring(el)
    const points: Array<[number, number]> = [
      [r.left + r.width / 2, r.top + r.height / 2],
      [r.left + Math.min(8, r.width / 4), r.top + r.height / 2],
      [r.right - Math.min(8, r.width / 4), r.top + r.height / 2],
      [r.left + r.width / 2, r.top + Math.min(6, r.height / 4)],
    ]
    for (const [px, py] of points) {
      const x = Math.round(Math.min(Math.max(px, 1), innerWidth - 2))
      const y = Math.round(Math.min(Math.max(py, 1), innerHeight - 2))
      const hit = document.elementFromPoint(x, y)
      // A styled checkbox is often drawn by its label, over the input.
      const byLabel = !!hit && el instanceof HTMLInputElement && [...(el.labels ?? [])].some((l) => l.contains(hit))
      if (!hit || el.contains(hit) || hit.contains(el) || byLabel) {
        const name = describe(el)
        const note = noteFor(name, nth)
        return { ok: true, x, y, name, ...(note ? { note } : {}) }
      }
      if (nth === 0) cover ??= hit
    }
  }
  if (tries.length > 1) bring(first)
  return { ok: false, error: `${describe(first)} is covered by ${cover ? describe(cover) : 'something'}, so it can't be ${action.why === 'hover' ? 'pointed at' : 'clicked'}; close what lies over it first` }
}
