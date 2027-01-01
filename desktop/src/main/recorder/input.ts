import { uIOhook, type UiohookKeyboardEvent, type UiohookMouseEvent, type UiohookWheelEvent } from 'uiohook-napi'
import type { InputLog, KeyMods, PointerButton, Rect } from '@shared/types'
import type { CaptureRegion } from './geometry'
import { lookupKey } from './keymap'

// 125 Hz is plenty once the path is smoothed, and keeps an hour-long log small.
const MOVE_INTERVAL_MS = 8

const BUTTONS: Record<number, PointerButton['button']> = { 1: 'left', 2: 'right', 3: 'middle' }

const now = (): number => performance.timeOrigin + performance.now()

interface Options {
  region: CaptureRegion
  captureTypedText: boolean
  /** Our own recording bar. Clicking Stop shouldn't become the last zoom of the video. */
  ownWindows: () => Rect[]
}

/**
 * Listens to the mouse and keyboard at OS level for the length of one
 * recording, whichever app is in front. Times are wall-clock until `collect`
 * lines them up with the first video frame.
 */
export class InputRecorder {
  private log: InputLog = { moves: [], buttons: [], wheel: [], keys: [], typing: [] }
  private lastMove = 0
  private heldOnOwnUi = false
  private running = false

  constructor(private readonly options: Options) {}

  start(): void {
    uIOhook.on('mousemove', this.onMove)
    uIOhook.on('mousedown', this.onDown)
    uIOhook.on('mouseup', this.onUp)
    uIOhook.on('wheel', this.onWheel)
    uIOhook.on('keydown', this.onKey)
    uIOhook.start()
    this.running = true
  }

  stop(): void {
    if (!this.running) return
    this.running = false
    uIOhook.off('mousemove', this.onMove)
    uIOhook.off('mousedown', this.onDown)
    uIOhook.off('mouseup', this.onUp)
    uIOhook.off('wheel', this.onWheel)
    uIOhook.off('keydown', this.onKey)
    uIOhook.stop()
  }

  collect(videoStartEpoch: number, duration: number, trimTailKeys: boolean): InputLog {
    const toVideo = (epoch: number): number => (epoch - videoStartEpoch) / 1000
    const shift = <T extends { t: number }>(items: T[]): T[] =>
      items.map((item) => ({ ...item, t: toVideo(item.t) })).filter((item) => item.t >= 0 && item.t <= duration)
    // The stop shortcut is pressed on camera; leave it out of the key overlay.
    const lastKey = trimTailKeys ? duration - 1 : duration
    return {
      moves: shift(this.log.moves),
      buttons: shift(this.log.buttons),
      wheel: shift(this.log.wheel),
      keys: shift(this.log.keys).filter((k) => k.t <= lastKey),
      typing: this.log.typing.map(toVideo).filter((t) => t >= 0 && t <= lastKey)
    }
  }

  private isOwnUi(x: number, y: number): boolean {
    return this.options
      .ownWindows()
      .some((r) => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height)
  }

  private at(x: number, y: number): { t: number; x: number; y: number } {
    return { t: now(), ...this.options.region.normalise(x, y) }
  }

  private onMove = (e: UiohookMouseEvent): void => {
    const t = now()
    if (t - this.lastMove < MOVE_INTERVAL_MS) return
    this.lastMove = t
    this.log.moves.push(this.at(e.x, e.y))
  }

  private onDown = (e: UiohookMouseEvent): void => {
    this.heldOnOwnUi = this.isOwnUi(e.x, e.y)
    if (!this.heldOnOwnUi) this.pushButton(e, true)
  }

  private onUp = (e: UiohookMouseEvent): void => {
    if (!this.heldOnOwnUi) this.pushButton(e, false)
    this.heldOnOwnUi = false
  }

  private pushButton(e: UiohookMouseEvent, down: boolean): void {
    const point = this.at(e.x, e.y)
    this.log.buttons.push({ ...point, button: BUTTONS[e.button as number] ?? 'left', down })
    // A click can arrive between throttled moves; pin the path to where it really happened.
    this.log.moves.push(point)
  }

  private onWheel = (e: UiohookWheelEvent): void => {
    this.log.wheel.push({ ...this.at(e.x, e.y), dy: e.rotation })
  }

  private onKey = (e: UiohookKeyboardEvent): void => {
    const entry = lookupKey(e.keycode)
    if (!entry) return
    const mods: KeyMods = { ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey }
    const typed = mods.shift ? entry.shifted : entry.plain
    // AltGr reaches us as Ctrl+Alt on Windows, and that's typing rather than a shortcut.
    const isTyping = typed !== undefined && !mods.meta && mods.ctrl === mods.alt

    const t = now()
    if (!isTyping) {
      this.log.keys.push({ t, key: entry.key, mods })
      return
    }
    // Passwords get typed in other apps too, so the text is dropped here, before
    // it's ever held or written, unless the person asked for it.
    this.log.typing.push(t)
    if (this.options.captureTypedText) this.log.keys.push({ t, key: entry.key, mods, text: typed })
  }
}
