import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { screen } from 'electron'
import type { CaptureSource, Rect } from '@shared/types'
import { user32 } from './win32'

const run = promisify(execFile)

/** Electron ids look like `window:<native handle>:<n>`. */
export function nativeHandle(sourceId: string): string {
  return sourceId.split(':')[1] ?? ''
}

export function displayFor(displayId: string): Electron.Display {
  return screen.getAllDisplays().find((d) => String(d.id) === displayId) ?? screen.getPrimaryDisplay()
}

/**
 * Display bounds in the coordinate space the input hook reports: physical
 * pixels on Windows and X11, points on macOS.
 */
export function displayRect(display: Electron.Display): Rect {
  if (process.platform === 'win32') return screen.dipToScreenRect(null, display.bounds)
  if (process.platform === 'darwin') return display.bounds
  const { x, y, width, height } = display.bounds
  const k = display.scaleFactor
  return { x: x * k, y: y * k, width: width * k, height: height * k }
}

/** A DIP rectangle (one of our own windows) in the input hook's space. */
export function ownWindowRect(bounds: Rect): Rect {
  if (process.platform === 'win32') return screen.dipToScreenRect(null, bounds)
  if (process.platform === 'darwin') return bounds
  const k = screen.getDisplayMatching(bounds).scaleFactor
  return { x: bounds.x * k, y: bounds.y * k, width: bounds.width * k, height: bounds.height * k }
}

const MAC_BOUNDS_SCRIPT = `
ObjC.import('CoreGraphics');
function run(argv) {
  const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1 << 3, Number(argv[0]))));
  return JSON.stringify(list && list[0] ? list[0].kCGWindowBounds : null);
}`

async function windowRect(sourceId: string): Promise<Rect | null> {
  const handle = nativeHandle(sourceId)
  if (!/^\d+$/.test(handle)) return null
  try {
    if (process.platform === 'win32') return user32()?.windowRect(BigInt(handle)) ?? null
    if (process.platform === 'darwin') {
      const { stdout } = await run('osascript', ['-l', 'JavaScript', '-e', MAC_BOUNDS_SCRIPT, handle])
      const b = JSON.parse(stdout) as { X: number; Y: number; Width: number; Height: number } | null
      return b && { x: b.X, y: b.Y, width: b.Width, height: b.Height }
    }
    const { stdout } = await run('xwininfo', ['-id', handle])
    const read = (label: string): number => Number(new RegExp(`${label}:\\s+(-?\\d+)`).exec(stdout)?.[1] ?? NaN)
    const rect = {
      x: read('Absolute upper-left X'),
      y: read('Absolute upper-left Y'),
      width: read('Width'),
      height: read('Height')
    }
    return Object.values(rect).every(Number.isFinite) ? rect : null
  } catch (error) {
    if (process.platform === 'linux' && (error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error('Recording a single window needs the xwininfo tool. Install the x11-utils package, or record the whole screen.')
    }
    return null
  }
}

/** Keeps the on-screen rectangle of the thing being captured up to date while it's recorded. */
export class CaptureRegion {
  private rect: Rect
  private timer: NodeJS.Timeout | null = null
  private polling = false

  private constructor(
    private readonly source: Pick<CaptureSource, 'id' | 'kind'>,
    readonly initial: Rect
  ) {
    this.rect = initial
  }

  static async locate(source: Pick<CaptureSource, 'id' | 'kind' | 'displayId'>): Promise<CaptureRegion> {
    if (source.kind === 'screen') return new CaptureRegion(source, displayRect(displayFor(source.displayId)))
    const rect = await windowRect(source.id)
    if (!rect) throw new Error('That window is minimised or closed. Bring it back on screen and try again.')
    return new CaptureRegion(source, rect)
  }

  track(): void {
    if (this.source.kind === 'screen') return
    // Shelling out is slow on macOS and Linux, so poll there less often.
    const interval = process.platform === 'win32' ? 100 : 400
    this.timer = setInterval(async () => {
      if (this.polling) return
      this.polling = true
      this.rect = (await windowRect(this.source.id).catch(() => null)) ?? this.rect
      this.polling = false
    }, interval)
  }

  release(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Global position to a 0..1 position inside the captured frame. */
  normalise(x: number, y: number): { x: number; y: number } {
    return normaliseInto(this.rect, this.initial, x, y)
  }
}

/**
 * A window can be resized mid-recording, but the video keeps its first size:
 * the engine scales the window to fit and centres it. Do the same maths here so
 * clicks still land on the right pixel.
 */
export function normaliseInto(current: Rect, initial: Rect, x: number, y: number): { x: number; y: number } {
  const scale = Math.min(initial.width / current.width, initial.height / current.height)
  const padX = (initial.width - current.width * scale) / 2
  const padY = (initial.height - current.height * scale) / 2
  return {
    x: ((x - current.x) * scale + padX) / initial.width,
    y: ((y - current.y) * scale + padY) / initial.height
  }
}
