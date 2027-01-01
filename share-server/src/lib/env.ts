import 'server-only'
import { z } from 'zod'

const schema = z.object({
  PUBLIC_URL: z.url().transform((url) => url.replace(/\/+$/, '')),
  UPLOAD_TOKEN: z.string().min(24, 'Use at least 24 characters. Try: openssl rand -base64 32'),
  S3_ENDPOINT: z.url(),
  S3_REGION: z.string().default('auto'),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  S3_FORCE_PATH_STYLE: z.stringbool().default(false),
  MAX_UPLOAD_MB: z.coerce.number().int().positive().default(4096)
})

let cached: z.infer<typeof schema> | null = null

/** Read on first use instead of at import, so `next build` works without production secrets. */
export function env(): z.infer<typeof schema> {
  if (cached) return cached
  const parsed = schema.safeParse(process.env)
  if (!parsed.success) throw new Error(`Invalid environment:\n${z.prettifyError(parsed.error)}`)
  return (cached = parsed.data)
}
