import fontUrl from '@fontsource-variable/schibsted-grotesk/files/schibsted-grotesk-latin-wght-normal.woff2?url'
import type { ExportTicket } from '@/lib/swoop'
import type { ExportJob, FromWorker, ToWorker } from './messages'
import ExportWorker from './worker?worker'

export class ExportCancelled extends Error {}

/** Runs one export in a worker, so the editor stays responsive, and streams the file to disk. */
export async function runExport(
  ticket: ExportTicket,
  job: Omit<ExportJob, 'kind' | 'fontUrl'>,
  onProgress: (fraction: number) => void,
  signal: AbortSignal
): Promise<void> {
  const worker = new ExportWorker()
  const send = (message: ToWorker): void => worker.postMessage(message)
  try {
    await new Promise<void>((resolve, reject) => {
      signal.addEventListener('abort', () => {
        send({ kind: 'cancel' })
        reject(new ExportCancelled())
      })
      worker.onerror = (event) => reject(new Error(event.message || 'The export stopped unexpectedly.'))
      worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
        if (data.kind === 'write') {
          window.swoop
            .writeExport(ticket.id, data.position, data.data)
            .then(() => send({ kind: 'written', sequence: data.sequence }))
            .catch((error: Error) => reject(new Error(`The file couldn’t be written. ${error.message}`)))
        } else if (data.kind === 'progress') onProgress(data.fraction)
        else if (data.kind === 'done') resolve()
        else reject(new Error(data.message))
      }
      send({ kind: 'start', fontUrl: new URL(fontUrl, location.href).href, ...job })
    })
    await window.swoop.finishExport(ticket.id)
  } catch (error) {
    await window.swoop.abortExport(ticket.id)
    throw error
  } finally {
    worker.terminate()
  }
}
