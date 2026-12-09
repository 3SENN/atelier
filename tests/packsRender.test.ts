/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// atelier.render's way out (docs/packs.md › Rendering pages): every connection
// goes through Atelier's own SOCKS5 proxy, which looks each name up as the
// connection opens, so a name that changes its answer can't reach this
// computer or the local network, whoever asks for it (the pack or the page).

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, connect, type AddressInfo, type Server, type Socket } from 'node:net'

const fake = vi.hoisted(() => {
  const state = {
    proxy: null as null | { proxyRules?: string; proxyBypassRules?: string },
    beforeRequest: null as null | ((details: { url: string }, callback: (r: { cancel: boolean }) => void) => void),
    resolveHost: vi.fn(),
    loadedAfterProxy: false,
    webrtc: '',
  }
  const ses = {
    setProxy: vi.fn(async (config: { proxyRules?: string; proxyBypassRules?: string }) => {
      state.proxy = config
    }),
    resolveHost: state.resolveHost,
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    setDevicePermissionHandler: vi.fn(),
    on: vi.fn(),
    setUserAgent: vi.fn(),
    getUserAgent: () => 'Mozilla/5.0 Chrome/140 Electron/45.5.0',
    clearStorageData: vi.fn(async () => undefined),
    webRequest: {
      onBeforeRequest: (_filter: unknown, listener: typeof state.beforeRequest) => {
        state.beforeRequest = listener
      },
    },
  }
  class BrowserWindow {
    destroyed = false
    url = ''
    webContents = {
      setAudioMuted: () => undefined,
      setWindowOpenHandler: () => undefined,
      setWebRTCIPHandlingPolicy: (policy: string) => {
        state.webrtc = policy
      },
      setUserAgent: () => undefined,
      on: (_event: string, fn: (e: unknown, url: string, code: number) => void) => fn(null, '', 200),
      getURL: () => this.url,
      getTitle: () => 'Shop',
      stop: () => undefined,
      executeJavaScriptInIsolatedWorld: async () => '<html><body>Shop</body></html>',
    }
    async loadURL(url: string): Promise<void> {
      state.loadedAfterProxy = state.proxy !== null
      this.url = url
    }
    isDestroyed(): boolean {
      return this.destroyed
    }
    destroy(): void {
      this.destroyed = true
    }
  }
  return { state, ses, BrowserWindow }
})

vi.mock('electron', () => ({
  BrowserWindow: fake.BrowserWindow,
  session: { fromPartition: () => fake.ses },
}))

import { PackRenderer, renderRequestAllowed } from '../src/main/packs/render'
import { SOCKS_REPLY, startPublicProxy, type PublicProxy } from '../src/main/packs/publicProxy'
import { PrivateAddressError } from '../src/main/packs/siteFetch'

const closers: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

/** One SOCKS5 CONNECT through the proxy: the reply code, and the socket for what follows. */
async function socks(port: number, target: { name?: string; ipv4?: number[] }, targetPort: number): Promise<{ code: number; socket: Socket }> {
  const socket = connect(port, '127.0.0.1')
  closers.push(() => void socket.destroy())
  await new Promise<void>((resolve) => socket.once('connect', () => resolve()))
  const read = (n: number): Promise<Buffer> =>
    new Promise((resolve, reject) => {
      let got = Buffer.alloc(0)
      const onData = (chunk: Buffer): void => {
        got = Buffer.concat([got, chunk])
        if (got.length >= n) {
          socket.off('data', onData)
          socket.pause()
          resolve(got)
        }
      }
      socket.on('data', onData)
      socket.resume()
      socket.once('error', reject)
    })
  socket.write(Buffer.from([5, 1, 0]))
  expect([...(await read(2))]).toEqual([5, 0])
  const portBytes = [targetPort >> 8, targetPort & 0xff]
  if (target.name) socket.write(Buffer.from([5, 1, 0, 3, target.name.length, ...Buffer.from(target.name), ...portBytes]))
  else socket.write(Buffer.from([5, 1, 0, 1, ...(target.ipv4 ?? []), ...portBytes]))
  const answer = await read(10)
  return { code: answer[1] ?? -1, socket }
}

async function echoServer(): Promise<number> {
  const server: Server = createServer((s) => s.pipe(s))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())))
  return (server.address() as AddressInfo).port
}

