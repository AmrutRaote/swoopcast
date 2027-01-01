import type { Clip } from '@shared/types'

// Two clocks run through the engine: source time (seconds into the recording)
// and output time (seconds into the finished video, after cuts and speed).

export const MIN_CLIP = 0.1
export const MIN_SPEED = 0.25
export const MAX_SPEED = 8

const EPS = 1e-6
let counter = 0
export const newId = (prefix: string): string => `${prefix}-${Date.now().toString(36)}-${(counter++).toString(36)}`

export const clipLength = (c: Clip): number => (c.end - c.start) / c.speed
export const outputDuration = (clips: Clip[]): number => clips.reduce((sum, c) => sum + clipLength(c), 0)

export interface Located {
  index: number
  clip: Clip
  source: number
  /** Output time at which this clip begins. */
  from: number
}

export function locate(clips: Clip[], output: number): Located | null {
  let from = 0
  for (let index = 0; index < clips.length; index++) {
    const clip = clips[index]!
    const length = clipLength(clip)
    if (output < from + length - EPS || index === clips.length - 1) {
      const local = Math.min(Math.max(output - from, 0), length)
      return { index, clip, from, source: clip.start + local * clip.speed }
    }
    from += length
  }
  return null
}

/** Output time for a source time, or null if that moment was cut. */
export function toOutput(clips: Clip[], source: number): number | null {
  let from = 0
  for (const clip of clips) {
    if (source >= clip.start - EPS && source <= clip.end + EPS) return from + (source - clip.start) / clip.speed
    from += clipLength(clip)
  }
  return null
}

/** Where a source range shows up in the output. Cuts can break it into several pieces. */
export function spans(clips: Clip[], start: number, end: number): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = []
  let at = 0
  for (const clip of clips) {
    const a = Math.max(start, clip.start)
    const b = Math.min(end, clip.end)
    if (b > a) {
      const from = at + (a - clip.start) / clip.speed
      const to = at + (b - clip.start) / clip.speed
      const last = out.at(-1)
      if (last && from - last.to < EPS * 10) last.to = to
      else out.push({ from, to })
    }
    at += clipLength(clip)
  }
  return out
}

export function splitAt(clips: Clip[], output: number): Clip[] {
  const hit = locate(clips, output)
  if (!hit || hit.source - hit.clip.start < MIN_CLIP || hit.clip.end - hit.source < MIN_CLIP) return clips
  return clips.flatMap((c, i) =>
    i === hit.index ? [{ ...c, end: hit.source }, { ...c, id: newId('clip'), start: hit.source }] : [c]
  )
}

/** Removes an output range and closes the gap. Always leaves something on the timeline. */
export function cutRange(clips: Clip[], from: number, to: number): Clip[] {
  const next: Clip[] = []
  let at = 0
  for (const clip of clips) {
    const length = clipLength(clip)
    const a = Math.max(from - at, 0)
    const b = Math.min(to - at, length)
    if (b <= a) {
      next.push(clip)
    } else {
      const head = { ...clip, end: clip.start + a * clip.speed }
      const tail = { ...clip, id: newId('clip'), start: clip.start + b * clip.speed }
      if (head.end - head.start >= MIN_CLIP) next.push(head)
      if (tail.end - tail.start >= MIN_CLIP) next.push(tail)
    }
    at += length
  }
  return next.length ? next : clips
}

/** Moves one edge of a clip, without letting it overlap the material either side. */
export function trimClip(clips: Clip[], id: string, edge: 'start' | 'end', source: number, duration: number): Clip[] {
  const index = clips.findIndex((c) => c.id === id)
  const clip = clips[index]
  if (!clip) return clips
  const floor = clips[index - 1]?.end ?? 0
  const ceiling = clips[index + 1]?.start ?? duration
  const next =
    edge === 'start'
      ? { ...clip, start: Math.min(Math.max(source, floor), clip.end - MIN_CLIP) }
      : { ...clip, end: Math.max(Math.min(source, ceiling), clip.start + MIN_CLIP) }
  return clips.with(index, next)
}
