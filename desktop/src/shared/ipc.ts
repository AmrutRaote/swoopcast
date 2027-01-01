import type {
  CaptureSource,
  InputLog,
  PermissionReport,
  Project,
  ProjectSummary,
  RecordedTrack,
  RecorderState,
  RecordingConfig,
  Settings,
  ShareProgress,
  TrackName
} from './types'

/** What the HUD window needs to know to record its share of the tracks. */
export interface HudSession {
  config: RecordingConfig
  /** When true the native engine can't run here, so the HUD records the screen as well. */
  recordScreen: boolean
}

export interface ExportTicket {
  id: string
  path: string
}

export interface SwoopApi {
  platform: NodeJS.Platform
  listSources(): Promise<CaptureSource[]>
  permissions(): Promise<PermissionReport>
  openPermissionSettings(which: 'screen' | 'input'): Promise<void>

  startRecording(config: RecordingConfig): Promise<void>
  stopRecording(): Promise<void>
  cancelRecording(): Promise<void>
  recorderState(): Promise<RecorderState>
  onRecorderState(listener: (state: RecorderState) => void): () => void
  onRecordingSaved(listener: (projectId: string) => void): () => void

  hudSession(): Promise<HudSession>
  hudReady(error: string | null): Promise<void>
  hudWrite(track: TrackName, position: number, data: Uint8Array): Promise<void>
  hudFinished(tracks: RecordedTrack[]): Promise<void>
  /** Sent once every track is rolling, or with the reason one couldn't start. */
  hudBegan(error: string | null): Promise<void>
  onHudCommand(listener: (command: 'begin' | 'begin-with-screen' | 'finish') => void): () => void

  listProjects(): Promise<ProjectSummary[]>
  loadProject(id: string): Promise<{ project: Project; events: InputLog }>
  saveProject(project: Project): Promise<void>
  deleteProject(id: string): Promise<void>
  saveThumbnail(id: string, jpeg: Uint8Array): Promise<void>
  importBackground(id: string): Promise<string | null>

  beginExport(suggestedName: string, extension: 'mp4' | 'gif'): Promise<ExportTicket | null>
  beginShareExport(): Promise<ExportTicket>
  writeExport(ticketId: string, position: number, data: Uint8Array): Promise<void>
  finishExport(ticketId: string): Promise<void>
  abortExport(ticketId: string): Promise<void>
  revealExport(ticketId: string): Promise<void>

  shareExport(ticketId: string, projectId: string, meta: { title: string; duration: number; width: number; height: number }): Promise<string>
  onShareProgress(listener: (progress: ShareProgress) => void): () => void

  settings(): Promise<Settings>
  updateSettings(patch: Partial<Settings> & { shareToken?: string }): Promise<Settings>
  copyText(text: string): Promise<void>
  openExternal(url: string): Promise<void>
}
