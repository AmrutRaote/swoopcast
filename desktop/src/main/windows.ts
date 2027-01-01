import { join } from 'node:path'
import { app, BrowserWindow, nativeTheme, screen, shell } from 'electron'
import { displayFor } from './recorder/geometry'

const preload = join(import.meta.dirname, '../preload/index.cjs')
const devUrl = process.env.ELECTRON_RENDERER_URL

function load(win: BrowserWindow, route: string): void {
  void win.loadURL(`${devUrl ?? 'app://swoopcast/index.html'}#${route}`)
}

const webPreferences: Electron.WebPreferences = {
  preload,
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  // The recording bar has to keep encoding while it's hidden or covered.
  backgroundThrottling: false
}

function lockNavigation(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event) => event.preventDefault())
}

/** Matches the page, so there's no flash of the wrong colour while it loads or resizes. */
const benchColour = (): string => (nativeTheme.shouldUseDarkColors ? '#151c28' : '#e6eaee')

export function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 420,
    minHeight: 560,
    show: false,
    title: `Swoopcast ${app.getVersion()}`,
    backgroundColor: benchColour(),
    autoHideMenuBar: true,
    webPreferences
  })
  lockNavigation(win)
  win.once('ready-to-show', () => win.show())
  // The page would otherwise rename the window to its own title and drop the version.
  win.on('page-title-updated', (event) => event.preventDefault())
  const repaint = (): void => win.setBackgroundColor(benchColour())
  nativeTheme.on('updated', repaint)
  win.on('closed', () => nativeTheme.off('updated', repaint))
  load(win, '/')
  return win
}

/** True where the OS can keep our recording bar out of the picture. */
export const canHideFromCapture = process.platform !== 'linux'

export function createHudWindow(displayId: string): BrowserWindow {
  const { workArea } = displayFor(displayId)
  const width = 320
  const height = 84
  const win = new BrowserWindow({
    width,
    height,
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: workArea.y + workArea.height - height - 16,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    title: 'Swoopcast recording bar',
    webPreferences
  })
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setContentProtection(true)
  lockNavigation(win)
  load(win, '/hud')
  return win
}

/** Full-screen 3-2-1 on the display about to be recorded. Resolves once it's off screen. */
export async function runCountdown(displayId: string, seconds: number): Promise<void> {
  if (seconds === 0) return
  const { bounds } = displayId ? displayFor(displayId) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const win = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    focusable: false,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    title: 'Swoopcast countdown',
    webPreferences
  })
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setIgnoreMouseEvents(true)
  load(win, `/countdown/${seconds}`)
  await new Promise<void>((resolve) => win.once('ready-to-show', resolve))
  win.showInactive()
  await new Promise((resolve) => setTimeout(resolve, seconds * 1000))
  win.destroy()
  // One compositor pass, so the last number isn't the first frame of the video.
  await new Promise((resolve) => setTimeout(resolve, 80))
}
