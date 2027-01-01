import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'
import { Readable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { net, protocol } from 'electron'
import { projectFile } from './projects'

const MIME: Record<string, string> = {
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp'
}

export function registerSchemes(): void {
  const privileges = { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true }
  protocol.registerSchemesAsPrivileged([
    { scheme: 'app', privileges },
    { scheme: 'media', privileges }
  ])
}

/** `app://` serves the built UI; `media://<project>/<file>` serves recordings with seeking. */
export function serveSchemes(rendererRoot: string): void {
  protocol.handle('app', (request) => {
    const path = normalize(decodeURIComponent(new URL(request.url).pathname))
    const file = join(rendererRoot, path === sep ? 'index.html' : path)
    if (!file.startsWith(rendererRoot + sep)) return new Response(null, { status: 403 })
    return net.fetch(pathToFileURL(file).toString())
  })

  protocol.handle('media', async (request) => {
    try {
      const url = new URL(request.url)
      const file = projectFile(url.hostname, decodeURIComponent(url.pathname.slice(1)))
      const { size } = await stat(file)
      const headers: Record<string, string> = {
        'content-type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
        'accept-ranges': 'bytes',
        'access-control-allow-origin': '*',
        'access-control-expose-headers': 'content-range, content-length, accept-ranges',
        'cache-control': 'no-store'
      }
      const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get('range') ?? '')
      const start = range ? Number(range[1]) : 0
      const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1
      if (start >= size) {
        return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${size}` } })
      }
      headers['content-length'] = String(end - start + 1)
      if (range) headers['content-range'] = `bytes ${start}-${end}/${size}`
      if (request.method === 'HEAD') return new Response(null, { headers })
      const body = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream<Uint8Array>
      return new Response(body, { status: range ? 206 : 200, headers })
    } catch {
      return new Response(null, { status: 404 })
    }
  })
}
