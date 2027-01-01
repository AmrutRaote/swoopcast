import {
  getFirstEncodableVideoCodec, MediaStreamAudioTrackSource, MediaStreamVideoTrackSource, MkvOutputFormat, Output,
  StreamTarget, WebMOutputFormat
} from 'mediabunny'
import type { HudSession } from '@shared/ipc'
import type { RecordedTrack, TrackName } from '@shared/types'

const now = (): number => performance.timeOrigin + performance.now()

interface ActiveTrack {
  output: Output
  info: RecordedTrack
}

/** Opens the camera, microphone and system audio for one take and streams each to its own file. */
export class TrackRecorder {
  readonly camera: MediaStream | null = null
  private readonly streams: Partial<Record<TrackName, MediaStreamTrack>> = {}
  private readonly context = new AudioContext({ sampleRate: 48_000, latencyHint: 'playback' })
  private readonly meter = new AnalyserNode(this.context, { fftSize: 512 })
  private active: ActiveTrack[] = []

  private constructor(private readonly session: HudSession) {}

  static async open(session: HudSession): Promise<TrackRecorder> {
    const recorder = new TrackRecorder(session)
    try {
      await recorder.acquire()
      return recorder
    } catch (error) {
      recorder.release()
      throw error
    }
  }

  private async acquire(): Promise<void> {
    const { config, recordScreen } = this.session
    if (config.cameraDeviceId) {
      const stream = await navigator.mediaDevices
        .getUserMedia({
          video: {
            deviceId: { exact: config.cameraDeviceId },
            width: { ideal: 1280 },
            height: { ideal: 720 },
            frameRate: { ideal: 30 }
          }
        })
        .catch(explain('camera'))
      ;(this as { camera: MediaStream | null }).camera = stream
      this.streams.camera = stream.getVideoTracks()[0]
    }
    if (config.micDeviceId) {
      const stream = await navigator.mediaDevices
        .getUserMedia({ audio: { deviceId: { exact: config.micDeviceId }, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
        .catch(explain('microphone'))
      this.streams.mic = this.steady(stream, true)
    }
    if (config.systemAudio || recordScreen) await this.openDisplay(recordScreen, config.systemAudio)
  }

  private async openDisplay(keepVideo: boolean, withSound: boolean): Promise<void> {
    const { config } = this.session
    try {
      const display = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: config.fps, max: config.fps } },
        audio: withSound
          ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
          : false
      })
      const audio = display.getAudioTracks()[0]
      if (audio) this.streams.system = this.steady(new MediaStream([audio]), false)
      const video = display.getVideoTracks()[0]
      // Sound can only be asked for along with a picture, so drop the picture when the native engine has it.
      if (keepVideo) this.streams.screen = video
      else video?.stop()
    } catch (error) {
      if (keepVideo) throw new Error('That screen or window couldn’t be recorded. Look again and pick another one.', { cause: error })
      console.warn('[hud] recording without system audio:', error)
    }
  }

  /**
   * Loopback audio simply stops arriving while nothing plays. Passing it through
   * an audio graph fills those gaps with silence, which keeps it in sync.
   */
  private steady(stream: MediaStream, metered: boolean): MediaStreamTrack {
    const source = this.context.createMediaStreamSource(stream)
    const out = new MediaStreamAudioDestinationNode(this.context, { channelCount: 2 })
    source.connect(out)
    if (metered) source.connect(this.meter)
    return out.stream.getAudioTracks()[0]!
  }

  /** Microphone loudness from 0 to 1. */
  level(): number {
    const data = new Float32Array(this.meter.fftSize)
    this.meter.getFloatTimeDomainData(data)
    return Math.min(1, Math.sqrt(data.reduce((sum, v) => sum + v * v, 0) / data.length) * 6)
  }

  get hasMic(): boolean {
    return Boolean(this.streams.mic)
  }

  /** `withScreen` is set when the native engine failed after this was opened, so the picture is ours to record. */
  async begin(withScreen: boolean): Promise<void> {
    if (withScreen && !this.streams.screen) await this.openDisplay(true, false)
    await this.context.resume()
    const entries = Object.entries(this.streams) as Array<[TrackName, MediaStreamTrack]>
    this.active = await Promise.all(entries.map(([name, track]) => this.record(name, track)))
  }

  private async record(name: TrackName, track: MediaStreamTrack): Promise<ActiveTrack> {
    const writable = new WritableStream<{ data: Uint8Array; position: number }>({
      write: ({ data, position }) => window.swoop.hudWrite(name, position, data)
    })
    const info: RecordedTrack = { track: name, startEpoch: 0 }
    const isVideo = track.kind === 'video'
    const output = new Output({
      format: isVideo ? new MkvOutputFormat() : new WebMOutputFormat(),
      target: new StreamTarget(writable, { chunked: true, chunkSize: 1024 * 1024 })
    })
    if (isVideo) {
      const { width = 1280, height = 720 } = track.getSettings()
      const bitrate = name === 'screen' ? 30_000_000 : 6_000_000
      const codec = (await getFirstEncodableVideoCodec(['avc', 'vp9', 'vp8'], { width, height, bitrate })) ?? 'vp8'
      const source = new MediaStreamVideoTrackSource(track as MediaStreamVideoTrack, {
        codec,
        bitrate,
        keyFrameInterval: 0.5,
        latencyMode: 'realtime',
        sizeChangeBehavior: 'contain'
      })
      output.addVideoTrack(source)
      Object.assign(info, { width, height })
    } else {
      output.addAudioTrack(
        new MediaStreamAudioTrackSource(track as MediaStreamAudioTrack, { codec: 'opus', bitrate: 160_000 })
      )
    }
    await output.start()
    info.startEpoch = now()
    return { output, info }
  }

  async finish(): Promise<RecordedTrack[]> {
    await Promise.all(this.active.map(({ output }) => output.finalize()))
    this.release()
    return this.active.map(({ info }) => info)
  }

  release(): void {
    for (const track of Object.values(this.streams)) track?.stop()
    this.camera?.getTracks().forEach((t) => t.stop())
    if (this.context.state !== 'closed') void this.context.close()
  }
}

function explain(device: 'camera' | 'microphone'): (error: unknown) => never {
  return (error) => {
    const name = error instanceof DOMException ? error.name : ''
    if (name === 'NotAllowedError') throw new Error(`Your system is blocking the ${device}. Allow it in privacy settings, then try again.`)
    if (name === 'NotReadableError') throw new Error(`Another app is using the ${device}. Close it, then try again.`)
    if (name === 'NotFoundError' || name === 'OverconstrainedError') throw new Error(`That ${device} isn’t connected any more. Choose another one.`)
    throw new Error(`The ${device} couldn’t be opened.`)
  }
}
