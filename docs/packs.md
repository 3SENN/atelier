# Packs

A pack is the one thing in Atelier you can make, install, share and remix. It is
a folder with a manifest (`atelier-pack.json`) that lists what it adds: skills,
routine templates, site tweaks, accent themes, companions, connectors, panels,
commands, page menu items and agent tools. Packs can be written by hand, built
by a companion in a chat, exported from what you already have (a skill, a
site tweak, an app, a companion), and passed around as a signed `.atelierpack` file,
a link, or through a community index.

Chrome Web Store extensions stay what they are (`src/main/extensions/`).
Settings › Extensions shows both.

## Principles

1. **One format for everything shareable.** Skills, site tweaks, apps and companions
   keep their own export formats for compatibility, and each also offers
   Share as pack.
2. **Data first, code second.** Most packs need no code: skills, templates,
   CSS, themes and companions are data.
3. **The sandbox is the boundary, not trust.** Pack code runs in its own
   locked-down partition with no network, no device access and no Node. What
   it can reach is exactly what its manifest asks for, checked in main on
   every call. A model-written summary is a reading aid, never a gate.
4. **Companions author, people install.** A companion can write, test and
   propose a pack. Only a person installs one or grants a permission, from a
   card that lists every permission in plain words.
5. **Sharing needs no backend.** Files, links and a Git-hosted index. A hosted
   gallery (ratings, takedowns) is the one part that needs a backend and is
   out of scope.
6. **Atelier uses the format itself.** The built-in skills are a first-party pack
   you can turn off, and Atelier's own tools, Worlds and an example for
   companions to learn from are packs in the community index.

## Layout on disk

```
<userData>/packs/
  index.json            installed packs: enabled, source, hash, signature, dates
  installed/<id>/       each installed pack's files (read-only to the pack)
  dev/<id>/             drafts: companion-built, exported or remixed packs
  data/<id>.json        each pack's atelier.storage (removed with the pack)
  logs/<id>.log         each pack's runtime log (JSON lines, capped)
  signatures/<id>.json  the author's signature an installed pack came with (passed on unchanged by Export)
  trusted-keys.json     author keys pinned on first install, by pack id
  author-key.json       your signing key (private half encrypted with safeStorage)
```

`index.json` also holds the community index addresses you added and when
updates were last checked. Settings › Your data counts the folder, and Reset
Atelier clears it (your author key only with the secrets).

## The manifest

```json
{
  "format": "atelier-pack",
  "manifestVersion": 1,
  "id": "price-tracker",
  "name": "Price tracker",
  "version": "1.2.0",
  "description": "Watches prices on shops you choose.",
  "author": { "name": "Senne" },
  "builtBy": "Pip",
  "homepage": "https://github.com/someone/price-tracker",
  "updateUrl": "https://github.com/someone/price-tracker/releases/latest/download/price-tracker.atelierpack",
  "forkedFrom": { "id": "price-watch", "version": "1.0.0", "hash": "…" },
  "contributes": {
    "skills": ["skills/track-price"],
    "routines": [{ "id": "daily", "name": "Daily price check", "prompt": "/track-price Check my tracked prices.", "schedule": { "kind": "daily", "time": "09:00", "days": [] } }],
    "tweaks": [{ "id": "bol", "match": ["bol.com"], "subdomains": true, "css": "tweaks/bol.css", "js": "tweaks/bol.js" }],
    "themes": [{ "id": "mint", "name": "Mint", "accent": "#2bb39a" }],
    "companions": ["companions/scout.json"],
    "connectors": [{ "id": "docs", "name": "Docs search", "url": "https://mcp.example.com/mcp" }],
    "panels": [{ "id": "main", "title": "Tracked prices", "html": "panel/index.html", "sidebar": true, "icon": "icon.svg" }],
    "cards": [{ "id": "drops", "title": "Price drops", "module": "cards/drops.js", "open": "panel:main" }],
    "commands": [{ "id": "track", "title": "Track this price", "run": "skill:track-price" }],
    "menus": [{ "id": "track-sel", "title": "Track this price", "context": "selection", "run": "skill:track-price" }],
    "tools": [{ "name": "read_price", "description": "Reads the price on the open product page.", "inputSchema": { "type": "object", "properties": {} }, "module": "tools/read-price.js" }]
  },
  "permissions": { "sites": ["bol.com", "*.bol.com"], "network": [], "pageScripts": true, "notifications": true, "model": false, "clipboard": false }
}
```

Rules, all checked by `validatePack` (`src/main/packs/manifest.ts`):

- `id`: `^[a-z0-9][a-z0-9-]{1,31}$`. `version`: `major.minor.patch`.
- File paths are relative, `/`-separated, `[A-Za-z0-9._-]` segments, no `..`,
  nothing under the reserved `__atelier/`. Every path the manifest names exists.
  Files inside an app's folder may also use spaces and `& ' ( ) + , ! @ [ ] ~ =`
  (assets are named that way), never `# % ?`, a leading or trailing space, a
  trailing dot or a Windows device name.
- Limits: 200 files, 2 MB per file, 10 MB per pack, 64 KB manifest, 50 of each
  contribution. Scripts, pages and SVG files together stay under 1 MB, so the
  review always shows all of them. No two paths may differ only by case. A pack
  with an app (manifest version 2, [apps.md](apps.md)) may hold 5,000 files, 50
  MB per file and 300 MB in all.
- `.js` and `.mjs` files must be readable: a line over 2,000 characters fails
  as minified. A `react` app's `.tsx`, `.ts`, `.jsx` and `.mts` files count as
  scripts the same way. The files of a `bundled` app are the exception: they don't count
  toward the 1 MB either, and the review says it can't show them.
- A `react` app ([apps.md](apps.md) › Ways to build an app) ships only the
  sources a person wrote or a companion wrote for them: TypeScript, JSX and
  CSS that the review shows like any pack code. Atelier compiles them as it
  serves the app (`src/main/packs/compile.ts`), file by file, and keeps the
  output in memory by the source's hash; nothing compiled is ever signed,
  stored in the pack or shared. Imports reach only the app's own files and the
  kit's import map, so the code that runs is the reviewed sources plus the
  kit's libraries, the same for everyone with that kit major.
