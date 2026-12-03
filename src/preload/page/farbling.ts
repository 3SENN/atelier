/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// PV-15: fingerprinting protection, as Brave's standard mode ("farbling").
// Runs in the page's own world before any page script (privacy.ts installs
// it with the seed main gives for this site in this session, PAGE.config):
// - canvas readback (toDataURL, toBlob, getImageData, OffscreenCanvas'
//   convertToBlob and its getImageData) and WebGL readPixels: the low bit of
//   one colour channel flips on about one pixel in 128, chosen by the pixel's
//   place on the canvas, so every read of a pixel gives the same value (a
//   region, the whole canvas or one pixel at a time), yet differently per
//   site and per session. Canvases under 256 pixels or over 8 million (an
//   image editor's export) stay exact, and so does a one-pixel read from a
//   WebGL framebuffer object (a 3D picker finding the object under the mouse);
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
// protection the moment they are attached (by any DOM method, by HTML, or
// by the parser) and whenever a page reaches into one. Workers aren't covered.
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
  const arrayFrom = Array.from
  const STRIDE = 128
  /** Canvases this small or this large stay exact (see above); the size of the read itself never matters. */
  const MIN_CANVAS = 256
  const MAX_PIXELS = 8_000_000

  // ---- deterministic noise for this site and session ----
  const mix = (n: number): number => {
    let h = (seed ^ imul(n | 0, 0x9e3779b1)) >>> 0
    h = imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0
    h = imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0
    return (h ^ (h >>> 16)) >>> 0
  }

  /**
   * Flips the low bit of one channel on about one pixel in STRIDE of a
   * rectangle read from a canvas of `canvasPixels`, by each pixel's place on
   * the canvas, so reading it whole, in tiles or pixel by pixel gives the same.
   */
  const farbleRect = (data: Uint8Array | Uint8ClampedArray, sx: number, sy: number, sw: number, sh: number, canvasPixels: number): void => {
    if (canvasPixels < MIN_CANVAS || canvasPixels > MAX_PIXELS || sw <= 0 || sh <= 0 || sw * sh > MAX_PIXELS || data.length < sw * sh * 4) return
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
    // One protection per window, however many paths reach it (its own preload, its parent's): applied twice, the bit flips would cancel.
    const MARK = '\u0000atelier-farbled'
    if (registry.get(W) === MARK) return registry
    registry.set(W, MARK)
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
    type Fn = (...a: any[]) => any
    /** A 2D context class's own methods, taken before any wrapping: each works only on its own kind of context. */
    const methodsOf = (proto: Bag | undefined): { get: Fn; put: Fn; draw: Fn; canvas: Fn | undefined } | null =>
      proto && typeof proto.getImageData === 'function' && typeof proto.putImageData === 'function' && typeof proto.drawImage === 'function'
        ? { get: proto.getImageData as Fn, put: proto.putImageData as Fn, draw: proto.drawImage as Fn, canvas: getOwn(proto, 'canvas')?.get as Fn | undefined }
        : null
    const OffscreenCtx2D = W.OffscreenCanvasRenderingContext2D?.prototype as Bag | undefined
    const onscreen = methodsOf(Ctx2D)
    const offscreenMethods = methodsOf(OffscreenCtx2D)
    const CanvasProto = W.HTMLCanvasElement?.prototype as Bag | undefined
    const getContext = CanvasProto?.getContext as ((...a: any[]) => any) | undefined
    const createElement = W.Document?.prototype?.createElement as ((...a: any[]) => any) | undefined
    const doc = W.document as Bag | undefined
    const OffscreenCtor = W.OffscreenCanvas as (new (w: number, h: number) => Bag) | undefined

    const offscreenGetContext = W.OffscreenCanvas?.prototype?.getContext as Fn | undefined

    /** A farbled copy of a canvas to export from, or null to export the canvas itself (too small, too big, tainted). */
    const farbledCopy = (canvas: Bag, offscreen: boolean): Bag | null => {
      const w = canvas.width as number
      const h = canvas.height as number
      // The copy is the same kind of canvas, drawn with its own context's methods.
      const m = offscreen ? offscreenMethods : onscreen
      if (!m || w * h < MIN_CANVAS || w * h > MAX_PIXELS) return null
      try {
        let copy: Bag
        let ctx: Bag | null
        if (offscreen) {
          if (!OffscreenCtor || !offscreenGetContext) return null
          copy = new OffscreenCtor(w, h)
          ctx = apply(offscreenGetContext, copy, ['2d']) as Bag | null
        } else {
          if (!createElement || !doc || !getContext) return null
          copy = apply(createElement, doc, ['canvas']) as Bag
          copy.width = w
          copy.height = h
          ctx = apply(getContext, copy, ['2d']) as Bag | null
        }
        if (!ctx) return null
        apply(m.draw, ctx, [canvas, 0, 0])
        const image = apply(m.get, ctx, [0, 0, w, h]) as { data: Uint8ClampedArray }
        farbleRect(image.data, 0, 0, w, h, w * h)
        apply(m.put, ctx, [image, 0, 0])
        return copy
      } catch {
        return null
      }
    }

    /** getImageData of either kind of 2D context, farbled by the pixels' places on the context's canvas. */
    const wrapGetImageData = (proto: Bag | undefined, m: { canvas: Fn | undefined } | null): void =>
      wrapMethod(proto, 'getImageData', (original, self, args) => {
        const image = apply(original, self, args) as { data: Uint8ClampedArray; width: number; height: number }
        try {
          const canvas = m?.canvas ? (apply(m.canvas, self, []) as Bag | null) : null
          if (!canvas) return image
          let x = trunc(toNumber(args[0]) || 0)
          let y = trunc(toNumber(args[1]) || 0)
          const w = toNumber(args[2]) || 0
          const h = toNumber(args[3]) || 0
          if (w < 0) x += trunc(w)
          if (h < 0) y += trunc(h)
          farbleRect(image.data, x, y, image.width, image.height, (canvas.width as number) * (canvas.height as number))
        } catch {
          // The exact pixels then.
        }
        return image
      })
    wrapGetImageData(Ctx2D, onscreen)
    wrapGetImageData(OffscreenCtx2D, offscreenMethods)
    wrapMethod(CanvasProto, 'toDataURL', (original, self, args) => apply(original, farbledCopy(self as Bag, false) ?? self, args))
    wrapMethod(CanvasProto, 'toBlob', (original, self, args) => apply(original, farbledCopy(self as Bag, false) ?? self, args))
    wrapMethod(W.OffscreenCanvas?.prototype as Bag | undefined, 'convertToBlob', (original, self, args) => apply(original, farbledCopy(self as Bag, true) ?? self, args))

    // ---- WebGL ----
    for (const name of ['WebGLRenderingContext', 'WebGL2RenderingContext']) {
      const proto = W[name]?.prototype as Bag | undefined
      const getParameter = proto?.getParameter as Fn | undefined
      const bufferWidth = proto ? (getOwn(proto, 'drawingBufferWidth')?.get as Fn | undefined) : undefined
      const bufferHeight = proto ? (getOwn(proto, 'drawingBufferHeight')?.get as Fn | undefined) : undefined
      wrapMethod(proto, 'readPixels', (original, self, args) => {
        const result = apply(original, self, args)
        try {
          const pixels = args[6] as unknown
          const RGBA = 0x1908
          const UNSIGNED_BYTE = 0x1401
          const FRAMEBUFFER_BINDING = 0x8ca6
          const w = toNumber(args[2])
          const h = toNumber(args[3])
          // Only plain RGBA bytes into an array: never a pixel-pack buffer or an offset into one.
          if (args.length > 7 || !(pixels instanceof W.Uint8Array) || args[4] !== RGBA || args[5] !== UNSIGNED_BYTE) return result
          // A 3D picker reads the one pixel under the mouse from its own framebuffer: an exact read keeps it on the right object.
          if (w * h === 1 && getParameter && apply(getParameter, self, [FRAMEBUFFER_BINDING]) !== null) return result
          const area = bufferWidth && bufferHeight ? (apply(bufferWidth, self, []) as number) * (apply(bufferHeight, self, []) as number) : w * h
          farbleRect(pixels as Uint8Array, trunc(toNumber(args[0])), trunc(toNumber(args[1])), w, h, area)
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

    // ---- same-origin about:blank iframes ----
    // A child realm's prototypes are untouched until protected, and a page can
    // reach one through contentWindow, contentDocument, frames[i] or window[i].
    // So a frame is protected the moment it is attached: after every DOM method
    // that can insert one (a fragment's frames are found before it empties),
    // after HTML is parsed into the page, and, for the parser's own frames,
    // when the mutation observer hears of them. Reaching into one protects it
    // too. A cross-origin frame runs its own preload.
    const IFrameProto = W.HTMLIFrameElement?.prototype as Bag | undefined
    const IFrameCtor = W.HTMLIFrameElement as (new () => unknown) | undefined
    const ElementCtor = W.Element as (new () => unknown) | undefined
    const FragmentCtor = W.DocumentFragment as (new () => unknown) | undefined
    const ElementProto = W.Element?.prototype as Bag | undefined
    const NodeProto = W.Node?.prototype as Bag | undefined
    const DocProto = W.Document?.prototype as Bag | undefined
    const ShadowProto = W.ShadowRoot?.prototype as Bag | undefined
    const byTag = ElementProto?.getElementsByTagName as Fn | undefined
    const docByTag = DocProto?.getElementsByTagName as Fn | undefined
    const fragmentQuery = W.DocumentFragment?.prototype?.querySelectorAll as Fn | undefined
    const parentOf = NodeProto ? (getOwn(NodeProto, 'parentNode')?.get as Fn | undefined) : undefined
    const contentWindow = IFrameProto ? getOwn(IFrameProto, 'contentWindow')?.get : undefined
    const getAttr = ElementProto?.getAttribute as Fn | undefined
    const hasAttr = ElementProto?.hasAttribute as Fn | undefined
    /**
     * A frame that stays a blank page of this origin: no src, about:blank or
     * javascript:, or a srcdoc. Electron runs no preload there, so nothing
     * else protects it. A frame loading a real page is left alone: its page
     * gets its own preload (and its own protection), and touching its window
     * before that page arrives would keep that preload out of it.
     */
    const staysBlank = (frame: unknown): boolean => {
      try {
        if (hasAttr && apply(hasAttr, frame, ['srcdoc'])) return true
        const src = getAttr ? (apply(getAttr, frame, ['src']) as string | null) : null
        if (src === null) return true
        const s = src.trim().toLowerCase()
        return s === '' || s.startsWith('about:blank') || s.startsWith('javascript:')
      } catch {
        return false
      }
    }
    const protect = (frame: unknown): void => {
      try {
        if (!staysBlank(frame)) return
        const child = contentWindow ? (apply(contentWindow, frame, []) as Bag | null) : null
        if (child && child !== W && !done.has(child) && child.Function) install(child, registry)
      } catch {
        // A frame this page can't reach.
      }
    }
    /** The iframes in a node about to be or just inserted: itself, or those in its subtree. */
    const framesIn = (node: unknown): unknown[] => {
      try {
        if (!node || typeof node !== 'object') return []
        if (IFrameCtor && node instanceof IFrameCtor) return [node]
        let found: ArrayLike<unknown> | null = null
        if (ElementCtor && byTag && node instanceof ElementCtor) found = apply(byTag, node, ['iframe']) as ArrayLike<unknown>
        else if (FragmentCtor && fragmentQuery && node instanceof FragmentCtor) found = apply(fragmentQuery, node, ['iframe']) as ArrayLike<unknown>
        else if (docByTag && node === doc) found = apply(docByTag, node, ['iframe']) as ArrayLike<unknown>
        return found && found.length ? arrayFrom(found) : []
      } catch {
        return []
      }
    }
    const protectAll = (frames: readonly unknown[]): void => {
      for (let i = 0; i < frames.length; i++) protect(frames[i])
    }
    /** After a DOM method that inserts the nodes `pick` names, their frames are protected (found first: a fragment empties as it goes in). */
    const afterInsert = (proto: Bag | undefined, key: string, pick: (self: any, args: any[]) => unknown[]): void =>
      wrapMethod(proto, key, (original, self, args) => {
        const frames = pick(self, args)
        const result = apply(original, self, args)
        protectAll(frames)
        return result
      })
    const allArgs = (_self: unknown, args: unknown[]): unknown[] => {
      const out: unknown[] = []
      for (let i = 0; i < args.length; i++) {
        const f = framesIn(args[i])
        for (let j = 0; j < f.length; j++) out[out.length] = f[j]
      }
      return out
    }
    afterInsert(NodeProto, 'appendChild', (_s, a) => framesIn(a[0]))
    afterInsert(NodeProto, 'insertBefore', (_s, a) => framesIn(a[0]))
    afterInsert(NodeProto, 'replaceChild', (_s, a) => framesIn(a[0]))
    for (const proto of [ElementProto, W.DocumentFragment?.prototype as Bag | undefined, DocProto]) {
      for (const key of ['append', 'prepend', 'replaceChildren']) afterInsert(proto, key, allArgs)
    }
    for (const key of ['after', 'before', 'replaceWith']) afterInsert(W.CharacterData?.prototype as Bag | undefined, key, allArgs)
    for (const key of ['after', 'before', 'replaceWith']) afterInsert(ElementProto, key, allArgs)
    afterInsert(ElementProto, 'insertAdjacentElement', (_s, a) => framesIn(a[1]))
    /** After HTML goes in, the frames now around `where` are protected. */
    const scanAfter = (where: (self: any) => unknown) => (original: Fn, self: any, args: any[]): unknown => {
      const result = apply(original, self, args)
      protectAll(framesIn(where(self)))
      return result
    }
    const parentOrSelf = (self: unknown): unknown => (parentOf ? (apply(parentOf, self, []) as unknown) : null) ?? self
    wrapMethod(ElementProto, 'insertAdjacentHTML', scanAfter(parentOrSelf))
    wrapMethod(ElementProto, 'setHTMLUnsafe', scanAfter((self) => self))
    wrapMethod(ShadowProto, 'setHTMLUnsafe', scanAfter((self) => self))
    wrapMethod(DocProto, 'write', scanAfter(() => doc))
    wrapMethod(DocProto, 'writeln', scanAfter(() => doc))
    const wrapSetter = (proto: Bag | undefined, key: string, where: (self: any) => unknown): void => {
      const desc = proto && getOwn(proto, key)
      if (!desc || typeof desc.set !== 'function' || !desc.configurable) return
      const original = desc.set
      const proxy = new ProxyCtor(original, {
        apply: (target, self, args) => {
          // outerHTML replaces the element itself: its parent is where the new frames are.
          const place = key === 'outerHTML' ? parentOrSelf(self) : self
          const result = apply(target, self, args)
          protectAll(framesIn(where(place)))
          return result
        },
      })
      register(proxy, original)
      define(proto, key, { ...desc, set: proxy })
    }
    wrapSetter(ElementProto, 'innerHTML', (place) => place)
    wrapSetter(ElementProto, 'outerHTML', (place) => place)
    wrapSetter(ShadowProto, 'innerHTML', (place) => place)
    wrapGetter(IFrameProto, 'contentWindow', (value: unknown, self: unknown) => {
      protect(self)
      return value
    })
    wrapGetter(IFrameProto, 'contentDocument', (value: unknown, self: unknown) => {
      protect(self)
      return value
    })
    // The parser's own frames (an <iframe> in the page's HTML), and anything another path missed.
    try {
      const Observer = W.MutationObserver as (new (cb: (records: Bag[]) => void) => Bag) | undefined
      if (Observer && doc) {
        const observer = new Observer((records) => {
          for (let i = 0; i < records.length; i++) {
            const added = records[i]?.addedNodes as ArrayLike<unknown> | undefined
            if (added) for (let j = 0; j < added.length; j++) protectAll(framesIn(added[j]))
          }
        })
        observer.observe(doc, { childList: true, subtree: true })
      }
    } catch {
      // Inserted frames are still protected by the DOM methods above.
    }
    return registry
  }

  try {
    install(top, null)
  } catch {
    // The page keeps the browser's own values.
  }
}
