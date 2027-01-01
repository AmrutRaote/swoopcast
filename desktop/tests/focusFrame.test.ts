import { describe, expect, it } from 'vitest'
import { cornerOf, frameFor, moveFrame, resizeFrame, type Corner } from '@/engine/focusFrame'

const whole = { width: 1, height: 1 }
const cropped = { width: 0.32, height: 1 }
const centre = frameFor({ x: 0.5, y: 0.5, scale: 2 }, whole)

describe('zoom frame', () => {
  it('pulls a corner out to zoom out, holding the opposite corner still', () => {
    const next = resizeFrame(centre, 'se', { x: 0.95, y: 0.95 }, whole)
    const frame = frameFor(next, whole)
    expect(next.scale).toBeCloseTo(1 / 0.7, 1)
    expect(frame.left).toBeCloseTo(0.25, 2)
    expect(frame.top).toBeCloseTo(0.25, 2)
  })

  it('works the same from every corner, in any shape', () => {
    const opposite: Record<Corner, Corner> = { nw: 'se', ne: 'sw', sw: 'ne', se: 'nw' }
    for (const view of [whole, cropped]) {
      const start = frameFor({ x: 0.5, y: 0.5, scale: 2 }, view)
      for (const corner of ['nw', 'ne', 'sw', 'se'] as const) {
        const from = cornerOf(start, corner)
        const inward = { x: from.x + (0.5 - from.x) * 0.3, y: from.y + (0.5 - from.y) * 0.3 }
        const next = resizeFrame(start, corner, inward, view)
        expect(next.scale).toBeGreaterThan(2)
        const kept = cornerOf(frameFor(next, view), opposite[corner])
        const before = cornerOf(start, opposite[corner])
        expect(kept.x).toBeCloseTo(before.x, 2)
        expect(kept.y).toBeCloseTo(before.y, 2)
      }
    }
  })

  it('stays inside the picture and the zoom limits however far you drag', () => {
    for (const to of [{ x: 9, y: 9 }, { x: -9, y: -9 }, { x: 0.3, y: 9 }]) {
      const next = resizeFrame(centre, 'se', to, whole)
      const frame = frameFor(next, whole)
      expect(next.scale).toBeGreaterThanOrEqual(1.1)
      expect(next.scale).toBeLessThanOrEqual(4)
      expect(frame.left + frame.width).toBeLessThanOrEqual(1 + 1e-9)
      expect(frame.top + frame.height).toBeLessThanOrEqual(1 + 1e-9)
    }
  })

  it('moves without leaving the picture', () => {
    expect(moveFrame(centre, { x: 0.1, y: 0 })).toEqual({ x: expect.closeTo(0.6), y: 0.5 })
    expect(moveFrame(centre, { x: 5, y: -5 })).toEqual({ x: 0.75, y: 0.25 })
  })
})
