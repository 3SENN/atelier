/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// PV-15: fingerprinting protection, as Brave's standard mode ("farbling").
// Runs in the page's own world before any page script (privacy.ts installs
// it with the seed main gives for this site in this session, PAGE.config):
// - canvas readback (toDataURL, toBlob, getImageData, OffscreenCanvas'
//   convertToBlob) and WebGL readPixels: the low bit of one colour channel
//   flips on about one pixel in 128, chosen by the pixel's place on the
//   canvas, so a region reads the same every time and on every path, yet
//   differently per site and per session. Reads under 256 pixels are left
//   exact (a game's hit test, a 3D picker reading one pixel), as are canvases
//   over 8 million pixels (an image editor's export);
// - audio: AudioBuffer samples (getChannelData, copyFromChannel) move by a
//   fraction of a bit, and AnalyserNode frequency data by 0.0001 dB;
// - navigator.hardwareConcurrency: between 4 (or fewer, on a smaller machine)
//   and the real count; navigator.deviceMemory: 2, 4 or 8, never more than real;
// - the Battery API always reads charging and full; navigator.connection is
//   gone (Brave removes the Network Information API).
// Every wrapper reads as native code: wrappers are registered with the chrome
// surface's toString registry (chromeSurfaceWorld.ts), or with an identical one
// this sets up when it runs first. Same-origin about:blank iframes, which
// fingerprinting scripts make to reach untouched prototypes, get the same
// protection when a page first reaches into them. Workers aren't covered.
// The function is serialized into the page: it uses nothing from outside.

