/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createServer, type AddressInfo } from 'node:net'
import { webContents as allWebContents, type WebContents } from 'electron'
import type { PrivacyExceptions, PrivacySummary } from '@shared/privacyPack'
import { assert, waitFor } from '../smokeKit'
import { waitForPage } from '../smokeLoad'
import type { SmokeGroup, SmokeCheck, SmokeContext } from '../smokeBrowser/types'
import type { Tab } from '../tabs'
import { sitesSmoke } from '../features/sites'
import { adBlocker } from '../adblock'
import { siteOfHost } from '@shared/domains'
import { privacyExceptions } from './exceptions'
import { workerBuild } from './filterLists'
import { webRequestHooks } from '../webRequest'

// The privacy pack end to end (ATELIER_SMOKE_ONLY=PRIVACY). Nothing leaves the
// machine: the "insecure" site is a public-looking name that a smoke-only mux
// hook answers before any lookup. Its http address goes to the fixture
// server; its https address goes to a local port nothing listens on, so the
// upgrade is refused at once and Atelier's page appears.
// - HTTPS-First: the fixture server (127.0.0.1) is never upgraded; the
//   insecure site shows "This site doesn't support a secure connection" at its
//   http address, and Continue to site loads it over http and remembers it.
// - Cookie banners: a consent banner the page adds late is hidden by the user
//   stylesheet and refused through its own Reject button (Accept untouched),
//   the site info summary says so, and the per-site switch shows it again.
//   TrustArc's newer popup is declined in its shadow root, and the page takes clicks again.
// - Global Privacy Control: the header and navigator.globalPrivacyControl
//   agree in the page and in its iframe.
// - PV-05: Chromium's ad APIs are gone from a page (privacy/adApis.ts).
// - PV-06, PV-10, PV-11: a cross-site link arrives without its tracking
//   parameters (a same-site one keeps them), a page's speculation rules fetch
//   nothing, and an unsafe-url page sends other sites its origin only. The
//   other site is localhost: the same server under another site's name.

const INSECURE_HOST = 'insecure.atelier-smoke.net'

async function refusedPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

const js = <T>(wc: WebContents, code: string): Promise<T> => wc.executeJavaScript(code, true) as Promise<T>

function close(ctx: SmokeContext, tab: Tab | null): void {
  if (tab && ctx.tabs.find(tab.id) && !tab.view.webContents.isDestroyed()) ctx.tabs.close(tab.id)
}

const PLAIN = `<!doctype html><html><head><meta charset="utf-8"><title>Plain http fixture</title></head><body><p id="plain">Served over plain http.</p></body></html>`

const httpsFirst: SmokeCheck = {
  name: 'privacy: HTTPS-First shows its page for an http site with no https, and Continue to site remembers it',
  async run(ctx) {
    const before = ctx.settings.get().httpsFirst
    ctx.settings.update({ httpsFirst: true })
    ctx.server.page('/privacy/plain', PLAIN)
    const port = await refusedPort()
    const stopHook = webRequestHooks.add(
      {
        onBeforeRequest(d) {
          let u: URL
          try {
            u = new URL(d.url)
          } catch {
            return null
          }
          if (u.hostname !== INSECURE_HOST) return null
          if (d.resourceType !== 'mainFrame') return { cancel: true }
          return { redirectURL: u.protocol === 'https:' ? `https://127.0.0.1:${port}/` : `${ctx.server.http}/privacy/plain` }
        },
      },
      { sessions: 'web' },
    )
    let local: Tab | null = null
    let tab: Tab | null = null
    try {
      // The fixture server is local: loaded over http as it is.
      local = ctx.tabs.create(`${ctx.server.http}/privacy/plain`, { activate: true })
      await waitForPage(local.view.webContents, 'the local http fixture', 10_000, (u) => u.includes('/privacy/plain'))
      assert(local.view.webContents.getURL().startsWith('http://127.0.0.1'), `a local address is never upgraded (got ${local.view.webContents.getURL()})`)
      assert(ctx.tabs.info(local).pageError === null, 'the local fixture shows no error page')
      close(ctx, local)
      local = null

      tab = ctx.tabs.create(`http://${INSECURE_HOST}/`, { activate: true })
      const t = tab
      await waitFor(() => ctx.tabs.info(t).pageError?.kind === 'https-unavailable', 10_000, 'the HTTPS-First page')
      const error = ctx.tabs.info(t).pageError
      assert(error?.url === `http://${INSECURE_HOST}/`, `the page names the http address (got ${error?.url ?? 'nothing'})`)
      const title = await ctx.chrome.until<string>('return document.querySelector(".perr__title")?.textContent || null', 5000, 'the HTTPS-First page in the pane')
      assert(/secure connection/i.test(title), `the page says the site has no secure connection (got "${title}")`)
      const labels = await ctx.chrome.until<string>('return [...document.querySelectorAll(".perr__actions button")].map((b) => b.textContent.trim()).join("|") || null', 5000, 'its buttons')
      assert(labels.includes('Continue to site') && labels.includes('Go back'), `it offers Continue to site and Go back (got ${labels})`)
      await ctx.shot('privacy-https-first')

      await ctx.chrome.invoke('pageErrors', 'proceed', t.id)
      await waitFor(() => ctx.tabs.info(t).pageError === null && t.view.webContents.getURL().includes('/privacy/plain'), 10_000, 'the site over http after Continue to site')
      const exceptions = await ctx.chrome.invoke<PrivacyExceptions>('privacy', 'exceptions')
      assert(exceptions.https.includes(INSECURE_HOST), 'Continue to site is remembered for the site')

      // Remembered: the next visit goes straight to http.
      await t.view.webContents.loadURL(`http://${INSECURE_HOST}/again`).catch(() => undefined)
      await waitForPage(t.view.webContents, 'the remembered site', 10_000, (u) => u.includes('/privacy/plain'))
      assert(ctx.tabs.info(t).pageError === null, 'a remembered site loads without the page')
    } finally {
      stopHook()
      close(ctx, local)
      close(ctx, tab)
      await ctx.chrome.invoke('privacy', 'setException', 'https', INSECURE_HOST, false).catch(() => undefined)
      ctx.settings.update({ httpsFirst: before })
    }
  },
}

