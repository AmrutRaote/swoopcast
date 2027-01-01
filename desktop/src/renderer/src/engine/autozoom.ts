import type { InputLog, Rect, ZoomSegment } from '@shared/types'
import { newId } from './timeline'

const LEAD_IN = 0.55
const HOLD = 1.5
const SAME_PLACE_GAP = 2.6
const BRIDGE_GAP = 1.1
const MIN_LENGTH = 0.9
const MIN_SCALE = 1.3
const TYPING_GAP = 1.4
const TYPING_HOLD = 1.2
/** How much of the frame the clicked thing should take up once zoomed. */
const TARGET_FILL = 0.55

export interface ZoomClick {
  t: number
  x: number
  y: number
  /** When the button was let go. Later than `t` for a hold or a drag. */
  until?: number
  /** Box of the button or field under the click as a fraction of the frame, if one was found. */
  element?: Rect | null
}

interface Group {
  clicks: ZoomClick[]
  box: { x0: number; y0: number; x1: number; y1: number }
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi)

function boxOf(c: ZoomClick): Group['box'] {
  const e = c.element
  return e ? { x0: e.x, y0: e.y, x1: e.x + e.width, y1: e.y + e.height } : { x0: c.x, y0: c.y, x1: c.x, y1: c.y }
}

const union = (a: Group['box'], b: Group['box']): Group['box'] => ({
  x0: Math.min(a.x0, b.x0),
  y0: Math.min(a.y0, b.y0),
  x1: Math.max(a.x1, b.x1),
  y1: Math.max(a.y1, b.y1)
})

/** The largest zoom that still shows the whole box with room around it. */
const fitScale = (b: Group['box']): number =>
  Math.min(TARGET_FILL / Math.max(b.x1 - b.x0, 1e-3), TARGET_FILL / Math.max(b.y1 - b.y0, 1e-3))

/** Runs of wheel events, as [start, end] pairs. */
export function scrollBursts(wheel: InputLog['wheel']): Array<[number, number]> {
  const bursts: Array<[number, number]> = []
  for (const { t } of wheel) {
    const last = bursts.at(-1)
    if (last && t - last[1] < 0.6) last[1] = t
    else bursts.push([t, t])
  }
  return bursts
}

/**
 * Turns clicks into zooms. Clicks close together in time and space share one
 * zoom; scrolling ends a zoom, because the viewer needs the whole page back;
 * and hopping all over the screen produces none, since chasing it would be
 * seasick-making.
 */
export function autoZooms(
  clicks: ZoomClick[],
  log: Pick<InputLog, 'wheel' | 'typing'>,
  duration: number,
  depth: number
): ZoomSegment[] {
  const bursts = scrollBursts(log.wheel)
  const scrolledBetween = (a: number, b: number): boolean => bursts.some(([s]) => s > a && s < b)

  const groups: Group[] = []
  for (const click of clicks) {
    if (click.x < 0 || click.y < 0 || click.x > 1 || click.y > 1) continue
    const last = groups.at(-1)
    const previous = last?.clicks.at(-1)
    const merged = last && union(last.box, boxOf(click))
    if (last && previous && merged && click.t - previous.t < SAME_PLACE_GAP &&
      fitScale(merged) >= MIN_SCALE && !scrolledBetween(previous.t, click.t)) {
      last.clicks.push(click)
      last.box = merged
    } else {
      groups.push({ clicks: [click], box: boxOf(click) })
    }
  }

  // Three or more single clicks in quick succession, each too far from the last
  // to share a view, means someone is roaming the whole screen.
  const roaming = new Set<Group>()
  for (let i = 0; i + 2 < groups.length; i++) {
    const run = groups.slice(i, i + 3)
    const quick = run.every((g, n) => n === 0 || g.clicks[0]!.t - run[n - 1]!.clicks.at(-1)!.t < 1.2)
    if (quick && run.every((g) => g.clicks.length === 1)) run.forEach((g) => roaming.add(g))
  }

  const zooms: ZoomSegment[] = []
  for (const group of groups) {
    if (roaming.has(group)) continue
    const first = group.clicks[0]!.t
    const last = group.clicks.at(-1)!
    const lastClick = last.until ?? last.t
    let end = lastClick + HOLD
    let previousKey = lastClick + HOLD
    for (const t of log.typing) {
      if (t < lastClick) continue
      if (t - previousKey > TYPING_GAP) break
      previousKey = Math.max(previousKey, t)
      end = Math.max(end, t + TYPING_HOLD)
    }
    const scroll = bursts.find(([s]) => s > lastClick && s < end)
    if (scroll) end = scroll[0] + 0.1

    const sized = group.clicks.some((c) => c.element)
    // With a known element, go a little past the chosen depth for small
    // targets and stay wider for large ones.
    const scale = clamp(fitScale(group.box), MIN_SCALE, sized ? depth * 1.2 : depth)
    const start = Math.max(0, first - LEAD_IN)
    end = Math.min(end, duration)
    if (end - start < MIN_LENGTH) continue
    zooms.push({
      id: newId('zoom'),
      start,
      end,
      scale: Math.round(scale * 100) / 100,
      focus: 'follow',
      x: clamp((group.box.x0 + group.box.x1) / 2, 0, 1),
      y: clamp((group.box.y0 + group.box.y1) / 2, 0, 1),
      origin: 'auto'
    })
  }

  // Close small gaps so the camera glides to the next spot without pulling out first.
  for (let i = 0; i + 1 < zooms.length; i++) {
    const a = zooms[i]!
    const b = zooms[i + 1]!
    if (b.start - a.end < BRIDGE_GAP && !scrolledBetween(a.end - 0.2, b.start)) a.end = b.start
    else if (a.end > b.start) a.end = b.start
  }
  return zooms
}
