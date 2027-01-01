import { useEffect, useRef, type PointerEvent, type ReactNode, type RefObject } from 'react'

/** A small still of the recording to point at, for placing a fixed zoom. */
export function FocusPad({
  video,
  x,
  y,
  scale,
  ratio,
  onChange
}: {
  video: RefObject<HTMLVideoElement | null>
  x: number
  y: number
  scale: number
  ratio: number
  onChange: (x: number, y: number) => void
}): ReactNode {
  const canvas = useRef<HTMLCanvasElement>(null)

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

  const point = (e: PointerEvent<HTMLDivElement>): void => {
    if (e.type === 'pointermove' && e.buttons === 0) return
    if (e.type === 'pointerdown') e.currentTarget.setPointerCapture(e.pointerId)
    const box = e.currentTarget.getBoundingClientRect()
    const clamp = (v: number): number => Math.min(Math.max(v, 0), 1)
    onChange(clamp((e.clientX - box.left) / box.width), clamp((e.clientY - box.top) / box.height))
  }

  const half = 50 / scale
  const hold = (v: number): number => Math.min(Math.max(v * 100, half), 100 - half) - half
  return (
    <div
      onPointerDown={point}
      onPointerMove={point}
      style={{ aspectRatio: ratio }}
      className="relative w-full cursor-crosshair touch-none overflow-hidden rounded bg-stage"
    >
      <canvas ref={canvas} width={560} height={Math.round(560 / ratio)} className="size-full opacity-80" />
      <div
        aria-hidden
        style={{ left: `${hold(x)}%`, top: `${hold(y)}%`, width: `${half * 2}%`, height: `${half * 2}%` }}
        className="pointer-events-none absolute border-2 border-lens shadow-[0_0_0_999px_rgba(20,28,44,0.5)]"
      />
    </div>
  )
}