const CONSENT = `<!doctype html><html><head><meta charset="utf-8"><title>Consent fixture</title></head>
<body style="font:16px system-ui;margin:0;padding:24px">
<p id="article">An article with a consent banner.</p>
<script>
  window.__accepted = false
  setTimeout(() => {
    const box = document.createElement('div')
    box.id = 'onetrust-banner-sdk'
    box.style.cssText = 'position:fixed;inset:auto 0 0 0;height:120px;background:#eee'
    box.innerHTML = '<p>We use cookies.</p><button id="onetrust-accept-btn-handler">Accept all</button><button id="onetrust-reject-all-handler">Reject all</button>'
    document.body.appendChild(box)
    document.getElementById('onetrust-accept-btn-handler').addEventListener('click', () => { window.__accepted = true })
    document.getElementById('onetrust-reject-all-handler').addEventListener('click', () => { document.title = 'rejected' })
  }, 400)
</script>
</body></html>`

/** The interactive overlay showing `needle` (any window's: earlier groups can leave windows open), and its text. */
async function waitForText(needle: string): Promise<{ wc: WebContents; text: string }> {
  let found: { wc: WebContents; text: string } | null = null
  await waitFor(async () => {
    const overlays = allWebContents.getAllWebContents().filter((w) => !w.isDestroyed() && w.getURL().includes('#overlay=interactive'))
    for (const wc of overlays) {
      const text = await js<string>(wc, 'document.body.innerText').catch(() => '')
      if (text.includes(needle)) {
        found = { wc, text }
        return true
      }
    }
    return false
  }, 8000, `"${needle}" in the overlay`)
  if (!found) throw new Error(`"${needle}" is not in any overlay`)
  return found
}

const display = (wc: WebContents, sel: string): Promise<string> => js<string>(wc, `(() => { const e = document.querySelector(${JSON.stringify(sel)}); return e ? getComputedStyle(e).display : 'missing' })()`)

