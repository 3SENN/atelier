/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Adding a business as OpenSEO does: find the listing by name and city (one Maps search), pick the person's own branch,
// then keywords and the area around a movable centre. The same form edits a tracked business later.
import { formatMoney, plural, t, wordsFor } from '../../core/i18n.js'
import { searchPlaces } from '../../core/markets.js'
import { button, confirmCost, debounce, dialog, errorText, field, h, input, notice, select, textarea } from '../../core/ui.js'
import { AREAS, GRID_SIZES, KM_PER_MILE, areaOf, buildGrid, checkEstimate, cleanKeywords, costOf, fetchProfile, formatDistance, lookupListings, parseBusinessRef, saveProfile, trackBusiness, updateBusiness } from './logic.js'
import { slippyMap } from './map.js'

await wordsFor(import.meta.url)

/** Named areas or a custom grid, and a map to move the centre; value() is { gridSize, spacingKm, center }. */
function areaFields({ gridSize = 3, spacingKm = 2, center, listing, unit, onChange }) {
  const state = { key: areaOf({ gridSize, spacingKm }) ?? 'custom', gridSize, spacingKm, center: { ...center } }
  const value = () => ({ gridSize: state.gridSize, spacingKm: state.spacingKm, center: { ...state.center } })
  const map = slippyMap({ label: t('Area to check'), center: { lat: center.latitude, lng: center.longitude }, onClick: (ll) => move(ll) })
  map.node.classList.add('seo-local-map--edit')
  const custom = h('div.seo-form')
  const cards = h('div.seo-local-areas', { role: 'radiogroup', 'aria-label': t('Area to check') })
  const move = (ll) => {
    state.center = { latitude: Number(ll.lat.toFixed(7)), longitude: Number(ll.lng.toFixed(7)) }
    draw(false)
  }
  function draw(refit) {
    const pts = buildGrid(state.center, state.gridSize, state.spacingKm).map((p) => ({ lat: p.latitude, lng: p.longitude, size: 'dot', kind: 'preview' }))
    map.setPins([...pts, ...(Number.isFinite(listing?.latitude) ? [{ lat: listing.latitude, lng: listing.longitude, size: 'dot', kind: 'store', title: listing.title }] : []),
      { lat: state.center.latitude, lng: state.center.longitude, size: 'big', kind: 'center', title: t('Drag the pin, or click the map, to move the grid.'), draggable: true, onDrop: move }])
    if (refit) map.fit(pts, 28)
    onChange(value())
  }
  const perUnit = unit === 'mi' ? KM_PER_MILE : 1
  function setArea(key) {
    state.key = key
    if (AREAS[key]) Object.assign(state, AREAS[key])
    for (const c of cards.children) c.setAttribute('aria-checked', String(c.dataset.key === key))
    custom.hidden = key !== 'custom'
    custom.replaceChildren(
      field(t('Grid size'), select(GRID_SIZES.map((n) => ({ value: n, label: `${n} × ${n}` })), state.gridSize, (v) => ((state.gridSize = Number(v)), draw(true)))),
      field(t('Between points ({unit})', { unit }), input({ type: 'number', value: String(Number((state.spacingKm / perUnit).toFixed(2))), min: 0.25 / perUnit, max: 10 / perUnit, step: 0.25, onchange: (e) => {
        const km = Number(e.target.value) * perUnit
        if (!(km >= 0.25 && km <= 10)) return
        state.spacingKm = Number(km.toFixed(3))
        draw(true)
      } })),
    )
    draw(true)
  }
  for (const key of [...Object.keys(AREAS), 'custom']) {
    const a = AREAS[key] ?? { name: 'Custom', gridSize: 3 }
    cards.append(h('button.seo-local-area', { type: 'button', role: 'radio', dataset: { key }, onclick: () => setArea(key) },
      h('span.seo-local-glyph', { dataset: { size: a.gridSize } }, Array.from({ length: a.gridSize ** 2 }, () => h('i'))),
      h('span', h('strong', t(a.name)), a.spacingKm ? h('small', t('{width} wide · {n} points', { width: formatDistance((a.gridSize - 1) * a.spacingKm, unit), n: a.gridSize ** 2 })) : null)))
  }
  // The map measures itself once it is in the page.
  requestAnimationFrame(() => setArea(state.key))
  // A service-area business hides its address, so Google's pin may be off.
  const where = listing?.address ? '' : ` ${t('This listing has no public address, so Google’s location for it may differ.')}`
  return { node: h('div.ax-stack', field(t('Area to check'), h('div', cards, custom)), map.node, h('p.ax-hint', t('Drag the pin, or click the map, to move the grid.') + where)), value }
}

