/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { HELPER_ERROR_CODES } from '../src/shared/speech'
import { parseHelperLine } from '../src/main/speech/protocol'

// The macOS speech helper (native/speech, Swift) against the protocol main
// speaks: its error codes and `ready` features, the time limits it keeps
// inside Atelier's, the lines it sends when a session ends early or the
// microphone drops out, and (when it is built from these sources) a live
// handshake that never opens the microphone.

const root = join(__dirname, '..', 'native', 'speech')
const swift = (name: string): string => readFileSync(join(root, name), 'utf8')

/** A `let name: Double = value` constant in the helper's sources. */
function seconds(file: string, name: string): number {
  const value = new RegExp(`let ${name}: Double = ([0-9_.]+)`).exec(swift(file))?.[1]
  if (value === undefined) throw new Error(`${name} is missing from ${file}`)
  return Number(value.replace(/_/g, ''))
}

describe('the helper’s protocol', () => {
  it('only sends error codes main knows, recognizer-unavailable among them', () => {
    const codes = [...swift('Protocol.swift').matchAll(/case \w+ = "([a-z-]+)"/g)].map((m) => m[1])
    expect(codes).toContain('recognizer-unavailable')
    expect(codes).toContain('locale-unsupported')
    for (const code of codes) expect(HELPER_ERROR_CODES).toContain(code)
  })

  it('lists cancel in ready’s features and handles the command', () => {
    expect(swift('Protocol.swift')).toMatch(/let helperFeatures = \[[^\]]*"cancel"[^\]]*\]/)
    const session = swift('Session.swift')
    expect(session).toContain('"features": helperFeatures')
    expect(session).toMatch(/case "cancel":\s+cancel\(\)/)
  })

  it('keeps its waits inside the ones main gives it', () => {
    // A start has 15 s: the newer engine (its model wait included) gets 8, then the older one listens.
    const setup = seconds('Engine.swift', 'analyzerSetupSeconds')
    expect(setup).toBeLessThanOrEqual(8)
    expect(seconds('Engine.swift', 'modelWaitSeconds')).toBeLessThan(setup)
    // A stop's last results: the renderer waits 15 s and a new start 12 s for a session that is ending.
    expect(seconds('Analyzer.swift', 'analyzerFinishSeconds')).toBeLessThan(12)
    // The language list: main waits 10 s; a cold helper needs a few for the newer engine's languages.
    const locales = seconds('Models.swift', 'localesWaitSeconds')
    expect(locales).toBeGreaterThanOrEqual(6)
    expect(locales).toBeLessThan(10)
  })

  it('keeps the bilingual pair’s count under a lock', () => {
    const engine = swift('Engine.swift')
    expect(engine).toMatch(/final class Countdown[\s\S]*lock\.lock\(\)[\s\S]*left -= 1/)
    expect(engine).toMatch(/let both = Countdown\(2, done\)/)
  })

  it('builds a fresh capture to switch or restart the microphone', () => {
    const session = swift('Session.swift')
    // The old capture session is never started again: AVFoundation refuses its output a second time.
    expect(session).not.toMatch(/mic\.start\(device:/)
    expect(session).toMatch(/guard let capture = try\? openMic\(device\)/)
    const capture = swift('Capture.swift')
    for (const note of ['runtimeErrorNotification', 'didStopRunningNotification', 'wasInterruptedNotification', 'wasDisconnectedNotification']) expect(capture).toContain(note)
  })

  it('sends lines main reads when a session is cancelled or loses its microphone', () => {
    const lines = [
      { type: 'ready', version: 2, features: ['cancel'] },
      { type: 'interrupted', session: 's1', source: 'mic' },
      { type: 'restored', session: 's1', source: 'mic' },
      { type: 'error', session: 's1', source: 'mic', code: 'device-missing', message: 'No microphone is connected.', fatal: true },
      { type: 'error', session: 's1', source: 'mic', code: 'recording-failed', message: 'The microphone stopped and could not be started again.', fatal: true },
      { type: 'error', session: 's1', code: 'recognizer-unavailable', message: 'Speech recognition for nl-NL can’t listen right now.', fatal: true },
      { type: 'stopped', session: 's1', durationMs: 0, audio: null },
      { type: 'error', code: 'invalid', message: 'Nothing is recording.', fatal: false },
    ]
    for (const line of lines) expect(parseHelperLine(JSON.stringify(line))).toEqual(line)
  })
})

/** The built helper, when it is newer than every source it is built from. */
function freshHelper(): string | null {
  if (process.platform !== 'darwin') return null
  const binary = join(root, 'build', 'atelier-speech')
  if (!existsSync(binary)) return null
  const built = statSync(binary).mtimeMs
  const sources = readdirSync(root).filter((name) => name.endsWith('.swift'))
  return sources.every((name) => statSync(join(root, name)).mtimeMs <= built) ? binary : null
}

/** Sends `commands`, closes stdin after `ms`, and returns every line it printed (the lid watcher's left out). */
function talk(binary: string, commands: object[], ms: number): Promise<Array<Record<string, unknown>>> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, [], { stdio: ['pipe', 'pipe', 'ignore'] })
    const lines: Array<Record<string, unknown>> = []
    let pending = ''
    child.stdout.on('data', (chunk: Buffer) => {
      pending += chunk.toString('utf8')
      for (let at = pending.indexOf('\n'); at >= 0; at = pending.indexOf('\n')) {
        const line = pending.slice(0, at)
        pending = pending.slice(at + 1)
        const parsed = JSON.parse(line) as Record<string, unknown>
        if (parsed.type !== 'lid') lines.push(parsed)
      }
    })
    child.on('error', reject)
    child.on('exit', () => resolve(lines))
    for (const command of commands) child.stdin.write(`${JSON.stringify(command)}\n`)
    setTimeout(() => child.stdin.end(), ms)
  })
}

const helper = freshHelper()

describe.skipIf(!helper)('the built helper (no microphone)', () => {
  it('says ready with cancel, and answers cancel and stop with nothing running like stop always did', async () => {
    const lines = await talk(helper as string, [{ cmd: 'hello' }, { cmd: 'cancel' }, { cmd: 'stop' }], 1_500)
    expect(lines[0]).toEqual({ type: 'ready', version: 2, features: ['cancel'] })
    const rest = lines.slice(1)
    expect(rest).toEqual([
      { type: 'error', code: 'invalid', message: 'Nothing is recording.', fatal: false },
      { type: 'error', code: 'invalid', message: 'Nothing is recording.', fatal: false },
    ])
    expect(rest.some((line) => line.type === 'stopped')).toBe(false)
  }, 10_000)
})