const cookieBanners: SmokeCheck = {
  name: 'privacy: a late consent banner is hidden and refused, the site info summary says so, and the site switch shows it again',
  async run(ctx) {
    const before = ctx.settings.get().hideCookieBanners
    ctx.settings.update({ hideCookieBanners: true })
    ctx.server.page('/privacy/consent', CONSENT)
    let tab: Tab | null = null
    try {
      tab = ctx.tabs.create(`${ctx.server.http}/privacy/consent`, { activate: true })
      const wc = tab.view.webContents
      const t = tab
      await waitForPage(wc, 'the consent fixture', 10_000, (u) => u.includes('/privacy/consent'))
      await waitFor(() => wc.getTitle() === 'rejected', 10_000, 'Atelier to press the banner’s Reject all')
      assert((await js<boolean>(wc, 'window.__accepted')) === false, 'Accept all is never pressed')
      assert((await display(wc, '#onetrust-banner-sdk')) === 'none', 'the banner is hidden')
      let summary: PrivacySummary | null = null
      await waitFor(async () => {
        summary = await ctx.chrome.invoke<PrivacySummary | null>('privacy', 'summary', t.id)
        return summary?.cookieBanner === 'rejected'
      }, 10_000, 'the summary to report the refused banner')
      const s = summary as PrivacySummary | null
      assert(s?.connection === 'http', `a local page reads as plain http (got ${s?.connection ?? 'nothing'})`)
      assert(typeof s?.trackersBlocked === 'number', 'the summary counts blocked trackers')

      // The site info popover shows the summary, with the per-site switch.
      await sitesSmoke.openSiteInfo(t)
      await waitFor(() => sitesSmoke.surfaces(t).includes('site-info'), 5000, 'site info to open')
      const { wc: overlay, text } = await waitForText('Cookie banner refused for you')
      assert(text.includes('Privacy on this site') && text.includes('Hide cookie banners on this site'), 'site info shows the privacy summary and its switch')
      await js(overlay, 'document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))').catch(() => undefined)

      await ctx.chrome.invoke('privacy', 'setException', 'cookieBanners', '127.0.0.1', true)
      await waitFor(async () => (await display(wc, '#onetrust-banner-sdk')) !== 'none', 5000, 'the banner to show again on an allowed site')
      const allowed = await ctx.chrome.invoke<PrivacySummary | null>('privacy', 'summary', t.id)
      assert(allowed?.cookieBanner === 'allowed', `the summary says the site shows its banner (got ${allowed?.cookieBanner ?? 'nothing'})`)
    } finally {
      await ctx.chrome.invoke('privacy', 'setException', 'cookieBanners', '127.0.0.1', false).catch(() => undefined)
      close(ctx, tab)
      ctx.settings.update({ hideCookieBanners: before })
    }
  },
}

// TrustArc's newer popup, as digitalocean.com serves it: the box inside a transparent full-page wrapper on top of
// everything, its buttons in an open shadow root. Decline records the choice and leaves the wrapper where it is.
const TRUSTARC = `<!doctype html><html><head><meta charset="utf-8"><title>TrustArc fixture</title></head>
<body style="font:16px system-ui;margin:0;padding:24px">
<button id="behind" style="position:absolute;left:40px;top:80px;width:220px;height:60px">A button on the page</button>
<script>
  window.__accepted = false
  window.__behind = 0
  document.getElementById('behind').addEventListener('click', () => { window.__behind++ })
  setTimeout(() => {
    const outer = document.createElement('div')
    outer.className = 'truste_cm_outerdiv'
    outer.style.cssText = 'position:fixed;inset:0;z-index:2199998'
    const box = document.createElement('div')
    box.className = 'truste_box_overlay'
    box.style.cssText = 'position:fixed;inset:30% 25%;background:#eee;z-index:2199998'
    const host = document.createElement('div')
    host.className = 'trustarc_newcm_container'
    box.appendChild(host)
    outer.appendChild(box)
    document.body.appendChild(outer)
    const root = host.attachShadow({ mode: 'open' })
    root.innerHTML = '<p>We use cookies.</p><button id="accept_all_button">Accept All</button><button id="decline_all_button">Decline All</button>'
    root.getElementById('accept_all_button').addEventListener('click', () => { window.__accepted = true })
    root.getElementById('decline_all_button').addEventListener('click', () => { document.title = 'declined' })
  }, 400)
</script>
</body></html>`

const trustArcPopup: SmokeCheck = {
  name: 'privacy: TrustArc’s newer popup is declined in its shadow root, and its leftover full-page wrapper no longer takes the page’s clicks',
  async run(ctx) {
    const before = ctx.settings.get().hideCookieBanners
    ctx.settings.update({ hideCookieBanners: true })
    ctx.server.page('/privacy/trustarc', TRUSTARC)
    let tab: Tab | null = null
    try {
      tab = ctx.tabs.create(`${ctx.server.http}/privacy/trustarc`, { activate: true })
      const wc = tab.view.webContents
      await waitForPage(wc, 'the TrustArc fixture', 10_000, (u) => u.includes('/privacy/trustarc'))
      await waitFor(() => wc.getTitle() === 'declined', 10_000, 'Atelier to press Decline All in the shadow root')
      assert((await js<boolean>(wc, 'window.__accepted')) === false, 'Accept All is never pressed')
      assert((await display(wc, '.truste_cm_outerdiv')) === 'none', 'the full-page wrapper is hidden')
      // A real click on the page lands on the page, not on the wrapper.
      const r = await js<{ x: number; y: number }>(wc, '(() => { const b = document.getElementById("behind").getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) } })()')
      const top = await js<string>(wc, `document.elementFromPoint(${r.x}, ${r.y})?.id ?? ''`)
      assert(top === 'behind', `the page's button is on top where it is drawn (got "${top}")`)
      wc.sendInputEvent({ type: 'mouseMove', x: r.x, y: r.y })
      await new Promise((done) => setTimeout(done, 120))
      wc.sendInputEvent({ type: 'mouseDown', x: r.x, y: r.y, button: 'left', clickCount: 1 })
      wc.sendInputEvent({ type: 'mouseUp', x: r.x, y: r.y, button: 'left', clickCount: 1 })
      await waitFor(() => js<number>(wc, 'window.__behind').then((n) => n === 1), 5000, 'a click to reach the page’s button')
    } finally {
      close(ctx, tab)
      ctx.settings.update({ hideCookieBanners: before })
    }
  },
}