export const estimateText = (keywords, gridSize) => {
  const e = checkEstimate({ gridSize }, keywords)
  return keywords ? t('Each check runs {k} × {p} points = {s} searches, up to {cost}.', { k: plural(keywords, '{n} keyword', '{n} keywords'), p: e.points, s: e.searches, cost: formatMoney(e.costUsd) }) : t('Nothing is checked until you run a check.')
}

/** Keywords and area for a listing (or a tracked business); resolves through close() to the saved business. */
function settingsStep(ctx, listing, unit, close) {
  const category = listing.category?.toLowerCase()
  const kw = textarea({ value: (listing.keywords?.length ? listing.keywords : category ? [category, `${category} near me`] : []).join('\n'), rows: 6, placeholder: 'pizza delivery' })
  const note = h('p.ax-hint')
  const err = h('div')
  const plan = { grid: { gridSize: listing.gridSize ?? 3 } }
  const refresh = () => (note.textContent = estimateText(cleanKeywords(kw.value).length, plan.grid.gridSize))
  kw.addEventListener('input', refresh)
  const area = areaFields({ gridSize: listing.gridSize ?? 3, spacingKm: listing.spacingKm ?? 2, center: listing.center ?? { latitude: listing.latitude, longitude: listing.longitude }, listing, unit, onChange: (v) => ((plan.grid = v), refresh()) })
  const save = button(t('Save'), { primary: true, onclick: async () => {
    save.disabled = true
    const changes = { keywords: cleanKeywords(kw.value), ...area.value() }
    try {
      close(listing.tracked && listing.id ? await updateBusiness(listing.id, changes) : await trackBusiness(ctx.project.id, { ...listing, ...changes, languageCode: ctx.project.languageCode }))
    } catch (e) {
      err.replaceChildren(notice(errorText(e), 'danger'))
      save.disabled = false
    }
  } })
  refresh()
  return h('div.ax-stack',
    h('h3.seo-local-step', listing.title, listing.address ? h('small.seo-muted', ` · ${listing.address}`) : null),
    h('div.seo-local-setup',
      field(t('Keywords to track'), kw, t('One per line, up to 20: what customers search to find this business, not its name.')),
      area.node),
    note, err, h('div.ax-dialog__actions', button(t('Cancel'), { onclick: () => close(null) }), save))
}

/** The listings a lookup found, numbered like their pins, to pick the person's own branch. */
function chooseStep(listings, onPick, onBack) {
  let selected = 0
  const list = h('div.seo-local-listings', { role: 'radiogroup', 'aria-label': t('Which listing is yours?') })
  const map = slippyMap({ label: t('Which listing is yours?') })
  map.node.classList.add('seo-local-map--edit')
  const pick = (i) => {
    selected = i
    list.querySelectorAll('[role=radio]').forEach((el, j) => el.setAttribute('aria-checked', String(j === i)))
    map.setPins(listings.map((l, j) => ({ lat: l.latitude, lng: l.longitude, label: String(j + 1), kind: 'listing', on: j === i, title: l.title, onClick: () => pick(j) })))
  }
  listings.forEach((l, i) => list.append(h('button.seo-local-listing', { type: 'button', role: 'radio', onclick: () => pick(i) },
    h('span.seo-local-listing__n', String(i + 1)),
    h('span', h('strong', l.title), h('small', l.address ?? ''), h('small.seo-muted', [l.rating !== null ? `${l.rating} ★ (${l.reviews ?? 0})` : null, l.category].filter(Boolean).join(' · '))))))
  requestAnimationFrame(() => {
    pick(0)
    map.fit(listings.map((l) => ({ lat: l.latitude, lng: l.longitude })), 36, 15)
  })
  return h('div.ax-stack', h('h3.seo-local-step', t('Which listing is yours?')), h('div.seo-local-pick', list, map.node),
    h('div.ax-dialog__actions', button(t('Search again'), { ghost: true, onclick: onBack }), button(t('Use this listing'), { primary: true, onclick: () => onPick(listings[selected]) })))
}

