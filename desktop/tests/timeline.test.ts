import { describe, expect, it } from 'vitest'
import type { Clip } from '@shared/types'
import { cutRange, locate, outputDuration, spans, splitAt, toOutput, trimClip } from '@/engine/timeline'

const clip = (start: number, end: number, speed = 1): Clip => ({ id: `${start}`, start, end, speed, muted: false })

describe('timeline', () => {
  const clips = [clip(0, 4), clip(6, 10, 2)]

  it('accounts for cuts and speed', () => {
    expect(outputDuration(clips)).toBe(6)
    expect(locate(clips, 5)?.source).toBe(8)
    expect(toOutput(clips, 8)).toBe(5)
    expect(toOutput(clips, 5)).toBeNull()
  })

  it('round-trips between the two clocks', () => {
    for (let t = 0; t < 6; t += 0.37) expect(toOutput(clips, locate(clips, t)!.source)).toBeCloseTo(t, 6)
  })

  it('splits without changing the length', () => {
    const next = splitAt(clips, 5)
    expect(next).toHaveLength(3)
    expect(outputDuration(next)).toBeCloseTo(6)
    expect(splitAt(clips, 0.01)).toBe(clips)
  })

  it('cuts a range that spans several clips', () => {
    const next = cutRange(clips, 3, 5)
    expect(outputDuration(next)).toBeCloseTo(4)
    expect(next.map((c) => [c.start, c.end])).toEqual([[0, 3], [8, 10]])
  })

  it('never empties the timeline', () => {
    expect(cutRange(clips, 0, 100)).toBe(clips)
  })

  it('trims only into free material', () => {
    expect(trimClip(clips, '6', 'start', 1, 12)[1]!.start).toBe(4)
    expect(trimClip(clips, '6', 'end', 99, 12)[1]!.end).toBe(12)
    expect(trimClip(clips, '0', 'end', -5, 12)[0]!.end).toBeCloseTo(0.1)
  })

  it('joins spans that touch and drops cut material', () => {
    expect(spans(clips, 3, 8)).toEqual([{ from: 3, to: 5 }])
    expect(spans(clips, 4.5, 5.5)).toEqual([])
  })
})
