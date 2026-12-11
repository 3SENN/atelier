# Building in Atelier: the Studio, connections and edit mode

Packs and apps are still mostly made outside Atelier, with a coding agent in a repository, and then
packed with `scripts/packs/pack.mjs`. Building inside Atelier works for the companion: it has drafts,
`test_pack`, a playtest with frames, and the review card. But the person sees little of it: a plain
chat, raw tool rows, and a card at the end. They can't see the draft running, look at its files, undo
a change the companion made, or see what the checks found.

This design makes Atelier the best place to build a pack. It has three parts:

1. **The Studio.** The Creator chat sits beside the running draft, with its files, changes and
   checks in the same tab, and the companion gets the file tools a coding agent expects.
2. **Connections.** A pack is only a frontend. The pack names the servers it needs, and the
   person, or their organisation, decides where those servers are: this computer, their own network
   or company network, an address on the internet, or another pack. The person also decides how far
   each pack may reach.
3. **Edit mode and notes.** The person changes an app's words, pictures and colours by touching
   them, and leaves notes on the running app for the companion.

> **Status.** Built on the `pack-studio` branch: the Studio (BS-01 to BS-09 in the feature spec),
> connections (CN-01 to CN-06) and edit mode and notes (ED-01 to ED-06).

## Principles

1. **The chat beside the app.** A draft runs in its own tab, and that tab holds the Creator chat
   (DS-65): the person talks on one side and uses the app on the other. The app reloads after
   every change.
2. **A draft runs with the test's limits.** A draft runs in its own sandbox, in the `draft` mode.
   It has the same limits as `test_pack`:
   - its storage is in memory and gone when the Studio closes;
   - it can't send notifications or open new tabs (`atelier.open` and its links open nothing; its
     log says "would open <url>", and a toast on its tab names the site);
   - it gets the model only when an installed version may use it;
   - it reaches only this computer, the hosts an installed version already reaches, and the
     connections the person set for the draft.

   Installing still goes through the review card. This changes the rule in apps.md › Creator mode
   from "no run-before-install" to "nothing runs with more than a test gets before it is reviewed".
3. **Every change can be undone.** Each companion turn and each edit by hand is one change in the
   draft's history. Going back to an earlier change is a change too, so it can be undone as well.
4. **Nothing hidden.** The person sees what the companion sees: the files, the checks, the frames
   of a playtest and the log.
5. **One set of files.** Edits by hand and by the companion land in the same files. The companion
   reads the person's edits on its next turn, and is told about them.
6. **The person decides where a pack connects.** The pack's author declares what kind of server it
   needs. The person, or their organisation, decides where that server is and how far the pack may
   reach. A pack never needs to be hosted.

## The Studio

### Opening it

- **New app** in Workspace › Apps, **New pack** (and a chat whose companion turned on Creator
  mode) start a Creator chat. Once `create_pack` makes the draft, a card in the chat offers
  **Open in Studio** and shows how the draft is (BS-01). While the companion is still building
  it and the chat is on screen, the card opens the Studio by itself once the draft can run (once
  per draft in a window), so the app takes shape beside the chat; a chat opened later waits for
  the click.
- The **Packs** page lists drafts under *Being built*: each ready draft has **Open in Studio**
  beside *Review and install*, and *Fix with a companion* on a draft with problems opens it there
  too.
- **Open in Studio** runs the draft and opens its first app, or its first panel, in a tab. That tab
  holds the draft's Creator chat (DS-65): the chat that made it, or a new one when that chat is
  gone. A draft with nothing to show, or no version that runs yet, opens its chat page. The chat a
  draft belongs to is the one whose `create_pack` made it (kept in `<packs>/studio/chats.json`);
  deleting the draft forgets it, so a new draft with the same id belongs to the chat that makes it.
- **With AI off** no chat starts. Open in Studio (and Bring in a folder…) opens the app in its tab on
  its own, or the draft on the Packs page when it has nothing to show, and edit mode still changes
  its content by hand. A draft whose chat still exists opens beside it as before.