/** "Add a business"; resolves to the tracked business, or null. */
export function addBusiness(ctx, unit) {
  const p = ctx.project
  return dialog({ title: t('Add a business'), wide: true, actions: [], body: (close) => {
    const box = h('div')
    const show = (node) => box.replaceChildren(node)
    const settings = (listing) => show(settingsStep(ctx, listing, unit, close))
    const form = () => {
      const name = input({ placeholder: 'Pizzeria Joe', maxLength: 400 })
      const listId = `seo-local-c-${Math.random().toString(36).slice(2)}`
      const cities = h('datalist', { id: listId })
      const city = input({ placeholder: t('Start typing a city'), list: listId, oninput: debounce(async () => {
        const found = await searchPlaces(p.locationCode, city.value, 12).catch(() => [])
        cities.replaceChildren(...found.map((l) => h('option', { value: l.name })))
      }, 250) })
      const msg = h('div')
      const say = (text, tone = 'warning') => msg.replaceChildren(notice(text, tone))
      const find = button(t('Find listing'), { primary: true, onclick: async () => {
        // A pasted Maps link, CID or place ID names one listing, so its profile is the lookup.
        const ref = parseBusinessRef(name.value)
        const byRef = Boolean(ref?.cid || ref?.placeId)
        if (!byRef && (name.value.trim().length < 2 || !city.value.trim())) return say(t('Enter the business name and pick its city.'))
        if (!(await confirmCost(byRef ? t('Look up this business’s Google profile.') : t('Find a business on Google Maps by its name in a city.'), byRef ? costOf.profile() : costOf.serp('maps')))) return
        find.disabled = true
        try {
          if (byRef) {
            const { profile } = await fetchProfile({ projectId: p.id, ...ref, locationCode: p.locationCode, languageCode: p.languageCode })
            if (Number.isFinite(profile?.latitude)) return void (await saveProfile(p.id, profile), settings(profile))
          } else {
            const { listings } = await lookupListings({ projectId: p.id, query: name.value.trim(), locationName: city.value.trim(), languageCode: p.languageCode })
            if (listings.length) return void (listings.length > 1 ? show(chooseStep(listings, settings, form)) : settings(listings[0]))
          }
          say(t('No Google Maps listing found. Check the name and the city.'))
        } catch (e) {
          say(errorText(e), 'danger')
        }
        find.disabled = false
      } })
      show(h('div.ax-stack',
        h('div.seo-form', h('div.seo-form__grow', field(t('Business name'), name, t('Or paste a Google Maps link, CID or place ID'))), h('div.seo-form__grow', field(t('City'), city)), cities, find),
        msg, h('div.ax-dialog__actions', button(t('Cancel'), { onclick: () => close(null) }))))
      requestAnimationFrame(() => name.focus())
    }
    form()
    return box
  } })
}

/** Keywords and area for a known business (a Maps row, a profile, a companion's scan) or a tracked one. */
export const trackDialog = (ctx, listing, unit, title = t('Set up tracking')) => dialog({ title, wide: true, actions: [], body: (close) => settingsStep(ctx, listing, unit, close) })
