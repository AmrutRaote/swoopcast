import type { InputLog, PointerButton } from '@shared/types'

const RATE = 60
const IDLE_AFTER = 2
const FADE = 0.25
const PIN_WINDOW = 0.14

const smoothstep = (x: number): number => {
  const t = Math.min(Math.max(x, 0), 1)
  return t * t * (3 - 2 * t)
}

/** Index of the last element at or before `t`, or -1. Expects ascending times. */
export function lastBefore(times: ArrayLike<number>, t: number): number {
  let lo = 0
  let hi = times.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (times[mid]! <= t) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}

export interface CursorSample {
  x: number
  y: number
  opacity: number
}

/**
 * The pointer's path with the hand tremor taken out. We have the whole
 * recording up front, so the filter looks both ways and adds no lag, unlike
 * the spring a live preview would need.
 */
export class CursorPath {
  private readonly times: Float64Array
  private readonly xs: Float32Array
  private readonly ys: Float32Array
  private readonly pins: Float64Array
  private readonly activity: Float64Array

  constructor(
    private readonly log: InputLog,
    duration: number,
    smoothing: number,
    private readonly hideWhenIdle: boolean
  ) {
    const moves = log.moves
    this.times = Float64Array.from(moves, (m) => m.t)
    const count = Math.ceil(duration * RATE) + 2
    const rawX = new Float32Array(count)
    const rawY = new Float32Array(count)
    for (let i = 0; i < count; i++) {
      const p = this.raw(i / RATE)
      rawX[i] = p.x
      rawY[i] = p.y
    }
    const sigma = smoothing * 0.14 * RATE
    this.xs = gaussian(rawX, sigma)
    this.ys = gaussian(rawY, sigma)
    this.pins = Float64Array.from(log.buttons, (b) => b.t)

    const active: number[] = []
    let px = -1
    let py = -1
    for (const m of moves) {
      // A sensor can jitter by a pixel while the mouse sits still.
      if (Math.abs(m.x - px) + Math.abs(m.y - py) < 0.002) continue
      active.push(m.t)
      px = m.x
      py = m.y
    }
    for (const b of log.buttons) active.push(b.t)
    for (const w of log.wheel) active.push(w.t)
    this.activity = Float64Array.from(active).sort()
  }

  private raw(t: number): { x: number; y: number } {
    const moves = this.log.moves
    if (!moves.length) return { x: 0.5, y: 0.5 }
    const i = lastBefore(this.times, t)
    const a = moves[Math.max(i, 0)]!
    const b = moves[Math.min(i + 1, moves.length - 1)]!
    if (b.t <= a.t || t <= a.t) return a
    // A long gap between events means the mouse was parked, not gliding.
    const from = Math.max(a.t, b.t - 0.05)
    const k = Math.min(Math.max((t - from) / (b.t - from), 0), 1)
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k }
  }

  get empty(): boolean {
    return this.log.moves.length === 0
  }

  position(t: number): { x: number; y: number } {
    const f = Math.min(Math.max(t * RATE, 0), this.xs.length - 1)
    const i = Math.floor(f)
    const j = Math.min(i + 1, this.xs.length - 1)
    const k = f - i
    const x = this.xs[i]! + (this.xs[j]! - this.xs[i]!) * k
    const y = this.ys[i]! + (this.ys[j]! - this.ys[i]!) * k

    // Smoothing rounds off corners, so ease back onto the true path around each
    // press. Otherwise the pointer would visibly miss what it clicked.
    const n = lastBefore(this.pins, t)
    const gap = Math.min(
      n >= 0 ? t - this.pins[n]! : Infinity,
      n + 1 < this.pins.length ? this.pins[n + 1]! - t : Infinity
    )
    if (gap >= PIN_WINDOW) return { x, y }
    const w = smoothstep(1 - gap / PIN_WINDOW)
    const exact = this.raw(t)
    return { x: x + (exact.x - x) * w, y: y + (exact.y - y) * w }
  }

  sample(t: number): CursorSample {
    return { ...this.position(t), opacity: this.hideWhenIdle ? this.visibility(t) : 1 }
  }

  private visibility(t: number): number {
    const i = lastBefore(this.activity, t)
    const since = i >= 0 ? t - this.activity[i]! : Infinity
    const until = i + 1 < this.activity.length ? this.activity[i + 1]! - t : Infinity
    return Math.max(1 - smoothstep((since - IDLE_AFTER) / FADE), 1 - smoothstep(until / FADE))
  }
}

function gaussian(input: Float32Array, sigma: number): Float32Array {
  if (sigma < 0.5) return input
  const radius = Math.ceil(sigma * 3)
  const kernel = Float32Array.from({ length: radius * 2 + 1 }, (_, i) => Math.exp(-((i - radius) ** 2) / (2 * sigma ** 2)))
  const total = kernel.reduce((a, b) => a + b, 0)
  const out = new Float32Array(input.length)
  const last = input.length - 1
  for (let i = 0; i < input.length; i++) {
    let sum = 0
    for (let k = -radius; k <= radius; k++) {
      sum += input[Math.min(Math.max(i + k, 0), last)]! * kernel[k + radius]!
    }
    out[i] = sum / total
  }
  return out
}

/** A press with its release, so holds and drags can be told apart from taps. */
export interface Press {
  button: PointerButton['button']
  t: number
  x: number
  y: number
  until: number
  dragged: boolean
}

export function pairPresses(buttons: PointerButton[], duration: number): Press[] {
  const open = new Map<string, Press>()
  const presses: Press[] = []
  for (const b of buttons) {
    if (b.down) {
      const press: Press = { button: b.button, t: b.t, x: b.x, y: b.y, until: duration, dragged: false }
      open.set(b.button, press)
      presses.push(press)
      continue
    }
    const press = open.get(b.button)
    if (!press) continue
    press.until = b.t
    press.dragged = Math.hypot(b.x - press.x, b.y - press.y) > 0.012
    open.delete(b.button)
  }
  return presses
}
