import type { Look, RecordingConfig, Settings } from './types'

export const DEFAULT_LOOK: Look = {
  aspect: '16:9',
  framing: 'fit',
  background: { kind: 'gradient', id: 'estuary' },
  padding: 0.07,
  radius: 0.018,
  shadow: 0.55,
  zoom: { depth: 2, pace: 'normal' },
  cursor: {
    visible: true,
    style: 'arrow',
    color: '#16202e',
    size: 1.7,
    smoothing: 0.5,
    hideWhenIdle: true
  },
  clicks: { style: 'ripple', color: '#2f6bff', size: 1, holdRing: true, dragTrail: true },
  keys: { mode: 'shortcuts', labels: 'auto', theme: 'light', size: 1, position: 'bottom' },
  camera: {
    visible: true,
    shape: 'circle',
    frame: 'thin',
    frameColor: '#ffffff',
    size: 0.24,
    anchor: 'bottom-right',
    mirror: true,
    shrinkOnZoom: true
  },
  audio: { mic: 1, system: 0.7 }
}

export const DEFAULT_RECORDING: Omit<RecordingConfig, 'source'> = {
  fps: 60,
  countdown: 3,
  micDeviceId: null,
  cameraDeviceId: null,
  systemAudio: true,
  captureTypedText: false
}

export const DEFAULT_SETTINGS: Settings = {
  stopShortcut: 'Control+Alt+S',
  shareServerUrl: '',
  hasShareToken: false,
  lastRecording: DEFAULT_RECORDING,
  defaultLook: null
}
