import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { open, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import type { HudSession } from '@shared/ipc'
import type {
  InputLog,
  Platform,
  Project,
  ProjectMedia,
  Rect,
  RecordedTrack,
  RecorderState,
  RecordingConfig,
  TrackName
} from '@shared/types'
import { createProjectDir, deleteProject, writeEvents, writeProject } from '../projects'
import { canHideFromCapture, createHudWindow, runCountdown } from '../windows'
import { FfmpegCapture, supportsCleanCapture } from './ffmpeg'
import { bringUp, CaptureRegion, ownWindowRect } from './geometry'
import { InputRecorder } from './input'
import { probeVideo } from './probe'

const FILES: Record<TrackName, string> = {
  screen: 'screen.mkv',
  camera: 'camera.mkv',
  mic: 'mic.webm',
  system: 'system.webm'
}

const NO_INPUT: InputLog = { moves: [], buttons: [], wheel: [], keys: [], typing: [] }

const HUD_TIMEOUT_MS = 30_000

/**
 * One recording, start to finish. The screen comes from the native engine; the
 * webcam, microphone and system audio are recorded by the HUD window, since
 * only a renderer can open those. All of it is tied together by wall-clock
 * start times.
 */
export class RecordingSession extends EventEmitter<{
  state: [RecorderState]
  saved: [string]
}> {
  readonly id = randomUUID()
  private state: RecorderState = { phase: 'preparing', startedAt: null, error: null }
  private hud: BrowserWindow | null = null
  private capture: FfmpegCapture | null = null
  private region: CaptureRegion | null = null
  private input: InputRecorder | null = null
  private files = new Map<TrackName, Promise<FileHandle>>()
  private dir = ''
  private recordScreenInHud: boolean
  private hudReady = Promise.withResolvers<void>()
  private hudBegan = Promise.withResolvers<void>()
  private hudTracks = Promise.withResolvers<RecordedTrack[]>()
  private ending = false

  constructor(readonly config: RecordingConfig) {
    super()
    this.recordScreenInHud = !supportsCleanCapture()
    // Either can settle before anyone awaits it, and a bare rejection would crash the process.
    this.hudReady.promise.catch(() => undefined)
    this.hudBegan.promise.catch(() => undefined)
    this.hudTracks.promise.catch(() => undefined)
  }

  get current(): RecorderState {
    return this.state
  }

  get hudSession(): HudSession {
    return { config: this.config, recordScreen: this.recordScreenInHud }
  }

  private setState(patch: Partial<RecorderState>): void {
    this.state = { ...this.state, ...patch }
    this.emit('state', this.state)
    if (this.hud && !this.hud.isDestroyed()) this.hud.webContents.send('recorder:state', this.state)
  }

  async start(): Promise<void> {
    try {
      this.dir = await createProjectDir(this.id)
      await bringUp(this.config.source)
      this.region = await CaptureRegion.locate(this.config.source)

      // Ask for microphone and camera before the countdown, so a denied
      // permission shows up now and not after the take.
      await this.openHud()

      this.setState({ phase: 'countdown' })
      await runCountdown(this.config.source.displayId, this.config.countdown)
      if (this.ending) return

      await this.beginCapture()
      this.region.track()
      this.setState({ phase: 'recording', startedAt: Date.now() })
    } catch (error) {
      await this.discard()
      this.setState({ phase: 'idle', error: messageOf(error) })
      throw error
    }
  }

  private async openHud(): Promise<void> {
    this.hud = createHudWindow(this.config.source.displayId)
    this.hud.webContents.on('render-process-gone', () => {
      this.hudReady.reject(new Error('The recording bar crashed.'))
      this.hudBegan.reject(new Error('The recording bar crashed.'))
      this.hudTracks.resolve([])
    })
    await withTimeout(this.hudReady.promise, HUD_TIMEOUT_MS, 'The microphone or camera didn’t respond.')
    // Linux can't exclude a window from capture, so the bar stays hidden there
    // and the tray icon and shortcut do the stopping.
    if (canHideFromCapture) this.hud.showInactive()
  }

  private async beginCapture(): Promise<void> {
    const region = this.region!
    if (!this.config.plain) {
      this.input = new InputRecorder({
        region,
        captureTypedText: this.config.captureTypedText,
        ownWindows: () => this.hudRect()
      })
      this.input.start()
    }

    if (!this.recordScreenInHud) {
      try {
        this.capture = await FfmpegCapture.start(this.config, region.initial, join(this.dir, FILES.screen))
        this.capture.onUnexpectedExit(() => {
          // Closing the recorded window ends its capture. Keep what was filmed.
          if (!this.ending) void this.stop(false)
        })
      } catch (error) {
        console.warn('[session] native capture unavailable, recording through Chromium:', error)
        this.recordScreenInHud = true
      }
    }
    // By now the HUD has opened its devices. If the native engine has just
    // failed, this is where the HUD learns that it has to film the screen too.
    this.hud?.webContents.send('hud:command', this.recordScreenInHud ? 'begin-with-screen' : 'begin')
    await withTimeout(this.hudBegan.promise, HUD_TIMEOUT_MS, 'The recording didn’t start in time.')
  }

  private hudRect(): Rect[] {
    if (!this.hud || this.hud.isDestroyed() || !this.hud.isVisible()) return []
    return [ownWindowRect(this.hud.getBounds())]
  }

  acceptHudReady(error: string | null): void {
    if (error) this.hudReady.reject(new Error(error))
    else this.hudReady.resolve()
  }

  acceptHudBegan(error: string | null): void {
    if (error) this.hudBegan.reject(new Error(error))
    else this.hudBegan.resolve()
  }

  acceptHudFinished(tracks: RecordedTrack[]): void {
    this.hudTracks.resolve(tracks)
  }

  async writeTrack(track: TrackName, position: number, data: Uint8Array): Promise<void> {
    const name = FILES[track]
    if (!name || !Number.isSafeInteger(position) || position < 0) throw new Error('Bad track write')
    let handle = this.files.get(track)
    if (!handle) {
      handle = open(join(this.dir, name), 'w')
      this.files.set(track, handle)
    }
    await (await handle).write(data, 0, data.byteLength, position)
  }

  async stop(viaShortcut: boolean): Promise<void> {
    if (this.ending || this.state.phase !== 'recording') return
    this.ending = true
    this.setState({ phase: 'finishing' })
    try {
      this.input?.stop()
      this.region?.release()
      this.hud?.webContents.send('hud:command', 'finish')
      const [tracks] = await Promise.all([
        withTimeout(this.hudTracks.promise, HUD_TIMEOUT_MS, 'The audio and webcam files didn’t finish saving.'),
        this.capture?.stop()
      ])
      await this.closeFiles()
      await this.save(tracks, viaShortcut)
      this.closeHud()
      this.setState({ phase: 'idle', error: null })
      this.emit('saved', this.id)
    } catch (error) {
      await this.discard()
      this.setState({ phase: 'idle', error: messageOf(error) })
    }
  }

  async cancel(): Promise<void> {
    if (this.ending) return
    await this.discard()
    this.setState({ phase: 'idle', error: null })
  }

  private async save(tracks: RecordedTrack[], viaShortcut: boolean): Promise<void> {
    const byName = new Map(tracks.map((t) => [t.track, t]))
    const screenEpoch = this.capture?.startEpoch ?? byName.get('screen')?.startEpoch
    if (!screenEpoch) throw new Error('No video was captured.')

    const video = await probeVideo(join(this.dir, FILES.screen))
    const offset = (t: RecordedTrack): number => (t.startEpoch - screenEpoch) / 1000
    const media: ProjectMedia = {
      screen: {
        file: FILES.screen,
        width: video.width,
        height: video.height,
        fps: this.config.fps,
        duration: video.duration,
        cursorBaked: this.capture === null || this.config.plain
      }
    }
    const camera = byName.get('camera')
    if (camera?.width && camera.height) {
      media.camera = { file: FILES.camera, width: camera.width, height: camera.height, offset: offset(camera) }
    }
    const mic = byName.get('mic')
    if (mic) media.mic = { file: FILES.mic, offset: offset(mic) }
    const system = byName.get('system')
    if (system) media.system = { file: FILES.system, offset: offset(system) }

    const createdAt = Date.now()
    const project: Project = {
      version: 1,
      id: this.id,
      title: titleFor(this.config, createdAt),
      createdAt,
      platform: process.platform as Platform,
      plain: this.config.plain,
      media,
      edit: null
    }
    await writeEvents(this.id, this.input?.collect(screenEpoch, video.duration, viaShortcut) ?? NO_INPUT)
    await writeProject(project)
  }

  private async closeFiles(): Promise<void> {
    await Promise.all([...this.files.values()].map(async (h) => (await h).close().catch(() => undefined)))
    this.files.clear()
  }

  private closeHud(): void {
    if (this.hud && !this.hud.isDestroyed()) this.hud.destroy()
    this.hud = null
  }

  private async discard(): Promise<void> {
    this.ending = true
    this.input?.stop()
    this.region?.release()
    this.capture?.kill()
    this.closeHud()
    await this.closeFiles()
    await deleteProject(this.id).catch(() => undefined)
  }
}

function titleFor(config: RecordingConfig, at: number): string {
  const day = new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  const subject = config.source.kind === 'window' ? config.source.name.slice(0, 48) : 'Screen'
  return `${subject}, ${day}`
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message.split('\n')[0]! : String(error)
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  const { promise: expired, reject } = Promise.withResolvers<never>()
  const timer = setTimeout(() => reject(new Error(message)), ms)
  return Promise.race([promise, expired]).finally(() => clearTimeout(timer))
}
