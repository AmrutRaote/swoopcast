import { describe, expect, it } from 'vitest'
import { autoZooms, type ZoomClick } from '@/engine/autozoom'

const quiet = { wheel: [], typing: [] }
const at = (t: number, x: number, y: number, element?: ZoomClick['element']): ZoomClick => ({ t, x, y, element })
const scroll = (from: number, to: number) =>
  Array.from({ length: 10 }, (_, i) => ({ t: from + ((to - from) * i) / 9, x: 0.5, y: 0.5, dy: 1 }))

describe('automatic zoom', () => {
  it('starts before the click and holds after it', () => {
    const [zoom] = autoZooms([at(5, 0.3, 0.4)], quiet, 20, 2)
    expect(zoom!.start).toBeLessThan(5)
    expect(zoom!.end).toBeGreaterThan(6)
    expect(zoom).toMatchObject({ x: 0.3, y: 0.4, scale: 2 })
  })

  it('shares one zoom between nearby clicks', () => {
    expect(autoZooms([at(5, 0.3, 0.4), at(6, 0.35, 0.45), at(7.5, 0.33, 0.5)], quiet, 20, 2)).toHaveLength(1)
  })

  it('goes closer on small controls than on big ones', () => {
    const small = autoZooms([at(5, 0.5, 0.5, { x: 0.48, y: 0.49, width: 0.04, height: 0.02 })], quiet, 20, 2)[0]!
    const large = autoZooms([at(5, 0.5, 0.5, { x: 0.3, y: 0.3, width: 0.4, height: 0.3 })], quiet, 20, 2)[0]!
    expect(small.scale).toBeGreaterThan(2)
    expect(large.scale).toBeLessThan(1.5)
  })

  it('lets go when scrolling starts', () => {
    const [zoom] = autoZooms([at(5, 0.5, 0.5)], { wheel: scroll(5.8, 8), typing: [] }, 20, 2)
    expect(zoom!.end).toBeLessThan(6)
  })

  it('stays wide while someone clicks all over the screen', () => {
    expect(autoZooms([at(5, 0.05, 0.05), at(5.8, 0.95, 0.9), at(6.6, 0.05, 0.9), at(7.4, 0.9, 0.1)], quiet, 20, 2)).toEqual([])
  })

  it('holds on a field while it is being typed in', () => {
    const typing = Array.from({ length: 20 }, (_, i) => 5.5 + i * 0.25)
    const [zoom] = autoZooms([at(5, 0.5, 0.5)], { wheel: [], typing }, 20, 2)
    expect(zoom!.end).toBeGreaterThan(11)
  })

  it('stays in for the whole of a drag', () => {
    const [zoom] = autoZooms([{ ...at(5, 0.5, 0.5), until: 9 }], quiet, 20, 2)
    expect(zoom!.end).toBeGreaterThan(10)
  })

  it('glides between close zooms and never overlaps them', () => {
    const zooms = autoZooms([at(5, 0.1, 0.1), at(7.5, 0.9, 0.9), at(14, 0.5, 0.5)], quiet, 20, 2)
    expect(zooms).toHaveLength(3)
    expect(zooms[0]!.end).toBe(zooms[1]!.start)
    expect(zooms[1]!.end).toBeLessThan(zooms[2]!.start)
  })

  it('ignores clicks outside the captured area', () => {
    expect(autoZooms([at(5, 1.4, 0.5), at(8, -0.1, 0.2)], quiet, 20, 2)).toEqual([])
  })
})