const gpc: SmokeCheck = {
  name: 'privacy: Global Privacy Control’s header and navigator flag agree in the page and its iframe',
  async run(ctx) {
    const before = ctx.settings.get().globalPrivacyControl
    const seen = new Map<string, string | undefined>()
    const record = (path: string, html: string) =>
      ctx.server.route(path, (req, res) => {
        const header = req.headers['sec-gpc']
        seen.set(path, Array.isArray(header) ? header[0] : header)
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html)
      })
    record('/privacy/gpc', `<!doctype html><html><head><meta charset="utf-8"><title>GPC</title></head><body><iframe src="/privacy/gpc-frame"></iframe></body></html>`)
    record('/privacy/gpc-frame', `<!doctype html><html><body>frame</body></html>`)
    let tab: Tab | null = null
    try {
      ctx.settings.update({ globalPrivacyControl: true })
      tab = ctx.tabs.create(`${ctx.server.http}/privacy/gpc`, { activate: true })
      const wc = tab.view.webContents
      await waitForPage(wc, 'the GPC fixture', 10_000, (u) => u.includes('/privacy/gpc'))
      await waitFor(() => seen.has('/privacy/gpc-frame'), 5000, 'the iframe to load')
      assert(seen.get('/privacy/gpc') === '1' && seen.get('/privacy/gpc-frame') === '1', 'Sec-GPC goes with the page and its iframe')
      const top = await js<unknown>(wc, 'navigator.globalPrivacyControl')
      const frame = await js<unknown>(wc, 'document.querySelector("iframe").contentWindow.navigator.globalPrivacyControl')
      assert(top === true, `the page sees navigator.globalPrivacyControl (got ${String(top)})`)
      assert(frame === true, `the iframe sees it too (got ${String(frame)})`)
      // A blank iframe the page attaches first (protected against fingerprinting at once, PV-15) and points at a page
      // afterwards still gets that page's own preload, and with it the flag.
      const lazy = await js<unknown>(
        wc,
        `new Promise((done) => { const f = document.createElement('iframe'); document.body.appendChild(f); f.onload = () => done(f.contentWindow.navigator.globalPrivacyControl); f.src = '/privacy/gpc-frame' })`,
      )
      assert(lazy === true, `an iframe given its page after it was attached sees it too (got ${String(lazy)})`)
    } finally {
      close(ctx, tab)
      ctx.settings.update({ globalPrivacyControl: before })
    }
  },
}

const adApis: SmokeCheck = {
  name: 'privacy: Chromium’s ad APIs (Topics, Protected Audience, fenced frames) are gone from pages (PV-05)',
  async run(ctx) {
    ctx.server.page('/privacy/ad-apis', PLAIN)
    let tab: Tab | null = null
    try {
      tab = ctx.tabs.create(`${ctx.server.http}/privacy/ad-apis`, { activate: true })
      const wc = tab.view.webContents
      await waitForPage(wc, 'the ad API fixture', 10_000, (u) => u.includes('/privacy/ad-apis'))
      const seen = await js<Record<string, boolean>>(
        wc,
        `({ browsingTopics: 'browsingTopics' in document, joinAdInterestGroup: 'joinAdInterestGroup' in navigator, runAdAuction: 'runAdAuction' in navigator, fencedFrames: typeof HTMLFencedFrameElement !== 'undefined', sharedStorage: 'sharedStorage' in window })`,
      )
      const left = Object.entries(seen).filter(([, on]) => on).map(([name]) => name)
      assert(left.length === 0, `no ad API is left for pages (still there: ${left.join(', ')})`)
    } finally {
      close(ctx, tab)
    }
  },
}

/** The same smoke server as another site: 127.0.0.1 and localhost are different sites (PV-06, PV-10). */
const otherSite = (ctx: SmokeContext): string => ctx.server.http.replace('127.0.0.1', 'localhost')

/** Records what each path was asked with (its full address and headers), for the checks below. */
function recorder(ctx: SmokeContext, path: string, html = '<!doctype html><html><head><meta charset="utf-8"><title>landed</title></head><body>landed</body></html>') {
  const seen: { url: string; headers: Record<string, string | string[] | undefined> }[] = []
  ctx.server.route(path, (req, res) => {
    seen.push({ url: req.url ?? '', headers: req.headers })
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html)
  })
  return seen
}

