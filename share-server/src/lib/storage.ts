import 'server-only'
import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, DeleteObjectsCommand,
  GetObjectCommand, HeadObjectCommand, NoSuchKey, PutObjectCommand, S3Client, UploadPartCommand
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { z } from 'zod'
import { env } from './env'

// Every video is two objects in the bucket, the file and a small JSON record,
// so there's no database to run, back up or migrate.

const MB = 1024 * 1024
const MAX_PARTS = 10_000
const UPLOAD_WINDOW_S = 6 * 60 * 60
const WATCH_WINDOW_S = 6 * 60 * 60

export const videoId = z.string().regex(/^[A-Za-z0-9_-]{22}$/)

const record = z.object({
  title: z.string(),
  duration: z.number(),
  width: z.number(),
  height: z.number(),
  size: z.number(),
  createdAt: z.string(),
  ready: z.boolean(),
  uploadId: z.string().optional()
})
export type VideoRecord = z.infer<typeof record>

let client: S3Client | null = null
function s3(): S3Client {
  const e = env()
  client ??= new S3Client({
    endpoint: e.S3_ENDPOINT,
    region: e.S3_REGION,
    forcePathStyle: e.S3_FORCE_PATH_STYLE,
    credentials: { accessKeyId: e.S3_ACCESS_KEY_ID, secretAccessKey: e.S3_SECRET_ACCESS_KEY },
    // The SDK's default checksums end up in signed URLs, where the uploader
    // can't supply them, and several S3-compatible services reject them.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED'
  })
  return client
}

const fileKey = (id: string): string => `videos/${id}/video.mp4`
const recordKey = (id: string): string => `videos/${id}/record.json`

/** 128 random bits. The link is the only thing protecting a video, so it must not be guessable. */
const newVideoId = (): string => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url')

async function writeRecord(id: string, value: VideoRecord): Promise<void> {
  await s3().send(
    new PutObjectCommand({ Bucket: env().S3_BUCKET, Key: recordKey(id), Body: JSON.stringify(value), ContentType: 'application/json' })
  )
}

export async function readRecord(id: string): Promise<VideoRecord | null> {
  try {
    const object = await s3().send(new GetObjectCommand({ Bucket: env().S3_BUCKET, Key: recordKey(id) }))
    return record.parse(JSON.parse(await object.Body!.transformToString()))
  } catch (error) {
    if (error instanceof NoSuchKey || (error as { name?: string }).name === 'NoSuchKey') return null
    throw error
  }
}

export interface UploadPlan {
  id: string
  viewUrl: string
  partSize: number
  partUrls: string[]
}

/** The desktop app uploads straight to the bucket, so video never passes through this server. */
export async function beginUpload(meta: Pick<VideoRecord, 'title' | 'duration' | 'width' | 'height' | 'size'>): Promise<UploadPlan> {
  const Bucket = env().S3_BUCKET
  const id = newVideoId()
  const Key = fileKey(id)
  const { UploadId } = await s3().send(
    new CreateMultipartUploadCommand({ Bucket, Key, ContentType: 'video/mp4', CacheControl: 'private, max-age=31536000, immutable' })
  )
  if (!UploadId) throw new Error('Storage did not start the upload')

  // Small enough that a dropped connection costs little, large enough to stay under the part limit.
  const partSize = Math.max(16 * MB, Math.ceil(meta.size / MAX_PARTS / MB) * MB)
  const partUrls = await Promise.all(
    Array.from({ length: Math.ceil(meta.size / partSize) }, (_, i) =>
      getSignedUrl(s3(), new UploadPartCommand({ Bucket, Key, UploadId, PartNumber: i + 1 }), { expiresIn: UPLOAD_WINDOW_S })
    )
  )
  await writeRecord(id, { ...meta, createdAt: new Date().toISOString(), ready: false, uploadId: UploadId })
  return { id, viewUrl: `${env().PUBLIC_URL}/v/${id}`, partSize, partUrls }
}

export async function completeUpload(id: string, parts: Array<{ partNumber: number; etag: string }>): Promise<boolean> {
  const found = await readRecord(id)
  if (!found) return false
  // The app retries when a response gets lost, so finishing twice has to be harmless.
  if (found.ready) return true
  const Bucket = env().S3_BUCKET
  const Key = fileKey(id)
  await s3()
    .send(
      new CompleteMultipartUploadCommand({
        Bucket,
        Key,
        UploadId: found.uploadId,
        MultipartUpload: { Parts: parts.map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })) }
      })
    )
    .catch((error: { name?: string }) => {
      // An earlier try may have joined the parts and died before saving the record.
      // If it didn't, the file won't be there and the next line fails.
      if (error.name !== 'NoSuchUpload') throw error
    })
  const head = await s3().send(new HeadObjectCommand({ Bucket, Key }))
  const { uploadId: _done, ...rest } = found
  await writeRecord(id, { ...rest, size: head.ContentLength ?? found.size, ready: true })
  return true
}

export async function watchUrl(id: string): Promise<string> {
  return getSignedUrl(s3(), new GetObjectCommand({ Bucket: env().S3_BUCKET, Key: fileKey(id) }), { expiresIn: WATCH_WINDOW_S })
}

export async function removeVideo(id: string): Promise<boolean> {
  const found = await readRecord(id)
  if (!found) return false
  const Bucket = env().S3_BUCKET
  if (found.uploadId) {
    await s3()
      .send(new AbortMultipartUploadCommand({ Bucket, Key: fileKey(id), UploadId: found.uploadId }))
      .catch(() => undefined)
  }
  await s3().send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: [{ Key: fileKey(id) }, { Key: recordKey(id) }] } }))
  return true
}
