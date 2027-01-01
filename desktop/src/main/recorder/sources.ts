import { app, BrowserWindow, desktopCapturer, systemPreferences } from 'electron'
import type { CaptureSource, PermissionReport, Platform } from '@shared/types'
import { supportsCleanCapture } from './ffmpeg'
import { nativeHandle } from './geometry'
import { user32, user32Failure } from './win32'

const ICON_SIZE = 32

export async function listSources(): Promise<CaptureSource[]> {
  const [open, minimised] = await Promise.all([openSources(), minimisedSources()])
  // A window can be restored between the two looks, and the open copy has the picture.
  const seen = new Set(open.map((s) => nativeHandle(s.id)))
  const all = [...open, ...minimised.filter((s) => !seen.has(nativeHandle(s.id)))]
  // The system returns them in no particular order. Screens first, then whatever is already open.
  const rank = (s: CaptureSource): number => (s.kind === 'screen' ? 0 : s.minimised ? 2 : 1)
  return all.sort((a, b) => rank(a) - rank(b))
}

async function openSources(): Promise<CaptureSource[]> {
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 480, height: 300 },
    fetchWindowIcons: true
  })
  // By handle and not by title, since a browser tab could easily be called Swoopcast too.
  const own = new Set(BrowserWindow.getAllWindows().map((w) => nativeHandle(w.getMediaSourceId())))
  return sources
    .filter((s) => s.id.startsWith('screen') || !own.has(nativeHandle(s.id)))
    .map((s): CaptureSource => ({
      id: s.id,
      kind: s.id.startsWith('screen') ? 'screen' : 'window',
      name: s.name,
      displayId: s.display_id,
      thumbnail: s.thumbnail.isEmpty() ? null : `data:image/jpeg;base64,${s.thumbnail.toJPEG(80).toString('base64')}`,
      icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.resize({ width: ICON_SIZE }).toDataURL() : null,
      minimised: false
    }))
    // Without screen permission macOS still lists everything, with empty pictures.
    .filter((s) => s.thumbnail !== null || process.platform !== 'darwin')
}

/** Chromium leaves these out, because a minimised window has no picture to capture until it's reopened. */
async function minimisedSources(): Promise<CaptureSource[]> {
  const windows = user32()?.minimisedWindows() ?? []
  return Promise.all(
    windows.map(async ({ hwnd, title, exePath }): Promise<CaptureSource> => {
      const icon = exePath ? await app.getFileIcon(exePath, { size: 'large' }).catch(() => null) : null
      return {
        // The same shape Electron gives an open window, so nothing downstream needs to know the difference.
        id: `window:${hwnd}:0`,
        kind: 'window',
        name: title,
        displayId: '',
        thumbnail: null,
        icon: icon && !icon.isEmpty() ? icon.toDataURL() : null,
        minimised: true
      }
    })
  )
}

export function permissionReport(): PermissionReport {
  const platform = process.platform as Platform
  const cleanCursor = supportsCleanCapture()
  if (platform === 'darwin') {
    const screen = systemPreferences.getMediaAccessStatus('screen')
    return {
      platform,
      screen: screen === 'granted' ? 'granted' : screen === 'not-determined' ? 'unknown' : 'denied',
      input: systemPreferences.isTrustedAccessibilityClient(false) ? 'granted' : 'denied',
      cleanCursor,
      note: null
    }
  }
  const blocked = user32Failure()
  const wayland = platform === 'linux' && process.env.XDG_SESSION_TYPE === 'wayland'
  return {
    platform,
    screen: 'granted',
    input: wayland ? 'unsupported' : 'granted',
    cleanCursor,
    note: blocked
      ? `Minimised windows can’t be listed on this computer, so open a window before you record it. (${blocked})`
      : wayland
      ? 'Wayland doesn’t let apps see clicks outside their own window, so automatic zoom needs an X11 session. You can still add zooms by hand.'
      : null
  }
}
