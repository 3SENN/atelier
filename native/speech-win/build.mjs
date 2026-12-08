/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Builds native/speech-win/build/atelier-speech.exe, Atelier's Windows speech
// helper: .NET 8, self-contained, single file. scripts/build-speech-helper.mjs
// calls this on Windows; it needs the .NET 8 SDK, so it runs in CI
// (windows-latest), never on the Mac.
//
//   node scripts/build-speech-helper.mjs              both architectures (packaging)
//   node scripts/build-speech-helper.mjs --arch=arm64 or x64, one, for a quicker check
//
// Each architecture publishes into build/win-<arch>/, which electron-builder
// packages into that architecture's installer (atelier-speech.exe and
// sherpa-onnx-c-api.dll; the folder's onnxruntime.dll stays behind, since
// Atelier hands the helper its own, onnxruntime-node's: NativeRuntime.cs).
// This machine's architecture, or the one asked for, is also copied to
// build/, the path Atelier runs in development.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const project = join(root, 'AtelierSpeech.csproj')
const out = join(root, 'build')
const ARCHES = ['x64', 'arm64']
/** Native libraries that ship beside the helper (electron-builder.yml copies the same). */
export const HELPER_LIBRARIES = ['sherpa-onnx-c-api.dll']

/** The architectures to build: the one asked for (--arch or ATELIER_SPEECH_ARCH), else both. */
function parseArches(argv) {
  let value = process.env.ATELIER_SPEECH_ARCH || null
  for (const arg of argv) {
    if (arg.startsWith('--arch=')) value = arg.slice('--arch='.length)
    else throw new Error(`atelier-speech.exe: unknown argument ${arg}`)
  }
  if (value === null) return ARCHES
  if (!ARCHES.includes(value)) throw new Error(`atelier-speech.exe: --arch must be x64 or arm64 (got ${value})`)
  return [value]
}

function dotnet(args) {
  return execFileSync('dotnet', args, { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' })
}

export function buildWindowsHelper(argv = []) {
  const arches = parseArches(argv)
  let version
  try {
    version = dotnet(['--version']).trim()
  } catch {
    throw new Error('atelier-speech.exe: the .NET 8 SDK is not installed (https://dot.net). The helper is built in CI on Windows.')
  }
  if (Number.parseInt(version, 10) < 8) throw new Error(`atelier-speech.exe: needs the .NET 8 SDK or newer (found ${version}).`)

  for (const arch of arches) publish(arch)
  // Development runs build/atelier-speech.exe: this machine's architecture when it was built.
  const arch = arches.includes(process.arch) ? process.arch : arches[0]
  // All of them or none: the exe and its libraries must be the same architecture's.
  const files = ['atelier-speech.exe', ...HELPER_LIBRARIES]
  for (const file of files) copyFileSync(join(out, `win-${arch}`, file), join(out, file))
  const dest = join(out, 'atelier-speech.exe')
  console.log(`atelier-speech.exe: built ${arches.map((a) => `build/win-${a}/`).join(' and ')}; ${dest} is win-${arch} (.NET ${version})`)
  return dest
}

/** dotnet publish for one architecture into build/win-<arch>/, checked. */
function publish(arch) {
  // A fresh folder each time: publishing into one an earlier publish (of either architecture) left can
  // clean the native libraries out of it.
  const target = join(out, `win-${arch}`)
  rmSync(target, { recursive: true, force: true })
  mkdirSync(target, { recursive: true })
  execFileSync(
    'dotnet',
    ['publish', project, '-c', 'Release', '-r', `win-${arch}`, '--self-contained', 'true', '-p:PublishSingleFile=true', '-o', target, '--nologo'],
    { cwd: root, stdio: 'inherit' },
  )
  for (const file of ['atelier-speech.exe', ...HELPER_LIBRARIES]) {
    if (!existsSync(join(target, file))) throw new Error(`atelier-speech.exe: dotnet publish wrote no ${join(target, file)}`)
  }
}
