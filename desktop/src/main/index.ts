import { join } from 'node:path'
import {
  app, BrowserWindow, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme,
  session, shell, systemPreferences, Tray
} from 'electron'
import type { Project, RecordedTrack, RecorderState, RecordingConfig, Settings, TrackName } from '@shared/types'
import { discardExport, exportPath, finishExport, openExport, writeExport } from './exports'
import * as projects from './projects'
import { registerSchemes, serveSchemes } from './protocol'
import { warmUpEncoder } from './recorder/ffmpeg'
import { nativeHandle } from './recorder/geometry'
import { RecordingSession } from './recorder/session'
import { listSources, permissionReport } from './recorder/sources'
import { currentSettings, loadSettings, shareToken, updateSettings } from './settings'
import { uploadShare, type ShareMeta } from './share'
import { trayIcon } from './trayIcon'
import { createMainWindow } from './windows'

const IDLE: RecorderState = { phase: 'idle', startedAt: null, error: null }

let mainWindow: BrowserWindow | null = null
let recording: RecordingSession | null = null
let tray: Tray | null = null

registerSchemes()
if (!app.requestSingleInstanceLock()) app.quit()

function showMain(): BrowserWindow {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createMainWindow()
    mainWindow.on('closed', () => (mainWindow = null))
  } else {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
  }
  return mainWindow
}

const tell = (channel: string, payload: unknown): void => mainWindow?.webContents.send(channel, payload)

// ------------------------------------------------------------- recording

async function startRecording(config: RecordingConfig): Promise<void> {
  if (recording) throw new Error('A recording is already running.')
  const take = new RecordingSession(config)
  recording = take

  take.on('state', (state) => {
    tell('recorder:state', state)
    if (state.phase === 'idle') {
      recording = null
      leaveRecordingMode()
    }
  })
  take.on('saved', (id) => tell('recorder:saved', id))

  const { source: _source, ...lastRecording } = config
  await updateSettings({ lastRecording })
  enterRecordingMode()
  await take.start()
}

function enterRecordingMode(): void {
  mainWindow?.hide()
  tray = new Tray(nativeImage.createFromDataURL(trayIcon))
  tray.setToolTip('Swoopcast is recording')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Stop recording', click: () => void recording?.stop(false) },
      { label: 'Discard recording', click: () => void recording?.cancel() }
    ])
  )
  tray.on('click', () => void recording?.stop(false))
  // Another app may own the shortcut. The bar and the tray still work, so carry on.
  if (!globalShortcut.register(currentSettings().stopShortcut, () => void recording?.stop(true))) {
    console.warn('[shortcut] already taken by another app')
  }
}

function leaveRecordingMode(): void {
  globalShortcut.unregisterAll()
  tray?.destroy()
  tray = null
  showMain()
}

/** Only our own pages may use the camera, microphone and screen. */
function guardPermissions(): void {
  const trusted = (url: string): boolean =>
    url.startsWith('app://swoopcast') ||
    Boolean(process.env.ELECTRON_RENDERER_URL && url.startsWith(process.env.ELECTRON_RENDERER_URL))
  const allowed = new Set(['media', 'display-capture', 'clipboard-sanitized-write'])
  session.defaultSession.setPermissionRequestHandler((_wc, permission, done, details) =>
    done(allowed.has(permission) && trusted(details.requestingUrl))
  )
  session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => allowed.has(permission) && trusted(origin))

  // Reached for system audio, and for video too when the native engine can't run.
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    const wanted = recording?.config.source
    const filming = recording?.hudSession.recordScreen ?? false
    desktopCapturer
      .getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } })
      .then((sources) => {
        const match = sources.find((s) => wanted && s.id.startsWith(wanted.kind) && nativeHandle(s.id) === nativeHandle(wanted.id))
        // For sound alone any source will do. For the picture, refusing beats filming the wrong window.
        const video = match ?? (filming ? undefined : sources[0])
        if (!video) return callback({})
        callback(request.audioRequested && process.platform !== 'linux' ? { video, audio: 'loopback' } : { video })
      })
      .catch(() => callback({}))
  })
}

// ------------------------------------------------------------------- ipc

