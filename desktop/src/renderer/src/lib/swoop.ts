import { invoke as call, type InvokeArgs, type InvokeOptions } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { DEFAULT_RECORDING, DEFAULT_SETTINGS } from '@shared/defaults'
import type {
  CaptureSource, InputLog, Project, ProjectSummary, RecordedTrack, RecorderState, RecordingConfig, Settings, ShareProgress
} from '@shared/types'

export interface ExportTicket {
  id: string
  path: string
}

/** Rust rejects with plain strings, while everything here expects errors. */
const invoke = <T = void>(command: string, args?: InvokeArgs, options?: InvokeOptions): Promise<T> =>
  call<T>(command, args, options).catch((e) => {
    throw new Error(String(e))
  })

const on = <T>(event: string) => (listener: (value: T) => void): (() => void) => {
  const off = listen<T>(event, (e) => listener(e.payload))
  return () => void off.then((stop) => stop())
}

const write = (file: string, position: number, data: Uint8Array): Promise<void> =>
  invoke('write_chunk', data, { headers: { file, position: String(position) } })

/** Everything the app asks of Windows. The other half is src-tauri/src/main.rs. */
export const swoop = {
  listSources: () => invoke<CaptureSource[]>('list_sources'),

  async startRecording(config: RecordingConfig): Promise<void> {
    const { source, ...lastRecording } = config
    await swoop.updateSettings({ lastRecording })
    const when = new Date().toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    const title = `${source.kind === 'window' ? source.name.slice(0, 48) : 'Screen'}, ${when}`
    await invoke('start_recording', { config: { ...config, title } })
  },
  stopRecording: () => invoke('stop_recording'),
  cancelRecording: () => invoke('cancel_recording'),
  onRecorderState: on<RecorderState>('recorder:state'),
  onRecordingSaved: on<string>('recorder:saved'),

  hudSession: () => invoke<RecordingConfig>('hud_session'),
  hudReady: (error: string | null) => invoke('hud_ready', { error }),
  hudWrite: write,
  /** Sent once every track is rolling, or with the reason one couldn't start. */
  hudBegan: (error: string | null) => invoke('hud_began', { error }),
  hudFinished: (tracks: RecordedTrack[]) => invoke('hud_finished', { tracks }),
  onHudCommand: on<'begin' | 'finish'>('hud:command'),

  listProjects: () => invoke<ProjectSummary[]>('list_projects'),
  loadProject: (id: string) => invoke<{ project: Project; events: InputLog }>('load_project', { id }),
  saveProject: (project: Project) => invoke('save_project', { project }),
  deleteProject: (id: string) => invoke('delete_project', { id }),
  saveThumbnail: (id: string, jpeg: Uint8Array) => invoke('save_thumbnail', jpeg, { headers: { project: id } }),
  importBackground: (id: string) => invoke<string | null>('import_background', { id }),

  beginExport: (name: string, extension: 'mp4' | 'gif') => invoke<ExportTicket | null>('begin_export', { name, extension }),
  beginShareExport: () => invoke<ExportTicket>('begin_share_export'),
  writeExport: write,
  finishExport: (id: string) => invoke('finish_export', { id }),
  abortExport: (id: string) => invoke('abort_export', { id }),
  revealExport: (id: string) => invoke('reveal_export', { id }),
  shareExport: (id: string, project: string, meta: { title: string; duration: number; width: number; height: number }) =>
    invoke<string>('share_export', { id, project, meta }),
  onShareProgress: on<ShareProgress>('share:progress'),

  async settings(): Promise<Settings> {
    const saved = await invoke<Partial<Settings>>('settings')
    return { ...DEFAULT_SETTINGS, ...saved, lastRecording: { ...DEFAULT_RECORDING, ...saved.lastRecording } }
  },
  updateSettings: (patch: Partial<Settings> & { shareToken?: string }) => invoke('update_settings', { patch }),
  copyText: (text: string) => invoke('copy_text', { text }),
  openExternal: (url: string) => invoke('open_external', { url })
}