const cleanLinks: SmokeCheck = {
  name: 'privacy: a cross-site link loses its tracking parameters before it is sent, and a same-site one keeps them (PV-06)',
  async run(ctx) {
    const before = ctx.settings.get().cleanLinks
    const landing = recorder(ctx, '/privacy/landing')
    const other = otherSite(ctx)
    ctx.server.page(
      '/privacy/links',
      `<!doctype html><html><head><meta charset="utf-8"><title>Links</title></head><body>
<a id="cross" href="${other}/privacy/landing?fbclid=abc123&keep=1">cross-site</a>
<a id="same" href="/privacy/landing?fbclid=abc123&keep=2">same-site</a>
<a id="same-noref" rel="noreferrer" href="/privacy/landing?fbclid=abc123&keep=3">same-site, no referrer</a></body></html>`,
    )
    let tab: Tab | null = null
    try {
      ctx.settings.update({ cleanLinks: true })
      tab = ctx.tabs.create(`${ctx.server.http}/privacy/links`, { activate: true })
      const wc = tab.view.webContents
      await waitForPage(wc, 'the links fixture', 10_000, (u) => u.endsWith('/privacy/links'))
      await js(wc, 'document.getElementById("cross").click()')
      await waitForPage(wc, 'the cross-site landing', 10_000, (u) => u.includes('/privacy/landing'))
      assert(wc.getURL() === `${other}/privacy/landing?keep=1`, `the tab shows the clean address (got ${wc.getURL()})`)
      assert(landing.length === 1 && landing[0]?.url === '/privacy/landing?keep=1', `the site never received fbclid (got ${landing.map((l) => l.url).join(', ')})`)
      await wc.loadURL(`${ctx.server.http}/privacy/links`)
      await js(wc, 'document.getElementById("same").click()')
      await waitForPage(wc, 'the same-site landing', 10_000, (u) => u.includes('keep=2'))
      assert(wc.getURL().endsWith('/privacy/landing?fbclid=abc123&keep=2'), `a site’s own link keeps its parameters (got ${wc.getURL()})`)
      // The same site is judged by who started the navigation, so a rel=noreferrer link on the site keeps them too.
      await wc.loadURL(`${ctx.server.http}/privacy/links`)
      await js(wc, 'document.getElementById("same-noref").click()')
      await waitForPage(wc, 'the same-site landing without a referrer', 10_000, (u) => u.includes('keep=3'))
      assert(wc.getURL().endsWith('/privacy/landing?fbclid=abc123&keep=3'), `a site’s own rel=noreferrer link keeps its parameters (got ${wc.getURL()})`)
      // Switched off, a cross-site link goes as it is.
      ctx.settings.update({ cleanLinks: false })
      await wc.loadURL(`${ctx.server.http}/privacy/links`)
      await js(wc, 'document.getElementById("cross").click()')
      await waitForPage(wc, 'the unfiltered landing', 10_000, (u) => u.includes('keep=1'))
      assert(wc.getURL().includes('fbclid=abc123'), `with the switch off the address is left alone (got ${wc.getURL()})`)
    } finally {
      close(ctx, tab)
      ctx.settings.update({ cleanLinks: before })
    }
  },
}

const speculation: SmokeCheck = {
  name: 'privacy: pages a page’s speculation rules ask for are never fetched, and the click still loads (PV-11)',
  async run(ctx) {
    const next = recorder(ctx, '/privacy/spec-next')
    const render = recorder(ctx, '/privacy/spec-render')
    ctx.server.page(
      '/privacy/spec',
      `<!doctype html><html><head><meta charset="utf-8"><title>Speculation</title></head><body><a id="next" href="/privacy/spec-next">next</a>
<script type="speculationrules">{"prefetch":[{"source":"list","urls":["/privacy/spec-next"]}],"prerender":[{"source":"list","urls":["/privacy/spec-render"]}]}</script></body></html>`,
    )
    let tab: Tab | null = null
    try {
      tab = ctx.tabs.create(`${ctx.server.http}/privacy/spec`, { activate: true })
      const wc = tab.view.webContents
      await waitForPage(wc, 'the speculation fixture', 10_000, (u) => u.endsWith('/privacy/spec'))
      await new Promise((done) => setTimeout(done, 2000))
      assert(next.length === 0 && render.length === 0, `nothing was fetched ahead of a click (prefetch ${next.length}, prerender ${render.length})`)
      await js(wc, 'document.getElementById("next").click()')
      await waitForPage(wc, 'the clicked page', 10_000, (u) => u.endsWith('/privacy/spec-next'))
      await waitFor(() => next.some((r) => r.headers['sec-purpose'] === undefined), 5000, 'the click to load the page itself')
    } finally {
      close(ctx, tab)
    }
  },
}