- **Add › Bring in a folder…** on the Packs page copies a folder into a new draft and opens it in
  the Studio (BS-08). A folder with an `atelier-pack.json` keeps its manifest, under a new id when
  its own is taken. Any other folder with an `index.html` becomes an app of its own, held to an
  app's limits (5,000 files, 50 MB a file, 300 MB in all): its files go under `app/`, and the inline scripts of its pages move to files beside them
  (`index.inline-1.js`), since a pack page runs no inline script. Like *Load a folder…*, it leaves out
  `node_modules`, and `dist/` unless an app runs from it.

### The Studio pill and sheet

A Creator chat whose draft exists shows a pill after the chat's chip in the header (BS-02):
*Draft*, the draft's name and its state, which is one of *Ready*, *2 problems*, *Checks failed* or
*Not running yet*. The state's tooltip says that the draft runs with a test's limits, or that the
app shows the last version without problems.

The pill opens the Studio sheet from the right, over the chat. It opens on Checks when something
is wrong. The sheet has:
- the draft's name, version and state, and its description;
- **Show the app** (when the chat isn't already beside it), **Install…** (or **Update…** when an
  installed version exists), which opens the review on the Packs page, and **⋯** with Export as a
  file, Show in folder, Open on the Packs page and Delete the draft;
- four sections: **Files**, **Changes** (with a count), **Checks** (marked when they failed) and
  **Content** (with the number of notes not sent yet; see *Edit mode and notes*).

**Connect** joins them when the draft names connections or network hosts, with the number of
required connections that aren't set (see *Connections*).

### Files

- The draft's files, the manifest first, each with its folder in grey (BS-03).
- A text file of up to 1 MB opens in a code field with line numbers. Typing edits it; **Save**
  (⌘S or Ctrl+S) and **Discard edits**. A save is a change in the history, marked *You*. A
  manifest that isn't JSON is refused before it is saved.
- When the file changes while you edit it (the companion wrote it), a note says so and offers
  **Load the new version**; saving replaces that version with yours. When it is gone from the
  draft, a note says so, and saving puts your version back.
- What you typed and haven't saved stays when you pick another file or section, or close the
  sheet: the file is marked *Not saved* in the list and opens again with your edit.
- Pictures show as themselves. Other files say they can't be edited here.
- **New file** (a path, such as `app/help.html`, never one the draft already has), **Add files…** (pictures, sound and fonts, into
  the picked file's folder, with names a pack can hold and never over a file that's there),
  **Rename or move…** and **Delete** in the file's ⋯. Each is a change. The manifest can't be
  moved or deleted. Inside an app's folder, names may have the spaces and punctuation a pack allows
  there (`bangers & mash.png`), for you and the companion's tools alike.
- A link (a symbolic link or a junction) made in the draft's folder is not part of the pack: the
  pack's files skip it, and neither you nor the companion's tools read, write, move or delete
  through it, so a link can't lead an edit outside the draft.

### Changes

- The draft's history, newest first (BS-04). Each entry says who made the change (the companion's
  name or *You*), when, and how many files; going back says which change it went back before.
- Picking an entry shows each file's lines as a diff (added, removed and three lines around), or
  the sizes of a file that isn't text.
- **Go back to before this** restores every file that change, or a later one, touched, as it was
  before. Atelier records that as a new change, so it can be undone the same way.
- A companion's reply is one change, however many files it writes: Atelier keeps each file as it
  was before the reply's first write to it, and closes the change when the reply ends (or, when
  Atelier quit mid-reply, the next time it reads the history). An edit by hand is one change.
- Atelier keeps the last 50 changes per draft in `<packs>/studio/<id>/` (`history.json`, and each
  version once, by its SHA-256, in `blobs/`). Only the files a change touched are kept, never the
  whole draft. The history goes when the draft does.
