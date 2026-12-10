/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// electron-builder's beforePack hook. Runs for each platform and arch before
// that build's files are collected, for `npm run package` and release.mjs alike.
//
// It puts the oxc-transform binding for the platform and arch being packed in
// node_modules (oxcBinding.mjs), since npm installed only this machine's. A
// binding that can't be fetched stops the build, rather than ship one that
// quietly compiles React apps the slow way.

import { archName, ensureOxcBindings } from './oxcBinding.mjs'

export default async function beforePack(context) {
  const platform = context.electronPlatformName
  const arch = archName(context.arch)
  try {
    ensureOxcBindings({ platform, arch, repo: context.packager.projectDir, log: (m) => console.log(`  • Atelier: ${m}`) })
  } catch (err) {
    throw new Error(`the oxc-transform binding for ${platform}-${arch}: ${err instanceof Error ? err.message : String(err)} (scripts/release/oxcBinding.mjs; npm needs the network the first time)`)
  }
}
