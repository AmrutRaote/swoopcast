import { randomUUID } from 'node:crypto'
import { open, rm, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExportTicket } from '@shared/ipc'

interface OpenExport {
  path: string
  handle: FileHandle | null
  temporary: boolean
}

const exports = new Map<string, OpenExport>()

export async function openExport(path: string | null): Promise<ExportTicket> {
  const id = randomUUID()
  const target = path ?? join(tmpdir(), `swoopcast-${id}.mp4`)
  exports.set(id, { path: target, handle: await open(target, 'w'), temporary: path === null })
  return { id, path: target }
}

function find(id: string): OpenExport {
  const entry = exports.get(id)
  if (!entry) throw new Error('That export is no longer open.')
  return entry
}

export const exportPath = (id: string): string => find(id).path

export async function writeExport(id: string, position: number, data: Uint8Array): Promise<void> {
  const { handle } = find(id)
  if (!handle) throw new Error('That export is already finished.')
  await handle.write(data, 0, data.byteLength, position)
}

export async function finishExport(id: string): Promise<void> {
  const entry = find(id)
  await entry.handle?.close()
  entry.handle = null
}

/** Cancelled and failed exports leave nothing behind, and neither do uploaded share copies. */
export async function discardExport(id: string): Promise<void> {
  const entry = exports.get(id)
  if (!entry) return
  exports.delete(id)
  await entry.handle?.close().catch(() => undefined)
  await rm(entry.path, { force: true })
}