export function farble(seed: number): void {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  type Bag = Record<string | symbol, any>
  const top = window as unknown as Bag
  const { apply } = Reflect
  const getOwn = Object.getOwnPropertyDescriptor
  const define = Object.defineProperty
  // Taken now: the wrappers run later, when a page may have replaced these.
  const imul = Math.imul
  const floor = Math.floor
  const trunc = Math.trunc
  const minOf = Math.min
  const maxOf = Math.max
  const toNumber = Number
  const finite = Number.isFinite
  const ProxyCtor = Proxy
  const WeakMapCtor = WeakMap
  const WeakSetCtor = WeakSet
  const channel = Symbol.for('v8.function.source')
  const STRIDE = 128
  const MIN_READ = 256
  const MAX_PIXELS = 8_000_000

  // ---- deterministic noise for this site and session ----
  const mix = (n: number): number => {
    let h = (seed ^ imul(n | 0, 0x9e3779b1)) >>> 0
    h = imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0
    h = imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0
    return (h ^ (h >>> 16)) >>> 0
  }

  /** Flips the low bit of one channel on about one pixel in STRIDE of a canvas rectangle, by each pixel's place on the canvas. */
  const farbleRect = (data: Uint8Array | Uint8ClampedArray, sx: number, sy: number, sw: number, sh: number): void => {
    if (sw * sh < MIN_READ || sw * sh > MAX_PIXELS || data.length < sw * sh * 4) return
    const first = floor(sx / STRIDE)
    const last = floor((sx + sw - 1) / STRIDE)
    for (let row = 0; row < sh; row++) {
      const y = sy + row
      for (let k = first; k <= last; k++) {
        const h = mix(imul(y, 131071) + k)
        const x = k * STRIDE + (h % STRIDE)
        if (x < sx || x >= sx + sw) continue
        const at = (row * sw + (x - sx)) * 4
        if (data[at + 3] === 0) continue
        const c = at + ((h >>> 7) % 3)
        data[c] = (data[c] ?? 0) ^ 1
      }
    }
  }

  const farbleSamples = (data: Float32Array, start: number): void => {
    for (let k = floor(start / 100); k * 100 < start + data.length; k++) {
      const h = mix(k ^ 0x5bd1e995)
      const i = k * 100 + (h % 100) - start
      if (i < 0 || i >= data.length) continue
      const v = data[i] ?? 0
      data[i] = v * (h & 1 ? 1 + 1e-7 : 1 - 1e-7)
    }
  }

  const done = new WeakSetCtor<object>()

  const install = (W: Bag, inherited: WeakMap<object, string> | null): WeakMap<object, string> | null => {
    if (done.has(W)) return inherited
    done.add(W)
    const FunctionProto = W.Function?.prototype as Bag | undefined
    if (!FunctionProto) return inherited

    // ---- native-looking wrappers: the chrome surface's registry, or one of our own with its protocol ----
    let natives: WeakMap<object, string> | null = null
    try {
      const found = apply(FunctionProto.toString, channel, []) as unknown as Bag | undefined
      if (found && typeof found === 'object' && found.natives) natives = found.natives as WeakMap<object, string>
    } catch {
      natives = null
    }
    if (!natives) {
      const map: WeakMap<object, string> = inherited ?? new WeakMapCtor<object, string>()
      natives = map
      const desc = getOwn(FunctionProto, 'toString')
      const nativeToString = desc?.value as ((this: unknown) => string) | undefined
      if (desc && typeof nativeToString === 'function' && desc.configurable) {
        const state = { natives: map }
        const toString = new ProxyCtor(nativeToString, {
          apply(original, self, args) {
            if (self === channel) return state
            const text = map.get(self as object)
            return text !== undefined ? text : apply(original, self, args)
          },
        })
        map.set(toString, 'function toString() { [native code] }')
        define(FunctionProto, 'toString', { ...desc, value: toString })
      }
    }
    const registry = natives
    const register = (proxy: object, original: object): void => {
      try {
        registry.set(proxy, apply(FunctionProto.toString, original, []) as string)
      } catch {
        // Left unregistered: still works, reads as a proxy.
      }
    }
    const wrapMethod = (proto: Bag | undefined, key: string, make: (original: (...a: any[]) => any, self: any, args: any[]) => unknown): void => {
      const desc = proto && getOwn(proto, key)
      if (!desc || typeof desc.value !== 'function' || !desc.configurable) return
      const original = desc.value as (...a: any[]) => any
      const proxy = new ProxyCtor(original, { apply: (target, self, args) => make(target, self, args) })
      register(proxy, original)
      define(proto, key, { ...desc, value: proxy })
    }
    const wrapGetter = (proto: Bag | undefined, key: string, make: (value: any, self: any) => unknown): void => {
      const desc = proto && getOwn(proto, key)
      if (!desc || typeof desc.get !== 'function' || !desc.configurable) return
      const original = desc.get
      const proxy = new ProxyCtor(original, { apply: (target, self, args) => make(apply(target, self, args), self) })
      register(proxy, original)
      define(proto, key, { ...desc, get: proxy })
    }

    // ---- canvas ----
    const Ctx2D = W.CanvasRenderingContext2D?.prototype as Bag | undefined
    const getImageData = Ctx2D?.getImageData as ((...a: any[]) => any) | undefined
    const putImageData = Ctx2D?.putImageData as ((...a: any[]) => any) | undefined
    const drawImage = Ctx2D?.drawImage as ((...a: any[]) => any) | undefined
    const CanvasProto = W.HTMLCanvasElement?.prototype as Bag | undefined
    const getContext = CanvasProto?.getContext as ((...a: any[]) => any) | undefined
    const createElement = W.Document?.prototype?.createElement as ((...a: any[]) => any) | undefined
    const doc = W.document as Bag | undefined
    const OffscreenCtor = W.OffscreenCanvas as (new (w: number, h: number) => Bag) | undefined

    /** A farbled copy of a canvas to export from, or null to export the canvas itself (too small, too big, tainted). */
    const farbledCopy = (canvas: Bag, offscreen: boolean): Bag | null => {
      const w = canvas.width as number
      const h = canvas.height as number
      if (!getImageData || !putImageData || !drawImage || w * h < MIN_READ || w * h > MAX_PIXELS) return null
      try {
        let copy: Bag
        let ctx: Bag | null
        if (offscreen && OffscreenCtor) {
          copy = new OffscreenCtor(w, h)
          ctx = apply(W.OffscreenCanvas.prototype.getContext, copy, ['2d']) as Bag | null
        } else {
          if (!createElement || !doc || !getContext) return null
          copy = apply(createElement, doc, ['canvas']) as Bag
          copy.width = w
          copy.height = h
          ctx = apply(getContext, copy, ['2d']) as Bag | null
        }
        if (!ctx) return null
        apply(drawImage, ctx, [canvas, 0, 0])
        const image = apply(getImageData, ctx, [0, 0, w, h]) as { data: Uint8ClampedArray }
        farbleRect(image.data, 0, 0, w, h)
        apply(putImageData, ctx, [image, 0, 0])
        return copy
      } catch {
        return null
      }
    }

    wrapMethod(Ctx2D, 'getImageData', (original, self, args) => {
      const image = apply(original, self, args) as { data: Uint8ClampedArray; width: number; height: number }
      try {
        let x = trunc(toNumber(args[0]) || 0)
        let y = trunc(toNumber(args[1]) || 0)
        const w = toNumber(args[2]) || 0
        const h = toNumber(args[3]) || 0
        if (w < 0) x += trunc(w)
        if (h < 0) y += trunc(h)
        farbleRect(image.data, x, y, image.width, image.height)
      } catch {
        // The exact pixels then.
      }
      return image
    })
    wrapMethod(CanvasProto, 'toDataURL', (original, self, args) => apply(original, farbledCopy(self as Bag, false) ?? self, args))
    wrapMethod(CanvasProto, 'toBlob', (original, self, args) => apply(original, farbledCopy(self as Bag, false) ?? self, args))
    wrapMethod(W.OffscreenCanvas?.prototype as Bag | undefined, 'convertToBlob', (original, self, args) => apply(original, farbledCopy(self as Bag, true) ?? self, args))

    // ---- WebGL ----
    for (const name of ['WebGLRenderingContext', 'WebGL2RenderingContext']) {
      wrapMethod(W[name]?.prototype as Bag | undefined, 'readPixels', (original, self, args) => {
        const result = apply(original, self, args)
        try {
          const pixels = args[6] as unknown
          const RGBA = 0x1908
          const UNSIGNED_BYTE = 0x1401
          // Only plain RGBA bytes into an array: never a pixel-pack buffer or an offset into one.
          if (args.length <= 7 && pixels instanceof W.Uint8Array && args[4] === RGBA && args[5] === UNSIGNED_BYTE) {
            farbleRect(pixels as Uint8Array, trunc(toNumber(args[0])), trunc(toNumber(args[1])), toNumber(args[2]), toNumber(args[3]))
          }
        } catch {
          // Exact pixels then.
        }
        return result
      })
    }

    // ---- audio ----
    const touched = new WeakSetCtor<object>()
    const AudioBufferProto = W.AudioBuffer?.prototype as Bag | undefined
    wrapMethod(AudioBufferProto, 'getChannelData', (original, self, args) => {
      const data = apply(original, self, args) as Float32Array
      if (data && !touched.has(data)) {
        touched.add(data)
        farbleSamples(data, 0)
      }
      return data
    })
    wrapMethod(AudioBufferProto, 'copyFromChannel', (original, self, args) => {
      const result = apply(original, self, args)
      try {
        const dest = args[0] as Float32Array
        if (dest instanceof W.Float32Array) farbleSamples(dest, maxOf(0, trunc(toNumber(args[2]) || 0)))
      } catch {
        // Exact samples then.
      }
      return result
    })
    wrapMethod(W.AnalyserNode?.prototype as Bag | undefined, 'getFloatFrequencyData', (original, self, args) => {
      const result = apply(original, self, args)
      try {
        const array = args[0] as Float32Array
        for (let i = 0; i < array.length; i += 8) {
          const h = mix(i ^ 0x27d4eb2f)
          const j = i + (h % 8)
          if (j < array.length && finite(array[j])) array[j] = (array[j] ?? 0) + (h & 1 ? 1e-4 : -1e-4)
        }
      } catch {
        // Exact data then.
      }
      return result
    })

    // ---- device details ----
    const NavigatorProto = W.Navigator?.prototype as Bag | undefined
    wrapGetter(NavigatorProto, 'hardwareConcurrency', (real: number) => {
      if (typeof real !== 'number' || real <= 2) return real
      const low = minOf(4, real)
      return low + (seed % (real - low + 1))
    })
    wrapGetter(NavigatorProto, 'deviceMemory', (real: number) => {
      if (typeof real !== 'number') return real
      // 2, 4 or 8, never more than the computer has.
      const count = real >= 8 ? 3 : real >= 4 ? 2 : real >= 2 ? 1 : 0
      return count === 0 ? real : 2 ** (1 + (seed % count))
    })
    const BatteryProto = W.BatteryManager?.prototype as Bag | undefined
    wrapGetter(BatteryProto, 'charging', () => true)
    wrapGetter(BatteryProto, 'level', () => 1)
    wrapGetter(BatteryProto, 'chargingTime', () => 0)
    wrapGetter(BatteryProto, 'dischargingTime', () => Infinity)
    try {
      if (NavigatorProto && getOwn(NavigatorProto, 'connection')?.configurable) delete NavigatorProto.connection
    } catch {
      // Stays.
    }

    // ---- same-origin about:blank iframes, reached from this page ----
    const IFrameProto = W.HTMLIFrameElement?.prototype as Bag | undefined
    const contentWindow = IFrameProto ? getOwn(IFrameProto, 'contentWindow')?.get : undefined
    const protect = (frame: unknown): void => {
      try {
        const child = contentWindow ? (apply(contentWindow, frame, []) as Bag | null) : null
        // Only a child this page can reach (same origin); a cross-origin frame runs its own preload.
        if (child && child !== W && !done.has(child) && child.Function) install(child, registry)
      } catch {
        // A frame this page can't reach.
      }
    }
    wrapGetter(IFrameProto, 'contentWindow', (value: unknown, self: unknown) => {
      protect(self)
      return value
    })
    wrapGetter(IFrameProto, 'contentDocument', (value: unknown, self: unknown) => {
      protect(self)
      return value
    })
    return registry
  }

  try {
    install(top, null)
  } catch {
    // The page keeps the browser's own values.
  }
}
