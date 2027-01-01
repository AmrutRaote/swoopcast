import { describe, expect, it } from 'vitest'
import { stretch } from '@/engine/stretch'

const RATE = 48_000
const tone = async (from: number, frames: number): Promise<Float32Array> => {
  const out = new Float32Array(frames * 2)
  for (let i = 0; i < frames; i++) out[i * 2] = out[i * 2 + 1] = 0.5 * Math.sin((2 * Math.PI * 220 * (from + i)) / RATE)
  return out
}

async function render(speed: number): Promise<Float32Array> {
  const frames = RATE
  const all = new Float32Array(frames * 2)
  let at = 0
  for await (const block of stretch(tone, RATE, frames, speed)) {
    all.set(block, at)
    at += block.length
  }
  expect(at).toBe(frames * 2)
  return all
}

describe('speed changes', () => {
  it.each([0.5, 1.5, 2, 4])('keeps the pitch and loudness at %d×', async (speed) => {
    const out = await render(speed)
    let crossings = 0
    let energy = 0
    for (let i = 4801; i < RATE - 4800; i++) {
      if (out[(i - 1) * 2]! < 0 && out[i * 2]! >= 0) crossings++
      energy += out[i * 2]! ** 2
    }
    const seconds = (RATE - 9600) / RATE
    expect(crossings / seconds).toBeGreaterThan(217)
    expect(crossings / seconds).toBeLessThan(223)
    expect(Math.sqrt(energy / (RATE - 9600))).toBeCloseTo(0.5 / Math.SQRT2, 1)
  })
})