const referrer: SmokeCheck = {
  name: 'privacy: a page asking to send its full address to other sites sends only its origin (PV-10)',
  async run(ctx) {
    const pixel = recorder(ctx, '/privacy/ref-pixel', '')
    ctx.server.page(
      '/privacy/ref',
      `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="unsafe-url"><title>Referrer</title></head><body><img src="${otherSite(ctx)}/privacy/ref-pixel"></body></html>`,
    )
    let tab: Tab | null = null
    try {
      tab = ctx.tabs.create(`${ctx.server.http}/privacy/ref?secret=1`, { activate: true })
      await waitForPage(tab.view.webContents, 'the referrer fixture', 10_000, (u) => u.includes('/privacy/ref'))
      await waitFor(() => pixel.length > 0, 5000, 'the cross-site image request')
      assert(pixel[0]?.headers.referer === `${ctx.server.http}/`, `the other site sees the origin only (got ${String(pixel[0]?.headers.referer)})`)
    } finally {
      close(ctx, tab)
    }
  },
}

// ---- Brave's protections that run on this computer (PV-12 to PV-18) ----

/** What a page reports of its canvas, device and APIs, the way fingerprinting scripts read them. */
const FINGERPRINT_PROBE = `(async () => {
  const c = document.createElement('canvas')
  c.width = 220; c.height = 60
  const g = c.getContext('2d')
  g.fillStyle = '#f60'; g.fillRect(0, 0, 220, 60)
  g.fillStyle = '#069'; g.font = '18px Arial'; g.fillText('Atelier fingerprint \u{1F600}', 4, 30)
  const url = c.toDataURL()
  const again = c.toDataURL()
  const full = Array.from(g.getImageData(0, 0, 220, 60).data)
  const part = Array.from(g.getImageData(40, 10, 100, 40).data)
  let partMatches = true
  for (let y = 0; y < 40 && partMatches; y++) for (let x = 0; x < 100 * 4; x++) if (part[y * 400 + x] !== full[((y + 10) * 220 + 40) * 4 + x]) { partMatches = false; break }
  // One pixel at a time reads what the whole canvas reads: no small read is left exact.
  let pixelsMatch = true
  for (let y = 0; y < 60 && pixelsMatch; y += 3) for (let x = 0; x < 220; x += 7) {
    const one = g.getImageData(x, y, 1, 1).data
    const at = (y * 220 + x) * 4
    if (one[0] !== full[at] || one[1] !== full[at + 1] || one[2] !== full[at + 2]) { pixelsMatch = false; break }
  }
  // A frame the page reaches through contentWindow, frames[i] or HTML it parses gives the protected canvas too.
  const frame = document.createElement('iframe')
  document.body.appendChild(frame)
  const fromFrame = frame.contentWindow.HTMLCanvasElement.prototype.toDataURL.call(c)
  document.body.appendChild(document.createElement('iframe'))
  const fromFrames = window.frames[window.frames.length - 1].HTMLCanvasElement.prototype.toDataURL.call(c)
  const holder = document.createElement('div')
  document.body.appendChild(holder)
  holder.innerHTML = '<iframe></iframe>'
  const fromHtml = window[window.length - 1].HTMLCanvasElement.prototype.toDataURL.call(c)
  // An OffscreenCanvas exports and reads protected pixels too.
  const oc = new OffscreenCanvas(220, 60)
  const og = oc.getContext('2d')
  og.fillStyle = '#f60'; og.fillRect(0, 0, 220, 60); og.fillStyle = '#069'; og.fillRect(20, 20, 120, 20)
  const bytes = new Uint8Array(await (await oc.convertToBlob()).arrayBuffer())
  let offscreen = 0
  for (let i = 0; i < bytes.length; i++) offscreen = (Math.imul(offscreen, 31) + bytes[i]) | 0
  const offPixels = Array.from(og.getImageData(0, 0, 220, 60).data)
  let offscreenRead = 0
  for (let i = 0; i < offPixels.length; i++) offscreenRead = (Math.imul(offscreenRead, 31) + offPixels[i]) | 0
  const battery = navigator.getBattery ? await navigator.getBattery() : null
  return {
    url, stable: url === again, partMatches, pixelsMatch, frameMatches: fromFrame === url && fromFrames === url && fromHtml === url, offscreen, offscreenRead,
    native: Function.prototype.toString.call(HTMLCanvasElement.prototype.toDataURL),
    cores: navigator.hardwareConcurrency, memory: navigator.deviceMemory,
    connection: 'connection' in navigator, level: battery ? battery.level : 1, charging: battery ? battery.charging : true,
  }
})()`

