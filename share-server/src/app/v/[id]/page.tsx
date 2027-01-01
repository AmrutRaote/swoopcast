import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { cache, type ReactNode } from 'react'
import { env } from '@/lib/env'
import { readRecord, videoId, watchUrl, type VideoRecord } from '@/lib/storage'

// The signed video address expires, so this page can't be cached.
export const dynamic = 'force-dynamic'

type Props = { params: Promise<{ id: string }> }

// Metadata and the page both need the record; fetch it once per request.
const load = cache(async (raw: string): Promise<{ id: string; video: VideoRecord }> => {
  const id = videoId.safeParse(raw)
  const video = id.success ? await readRecord(id.data) : null
  if (!id.success || !video?.ready) notFound()
  return { id: id.data, video }
})

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id, video } = await load((await params).id)
  return {
    title: video.title,
    openGraph: { title: video.title, type: 'video.other', url: `${env().PUBLIC_URL}/v/${id}` }
  }
}

function length(seconds: number): string {
  const s = Math.round(seconds)
  return s < 60 ? `${s} seconds` : `${Math.floor(s / 60)} min ${s % 60} s`
}

export default async function Watch({ params }: Props): Promise<ReactNode> {
  const { id, video } = await load((await params).id)
  const src = await watchUrl(id)
  const date = new Date(video.createdAt)
  return (
    <main>
      <div className="flex justify-center bg-stage sm:px-6 sm:py-6 lg:px-12 lg:py-10 2xl:py-14">
        {/* Setting the shape up front stops the page jumping when the video loads. */}
        <video
          src={src}
          controls
          playsInline
          preload="metadata"
          style={{ aspectRatio: `${video.width} / ${video.height}` }}
          className="max-h-[72dvh] w-auto max-w-full bg-black sm:rounded-md lg:max-h-[78dvh] 2xl:max-h-[82dvh]"
        />
      </div>
      <div className="mx-auto flex max-w-screen-xl flex-col gap-1 px-4 py-5 sm:px-6 md:flex-row md:items-baseline md:justify-between lg:px-12 lg:py-7">
        <h1 className="text-lg font-semibold text-balance sm:text-xl lg:text-2xl">{video.title}</h1>
        <p className="shrink-0 text-sm text-soft">
          {length(video.duration)}, shared <time dateTime={video.createdAt}>{date.toLocaleDateString('en', { day: 'numeric', month: 'long', year: 'numeric' })}</time>
        </p>
      </div>
    </main>
  )
}
