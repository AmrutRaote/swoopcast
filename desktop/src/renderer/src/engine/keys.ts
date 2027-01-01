import type { KeyPress, Look, Platform } from '@shared/types'

const LINGER = 1.3
const REPEAT_WINDOW = 0.9
const TEXT_GAP = 1.4
const TEXT_MAX = 26

export type KeyCard =
  | { kind: 'combo'; start: number; end: number; caps: string[]; presses: number[] }
  | { kind: 'text'; start: number; end: number; steps: Array<{ t: number; text: string }> }

const MAC: Record<string, string> = {
  Enter: '↩', Tab: '⇥', Escape: 'esc', Backspace: '⌫', Delete: '⌦', Space: 'space',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', PageUp: '⇞', PageDown: '⇟', Home: '↖', End: '↘'
}
const WINDOWS: Record<string, string> = {
  Escape: 'Esc', Delete: 'Del', Insert: 'Ins', PageUp: 'PgUp', PageDown: 'PgDn',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→'
}

export function labelStyle(labels: Look['keys']['labels'], platform: Platform): 'mac' | 'windows' {
  return labels === 'auto' ? (platform === 'darwin' ? 'mac' : 'windows') : labels
}

export function capsFor(press: KeyPress, style: 'mac' | 'windows'): string[] {
  const { ctrl, alt, shift, meta } = press.mods
  if (style === 'mac') {
    // Apple's own order: control, option, shift, command.
    return [ctrl && '⌃', alt && '⌥', shift && '⇧', meta && '⌘', MAC[press.key] ?? press.key].filter((c) => c !== false)
  }
  return [ctrl && 'Ctrl', meta && 'Win', alt && 'Alt', shift && 'Shift', WINDOWS[press.key] ?? press.key].filter(
    (c) => c !== false
  )
}

/** Works out which key cards are on screen and when. Only one is ever visible at a time. */
export function keyCards(presses: KeyPress[], mode: Look['keys']['mode'], style: 'mac' | 'windows'): KeyCard[] {
  if (mode === 'off') return []
  const cards: KeyCard[] = []
  for (const press of presses) {
    const last = cards.at(-1)
    if (press.text !== undefined) {
      if (mode !== 'all') continue
      if (last?.kind === 'text' && press.t - last.steps.at(-1)!.t < TEXT_GAP) {
        last.steps.push({ t: press.t, text: (last.steps.at(-1)!.text + press.text).slice(-TEXT_MAX) })
        last.end = press.t + LINGER
      } else {
        cards.push({ kind: 'text', start: press.t, end: press.t + LINGER, steps: [{ t: press.t, text: press.text }] })
      }
      continue
    }
    if (mode === 'all' && press.key === 'Backspace' && last?.kind === 'text' && press.t < last.end) {
      last.steps.push({ t: press.t, text: last.steps.at(-1)!.text.slice(0, -1) })
      last.end = press.t + LINGER
      continue
    }
    const caps = capsFor(press, style)
    if (last?.kind === 'combo' && press.t - last.presses.at(-1)! < REPEAT_WINDOW && last.caps.join() === caps.join()) {
      last.presses.push(press.t)
      last.end = press.t + LINGER
      continue
    }
    cards.push({ kind: 'combo', start: press.t, end: press.t + LINGER, caps, presses: [press.t] })
  }
  for (let i = 0; i + 1 < cards.length; i++) cards[i]!.end = Math.min(cards[i]!.end, cards[i + 1]!.start)
  return cards
}
