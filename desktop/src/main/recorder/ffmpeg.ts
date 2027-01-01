import { execFile, spawn, type ChildProcessByStdio } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { promisify } from 'node:util'
import { app, screen } from 'electron'
import type { Rect, RecordingConfig } from '@shared/types'
import { nativeHandle } from './geometry'
import { user32 } from './win32'

// Chromium always paints the OS cursor into captured frames (its capture device
// wraps every source in DesktopAndCursorComposer), which rules out drawing our
// own. FFmpeg's capture filters can leave it out, so video goes through there
// and Chromium stays as the fallback.

const run = promisify(execFile)

const START_TIMEOUT_MS = 8000
const STOP_TIMEOUT_MS = 10000

export function ffmpegPath(): string | null {
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
  const bundled = app.isPackaged
    ? join(process.resourcesPath, 'ffmpeg', exe)
    : join(app.getAppPath(), 'vendor', `${process.platform}-${process.arch}`, exe)
  if (existsSync(bundled)) return bundled
  // Linux distributions ship a capable build, so there's nothing to bundle.
  if (process.platform === 'linux') return ['/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg'].find(existsSync) ?? null
  return null
}

/** Whether we can record here without the system cursor burnt in. */
export function supportsCleanCapture(): boolean {
  // Lets someone with a misbehaving graphics driver switch engines without a new build.
  if (process.env.SWOOPCAST_ENGINE === 'chromium') return false
  if (process.platform === 'darwin') return false
  if (process.platform === 'linux' && process.env.XDG_SESSION_TYPE === 'wayland') return false
  return ffmpegPath() !== null
}

// Near-lossless on purpose: this is the master every export is made from.
const ENCODERS: Array<{ name: string; args: string[] }> = [
  { name: 'h264_nvenc', args: ['-preset', 'p4', '-tune', 'hq', '-rc', 'vbr', '-cq', '17', '-b:v', '0'] },
  { name: 'h264_qsv', args: ['-preset', 'fast', '-global_quality', '18'] },
  { name: 'h264_amf', args: ['-quality', 'balanced', '-rc', 'cqp', '-qp_i', '17', '-qp_p', '19'] },
  { name: 'libx264', args: ['-preset', 'ultrafast', '-crf', '15'] },
  { name: 'h264_mf', args: ['-rate_control', 'quality', '-quality', '92'] },
  { name: 'libopenh264', args: ['-rc_mode', 'quality', '-b:v', '40M', '-maxrate', '60M'] }
]

let encoderPromise: Promise<{ name: string; args: string[] }> | null = null

/** FFmpeg lists encoders it was built with, not ones this GPU has, so try each for real. */
async function pickEncoder(bin: string): Promise<{ name: string; args: string[] }> {
  for (const encoder of ENCODERS) {
    try {
      await run(
        bin,
        ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=1280x720:r=30:d=0.3',
          '-vf', 'format=nv12', '-c:v', encoder.name, ...encoder.args, '-f', 'null', '-'],
        { timeout: 8000, windowsHide: true }
      )
      return encoder
    } catch {
      continue
    }
  }
  throw new Error('No working H.264 encoder was found.')
}

/** Probing takes a second or two, so do it while the person is still choosing a source. */
export function warmUpEncoder(): void {
  const bin = ffmpegPath()
  if (bin && supportsCleanCapture()) encoder(bin).catch(() => undefined)
}

function encoder(bin: string): Promise<{ name: string; args: string[] }> {
  encoderPromise ??= pickEncoder(bin).catch((error) => {
    encoderPromise = null
    throw error
  })
  return encoderPromise
}

/** Input arguments to try, best first. */
export function inputCandidates(config: RecordingConfig, region: Rect): string[][] {
  const { source, fps } = config
  const handle = nativeHandle(source.id)
  const cursor = config.plain ? 1 : 0

  if (process.platform === 'linux') {
    const display = process.env.DISPLAY ?? ':0'
    const grab = ['-f', 'x11grab', '-draw_mouse', String(cursor), '-framerate', String(fps)]
    return source.kind === 'window'
      ? [[...grab, '-window_id', handle, '-i', display]]
      : [[...grab, '-video_size', `${region.width}x${region.height}`, '-i', `${display}+${region.x},${region.y}`]]
  }

  const graph = (filter: string): string[] => ['-f', 'lavfi', '-i', `${filter},hwdownload,format=bgra`]
  const wgc = (target: string): string[] =>
    graph(`gfxcapture=${target}:capture_cursor=${cursor}:capture_border=1:display_border=0:resize_mode=scale_aspect:max_framerate=${fps}`)

  if (source.kind === 'window') return [wgc(`hwnd=${handle}`)]

  const single = screen.getAllDisplays().length === 1
  const monitor = user32()?.monitorAt(region.x + region.width / 2, region.y + region.height / 2)
  const candidates: string[][] = []
  if (monitor) candidates.push(wgc(`hmonitor=${monitor}`))
  // With several displays an index could point at the wrong one, and filming the
  // wrong screen is worse than falling back.
  if (single) {
    candidates.push(wgc('monitor_idx=0'))
    candidates.push(graph(`ddagrab=output_idx=0:draw_mouse=${cursor}:framerate=${fps}`))
  }
  return candidates
}


