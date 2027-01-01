import { contextBridge, ipcRenderer } from 'electron'
import type { SwoopApi } from '@shared/ipc'

const call = (channel: string) => (...args: unknown[]) => ipcRenderer.invoke(channel, ...args)

const listen =
  (channel: string) =>
  <T>(listener: (payload: T) => void): (() => void) => {
    const wrapped = (_event: unknown, payload: T): void => listener(payload)
    ipcRenderer.on(channel, wrapped)
    return () => ipcRenderer.off(channel, wrapped)
  }

const api: SwoopApi = {
  platform: process.platform,
  listSources: call('sources:list'),
  permissions: call('permissions:report'),
  openPermissionSettings: call('permissions:open'),

  startRecording: call('recorder:start'),
  stopRecording: call('recorder:stop'),
  cancelRecording: call('recorder:cancel'),
  recorderState: call('recorder:get'),
  onRecorderState: listen('recorder:state'),
  onRecordingSaved: listen('recorder:saved'),

  hudSession: call('hud:session'),
  hudReady: call('hud:ready'),
  hudWrite: call('hud:write'),
  hudFinished: call('hud:finished'),
  hudBegan: call('hud:began'),
  onHudCommand: listen('hud:command'),

  listProjects: call('projects:list'),
  loadProject: call('projects:load'),
  saveProject: call('projects:save'),
  deleteProject: call('projects:delete'),
  saveThumbnail: call('projects:thumbnail'),
  importBackground: call('projects:background'),

  beginExport: call('export:begin'),
  beginShareExport: call('export:begin-share'),
  writeExport: call('export:write'),
  finishExport: call('export:finish'),
  abortExport: call('export:abort'),
  revealExport: call('export:reveal'),

  shareExport: call('share:upload'),
  onShareProgress: listen('share:progress'),

  settings: call('settings:get'),
  updateSettings: call('settings:update'),
  copyText: call('system:copy'),
  openExternal: call('system:open')
}

contextBridge.exposeInMainWorld('swoop', api)
