import type { ViewFraction } from './camera'

export const MIN_ZOOM = 1.1
export const MAX_ZOOM = 4

/** The part of the recording a zoom shows, as fractions of the whole. */
export interface FocusFrame {
  left: number
  top: number
  width: number
  height: number
}

export interface Focus {
  x: number
  y: number
  scale: number
}

export type Corner = 'nw' | 'ne' | 'sw' | 'se'

interface Point {
  x: number
  y: number
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi)

/** `view` is what's visible at 1×: everything when the recording is fitted, less when it's cropped to fill. */
export function frameFor({ x, y, scale }: Focus, view: ViewFraction): FocusFrame {
  const width = view.width / scale
  const height = view.height / scale
  return { left: clamp(x - width / 2, 0, 1 - width), top: clamp(y - height / 2, 0, 1 - height), width, height }
}

export function moveFrame(frame: FocusFrame, by: Point): Point {
  return {
    x: clamp(frame.left + by.x, 0, 1 - frame.width) + frame.width / 2,
    y: clamp(frame.top + by.y, 0, 1 - frame.height) + frame.height / 2
  }
}

export function cornerOf(frame: FocusFrame, corner: Corner): Point {
  return {
    x: frame.left + (corner.endsWith('e') ? frame.width : 0),
    y: frame.top + (corner.startsWith('s') ? frame.height : 0)
  }
}

const OPPOSITE: Record<Corner, Corner> = { nw: 'se', ne: 'sw', sw: 'ne', se: 'nw' }

/**
 * Pulls one corner to a point while the opposite corner stays where it is. The
 * frame keeps its shape, because it always fills the same output, so its size
 * is really the magnification.
 */
export function resizeFrame(frame: FocusFrame, corner: Corner, to: Point, view: ViewFraction): Focus {
  const anchor = cornerOf(frame, OPPOSITE[corner])
  const right = corner.endsWith('e') ? 1 : -1
  const down = corner.startsWith('s') ? 1 : -1
  const ratio = view.width / view.height

  // Take whichever direction asks for the bigger frame, so the corner stays under the pointer.
  const wanted = Math.max((to.x - anchor.x) * right, (to.y - anchor.y) * down * ratio)
  const room = Math.min(right > 0 ? 1 - anchor.x : anchor.x, (down > 0 ? 1 - anchor.y : anchor.y) * ratio)
  const width = clamp(wanted, view.width / MAX_ZOOM, Math.min(view.width / MIN_ZOOM, room))

  // Round up, or a frame dragged right to the edge could end up a hair too big to fit.
  const scale = clamp(Math.ceil((view.width / width) * 100 - 1e-6) / 100, MIN_ZOOM, MAX_ZOOM)
  return {
    scale,
    x: anchor.x + (right * view.width) / scale / 2,
    y: anchor.y + (down * view.height) / scale / 2
  }
}