export class FfmpegCapture {
  private stderr = ''
  private exited: Promise<number | null>

  private constructor(
    private readonly child: ChildProcessByStdio<Writable, null, Readable>,
    readonly startEpoch: number
  ) {
    this.exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)))
    child.stderr.on('data', (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-4000)
    })
  }

  static async start(config: RecordingConfig, region: Rect, output: string): Promise<FfmpegCapture> {
    const bin = ffmpegPath()
    if (!bin) throw new Error('The capture engine is missing from this install.')
    const enc = await encoder(bin)
    let lastError: unknown = new Error('This source can’t be captured cleanly.')
    for (const input of inputCandidates(config, region)) {
      try {
        return await FfmpegCapture.launch(bin, input, enc, config.fps, output)
      } catch (error) {
        lastError = error
        console.warn('[capture] engine candidate failed:', error)
      }
    }
    throw lastError
  }

  private static launch(
    bin: string,
    input: string[],
    enc: { name: string; args: string[] },
    fps: number,
    output: string
  ): Promise<FfmpegCapture> {
    const args = [
      '-hide_banner', '-y', '-nostats',
      // Wall-clock stamps make FFmpeg print the exact time of the first frame,
      // which is what ties clicks, voice and webcam to the picture.
      '-use_wallclock_as_timestamps', '1', '-thread_queue_size', '64',
      ...input,
      '-vf', 'crop=trunc(iw/2)*2:trunc(ih/2)*2,scale=out_color_matrix=bt709:out_range=tv,format=nv12',
      '-r', String(fps), '-fps_mode', 'cfr',
      '-c:v', enc.name, ...enc.args,
      // Short GOPs keep scrubbing in the editor quick.
      '-g', String(Math.round(fps / 2)), '-bf', '0',
      '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv',
      // Matroska stays readable if the machine loses power mid-recording.
      '-f', 'matroska', '-flush_packets', '1', output
    ]
    const child = spawn(bin, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true })
    return new Promise((resolve, reject) => {
      let log = ''
      const fail = (reason: string): void => {
        cleanup()
        child.kill()
        reject(new Error(`${reason}\n${log.slice(-1200)}`))
      }
      const timer = setTimeout(() => fail('The capture engine didn’t start in time.'), START_TIMEOUT_MS)
      const onData = (chunk: Buffer): void => {
        log += chunk.toString()
        const start = /start: (\d{9,}\.\d+)/.exec(log)
        // "Press [q]" is printed once the output is open and frames are flowing.
        if (!start || !log.includes('Press [q]')) return
        cleanup()
        resolve(new FfmpegCapture(child, Number(start[1]) * 1000))
      }
      const onExit = (code: number | null): void => fail(`The capture engine stopped with code ${code}.`)
      const onError = (error: Error): void => fail(error.message)
      const cleanup = (): void => {
        clearTimeout(timer)
        child.stderr.off('data', onData)
        child.off('exit', onExit)
        child.off('error', onError)
      }
      child.stderr.on('data', onData)
      child.once('exit', onExit)
      child.once('error', onError)
    })
  }

  /** Fires if the capture dies on its own, e.g. the recorded window was closed. */
  onUnexpectedExit(listener: (log: string) => void): void {
    this.child.once('exit', () => listener(this.stderr))
  }

  async stop(): Promise<void> {
    // Typing `q` lets FFmpeg flush the encoder and write the seek index.
    this.child.stdin.on('error', () => undefined)
    this.child.stdin.write('q')
    const timer = setTimeout(() => this.child.kill(), STOP_TIMEOUT_MS)
    await this.exited
    clearTimeout(timer)
  }

  kill(): void {
    this.child.kill()
  }
}