describe('atelier.render’s proxy', () => {
  it('refuses this computer and the local network, by address and by name', async () => {
    const refused: string[] = []
    const proxy = await startPublicProxy({ onRefused: (host) => refused.push(host) })
    closers.push(() => proxy.close())
    expect((await socks(proxy.port, { ipv4: [127, 0, 0, 1] }, 80)).code).toBe(SOCKS_REPLY.notAllowed)
    expect((await socks(proxy.port, { ipv4: [192, 168, 1, 1] }, 80)).code).toBe(SOCKS_REPLY.notAllowed)
    expect((await socks(proxy.port, { name: 'localhost' }, 80)).code).toBe(SOCKS_REPLY.notAllowed)
    expect(refused).toEqual(['127.0.0.1', '192.168.1.1', 'localhost'])
  })

  it('checks an address sent as a name like any address, and refuses numbers a lookup would turn into one', async () => {
    const refused: string[] = []
    const lookup = vi.fn()
    const proxy = await startPublicProxy({ lookup: lookup as never, onRefused: (host) => refused.push(host) })
    closers.push(() => proxy.close())
    for (const name of ['127.0.0.1', '192.168.1.1', '::1', '[::1]', '169.254.169.254', '::ffff:127.0.0.1', '2130706433', '0x7f.1', '127.1', 'router.local']) {
      expect((await socks(proxy.port, { name }, 80)).code, name).toBe(SOCKS_REPLY.notAllowed)
    }
    expect(refused).toEqual(['127.0.0.1', '192.168.1.1', '::1', '::1', '169.254.169.254', '::ffff:127.0.0.1', '2130706433', '0x7f.1', '127.1', 'router.local'])
    // None of them got as far as a lookup or a connection.
    expect(lookup).not.toHaveBeenCalled()
  })

  it('looks a name up on every connection, so one that turns private is refused then', async () => {
    const echo = await echoServer()
    // The first answer is "public" (here: the echo server), the next points at the router.
    const answers = ['public', 'private']
    const lookup = vi.fn((host: string, _options: unknown, callback: (err: NodeJS.ErrnoException | null, address: unknown, family?: number) => void) => {
      if (answers.shift() === 'public') return callback(null, [{ address: '127.0.0.1', family: 4 }])
      return callback(Object.assign(new PrivateAddressError(host), { code: 'EPRIVATE' }), '')
    })
    let proxy: PublicProxy | null = await startPublicProxy({ lookup: lookup as never })
    closers.push(() => proxy?.close())
    const first = await socks(proxy.port, { name: 'rebind.example.com' }, echo)
    expect(first.code).toBe(SOCKS_REPLY.ok)
    first.socket.write('hello')
    const back = await new Promise<string>((resolve) => {
      first.socket.once('data', (d) => resolve(d.toString()))
      first.socket.resume()
    })
    expect(back).toBe('hello')
    expect((await socks(proxy.port, { name: 'rebind.example.com' }, echo)).code).toBe(SOCKS_REPLY.notAllowed)
    expect(lookup).toHaveBeenCalledTimes(2)
    await proxy.close()
    proxy = null
  })
})

describe('atelier.render', () => {
  it('sends every connection through the proxy and keeps no yes or no of its own about a name', async () => {
    const renderer = new PackRenderer()
    closers.push(() => renderer.dispose())
    const out = await renderer.render('seo', 'https://shop.example.nl/', {})
    expect(out.html).toContain('Shop')
    expect(fake.state.proxy?.proxyRules).toMatch(/^socks5:\/\/127\.0\.0\.1:\d+$/)
    expect(fake.state.proxy?.proxyBypassRules).toBe('<-loopback>')
    expect(fake.state.loadedAfterProxy).toBe(true)
    expect(fake.state.webrtc).toBe('disable_non_proxied_udp')
    const answer = (url: string): boolean => {
      let cancel: boolean | null = null
      fake.state.beforeRequest?.({ url }, (r) => {
        cancel = r.cancel
      })
      return cancel === false
    }
    expect(answer('https://cdn.example.com/app.js')).toBe(true)
    expect(answer('http://127.0.0.1/')).toBe(false)
    expect(answer('http://router.local/')).toBe(false)
    expect(answer('file:///etc/passwd')).toBe(false)
    expect(fake.state.resolveHost).not.toHaveBeenCalled()
  })

  it('takes public web pages only', async () => {
    expect(renderRequestAllowed('https://shop.example.nl/')).toBe(true)
    expect(renderRequestAllowed('http://[::1]/')).toBe(false)
    expect(renderRequestAllowed('https://user:pw@shop.example.nl/')).toBe(false)
    await expect(new PackRenderer().render('seo', 'http://10.0.0.1/', {})).rejects.toThrow(/public web pages/)
  })
})
