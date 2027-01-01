import { ALL_FORMATS, AudioSampleSink, Input, UrlSource } from 'mediabunny'
import type { Clip } from '@shared/types'
import { clipLength } from '@/engine/timeline'
import { stretch } from '@/engine/stretch'

export const SAMPLE_RATE = 48_000
const BLOCK = SAMPLE_RATE / 2
const EDGE_FADE = 240 // 5 ms: cutting a waveform mid-swing makes a click

export interface AudioTrack {
  url: string
  /** Seconds between the first video frame and this track's first sample. */
  offset: number
  gain: number
}

/** Reads a recorded track as 48 kHz stereo at any position, decoding forwards and keeping a short history. */
class TrackReader {
  private buffer = new Float32Array(0)
  private start = 0
  private iterator: AsyncGenerator<import('mediabunny').AudioSample, void, unknown> | null = null
  private done = false

  private constructor(
    private readonly input: Input,
    private readonly sink: AudioSampleSink,
    readonly gain: number,
    private readonly offsetFrames: number
  ) {}

  static async open(track: AudioTrack): Promise<TrackReader | null> {
    const input = new Input({ source: new UrlSource(track.url), formats: ALL_FORMATS })
    const audio = await input.getPrimaryAudioTrack()
    if (!audio || !(await audio.canDecode())) {
      input.dispose()
      return null
    }
    return new TrackReader(input, new AudioSampleSink(audio), track.gain, Math.round(track.offset * SAMPLE_RATE))
  }

  close(): void {
    void this.iterator?.return(undefined)
    this.input.dispose()
  }

  async addInto(out: Float32Array, sourceFrom: number, frames: number): Promise<void> {
    const from = sourceFrom - this.offsetFrames
    const end = this.start + this.buffer.length / 2
    // Jumped back past the history, or far ahead across a cut: start decoding afresh.
    if (!this.iterator || from < this.start || from > end + SAMPLE_RATE * 2) await this.seek(from)
    while (!this.done && this.start + this.buffer.length / 2 < from + frames) await this.pull()

    const first = Math.max(from, this.start)
    const last = Math.min(from + frames, this.start + this.buffer.length / 2)
    for (let f = first; f < last; f++) {
      const i = (f - this.start) * 2
      const o = (f - from) * 2
      out[o] = out[o]! + this.buffer[i]! * this.gain
      out[o + 1] = out[o + 1]! + this.buffer[i + 1]! * this.gain
    }
    this.forget(from - SAMPLE_RATE)
  }

  private async seek(frame: number): Promise<void> {
    await this.iterator?.return(undefined)
    this.start = Math.max(0, frame)
    this.buffer = new Float32Array(0)
    this.done = false
    this.iterator = this.sink.samples(this.start / SAMPLE_RATE)
  }

  private async pull(): Promise<void> {
    const { value: sample, done } = await this.iterator!.next()
    if (done || !sample) {
      this.done = true
      return
    }
    const channels = sample.numberOfChannels
    const planes = Array.from({ length: Math.min(channels, 2) }, (_, planeIndex) => {
      const plane = new Float32Array(sample.numberOfFrames)
      sample.copyTo(plane, { planeIndex, format: 'f32-planar' })
      return plane
    })
    const ratio = sample.sampleRate / SAMPLE_RATE
    const frames = Math.round(sample.numberOfFrames / ratio)
    // Place by timestamp so gaps in the recording stay gaps instead of sliding everything earlier.
    const at = Math.round(sample.timestamp * SAMPLE_RATE)
    const offset = Math.max(0, at - this.start)
    const skip = Math.max(0, this.start - at)
    const needed = (offset + Math.max(0, frames - skip)) * 2
    if (needed > this.buffer.length) {
      const grown = new Float32Array(needed)
      grown.set(this.buffer)
      this.buffer = grown
    }
    const left = planes[0]!
    const right = planes[1] ?? left
    for (let f = skip; f < frames; f++) {
      const i = Math.min(Math.round(f * ratio), left.length - 1)
      const o = (offset + f - skip) * 2
      this.buffer[o] = left[i]!
      this.buffer[o + 1] = right[i]!
    }
    sample.close()
  }

  private forget(before: number): void {
    // Trim in large steps; copying on every read would cost more than it saves.
    const drop = before - this.start
    if (drop < SAMPLE_RATE * 2) return
    this.buffer = this.buffer.slice(drop * 2)
    this.start = before
  }
}

/** The finished soundtrack, block by block, with cuts, speed, mutes and levels applied. */
export async function* mixdown(clips: Clip[], tracks: AudioTrack[]): AsyncGenerator<Float32Array> {
  const readers = (await Promise.all(tracks.filter((t) => t.gain > 0).map(TrackReader.open))).filter((r) => r !== null)
  const read = async (from: number, frames: number): Promise<Float32Array> => {
    const out = new Float32Array(frames * 2)
    for (const reader of readers) await reader.addInto(out, from, frames)
    return out
  }

  try {
    let position = 0
    let written = 0
    for (const clip of clips) {
      position += clipLength(clip)
      // Round the running total, not each clip, or many cuts would drift out of sync.
      const frames = Math.round(position * SAMPLE_RATE) - written
      let done = 0
      const finish = (block: Float32Array): Float32Array => {
        const count = block.length / 2
        for (let i = 0; i < count; i++) {
          const edge = Math.min(done + i, frames - 1 - done - i)
          const k = edge < EDGE_FADE ? edge / EDGE_FADE : 1
          block[i * 2] = limit(block[i * 2]! * k)
          block[i * 2 + 1] = limit(block[i * 2 + 1]! * k)
        }
        done += count
        return block
      }
      const start = Math.round(clip.start * SAMPLE_RATE)
      if (clip.muted || !readers.length) {
        while (done < frames) yield finish(new Float32Array(Math.min(BLOCK, frames - done) * 2))
      } else if (Math.abs(clip.speed - 1) < 1e-3) {
        while (done < frames) yield finish(await read(start + done, Math.min(BLOCK, frames - done)))
      } else {
        for await (const block of stretch(read, start, frames, clip.speed)) yield finish(block)
      }
      written += frames
    }
  } finally {
    readers.forEach((r) => r.close())
  }
}

/** Voice plus system sound can add up past full scale. Round the peaks off so they don't crackle. */
function limit(v: number): number {
  const a = Math.abs(v)
  return a < 0.8 ? v : Math.sign(v) * (0.8 + 0.2 * Math.tanh((a - 0.8) / 0.2))
}
