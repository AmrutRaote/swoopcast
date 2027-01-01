import { describe, expect, it } from 'vitest'
import type { Clip, InputLog, ZoomSegment } from '@shared/types'
import { CameraPath } from '@/engine/camera'
import { CursorPath, pairPresses } from '@/engine/cursor'

const empty: InputLog = { moves: [], buttons: [], wheel: [], keys: [], typing: [] }
const clips: Clip[] = [{ id: 'a', start: 0, end: 10, speed: 1, muted: false }]
const zoom = (p: Partial<ZoomSegment>): ZoomSegment => ({ id: 'z', start: 3, end: 6, scale: 2, focus: 'fixed', x: 0.5, y: 0.5, origin: 'auto', ...p })
const whole = { width: 1, height: 1 }

describe('camera', () => {
  const still = new CursorPath(empty, 10, 0, false)

  it('reaches the zoom, returns, and never jumps', () => {
    const camera = new CameraPath(clips, [zoom({})], still, whole, 'normal')
    expect(camera.at(2.9).scale).toBe(1)
    expect(camera.at(4.5).scale).toBeCloseTo(2, 1)
    expect(camera.at(9).scale).toBeCloseTo(1, 2)
    for (let t = 0; t < 10; t += 1 / 60) {
      expect(Math.abs(camera.at(t + 1 / 60).scale - camera.at(t).scale)).toBeLessThan(0.06)
    }
  })

  it('never shows past the edge of the recording', () => {
    const camera = new CameraPath(clips, [zoom({ x: 0, y: 1, scale: 3 })], still, whole, 'snappy')
    for (let t = 0; t < 10; t += 0.05) {
      const { scale, x, y } = camera.at(t)
      expect(x - 0.5 / scale).toBeGreaterThan(-1e-4)
      expect(y + 0.5 / scale).toBeLessThan(1 + 1e-4)
    }
  })

  it('takes as long to zoom inside a sped-up clip', () => {
    const fast = new CameraPath([{ ...clips[0]!, speed: 4 }], [zoom({ start: 2, end: 10 })], still, whole, 'normal')
    const normal = new CameraPath(clips, [zoom({ start: 2, end: 10 })], still, whole, 'normal')
    expect(fast.at(0.5 + 0.4).scale).toBeCloseTo(normal.at(2 + 0.4).scale, 1)
  })

  it('follows the cursor when the frame is cropped', () => {
    const log = { ...empty, moves: [{ t: 0, x: 0.1, y: 0.5 }, { t: 5, x: 0.9, y: 0.5 }] }
    const camera = new CameraPath(clips, [], new CursorPath(log, 10, 0, false), { width: 0.3, height: 1 }, 'normal')
    expect(camera.at(1).x).toBeLessThan(0.3)
    expect(camera.at(9).x).toBeGreaterThan(0.7)
  })
})

describe('cursor', () => {
  const wobble = Array.from({ length: 600 }, (_, i) => ({ t: i / 60, x: 0.1 + i / 750, y: 0.5 + (i % 2 ? 0.01 : -0.01) }))

  it('takes out the shake', () => {
    const path = new CursorPath({ ...empty, moves: wobble }, 10, 0.6, false)
    expect(Math.abs(path.position(5).y - 0.5)).toBeLessThan(0.001)
    expect(path.position(5).x).toBeCloseTo(0.5, 2)
  })

  it('still lands exactly on a click', () => {
    const click = { t: 5, x: 0.52, y: 0.56, button: 'left' as const, down: true }
    const moves = [...wobble.filter((m) => m.t < 5), { t: 5, x: 0.52, y: 0.56 }, ...wobble.filter((m) => m.t > 5)]
    const path = new CursorPath({ ...empty, moves, buttons: [click] }, 10, 1, false)
    expect(path.position(5)).toEqual({ x: expect.closeTo(0.52, 4), y: expect.closeTo(0.56, 4) })
  })

  it('fades out when idle and is back before it moves', () => {
    const moves = [{ t: 0, x: 0.1, y: 0.1 }, { t: 1, x: 0.2, y: 0.2 }, { t: 8, x: 0.6, y: 0.6 }]
    const path = new CursorPath({ ...empty, moves }, 10, 0, true)
    expect(path.sample(1.5).opacity).toBe(1)
    expect(path.sample(5).opacity).toBe(0)
    expect(path.sample(7.99).opacity).toBeGreaterThan(0.95)
  })

  it('tells drags from taps', () => {
    const b = (t: number, x: number, down: boolean) => ({ t, x, y: 0.5, button: 'left' as const, down })
    const [tap, drag] = pairPresses([b(1, 0.2, true), b(1.1, 0.2, false), b(2, 0.2, true), b(3, 0.6, false)], 10)
    expect(tap).toMatchObject({ until: 1.1, dragged: false })
    expect(drag).toMatchObject({ until: 3, dragged: true })
  })
})
