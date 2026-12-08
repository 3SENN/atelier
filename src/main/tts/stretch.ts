/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The reader's speeds for the Atelier voice: WSOLA time stretching, so faster speech keeps its pitch (playing it
// faster would raise the voice like a tape). Overlapping 30 ms windows are taken from the input at the new pace;
// each is nudged within ±10 ms to where it lines up best with the one before, then they are added together.
// Streaming: audio goes in as it is made and comes out as soon as it is final.

export class Stretch {
  readonly #rate: number
  readonly #n: number
  readonly #hop: number
  readonly #tolerance: number
  readonly #window: Float32Array
  /** Input not yet used up; #inStart is the absolute index of its first sample. */
  #input = new Float32Array(0)
  #inStart = 0
  #inTotal = 0
  /** The overlap still being added to: the second half of the last frame. */
  #tail: Float32Array
  #frame = 0
  /** Where the last frame was taken from (absolute input index), -1 before the first. */
  #previous = -1

  constructor(rate: number, sampleRate: number) {
    this.#rate = rate
    this.#n = 2 * Math.round(0.015 * sampleRate)
    this.#hop = this.#n / 2
    this.#tolerance = Math.round(0.01 * sampleRate)
    // A periodic Hann window: at half-window steps the windows add up to exactly 1.
    this.#window = Float32Array.from({ length: this.#n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / this.#n))
    this.#tail = new Float32Array(this.#hop)
  }

  /** Audio in; the stretched audio that is final so far out. At speed 1 it passes through unchanged. */
  push(samples: Float32Array): Float32Array {
    if (this.#rate === 1) return samples
    this.#append(samples)
    this.#inTotal += samples.length
    return this.#run(false)
  }

  /** The rest, once no more audio comes. */
  flush(): Float32Array {
    if (this.#rate === 1) return new Float32Array(0)
    const out = this.#run(true)
    const rest = this.#tail
    this.#tail = new Float32Array(this.#hop)
    return concat([out, rest])
  }

  #append(samples: Float32Array): void {
    const next = new Float32Array(this.#input.length + samples.length)
    next.set(this.#input)
    next.set(samples, this.#input.length)
    this.#input = next
  }

  /** Input sample i (absolute), 0 past the end. */
  #at(i: number): number {
    return this.#input[i - this.#inStart] ?? 0
  }

  #run(flushing: boolean): Float32Array {
    const out: Float32Array[] = []
    const n = this.#n
    const hop = this.#hop
    for (;;) {
      const ideal = Math.round(this.#frame * hop * this.#rate)
      if (flushing ? ideal >= this.#inTotal : ideal + this.#tolerance + n > this.#inTotal || this.#previous + hop + n > this.#inTotal) break
      let pos = ideal
      if (this.#previous >= 0) {
        // Where the last frame would naturally go on: the frame that lines up best with it.
        const natural = this.#previous + hop
        let best = -Infinity
        const lo = Math.max(this.#inStart, ideal - this.#tolerance)
        for (let p = lo; p <= ideal + this.#tolerance; p++) {
          let c = 0
          for (let i = 0; i < n; i += 2) c += this.#at(p + i) * this.#at(natural + i)
          if (c > best) {
            best = c
            pos = p
          }
        }
      }
      const frame = new Float32Array(hop)
      for (let i = 0; i < hop; i++) frame[i] = (this.#tail[i] ?? 0) + this.#at(pos + i) * (this.#window[i] ?? 0)
      out.push(frame)
      const tail = new Float32Array(hop)
      for (let i = 0; i < hop; i++) tail[i] = this.#at(pos + hop + i) * (this.#window[hop + i] ?? 0)
      this.#tail = tail
      this.#previous = pos
      this.#frame++
      // Drop the input no later frame can reach.
      const keep = Math.min(Math.round(this.#frame * hop * this.#rate) - this.#tolerance, pos + hop)
      if (keep > this.#inStart) {
        this.#input = this.#input.slice(Math.min(keep - this.#inStart, this.#input.length))
        this.#inStart = keep
      }
    }
    return concat(out)
  }
}

function concat(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}
