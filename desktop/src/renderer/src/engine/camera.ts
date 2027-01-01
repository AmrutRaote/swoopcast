import type { Clip, Look, ZoomSegment } from '@shared/types'
import type { CursorPath } from './cursor'
import { locate, outputDuration } from './timeline'

const RATE = 60
const PACE: Record<Look['zoom']['pace'], number> = { calm: 6.5, normal: 9, snappy: 13 }
/** The cursor can roam this much of the view before the camera goes after it. */
const DEAD_ZONE = 0.5

export interface CameraState {
  scale: number
  x: number
  y: number
}

/** Share of the capture that's visible before any zoom: 1×1 when it fits, less when cropped to fill. */
export interface ViewFraction {
  width: number
  height: number
}

const clamp = (v: number, lo: number, hi: number): number => (lo > hi ? (lo + hi) / 2 : Math.min(Math.max(v, lo), hi))

/** Exact step of a critically damped spring, stable at any step size. */
class Spring {
  private velocity = 0
  constructor(public value: number, private readonly omega: number) {}
  step(target: number, dt: number): number {
    const d = this.value - target
    const decay = Math.exp(-this.omega * dt)
    const c = this.velocity + this.omega * d
    this.value = target + (d + c * dt) * decay
    this.velocity = (this.velocity - this.omega * c * dt) * decay
    return this.value
  }
}

/** Two springs in a row ease in as well as out. One alone lurches off the mark. */
class Glide {
  private readonly a: Spring
  private readonly b: Spring
  constructor(value: number, omega: number) {
    this.a = new Spring(value, omega)
    this.b = new Spring(value, omega)
  }
  step(target: number, dt: number): number {
    return this.b.step(this.a.step(target, dt), dt)
  }
}

/**
 * Where the camera is at every moment of the finished video. It runs on output
 * time, so a zoom takes as long to arrive inside a 4× clip as anywhere else and
 * carries smoothly across a cut. It's computed once per edit, which makes
 * scrubbing and exporting simple lookups.
 */
export class CameraPath {
  private readonly data: Float32Array
  private readonly frames: number

  constructor(clips: Clip[], zooms: ZoomSegment[], cursor: CursorPath, view: ViewFraction, pace: Look['zoom']['pace']) {
    const sorted = zooms.toSorted((a, b) => a.start - b.start)
    const cropped = view.width < 0.999 || view.height < 0.999
    const omega = PACE[pace]
    this.frames = Math.max(1, Math.ceil(outputDuration(clips) * RATE) + 1)
    this.data = new Float32Array(this.frames * 3)

    const begin = clips.length && !cursor.empty && cropped ? cursor.position(clips[0]!.start) : { x: 0.5, y: 0.5 }
    const scale = new Glide(1, omega)
    const gx = new Glide(begin.x, omega)
    const gy = new Glide(begin.y, omega)
    let focus = { ...begin }
    let active: string | null = null

    for (let i = 0; i < this.frames; i++) {
      const source = locate(clips, i / RATE)?.source ?? 0
      const zoom = sorted.findLast((z) => source >= z.start && source < z.end)
      const targetScale = zoom?.scale ?? 1
      const halfW = view.width / targetScale / 2
      const halfH = view.height / targetScale / 2

      if (zoom?.focus === 'fixed') {
        focus = { x: zoom.x, y: zoom.y }
      } else if (zoom || cropped) {
        if (zoom && zoom.id !== active) focus = { x: zoom.x, y: zoom.y }
        if (!cursor.empty) {
          const p = cursor.position(source)
          // Skip a cursor that has wandered off the captured area.
          if (p.x > -0.02 && p.x < 1.02 && p.y > -0.02 && p.y < 1.02) {
            focus.x = clamp(focus.x, p.x - halfW * DEAD_ZONE, p.x + halfW * DEAD_ZONE)
            focus.y = clamp(focus.y, p.y - halfH * DEAD_ZONE, p.y + halfH * DEAD_ZONE)
          }
        }
      }
      // Zooming out keeps the last focus, so the picture recedes instead of sliding.
      active = zoom?.id ?? null
      focus = { x: clamp(focus.x, halfW, 1 - halfW), y: clamp(focus.y, halfH, 1 - halfH) }

      const s = Math.max(1, scale.step(targetScale, 1 / RATE))
      const w = view.width / s / 2
      const h = view.height / s / 2
      this.data[i * 3] = s
      this.data[i * 3 + 1] = clamp(gx.step(focus.x, 1 / RATE), w, 1 - w)
      this.data[i * 3 + 2] = clamp(gy.step(focus.y, 1 / RATE), h, 1 - h)
    }
  }

  at(output: number): CameraState {
    const f = Math.min(Math.max(output * RATE, 0), this.frames - 1)
    const i = Math.floor(f)
    const j = Math.min(i + 1, this.frames - 1)
    const k = f - i
    const mix = (n: number): number => {
      const a = this.data[i * 3 + n]!
      return a + (this.data[j * 3 + n]! - a) * k
    }
    return { scale: mix(0), x: mix(1), y: mix(2) }
  }
}
