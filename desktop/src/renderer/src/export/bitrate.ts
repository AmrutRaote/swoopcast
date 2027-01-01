import type { VideoCodec } from 'mediabunny'
import type { ExportQuality } from './messages'

// Bits per pixel. Screen content is mostly still, so these stay crisp around text.
const DENSITY: Record<ExportQuality, number> = { standard: 0.05, high: 0.1, max: 0.2 }

export function bitrateFor(width: number, height: number, fps: number, quality: ExportQuality): number {
  // Doubling the frame rate doesn't double the detail, so 60 fps costs about 1.5×.
  const pace = 30 * (fps / 30) ** 0.6
  return Math.round(Math.min(Math.max(width * height * pace * DENSITY[quality], 2_000_000), 120_000_000))
}

/** H.264 plays everywhere. The rest are only for machines that can't encode it at the chosen size. */
export const CODEC_ORDER: VideoCodec[] = ['avc', 'hevc', 'av1', 'vp9']
