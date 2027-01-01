import { describe, expect, it } from 'vitest'
import type { KeyPress } from '@shared/types'
import { capsFor, keyCards } from '@/engine/keys'

const none = { ctrl: false, alt: false, shift: false, meta: false }
const combo = (t: number, key: string, mods = {}): KeyPress => ({ t, key, mods: { ...none, ...mods } })
const typed = (t: number, text: string): KeyPress => ({ t, key: text.toUpperCase(), mods: none, text })

describe('key cards', () => {
  it('labels each platform its own way', () => {
    const press = combo(0, 'K', { ctrl: true, alt: true, shift: true, meta: true })
    expect(capsFor(press, 'mac')).toEqual(['⌃', '⌥', '⇧', '⌘', 'K'])
    expect(capsFor(press, 'windows')).toEqual(['Ctrl', 'Win', 'Alt', 'Shift', 'K'])
  })

  it('counts a repeated shortcut once', () => {
    const cards = keyCards([1, 1.3, 1.6].map((t) => combo(t, 'Z', { ctrl: true })), 'shortcuts', 'windows')
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({ presses: [1, 1.3, 1.6] })
  })

  it('keeps typing out of shortcuts mode and groups it in full mode', () => {
    const presses = [...'hi there'].map((c, i) => typed(i * 0.1, c))
    expect(keyCards(presses, 'shortcuts', 'mac')).toEqual([])
    const [card] = keyCards(presses, 'all', 'mac')
    expect(card?.kind === 'text' && card.steps.at(-1)!.text).toBe('hi there')
  })

  it('shows one card at a time', () => {
    const cards = keyCards([combo(1, 'C', { ctrl: true }), combo(1.4, 'V', { ctrl: true })], 'shortcuts', 'windows')
    expect(cards[0]!.end).toBe(cards[1]!.start)
  })
})
