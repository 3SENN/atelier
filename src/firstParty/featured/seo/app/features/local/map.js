/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// A map without a library: OpenStreetMap tiles as images (allowed by the manifest's hosts), pins and grid cells. Tiles can
// be turned off, as each tells OpenStreetMap the area viewed; without them the pins stay right on a plain background.
import { t, wordsFor } from '../../core/i18n.js'
import { button, externalLink, h } from '../../core/ui.js'

await wordsFor(import.meta.url)

const TILE = 256
const MAX_ZOOM = 19
const TILES_KEY = 'seo:local:tiles'
const OSM = 'https://tile.openstreetmap.org'
const tilesOn = () => globalThis.localStorage?.getItem(TILES_KEY) !== 'off'
// OpenStreetMap wants a Referer (Atelier names its source for pack pages, whose atelier-pack:// address can't be one) and
// answers without one with an "Access blocked" tile (200, no-cache; real tiles carry a max-age).
// One look per session decides tiles or the plain background.
export const realTile = (r) => r.ok && /max-age/i.test(r.headers.get('cache-control') ?? '')
let served = null
const tilesServed = () => (served ??= fetch(`${OSM}/0/0/0.png`).then(realTile, () => false))

/** A coordinate's world pixel at a (fractional) zoom, Web Mercator. */
export function project(lat, lng, zoom) {
  const size = TILE * 2 ** zoom
  const phi = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180
  return { x: ((lng + 180) / 360) * size, y: ((1 - Math.log(Math.tan(phi) + 1 / Math.cos(phi)) / Math.PI) / 2) * size }
}

export function unproject(x, y, zoom) {
  const size = TILE * 2 ** zoom
  return { lat: (180 / Math.PI) * Math.atan(Math.sinh(Math.PI - (2 * Math.PI * y) / size)), lng: (x / size) * 360 - 180 }
}

/** The centre and zoom that fit points in a box with padding. */
export function fitView(points, width, height, pad = 36, maxZoom = 16) {
  if (!points.length) return null
  const ps = points.map((p) => project(p.lat, p.lng, 0))
  const [x0, x1, y0, y1] = [Math.min(...ps.map((p) => p.x)), Math.max(...ps.map((p) => p.x)), Math.min(...ps.map((p) => p.y)), Math.max(...ps.map((p) => p.y))]
  const fit = (span, room) => (span > 0 ? Math.log2(Math.max(room - 2 * pad, 40) / span) : maxZoom)
  return { ...unproject((x0 + x1) / 2, (y0 + y1) / 2, 0), zoom: Math.max(2, Math.min(maxZoom, fit(x1 - x0, width), fit(y1 - y0, height))) }
}

