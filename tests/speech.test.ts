/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { SpeechError, type HelperLine } from '../src/shared/speech'
import { HelperLink, LineSplitter, helperEnv, helperOnnxRuntime, speechHelperPath, type HelperProcess } from '../src/main/speech/helper'
import { createFakeSpeechHelper } from '../src/main/speech/fake'

// The helper process link (protocol v2): the version handshake, an
// outdated binary, crashes and the one immediate restart.

/** Stands in for atelier-speech: records commands and prints whatever the test says. */
class ScriptedHelper extends EventEmitter implements HelperProcess {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly commands: Record<string, unknown>[] = []
  killed = false

  constructor(private readonly onCommand: (cmd: Record<string, unknown>, self: ScriptedHelper) => void = () => {}) {
    super()
    this.stdin.setEncoding('utf8')
    this.stdin.on('data', (chunk: string) => {
      for (const line of chunk.split('\n').filter(Boolean)) {
        const cmd = JSON.parse(line) as Record<string, unknown>
        this.commands.push(cmd)
        this.onCommand(cmd, this)
      }
    })
  }

  say(...events: object[]): void {
    this.stdout.write(events.map((e) => `${JSON.stringify(e)}\n`).join(''))
  }

  crash(code = 1): void {
    this.emit('exit', code)
  }

  kill(): boolean {
    this.killed = true
    return true
  }
}

const tick = () => new Promise((resolve) => setImmediate(resolve))
const v2 = (cmd: Record<string, unknown>, self: ScriptedHelper): void => {
  if (cmd.cmd === 'hello') setImmediate(() => self.say({ type: 'ready', version: 2 }))
}

function link(onCommand = v2, options: { handshakeMs?: number } = {}) {
  const helpers: ScriptedHelper[] = []
  const l = new HelperLink({
    path: '/fake/atelier-speech',
    assumeExists: true,
    handshakeMs: options.handshakeMs ?? 200,
    retryAfterMs: 1_000,
    spawn: () => {
      const helper = new ScriptedHelper(onCommand)
      helpers.push(helper)
      return helper
    },
  })
  return { link: l, helpers }
}

describe('LineSplitter', () => {
  it('holds a partial line until its newline arrives', () => {
    const lines = new LineSplitter()
    expect(lines.push('{"a":1}\n{"b"')).toEqual(['{"a":1}'])
    expect(lines.push(':2}\n\n')).toEqual(['{"b":2}'])
  })
})

describe('speechHelperPath', () => {
  it('is macOS only and depends on packaging', () => {
    expect(speechHelperPath({ platform: 'linux', packaged: false, resourcesPath: '/r', appPath: '/a' })).toBeNull()
    expect(speechHelperPath({ platform: 'darwin', packaged: true, resourcesPath: '/r', appPath: '/a' })).toBe(join('/r', 'atelier-speech'))
    expect(speechHelperPath({ platform: 'darwin', packaged: false, resourcesPath: '/r', appPath: '/a' })).toBe(join('/a', 'native', 'speech', 'build', 'atelier-speech'))
  })
})

describe("the Windows helper's ONNX Runtime", () => {
  const dll = (dir: string, arch = 'x64') => join(dir, 'bin', 'napi-v6', 'win32', arch, 'onnxruntime.dll')

  it("is onnxruntime-node's, read from app.asar.unpacked when packaged", () => {
    const packaged = join('C:', 'Atelier', 'resources', 'app.asar', 'node_modules', 'onnxruntime-node')
    const unpacked = join('C:', 'Atelier', 'resources', 'app.asar.unpacked', 'node_modules', 'onnxruntime-node')
    const seen: string[] = []
    const exists = (p: string) => (seen.push(p), true)
    expect(helperOnnxRuntime('x64', () => join(packaged, 'package.json'), exists)).toBe(dll(unpacked))
    expect(helperOnnxRuntime('arm64', () => join(packaged, 'package.json'), exists)).toBe(dll(unpacked, 'arm64'))
    // In development: node_modules as it is.
    const dev = join('C:', 'repo', 'node_modules', 'onnxruntime-node')
    expect(helperOnnxRuntime('x64', () => join(dev, 'package.json'), exists)).toBe(dll(dev))
    // Never inside the archive, which the helper can't open.
    expect(seen.some((p) => p.includes(join('resources', 'app.asar', 'node_modules')))).toBe(false)
  })

  it('is null when the file or the package is missing', () => {
    expect(helperOnnxRuntime('x64', () => join('C:', 'r', 'package.json'), () => false)).toBeNull()
    expect(
      helperOnnxRuntime('x64', () => {
        throw new Error('Cannot find module')
      }),
    ).toBeNull()
  })

  it('reaches the helper through its environment on Windows only, never inherited', () => {
    const env = { PATH: 'p', ATELIER_ONNXRUNTIME: 'C:/elsewhere/onnxruntime.dll' }
    expect(helperEnv('darwin', env, () => 'x')).toBe(env)
    expect(helperEnv('win32', env, () => 'C:/ours.dll')).toEqual({ PATH: 'p', ATELIER_ONNXRUNTIME: 'C:/ours.dll' })
    expect(helperEnv('win32', env, () => null)).toEqual({ PATH: 'p' })
  })

  it('is no older than the one sherpa-onnx was built against (native/speech-win/NativeRuntime.cs)', () => {
    const shipped = (JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as { dependencies: Record<string, string> }).dependencies['onnxruntime-node'] ?? ''
    const version = /(\d+)\.(\d+)/.exec(shipped)
    const min = /MinOnnxRuntime = new\((\d+), (\d+)\)/.exec(readFileSync(join(__dirname, '..', 'native', 'speech-win', 'NativeRuntime.cs'), 'utf8'))
    expect(version, shipped).not.toBeNull()
    expect(min).not.toBeNull()
    const [major, minor] = [Number(version![1]), Number(version![2])]
    const [minMajor, minMinor] = [Number(min![1]), Number(min![2])]
    expect(major > minMajor || (major === minMajor && minor >= minMinor), `onnxruntime-node ${shipped} < ${minMajor}.${minMinor}`).toBe(true)
  })
})

