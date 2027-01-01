import { z } from 'zod'
import { isAuthorised, refuse } from '@/lib/auth'
import { env } from '@/lib/env'
import { beginUpload } from '@/lib/storage'

const body = z.object({
  title: z.string().trim().min(1).max(200),
  duration: z.number().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  size: z.number().int().positive()
})

export async function POST(request: Request): Promise<Response> {
  if (!isAuthorised(request)) return refuse(401, 'Wrong access token')
  const parsed = body.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return refuse(400, z.prettifyError(parsed.error))
  if (parsed.data.size > env().MAX_UPLOAD_MB * 1024 * 1024) return refuse(413, `Videos can be up to ${env().MAX_UPLOAD_MB} MB`)
  return Response.json(await beginUpload(parsed.data), { status: 201 })
}
