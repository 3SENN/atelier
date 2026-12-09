/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The one pack that comes with Atelier (docs/packs.md › What comes with
// Atelier): the switch for the built-in skills. It holds no files of its own;
// turning it off hides them. Everything else, Atelier's own packs included,
// comes from the community index (PK-20).
import { BRAND_NAME } from '@shared/branding'
import { BUILTIN_SKILLS_PACK_ID, PACK_FORMAT, PACK_MANIFEST_FILE, PACK_MANIFEST_NEW_VERSION, type PackManifest } from '@shared/packs'
import type { PackFiles } from './manifest'
import type { FirstPartyPack } from './store'

const manifest = (m: Omit<PackManifest, 'format' | 'manifestVersion'>): Buffer => Buffer.from(`${JSON.stringify({ format: PACK_FORMAT, manifestVersion: PACK_MANIFEST_NEW_VERSION, ...m }, null, 2)}\n`)

function builtinSkillsPack(): FirstPartyPack {
  const files: PackFiles = new Map([
    [
      PACK_MANIFEST_FILE,
      manifest({
        id: BUILTIN_SKILLS_PACK_ID,
        name: 'Built-in skills',
        version: '1.0.0',
        description: `The skills that come with ${BRAND_NAME}, such as /page-summary and /research-brief. Turn this off to hide them.`,
        author: { name: BRAND_NAME },
        contributes: {},
        permissions: { sites: [], network: [], pageScripts: false, notifications: false, model: false, clipboard: false },
      }),
    ],
  ])
  return { files, enabledByDefault: true }
}

export function firstPartyPacks(): FirstPartyPack[] {
  return [builtinSkillsPack()]
}
