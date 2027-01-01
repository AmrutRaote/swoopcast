// Changes speed without changing pitch (WSOLA). The preview gets this for free
// from the browser's media elements, and an export has to sound the same.

const WINDOW = 1920 // 40 ms at 48 kHz
const HOP = WINDOW / 2
const SEARCH = 480

const HANN = Float32Array.from({ length: WINDOW }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WINDOW))

/** Interleaved stereo in, interleaved stereo out. `read` returns silence outside the recording. */
export type StereoReader = (from: number, frames: number) => Promise<Float32Array>

export async function* stretch(read: StereoReader, from: number, outFrames: number, speed: number): AsyncGenerator<Float32Array> {
  const tail = new Float32Array(HOP * 2)
  let expected: Float32Array | null = null
  let produced = 0
  for (let n = 0; produced < outFrames; n++) {
    const ideal = from + Math.round(n * HOP * speed)
    const zone = await read(ideal - SEARCH, WINDOW + SEARCH * 2 + HOP)
    // Slide the next grain until it continues the waveform we just played.
    const shift = expected ? bestShift(zone, expected) : SEARCH
    const out = new Float32Array(HOP * 2)
    for (let i = 0; i < HOP; i++) {
      const head = HANN[i]!
      for (let c = 0; c < 2; c++) {
        const sample = zone[(shift + i) * 2 + c]!
        out[i * 2 + c] = (expected ? tail[i * 2 + c]! : sample * (1 - head)) + sample * head
        tail[i * 2 + c] = zone[(shift + HOP + i) * 2 + c]! * HANN[HOP + i]!
      }
    }
    expected = zone.slice((shift + HOP) * 2, (shift + WINDOW) * 2)
    const take = Math.min(HOP, outFrames - produced)
    produced += take
    yield take === HOP ? out : out.slice(0, take * 2)
  }
}

function bestShift(zone: Float32Array, expected: Float32Array): number {
  const score = (shift: number, stride: number): number => {
    let dot = 0
    let energy = 1e-9
    for (let i = 0; i < HOP; i += stride) {
      const a = zone[(shift + i) * 2]! + zone[(shift + i) * 2 + 1]!
      const b = expected[i * 2]! + expected[i * 2 + 1]!
      dot += a * b
      energy += a * a
    }
    return dot / Math.sqrt(energy)
  }
  // Coarse pass, then refine around the winner. A full search costs 10× for no audible gain.
  let best = SEARCH
  let top = -Infinity
  for (let s = 0; s <= SEARCH * 2; s += 8) {
    const v = score(s, 6)
    if (v > top) (top = v), (best = s)
  }
  const centre = best
  top = -Infinity
  for (let s = Math.max(0, centre - 8); s <= Math.min(SEARCH * 2, centre + 8); s++) {
    const v = score(s, 2)
    if (v > top) (top = v), (best = s)
  }
  return best
}
