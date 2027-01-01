import { useEffect, useRef, type PointerEvent, type ReactNode, type RefObject } from 'react'
import type { ViewFraction } from '@/engine/camera'
import { cornerOf, frameFor, moveFrame, resizeFrame, type Corner, type Focus } from '@/engine/focusFrame'

// Drawn just inside the frame, so they're still there to grab when it touches the edge of the picture.
const CORNERS: Array<{ id: Corner; place: string }> = [
  { id: 'nw', place: 'top-0 left-0 cursor-nwse-resize border-t-4 border-l-4' },
  { id: 'ne', place: 'top-0 right-0 cursor-nesw-resize border-t-4 border-r-4' },
  { id: 'sw', place: 'bottom-0 left-0 cursor-nesw-resize border-b-4 border-l-4' },
  { id: 'se', place: 'right-0 bottom-0 cursor-nwse-resize border-r-4 border-b-4' }
]

interface Point {
  x: number
  y: number
}

/** A small still of the recording with the zoom drawn on it: drag the frame to move it, or a corner to resize it. */
export function FocusPad({
  video,
  focus,
  view,
  ratio,
  onChange
}: {
  video: RefObject<HTMLVideoElement | null>
  focus: Focus
  view: ViewFraction
  ratio: number
  onChange: (patch: Partial<Focus>) => void
}): ReactNode {
  const canvas = useRef<HTMLCanvasElement>(null)
  const drag = useRef<((to: Point) => void) | null>(null)
  const frame = frameFor(focus, view)

  useEffect(() => {
    const el = video.current
    const paint = (): void => {
      const c = canvas.current
      if (c && el && el.readyState >= 2) c.getContext('2d')!.drawImage(el, 0, 0, c.width, c.height)
    }
    paint()
    el?.addEventListener('seeked', paint)
    return () => el?.removeEventListener('seeked', paint)
  }, [video])

  const locate = (e: PointerEvent<HTMLDivElement>): Point => {
    const box = e.currentTarget.getBoundingClientRect()
    return { x: (e.clientX - box.left) / box.width, y: (e.clientY - box.top) / box.height }
  }

  const grab = (e: PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const from = locate(e)
    const corner = (e.target as HTMLElement).dataset.corner as Corner | undefined
    if (corner) {
      // Keep the gap between pointer and corner, so the frame doesn't jump on the first move.
      const at = cornerOf(frame, corner)
      const gap = { x: at.x - from.x, y: at.y - from.y }
      drag.current = (to) => onChange(resizeFrame(frame, corner, { x: to.x + gap.x, y: to.y + gap.y }, view))
      return
    }
    const inside =
      from.x >= frame.left && from.x <= frame.left + frame.width && from.y >= frame.top && from.y <= frame.top + frame.height
    // Pressing outside brings the frame there first, then drags it from the middle.
    const start = inside ? frame : frameFor({ ...focus, ...from }, view)
    if (!inside) onChange(moveFrame(start, { x: 0, y: 0 }))
    drag.current = (to) => onChange(moveFrame(start, { x: to.x - from.x, y: to.y - from.y }))
  }

  const release = (): void => {
    drag.current = null
  }

  const percent = (v: number): string => `${v * 100}%`
  return (
    <div
      onPointerDown={grab}
      onPointerMove={(e) => drag.current?.(locate(e))}
      onPointerUp={release}
      onPointerCancel={release}
      style={{ aspectRatio: ratio }}
      className="relative w-full cursor-crosshair touch-none overflow-hidden rounded bg-stage"
    >
      <canvas ref={canvas} width={560} height={Math.round(560 / ratio)} className="size-full opacity-80" />
      <div
        data-testid="zoom-frame"
        style={{ left: percent(frame.left), top: percent(frame.top), width: percent(frame.width), height: percent(frame.height) }}
        className="absolute cursor-move shadow-[0_0_0_999px_rgba(20,28,44,0.5)] outline-2 -outline-offset-2 outline-lens"
      >
        {CORNERS.map(({ id, place }) => (
          <span
            key={id}
            data-corner={id}
            title="Drag to resize"
            className={`absolute size-[min(1.25rem,45%)] border-lens hover:border-lens-deep ${place}`}
          />
        ))}
      </div>
    </div>
  )
}
