import { isAuthorised, refuse } from '@/lib/auth'
import { removeVideo, videoId } from '@/lib/storage'

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  if (!isAuthorised(request)) return refuse(401, 'Wrong access token')
  const id = videoId.safeParse((await params).id)
  if (!id.success) return refuse(400, 'Malformed request')
  return (await removeVideo(id.data)) ? new Response(null, { status: 204 }) : refuse(404, 'No such video')
}
