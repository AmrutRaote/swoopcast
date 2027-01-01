import 'server-only'
import { createHash, timingSafeEqual } from 'node:crypto'
import { env } from './env'

const digest = (value: string): Buffer => createHash('sha256').update(value).digest()

/** Hashing first gives equal lengths, so comparing takes the same time however wrong the token is. */
export function isAuthorised(request: Request): boolean {
  const token = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1]
  return token !== undefined && timingSafeEqual(digest(token), digest(env().UPLOAD_TOKEN))
}

export const refuse = (status: number, error: string): Response => Response.json({ error }, { status })
