# Building on Atelier

Atelier is a browser, and it is also a platform. Its companion works in real tabs, its kit lets anyone build apps and
games that run inside it, and everything people make can travel to others as a pack. The code is open, so the platform
belongs to everyone who builds on it.

## The vision

**Personal AI should belong to people, not to platforms.** Atelier puts an AI companion in a browser you own: the code is
open, your data stays on your computer, and you choose the model it runs on.

**A platform gets stronger with everyone who builds on it.** Every pack, app, companion and connector someone makes
makes Atelier more useful for everyone else, and every contribution to the core makes the base better for all of them.
Together we can build something no single company can: a browser and an AI platform that belongs to the people who use
it and build on it.

**Open standards, no lock-in.** Atelier speaks the web, runs Chrome Web Store extensions and connects to any
[MCP](https://modelcontextprotocol.io) server. What you build for Atelier builds on standards you already know.

## What you can build

| | What it is | Start here |
|---|---|---|
| **Packs** | Skills, routines, site tweaks, themes, panels, commands and page menu items, shared as one signed file | [packs.md](packs.md) |
| **Apps and games** | Apps the companion builds with you in React, TypeScript and Tailwind, or you build by hand, in a project folder or with the Atelier kit; they run sandboxed inside Atelier, and companions can appear in their scenes | [apps.md](apps.md) |
| **Companions** | Characters with their own look, personality, skills and routines; a character you make can be your brand's mascot inside Atelier | [companion-system.md](companion-system.md), [ART-LICENSE.md](../ART-LICENSE.md) |
| **Connectors** | Any MCP server becomes a tool the companion can use, with your approval | [architecture.md](architecture.md) |
| **The browser itself** | New model providers, platforms, languages, accessibility and features in the open-source core | [CONTRIBUTING.md](../CONTRIBUTING.md) |

## For creators and organisations

- **Earn from what you make.** Packs, apps and companions for Atelier may be sold, including ones that use Atelier's companion
  art (see [ART-LICENSE.md](../ART-LICENSE.md)).
- **Bring your brand into Atelier.** A pack, app or world can carry your own character as its mascot, inside Atelier.
- **Run it in your organisation.** An organisation's policy can force-install, allow or block packs and hand them
  managed values and sign-in.

## The principles we build on

- **The person stays in control.** The companion asks before anything that matters, and it is never allowed to enter
  passwords or card details.
- **Private by design.** Atelier keeps your data on your computer and has no analytics; see [PRIVACY.md](../PRIVACY.md).
- **Safe to share.** Packs are signed, reviewed before every install and sandboxed.
- **Open by default.** The code is [MPL-2.0](../LICENSE), and Atelier builds on open standards.

## Make it feel like part of Atelier

A pack runs sandboxed, but it doesn't have to feel like a visitor. Every pack page follows the person's accent and
light or dark mode by itself; link the kit's `ui.css` and it looks like the browser. Declare `openWith` and your app
appears as Open with on downloads, in the file viewer and on pictures in a page, and gets the files through
`atelier.files.onOpen`. Offer a service to the companion and the person can ask for your tool in words. The kit
carries the heavy libraries (React and Radix, charts, tables, forms, icons, fonts, three.js, ZIP, PDF), so your
pack stays small. A React app that imports Tailwind gets Atelier's theme by itself. A brand of your own is one block
of CSS that colours the controls and the first chart series too, and `<html data-density="comfortable">` gives an
app for clients bigger type and more room. The design direction (two modes, a centrepiece, layouts by kind, sample
data first and every state) and the brand block are in [apps.md](apps.md#atelier-ui). Links out are real links,
`<a href="…" target="_blank">` (or `atelier.open(url)`), opening a new tab from a click: to hosts in your `network`
permission or a connection, or to any public website with `"links": "any"` in `permissions`
([apps.md](apps.md#links-out)). The checklist is in
[packs.md](packs.md#feel-native), and Atelier's own packs ([`packs/`](../packs/), in the community index)
are working examples to read and remix.

## Build in a project folder

Developer mode for people who want their own editor, git and toolchain. Turn on *Project folders* in Settings ›
Model and key (it needs your Claude subscription, and is off by default), then New app › *Build in a project
folder*. Atelier makes the folder (`~/Atelier Projects/<name>` unless you pick another; it never writes over a file
that's there, and a folder that already has an `atelier-pack.json` opens as it is) from one of two templates:

- **Atelier React.** The `react` build: TypeScript, JSX and Tailwind that Atelier compiles as it serves the app, so
  there is no npm, no bundler and no dev server. It carries the starters' components (`src/components/ui`, on Radix)
  and a `CLAUDE.md` with what Claude Code needs: how Atelier runs the app, the design direction, how to see the app
  (`test_pack`) and what not to do.
- **Vite project.** A normal npm project whose `package.json` pins the same majors the kit has (React 19,
  Tailwind 4 with `@tailwindcss/vite`, radix-ui, lucide-react, sonner, recharts 3, TanStack Table 8 and the rest),
  with `base: './'` and a copy of Atelier's Tailwind theme, so the bundled build looks like the React one. You or
  Claude Code run `npm install` and `npm run build -- --watch`; Atelier never runs npm, and the app runs from `dist/`.

A Creator chat on Claude Code then works in the folder: its file tools reach only that folder, and its shell (if it has
one) runs in Claude Code's sandbox, writing only there and reaching only the npm registry. On Windows, where that
sandbox isn't available, the shell is off unless you turn it on, and then runs without one. Atelier runs a copy of the folder as a draft beside the chat and takes in a saved file a moment
later: a React app's component change goes in without a reload, keeping what's on screen; anything else reloads. In the Studio, *Pack it…* turns the folder into a pack to install or share, and *Show folder* opens it.
An app you started in the Studio moves into a folder with ⋯ › *Continue in a project folder…*, and its chat goes on
there ([studio.md](studio.md) › Project drafts). When a chat's launch changes (Creator mode, a folder linked, the
project settings), its next message restarts Claude Code, and a resumed conversation runs with the current
instructions, not those it started with (`--system-prompt-snapshot off` when they differ).

## Start building

1. **Make something today:** ask your companion to build a skill, a routine or a small app with you, then share it as a
   pack ([packs.md](packs.md) › Sharing). To build by hand, start with a project folder (above) or the kit in
   [apps.md](apps.md#the-kit).
2. **Learn the core:** read [architecture.md](architecture.md) and the specs in [design/](design/).
3. **Contribute:** pick a [good first issue](https://github.com/3SENN/atelier/labels/good%20first%20issue) and read
   [CONTRIBUTING.md](../CONTRIBUTING.md).
4. **Join the community:** [Discord](https://discord.gg/sKUTVCYAZY) and
   [GitHub Discussions](https://github.com/3SENN/atelier/discussions).
