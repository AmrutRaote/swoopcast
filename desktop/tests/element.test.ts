import { describe, expect, it } from 'vitest'
import { findElement } from '@/engine/element'

function page(boxes: Array<{ x: number; y: number; w: number; h: number; c: [number, number, number] }>) {
  const width = 640
  const height = 400
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  for (const b of boxes)
    for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) data.set([...b.c, 255], (y * width + x) * 4)
  return { data, width, height }
}

describe('finding what was clicked', () => {
  const button = { x: 100, y: 80, w: 90, h: 28, c: [40, 90, 220] as [number, number, number] }
  const letter = { x: 140, y: 88, w: 3, h: 12, c: [255, 255, 255] as [number, number, number] }

  it('finds the button, even when the click lands on its label', () => {
    for (const [x, y] of [[120, 90], [141, 92]] as const) {
      const box = findElement(page([button, letter]), x / 640, y / 400)!
      expect(box.x * 640).toBeCloseTo(100, 0)
      expect(box.width * 640).toBeCloseTo(90, 0)
      expect(box.height * 400).toBeCloseTo(28, 0)
    }
  })

  it('returns nothing for plain background', () => {
    expect(findElement(page([button]), 0.8, 0.8)).toBeNull()
  })
})