interface Fingerprint {
  url: string
  stable: boolean
  partMatches: boolean
  pixelsMatch: boolean
  frameMatches: boolean
  offscreen: number
  offscreenRead: number
  native: string
  cores: number
  memory: number
  connection: boolean
  level: number
  charging: boolean
}

const fingerprinting: SmokeCheck = {
  name: 'privacy: fingerprinting protection gives each site its own stable canvas, caps device details and reads as native code (PV-15)',
  async run(ctx) {
    const before = ctx.settings.get().fingerprintProtection
    ctx.server.page('/privacy/fp', PLAIN)
    const read = async (base: string): Promise<Fingerprint> => {
      const tab = ctx.tabs.create(`${base}/privacy/fp`, { activate: true })
      try {
        await waitForPage(tab.view.webContents, 'the fingerprint fixture', 10_000, (u) => u.includes('/privacy/fp'))
        return await js<Fingerprint>(tab.view.webContents, FINGERPRINT_PROBE)
      } finally {
        close(ctx, tab)
      }
    }
    try {
      ctx.settings.update({ fingerprintProtection: true })
      const a = await read(ctx.server.http)
      const again = await read(ctx.server.http)
      const b = await read(otherSite(ctx))
      assert(a.stable && a.url === again.url, 'a site reads the same canvas every time in a session')
      assert(a.url !== b.url, 'two sites read different canvases')
      assert(a.partMatches, 'a region reads the same as that part of the whole canvas')
      assert(a.pixelsMatch, 'reading one pixel at a time gives what the whole canvas gives, so tiling recovers nothing')
      assert(a.frameMatches, 'an about:blank iframe’s untouched prototype, reached by contentWindow, frames[i] or parsed HTML, gives the same protected canvas')
      assert(a.offscreen === again.offscreen && a.offscreen !== b.offscreen, 'an OffscreenCanvas export is protected: stable on a site, different between sites')
      assert(a.offscreenRead !== b.offscreenRead, 'an OffscreenCanvas read is protected too')
      assert(/^function toDataURL\(\) \{ \[native code\] \}$/.test(a.native), `the wrapper reads as native code (got ${a.native})`)
      assert(!a.connection, 'navigator.connection is gone')
      assert(a.level === 1 && a.charging === true, `the battery reads full and charging (got ${a.level}, ${String(a.charging)})`)
      assert([2, 4, 8].includes(a.memory) || a.memory === undefined, `device memory is 2, 4 or 8 (got ${a.memory})`)
      ctx.settings.update({ fingerprintProtection: false })
      const plainA = await read(ctx.server.http)
      const plainB = await read(otherSite(ctx))
      assert(plainA.url === plainB.url && plainA.offscreen === plainB.offscreen, 'with the switch off every site reads the real canvas')
      assert(plainA.connection, 'with the switch off navigator.connection is back')
    } finally {
      ctx.settings.update({ fingerprintProtection: before })
    }
  },
}

const reporting: SmokeCheck = {
  name: 'privacy: reporting endpoints (NEL, Report-To, Reporting-Endpoints) never reach the browser (PV-16)',
  async run(ctx) {
    ctx.server.route('/privacy/reporting', (_req, res) => {
      res
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8', NEL: '{"report_to":"default","max_age":86400}', 'Report-To': '{"group":"default","max_age":86400,"endpoints":[{"url":"https://reports.example/"}]}', 'Reporting-Endpoints': 'default="https://reports.example/"' })
        .end('<!doctype html><title>Reporting</title>')
    })
    let tab: Tab | null = null
    try {
      tab = ctx.tabs.create(`${ctx.server.http}/privacy/reporting`, { activate: true })
      const wc = tab.view.webContents
      await waitForPage(wc, 'the reporting fixture', 10_000, (u) => u.includes('/privacy/reporting'))
      const seen = await js<string[]>(wc, `fetch(location.href).then((r) => ['nel', 'report-to', 'reporting-endpoints'].filter((h) => r.headers.has(h)))`)
      assert(seen.length === 0, `the page's responses carry no reporting headers (still there: ${seen.join(', ')})`)
    } finally {
      close(ctx, tab)
    }
  },
}

