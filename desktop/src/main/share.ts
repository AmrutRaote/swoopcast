import { open, stat } from 'node:fs/promises'
import type { ShareProgress } from '@shared/types'

const MAX_ATTEMPTS = 6
const PARALLEL_PARTS = 3

interface UploadPlan {
  id: string
  viewUrl: string
  partSize: number
  partUrls: string[]
}

/** Retrying won't help with these: the request itself is wrong, not the connection. */
class PermanentError extends Error {}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function withRetry<T>(work: () => Promise<T>, onRetry: (attempt: number, reason: string) => void): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work()
    } catch (error) {
      if (error instanceof PermanentError || attempt >= MAX_ATTEMPTS) throw error
      onRetry(attempt, error instanceof Error ? error.message : String(error))
      // Jitter keeps the parallel parts from all retrying at the same instant.
      await sleep(Math.min(20_000, 600 * 2 ** attempt) * (0.7 + Math.random() * 0.6))
    }
  }
}

async function check(response: Response, step: string): Promise<Response> {
  if (response.ok) return response
  const detail = (await response.text().catch(() => '')).slice(0, 300)
  if (response.status === 401) throw new PermanentError('The share server rejected the access token. Check it in Settings.')
  if (response.status === 413) throw new PermanentError('This video is larger than the share server allows.')
  const transient = response.status === 408 || response.status === 429 || response.status >= 500
  const message = `${step} failed (${response.status}). ${detail}`.trim()
  throw transient ? new Error(message) : new PermanentError(message)
}

export interface ShareMeta {
  title: string
  duration: number
  width: number
  height: number
}

/**
 * Uploads in parts straight to storage using signed URLs from the share server.
 * A dropped connection only costs the part that was in flight.
 */
export async function uploadShare(
  file: string,
  meta: ShareMeta,
  server: { url: string; token: string },
  onProgress: (progress: ShareProgress) => void
): Promise<string> {
  const base = server.url.replace(/\/+$/, '')
  const headers = { authorization: `Bearer ${server.token}`, 'content-type': 'application/json' }
  const { size } = await stat(file)
  const onRetry = (attempt: number, reason: string): void => onProgress({ phase: 'retrying', attempt, reason })

  const plan = await withRetry(async () => {
    const response = await fetch(`${base}/api/videos`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...meta, size }),
      signal: AbortSignal.timeout(30_000)
    })
    return (await (await check(response, 'Starting the upload')).json()) as UploadPlan
  }, onRetry)

  const handle = await open(file, 'r')
  const etags: string[] = new Array(plan.partUrls.length)
  let sent = 0
  let next = 0
  try {
    const worker = async (): Promise<void> => {
      while (next < plan.partUrls.length) {
        const index = next++
        const start = index * plan.partSize
        const length = Math.min(plan.partSize, size - start)
        const part = Buffer.alloc(length)
        await handle.read(part, 0, length, start)
        etags[index] = await withRetry(async () => {
          const response = await fetch(plan.partUrls[index]!, {
            method: 'PUT',
            body: part,
            signal: AbortSignal.timeout(300_000)
          })
          const etag = (await check(response, `Uploading part ${index + 1}`)).headers.get('etag')
          if (!etag) throw new PermanentError('Storage didn’t return an ETag. Expose the ETag header in the bucket’s CORS rules.')
          return etag
        }, onRetry)
        sent += length
        onProgress({ phase: 'uploading', fraction: sent / size })
      }
    }
    await Promise.all(Array.from({ length: PARALLEL_PARTS }, worker))
  } finally {
    await handle.close()
  }

  await withRetry(async () => {
    const response = await fetch(`${base}/api/videos/${plan.id}/complete`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ parts: etags.map((etag, i) => ({ partNumber: i + 1, etag })) }),
      signal: AbortSignal.timeout(60_000)
    })
    await check(response, 'Finishing the upload')
  }, onRetry)
  return plan.viewUrl
}