/** A pin: { lat, lng, label, fill, ink, size dot|pin|big, kind, title, on, onClick, draggable, onDrop(latlng), badge, badgeTone }. */
export function slippyMap({ center = { lat: 52.37, lng: 4.9 }, zoom = 12, label = '', onClick = null } = {}) {
  const state = { lat: center.lat, lng: center.lng, zoom, w: 0, h: 0, pins: [], cells: [], fit: null, loaded: 0, failed: 0, broken: false }
  const tileLayer = h('div.seo-local-map__tiles', { 'aria-hidden': 'true' })
  const cellLayer = h('div.seo-local-map__cells', { 'aria-hidden': 'true' })
  const pinLayer = h('div.seo-local-map__pins')
  const note = h('div.seo-local-map__note', { hidden: true, role: 'status' }, t('Map tiles couldn’t load. The pins are still in the right places.'))
  const zoomButton = (text, title, by) => h('button.ax-btn.ax-btn--sm.ax-btn--icon', { type: 'button', title, 'aria-label': title, onclick: () => zoomAt(state.zoom + by) }, text)
  const node = h('div.seo-local-map', { role: 'group', 'aria-label': label || undefined, tabIndex: 0 },
    tileLayer, cellLayer, pinLayer,
    h('div.seo-local-map__controls', zoomButton('+', t('Zoom in'), 1), zoomButton('−', t('Zoom out'), -1), button('', { small: true, ghost: true, icon: 'map', title: t('Map tiles on or off'), onclick: () => {
      globalThis.localStorage?.setItem(TILES_KEY, tilesOn() ? 'off' : 'on')
      state.broken = false
      draw()
    } })),
    h('div.seo-local-map__attr', '© ', externalLink('https://www.openstreetmap.org/copyright', 'OpenStreetMap'), ' contributors'), note)
  const tiles = new Map()
  const centerPx = (z = state.zoom) => project(state.lat, state.lng, z)
  const toScreen = (lat, lng) => {
    const [c, p] = [centerPx(), project(lat, lng, state.zoom)]
    return { x: p.x - c.x + state.w / 2, y: p.y - c.y + state.h / 2 }
  }
  const toLatLng = (x, y) => {
    const c = centerPx()
    return unproject(c.x + x - state.w / 2, c.y + y - state.h / 2, state.zoom)
  }
  const local = (e) => {
    const box = node.getBoundingClientRect()
    return [e.clientX - box.left, e.clientY - box.top]
  }
  const moveTo = (ll) => {
    Object.assign(state, { lat: ll.lat, lng: ll.lng, fit: null })
    draw()
  }

  const fail = () => {
    state.broken = true
    note.hidden = false
    draw()
  }

  function drawTiles() {
    const show = tilesOn() && !state.broken && state.ok !== false
    node.classList.toggle('is-plain', !show)
    tileLayer.hidden = !show
    if (!show || !state.w) return
    // No tile is asked for until the look is back (state.ok holds its promise till then).
    if (state.ok !== true) {
      state.ok ??= tilesServed().then((ok) => ((state.ok = ok) ? draw() : fail()))
      return
    }
    const tz = Math.max(0, Math.min(MAX_ZOOM, Math.round(state.zoom)))
    const scale = 2 ** (state.zoom - tz)
    const c = centerPx(tz)
    const n = 2 ** tz
    const [hw, hh] = [state.w / 2 / scale, state.h / 2 / scale]
    const [x0, x1] = [Math.floor((c.x - hw) / TILE), Math.floor((c.x + hw) / TILE)]
    const [y0, y1] = [Math.max(0, Math.floor((c.y - hh) / TILE)), Math.min(n - 1, Math.floor((c.y + hh) / TILE))]
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 120) return
    const want = new Set()
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const key = `${tz}/${x}/${y}`
        want.add(key)
        let img = tiles.get(key)
        if (!img) {
          img = h('img.seo-local-map__tile', { alt: '', draggable: false, decoding: 'async', onload: () => state.loaded++, onerror: () => ++state.failed >= 4 && !state.loaded && !state.broken && fail() })
          img.src = `${OSM}/${tz}/${((x % n) + n) % n}/${y}.png`
          tiles.set(key, img)
          tileLayer.append(img)
        }
        const size = `${TILE * scale + 0.5}px`
        Object.assign(img.style, { left: `${(x * TILE - c.x) * scale + state.w / 2}px`, top: `${(y * TILE - c.y) * scale + state.h / 2}px`, width: size, height: size })
      }
    }
    for (const [key, img] of tiles) {
      if (want.has(key)) continue
      img.remove()
      tiles.delete(key)
    }
  }

  function drawCells() {
    cellLayer.replaceChildren(...state.cells.map((c) => {
      const [a, b] = [toScreen(c.north, c.west), toScreen(c.south, c.east)]
      return h('div.seo-local-map__cell', { style: { left: `${a.x}px`, top: `${a.y}px`, width: `${b.x - a.x}px`, height: `${b.y - a.y}px`, background: c.fill } })
    }))
  }

  function placePins() {
    for (const el of pinLayer.children) {
      const s = toScreen(el._pin.lat, el._pin.lng)
      Object.assign(el.style, { left: `${s.x}px`, top: `${s.y}px` })
    }
  }

  function drawPins() {
    pinLayer.replaceChildren(...state.pins.map((p) => {
      const tag = p.onClick || p.draggable ? 'button' : 'span'
      const el = h(`${tag}.seo-local-pin.seo-local-pin--${p.size ?? 'pin'}`, {
        type: tag === 'button' ? 'button' : undefined, title: p.title || undefined, 'aria-label': p.title || undefined, 'aria-current': p.on ? 'true' : undefined,
        dataset: { on: p.on ? '1' : '0', kind: p.kind ?? 'rank' }, style: { background: p.fill ?? '', color: p.ink ?? '' }, onclick: p.onClick && !p.draggable ? () => p.onClick(p) : undefined,
      }, p.label ?? '', p.badge ? h('span.seo-local-pin__badge', { dataset: { tone: p.badgeTone ?? '' } }, p.badge) : null)
      el._pin = p
      // A draggable pin follows the pointer; where it is let go is its new place.
      if (p.draggable) {
        el.addEventListener('pointerdown', (e) => {
          e.stopPropagation()
          el.setPointerCapture(e.pointerId)
          el.onpointermove = (ev) => {
            Object.assign(p, toLatLng(...local(ev)))
            placePins()
          }
          el.onpointerup = () => {
            el.onpointermove = el.onpointerup = null
            p.onDrop?.({ lat: p.lat, lng: p.lng })
          }
        })
      }
      return el
    }))
    placePins()
  }

  function draw() {
    state.w = node.clientWidth
    state.h = node.clientHeight
    const v = state.fit && state.w ? fitView(state.fit.points, state.w, state.h, state.fit.pad, state.fit.maxZoom) : null
    if (v) Object.assign(state, v)
    drawTiles()
    drawCells()
    placePins()
  }

  // Zooms keeping the coordinate under the pointer where it is.
  function zoomAt(z, x = state.w / 2, y = state.h / 2) {
    const at = toLatLng(x, y)
    state.zoom = Math.max(2, Math.min(MAX_ZOOM, z))
    const p = project(at.lat, at.lng, state.zoom)
    moveTo(unproject(p.x - (x - state.w / 2), p.y - (y - state.h / 2), state.zoom))
  }

  node.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button,a')) return
    const start = { x: e.clientX, y: e.clientY, c: centerPx() }
    let moved = false
    node.setPointerCapture(e.pointerId)
    node.onpointermove = (ev) => {
      const [dx, dy] = [ev.clientX - start.x, ev.clientY - start.y]
      if (!moved && Math.hypot(dx, dy) < 4) return
      moved = true
      moveTo(unproject(start.c.x - dx, start.c.y - dy, state.zoom))
    }
    node.onpointerup = (ev) => {
      node.onpointermove = node.onpointerup = null
      if (!moved && onClick) onClick(toLatLng(...local(ev)))
    }
  })
  // The wheel scrolls the page; with Ctrl (or ⌘, or a pinch) it zooms the map.
  node.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    zoomAt(state.zoom - Math.sign(e.deltaY) * 0.5, ...local(e))
  }, { passive: false })
  node.addEventListener('dblclick', (e) => !e.target.closest('button,a') && zoomAt(state.zoom + 1, ...local(e)))
  node.addEventListener('keydown', (e) => {
    if (e.target !== node) return
    const step = { ArrowLeft: [-80, 0], ArrowRight: [80, 0], ArrowUp: [0, -80], ArrowDown: [0, 80] }[e.key]
    const by = { '+': 1, '=': 1, '-': -1 }[e.key]
    if (step) {
      e.preventDefault()
      const c = centerPx()
      moveTo(unproject(c.x + step[0], c.y + step[1], state.zoom))
    } else if (by) zoomAt(state.zoom + by)
  })

  const resize = new ResizeObserver(() => draw())
  resize.observe(node)
  return {
    node,
    /** Fits these points, and again whenever the map changes size, until the person moves it. */
    fit(points, pad = 36, maxZoom = 16) {
      state.fit = points.length ? { points, pad, maxZoom } : null
      draw()
    },
    setPins(pins) {
      state.pins = pins
      drawPins()
    },
    setCells(cells) {
      state.cells = cells
      drawCells()
    },
    destroy() {
      resize.disconnect()
      node.remove()
    },
  }
}