- After an edit by hand (or going back), the companion's next file tool result names the files
  the person changed, so it reads them again before changing them (BS-06). Until it has read such
  a file, it can't replace, move or delete it; an exact edit (`edit_pack_file`) still works, since
  it changes the file as it is.

### Checks

- **Run checks** validates the draft, compiles its TypeScript, JSX and Tailwind, lists the
  permission lines the person will see, loads each panel, and plays the first app with a picture
  at the start and after two seconds, then in light, in dark and on a 390×844 phone, with
  `test_pack`'s machinery (BS-05).
- The result shows whether everything passed, who ran it and when, the problems (validation,
  compile problems, panel and app errors, failed tools), the pictures, the app's frame times, each
  panel and tool, what it asks for and the log. Compile problems fail the checks.
- **Design** lists what the design check found on the rendered app and in its own CSS, each as
  what, where and the fix, hints muted after the problems (at most 10): among them a table that
  scrolls sideways on the phone (`phone-table`) and grid cards too narrow for their title or
  figure (`tight-cards`); the rules are in [apps.md](apps.md#atelier-ui). The companion gets the
  same list from `test_pack` and fixes it before it proposes the pack.
- **Ask to fix it** sends the problems to the draft's chat as a message.
- The last `test_pack` the companion ran shows here too, so the person sees the frames the
  companion looked at.
- **In the chat** (BS-09): a `test_pack` that took pictures leaves a Playtest card under its step,
  with the app it played, whether it found problems, and its pictures in a row (one opens larger).
  `propose_pack`'s card shows the app's last picture: the last frame of its newest playtest. The
  chat keeps only which check it was: the pictures of a draft's last 12 checks are kept beside its
  history (`<packs>/studio/<id>/frames/`), and go with the draft.

### The running draft

- A draft runs in the `draft` mode: its own partition (`atelier-pack-draft-<id>`) with the test's
  limits (BS-07). Its storage is in memory; it can't send notifications or open new tabs; its
  `atelier.fetch` reaches only this computer and the hosts an installed version already reaches;
  `atelier.ask` and the model answer only when an installed version may use them; a server stays
  on this computer. Unlike a test, the person is there, so `atelier.files.open` and `save` ask
  them; a folder of theirs (`files.folder`, `list`, `read`, `write`, `own`) is not given.
- The draft tab reloads once a change has settled: 800 ms after the companion's writes go quiet
  (never in the middle of a `write_pack_files`, which reloads once after its last file), and
  250 ms after a change of the person's own (a save by hand, going back, an edit in the folder
  itself). A React app takes most changes without a reload (see *Hot updates*).
- A change that gives the draft problems isn't run: the tab keeps the last version without them,
  and the pill says so.
- When a required connection isn't set, the Connect sheet opens over the app as it starts and asks
  where it should connect (see *Connections*).

### Hot updates

A React app's draft takes a change in place, so what the app holds (a count, a form half filled,
an open dialog) survives the edit:

- Its pages run React's development build with React Fast Refresh (the kit's `hot.json`), and
  each component registers itself as its file is compiled, on the file's first line so no line
  moves. A project folder's draft runs the same way, and so does a linked folder in developer
  mode: its tabs take a change in place too, a moment after the folder settles (300 ms). An
  installed app and a `test_pack` run never do.
- When a change settles (after the same 800 ms or 250 ms), each changed file that exports only
  components is imported again and refreshed in place, and the page's own stylesheets, Tailwind's
  included, are swapped without a flash.
- Everything else reloads the page as before: `main.tsx` and any file that exports something else
  (a hook, a helper, a constant), `index.html`, the manifest, a file deleted, a picture, a draft
  compiled with sucrase (which has no Fast Refresh), and an update that fails, such as one with a
  compile error, which the reload then shows.
- A component whose hooks change starts again with fresh state, as Fast Refresh does.

### The companion's tools

These close the gap with a coding agent in a repository (BS-06):

