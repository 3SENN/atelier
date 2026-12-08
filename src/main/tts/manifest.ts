/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The Atelier voice's downloads, one per language: every file with its size and SHA-256, from the atelier-voice
// project's MANIFEST.json (huggingface.co/3SENN/atelier-voice). The base is the version's tag, so these files never
// change under it; a new version is a new manifest here.

import type { TtsLanguage } from '@shared/tts'
import type { MiniManifest } from '../decisions/deviceMini'

const BASE = 'https://huggingface.co/3SENN/atelier-voice/resolve/v0.1/'

export const TTS_MANIFESTS: Record<TtsLanguage, MiniManifest> = {
  en: {
    version: 'v0.1',
    base: `${BASE}en/`,
    model: [
      { path: 'config.json', url: 'config.json', size: 1307, sha256: '75e866f83b6ea8f04a3577160496f3c05b7aef455627e4515d22bd88fb65beb1' },
      { path: 'decoder.onnx', url: 'decoder.onnx', size: 5549612, sha256: 'a74dd6ad914c44e888e82dc03670718922aa5676069b0d0ff349bb62cde6f620' },
      { path: 'flow_lm.onnx', url: 'flow_lm.onnx', size: 18881978, sha256: '8164e38db1dbf8ce147029e84b966151cc26f2c00242ed9e5b1915fdce695ca5' },
      { path: 'tokenizer.json', url: 'tokenizer.json', size: 245020, sha256: 'f498428e1eafee50492f7be13dc9bfafcfc12e508cd0eb1b01c92ecd5d8c6687' },
      { path: 'voice-alba.f16', url: 'voice-alba.f16', size: 2080768, sha256: '1e2c733c708d8168236c3aeafb9cc350bcd86dbcd28123f88eb25d7e113cd2fd' },
      { path: 'voice-fantine.f16', url: 'voice-fantine.f16', size: 2146304, sha256: 'a5919e8d1eae8f706dbbaec3e0d665108fcefa86fe8f3f64cec39b13adf718ad' },
      { path: 'voice-javert.f16', url: 'voice-javert.f16', size: 2048000, sha256: 'e6dc7711c91b48ce4804118f3b88c619642379cdc671a6a05d248aa4274fad9a' },
      { path: 'voice-marius.f16', url: 'voice-marius.f16', size: 2080768, sha256: 'fd8ae574fe23b3be1767f26f53b5db302cc41a8e6845c9c29c81192318b0f49d' },
    ],
    servers: {},
  },
  nl: {
    version: 'v0.1',
    base: `${BASE}nl/`,
    model: [
      { path: 'config.json', url: 'config.json', size: 1212, sha256: '28ab245bad1611265f0ce0de59717dba79e42e4f47cc59c6ad553c7748db5777' },
      { path: 'decoder.onnx', url: 'decoder.onnx', size: 20706285, sha256: '7df65d0ca42f904f069fb28a91930b169f330d159ff05c817c5fffb74ddf86b0' },
      { path: 'flow_lm.onnx', url: 'flow_lm.onnx', size: 102164531, sha256: 'b5d0526382068087f4ebcced304d686cd4d25bb30f8f6c716a3fc3aa54e6add4' },
      { path: 'tokenizer.json', url: 'tokenizer.json', size: 116500, sha256: '353662c936c04a23b2b922e96f6c54af92dbc8f3ce39efa7d72cd6e969158bd0' },
      { path: 'voice-alba.f16', url: 'voice-alba.f16', size: 3121152, sha256: '4679165014cdaf8b1027052ab99c6fd79445e438c725263003d9163d3f8fe7ed' },
      { path: 'voice-daan.f16', url: 'voice-daan.f16', size: 1941504, sha256: 'dc44dffb113795ba0de39b770936751558cd8077ab385f6e3ae90d5c18b0bd01' },
    ],
    servers: {},
  },
}

/** The files a usable language folder holds besides its voices (config.json lists those). */
export const TTS_FILES = ['config.json', 'decoder.onnx', 'flow_lm.onnx', 'tokenizer.json'] as const
