import { desktopCapturer, systemPreferences } from 'electron'
import type { CaptureSource, PermissionReport, Platform } from '@shared/types'
import { supportsCleanCapture } from './ffmpeg'

export async function listSources(ownTitles: string[]): Promise<CaptureSource[]> {
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 480, height: 300 },
    fetchWindowIcons: true
  })
  return sources
    .filter((s) => !s.thumbnail.isEmpty() && !ownTitles.includes(s.name))
    .map((s) => ({
      id: s.id,
      kind: s.id.startsWith('screen') ? 'screen' : 'window',
      name: s.name,
      displayId: s.display_id,
      thumbnail: `data:image/jpeg;base64,${s.thumbnail.toJPEG(80).toString('base64')}`,
      icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.resize({ width: 32 }).toDataURL() : null
    }))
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