- `write_pack_files(id, files)` writes up to 40 files in one call, the manifest first if it's
  among them: the way to lay out an app or make a change that spans files. Every file is checked
  before anything is written; one that then fails is listed and the rest are still written. The
  draft reloads once, after the last.
- `edit_pack_file(id, path, old, new, all?)` replaces exact text. It fails, saying why, when the
  text isn't there (naming the line its first line is on, when it is) or appears more than once
  (unless `all` is set). `edits` (up to 50 of `{ old, new, all }`) makes several changes to one
  file in one call, in order; if any can't apply, nothing changes.
- `write_pack_file(…, encoding?)` takes `"base64"` for binary files: pictures, sound, fonts. A file
  may be as large as an app's file.
- Every write's result lists the compile problems of the TypeScript, JSX and Tailwind files it
  wrote (`file:line: message`), local imports that point at no file and names the file they
  point at doesn't export, so the companion fixes them before it tests.
- `delete_pack_file(id, path)` and `move_pack_file(id, from, to)`; never the manifest.
- `search_pack_files(id, pattern, path?, ignoreCase?)` is a regular-expression search that returns
  `path:line: text`, at most 200 hits, in a draft or an installed pack. It runs off the main thread,
  over up to 32 MB of text, and stops after 3 seconds, so a pattern that runs away never holds the
  browser.
- `read_pack_file(…, offset?, limit?)` returns numbered lines. A file too long for one result
  comes in parts, and the result says where the next part starts. A binary file says so.
- Tool rows read as sentences: *Change app/main.js*, *Look at app/main.js*, *Test notes*.
- `test_pack`'s playtest clicks by what a control says (`{ click: "Add habit" }`), by selector or
  by the pixels of the pictures it returns, hovers, scrolls and types, and ends with the app in
  light, dark and on a phone (`views` asks for fewer).
- When the person edited files by hand since the companion last looked, the next result names
  those files, and `write_pack_file`, `move_pack_file` and `delete_pack_file` refuse one of them
  until `read_pack_file` has read it again.

### Project drafts

An app built in a project folder ([apps.md](apps.md) › Ways to build an app) runs as a draft too.
The folder is the source: Atelier copies it into the draft (`packs/dev/<id>`) by the pack rules,
leaving out `node_modules`, dotfiles and, unless an app runs from it, `dist/`, and copies it again
a moment after a file in it changes.

- The Studio's **Files** are read-only for such a draft, with one line: *This app lives in a
  folder: edit it there, or ask the companion.*
- **Pack it…** copies the folder's files into the draft by the pack rules, then offers Install and
  Share as for any draft. A Vite project packs its manifest, icons and `dist/`; an Atelier React
  project packs its sources.
- **Show folder** opens the folder in Finder or Explorer.
- Only the folder's copy writes such a draft. The Studio's editor, undo and redo, a companion's
  pack tools in any chat, and imports are refused with *This app lives in a folder (<path>). Edit
  it there, or ask the companion in its chat.*

A draft built in the Studio can move into a folder: **⋯ › Continue in a project folder…**, shown
with *Project folders* on when the draft's chat runs on Claude Code (not while it is working).
It opens a folder picker on `~/Atelier Projects/<name>` and takes only an empty folder. The
draft's files go there, with the template's `CLAUDE.md`, `design.md` and `.gitignore` where it
has none. The folder then becomes the draft's source, and the chat goes on there from its next
message, on Claude Code with the folder's file tools. In the chat, the companion's
`move_to_project_folder` tool does the same through the same picker.

## Connections

A pack is a frontend only: files that run in Atelier's sandbox, which never need hosting. When it
needs a server, such as its own API, a database or a company system, its manifest names that
server, not where it is. The person (or their organisation) decides where it is, and how far the
pack may reach at all.

### In the manifest

```json
"connections": [
  {
    "id": "api",
    "name": "Orders server",
    "description": "Where the shop keeps its orders.",
    "kind": "orders-api",
    "sockets": true,
    "required": true,
    "suggest": "http://localhost:8080"
  }
]
```

