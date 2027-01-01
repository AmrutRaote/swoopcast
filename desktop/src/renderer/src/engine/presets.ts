import type { AspectId } from '@shared/types'

export interface Gradient {
  id: string
  name: string
  angle: number
  stops: Array<[number, string]>
  /** Soft light pools laid over the base, as [x, y, radius, colour]. */
  glows: Array<[number, number, number, string]>
}

export const GRADIENTS: Gradient[] = [
  { id: 'estuary', name: 'Estuary', angle: 125, stops: [[0, '#0f3b57'], [0.55, '#2f7f95'], [1, '#e7b76a']], glows: [[0.85, 0.9, 0.6, '#f6c978aa'], [0.1, 0.1, 0.5, '#0a2a4488']] },
  { id: 'first-light', name: 'First light', angle: 160, stops: [[0, '#26345f'], [0.5, '#a8658a'], [1, '#f5b083']], glows: [[0.5, 1, 0.7, '#ffd9a577']] },
  { id: 'kelp', name: 'Kelp', angle: 140, stops: [[0, '#12312b'], [0.6, '#3c7a5a'], [1, '#b9cf7c']], glows: [[0.9, 0.1, 0.5, '#e2e99a66']] },
  { id: 'glacier', name: 'Glacier', angle: 115, stops: [[0, '#dfeaf2'], [0.5, '#a9c9de'], [1, '#6f97bd']], glows: [[0.15, 0.2, 0.5, '#ffffffaa']] },
  { id: 'clay-court', name: 'Clay court', angle: 135, stops: [[0, '#6c2b27'], [0.6, '#c0593c'], [1, '#eba36a']], glows: [[0.8, 0.15, 0.5, '#ffcf9a55']] },
  { id: 'night-bus', name: 'Night bus', angle: 150, stops: [[0, '#11162b'], [0.6, '#2b3a78'], [1, '#5f6fd0']], glows: [[0.2, 0.85, 0.5, '#e8b04a55'], [0.9, 0.2, 0.4, '#7fb4ff44']] },
  { id: 'orchard', name: 'Orchard', angle: 120, stops: [[0, '#f3d9c9'], [0.5, '#e7a7a0'], [1, '#a2607f']], glows: [[0.1, 0.1, 0.55, '#fff3de99']] },
  { id: 'slate', name: 'Slate', angle: 135, stops: [[0, '#3a4552'], [1, '#1f2730']], glows: [[0.75, 0.2, 0.6, '#7b8fa444']] }
]

export const SOLIDS = ['#ffffff', '#dfe5ea', '#1c2a42', '#000000', '#f4b540', '#2f6bff', '#2f8f6b', '#d5574a']

export const ASPECTS: Array<{ id: AspectId; label: string; hint: string; ratio: number | null }> = [
  { id: 'source', label: 'Original', hint: 'Same shape as the recording', ratio: null },
  { id: '16:9', label: '16:9', hint: 'YouTube, slides', ratio: 16 / 9 },
  { id: '9:16', label: '9:16', hint: 'Shorts, Reels, TikTok', ratio: 9 / 16 },
  { id: '1:1', label: '1:1', hint: 'Feed posts', ratio: 1 },
  { id: '4:5', label: '4:5', hint: 'Tall feed posts', ratio: 4 / 5 },
  { id: '4:3', label: '4:3', hint: 'Docs, older displays', ratio: 4 / 3 },
  { id: '21:9', label: '21:9', hint: 'Website headers', ratio: 21 / 9 }
]

const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2)

/** `shortSide` is what people mean by "1080p", whichever way up the video is. */
export function outputSize(aspect: AspectId, source: { width: number; height: number }, shortSide: number): { width: number; height: number } {
  const ratio = ASPECTS.find((a) => a.id === aspect)?.ratio ?? source.width / source.height
  return ratio >= 1
    ? { width: even(shortSide * ratio), height: even(shortSide) }
    : { width: even(shortSide), height: even(shortSide / ratio) }
}
