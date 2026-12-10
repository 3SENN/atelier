/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// atelier-kit/icons.js (docs/apps.md › Atelier UI): lucide's icons (ISC) for kit
// apps, as <svg class="ax-icon"> elements that <use> the kit's sprite,
// atelier-kit/icons.svg, built from lucide-static by scripts/kit/build.mjs. One
// file for every icon, loaded once and cached by the page; nothing is drawn by
// hand. Names are lucide's (lucide.dev/icons): "search", "chart-column", "plus".

const SVG_NS = 'http://www.w3.org/2000/svg'
// Not a literal: the build would otherwise try to bundle the sprite as an asset.
const SPRITE_FILE = 'icons.svg'

/** The sprite's address, next to this module wherever the kit is served. */
export const ICONS_URL: string = new URL(SPRITE_FILE, import.meta.url).href

/** The address of one icon in the sprite, for <use href>. */
export function iconHref(name: string): string {
  return `${ICONS_URL}#${encodeURIComponent(name.trim().toLowerCase())}`
}

export interface IconOptions {
  /** Width and height in px; the .ax-icon size (16) when left out. */
  size?: number
  /** What the icon means, when nothing else says it: makes it an image with this name. Otherwise it's hidden from screen readers. */
  label?: string
  /** More classes after ax-icon. */
  class?: string
}

/** An icon: <svg class="ax-icon"><use href="…icons.svg#name"></svg>. */
export function icon(name: string, options: IconOptions = {}): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('class', options.class ? `ax-icon ${options.class}` : 'ax-icon')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('data-icon', name)
  if (options.size) {
    svg.setAttribute('width', String(options.size))
    svg.setAttribute('height', String(options.size))
    svg.style.width = `${options.size}px`
    svg.style.height = `${options.size}px`
  }
  label(svg, options.label)
  const use = document.createElementNS(SVG_NS, 'use')
  use.setAttribute('href', iconHref(name))
  svg.append(use)
  return svg
}

/** The same icon as markup, for templates: `${iconHtml('plus')} Add`. */
export function iconHtml(name: string, options: IconOptions = {}): string {
  const size = options.size ? ` width="${options.size}" height="${options.size}" style="width:${options.size}px;height:${options.size}px"` : ''
  const a11y = options.label ? ` role="img" aria-label="${escapeAttr(options.label)}"` : ' aria-hidden="true"'
  const cls = options.class ? `ax-icon ${escapeAttr(options.class)}` : 'ax-icon'
  return `<svg class="${cls}" viewBox="0 0 24 24" data-icon="${escapeAttr(name)}"${size}${a11y}><use href="${escapeAttr(iconHref(name))}"></use></svg>`
}

/**
 * Fills placeholders: <span class="ax-icon" data-icon="search"></span> gets its
 * icon inside it (the span stays, so a framework that made it still owns it).
 * Atelier UI's ui.js runs this on the page and on everything added later.
 */
export function fillIcons(root: ParentNode = document): void {
  const found: Element[] = []
  if (root instanceof Element && root.matches('[data-icon]')) found.push(root)
  for (const el of root.querySelectorAll('[data-icon]')) found.push(el)
  for (const el of found) fillIcon(el)
}

function fillIcon(el: Element): void {
  // An <svg> made by icon() or written out already draws itself.
  if (el.namespaceURI === SVG_NS) return
  const name = el.getAttribute('data-icon') ?? ''
  if (!name || el.getAttribute('data-icon-filled') === name) return
  el.setAttribute('data-icon-filled', name)
  if (!el.classList.contains('ax-icon')) el.classList.add('ax-icon')
  label(el, el.getAttribute('aria-label') ?? el.getAttribute('data-label') ?? undefined)
  const svg = icon(name)
  svg.removeAttribute('aria-hidden')
  svg.setAttribute('class', 'ax-icon__glyph')
  svg.setAttribute('focusable', 'false')
  el.replaceChildren(svg)
}

function label(el: Element, text: string | undefined): void {
  if (text) {
    el.setAttribute('role', 'img')
    el.setAttribute('aria-label', text)
    el.removeAttribute('aria-hidden')
  } else {
    el.setAttribute('aria-hidden', 'true')
  }
}

function escapeAttr(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}
