import { registerAacEncoder } from '@mediabunny/aac-encoder'
import { GIFEncoder, applyPalette, quantize } from 'gifenc'
import {
  ALL_FORMATS, AudioSample, AudioSampleSource, canEncodeAudio, getFirstEncodableVideoCodec, Input,
  Mp4OutputFormat, Output, StreamTarget, UrlSource, VideoSample, VideoSampleSink, VideoSampleSource
} from 'mediabunny'
import type { Project } from '@shared/types'
import { Compositor } from '@/engine/compositor'
import { locate, outputDuration } from '@/engine/timeline'
import { mixdown, SAMPLE_RATE, type AudioTrack } from './audio'
import { bitrateFor, CODEC_ORDER } from './bitrate'
import type { ExportJob, FromWorker, ToWorker } from './messages'

const scope = self as unknown as {
  postMessage(message: FromWorker, transfer?: Transferable[]): void
  onmessage: ((event: MessageEvent<ToWorker>) => void) | null
  fonts: FontFaceSet
}

const AAC_FRAME = 1024
const waiting = new Map<number, () => void>()
let sequence = 0
let cancelled = false

const mediaUrl = (id: string, file: string): string => `media://${id}/${encodeURIComponent(file)}`

/** Hands a chunk to the main process and waits for the disk, so a slow drive slows the encoder down too. */
function write(position: number, data: Uint8Array<ArrayBuffer>): Promise<void> {
  const id = sequence++
  const copy = data.slice()
  return new Promise((resolve) => {
    waiting.set(id, resolve)
    scope.postMessage({ kind: 'write', sequence: id, position, data: copy }, [copy.buffer])
  })
}

async function openVideo(url: string): Promise<{ input: Input; sink: VideoSampleSink }> {
  const input = new Input({ source: new UrlSource(url), formats: ALL_FORMATS })
  const track = await input.getPrimaryVideoTrack()
  if (!track || !(await track.canDecode())) throw new Error('A recorded video file can’t be read.')
  return { input, sink: new VideoSampleSink(track) }
}

/** Walks the finished video frame by frame, decoding screen and webcam in step. */
async function renderFrames(
  job: ExportJob,
  fps: number,
  onFrame: (canvas: OffscreenCanvas, index: number, count: number) => Promise<void>
): Promise<void> {
  const { project, events, width, height } = job
  const edit = project.edit!
  const { background } = edit.look
  const image =
    background.kind === 'image'
      ? await createImageBitmap(await (await fetch(mediaUrl(project.id, background.file))).blob())
      : null
  const compositor = new Compositor(project.media, edit, events, project.platform, image)
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: job.format === 'gif' })!

  const count = Math.max(1, Math.round(outputDuration(edit.clips) * fps))
  const times = Array.from({ length: count }, (_, i) => locate(edit.clips, i / fps)!.source)
  const screen = await openVideo(mediaUrl(project.id, project.media.screen.file))
  const camera =
    project.media.camera && edit.look.camera.visible
      ? await openVideo(mediaUrl(project.id, project.media.camera.file))
      : null
  const cameraOffset = project.media.camera?.offset ?? 0
  const screenFrames = screen.sink.samplesAtTimestamps(times)
  const cameraFrames = camera?.sink.samplesAtTimestamps(times.map((t) => t - cameraOffset))

  // Draw through VideoFrames and keep the last good one, so a gap in either
  // recording shows a held frame and not a black flash.
  let screenFrame: VideoFrame | null = null
  let cameraFrame: VideoFrame | null = null
  try {
    for (let i = 0; i < count; i++) {
      if (cancelled) return
      const next = (await screenFrames.next()).value
      if (next) {
        screenFrame?.close()
        screenFrame = next.toVideoFrame()
        next.close()
      }
      const cam = cameraFrames && (await cameraFrames.next()).value
      if (cam) {
        cameraFrame?.close()
        cameraFrame = cam.toVideoFrame()
        cam.close()
      }
      compositor.draw(ctx, width, height, { output: i / fps, screen: screenFrame, camera: cameraFrame })
      await onFrame(canvas, i, count)
      if (i % 5 === 0) scope.postMessage({ kind: 'progress', fraction: i / count })
    }
  } finally {
    screenFrame?.close()
    cameraFrame?.close()
    await screenFrames.return(undefined)
    await cameraFrames?.return(undefined)
    screen.input.dispose()
    camera?.input.dispose()
    image?.close()
  }
}