describe('HelperLink', () => {
  it('is missing without a helper binary', async () => {
    const l = new HelperLink({ path: '/nonexistent/atelier-speech' })
    expect(l.state).toBe('missing')
    await expect(l.ensure()).rejects.toMatchObject({ code: 'helper-missing' })
    expect(new HelperLink({ path: null }).state).toBe('missing')
  })

  it('says hello first and is ready once a v2 helper answers', async () => {
    const { link: l, helpers } = link()
    await l.ensure()
    expect(l.state).toBe('ready')
    expect(helpers[0]?.commands[0]).toEqual({ cmd: 'hello' })
    // A second ensure reuses the running helper.
    await l.ensure()
    expect(helpers).toHaveLength(1)
  })

  it('reports an old helper as outdated and never uses it', async () => {
    // A v1 helper printed a bare `ready` at launch and knew no `hello`.
    const { link: l, helpers } = link((cmd, self) => {
      if (cmd.cmd === 'hello') setImmediate(() => self.say({ type: 'ready' }, { type: 'error', message: 'Unknown command hello.' }))
    })
    await expect(l.ensure()).rejects.toMatchObject({ code: 'helper-outdated' })
    expect(l.state).toBe('outdated')
    expect(helpers[0]?.killed).toBe(true)
    await expect(l.ensure()).rejects.toBeInstanceOf(SpeechError)
    expect(helpers).toHaveLength(1)
  })

  it('fails a helper that never answers, then waits before trying again', async () => {
    const { link: l, helpers } = link(() => {}, { handshakeMs: 30 })
    await expect(l.ensure()).rejects.toMatchObject({ code: 'helper-failed' })
    await expect(l.ensure()).rejects.toMatchObject({ code: 'helper-failed' })
    expect(helpers).toHaveLength(1)
  })

  it('answers requests with the matching line and ignores unknown lines', async () => {
    const { link: l } = link((cmd, self) => {
      v2(cmd, self)
      if (cmd.cmd === 'devices') setImmediate(() => self.say({ type: 'mystery' }, { type: 'devices', items: [{ id: 'a', name: 'Mic', builtIn: true, isDefault: true }] }))
    })
    const seen: HelperLine['type'][] = []
    l.on('line', (line) => seen.push(line.type))
    const reply = await l.request({ cmd: 'devices' }, (x): x is Extract<HelperLine, { type: 'devices' }> => x.type === 'devices', 200)
    expect(reply.items[0]?.name).toBe('Mic')
    expect(seen).toEqual(['ready', 'devices'])
  })

  it('restarts a crashed helper once, straight away', async () => {
    const { link: l, helpers } = link()
    await l.ensure()
    const exits: Array<number | null> = []
    l.on('exit', (code) => exits.push(code))
    helpers[0]?.crash(9)
    expect(exits).toEqual([9])
    await tick()
    await tick()
    expect(helpers).toHaveLength(2)
    expect(l.state).toBe('ready')
  })

  it('rejects pending requests when the helper exits', async () => {
    const { link: l, helpers } = link()
    await l.ensure()
    const pending = l.request({ cmd: 'locales' }, (x): x is Extract<HelperLine, { type: 'locales' }> => x.type === 'locales', 1_000)
    await tick()
    helpers[0]?.crash()
    await expect(pending).rejects.toMatchObject({ code: 'helper-failed' })
  })

  it('recycles an idle helper without counting it as a crash', async () => {
    const { link: l, helpers } = link()
    await l.ensure()
    l.recycle()
    expect(l.running).toBe(false)
    await tick()
    expect(helpers).toHaveLength(1)
    await l.ensure()
    expect(helpers).toHaveLength(2)
  })

  it('fails the open requests of a restarted helper at once, and counts them', async () => {
    const { link: l } = link()
    await l.ensure()
    expect(l.openRequests).toBe(0)
    const pending = l.request({ cmd: 'devices' }, (x): x is Extract<HelperLine, { type: 'devices' }> => x.type === 'devices', 5_000)
    await tick()
    expect(l.openRequests).toBe(1)
    l.recycle()
    await expect(pending).rejects.toMatchObject({ code: 'helper-failed', message: 'The speech helper restarted.' })
    expect(l.openRequests).toBe(0)
  })

  it('gives the first helper of a run longer to say hello, with its own message', async () => {
    let answer = false
    const late = (cmd: Record<string, unknown>, self: ScriptedHelper): void => {
      if (cmd.cmd === 'hello' && answer) setTimeout(() => self.say({ type: 'ready', version: 2 }), 60)
    }
    const helpers: ScriptedHelper[] = []
    const l = new HelperLink({
      path: '/fake/atelier-speech',
      assumeExists: true,
      handshakeMs: 30,
      firstHandshakeMs: 150,
      retryAfterMs: 0,
      spawn: () => {
        const h = new ScriptedHelper(late)
        helpers.push(h)
        return h
      },
    })
    // A first helper answering after 60 ms is in time (150 ms); a later one isn't (30 ms).
    answer = true
    await l.ensure()
    l.recycle()
    await expect(l.ensure()).rejects.toMatchObject({ code: 'helper-failed', message: "The speech helper didn't start in time." })
    expect(helpers).toHaveLength(2)
  })

  it('backs off a helper that keeps dying: at once, then after a wait; ensure waits for it', async () => {
    let clock = 0
    const helpers: ScriptedHelper[] = []
    const l = new HelperLink({
      path: '/fake/atelier-speech',
      assumeExists: true,
      handshakeMs: 200,
      retryAfterMs: 0,
      restartDelaysMs: [0, 60, 120],
      healthyAfterMs: 1_000,
      now: () => clock,
      spawn: () => {
        const h = new ScriptedHelper(v2)
        helpers.push(h)
        return h
      },
    })
    await l.ensure()
    // The first crash restarts at once.
    helpers.at(-1)?.crash()
    for (let i = 0; i < 5 && helpers.length < 2; i++) await tick()
    await l.ensure()
    expect(helpers).toHaveLength(2)
    // The second, soon after, waits: nothing is spawned straight away, and ensure() waits rather than failing.
    helpers.at(-1)?.crash()
    await tick()
    await tick()
    expect(helpers).toHaveLength(2)
    const at = Date.now()
    await l.ensure()
    expect(Date.now() - at).toBeGreaterThanOrEqual(45)
    expect(helpers).toHaveLength(3)
    // One that ran for its healthy stretch first restarts at once again.
    clock += 2_000
    helpers.at(-1)?.crash()
    for (let i = 0; i < 5 && helpers.length < 4; i++) await tick()
    expect(helpers).toHaveLength(4)
  })

  it('reports the exit of a helper it ended itself as retired, with the reason, never as a crash', async () => {
    const spawn = createFakeSpeechHelper()
    const l = new HelperLink({ path: 'fake', assumeExists: true, spawn, handshakeMs: 200 })
    const exits: unknown[] = []
    const retired: unknown[] = []
    l.on('exit', (code) => exits.push(code))
    l.on('retired', (code, reason) => retired.push(reason))
    await l.ensure()
    l.recycle()
    await l.ensure()
    l.dispose()
    await tick()
    expect(retired).toEqual(['restart', 'shutdown'])
    expect(exits).toEqual([])
    // A helper that never says hello is ended as well, and says why.
    const silent = createFakeSpeechHelper([{ on: 'hello', lines: [] }])
    const s = new HelperLink({ path: 'fake', assumeExists: true, spawn: silent, handshakeMs: 20 })
    const why: unknown[] = []
    s.on('retired', (_code, reason) => why.push(reason))
    await expect(s.ensure()).rejects.toMatchObject({ message: "The speech helper didn't start in time." })
    await tick()
    expect(why).toEqual(['no-answer'])
  })

  it('answers quietly once shut down: no restart, a clear error for anything that needs it', async () => {
    const spawn = createFakeSpeechHelper()
    const l = new HelperLink({ path: 'fake', assumeExists: true, spawn, handshakeMs: 200 })
    await l.ensure()
    l.dispose()
    expect(l.disposed).toBe(true)
    await expect(l.ensure()).rejects.toMatchObject({ code: 'helper-failed', message: 'The speech helper has shut down.' })
  })

  it('works over the scripted fake helper', async () => {
    const spawn = createFakeSpeechHelper()
    const l = new HelperLink({ path: 'fake', assumeExists: true, spawn })
    const reply = await l.request({ cmd: 'permissions' }, (x): x is Extract<HelperLine, { type: 'permissions' }> => x.type === 'permissions', 500)
    expect(reply).toMatchObject({ microphone: 'granted', speech: 'granted', screen: 'granted' })
    l.dispose()
  })
})
