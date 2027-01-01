import { describe, expect, it } from 'vitest'
import { PLAIN_LOOK } from '@shared/defaults'
import { computeLayout } from '@/engine/compositor'
import { outputSize } from '@/engine/presets'

describe('normal recordings', () => {
  it('fill the whole video edge to edge, whatever shape the screen is', () => {
    for (const screen of [{ width: 1920, height: 1080 }, { width: 1366, height: 768 }, { width: 900, height: 1400 }]) {
      const size = outputSize(PLAIN_LOOK.aspect, screen, 1080)
      const { frame, radius } = computeLayout(size.width, size.height, PLAIN_LOOK, screen)
      expect(radius).toBe(0)
      expect(Math.abs(frame.x)).toBeLessThan(1)
      expect(Math.abs(frame.y)).toBeLessThan(1)
    }
  })
})
