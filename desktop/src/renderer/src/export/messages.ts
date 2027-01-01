import type { InputLog, Project } from '@shared/types'

export type ExportQuality = 'standard' | 'high' | 'max'

export interface ExportJob {
  kind: 'start'
  project: Project
  events: InputLog
  format: 'mp4' | 'gif'
  width: number
  height: number
  fps: number
  quality: ExportQuality
  /** Loaded up front because a worker has no document to register the page's font from. */
  fontUrl: string
}

export type ToWorker = ExportJob | { kind: 'written'; sequence: number } | { kind: 'cancel' }

export type FromWorker =
  | { kind: 'write'; sequence: number; position: number; data: Uint8Array<ArrayBuffer> }
  | { kind: 'progress'; fraction: number }
  | { kind: 'done' }
  | { kind: 'failed'; message: string }