const filterEngine: SmokeCheck = {
  name: 'privacy: a filter engine built in the worker thread swaps in and blocks at once (PV-12, PV-13)',
  async run(ctx) {
    const blocker = adBlocker()
    assert(blocker, 'the ad blocker')
    const hits: string[] = []
    ctx.server.route('/privacy/own-filter.js', (req, res) => {
      hits.push(req.url ?? '')
      res.writeHead(200, { 'content-type': 'text/javascript' }).end('window.__ownFilterLoaded = true')
    })
    ctx.server.page('/privacy/own-filter', `<!doctype html><title>Own filter</title><script src="/privacy/own-filter.js"></script>`)
    const session = ctx.tabs.all()[0]?.view.webContents.session
    assert(session, 'the window’s session')
    const wasOn = blocker.enabled
    let tab: Tab | null = null
    try {
      // Your own filter, built by the real worker (out/main/filterWorker.js) and swapped in without a restart.
      // The swap comes first, so turning blocking on uses this engine and downloads nothing (smoke runs stay offline).
      const reply = await workerBuild()({ lists: ['[Adblock Plus 2.0]\n||ads.atelier-smoke.test^'], custom: '/privacy/own-filter.js^', resources: '' })
      assert(reply.ok, `the worker built an engine (${reply.ok ? '' : reply.error})`)
      if (!reply.ok) return
      assert(reply.customRules === 1, `the worker counted your filter (got ${reply.customRules})`)
      blocker.replace(reply.bytes)
      await blocker.setEnabled(session, true)
      tab = ctx.tabs.create(`${ctx.server.http}/privacy/own-filter`, { activate: true })
      await waitForPage(tab.view.webContents, 'the own-filter fixture', 10_000, (u) => u.includes('/privacy/own-filter'))
      await new Promise((done) => setTimeout(done, 500))
      assert(hits.length === 0, 'your own filter blocks the script')
      assert((await js<boolean | undefined>(tab.view.webContents, 'window.__ownFilterLoaded')) !== true, 'the blocked script never ran')
    } finally {
      close(ctx, tab)
      if (!wasOn) await blocker.setEnabled(session, false)
    }
  },
}

const forgetOnClose: SmokeCheck = {
  name: 'privacy: a site marked Forget loses its cookies and storage once its last tab closes, and others keep theirs (PV-18)',
  async run(ctx) {
    ctx.server.route('/privacy/forget', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'remember=me; Path=/; Max-Age=3600' }).end('<!doctype html><title>Forget</title><script>localStorage.setItem("remember", "me")</script>')
    })
    const session = ctx.tabs.all()[0]?.view.webContents.session
    assert(session, 'the window’s session')
    const store = privacyExceptions.storeFor(session)
    assert(store, 'the profile’s privacy exceptions')
    // A site of its own (any *.localhost is this machine), so no other smoke tab keeps it open.
    const port = new URL(ctx.server.http).port
    const forgotten = `http://atelier-forget.localhost:${port}`
    const kept = `http://atelier-kept.localhost:${port}`
    const site = siteOfHost('atelier-forget.localhost') ?? 'atelier-forget.localhost'
    const cookieAt = async (base: string): Promise<boolean> => (await session.cookies.get({ url: base })).some((c) => c.name === 'remember')
    const storedAt = async (wc: WebContents): Promise<string | null> => js<string | null>(wc, 'localStorage.getItem("remember")')
    let marked: Tab | null = null
    let other: Tab | null = null
    try {
      store.set('forget', site, true)
      marked = ctx.tabs.create(`${forgotten}/privacy/forget`, { activate: true })
      other = ctx.tabs.create(`${kept}/privacy/forget`, { activate: false })
      await waitForPage(marked.view.webContents, 'the marked site', 10_000, (u) => u.includes('/privacy/forget'))
      await waitForPage(other.view.webContents, 'the other site', 10_000, (u) => u.includes('/privacy/forget'))
      assert(await cookieAt(forgotten), 'the marked site set its cookie')
      close(ctx, marked)
      marked = null
      await waitFor(async () => !(await cookieAt(forgotten)), 8000, 'the marked site’s cookie to go')
      assert(await cookieAt(kept), 'a site not marked keeps its cookie')
      // Its storage went too: a new visit finds no saved value before the page sets it again.
      const again = ctx.tabs.create('about:blank', { activate: true })
      try {
        ctx.server.page('/privacy/forget-read', '<!doctype html><title>Read</title>')
        await again.view.webContents.loadURL(`${forgotten}/privacy/forget-read`)
        assert((await storedAt(again.view.webContents)) === null, 'the marked site’s local storage is gone')
      } finally {
        close(ctx, again)
      }
    } finally {
      close(ctx, marked)
      close(ctx, other)
      store.set('forget', site, false)
    }
  },
}

export const privacySmoke: SmokeGroup = {
  group: 'PRIVACY',
  checks: [httpsFirst, cookieBanners, trustArcPopup, gpc, adApis, cleanLinks, speculation, referrer, fingerprinting, reporting, filterEngine, forgetOnClose],
  shots: [],
}
