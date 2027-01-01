import { app, desktopCapturer, systemPreferences } from 'electron'
import type { CaptureSource, PermissionReport, Platform } from '@shared/types'
import { supportsCleanCapture } from './ffmpeg'
import { nativeHandle } from './geometry'
import { user32 } from './win32'

const ICON_SIZE = 32

export async function listSources(ownTitles: string[]): Promise<CaptureSource[]> {
  const [open, minimised] = await Promise.all([openSources(ownTitles), minimisedSources()])
  // A window can be restored between the two looks, and the open copy has the picture.
  const seen = new Set(open.map((s) => nativeHandle(s.id)))
  return [...open, ...minimised.filter((s) => !seen.has(nativeHandle(s.id)))]
}

async function openSources(ownTitles: string[]): Promise<CaptureSource[]> {
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 480, height: 300 },
    fetchWindowIcons: true
  })
  return sources
    .filter((s) => !ownTitles.includes(s.name))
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
  const wayland = platform === 'linux' && process.env.XDG_SESSION_TYPE === 'wayland'
  return {
    platform,
    screen: 'granted',
    input: wayland ? 'unsupported' : 'granted',
    cleanCursor,
    note: wayland
      ? 'Wayland doesn’t let apps see clicks outside their own window, so automatic zoom needs an X11 session. You can still add zooms by hand.'
      : null
  }
}