function wireIpc(): void {
  const handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => R): void => {
    ipcMain.handle(channel, (_event, ...args) => fn(...(args as A)))
  }

  handle('sources:list', listSources)
  handle('permissions:report', permissionReport)
  handle('permissions:open', (which: 'screen' | 'input') => {
    if (process.platform !== 'darwin') return
    if (which === 'input') systemPreferences.isTrustedAccessibilityClient(true)
    const pane = which === 'screen' ? 'Privacy_ScreenCapture' : 'Privacy_Accessibility'
    return shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`)
  })

  handle('recorder:start', startRecording)
  handle('recorder:stop', () => recording?.stop(false))
  handle('recorder:cancel', () => recording?.cancel())
  handle('recorder:get', () => recording?.current ?? IDLE)
  handle('hud:session', () => recording?.hudSession)
  handle('hud:ready', (error: string | null) => recording?.acceptHudReady(error))
  handle('hud:began', (error: string | null) => recording?.acceptHudBegan(error))
  handle('hud:write', (track: TrackName, position: number, data: Uint8Array) =>
    recording?.writeTrack(track, position, data)
  )
  handle('hud:finished', (tracks: RecordedTrack[]) => recording?.acceptHudFinished(tracks))

  handle('projects:list', projects.listProjects)
  handle('projects:load', projects.loadProject)
  handle('projects:save', (project: Project) => projects.writeProject(project))
  handle('projects:delete', projects.deleteProject)
  handle('projects:thumbnail', projects.saveThumbnail)
  handle('projects:background', async (id: string) => {
    const picked = await dialog.showOpenDialog(mainWindow!, {
      title: 'Choose a background image',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
    })
    return picked.filePaths[0] ? projects.importBackground(id, picked.filePaths[0]) : null
  })

  handle('export:begin', async (name: string, extension: 'mp4' | 'gif') => {
    const safe = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').trim() || 'Recording'
    const picked = await dialog.showSaveDialog(mainWindow!, {
      title: 'Save video',
      defaultPath: join(app.getPath('videos'), `${safe}.${extension}`),
      filters: [{ name: extension.toUpperCase(), extensions: [extension] }]
    })
    return picked.filePath ? openExport(picked.filePath) : null
  })
  handle('export:begin-share', () => openExport(null))
  handle('export:write', writeExport)
  handle('export:finish', finishExport)
  handle('export:abort', discardExport)
  handle('export:reveal', (id: string) => shell.showItemInFolder(exportPath(id)))

  handle('share:upload', async (ticketId: string, projectId: string, meta: ShareMeta) => {
    const url = currentSettings().shareServerUrl
    const token = await shareToken()
    if (!url || !token) throw new Error('Add your share server in Settings first.')
    try {
      const link = await uploadShare(exportPath(ticketId), meta, { url, token }, (p) => tell('share:progress', p))
      const project = await projects.readProject(projectId)
      await projects.writeProject({ ...project, shareUrl: link })
      return link
    } finally {
      await discardExport(ticketId)
    }
  })

  handle('settings:get', currentSettings)
  handle('settings:update', (patch: Partial<Settings> & { shareToken?: string }) => {
    if (patch.stopShortcut) {
      // Registering is the only way to find out whether the OS accepts a combination.
      const ok = globalShortcut.register(patch.stopShortcut, () => undefined)
      globalShortcut.unregister(patch.stopShortcut)
      if (!ok) throw new Error('That shortcut is already used by another app.')
    }
    // Setting it here also themes the title bar, menus and dropdowns, and tells every page.
    if (patch.theme) nativeTheme.themeSource = patch.theme
    return updateSettings(patch)
  })
  handle('system:copy', (text: string) => clipboard.writeText(text))
  handle('system:open', (url: string) => (/^https?:\/\//.test(url) ? shell.openExternal(url) : undefined))
}

app.on('second-instance', () => {
  if (!recording) showMain()
})
app.on('window-all-closed', () => {
  if (!recording && process.platform !== 'darwin') app.quit()
})
app.on('activate', () => {
  if (!recording) showMain()
})

void app.whenReady().then(async () => {
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]) : null)
  await loadSettings()
  nativeTheme.themeSource = currentSettings().theme
  serveSchemes(join(import.meta.dirname, '../renderer'))
  guardPermissions()
  wireIpc()
  showMain()
  warmUpEncoder()
})