- A `run` is `skill:<name>` (one of the pack's own skills), `panel:<id>`,
  `app:<id>` or `tool:<name>` (the agent is asked to use it).
- Tweak `match` hosts, and every host a tool or panel reads, are in
  `permissions.sites`. A tweak with `js` needs `pageScripts`.
- `network` hosts are https hosts (`*.` allowed); `http` only for
  `localhost` and `127.0.0.1`. `"*"` is refused there.
- `sites` may be `["*"]`: every web site (never sign-in pages), shown as its
  own line. A tweak always names its sites.
- Only panels, apps, tools and cards may use `network`, `model`,
  `notifications` and `clipboard`; `pageScripts` needs a tweak with `js`;
  `companion` and `links` need an app or a panel.
- `links` is `"any"` or left out: with it, the pack's pages open links to any
  public website in a new tab, after a click ([apps.md](apps.md) › Links out).
- `secrets` (manifest version 2): keys the person enters, which Atelier adds to
  requests to their hosts and the pack's code never reads; `env`: public values
  its pages read as `atelier.env`. The rules are in [apps.md](apps.md) › Your own
  servers. No file in a pack may be a `.env` file, and a linked folder never
  reads `.env`, `.env.*` or `.npmrc` into one.
- Tool `name`: `^[a-z][a-z0-9_]{0,23}$`, and its `inputSchema` must compile as
  a JSON Schema. The agent sees it as `pk_<id>_<name>`; pack ids have no
  underscores and tool names no dashes, so two packs' tools never share a name.
- Unknown keys are refused (a newer manifest version is refused with a clear
  message).
- Compatibility: older packs list site tweaks as `contributes.boosts`; that
  key is still read, as `contributes.tweaks` (same shape, any file paths), and
  a manifest with both is refused. New packs, and Share as pack, write
  `tweaks`.

## Contributions

| Contribution | What happens while the pack is on |
|---|---|
| `skills` | Read-only skills with a From <pack> badge and their supporting files; Duplicate makes your own copy. A pack skill named like a built-in skill isn't used. |
| `routines` | Templates on the pack's page; Add routine creates a paused routine for the active companion. |
| `tweaks` | CSS (and scripts with `pageScripts`) on matching sites, like your own site tweaks; never on sign-in or atelier:// pages, and never in private windows. Pack CSS loads nothing from elsewhere (`url()` and `image-set()` keep only `data:`, no `@import`), so it can't send what's on a page anywhere. Scripts stay off any site that has sign-in pages at all. |
| `themes` | Extra accents in Settings › Appearance. |
| `companions` | Add companion imports it (look, persona, instructions, its own skills with their steps and text files; never memory). Skills in the companion's file are that companion's alone; `skills` above go to every companion, so a companion that gives itself skills uses `draft_skill`, not a pack. |
| `connectors` | Add connector adds it (no token yet) and opens its page, for a token or sign-in; a local command still needs its first-start approval. |
| `panels` | Open in a tab at `atelier-pack://<id>/<path>` in the pack's sandbox, or beside the page in front (split view). With `sidebar: true` it starts as a row in the sidebar's apps (under the destinations), which opens it beside the page; the person can make it an icon or take it out (feature-spec AP-01); `icon` is a .png or .svg up to 64 KB, drawn as an image. |
| `apps` | Full pages in a tab, for games and bigger tools ([apps.md](apps.md)): everything under the app's `root` is served with a wider CSP (workers, WebAssembly, its own frames, and only the network hosts the pack lists), and a `game` may go full screen and lock the pointer. Same partition as the pack's other code, so they share storage. An app's files stay on disk and are read when served. The command bar offers Open <app>; Workspace › Apps lists it with every other app; `sidebar: true` starts it as a row in the sidebar, which the person can change to an icon or take out. |
| `worlds` | World files (manifest version 2, [apps.md](apps.md) › Worlds): places to walk around in, with kit props, named places that open apps, and residents (guests, and open spots the person's own companions fill). They show in Atelier's Worlds app; a pack that holds only worlds shares as `.atelierworld`. |
| `cards` | Cards on the new tab page, under the ideas card. The card's module runs in the pack's sandbox (`export async function run()`, 10 s limit; only the four cards the page shows run, and what one said shows at once, running again in the background once it is 5 minutes old) and returns a string or up to five lines of up to 160 characters; Atelier draws the text itself, so no pack code runs in the new tab page. `open` runs on a click. |
| `commands` | Rows in the command bar's Packs group (not in private windows). |
| `menus` | Page menu items for the page, a selection, a link or an image (`context: "image"`; on the pack's sites when it lists any, never in private windows); more than three go in a Packs submenu. |
| `openWith` | File types an app opens (manifest version 2, [PK-19](design/feature-spec.md#pk-19)): media types (`image/png`), families (`image/*`) or extensions (`.csv`). The app shows up as Open with <app> on downloads, in the file viewer and Files, and as Open image with on pictures in a page, next to the browser's own file viewer. The files reach the app through `atelier.files.onOpen` ([Feel native](#feel-native)). |
| `tools` | Agent tools in new chats (not private ones), on both engines; a chat keeps the tools it started with. A result reaches the model inside `<pack_tool_result>`, marked as the pack's output to use as data. |

A skill or tool `run` starts a chat in the side panel: `skill:<name>` sends
`/name`, `tool:<name>` asks the companion to use that tool, and the page, the
selection or the link goes along as context. A pack's skill name another pack
already has is skipped and shown as a problem on the second pack.

### Companions in packs

A companion in a pack is made from Atelier's companion art: its look is part ids,
face ids and colours from Atelier's part library. The
[Atelier Companion Art License](../ART-LICENSE.md) allows it: you may make
characters for Atelier and share them in packs, `.ateliercompanion` files, apps and
worlds, including packs you sell. A character of your own, with a name and
personality of your own, may be your brand's mascot inside Atelier, for example
the companion that represents your pack. It can't be a mascot or logo outside
Atelier, and Atelier's own six characters (Pip, Juniper, Bolt, Mochi, Sage and
Pepper) are never another brand's mascot ([TRADEMARKS.md](../TRADEMARKS.md)).

## Permissions in plain words

`describePackPermissions` (`src/shared/packs.ts`) turns a manifest into the
lines the install card shows, each with a level:

- *info*: adds skills, themes, companions, routine templates, commands.
- *notice*: changes how listed sites look; shows notifications; copies to the clipboard;
  suggests questions for your companion, which you read and send yourself
  (`companion`); asks you for a key and says where it goes (`secrets`); runs a small web server
  on this computer (`server`); connects to servers you choose (`connections`); opens pages in a
  hidden browser without your sign-ins (`render`); works in the background while Atelier is
  open, and how often (`contributes.jobs`); opens links to any website in a new tab (`links`,
  a warning instead when the pack also reads pages).
- *warning*: reads pages on listed sites; runs scripts on listed sites; uses your
  model account (`model`); adds a connector; adds agent tools; runs a web server
  that phones and computers on your Wi-Fi can open (`server.lan`); may ask to
  reach websites you name (`optionalPermissions.anyHost`).
- *danger*: can read listed sites **and** send data to listed network hosts; a
  connector that runs a program on this Mac.

An update that adds a permission, a site, a network host, a key or a host a
key goes to, a tool or a page script (`permissionDiff`), or changes what its skills, tools or
companions tell the assistant (a `prompts` line), is not applied until you approve the new lines.
The review also shows every skill's instructions, every tool's description and,
for each companion it offers, the companion's standing instructions, its skills'
instructions and steps and its routines' prompts under What it tells the assistant.

## The sandbox and the bridge

Each pack gets `persist:atelier-pack-<id>`, served only from its own files at
`atelier-pack://<id>/`:

- `atelier-pack` is a privileged standard, secure scheme, so a pack's pages and
  tool modules import each other by relative path.
- CSP: `default-src 'none'`, scripts only from the pack's own files (no inline
  scripts or `on*` handlers, so nothing that isn't a reviewed `.js` file runs;
  `nosniff` keeps other files from running as scripts), styles from the pack
  and inline, images and fonts from the pack and `data:`, `connect-src 'self'`
  (its own files only), no frames, workers, objects or forms.
- http, https, ws and file are refused in the session, the webRequest lockdown
  allows only the pack's own address, and every permission and download is
  denied. (An app's pages may reach the hosts in `network` straight, and the
  session is opened for those hosts only: [apps.md](apps.md) › Your own
  servers.) The session's proxy is a dead end, WebRTC's IP policy is
  `disable_non_proxied_udp` and the page has no `RTCPeerConnection`, so
  sockets that never become a request (preconnect, STUN, TURN) get nowhere.
  Navigation, pop-ups and `mailto:` are blocked, and a sleeping pack tab is
  hardened again when it wakes. The agent never acts there. Pack partitions are
  never browsing sessions: no browsing layers, and the proxy setting never
  replaces their dead end.
- A session frame preload (`src/preload/pack.ts`) exposes `window.atelier`. Every
  call is `ipcRenderer.invoke('atelier-pack:bridge')`, checked in main: the sender
  must be a top frame on its own pack's address, the pack must be on, the op's
  arguments pass zod, and the op's permission must be granted.

`window.atelier`:

| Call | Needs |
|---|---|
| `atelier.pack` | – (id, name, version) |
| `atelier.env.NAME` | – (the manifest's public `env`) |
| `atelier.secrets.status()`, `request(id)` | the key in `secrets` (whether it has a value, never the value; `request` opens the pack's page at it) |
| `atelier.storage.get/set/remove/keys` | – (JSON, 1 MB per pack, in `data/<id>.json`) |
| `atelier.page.info()` | the page's host in `sites` (url and title, else null) |
| `atelier.page.text()` | the page's host in `sites` (visible text, 100 KB cap) |
| `atelier.page.query(selector)` | the page's host in `sites` (text of up to 50 matches) |
| `atelier.fetch(url, init)` | the host in `network`, or a website you allowed under `anyHost` (main fetches, no cookies, 5 MB or `maxBytes` up to 16 MB, 20 s or `timeout` up to 120 s for the whole request; redirects followed up to 5 hops, or handed back with `redirect: 'manual'`; the answer has `ms`; a key in `secrets` for that host goes on, hop by hop, never to a website you named) |
| `atelier.permissions.request(asked)`, `has(asked)` | `optionalPermissions` (`request` asks you once, a refusal holds for the session; `has` only checks) |
| `atelier.render(url, { timeout, device })` | `render`, and the host in `network` or a website you allowed (see [Rendering pages](#rendering-pages)) |
| `atelier.jobs.run(id?)` | a job in `contributes.jobs` (runs it within seconds) |
| `atelier.notify({ title, body })` | `notifications` |
| `atelier.ask(prompt, { system })` | `model` (a one-shot call on your chosen engine) |
| `atelier.clipboard.write(text)` | `clipboard` |
| `atelier.open(url)` | the host in `network` or a connection (an address can carry what a pack read; 5 a minute), or any public website with `"links": "any"`, right after a click; a page's own `target=_blank` links and `window.open` take the same path ([apps.md](apps.md) › Links out) |
| `atelier.companion.draft(text)` | `companion` (an app's or panel's page, right after a click; see [Questions for your companion](#questions-for-your-companion)) |
| `atelier.connections.get/all/onChange/setUp` | `connections` in the manifest (the addresses the person or the organisation set; see studio.md › Connections) |
| `atelier.log(...values)` | – (the pack's log) |
| `atelier.tools.serve(handler)` | – (the tool host only) |
| `atelier.server.start/stop/status/onRequest/onConnection/onStop/broadcast/sockets` | `server` (an app's own pages; see [A web server of its own](#a-web-server-of-its-own)) |

"The page" is the web tab you last used in the panel's window, or the chat's
own tab for a tool (else the front window's tab). Pages in private windows are
never read. A read is refused while the page is still loading, and the script
reports the address it actually ran on, which is checked again, so a page that
moved on (a redirect, a click) is never read.

### Questions for your companion

A pack whose work the companion does in chat (the SEO pack's coach, a report to
talk through) can hand you a question to ask. `atelier.companion.draft(text)`
opens your companion beside the page with a new chat, the text in its composer
and a line under it: "From {pack}. Read it, then send it if you want to." It
never sends; your send button does. It needs `"companion": true` in
`permissions`. The review card shows it as a notice line, an update that adds
it asks again, and turning the pack off takes it back. The rules:

- Only an app's or panel's page may call it, right after a click or key press
  in that page, while the page is on screen in a window that isn't private.
  Tools, services, jobs and tests are refused.
- The text is 1 to 4,000 characters; 5 a minute per pack. Each call is in the
  pack's audit log.
- It makes a new, empty chat, so nothing you were typing is touched, and it
  returns nothing: the pack never learns the chat, reads it, or hears whether
  you sent it.
- A pack that wants an answer itself uses `atelier.ask` (`model`), which shows
  its own line.

### Tools

A tool module exports `async function run(input, ctx)` and returns a string or
anything JSON can hold. Atelier runs a pack's tools in one hidden window in the
pack's sandbox (`atelier-pack://<id>/__atelier/tool-host.html`, made by Atelier), which
imports every tool module and serves calls through `atelier.tools.serve`. A call
times out after 60 s; the host closes after 5 idle minutes (30 seconds, and
at once when it starts, while the memory or energy saver holds back), and at
most four hosts are open at once. Results are untrusted content to the model,
capped like every client tool.

### Websites you name

Some packs work on whatever site you point them at: an SEO audit of your own
site, a feed reader, a link checker. Listing every host up front is impossible,
and `"*"` in `network` is refused. Such a pack sets
`"optionalPermissions": { "anyHost": true }` instead, and asks while it runs:

```js
const { granted } = await atelier.permissions.request({ network: ['shop.example.nl', 'www.shop.example.nl'] })
```

- The prompt names each host. A host must be an exact public name: no
  wildcard, address, port, single label or local name (`localhost`, `.local`,
  `.lan`, `.internal`, `home.arpa` and the like), at most 10 a question and 300
  in all. When your organisation's permission ceiling lists the hosts packs
  may reach, a website outside that list can't be granted, and one granted
  before stops being reached.
- A granted website is reached only through `atelier.fetch` and
  `atelier.render`, never straight from the page: it isn't in the CSP or the
  session's allowed hosts. No key, sign-in token or cookie ever goes to it,
  so plain `http://` reaches it too (a site that has no https yet), within
  the pack's reach like any request.
- Each request resolves the name as its connection opens and refuses an
  answer that points at this computer, a private or shared network,
  link-local, multicast or another reserved range (IPv4 and IPv6, mapped forms
  too), so a name can't be turned on your router or a cloud metadata address,
  not even by changing its answer between requests.
- A pack that reads or changes pages (`sites`, `pageScripts`) can't ask for
  `anyHost`: it could send what it read anywhere you named.
- The review card warns that it may ask; the pack's page lists every website
  you allowed with Take back, and Take back under Allowed later takes back all
  of them. A new version keeps them only while it still asks for `anyHost`.
- `atelier.permissions.has({ network: [...] })` says whether they are allowed
  already, without asking.
- It asks one question at a time, and after you say no three times it asks
  no more until you open the pack again. A background job never asks
  (nobody is there to answer): it checks with `has`.

### Rendering pages

`atelier.render(url, { timeout, device })` (permission `render`) loads a page
in a hidden window, lets its scripts run, and answers
`{ url, status, title, html, ms }`: the address it ended on, the HTTP status,
the title and the HTML as it then stands (3 MB at most). It is for tools that
must see a page the way a browser does, such as an audit checking what
JavaScript adds.

- Only pages the pack may already reach: a host in `network` or a website you
  allowed, and only within the pack's reach. It loads public pages only, so a
  pack you hold to *This computer* or *My networks* doesn't render.
- The window lives in a throwaway in-memory session of the pack's own: none
  of your cookies, sign-ins, storage or permissions, and what one page leaves
  behind is cleared before the next. Pop-ups, downloads, dialogs and sound are
  off.
- None of its requests may reach this computer or your network: every
  connection (the page, its scripts and images, its sockets) goes through a
  proxy of Atelier's own that looks the name up as the connection opens and
  refuses a private address there, so a name that changes its answer later
  gets nowhere either. WebRTC goes only where that proxy goes.
- `device: 'mobile'` loads it as a phone would. 30 s by default, 60 s at most;
  two pages load at a time, and ten more may wait.

### Background jobs

`contributes.jobs` lists work a pack does on its own while Atelier is open, up
to four jobs:

```json
"jobs": [{ "id": "checks", "name": "Scheduled rank checks", "module": "svc/jobs.js", "every": 15 }]
```

- The module (outside any app folder) exports `async function run(ctx)` and
  runs in the pack's tool host as `job:<id>`, with the pack's own permissions.
- It runs about every `every` minutes (15 at least, a week at most; twice as
  long while the energy saver holds back), counted from its last run, which
  Atelier remembers across restarts; never sooner than a minute after Atelier
  starts, so a run missed while it was closed happens once, soon. Nothing runs
  while Atelier is closed or the pack is off.
- It answers a short line, or `{ summary, again }`. `again: true` means work
  is left (a crawl, results still coming in): it runs again within seconds.
  `again` may instead be the seconds to wait first (`again: 120` while results
  come in), at most the job's `every`. Either way it runs again 120 times in a
  row at most, then waits for its next turn. Keep each run short
  and keep its state in storage, since a run shares the pack's tool host and
  stops after 60 s.
- `atelier.jobs.run(id?)` runs it within seconds, after the app queued work.
  Those runs count toward the same 120 in a row, so a job that asks for
  itself still waits for its next turn; only Run now on the pack's page starts
  the count over.
- The review card says it works in the background and how often; the pack's
  page shows when each job last ran, what it said or why it failed, and Run now.

### Services with many methods

A service's `methods` may name a JSON file in the pack instead
(`"methods": "svc/research.methods.json"`), holding the same object; it is read
into the manifest when the pack is checked, so the manifest stays readable and
under 64 KB. A method may set `"timeout"` in seconds (300 at most) when it
truly needs longer than 30 s; prefer starting the work and a method that
reports on it, since a pack's tool host runs one call at a time.

### Sign-ins with your own client

Some providers give each app a client, but not one Atelier could ship for
every pack: Google's desktop clients come with a secret, and sensitive scopes
need the app verified. Such a sign-in sets `"client": "person"` instead of
`clientId`:

```json
"auth": [{ "id": "google", "name": "Google account", "issuer": "https://accounts.google.com", "client": "person",
  "scopes": ["openid", "email", "https://www.googleapis.com/auth/webmasters.readonly"],
  "params": { "access_type": "offline", "prompt": "consent" }, "hosts": ["www.googleapis.com"] }]
```

- The pack's page asks for the client ID and secret the person made at the
  provider; they go to the system keychain, the secret only ever to the
  provider's token endpoint. Sign in stays off until a client is there, and a
  new client signs the old sign-in out.
- `params` adds authorization parameters the provider needs (10 at most).
  The ones the sign-in sets itself (`client_id`, `redirect_uri`, `state`,
  `scope`, `code_challenge`, `response_type` and the like) can't be changed.

### More than one account

An agency reads a Search Console per client, often under a Google account per
client. A sign-in that sets `"accounts": "many"` lets the person sign in with
as many accounts as they like (25 at most), each kept apart:

```json
"auth": [{ "id": "google", "name": "Google account", "issuer": "https://accounts.google.com", "client": "person",
  "scopes": ["openid", "email", "https://www.googleapis.com/auth/webmasters.readonly"], "accounts": "many",
  "params": { "access_type": "offline", "prompt": "consent" }, "hosts": ["www.googleapis.com"] }]
```

- It needs the `openid` scope: Atelier tells accounts apart by the ID token's
  subject. Each account gets an id Atelier makes from it (16 hex characters,
  a hash with the pack's id, so another pack sees another id for the same
  person); it holds no token and no email.
- `atelier.auth.status()` gives `{ google: { signedIn, user, accounts: [{ id,
  user, signedIn }] } }`, the first account signed in first. `signedIn` is
  true while any account works; an account whose sign-in the provider ended
  stays listed with `signedIn: false`, so the app can say which one to sign in
  again.
- `atelier.auth.signIn('google')` adds an account (the provider asks which:
  Atelier adds OpenID Connect's `prompt=select_account`) and resolves with its
  `account`; signing in with an account already there keeps its id.
  `atelier.auth.signOut('google', account)` forgets that account only;
  without an account, every one.
- A request names the account whose token it carries:
  `atelier.fetch(url, { account })`. One without an account, and an app page's
  own `fetch()`, carry the first account's. An account the pack doesn't have
  sends no token, never another account's; one account's token is taken off
  a request to any other host like any token.
- A sign-in kept from before a pack set `"many"` becomes its first account, so
  nobody signs in again. The pack's page lists each account with its own Sign
  out, Sign in again for one that ended, and Add another account.
- The review says "Signs you in to accounts.google.com, with more than one
  account if you like"; an update that starts asking for more than one asks
  again.

## A web server of its own

An app can run a small web server, so people build things other devices open:
phones as game controllers, a second screen, local multiplayer, a tool a
colleague opens on the same Wi-Fi. Atelier runs it (`src/main/packs/localServer.ts`,
`localServers.ts`); the app's page only ever sees what passed Atelier's checks.

The manifest asks for it in `permissions.server`: `{}` for this computer only,
`{ "lan": true }` for phones and computers on the same Wi-Fi too. It needs an
app. The review says "Can run a small web server on this computer" (a note) or
"Can run a small web server that phones and computers on your Wi-Fi can open"
(a warning); an update that adds `lan` asks again. An organisation's
`PackPermissionCeiling` can say `server: false` or `serverLan: false`.

| Call | What it does |
|---|---|
| `atelier.server.start({ lan, root, token, maxConnections })` | Starts the server, or answers the running one: `{ running, url, lanUrl, port, qr, lan, token, connections }`. `qr` is an image data URL of `lanUrl` for the app's own UI. |
| `atelier.server.stop()`, `status()` | Stops it; what runs now. |
| `atelier.server.onRequest(async (req) => …)` | Requests no file answers: `req` is `{ method, path, query, headers, body, json }`; return text, `{ status, headers, body }` (a body that isn't text goes as JSON) or any value as JSON. |
| `atelier.server.onConnection((socket) => …)` | A served page opened a socket: `socket.id`, `socket.query`, `socket.remote` (`local` or `lan`), `socket.send(data)`, `socket.close(code)`, `socket.onMessage((value, text) => …)`, `socket.onClose((code) => …)`. |
| `atelier.server.broadcast(data)`, `sockets()` | Sends to every socket; the sockets open now. |
| `atelier.server.onStop((reason) => …)` | `stopped` (its own `stop()`), `person` (Stop on Atelier's bar), `idle`, `closed` (the page or pack went away). |

Messages are text; `send` and `broadcast` send objects as JSON, and handlers
get the value parsed when it is JSON and the text as it came. Events reach the
page on the pack event channel in batches (`server.batch`, in order: requests,
new and closed sockets at once, messages within 8 ms), so a phone streaming
motion at 60 Hz doesn't flood IPC.

What the server serves, under `/<token>/` (or `/` with `token: false`):

- the pack's folder `root` as it is: a folder gets its `index.html`, nothing is
  listed, nothing outside the folder is reached, types as the pack sandbox
  serves them;
- `__atelier/socket`: the WebSocket to the app's page;
- `__atelier/client.js`: a helper for served pages:
  `atelierServer.connect({ query })` gives `send`, `onOpen`, `onMessage`,
  `onClose` and `close`, and reconnects by itself;
- `__atelier/kit/…`: Atelier UI and the kit, so served pages can look like Atelier;
- everything else goes to `onRequest` (404 without a handler).

Security:

- It binds 127.0.0.1 (plain HTTP) unless the manifest has `lan` and the call
  asks for it; then every interface, over HTTPS with Atelier's own self-signed
  certificate (RSA 2048, SHA-256, a year, naming this computer's LAN addresses;
  made once per install in Atelier's data folder, `local-server/`, and remade only
  near its end or for a new address, keeping the addresses before it). Phones
  give motion sensors only to secure pages; a phone accepts the certificate once.
- Peers must be this computer (or, on the Wi-Fi, private networks: 10/8,
  172.16/12, 192.168/16, link-local, IPv6 unique and link-local). A request
  must name this server in its Host header (no DNS rebinding), and a socket's
  or a request's Origin must be the server's own page (or none: a program, not
  a web page), so another site's page can't make the app act. The one
  exception: an installed pack that lists kinds in `contributes.serves` fills
  other packs' connections while it serves on this computer, and the pages of
  the packs whose connections point at it may call it, with CORS
  (studio.md › Connections).
- By default the path carries an unguessable token (128 bits): kept per app
  while Atelier runs, so phones reconnect after the app reloads; new when Atelier
  starts, and thrown away when the person presses Stop.
- Limits: 16 sockets (up to 32); 16 KB a message in, 64 KB out; 120 messages a
  second per socket (a flood is dropped, then closed); text only; 60 requests a
  second; request bodies of 64 KB (text, JSON or forms); answers of 2 MB within
  10 s; 32 waiting requests. Only `accept`, `accept-language`, `content-type` and
  `user-agent` reach the page; answers may set `content-type`, `cache-control`,
  `content-language`, `content-disposition`, `etag`, `last-modified`, `x-*` and a
  `location` on the same server; Atelier adds `nosniff`, `no-referrer`,
  same-origin resource policy and `frame-ancestors 'self'`, and no CORS (but
  for the packs it fills a connection of), so other pages can't read the
  answers.
- It lives as long as the page that started it: closing, reloading or leaving
  the page stops it, so does turning the pack off (or an update without the
  permission), the app's `stop()`, the person's Stop, and 15 minutes with no
  request and no socket. Its tab never sleeps while it runs. The port is kept
  per app, so a phone's bookmark keeps working.
- Atelier's own bar sits over the app's tab while it runs (trusted UI the app
  can't draw over): "‹App› is sharing on your Wi-Fi" (or "runs a web server on
  this computer"), how many are connected, and Stop. The first time on the
  Wi-Fi on a Mac it adds that macOS will ask whether Atelier may accept incoming
  connections (choose Allow).
- In `test_pack` a server runs on this computer only, with the token and at
  most 4 sockets.

The `phone-controller` starter builds on it: the app shows the QR code and each
phone's tilt and buttons; the pack's `phone/` page joins with a name, turns on
motion (an iPhone asks on a tap), sends motion, A, B, Home and a pointer pad,
buzzes when the app asks (Android vibrates; an iPhone taps), keeps the screen
awake, and speaks English or Dutch by the phone's language.

## Logs

Bridge denials, tool calls (name, time, ok or error), console errors from
panels and the tool host, and `atelier.log` lines go to `logs/<id>.log` (last 500
lines; at most 50 a second per pack, then one line saying the rest of that second
was left out, except in an organisation's audit log). The pack's page shows them, and `test_pack` returns a test run's lines.
A tool host that doesn't start reports the page's last console error.

## Companions as builders

Client tools (group `packs`, both engines, not in private chats or routines;
the experiment `pack-builder`, on by default, turns them off) that only
Creator chats have: chats started from New pack, New app, Edit or Remix, or a
chat whose companion called `creator_mode` when the person asked it to make
something ([apps.md](apps.md) › Creator mode). Every other chat carries only
that one small tool. Their descriptions stay short; the build guide's core
comes once, as the Creator chat's context (or in `creator_mode`'s result), and
its parts load on demand with `atelier_inspect({ guide })`:

- `create_pack(id, name, description, starter?)`: a draft in `dev/<id>/` with a
  minimal manifest, or a working app from a starter (or, for the id of an
  installed pack of yours, its files one patch version up; someone else's id
  is refused with a `-remix` id to use instead). Its result lists the files,
  points at the guide's parts and says what to do next. The companion then
  writes files with `write_pack_files`. A draft's manifest id must match its
  folder.
- `write_pack_files(id, files)` (up to 40 in one call, the Studio reloading
  once after the last), `write_pack_file(id, path, content, encoding?)`,
  `edit_pack_file(id, path, old, new, all?)` or `edit_pack_file(id, path,
  edits)`, `move_pack_file`, `delete_pack_file`, `search_pack_files` and
  `read_pack_file(id, path, offset?, limit?)`: files in a draft only; never
  in an installed pack (reading and searching also work on an installed one).
  A write's result lists the compile problems in the TypeScript, JSX and
  Tailwind files it wrote. Each write is kept in the draft's history first,
  one change per reply, and the person's edits by hand are named in the next
  result ([studio.md](studio.md)).
- `test_pack(id, tests?)`: validates the draft, lists the permission lines,
  loads each panel off-screen and reports its console errors, and runs tool
  calls (`{ tool, input, url? }`) in a throwaway in-memory sandbox
  (`atelier-pack-test-<id>`, cleared after each run: storage isn't kept and is
  capped like a pack's, notifications and new tabs are skipped). A test never
  gets more than you granted: `atelier.fetch` reaches only this computer and hosts
  an installed version of the same pack may already reach, and `atelier.ask`
  returns a stand-in answer unless the installed version may ask the model. A
  `url` (http or https) opens in a background tab of a normal window, in a fresh
  partition with no cookies or sign-ins, so a draft never reads your signed-in
  pages. With a `playtest` it plays an app and returns it in light, dark and
  on a phone, with design findings ([apps.md](apps.md) › Companions as
  builders). Returns problems, compile problems, results and the run's log
  lines.
- `propose_pack(id, note)`: a card in the chat with the permission lines and
  Review and install.
- `list_packs()`: installed packs and drafts, with versions and errors.

A companion can't install, enable or grant anything, and pack tools can't call
these. Remix copies an installed pack into `dev/` and opens a chat that edits
it: your own pack keeps its id and goes up a patch version; anyone else's
becomes `<id>-remix` with `forkedFrom` filled and no author or update address.
A draft installs signed with your author key. Drafts also have Open in Studio
(the draft running beside its chat, with its files, changes and checks:
[studio.md](studio.md)), Export, Show in Finder and Delete. Add › Bring in a
folder… copies a folder (a pack, or a web page with an `index.html`) into a new
draft and opens it in the Studio.

## Sharing

- **File:** Export makes `<id>-<version>.atelierpack` (`.atelierapp` for a pack with an app), a zip with the pack's files
  and `__atelier/signature.json`. The pack hash is SHA-256 over the sorted
  `path NUL sha256(file)` lines. The signature is Ed25519 over the hash with your
  author key, created on first export. Before export, a check refuses files that
  look like secrets (API keys, tokens, private keys).
- **With your content:** an app's Share… offers *Include my content* once you
  have changed any of its content fields. Your values become the shared copy's
  defaults and your pictures its files; the copy is then yours, signed with
  your key (or unsigned when the pack is someone else's) ([studio.md](studio.md)
  › Edit mode and notes).
- **Trust on first use:** the first install pins the pack id to its author
  key's full SHA-256 fingerprint (the 16-character id is only for people to
  read); a later install or update signed by another key is refused. Unsigned
  packs install with a warning and are pinned to "unsigned". Export passes on
  someone else's signature unchanged, or exports their pack unsigned when it's
  missing; it never signs their pack as yours.
- **Archives** are unzipped as a stream, a slice at a time, counting the bytes
  actually inflated, so a zip that lies about its sizes stops at the limit.
  Links in a pack folder are skipped, never followed.
- **Link:** `atelier://packs?install=<https url>` or Install from a link downloads
  an `.atelierpack` (about 301 MB cap, five redirects; a pack without an app is still held to 10 MB when it is unzipped) and shows the same review.
- **Finder:** double-clicking an `.atelierpack` (or, on Windows and Linux, passing
  one on the command line) opens its review on `atelier://packs?opened=<token>`.
- **Updates:** a pack with `updateUrl` is checked when you press Check for
  updates (and once a day while Atelier runs, unless the memory or energy
  saver is holding back). One installed from an index is downloaded only when
  that index lists a newer version. A newer version that widens permissions
  waits for approval.
- **The Atelier community index** (github.com/3SENN/atelier-packs) comes with Atelier:
  added once on first run, removable under Browse › Sources. It holds signed starter packs
  with their readable sources, pins each pack's author key in `keys.json`, and
  checks every pull request (signatures and pins, hashes, Atelier's file rules,
  sources matching the packs).
- **Packs made outside Atelier:** `node scripts/packs/pack.mjs <folder>
  <out.atelierpack> --key <key.pem>` builds and signs one with the same hash and
  signature Atelier checks; `--new-key <key.pem>` makes an Ed25519 key. The
  community index's maintainer key lives outside every repository.
- **The file type:** `.atelierpack` files have their own icon, a group picture of
  Mochi, Pip and Bolt under confetti (`scripts/app-icons/art.mjs`
  `packDocument`, from masters the app's companion renderer draws; Summit's is
  a plain one), registered on macOS, Windows (the installer) and Linux.
- **Community index:** an https JSON file (`{ "format": "atelier-pack-index",
  "packs": [{ "id", "name", "description", "version", "url", "sha256",
  "author", "kind", "image", "category", "size", "color" }], "withdrawn":
  [{ "id", "reason" }] }`; everything after `author` is optional, and an entry
  without `kind` is a pack). Add an index address on the Packs page; its packs
  show under Browse. A downloaded file must match the listed `sha256`. To
  publish one, put the `.atelierpack`, `.atelierapp` and `.atelierworld` files in a
  folder (with the `.png` Share… saves beside each, for its picture), run
  `node scripts/packs/make-index.mjs <folder> <https base url> [name]`, and host
  the folder (a public GitHub repository works: people add packs by pull
  request). An app too big for the repository goes up as a release asset:
  `node scripts/packs/pack.mjs <folder> <out> --key <key> --entry <its https
  address>` prints the entry to add. [apps.md](apps.md) › The community index
  has the rest: Browse, pictures, withdrawn ids.

## Where packs show up

- `atelier://packs`: Your packs (a card per pack that says what it is, filtered
  by type; a card opens the pack's sheet) with the packs being built above
  them, and Browse (its indexes under Sources); Add (from a file, a link or a
  folder you're building) and New pack (a companion builds it). Addresses:
  `?pack=<id>`, `?draft=<id>&review=1`, `?tab=browse`, `?install=<url>`,
  `?opened=<token>`.
- The Packs page has front doors ([AP-02](design/feature-spec.md#ap-02)): a sidebar destination
  (in More until shown), Packs in the main menu's tools, Packs… and Get apps
  and packs… in the menu bar's Extensions menu, Manage packs in Workspace ›
  Apps, and Settings › Extensions and packs.
- The command bar offers the Packs page and each pack's commands.
- Browse starts with Featured: Atelier's own packs from the community index,
  to add after one review (PK-20).
- `https://atelierbrowser.eu/add/?pack=<id>` opens that pack's review in
  Atelier, from a page, a link or the address bar (PK-24).
- Open with <app> on downloads (the Downloads page's row menu), in the file
  viewer's more menu and on pictures in a page (Open image with), for every
  running pack whose `openWith` takes the file (PK-19).
- Workspace › Apps lists the apps and panels packs bring with every other
  app; the sidebar shows the ones the person keeps there (as rows or icons),
  starting with those whose manifest says `sidebar: true`; the new tab page
  shows up to four pack cards.
- Settings › Extensions and packs has the Packs section first, then the Web Store extensions.
- Settings › Appearance lists enabled packs' accents; Settings › Notifications
  has a Packs switch; the usage meter counts `atelier.ask` under Packs.
- Skills shows pack skills under From packs, read-only with a From <pack> badge.
- Share as pack is on a skill's menu and editor, a site tweak's editor, an app's
  menu and a companion's menu in Settings › Companions.
- A companion's `propose_pack` card opens the review.

## What comes with Atelier

Atelier ships what is the browser and nothing more. The only pack inside the
app is `atelier-builtin-skills`, the built-in skills (turning it off hides
them). Everything else someone may or may not want, Atelier's own packs
included, comes from the community index and is added in one step.

## Atelier's own packs

Some tools are better as packs than built into the browser: they're bigger
than a menu item, not everyone wants them, and they show what a pack can be.
Atelier makes those as packs of its own ([PK-20](design/feature-spec.md#pk-20)) and publishes them in the
community index ([github.com/3SENN/atelier-packs](https://github.com/3SENN/atelier-packs)) like any other pack.
`FEATURED_PACKS` (`src/shared/packs.ts`) lists them: id, colour, category,
their apps' names and the files they open. Their sources are the folders in
[`packs/`](../packs/) (not part of the app), and `seo` is made in
[github.com/3SENN/atelier-seo](https://github.com/3SENN/atelier-seo), which checks it, runs its tests and builds it.

- **Featured on Browse.** Browse shows them first, under Featured, offline too
  (from that list), and not again in the community index's list below.
- **One review.** Add fetches the pack from the community index (its download
  must match the index's hash) and shows its review card like any install;
  Install adds it. Nothing of it is on the computer before.
- **Signed by Atelier.** Each is signed with Atelier's packs key
  (`FEATURED_PACKS_KEY`). A pack under one of these ids signed by anyone else is
  refused, from any source (a folder you link while building one excepted).
- **Updates from the index.** A pack installed from an index updates from its
  entry there (url and hash), with or without an `updateUrl`.
- **Found where they help.** The command bar offers their apps before they're
  added (Open PDF tools opens its review). open_in_app names the one that would
  take a file when no installed app does. Opening a world without Worlds opens
  Worlds' review. The organisation's block and allow lists apply, and Featured
  hides them when the policy leaves out the community index.
- **Moved packs.** Atelier 1.10 and earlier carried these packs inside the app.
  One that was on there and is no longer in the app shows on Your packs as
  "Add <name>", which opens its review; its storage is kept, so adding it back
  brings its data back. Dismiss forgets them.
- **Where its files are.** Each file tool declares `openWith`, so once added it
  shows up on the files it works on: downloads, the file viewer, Files and
  pictures in a page.
- **Readable.** They're `kit` apps of plain modules on the kit's `ui.css`, so
  Remix copies one and a companion can learn from it. The reading-time example
  (`atelier-example-reading-time`: a skill, a sidebar panel, a new tab card, a
  command, a page menu item and a tool) is in the index too, for companions to
  read.

| Pack | What it does | Opens |
|---|---|---|
| `image-tools` | Converts (PNG, JPEG, WebP), compresses, resizes, rotates and strips metadata from pictures, one or many, and saves them one by one or as a ZIP. | Images |
| `data-tools` | Opens CSV, TSV, JSON and JSON Lines as a sortable, filterable table (a tree for other JSON), with column statistics, and converts between them. | `.csv`, `.tsv`, `.json`, `.jsonl` |
| `pdf-tools` | Puts PDFs and pictures together as pages: turn, move, remove, merge; saves the whole, the selected pages, a split (per page or range) or pages as pictures, without the document's details. | PDFs, PNG and JPEG |
| `seo` | SEO on the person's own DataForSEO account (adapted from OpenSEO, MIT): keyword research, SERPs, domains, backlinks, rank tracking on a schedule, a site audit with its own crawler and Lighthouse, local SEO, Search Console, Analytics and IndexNow, and how AI answers mention a brand. Everything is kept in the app's storage on this computer; the companion does the research through its services and skills. | – |
| `atelier-worlds` | The world viewer and editor ([apps.md](apps.md) › Worlds). | – |

Each file tool also offers a service to the companion (`agent: true`, PK-22): `image-tools` (`convert`, `info`), `data-tools` (`convert`, `describe`, `query`) and `pdf-tools` (`merge`, `extract`, `split`, `rotate`, `imagesToPdf`, `info`, `removeInfo`), so "make these smaller" or "merge these PDFs" in a chat runs the same code, on this computer, with the results in the Library.

To change one: edit its folder in `packs/` (or atelier-seo), build and sign it
with `scripts/packs/pack.mjs` and Atelier's packs key, and open a pull request
on atelier-packs with the new file and its entry. The key stays outside every
repository.

A tool belongs **in the browser** when it needs the page itself or the
browser's own powers and stays small: Save image as, screenshots, the colour
picker, the QR code ([PT-01 to PT-04](design/feature-spec.md#pt-01)). It belongs in **a pack of Atelier's own** when it
works on files, has a UI of its own and only some people want it. Everything
else (quick conversions, calculators, text clean-up) is a question for the
companion, which needs no tool at all.

## The website's Add link

`https://atelierbrowser.eu/add/?pack=<id>` is one link for a pack that works
everywhere ([PK-24](design/feature-spec.md#pk-24)):

- **In Atelier** the link never loads. Clicked on a page, opened from a link
  (a new window included) or typed in the address bar, it opens
  `atelier://packs?add=<id>`: the pack's review from the community index, or
  the pack itself when it's already there (switched on if it was off). A page
  that clicks it again within three seconds opens nothing more, and a pack's
  own pages can't use it.
- **In another browser** the page shows the pack with "Get Atelier" and its
  `.atelierpack` file to download.
- The id must be a pack id, the host exactly `atelierbrowser.eu` (or `www.`)
  over https, and the path `/add/`.

## Feel native

A pack's pages and apps run in a sandbox, but they don't have to look or
behave like a visitor. What Atelier does for every pack, and what a pack can
do to fit in:

**Atelier does, with no code:**

- **The look.** Every pack page gets the person's accent and light or dark
  mode on `<html>` before its own scripts run, and again whenever they change
  ([PK-21](design/feature-spec.md#pk-21)): the variables the kit's `ui.css` reads
  (`--companion-accent-light`, `--companion-accent-dark` and the rest), `--atelier-accent`,
  and `data-atelier-theme="light|dark"`. Link
  `/__atelier/kit/1/atelier-kit/ui.css` and use its tokens and `ax-*` components,
  and the pack looks like the browser in the person's colours.
- **The places.** Declared contributions are drawn by Atelier with its own
  components: sidebar rows, command bar rows, page menu items, new tab cards,
  Open with entries. No pack code runs in the chrome, and each looks like
  the browser's own.
- **The libraries.** The kit serves shared libraries inside every pack's
  origin, so a pack carries none of its own: three.js, `fflate` (ZIP and gzip),
  `pdfjs-dist` (reading and drawing PDFs, with its worker at
  `pdfjs-dist/worker`), `pdf-lib` (making them), and for React apps React,
  Radix, lucide, recharts, TanStack Table, react-hook-form with zod, sonner,
  motion and the rest ([apps.md](apps.md) › The kit). An app imports them by
  name.
- **The design system.** A React app that imports Tailwind gets Atelier's
  theme with it; a kit app links `ui.css` and gets the shell, components,
  icons and charts. Either way it follows the person's mode and accent, and
  wears the app's own brand colour where it sets one.

**A pack does:**

- **Opens files where they are.** Declare `contributes.openWith` and call
  `atelier.files.onOpen(fn)` once at start-up: `fn` gets
  `[{ name, type, size, url }]` with what the app was opened with, and again
  each time the person sends more while it's open. `url` is read-only and
  in the app's own origin: `fetch` it, or use it as an image, audio or video
  source. Nothing is copied; a file the person didn't send can't be reached.
- **Takes drops and pastes.** An app is a page: dropped files and pasted
  pictures or text arrive as they do anywhere on the web.
- **Has a command and a menu item.** A `commands` row for its main action,
  `menus` with `context: "image"`, `"selection"`, `"link"` or `"page"` for
  what it does to what's on a page.
- **Serves the companion, files included.** A service with `agent: true`
  (docs/apps.md › Services) is something the person's companion can use for
  them through `use_app`: "make these pictures smaller" ends in the pack's
  own code. Mark a file field `"x-atelier-file": true` in the method's input
  schema: the caller passes `{ "$file": "<ref>" }` and the method gets
  `{ name, type, size, url }`. Hand files back with
  `await atelier.files.output(name, bytes, type)`, put anywhere in the answer:
  the companion's land in the person's Library with a card in the chat,
  another pack's arrive as files in its own origin (PK-22). The featured packs
  all do this.
- **Says what it's doing.** `atelier.status.set` puts progress or a badge on
  its sidebar row and tab.
- **Speaks the person's language.** Read `navigator.language` and carry
  English plus the languages you can; the featured packs carry English and Dutch.
- **Is light.** Do the work when asked, not on a timer. Decode with
  `createImageBitmap` and close bitmaps, revoke object URLs, move heavy work
  to a worker, process a few files at a time, and virtualise long lists. A
  hidden tab sleeps like any tab, so keep state in `atelier.storage` rather
  than in a loop that has to keep running.

## Out of scope

- A hosted gallery with ratings, install counts and takedowns: needs a backend.
- npm packages beyond the kit, or Python, in packs: pack code is plain
  JavaScript modules, and a React app's TypeScript is compiled by Atelier
  from its readable sources. Heavy work goes through server-side code
  execution or a local MCP server.
- Custom 3D companion parts in packs: companions in packs use Atelier's part
  library.
