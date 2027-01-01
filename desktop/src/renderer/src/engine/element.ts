import type { Rect } from '@shared/types'

// We can't ask another app where its buttons are, but we can look. Starting at
// the click, spread across pixels of the same colour: buttons, fields and cards
// are flat shapes, so the spread stops at their edges.

const TOLERANCE = 22
const MAX_AREA = 0.32
const MIN_SIDE = 0.008

interface Pixels {
  data: Uint8ClampedArray
  width: number
  height: number
}

/** The most common colour near the click. The click itself often lands on a letter of the label. */
function localFill(img: Pixels, cx: number, cy: number): number | null {
  const buckets = new Map<number, { count: number; at: number; distance: number }>()
  const reach = Math.max(6, Math.round(img.width * 0.012))
  for (let y = Math.max(0, cy - reach); y <= Math.min(img.height - 1, cy + reach); y++) {
    for (let x = Math.max(0, cx - reach); x <= Math.min(img.width - 1, cx + reach); x++) {
      const at = y * img.width + x
      const o = at * 4
      const key = ((img.data[o]! >> 4) << 8) | ((img.data[o + 1]! >> 4) << 4) | (img.data[o + 2]! >> 4)
      const distance = Math.abs(x - cx) + Math.abs(y - cy)
      const bucket = buckets.get(key)
      if (!bucket) buckets.set(key, { count: 1, at, distance })
      else {
        bucket.count++
        if (distance < bucket.distance) Object.assign(bucket, { at, distance })
      }
    }
  }
  let best: { count: number; at: number } | null = null
  for (const b of buckets.values()) if (!best || b.count > best.count) best = b
  return best?.at ?? null
}

/** Box of the control under a point, as fractions of the frame. Null if it's just page background. */
export function findElement(img: Pixels, x: number, y: number): Rect | null {
  const { data, width, height } = img
  const cx = Math.min(width - 1, Math.max(0, Math.round(x * width)))
  const cy = Math.min(height - 1, Math.max(0, Math.round(y * height)))
  const seed = localFill(img, cx, cy)
  if (seed === null) return null

  const r = data[seed * 4]!
  const g = data[seed * 4 + 1]!
  const b = data[seed * 4 + 2]!
  const alike = (i: number): boolean =>
    Math.abs(data[i * 4]! - r) + Math.abs(data[i * 4 + 1]! - g) + Math.abs(data[i * 4 + 2]! - b) <= TOLERANCE

  const seen = new Uint8Array(width * height)
  const stack = [seed]
  seen[seed] = 1
  let x0 = width
  let y0 = height
  let x1 = 0
  let y1 = 0
  let filled = 0
  const limit = width * height * MAX_AREA
  while (stack.length) {
    const i = stack.pop()!
    const px = i % width
    const py = (i / width) | 0
    if (++filled > limit) return null
    if (px < x0) x0 = px
    if (px > x1) x1 = px
    if (py < y0) y0 = py
    if (py > y1) y1 = py
    if (px > 0 && !seen[i - 1] && alike(i - 1)) (seen[i - 1] = 1), stack.push(i - 1)
    if (px < width - 1 && !seen[i + 1] && alike(i + 1)) (seen[i + 1] = 1), stack.push(i + 1)
    if (py > 0 && !seen[i - width] && alike(i - width)) (seen[i - width] = 1), stack.push(i - width)
    if (py < height - 1 && !seen[i + width] && alike(i + width)) (seen[i + width] = 1), stack.push(i + width)
  }

  const w = x1 - x0 + 1
  const h = y1 - y0 + 1
  // Something sprawling between other shapes is background showing through, not a control.
  const solid = filled / (w * h) > 0.45
  const big = (w * h) / (width * height) > MAX_AREA || w > width * 0.7
  const tiny = w < width * MIN_SIDE || h < height * MIN_SIDE
  const around = cx >= x0 - 4 && cx <= x1 + 4 && cy >= y0 - 4 && cy <= y1 + 4
  if (!solid || big || tiny || !around) return null
  return { x: x0 / width, y: y0 / height, width: w / width, height: h / height }
}