- **`id`**: 1 to 32 lowercase letters, digits and dashes, used once.
- **`name`** and **`description`**: what the sheet shows (80 and 300 characters at most).
- **`kind`** (optional): what the server speaks, such as `orders-api` or `ollama`, so a pack that
  serves that kind can fill the connection (see below).
- **`sockets`**: the app may open WebSockets to it as well.
- **`required`**: the app can't work without it, so the Connect sheet opens over it until it is
  set.
- **`suggest`** (optional): an address the author proposes. It is shown with **Use it** and never
  used until the person picks it. It must be an address a person could enter (below); the manifest
  keeps it in full, scheme included.

A pack names at most 10 connections, needs `"manifestVersion": 2`, and needs code that can use
them: an app, a panel, tools, or a service module. Panels, tools and service modules reach a
connection through `atelier.fetch`. App pages may also connect straight, as with `network` hosts.
Each connection adds the notice *Connects to a server you choose: Orders server* to the review.

### What fills a connection

The person chooses on the pack's page, under **Connections**, or under **Connect** in the Studio.
**Connect…** opens the Connect sheet:

| Choice | Addresses | Schemes |
|---|---|---|
| **This computer** | `localhost`, `127.0.0.0/8`, `::1`, or a name that resolves to them | http, https, ws, wss |
| **My network** | Private addresses: `10/8`, `172.16/12`, `192.168/16`, `100.64/10` (company VPNs and overlay networks), `fc00::/7`, link-local, or a name that resolves to them | http, https, ws, wss |
| **The internet** | Any other host | https, wss |
| **A pack** | An installed pack that serves the connection's `kind` with its own web server (`contributes.serves`) | what its server speaks |

- An address may leave out its scheme: `localhost:8080` and `192.168.1.20:3000` get http, a name
  gets https. It may have a path, which becomes the base; never a user name, password, query or
  fragment. IPv6 addresses are written as names. Plain http and ws go only to this computer or a
  private network; for a name, that is checked once it is looked up.
- The sheet says where an address is as it is typed, and when it doesn't match the place picked.
- **Test** sends one GET (five seconds at most, no cookies, no redirects followed) and says whether
  it answered, with its status, or why not: refused, timed out, or a name that doesn't resolve.
- **Disconnect** clears it; the pack's suggestion is never filled in by itself.
- An organisation can fill a connection and lock it (see below). The person then sees it with
  *Set by your organisation*.
- Choices are kept by pack id in `<packs>/connections.json`, so a draft and its installed version
  share them: what was set while building holds once it is installed. They go when the pack and its
  draft are both gone.
- A test run (`test_pack`, **Run checks**) gets no connections: it reaches no server of the
  person's.

**A pack as the server.** A pack with `server` that lists kinds in `contributes.serves` fills other
packs' connections of those kinds:
- While one of its apps serves on this computer (`atelier.server.start()`), the connection's
  address is that server's, token included. While none does, the connection says *waiting* and
  the page gets nothing for it.
- Its server lets in the pages of the packs whose connections it fills (Origin
  `atelier-pack://<id>`), with CORS for requests and preflights, and their WebSockets. Every other
  site is still refused.
- A server shared on the Wi-Fi (`lan`) fills no connections: other packs' pages don't trust its
  certificate.
- When it starts or stops, the packs it fills hear of it at once.

That gives a local backend that is itself a pack, so nothing leaves the computer.

### How far a pack may reach

Each pack has a reach, which the person sets under **Connections** on its page or in the Studio:
- **This computer**
- **My networks** (this computer and private networks)
- **Anywhere** (the default): every host it asks for.