function audioTracks(project: Project): AudioTrack[] {
  const { mic, system } = project.media
  const levels = project.edit!.look.audio
  const tracks: AudioTrack[] = []
  if (mic) tracks.push({ url: mediaUrl(project.id, mic.file), offset: mic.offset, gain: levels.mic })
  if (system) tracks.push({ url: mediaUrl(project.id, system.file), offset: system.offset, gain: levels.system })
  return tracks
}

async function exportMp4(job: ExportJob): Promise<void> {
  const { project, width, height, fps, quality } = job
  const bitrate = bitrateFor(width, height, fps, quality)
  const codec = await getFirstEncodableVideoCodec(CODEC_ORDER, { width, height, bitrate, frameRate: fps })
  if (!codec) throw new Error(`This computer can’t encode video at ${width} × ${height}. Choose a smaller size.`)

  const duration = outputDuration(project.edit!.clips)
  const tracks = audioTracks(project)
  const output = new Output({
    // Reserving room for the index puts it at the front, so shared links start playing before they finish loading.
    format: new Mp4OutputFormat({ fastStart: 'reserve' }),
    target: new StreamTarget(
      new WritableStream({ write: ({ position, data }) => write(position, data) }),
      { chunked: true, chunkSize: 4 * 1024 * 1024 }
    )
  })
  const video = new VideoSampleSource({ codec, bitrate, keyFrameInterval: 2, latencyMode: 'quality' })
  output.addVideoTrack(video, { frameRate: fps, maximumPacketCount: Math.ceil(duration * fps) + 16 })

  let audio: AudioSampleSource | null = null
  if (tracks.length) {
    // Windows and macOS encode AAC themselves. Elsewhere this brings its own encoder.
    if (!(await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: SAMPLE_RATE }))) registerAacEncoder()
    audio = new AudioSampleSource({ codec: 'aac', bitrate: 192_000 })
    output.addAudioTrack(audio, { maximumPacketCount: Math.ceil((duration * SAMPLE_RATE) / AAC_FRAME) + 32 })
  }
  await output.start()

  const pictures = async (): Promise<void> => {
    await renderFrames(job, fps, async (canvas, i) => {
      using sample = new VideoSample(canvas, { timestamp: i / fps, duration: 1 / fps })
      await video.add(sample)
    })
    video.close()
  }
  const sound = async (): Promise<void> => {
    if (!audio) return
    let frames = 0
    for await (const block of mixdown(project.edit!.clips, tracks)) {
      if (cancelled) break
      using sample = new AudioSample({
        data: block as Float32Array<ArrayBuffer>,
        format: 'f32',
        numberOfChannels: 2,
        sampleRate: SAMPLE_RATE,
        timestamp: frames / SAMPLE_RATE
      })
      frames += block.length / 2
      await audio.add(sample)
    }
    audio.close()
  }

  try {
    await Promise.all([pictures(), sound()])
  } catch (error) {
    await output.cancel().catch(() => undefined)
    throw error
  }
  if (cancelled) await output.cancel()
  else await output.finalize()
}

async function exportGif(job: ExportJob): Promise<void> {
  const gif = GIFEncoder({ auto: false })
  let position = 0
  const flush = async (): Promise<void> => {
    const bytes = gif.bytes() as Uint8Array<ArrayBuffer>
    await write(position, bytes)
    position += bytes.length
    gif.reset()
  }
  gif.writeHeader()
  await renderFrames(job, job.fps, async (canvas, i) => {
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, job.width, job.height)
    const palette = quantize(data, 256)
    // GIF delays are whole hundredths of a second; spread the rounding so the length stays right.
    const delay = (Math.round(((i + 1) * 100) / job.fps) - Math.round((i * 100) / job.fps)) * 10
    gif.writeFrame(applyPalette(data, palette), job.width, job.height, { palette, delay, first: i === 0, repeat: 0 })
    if (i % 20 === 19) await flush()
  })
  gif.finish()
  await flush()
}

scope.onmessage = async ({ data }) => {
  if (data.kind === 'written') {
    waiting.get(data.sequence)?.()
    waiting.delete(data.sequence)
    return
  }
  if (data.kind === 'cancel') {
    cancelled = true
    return
  }
  try {
    const font = new FontFace('Schibsted Grotesk Variable', `url(${data.fontUrl})`, { weight: '400 900' })
    scope.fonts.add(await font.load())
    await (data.format === 'mp4' ? exportMp4(data) : exportGif(data))
    if (!cancelled) scope.postMessage({ kind: 'done' })
  } catch (error) {
    scope.postMessage({ kind: 'failed', message: error instanceof Error ? error.message : String(error) })
  }
}
