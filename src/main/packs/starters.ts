/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Starters for apps a companion builds (docs/apps.md › Companions as
// builders): create_pack({ starter }) begins a draft from one of these, so
// the first version already follows the rules and the design guidance:
// light and dark, phones, keyboard use, real-looking sample data, empty,
// loading and error states, and the test hook (atelier.test.ready) that
// test_pack's playtest reads. Each comes with a filled-in design.md, the
// brief the companion changes first when the app becomes something else.
//
// app, dashboard, list-detail and tool are React apps (build: 'react') on the
// shared component set (templates/shared.ts); their own files are in
// templates/.starters/ (the stylesheets are text, in shared.ts and here). kit-app, the games, story, phone-controller and sorter
// are readable modules on the kit, linking Atelier UI (ui.css, APP-UI) first.
import { BRAND_NAME } from '@shared/branding'
import type { PackApp, PackManifest } from '@shared/packs'
import { NO_PACK_PERMISSIONS } from '@shared/packs'
import { PHONE_APP, PHONE_APP_STYLE, PHONE_PAGE, PHONE_SCRIPT, PHONE_STYLE } from './starterPhone'
import { REACT_APP_CSS, reactUiFiles, withBrand } from './templates/shared'
import appApp from './templates/.starters/app/src/App.tsx?raw'
import dashboardApp from './templates/.starters/dashboard/src/App.tsx?raw'
import dashboardData from './templates/.starters/dashboard/src/data.ts?raw'
import designApp from './templates/.starters/design/app.md?raw'
import designDashboard from './templates/.starters/design/dashboard.md?raw'
import designGame2d from './templates/.starters/design/game-2d.md?raw'
import designGame3d from './templates/.starters/design/game-3d.md?raw'
import designKitApp from './templates/.starters/design/kit-app.md?raw'
import designListDetail from './templates/.starters/design/list-detail.md?raw'
import designPhone from './templates/.starters/design/phone-controller.md?raw'
import designSorter from './templates/.starters/design/sorter.md?raw'
import designStory from './templates/.starters/design/story.md?raw'
import designTool from './templates/.starters/design/tool.md?raw'
import kitAppPage from './templates/.starters/kit-app/index.html?raw'
import kitAppMain from './templates/.starters/kit-app/main.js?raw'
import listDetailApp from './templates/.starters/list-detail/src/App.tsx?raw'
import listDetailData from './templates/.starters/list-detail/src/data.ts?raw'
import reactPage from './templates/.starters/react/index.html?raw'
import reactMain from './templates/.starters/react/main.tsx?raw'
import toolApp from './templates/.starters/tool/src/App.tsx?raw'

const KIT_UI = '/__atelier/kit/1/atelier-kit/ui.css'

/** Every starter; app is the default for an app with real UI. */
/** kit-app's style.css (text here: Vitest reads .css imports as empty). */
const KIT_APP_STYLE = `/* ${BRAND_NAME} UI (linked first) brings the tokens, Inter and the ax-* components; this file adds only what this app needs. */
.ax-stats { grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); }
.ax-card--flush > .ax-card__header .ax-search { width: min(100%, 320px); }
.book-progress { width: 120px; }
/* The sample notice: its words take the room, Clear samples sits at the end. */
.sample-notice { align-items: center; }
.sample-notice > p { flex: 1; margin: 0; }
/* The count on the current shelf sits on the brand tint: the secondary text colour keeps it readable. */
.ax-nav__item[aria-current='page'] .ax-nav__count { color: var(--text-secondary); }
@media (max-width: 759.98px) { .book-progress, .book-pages { display: none; } }
`

export const STARTERS = ['app', 'dashboard', 'list-detail', 'tool', 'kit-app', 'game-3d', 'game-2d', 'story', 'phone-controller', 'sorter'] as const
export type Starter = (typeof STARTERS)[number]

/** The starters that are React apps (build: 'react'). */
export const REACT_STARTERS: readonly Starter[] = ['app', 'dashboard', 'list-detail', 'tool']

/** What each starter is, in a line, for create_pack's description and the guides. */
export const STARTER_SUMMARIES: Record<Starter, string> = {
  app: 'React, the default for an app: an app shell, a list with search, an add dialog with a form, empty, loading and error states, saved with atelier.storage',
  dashboard: 'React: stat cards, a recharts chart and a TanStack table with sorting, a filter and pages, on sample data',
  'list-detail': 'React: a list beside the open item (an inbox); on a phone the panes stack',
  tool: 'React, an AI tool: the input beside the result, written by atelier.ai.stream (asks for the model)',
  'kit-app': 'no framework: Atelier UI’s app shell, ui.js and icons, saved with atelier.storage',
  'game-3d': 'three.js with the person’s companion',
  'game-2d': 'canvas',
  story: 'atelier.ai.session with a tool, and the companion’s lines',
  'phone-controller': 'atelier.server on the Wi-Fi: phones scan a QR code and send motion and buttons over a socket',
  sorter: 'atelier.ai.decide: typed quick decisions with probabilities, acting only when sure',
}

/** The file to read first when changing a starter into the app that was asked for. */
export function starterEntry(starter: Starter): string {
  return REACT_STARTERS.includes(starter) ? 'app/src/App.tsx' : 'app/main.js'
}

const escapeHtml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const PAGE = (title: string): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="${KIT_UI}">
<link rel="stylesheet" href="./style.css">
<script type="module" src="./main.js"></script>
</head>
<body>
<main id="app"></main>
</body>
</html>
`

const STYLE = `/* ${BRAND_NAME} UI (linked first) brings the tokens, Inter and the ax-* components; this file adds only what this app needs. */
html, body { height: 100%; }
.hud { position: fixed; top: var(--space-3); left: var(--space-3); padding: var(--space-1) var(--space-3); border-radius: var(--radius-pill); background: var(--bg-raised); box-shadow: 0 0 0 var(--hairline) var(--border-card), var(--shadow-sm); font-size: var(--text-md); font-weight: 600; font-variant-numeric: tabular-nums; }
.log { display: grid; gap: var(--space-3); min-height: 160px; line-height: 1.65; font-size: var(--text-ui); }
.log > p { margin: 0; white-space: pre-wrap; }
.log .you { color: var(--text-secondary); font-weight: 600; }
.log .line { display: flex; gap: var(--space-2); align-items: flex-start; color: var(--text-secondary); }
.panes { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: var(--space-4); align-items: start; }
.sorted { display: grid; gap: var(--space-2); margin: 0; padding: 0; list-style: none; }
.sorted > li { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: var(--space-2-5) var(--space-3); border-radius: var(--radius-md); background: var(--bg-subtle); overflow-wrap: anywhere; }
.sorted > li > .text { flex: 1 1 200px; min-width: 0; }
@media (max-width: 759.98px) { .panes { grid-template-columns: minmax(0, 1fr); } }
`

const GAME_3D = `// A companion on a stage: the arrow keys (or WASD) move it, and it cheers
// when it reaches the star. three.js and atelier-kit come from the ${BRAND_NAME} kit.
import * as THREE from 'three'
import { character } from 'atelier-kit/character.js'

const app = document.getElementById('app')
const hud = Object.assign(document.createElement('div'), { className: 'hud', textContent: 'Find the star' })
document.body.append(hud)

const renderer = new THREE.WebGLRenderer({ antialias: true })
renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
app.replaceWith(renderer.domElement)
const scene = new THREE.Scene()
// Colours from ${BRAND_NAME} UI's tokens: the page's own for the stage (it follows light and dark), the companion's accent for the stand-in.
const probe = document.body.appendChild(Object.assign(document.createElement('span'), { hidden: true }))
const token = (name) => ((probe.style.color = \`var(\${name})\`), getComputedStyle(probe).color)
const paintStage = () => (scene.background = new THREE.Color(getComputedStyle(document.body).backgroundColor))
paintStage()
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paintStage)
scene.add(new THREE.HemisphereLight(0xffffff, 0x8877aa, 2.2))
const sun = new THREE.DirectionalLight(0xffffff, 1.5)
sun.position.set(3, 6, 4)
scene.add(sun)
const ground = new THREE.Mesh(new THREE.CircleGeometry(6, 48), new THREE.MeshToonMaterial({ color: 0x9fd8a8 }))
ground.rotation.x = -Math.PI / 2
scene.add(ground)
const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.25), new THREE.MeshToonMaterial({ color: 0xffd34d }))
scene.add(star)
const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100)
camera.position.set(0, 4, 7.5)
camera.lookAt(0, 0.5, 0)

// The person's companion plays (the manifest's cast); a plain block stands in if there is none.
const [me] = await atelier.cast.members()
const player = me ? await character(me.look, { mood: 'idle' }) : null
const body = player ? player.object3d : new THREE.Mesh(new THREE.BoxGeometry(0.6, 1, 0.6), new THREE.MeshToonMaterial({ color: new THREE.Color(token('--accent')) }))
scene.add(body)

let score = 0
const placeStar = () => star.position.set((Math.random() - 0.5) * 8, 0.4, (Math.random() - 0.5) * 8)
placeStar()

const keys = new Set()
addEventListener('keydown', (e) => keys.add(e.key.toLowerCase()))
addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()))

const resize = () => {
  renderer.setSize(innerWidth, innerHeight)
  camera.aspect = innerWidth / innerHeight
  camera.updateProjectionMatrix()
}
addEventListener('resize', resize)
resize()

let last = performance.now()
let blinkIn = 3
let moving = null
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000)
  last = now
  const speed = 3 * dt
  const dx = (keys.has('arrowright') || keys.has('d') ? 1 : 0) - (keys.has('arrowleft') || keys.has('a') ? 1 : 0)
  const dz = (keys.has('arrowdown') || keys.has('s') ? 1 : 0) - (keys.has('arrowup') || keys.has('w') ? 1 : 0)
  body.position.x = THREE.MathUtils.clamp(body.position.x + dx * speed, -5, 5)
  body.position.z = THREE.MathUtils.clamp(body.position.z + dz * speed, -5, 5)
  if (dx || dz) body.rotation.y = Math.atan2(dx, dz)
  // Runs while it moves (3 units a second keeps the steps with the ground), and stands when it stops.
  const gait = dx || dz ? 'run' : null
  if (gait !== moving) {
    moving = gait
    player?.move(gait, 3)
  }
  star.rotation.y += dt * 2
  if (body.position.distanceTo(new THREE.Vector3(star.position.x, 0, star.position.z)) < 0.7) {
    score++
    hud.textContent = 'Stars: ' + score
    player?.setMood('happy')
    setTimeout(() => player?.setMood('idle'), 1200)
    void atelier.status.set({ text: score + ' stars', badge: score })
    placeStar()
  }
  if ((blinkIn -= dt) < 0) {
    player?.blink()
    blinkIn = 2.5 + Math.random() * 3
  }
  player?.update(dt)
  renderer.render(scene, camera)
  atelier.test?.ready({ score, x: body.position.x, z: body.position.z })
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)
`

const GAME_2D = `// A small arcade: move with the arrow keys (or WASD), catch the dots, and
// the score shows on the app's row in the sidebar.
const app = document.getElementById('app')
const canvas = document.createElement('canvas')
const hud = Object.assign(document.createElement('div'), { className: 'hud', textContent: 'Score: 0' })
app.replaceWith(canvas)
document.body.append(hud)
const ctx = canvas.getContext('2d')
// Colours from ${BRAND_NAME} UI's tokens (read again when the theme changes): the page, the companion's accent and a warm star.
const probe = document.body.appendChild(Object.assign(document.createElement('span'), { hidden: true }))
const token = (name) => ((probe.style.color = \`var(\${name})\`), getComputedStyle(probe).color)
let paint = {}
const repaint = () => (paint = { page: getComputedStyle(document.body).backgroundColor, player: token('--accent'), star: token('--status-needs-input') })
repaint()
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', repaint)

const player = { x: 100, y: 100, r: 16 }
const dot = { x: 300, y: 200, r: 8 }
let score = 0
const keys = new Set()
addEventListener('keydown', (e) => keys.add(e.key.toLowerCase()))
addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()))

const resize = () => {
  canvas.width = innerWidth * devicePixelRatio
  canvas.height = innerHeight * devicePixelRatio
  canvas.style.width = innerWidth + 'px'
  canvas.style.height = innerHeight + 'px'
  ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0)
}
addEventListener('resize', resize)
resize()

const moveDot = () => Object.assign(dot, { x: 40 + Math.random() * (innerWidth - 80), y: 60 + Math.random() * (innerHeight - 100) })

let last = performance.now()
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000)
  last = now
  const speed = 260 * dt
  if (keys.has('arrowleft') || keys.has('a')) player.x -= speed
  if (keys.has('arrowright') || keys.has('d')) player.x += speed
  if (keys.has('arrowup') || keys.has('w')) player.y -= speed
  if (keys.has('arrowdown') || keys.has('s')) player.y += speed
  player.x = Math.max(player.r, Math.min(innerWidth - player.r, player.x))
  player.y = Math.max(player.r, Math.min(innerHeight - player.r, player.y))
  if (Math.hypot(player.x - dot.x, player.y - dot.y) < player.r + dot.r) {
    score++
    hud.textContent = 'Score: ' + score
    void atelier.status.set({ text: 'Score ' + score, badge: score })
    moveDot()
  }
  ctx.fillStyle = paint.page
  ctx.fillRect(0, 0, innerWidth, innerHeight)
  ctx.fillStyle = paint.star
  ctx.beginPath()
  ctx.arc(dot.x, dot.y, dot.r, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = paint.player
  ctx.beginPath()
  ctx.arc(player.x, player.y, player.r, 0, Math.PI * 2)
  ctx.fill()
  atelier.test?.ready({ score, x: Math.round(player.x), y: Math.round(player.y) })
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)
`

const SORTER = `// A sorter on ${BRAND_NAME}'s quick decisions (atelier.ai.decide): one line per message,
// each gets a topic and an urgency with how sure the model is. No text is
// written, so it runs in about a tenth of a second on the person's decision
// model, or on their Claude engine when they have none. Unsure answers are
// shown as unsure instead of guessed.
import { h, render } from 'atelier-kit/ui.js'

const TOPICS = { billing: 'Payments, invoices, refunds', bug: 'Something is broken or not working', question: 'A question about how something works', other: null }
const URGENCY = ['Can wait', 'Today', 'Right now']
const TONES = { billing: 'violet', bug: 'red', question: 'blue', other: 'gray' }
const app = document.getElementById('app')
app.className = 'ax-app ax-app--wide'
app.innerHTML = '<header class="ax-page-header"><div class="ax-page-header__text"><h1 class="ax-page-header__title">Sort messages</h1><p class="ax-page-header__subtitle">A topic and an urgency for each, and how sure it is.</p></div></header>'
  + '<div class="panes"><section class="ax-card ax-stack"><div class="ax-field"><label class="ax-label" for="in">Messages, one per line</label>'
  + '<textarea class="ax-textarea" id="in" rows="8">My card was charged twice for order 4118\\nThe export button does nothing on Windows\\nDo you ship to Belgium?</textarea></div>'
  + '<div class="ax-cluster"><button class="ax-btn ax-btn--accent" id="go" type="button"><span data-icon="list-filter"></span>Sort</button></div></section>'
  + '<section class="ax-card ax-stack"><h2 class="ax-card__title">Sorted</h2><ul id="out" class="sorted" aria-live="polite"></ul>'
  + '<div class="ax-empty" id="none"><span class="ax-empty__icon"><span data-icon="inbox"></span></span><p class="ax-empty__title">Nothing sorted yet</p><p>Add messages and press Sort.</p></div></section></div>'
const input = document.getElementById('in')
const out = document.getElementById('out')
const none = document.getElementById('none')
const go = document.getElementById('go')
const pct = (p) => Math.round(p * 100) + '%'
const row = (text, ...badges) => h('li', null, h('span', { class: 'text' }, text), ...badges)
go.addEventListener('click', async () => {
  const lines = input.value.split('\\n').map((l) => l.trim()).filter(Boolean).slice(0, 20)
  if (!lines.length) return input.focus()
  go.disabled = true
  none.hidden = true
  render(out)
  let sorted = 0
  for (const line of lines) {
    const li = row(line, h('span', { class: 'ax-badge' }, 'Sorting…'))
    out.append(li)
    try {
      const { answers, source } = await atelier.ai.decide(line, {
        topic: { type: 'choice', instructions: 'What is this message about?', criteria: TOPICS },
        urgency: { type: 'score', instructions: 'How soon does it need an answer?', criteria: URGENCY },
      })
      // Claude's own estimates are less calibrated than a decision model's: ask for more before trusting them.
      const sure = source === 'model' ? 0.75 : 0.85
      const topic = answers.topic.choice
      const topicP = answers.topic.probabilities[topic]
      const level = Math.round(answers.urgency.score)
      li.replaceWith(row(line,
        topicP >= sure ? h('span', { class: 'ax-badge', 'data-tone': TONES[topic] ?? 'gray', title: pct(topicP) + ' sure' }, topic) : h('span', { class: 'ax-badge ax-badge--outline' }, 'Topic unsure'),
        answers.urgency.confidence >= 0.5 ? h('span', { class: 'ax-badge', 'data-tone': ['gray', 'amber', 'red'][level] ?? 'gray' }, URGENCY[level]) : h('span', { class: 'ax-badge ax-badge--outline' }, 'Urgency unsure')))
      sorted++
    } catch (err) {
      li.replaceWith(row(line, h('span', { class: 'ax-badge', 'data-tone': 'red' }, err.message)))
    }
  }
  go.disabled = false
  atelier.test?.ready({ sorted })
})
atelier.test?.ready({ sorted: 0 })
`

const STORY = `// A story told with the person's companion: the model can roll dice through
// the app's own tool, and the companion comments in character.
import { h } from 'atelier-kit/ui.js'

const app = document.getElementById('app')
app.className = 'ax-app'
app.innerHTML = '<header class="ax-page-header"><div class="ax-page-header__text"><h1 class="ax-page-header__title">A short adventure</h1><p class="ax-page-header__subtitle">Say what you do; the story answers, and your companion chimes in.</p></div></header>'
  + '<div class="ax-stack" style="--gap: var(--space-4)"><section class="ax-card"><div id="log" class="log" aria-live="polite"><p class="ax-muted" id="hint">Start with where you are, or what you hope to find.</p></div></section>'
  + '<form class="ax-card ax-stack" id="turn"><label class="ax-label" for="in">What do you do?</label><textarea class="ax-textarea" id="in" rows="2"></textarea>'
  + '<div class="ax-cluster"><button class="ax-btn ax-btn--accent" id="go" type="submit"><span data-icon="send"></span>Go</button></div></form></div>'
const log = document.getElementById('log')
const input = document.getElementById('in')
const go = document.getElementById('go')
const [me] = await atelier.cast.members()
const session = atelier.ai.session({
  system: 'You narrate a short, kind adventure in the second person. Keep each turn under 90 words. Use roll_dice when luck decides.',
  tier: 'smart',
  tools: [{ name: 'roll_dice', description: 'Rolls a six-sided die.', input: { type: 'object', properties: {} }, run: () => 1 + Math.floor(Math.random() * 6) }],
})
document.getElementById('turn').addEventListener('submit', async (e) => {
  e.preventDefault()
  const text = input.value.trim()
  if (!text) return input.focus()
  input.value = ''
  go.disabled = true
  document.getElementById('hint')?.remove()
  log.append(h('p', { class: 'you' }, text))
  try {
    const story = await session.send(text)
    log.append(h('p', null, story))
    if (me) log.append(h('p', { class: 'line' }, h('span', { class: 'ax-avatar ax-avatar--sm' }, me.name.slice(0, 2)), h('span', null, await atelier.cast.speak(me.ref, { situation: story.slice(0, 400) }))))
  } catch (err) {
    log.append(h('p', { class: 'ax-notice', 'data-tone': 'red' }, err.message))
  } finally {
    go.disabled = false
    input.focus()
    atelier.test?.ready({ turns: session.history().length })
  }
})
atelier.test?.ready({ turns: 0 })
`

const DESIGN: Record<Starter, string> = {
  app: designApp,
  dashboard: designDashboard,
  'list-detail': designListDetail,
  tool: designTool,
  'kit-app': designKitApp,
  'game-3d': designGame3d,
  'game-2d': designGame2d,
  story: designStory,
  'phone-controller': designPhone,
  sorter: designSorter,
}

/** A React starter's own files under app/src/, beside the shared component set. */
const REACT_OWN: Partial<Record<Starter, Record<string, string>>> = {
  app: { 'App.tsx': appApp },
  dashboard: { 'App.tsx': dashboardApp, 'data.ts': dashboardData },
  'list-detail': { 'App.tsx': listDetailApp, 'data.ts': listDetailData },
  tool: { 'App.tsx': toolApp },
}

/** A starter's files and manifest for a new draft. */
export function starterFiles(starter: Starter, base: Pick<PackManifest, 'id' | 'name' | 'description'> & { builtBy?: string }): Map<string, Buffer> {
  const react = REACT_STARTERS.includes(starter)
  const app: PackApp = {
    id: 'main',
    name: base.name,
    root: 'app',
    entry: 'index.html',
    build: react ? 'react' : 'kit',
    kind: starter.startsWith('game') || starter === 'phone-controller' ? 'game' : 'tool',
    kit: 1,
    sidebar: true,
  }
  if (starter === 'game-3d' || starter === 'story') app.cast = { min: 1, max: 1 }
  const permissions = {
    ...NO_PACK_PERMISSIONS,
    // Only the AI starters ask for the model; the others need nothing until the app does.
    ...(starter === 'tool' || starter === 'story' || starter === 'sorter' ? { model: true } : {}),
    ...(starter === 'story' ? { speak: true } : {}),
    // Its own web server on the Wi-Fi, for the phone page (atelier.server).
    ...(starter === 'phone-controller' ? { server: { lan: true } } : {}),
  }
  const manifest: PackManifest = {
    format: 'atelier-pack',
    manifestVersion: 2,
    id: base.id,
    name: base.name,
    version: '0.1.0',
    description: base.description,
    ...(base.builtBy ? { builtBy: base.builtBy } : {}),
    contributes: { apps: [app] },
    permissions,
  }
  const named = (text: string): string => withBrand(text.replaceAll('%APP_NAME%', () => base.name).replaceAll('%APP_TITLE%', () => escapeHtml(base.name)))
  const files = new Map<string, Buffer>([
    ['atelier-pack.json', Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`)],
    ['design.md', Buffer.from(named(DESIGN[starter]))],
  ])
  const add = (path: string, text: string): void => void files.set(path, Buffer.from(text))
  if (react) {
    add('app/index.html', named(reactPage))
    add('app/src/main.tsx', withBrand(reactMain))
    add('app/src/app.css', REACT_APP_CSS)
    // The app's name goes in as a string literal, quotes and all.
    for (const [path, text] of Object.entries(REACT_OWN[starter] ?? {})) add(`app/src/${path}`, withBrand(text.replaceAll("'%APP_NAME%'", () => JSON.stringify(base.name))))
    for (const [path, text] of reactUiFiles('app/src')) add(path, text)
    return files
  }
  if (starter === 'kit-app') {
    add('app/index.html', named(kitAppPage))
    add('app/style.css', KIT_APP_STYLE)
    add('app/main.js', withBrand(kitAppMain))
    return files
  }
  const main = starter === 'game-3d' ? GAME_3D : starter === 'game-2d' ? GAME_2D : starter === 'phone-controller' ? PHONE_APP : starter === 'sorter' ? SORTER : STORY
  add('app/index.html', PAGE(base.name))
  add('app/style.css', starter === 'phone-controller' ? PHONE_APP_STYLE : STYLE)
  add('app/main.js', main)
  if (starter === 'phone-controller') {
    // The page phones open, served by the app's own server from this folder.
    add('phone/index.html', PHONE_PAGE)
    add('phone/phone.css', PHONE_STYLE)
    add('phone/phone.js', PHONE_SCRIPT)
  }
  return files
}