The reach narrows everything the pack reaches: its connections and its manifest's `network` hosts,
on every path (an app page's own requests, `atelier.fetch`, `atelier.open` and `atelier.render`). A host outside the
reach is left out, and the pack's page lists it under *Not reached*, with where it is. A connection
outside it shows why and gives the page nothing.

Atelier checks where an address is like this:
- A literal address, and `localhost`, decide by themselves.
- A name is looked up and the answer kept for a minute (15 seconds for a name that didn't
  resolve). A name counts as on the internet when any of its addresses is.
- An app page waits up to a second and a half for the names it may reach to be looked up, so it
  starts with them. A name still being looked up is refused until its answer is in; then the app
  reaches it without a reload.
- Requests an app page makes itself go through the session's lockdown, which asks what is known.
  `atelier.fetch` and `atelier.open` wait for the lookup, and check each redirect again.

So "only my company network" means exactly that: when a name starts to resolve to a public address,
its requests are refused.

### Organisation policy

Two policy settings sit with the others in `src/main/packs/policy.ts` (see apps.md › Organisation
policy):

- **`PackNetworkReach`**: `"local"`, `"private"` or `"any"` for every pack, or a map such as
  `{ "*": "private", "orders": "local" }`. The person can narrow it further, never widen it: the
  wider choices are greyed out, with a note.
- **`AppConfig`** › pack › **`connections`**: `{ "orders": { "connections": { "api":
  "https://orders.corp.example" } } }` fills a pack's connections and locks them. Each address is
  checked as a person's would be.

With both, an app the organisation installs connects to the company's server by itself and reaches
nothing else. `PackPermissionCeiling` still applies on top.

### In the page

- `atelier.connections.get(id)` returns `{ id, url, via, managed }`, or `null` while it isn't set
  or is outside the reach. `via` is one of `local`, `private`, `internet` or `pack`.
- `atelier.connections.all()` returns those that are set and usable.
- `atelier.connections.onChange(fn)` calls `fn` with all of them again when one changes: the person
  or the policy changed it, a name's place changed, or a pack's server started or stopped.
- `atelier.connections.setUp(id?)` opens the Connect sheet over the app and returns `{ set }` once
  the person sets it, closes the sheet, or after ten minutes. In a test it returns `{ set: false }`.
- The app uses `url` as its base, with `fetch`, `WebSocket`, `EventSource` or `atelier.fetch`.
- When an address changes to another origin, the app's pages load again, so their CSP names it.

### Review lines

- A connection adds a notice: *Connects to a server you choose: Orders server*.
- Once it is set, the pack's page shows the address and where it is (*On this computer*, *On your
  network*, *On the internet*, *Served by &lt;pack&gt;*).
- A change of address is the person's own choice, so it needs no review.

### Through other packs and tabs

A pack doesn't need a network of its own to work with outside data:
- **Through another pack's service** (`uses`). One pack reaches the network and serves the others,
  so the person can give a single pack the internet and keep every other one offline.
- **Through a tab.** A pack with `sites` reads the page in a tab (`atelier.page`): what the person
  sees in that tab reaches the pack, without the pack reaching the site itself.
- **A pack as the server** (above): a local backend that is itself a pack.

## Edit mode and notes

### Content fields

An app lists what a person may change without code:

```json
"apps": [{ "id": "main", "content": [
  { "id": "title", "name": "Title", "type": "text", "default": "Quiz night" },
  { "id": "accent", "name": "Colour", "type": "color", "default": "#e8573d" },
  { "id": "rounds", "name": "Rounds", "type": "number", "default": 3, "min": 1, "max": 10 },
  { "id": "hero", "name": "Picture", "type": "image", "default": "img/hero.png" },
  { "id": "questions", "name": "Questions", "type": "list", "default": ["…"] }
] }]
```

- **Types:** `text`, `longText`, `number` (with `min`, `max` and `step`), `switch`, `choice` (with
  `options`), `color` (`#rrggbb`), `image` (a picture in the app, or `""`), `link` (https, http,
  mailto, tel or a path in the app) and `list` (of text). Up to 40 fields an app; each has an `id`
  (lowercase, it names a CSS variable), a `name`, an optional `description` and a `default`.
