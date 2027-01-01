import { z } from 'zod'
import { isAuthorised, refuse } from '@/lib/auth'
import { completeUpload, videoId } from '@/lib/storage'

const body = z.object({
  parts: z.array(z.object({ partNumber: z.number().int().positive(), etag: z.string().min(1) })).min(1).max(10_000)
})

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  if (!isAuthorised(request)) return refuse(401, 'Wrong access token')
  const id = videoId.safeParse((await params).id)
  const parsed = body.safeParse(await request.json().catch(() => null))
  if (!id.success || !parsed.success) return refuse(400, 'Malformed request')
  return (await completeUpload(id.data, parsed.data.parts)) ? Response.json({ ok: true }) : refuse(404, 'No such video')
}
