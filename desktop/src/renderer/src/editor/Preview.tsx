import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Project } from '@shared/types'
import type { Compositor } from '@/engine/compositor'
import { outputSize } from '@/engine/presets'
import { mediaUrl } from '@/lib/format'
import { useEditor } from './store'
import { usePlayback, type MediaRefs } from './usePlayback'

export function Preview({
  project,
  compositor,
  screenRef
}: {
  project: Project
  compositor: Compositor | null
  screenRef: MediaRefs['screen']
}): ReactNode {
  const stage = useRef<HTMLDivElement>(null)
  const refs: MediaRefs = {
    screen: screenRef,
    camera: useRef(null),
    mic: useRef(null),
    system: useRef(null),
    canvas: useRef(null)
  }
  const { media } = project
  const shape = outputSize(project.edit!.look.aspect, media.screen, 1080)
  const ratio = shape.width / shape.height
  const [box, setBox] = useState({ width: 0, height: 0 })

  useEffect(() => {
    const el = stage.current!
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect
      const w = Math.min(width, height * ratio)
      setBox({ width: Math.floor(w), height: Math.floor(w / ratio) })
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [ratio])

  // Draw at screen resolution, within reason: 1440p on a 4K monitor already looks sharp.
  const density = Math.min(window.devicePixelRatio, 2560 / Math.max(box.width, 1))
  const canvasSize = { width: Math.round(box.width * density), height: Math.round(box.height * density) }
  usePlayback(project, compositor, refs, canvasSize)

  return (
    <div className="min-h-0 flex-1 bg-stage p-3 sm:p-5 xl:p-8">
      <div ref={stage} className="grid size-full place-items-center overflow-hidden">
        <canvas
          ref={refs.canvas}
          {...canvasSize}
          style={{ width: box.width, height: box.height }}
          aria-label="Video preview. Click to play or pause."
          role="button"
          onClick={() => useEditor.getState().play(!useEditor.getState().playing)}
        />
      </div>
      <video ref={refs.screen} src={mediaUrl(project.id, media.screen.file)} crossOrigin="anonymous" muted preload="auto" className="hidden" />
      {media.camera && (
        <video ref={refs.camera} src={mediaUrl(project.id, media.camera.file)} crossOrigin="anonymous" muted preload="auto" className="hidden" />
      )}
      {media.mic && <audio ref={refs.mic} src={mediaUrl(project.id, media.mic.file)} crossOrigin="anonymous" preload="auto" />}
      {media.system && <audio ref={refs.system} src={mediaUrl(project.id, media.system.file)} crossOrigin="anonymous" preload="auto" />}
    </div>
  )
}
