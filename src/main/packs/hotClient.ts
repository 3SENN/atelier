/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Hot updates for React apps (docs/studio.md › Hot updates). A Studio draft's
// pages, and a linked folder's, are served hot (sandbox.ts): React's
// development build and React Fast Refresh's runtime from the kit (the
// import map's hot entries, kit hot.json), this client as the first module
// script, and modules that register their components (compile.ts,
// hotModulePrefix). When a change settles, the Studio sends the page the
// modules that changed; the client imports each again and refreshes it in
// place, so what the app holds (a count, a form half filled) survives the edit.
// Anything it can't take in place reloads the page, as before.
import { PACK_RESERVED_DIR } from '@shared/packs'

/** Where a hot page loads the client from, in its own pack's origin. */
export const HOT_CLIENT_PATH = `${PACK_RESERVED_DIR}/hot.js`

/** The kit file that lists the import-map entries a hot page gets instead (scripts/kit/vendor.mjs). */
export const HOT_KIT_FILE = 'hot.json'

/** What a settled change sends a hot page: the modules to import again (pack paths). Its stylesheets are always fetched again. */
export interface HotUpdate {
  modules: string[]
}

/**
 * The client, as the page loads it. It defines the hook the modules' first
 * lines call (globalThis[Symbol.for("atelier.hot")]), and `update`, which
 * answers "refreshed" or "reload":
 *   - a module the page never ran is left alone (another page's, or unused);
 *   - each other one is imported again with a query that makes it new (the
 *     sandbox serves the path, whatever the query), and must register
 *     components again, export only components, and the same names as before;
 *   - the page's own stylesheets (Tailwind's is built from every file) swap
 *     their <link> for a new one, the old one going once the new one loads;
 *   - then React Fast Refresh renders the changed components in place.
 */
export function hotClientScript(): string {
  return `// ${HOT_CLIENT_PATH}: hot updates for a React app (src/main/packs/hotClient.ts).
import * as Refresh from "react-refresh/runtime";

Refresh.injectIntoGlobalHook(window);
const registered = new Map();
const current = new Map();
const href = (path) => new URL("/" + encodeURI(path), location.href).href;
const sameNames = (a, b) => {
  const x = Object.keys(a).sort();
  const y = Object.keys(b).sort();
  return x.length === y.length && x.every((name, i) => name === y[i]);
};
const own = (url) => url.protocol === location.protocol && url.host === location.host && !url.pathname.startsWith("/${PACK_RESERVED_DIR}/");

function swapStyles(stamp) {
  const links = [...document.querySelectorAll('link[rel~="stylesheet"][href]')].filter((link) => own(new URL(link.href, location.href)));
  return Promise.all(links.map((old) => new Promise((done) => {
    const url = new URL(old.href, location.href);
    url.searchParams.set("t", stamp);
    const next = old.cloneNode();
    next.href = url.href;
    next.onload = next.onerror = () => {
      old.remove();
      done();
    };
    old.after(next);
  })));
}

async function update(change) {
  try {
    const stamp = String(Date.now());
    const modules = (change && Array.isArray(change.modules) ? change.modules : []).filter((path) => typeof path === "string" && registered.has(path));
    const before = new Map();
    for (const path of modules) before.set(path, current.get(path) ?? (await import(href(path))));
    const counts = new Map(modules.map((path) => [path, registered.get(path)]));
    const next = await Promise.all(modules.map((path) => import(href(path) + "?t=" + stamp)));
    for (const [i, path] of modules.entries()) {
      const exports = next[i];
      const names = Object.keys(exports);
      const took = registered.get(path) > counts.get(path) && names.length > 0 && names.every((name) => Refresh.isLikelyComponentType(exports[name])) && sameNames(exports, before.get(path));
      if (!took) return "reload";
      current.set(path, exports);
    }
    await swapStyles(stamp);
    if (modules.length > 0) Refresh.performReactRefresh();
    return Refresh.hasUnrecoverableErrors() ? "reload" : "refreshed";
  } catch (err) {
    console.warn("The hot update didn’t take, so the page reloads:", err);
    return "reload";
  }
}

globalThis[Symbol.for("atelier.hot")] = {
  register(type, id) {
    Refresh.register(type, id);
    const path = id.slice(0, id.lastIndexOf(" "));
    registered.set(path, (registered.get(path) ?? 0) + 1);
  },
  signature: () => Refresh.createSignatureFunctionForTransform(),
  update,
};
`
}

/** The tag that loads the client: right after the import map, so React Fast Refresh hooks in before React DOM loads. */
export const hotClientTag = (): string => `<script type="module" src="/${HOT_CLIENT_PATH}"></script>`

/**
 * An import map (JSON text) with the hot entries in place of its own (React's
 * development build, which Fast Refresh needs, and its runtime); null when
 * either can't be read, so the page is served as it would be without hot updates.
 */
export function hotImportMap(map: string | null, hot: string | null): string | null {
  if (!map || !hot) return null
  try {
    const base = JSON.parse(map) as { imports?: Record<string, string> }
    const extra = JSON.parse(hot) as { imports?: Record<string, string> }
    if (!extra.imports || typeof extra.imports['react-refresh/runtime'] !== 'string') return null
    return JSON.stringify({ ...base, imports: { ...(base.imports ?? {}), ...extra.imports } })
  } catch {
    return null
  }
}

/** A page the Studio can send an update to (a tab's webContents). */
export interface HotPage {
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>
  isDestroyed(): boolean
}

/** How long a page may take to import the changed modules again before it is reloaded instead. */
export const HOT_UPDATE_MS = 5000

/** Sends a page a hot update; true when it took, false when the page should reload (no client, a module it can't take, an error, too slow). */
export async function hotUpdatePage(page: HotPage, change: HotUpdate, timeoutMs = HOT_UPDATE_MS): Promise<boolean> {
  if (page.isDestroyed()) return false
  const code = `(async () => { const hot = globalThis[Symbol.for("atelier.hot")]; return hot ? await hot.update(${JSON.stringify({ modules: change.modules })}) : "reload" })()`
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    const answer = await Promise.race([page.executeJavaScript(code), new Promise<'slow'>((done) => (timer = setTimeout(() => done('slow'), timeoutMs)))])
    return answer === 'refreshed'
  } catch {
    return false
  } finally {
    if (timer) clearTimeout(timer)
  }
}