- **Checked when it is installed:** ids are unique, a `choice` has its options, only a `number` has a
  range, and every default fits its field. An `image` default must be one of the app's files.
- **Atelier fills the page**, with nothing to import: an element with
  `data-atelier-content="title"` gets the field's text (an input its value, a link its address, an
  `img` its picture, a list its items as `li`, a `switch` shows or hides it). Colours, numbers and
  pictures become CSS variables on `<html>` (`--content-accent`), and switches and choices become
  attributes (`data-content-layout="grid"`). Elements added later are filled too.
- **Reading them:** `atelier.content.get(id)`, `.all()` and `.onChange(fn)`. A change reaches the
  open page where it is: the page doesn't reload.
- **Where values live:**
  - The author's defaults are in the manifest.
  - An installed app's values are the person's, kept per install outside the pack
    (`<packs>/content.json`). Pictures they pick are kept beside it and served inside the pack's own
    origin, at `__atelier/content/<app>/<file>`, as data that never runs. An update keeps them; a
    value the new version no longer accepts shows the author's again. Removing the pack removes
    them.
  - In the Studio, content is the draft's: an edit changes the default in its `atelier-pack.json`
    (a picked picture goes into the app's `content/` folder), and that edit is a change by You in
    its history. Its pages take it in place too.

### Edit mode

- **Where:** *Edit in the app* on a pack's page (Content) and in the Studio's Content section, and
  *Edit this app* on the app's right-click menu.
- **On the page:** the fields are outlined. Clicking text edits it in place: Enter keeps it (Ctrl or
  ⌘ + Enter for long text), Escape puts it back. Clicking a picture picks another one. Clicking a
  colour, list or choice opens the **Content sheet** at that field. While edit mode is on, the app
  hears none of your clicks, keys, pointer moves or wheel (a game's arrow keys don't move it; the page
  still scrolls, and a field of the app's that had focus lets go of it): the overlay is Atelier's (a
  closed layer the page can't reach), and it acts only on real clicks and keys.
- **Atelier's bar** sits under the app, where the app can't draw: what is being edited, **Content…**,
  **Edit** and **Notes** (a draft's, with AI on), and **Done**. It waits under a sheet of Atelier's own and hides
  while another tab is in front. Escape on the page ends edit mode too.
- **Anything that isn't content** says *This part is the app's code* and offers **Ask
  &lt;companion&gt;**. For a draft, the question goes to its Creator chat; for an installed pack, to a new
  Creator chat that starts its draft from the installed files. Either way, two pictures go with it:
  the whole app and the spot, and the element is described. A picture the page can't give (tried a
  few times) is left out, and the question still goes.
- **The Content sheet** lists every field with an editor for its type. Text saves when it is left;
  the rest saves at once. Changed fields are marked, and **Reset** (or **Reset all**) brings back the
  author's value.

### Notes

- **Leave notes** (a draft's, in the Studio, on the bar, or on the right-click menu; with AI off
  there are none, and turning AI off while notes are on goes back to editing):
  1. Click places on the running app; each gets a numbered pin.
  2. Type what should change, and press Enter.
  3. **Send to &lt;companion&gt;** sends one message to the draft's Creator chat. It lists the notes in
     order, each with the element it points at, plus a picture of the app with its pins and
     close-ups of the first three (any picture the page can't give is left out).
- A sent note shows *Sent*. When the companion's reply has changed the draft, it shows *Done*.
  **Clear sent** takes them away. Up to 30 open notes at a time.
- The Studio's **Content** section lists the notes with their state, and the draft's fields.

### Made for someone else

- **Share…** has *Include my content* once the person has changed any. The person's values go into
  the shared copy as its defaults, and their pictures into its files. The copy is then the person's
  own: it is signed with their key, or goes unsigned when it is someone else's pack.
- Whoever receives it can change those fields in edit mode, without code and without a companion.
