export type Platform = 'win32' | 'darwin' | 'linux'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

// ---------------------------------------------------------------- recording

export interface CaptureSource {
  /** Electron's desktopCapturer id, e.g. `screen:0:0` or `window:132456:0`. */
  id: string
  kind: 'screen' | 'window'
  name: string
  displayId: string
  /** Null when there's nothing to show, which is always the case for a minimised window. */
  thumbnail: string | null
  icon: string | null
  minimised: boolean
}

export interface RecordingConfig {
  source: Pick<CaptureSource, 'id' | 'kind' | 'name' | 'displayId'>
  fps: 30 | 60
  countdown: 0 | 3 | 5
  micDeviceId: string | null
  cameraDeviceId: string | null
  systemAudio: boolean
  /** Just the screen with the ordinary cursor. Input isn't listened to at all, so there's nothing to zoom on. */
  plain: boolean
  /** Off by default: with it off, plain typing is stored as timing only, never as text. */
  captureTypedText: boolean
}

export type TrackName = 'screen' | 'camera' | 'mic' | 'system'

export interface RecordedTrack {
  track: TrackName
  /** Wall-clock epoch in ms of the first sample. Every process shares this clock. */
  startEpoch: number
  width?: number
  height?: number
}

export type RecorderPhase = 'idle' | 'preparing' | 'countdown' | 'recording' | 'finishing'

export interface RecorderState {
  phase: RecorderPhase
  startedAt: number | null
  error: string | null
}

// ------------------------------------------------------------------- events
// Times are seconds from the first video frame. Positions are fractions of the
// captured area, so they hold at any export size.

export interface PointerMove {
  t: number
  x: number
  y: number
}

export interface PointerButton extends PointerMove {
  button: 'left' | 'right' | 'middle'
  down: boolean
}

export interface WheelTick extends PointerMove {
  dy: number
}

export interface KeyMods {
  ctrl: boolean
  alt: boolean
  shift: boolean
  meta: boolean
}

export interface KeyPress {
  t: number
  /** Platform-neutral key name such as `K`, `Enter`, `ArrowUp`. */
  key: string
  mods: KeyMods
  /** The character typed. Only present when the person opted in before recording. */
  text?: string
}

export interface InputLog {
  moves: PointerMove[]
  buttons: PointerButton[]
  wheel: WheelTick[]
  keys: KeyPress[]
  /** When typing happened, without what was typed. Keeps a zoom open over a form field. */
  typing: number[]
}

// ------------------------------------------------------------------ project

export interface Clip {
  id: string
  start: number
  end: number
  speed: number
  muted: boolean
}

export interface ZoomSegment {
  id: string
  start: number
  end: number
  scale: number
  /** `follow` tracks the cursor once it nears the edge; `fixed` holds on x/y. */
  focus: 'follow' | 'fixed'
  x: number
  y: number
  origin: 'auto' | 'manual'
}

export type Background =
  | { kind: 'gradient'; id: string }
  | { kind: 'solid'; color: string }
  | { kind: 'image'; file: string; blur: number }

export type AspectId = 'source' | '16:9' | '9:16' | '1:1' | '4:5' | '4:3' | '21:9'
export type CursorStyle = 'arrow' | 'outline' | 'dot' | 'halo'
export type ClickStyle = 'none' | 'ripple' | 'ring' | 'burst' | 'glow'
export type Anchor = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'

export interface Look {
  aspect: AspectId
  /** `fit` shows the whole capture; `fill` crops to the frame and follows the cursor. */
  framing: 'fit' | 'fill'
  background: Background
  padding: number
  radius: number
  shadow: number
  zoom: { depth: number; pace: 'calm' | 'normal' | 'snappy' }
  cursor: {
    visible: boolean
    style: CursorStyle
    color: string
    size: number
    smoothing: number
    hideWhenIdle: boolean
  }
  clicks: { style: ClickStyle; color: string; size: number; holdRing: boolean; dragTrail: boolean }
  keys: {
    mode: 'off' | 'shortcuts' | 'all'
    labels: 'auto' | 'mac' | 'windows'
    theme: 'light' | 'dark'
    size: number
    position: 'bottom' | 'top'
  }
  camera: {
    visible: boolean
    shape: 'circle' | 'rounded' | 'square'
    frame: 'none' | 'thin' | 'bold'
    frameColor: string
    size: number
    anchor: Anchor
    mirror: boolean
    shrinkOnZoom: boolean
  }
  audio: { mic: number; system: number }
}

export interface EditState {
  clips: Clip[]
  zooms: ZoomSegment[]
  look: Look
}

export interface ProjectMedia {
  screen: {
    file: string
    width: number
    height: number
    fps: number
    duration: number
    /** True when the OS cursor is burnt into the pixels, so we mustn't draw a second one. */
    cursorBaked: boolean
  }
  camera?: { file: string; width: number; height: number; offset: number }
  mic?: { file: string; offset: number }
  system?: { file: string; offset: number }
}

export interface Project {
  version: 1
  id: string
  title: string
  createdAt: number
  platform: Platform
  /** Missing in projects made before 1.2. */
  plain?: boolean
  media: ProjectMedia
  /** Null until the editor has worked out the first set of automatic zooms. */
  edit: EditState | null
  shareUrl?: string
}

export interface ProjectSummary {
  id: string
  title: string
  createdAt: number
  duration: number
  hasThumbnail: boolean
  sizeBytes: number
  shareUrl?: string
}

// ----------------------------------------------------------------- settings

export type Theme = 'system' | 'light' | 'dark'

export interface Settings {
  theme: Theme
  stopShortcut: string
  shareServerUrl: string
  /** The token itself never reaches the renderer. */
  hasShareToken: boolean
  lastRecording: Omit<RecordingConfig, 'source'>
  defaultLook: Look | null
}

export interface PermissionReport {
  platform: Platform
  screen: 'granted' | 'denied' | 'unknown'
  input: 'granted' | 'denied' | 'unsupported'
  /** Set when a capture engine that can leave the OS cursor out is available. */
  cleanCursor: boolean
  note: string | null
}

export type ShareProgress =
  | { phase: 'uploading'; fraction: number }
  | { phase: 'retrying'; attempt: number; reason: string }
