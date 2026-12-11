/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The build guide in parts (docs/apps.md › Creator mode): atelier_inspect({ guide })
// returns one focused recipe at a time, so a chat that builds an app pays
// for the parts it needs and a chat that doesn't pays nothing. This is the
// harness's progressive disclosure: a short core (BUILD_CONTEXT) comes once,
// with Creator mode, and create_pack's result only points here; references
// load on demand. Each stays well under the size at which tool results are
// trimmed; a test checks.

import { BRAND_NAME } from '@shared/branding'
import { BRAND_RECIPE, PACK_DESIGN_NOTES } from '@shared/appDesign'

export const GUIDE_TOPICS = ['apps', 'react', 'ui', 'design', 'content', 'kit', 'cast', 'ai', 'servers', 'connections', 'local-server', 'worlds', 'services', 'files', 'assets', 'notifications', 'sharing'] as const
export type GuideTopic = (typeof GUIDE_TOPICS)[number]

/** The largest a part may be: under the point where a long tool result is cut. */
export const GUIDE_MAX_CHARS = 3_500

export const BUILD_GUIDES: Record<GuideTopic, string> = {
  apps: `APPS (manifestVersion 2)
contributes.apps: [{ id, name, root (folder, default "app"), entry (default "index.html"), build: "react" | "kit" | "bundled", kind: "tool" | "game", icon?, sidebar?: true, kit?: 1, cast?: { min, max }, assets?: [slots], content?: [fields], isolated?: true, eval?: true }]
- Choose the build. "react", the default for any app with real UI: TSX and Tailwind that ${BRAND_NAME} compiles as it serves them, with React, Radix, recharts and more in the kit (guide "react"). "kit": plain JavaScript modules, no build step, for games, 3D and worlds, tiny tools or no framework (guides "ui" and "kit"). "bundled": the person's own build output (minified is fine; the review says it can't show it). The person's own toolchain is New app › Build in a project folder.
- Start from a starter: create_pack({ id, name, description, starter }). React: "app" (the default, and the one for an app with several sections: the shell with its sidebar, a page with a list, search, an add dialog and storage; add a page per section), "dashboard" (one page: stats, a chart, a table), "list-detail", "tool" (input beside the result). Kit: "kit-app", "game-3d", "game-2d", "story", "phone-controller", "sorter". Each has a design.md, its states, sample data and the test hook.
- Brief first: rewrite design.md for this app (guide "design"), tell the person the direction in two sentences, then build.
- The loop: write_pack_files writes many files in one call and the Studio reloads once they settle; edit_pack_file takes edits: [{ old, new }] for several changes to a file. Each write lists compile problems: fix them first. Then test_pack({ id, playtest: { steps } }) returns the app in light, dark and a 390×844 phone (views: [] for none), design findings with fixes, console errors and the app's state. Steps: { click: "Add expense" } (visible words or a label), { click: { selector } }, { click: [x, y] } (pixels of the pictures), { type: "text" } (into the focused field), { key: "Enter" }, { hover }, { scroll: { y } | { to } }, { wait: ms }, { capture: "name" }. Look at every picture, fix what's off, test again, then propose_pack.
- The sandbox: module scripts, workers, WebAssembly, its own iframes, inline <script> in its own HTML (allowed by hash; scripts added later are blocked). It reaches only the hosts in permissions.network (guide "servers"); no Node; it can't navigate away.
- Links out: <a href="https://…" target="_blank"> (or atelier.open(url) from a click) opens a tab on a click, 5 a minute, when its host is in permissions.network. For sites you can't list ahead (a reading list, link collection, dashboard linking out) ask for permissions: { links: "any" }: any public http(s) site, shown on the review. Else show it selectable, with a copy button. No target, javascript:, file:, data: do nothing. test_pack opens nothing: its links say "would open <url>". kind "game" may go full screen and lock the pointer; isolated: true gives SharedArrayBuffer; eval: true allows eval (shown on the review).
- Addresses work like a static host: in a pack with one app, /assets/x.js is the app's; about serves about.html; an address the app lacks serves the entry (client routes; React apps use HashRouter).
- atelier.status.set({ text, badge, progress }) shows on the app's sidebar row. Test hook: atelier.test?.ready(state) with what matters (score, step, count).
- Files in root may have spaces and & ' ( ) + , ! @ [ ] ~ = in their names. Limits: 5,000 files, 50 MB each, 300 MB.`,

  react: `REACT APPS (build: "react", kit: 1)
${BRAND_NAME} compiles each file as it serves it: TSX, TS and JSX (React's automatic runtime) and Tailwind v4 from the class names in your files. No npm, bundler or dev server: write the files and the Studio reloads.
- Files: app/index.html (<div id="root"> and <script type="module" src="./src/main.tsx">), src/main.tsx, src/App.tsx, src/app.css; "@/" is app/src/. The starters carry src/components/ui, shadcn-style on Radix: app-shell, page-header, stat-card, sample-notice, button, card, badge, input, field, select, checkbox, switch, tabs, dialog, sheet, dropdown-menu, popover, tooltip, command, table, chart, sonner, skeleton, empty; cn() in src/lib/utils.ts, src/lib/storage.ts (atelier.storage). Build pages on AppShell, PageHeader and StatCard, not copies of them; read a component before you use it.
- app.css: @import "tailwindcss"; then @import "atelier-kit/tailwind.css"; (the theme). A brand of its own is this block: the colour in light, then dark, where it stays calm (lighter and less saturated, never candy):
${BRAND_RECIPE}
- Fonts: @import "atelier-kit/fonts/<name>.css"; then --font-display (titles) and --font-body (the rest; Inter, the default, is always there): geist, plus-jakarta-sans, dm-sans, manrope, outfit, space-grotesk, fraunces, ibm-plex-sans, source-serif-4, geist-mono, jetbrains-mono (family "<Name> Variable", all with 400 to 700), instrument-serif ("Instrument Serif", 400 only: titles in font-normal).
- Density: <html data-density="comfortable"> makes text-xs to text-4xl 1 px larger, the spacing scale (p-, m-, gap-, w-, h-, size-) 10% larger and controls 36 px high.
- Theme names: background, foreground, card, popover, muted (muted-foreground), secondary, accent (a hover surface), primary (the brand; primary-foreground, primary-soft), companion (selection, its own actions), destructive, success, warning, info (each with -soft), border, input, ring, sidebar-*, chart-1…5, tone-green, -blue, -amber, -red, -violet, -teal, -pink, -gray (each with -soft). rounded-md 9 px, -lg 12, -xl 14; shadow-xs, -sm, -md; font-display. Dark follows the system.
- AppShell's page is an @container: size grids and panes with @md: … @6xl:, not md: and lg:, which follow the window.
- Libraries: react 19, react-dom/client; radix-ui (import { Dialog } from "radix-ui"), @base-ui/react; lucide-react; recharts 3 (in ChartContainer); @tanstack/react-table v8; react-day-picker v9; react-hook-form with zod and @hookform/resolvers/zod; sonner; cmdk; vaul; motion/react; zustand; react-router 8 (HashRouter); date-fns; clsx, tailwind-merge, class-variance-authority; tw-animate-css.
- Dates and numbers: Intl with navigator.language, the person's locale. Links out: <a href={url} target="_blank" rel="noreferrer">, from a click; a reading list or link collection asks for permissions: { links: "any" }, and test_pack's links say "would open <url>" (guide "apps").
- Refused: npm packages outside the kit, CSS modules, ?raw and ?url imports, @plugin and @config, Tailwind v3's @tailwind. A compile problem shows in the write's result and in the page.`,

  ui: `${BRAND_NAME} UI IN KIT APPS (kit: 1)
- Link it first: <link rel="stylesheet" href="/__atelier/kit/1/atelier-kit/ui.css">, then your CSS (it sits in cascade layers, so yours wins). Import its behaviour once: import { toast, dialog, confirm, h, render } from 'atelier-kit/ui.js'.
- Layout: .ax-shell > .ax-sidebar (__brand; .ax-nav with __section, __label, __item[aria-current="page"], __count; __foot), .ax-topbar (an .ax-shell__menu button opens the sidebar on a phone) and .ax-main > .ax-page. One column: .ax-app (--wide, --full). .ax-page-header (__text, __title, __subtitle, __actions), .ax-breadcrumb, .ax-tabs (--line).
- Data: .ax-stats > .ax-stat (__label, __value, __meta; .ax-delta--up, --down), .ax-card (__header, __title, __desc, __body, __footer; --flush), .ax-table in .ax-table-wrap (table[data-sortable] sorts by its headers; th[data-nosort]), .ax-pagination, .ax-list > .ax-row, .ax-pairs, .ax-filter-bar with .ax-chip.
- Overlays: a menu is <button popovertarget="m"> with <div id="m" popover class="ax-menu" role="menu"> holding role="menuitem" buttons; .ax-popover; data-tooltip="Settings" on any element; dialog.ax-dialog and .ax-sheet (--left, --bottom), opened with commandfor and command="show-modal", or ui.js's dialog({ title, body, actions }); toast("Saved", { tone: "success", action: { label: "Undo", onClick } }).
- Forms: .ax-field > .ax-label, .ax-input, .ax-select, .ax-textarea, .ax-hint, .ax-error; .ax-search, .ax-segmented, input.ax-switch, .ax-checkbox, .ax-radio, .ax-range, .ax-dropzone.
- Status: .ax-skeleton (--text, --circle), .ax-spinner, .ax-empty (__icon, __title, __actions), .ax-badge (--success, --warning, --danger, --outline), .ax-notice, .ax-progress, .ax-avatar, .ax-tile (--brand), .ax-dot; data-tone="teal" (any tone) colours a badge, dot, avatar or tile; .ax-enter brings a new item in.
- Icons: <span data-icon="plus"></span> becomes that lucide icon once ui.js runs; in code, icon("plus", { size: 20 }) from 'atelier-kit/icons.js'.
- Charts: import { bar, line, area, donut, sparkline } from 'atelier-kit/chart.js'; line("#revenue", { labels, series: [{ name, values }] }, { format: (v) => eur.format(v) }) draws in --chart-1…5, follows its box's size and returns { update(data), destroy() }.
- Brand: this block in your CSS, the dark colour calm (lighter, less saturated):
${BRAND_RECIPE}
  Fonts: <link rel="stylesheet" href="/__atelier/kit/1/atelier-kit/fonts/fraunces.css"> with --font-display: "Fraunces Variable", serif (--font-body is Inter until you set it). <html data-density="comfortable"> for bigger type and controls.
- A canvas or three.js scene takes its colours from the tokens: getComputedStyle(document.body).backgroundColor for the page, a hidden probe with color: var(--accent) for a token; read them again when prefers-color-scheme changes.`,

  design: PACK_DESIGN_NOTES,

  content: `CONTENT THE PERSON CHANGES WITHOUT CODE (an app's content; docs: studio.md › Edit mode and notes)
On the app: content: [{ id: "title", name: "Title", type: "text", default: "Quiz night" }, { id: "accent", name: "Colour", type: "color", default: "#e8573d" }, { id: "rounds", name: "Rounds", type: "number", default: 3, min: 1, max: 10 }, { id: "hero", name: "Picture", type: "image", default: "img/hero.png" }, { id: "questions", name: "Questions", type: "list", default: ["Which planet is red?"] }]
- Types: text (500 characters), longText, number (min, max, step), switch, choice (options: ["grid", "list"]), color ("#rrggbb"), image (a file under the app's root, or ""), link (https, http, mailto, tel or a path in the app), list (of text). Up to 40 an app; ids lowercase (a-z, 0-9, -) and used once; description? says what a field is for; every default must fit its type (test_pack checks).
- Make a field of what a person would want to change: titles, words, colours, pictures, questions, rounds, links. Not state the app keeps while it runs (that is atelier.storage).
- ${BRAND_NAME} fills the page, with nothing to import: <h1 data-atelier-content="title">, <img data-atelier-content="hero" alt="…">, <ul data-atelier-content="questions"> (an li per item), <a data-atelier-content="site">, an input's value; a switch shows or hides its element. Colours, numbers and pictures are CSS variables on <html>: color: var(--content-accent); background-image: var(--content-hero). Switches and choices are attributes: html[data-content-layout="grid"]. Elements added later are filled too.
- In code: atelier.content.get('rounds'), atelier.content.all(), atelier.content.onChange((values) => …). A change reaches the open page without a reload, so a canvas or game reads the values when it draws, or redraws in onChange.
- The person changes them in edit mode (Edit in the app; Edit this app on the right-click menu): click text to edit it in place, click a picture to pick another, the rest in the Content sheet. In a draft their edit changes the default in the manifest, as a change by You. Keep the element that shows a field simple (its own text, no children), so it can be edited in place.
- In the Studio the person can also pin notes on the running draft and send them to you: one message with each note, the element it points at, and pictures with the pins. Change what they ask, then test_pack.`,

  kit: `THE ATELIER KIT (kit: 1 on the app)
Import map names: "three" (0.186.1), "three/addons/…" (loaders/GLTFLoader.js, libs/meshopt_decoder.module.js, utils/BufferGeometryUtils.js, utils/SkeletonUtils.js, controls/OrbitControls.js), "atelier-kit/…".
- import { character } from 'atelier-kit/character.js'
  const pip = await character(member.look, { mood: 'idle' })  // a three.js Group in pip.object3d
  scene.add(pip.object3d); each frame pip.update(dt); pip.setMood('happy' | 'sad' | 'talking' | 'thinking' | 'working' | 'listening' | 'sleeping' | 'approval' | 'idle'); pip.blink() every few seconds; pip.move('walk' | 'run' | null, speed) while you move pip.object3d (speed in units a second keeps the steps with the ground; call it when the gait changes, turn object3d to face the way it goes, null stands still); pip.bounds = { min: [x,y,z], max: [x,y,z] }; pip.dispose().
  Scale: +Y up, 1 unit ≈ the height of the round rig's body. Light it with a HemisphereLight plus a DirectionalLight; MeshToonMaterial matches the companions' look.
- import { guide } from 'atelier-kit/guide.js'
  const g = await guide({ corner: 'bottom-right', size: 160 }); g.say('Nice!', { mood: 'happy' }); g.quiet(); g.show(false); g.dispose(). Needs cast on the app.
- import { prop, PROPS, PALETTES } from 'atelier-kit/props.js'
  const bench = prop('bench', { palette: 'meadow', tint: { accent: '#ff8a5c' } })  // a Group standing on y = 0; PROPS lists ids, names and footprints
- import { createWorldView, SKIES } from 'atelier-kit/world.js'
  const view = createWorldView(worldFile); scene.add(view.root, view.lights); scene.background = view.sky; view.ground is the mesh to raycast; view.rebuild(changed); view.dispose().
- Not in kit 1 yet: Phaser, Rapier, jump clips. Use plain canvas or DOM for 2D, or bundle a library yourself in a "bundled" app.
- ${BRAND_NAME} UI, the browser's look for apps: /__atelier/kit/1/atelier-kit/ui.css with ui.js, icons.js and chart.js (guide "ui"). React, Radix, recharts and the other React libraries are in kit 1 too (guide "react").
- Kit files are served at /__atelier/kit/1/ in the app's own origin; companion art is under /__atelier/kit/1/companion/.
- Files: import { zipSync, unzipSync, strToU8 } from 'fflate' (ZIP and gzip). import * as pdfjs from 'pdfjs-dist', then pdfjs.GlobalWorkerOptions.workerSrc = '/__atelier/kit/1/pdfjs/pdf.worker.min.mjs' (read and draw PDFs). import { PDFDocument } from 'pdf-lib' (make and change PDFs). Don't bundle your own copies.
- The look is automatic: every pack page gets the person's accent and light or dark mode on <html> (the variables ui.css reads, --atelier-accent, data-atelier-theme), live. Use the tokens; never hard-code colours.`,

  cast: `THE CAST (the person's companions as characters)
On the app: cast: { min: 1, max: 2 }. Review line: "Uses your companions as characters (names and looks)".
- const members = await atelier.cast.members()  // [{ ref, name, rig, look }]: the active companion until the person picks
- const picked = await atelier.cast.pick({ max: 2 })  // ${BRAND_NAME} asks the person who plays
- Draw a member with atelier-kit/character.js (character(member.look)). Send member.look to other players if the app is online; it is only part ids and colours.
- A line in character: permissions.model and permissions.speak: true, then await atelier.cast.speak(member.ref, { situation: 'lost a long rally 9-11', mood: 'disappointed' }). ${BRAND_NAME} writes the line from the companion's personality; the app never sees the personality, memory or instructions.
- ref is opaque and different in every app; never store or show it as a name.
- In test_pack, members() is [] and speak returns a stand-in: handle an empty cast (draw a stand-in shape).`,

  ai: `ATELIER AS THE AI ENGINE (permissions.model)
Calls run on the person's engine (their API key, or another engine they set up); the app ships no key. Ask for a tier, never a model: "fast" or "smart".
- const text = await atelier.ai.ask(prompt, { system, tier: 'fast', maxTokens })
- const value = await atelier.ai.json(prompt, { schema: { type: 'object', properties: { … }, required: [ … ] } })  // checked against the schema, asked again once
- For a yes or no, a pick from options or a rating, use atelier.ai.decide instead: no text, just probabilities, and on a decision model it answers in about 0.1 s.
  const { answers, source } = await atelier.ai.decide(text, { spam: { type: 'noul', instructions: 'Is this message spam?' }, topic: { type: 'choice', instructions: 'What is it about?', criteria: { billing: 'Payments', bug: 'Something broken', other: null } }, mood: { type: 'score', instructions: 'How upset is the writer?', criteria: ['Calm', 'Annoyed', 'Angry'] } })
  answers.spam.noul is the probability of yes; answers.topic.choice with answers.topic.probabilities; answers.mood.score (a level, may be fractional) with probabilities. Act only when sure (noul ≥ 0.7 or ≤ 0.3, the chosen option ≥ 0.75); otherwise ask the person. source is "model" (a decision model) or "claude" (the person's Claude engine, less calibrated: be stricter).
- const all = await atelier.ai.stream(prompt, { onText: (piece) => out.textContent += piece })  // pieces as they arrive with an API key; one piece on other engines
- const s = atelier.ai.session({ system, tier: 'smart', tools: [{ name: 'roll_dice', description: 'Rolls a die.', input: { type: 'object', properties: {} }, run: (input) => 4 }] }); const reply = await s.send('I open the door'); s.history(); s.close()  // up to 8 tool rounds a message, on either engine
- Budget: 60 model calls an hour and 500 a day per pack (atelier.ask, atelier.ai and each session round). atelier.ai.decide on the person's decision model has its own budget (600 an hour, 5,000 a day); on Claude it counts as a model call. Show a friendly message when a call is refused.
- Treat model output as data: render it as text, never as HTML or code.
- In test_pack, model calls return stand-ins unless the installed version may already use the model.`,

  servers: `YOUR OWN SERVERS, KEYS AND SETTINGS (manifestVersion 2)
- An app's pages connect straight to the hosts in permissions.network: fetch, WebSocket, EventSource, <img>, <audio> (https and wss; http and ws on localhost). Normal CORS: the page's origin is atelier-pack://<pack id>, so the server allows that origin (or *). Scripts, styles and frames still come only from the pack; no WebRTC. Panels and tools use atelier.fetch(url, init) instead (from main: no CORS, no cookies, text up to the fetch limit).
- A pack's files are public: never put a key in one (export refuses known key formats and .env files). Keep your own keys on your server and let the app talk to it.
- A key the person brings (their API key, their account's token) goes in secrets: [{ id: "ACME_KEY", name: "Acme API key", description: "From acme.com › Settings › API", hosts: ["api.acme.com"], header: "Authorization", prefix: "Bearer " }]. Every host must be in network or optionalPermissions.network. The person enters it on the pack's page; ${BRAND_NAME} keeps it in the keychain and puts it in that header on every request to those hosts (fetch, WebSocket handshake, images, atelier.fetch), and on none to any other. The code never reads it.
- const { ACME_KEY } = await atelier.secrets.status() → true or false. Without one: const { set } = await atelier.secrets.request('ACME_KEY') opens the pack's page at that key and resolves once it's saved. Then just call the API without the header; ${BRAND_NAME} adds it.
- env: { "SERVER_URL": "https://api.myapp.com" } holds public values; pages read atelier.env.SERVER_URL. Nothing secret goes there (it's checked).
- An account the person signs in with (OAuth 2 or OpenID Connect: a company's Entra ID, Okta, Google, Keycloak) goes in auth: [{ id: "corp", name: "Contoso account", issuer: "https://login.contoso.com", clientId: "<a public client>", scopes: ["openid", "email", "api.read"], hosts: ["api.contoso.com"] }]. The client allows the redirect http://127.0.0.1/callback on any port, with PKCE and no secret. const { corp } = await atelier.auth.status() → { signedIn, user }; await atelier.auth.signIn('corp') opens the provider in a tab and resolves once signed in; atelier.auth.signOut('corp'). ${BRAND_NAME} sends Authorization: Bearer <token> on requests to those hosts and refreshes it; the code never sees a token. A host can't get both a sign-in and a secret in Authorization. An organisation can set its own issuer, clientId and scopes for the pack.
- Developing from a folder (Load a folder…): its .env and .env.local fill env values and secrets with the same names (only those; other lines are never read), and the app may reach localhost and 127.0.0.1 without listing them. Neither file is read into the pack.
- The person's connectors (Jira, GitHub, Notion…: what they connected in ${BRAND_NAME}): permissions.connectors: ["atlassian", "github"] (directory ids, or a server's name). const { atlassian } = await atelier.connectors.status() → { connected, name }; await atelier.connectors.tools('atlassian') lists the tools they have on; const { text, data, isError } = await atelier.connectors.call('atlassian', 'search', { query }) runs one, as they set it (off refuses; "ask" asks them each time, so call write tools from a click). Not connected: atelier.connectors.connect('atlassian') opens Connectors at it.
- In test_pack, apps reach localhost and hosts the installed version may already reach, with no keys, sign-ins or connectors.`,

  connections: `SERVERS THE PERSON CHOOSES (connections, manifestVersion 2; docs: studio.md › Connections)
For a server the pack shouldn't carry the address of: the person's own, one on their company network, a model server such as Ollama, or another pack's server. The pack stays a frontend; the person (or their organisation) says where each one is.
- connections: [{ id: "api", name: "Orders server", description: "Where the shop keeps its orders.", kind?: "orders-api", sockets?: true, required?: true, suggest?: "http://localhost:8080" }] (up to 10; needs an app, panel, tool or service module that uses it). Each adds "Connects to a server you choose" to the review.
- kind says what the server speaks, so an installed pack whose contributes.serves lists that kind (with permissions.server) can fill it from its own web server on this computer. required opens the Connect sheet over the app until it is set. suggest is offered with Use it, never used until the person picks it.
- In the page: const api = await atelier.connections.get('api') → { id, url, via: "local" | "private" | "internet" | "pack", managed } or null while it isn't set or is outside the pack's reach. Use url as the base: fetch(new URL('orders', api.url)), WebSocket (with sockets: true), EventSource; panels, tools and service modules use atelier.fetch. atelier.connections.all(); atelier.connections.onChange((all) => …) when one changes or a pack's server starts or stops.
- Not set: show what the app needs and a button that calls await atelier.connections.setUp('api') → { set } (opens the Connect sheet over the app). Don't ask for the address in your own UI.
- Don't list the server in permissions.network too: the connection is the grant. The person also sets how far the pack reaches (this computer, their networks, anywhere), so code for null and handle a failed request with a plain message.
- In test_pack, connections are never set (get returns null, setUp answers { set: false }): make sure the app shows what it needs and offers setUp.`,

  'local-server': `A WEB SERVER OF THE APP'S OWN (permissions.server: {} for this computer, { "lan": true } for phones and computers on the same Wi-Fi)
For phones as controllers, a second screen, local multiplayer, a tool other devices open. ${BRAND_NAME} runs the server; it lives as long as the app's page that started it (closing, reloading or leaving the page stops it, so does Stop on ${BRAND_NAME}'s bar over the app, and 15 minutes with nobody using it).
- const s = await atelier.server.start({ lan: true, root: 'phone', token: true, maxConnections: 16 })  // { url, lanUrl, port, qr, token, connections }. Show s.qr (an image data URL of lanUrl) in an <img> and lanUrl as text. Without lan: http://127.0.0.1 only. On the Wi-Fi: https with ${BRAND_NAME}'s own certificate (phones warn once; say "choose to go on"), which phones need for motion sensors. The address carries an unguessable token (token: false drops it); it stays the same while ${BRAND_NAME} runs, so phones reconnect after the app reloads.
- root: a folder of the pack served as it is (index.html for folders, no listing, nothing outside it). Served pages may load __atelier/client.js and __atelier/kit/1/atelier-kit/ui.css (${BRAND_NAME} UI), with relative addresses. In a React app they are compiled too (TSX, Tailwind), importing only files inside root.
- Sockets: in a served page, <script src="__atelier/client.js"></script> then const link = atelierServer.connect({ query: { name } }); link.send({ t: 'tap' }); link.onMessage((value, text) => …); link.onOpen(fn); link.onClose(fn). It reconnects by itself. In the app: atelier.server.onConnection((socket) => { socket.id; socket.query.name; socket.onMessage((value, text) => …); socket.onClose((code) => …); socket.send({ t: 'buzz' }) }); atelier.server.broadcast(data); atelier.server.sockets(). Text only (objects go as JSON): 16 KB a message in, 64 KB out, 120 a second per socket (60 Hz motion fits).
- Requests no file answers: atelier.server.onRequest(async (req) => …) gets { method, path, query, headers, body, json } and returns text, { status, headers, body } (a non-text body goes as JSON) or a value sent as JSON; 10 seconds, 64 KB in, 2 MB out.
- atelier.server.onStop((reason) => …): 'stopped', 'person' (Stop on ${BRAND_NAME}'s bar), 'idle' or 'closed'. atelier.server.status(); atelier.server.stop().
- Only this computer and private networks get in; other pages can't read its answers or open its sockets. On a Mac, macOS asks once whether ${BRAND_NAME} may accept incoming connections: tell people to choose Allow.
- In test_pack the server runs on this computer only (lan is refused): start with lan, and on an error start without it. The phone-controller starter does all of this.`,

  worlds: `WORLDS (manifestVersion 2): places to walk around in, as a pack's contributes.worlds: ["worlds/town.json"]
- The file: { "format": "atelier-world", "version": 1, "id", "name", "description"?, "palette": meadow|seaside|city|snow|dusk, "sky": morning|midday|late-afternoon|dusk|night, "size": [width, depth] (8 to 128 tiles), "ground": { "base", "paint": [{ "type", "area": [x0, z0, x1, z1] }] }, "props": [{ "kit", "at": [x, 0, z], "turn"?, "tint"?: { "accent" } }], "places": [{ "id", "name", "area", "opens"?: { "pack", "app" } }], "residents": [...], "spawn"?: [x, z], "camera"?: { "at", "lookAt" } }.
- Ground: grass, path, sand, boards, stone, floor, water (not walkable), snow; the last paint covering a tile wins. Areas include both corners.
- Props: tree, pine, bush, flowers, rock, bench (2×1), table, chair, lamp, fence (2×1), house (3×3), shop (3×3), stall (2×1), counter (2×1), table-tennis-table (2×1), fountain (2×2), sign, crate, barrel, umbrella. One unit is a tile, about a companion's height; "at" is the prop's middle (x + 0.5 centres it on a tile).
- Residents: a guest { "id", "home"?, "at"?, "role"?, "guest": { "name", "look", "personality"? } } carries a companion look (rig, parts, face, colors) and a short personality, never memory or instructions; an open spot { "id", "home"?, "at"?, "role"?, "companion": "local" } is filled with one of the visitor's own companions. 32 residents at most.
- A place with "opens" launches that app (any pack's; a missing one is offered to get). In the app, atelier.world.context() gives { world, place, cast }: the visitor's companion first, then the residents there; guests speak through atelier.cast.speak(ref) like companions.
- ${BRAND_NAME}'s own Worlds app shows and edits worlds; you write the file. test_pack checks every world file (sizes, areas inside the world, homes, looks).`,

  services: `PACKS WORKING TOGETHER (manifestVersion 2)
- provides: [{ service: "story-library", description, methods: { list: { description, input: { type: "object" } } }, module?: "svc/library.js", agent?: true }]
  The module exports one async function per method: export async function list(input, ctx) { … } (ctx.from is the calling pack, or "companion"). Or an open page serves it: atelier.services.provide('story-library', { list: async (input) => … }) — an open page wins over the module.
- uses: ["story-library"] — the pack waits (its page says why) until a pack that is on provides it; then atelier.services.call('story-library', 'list', { … }). Inputs are checked against the method's schema; answers must be JSON (1 MB).
- agent: true offers the service to the person's companions through use_app (shown on the review).
- events: { emits: ["chapter-done"], on: ["other-pack/achievement", "atelier.theme"] } — atelier.events.emit('chapter-done', data); atelier.events.on('other-pack/achievement', (data) => …). Listening only, 50 events a second, 64 KB each.
- requires: { packs: { "other-pack": ">=1.2.0" } } — waits until that pack (at that version or newer) is on.
- Service names ${BRAND_NAME} keeps for itself (ai, cast, files, …) can't be provided.
- Files (PK-22): mark a file field { "type": "object", "x-atelier-file": true } in a method's input. Callers pass { "$file": ref } and your method gets { name, type, size, url } (fetch the url). Answer with files: const out = await atelier.files.output(name, bytes, type), then return { file: out } — the companion's land in the Library, another pack's in its own origin. To call a service with a file of your own, pass an opened file's url or an output as { "$file": … }.`,

  files: `FILES (permissions.files: true)
- const files = await atelier.files.open({ accept: ['.txt', '.md'], multiple: true })  // [{ name, size, data: Uint8Array }], 50 MB each
- await atelier.files.save('story.md', textOrBytes)  // the person picks where; { saved, name }
- await atelier.files.folder()  // asks once for a folder; then atelier.files.list('chapters'), atelier.files.read('chapters/one.md') (Uint8Array), atelier.files.write('chapters/one.md', text). Paths stay inside the folder; the person can take it back.
- await atelier.files.own({ folder: true, note: 'Choose the data folder from your copy of the game' })  // copies the person's own files into the app's private space: { files: [paths] }; read them at atelier.files.ownUrl(path). They never leave this computer and are never part of the pack (for data the author can't ship).
- Decode text with new TextDecoder().decode(data).
OPEN WITH (no files permission needed to receive; PK-19)
- contributes.openWith: [{ id: "images", app: "main", accept: ["image/*", ".heic"] }]  // media types, families or extensions; manifestVersion 2
  The app then shows as Open with <app> on downloads and in the file viewer, and as Open image with on pictures in a page.
- atelier.files.onOpen((files) => { … })  // register once at start-up: [{ name, type, size, url }] now and each time more are sent
  url is read-only, in the app's own origin: await (await fetch(url)).blob(), or <img src=url>. Nothing is copied; keep what you need.
- Menus can act on pictures too: contributes.menus: [{ id, title, context: "image", run }].`,

  assets: `ASSET SLOTS AND ASSET PACKS
On the app: assets: [{ id: "art", name: "Art", description: "Sprites and signs.", layout: "app/art" }] (slot ids unique in the pack; layout is the app's own folder for that slot).
- Read slot files at atelier.assets.url('art', 'sign.png') (works in src attributes): the chosen asset pack's file, else the app's own layout/sign.png. atelier.assets.active('art') → { pack, packName, set, setName } or null.
- The person picks a pack on the app's page under Look and sound; the app reloads.
An asset pack: contributes.assets: [{ id: "winter", name: "Winter", for: { pack: "<app pack id>", app: "main", slot: "art" }, root: "winter" }]. Files only (images, sound, video, fonts, models, JSON, text); .html, .js, .mjs and .wasm are refused. It may replace only some files; the rest come from the app.`,

  notifications: `NOTIFICATIONS AND ASKING FOR MORE
- permissions.notifications: atelier.notify({ title, body }) now; atelier.notifications.schedule({ id, at: Date.now() + 60_000, title, body }) for later (fires while ${BRAND_NAME} runs, even with the app closed; the same id replaces; 50 at most, 30 days ahead); cancel(id); list().
- optionalPermissions: { network: ["api.example.com"], sites: [], notifications: true, model: true, clipboard: true } — not asked at install. When a feature needs one: const { granted } = await atelier.permissions.request({ network: ['api.example.com'] }). A refusal holds for the session; the person can take a grant back on the pack's page. Install with the least, ask for the rest when it's needed.`,

  sharing: `SHARING
- propose_pack(id, note) puts a card in the chat; the person reviews the permission lines and installs. You never install.
- Installed packs with an app have Share… on their page: a note and a picture made from the app's still, saved as an .atelierapp (the image also next to it). Export… saves the pack as .atelierpack (.atelierapp with an app).
- Anyone can open the file (double-click or drop on ${BRAND_NAME}) and gets the same review. Packs signed by the same author update each other; someone else's pack can only be remixed (a -remix id).
- Developer mode for hand-built packs: Packs page › Load a folder… runs a folder in place and reloads when its files change.`,
}

/** Where the parts are, for results that point at the guide instead of repeating it. */
export const GUIDE_PARTS_LINE = `Build guide parts: ${GUIDE_TOPICS.join(', ')}. Ask for one with atelier_inspect({ guide: "<part>" }).`

/** One part of the build guide, or the list of parts. */
export function buildGuide(topic: GuideTopic | undefined): string {
  if (!topic) return GUIDE_PARTS_LINE
  return BUILD_GUIDES[topic]
}
