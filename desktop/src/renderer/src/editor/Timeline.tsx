import { Minus, Plus, VolumeX } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import type { Clip, InputLog, Project, ZoomSegment } from '@shared/types'
import type { Compositor } from '@/engine/compositor'
import { clipLength, locate, outputDuration, spans, toOutput, trimClip } from '@/engine/timeline'
import { timecode } from '@/lib/format'
import { IconButton } from '@/ui/controls'
import { useEditor } from './store'

const GUTTER = 16
const CURVE_HEIGHT = 52
const MIN_ZOOM_LENGTH = 0.4
const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600]

/** Follows a pointer until it's released and reports how far it has moved, in pixels. */
function drag(event: PointerEvent, onMove: (dx: number) => void): void {
  event.preventDefault()
  event.stopPropagation()
  const el = event.currentTarget as HTMLElement
  const from = event.clientX
  el.setPointerCapture(event.pointerId)
  const move = (e: globalThis.PointerEvent): void => onMove(e.clientX - from)
  const stop = (): void => {
    el.removeEventListener('pointermove', move)
    el.removeEventListener('pointerup', stop)
    el.removeEventListener('pointercancel', stop)
  }
  el.addEventListener('pointermove', move)
  el.addEventListener('pointerup', stop)
  el.addEventListener('pointercancel', stop)
}

function Edge({ side, onDown }: { side: 'left' | 'right'; onDown: (e: PointerEvent) => void }): ReactNode {
  return (
    <span
      onPointerDown={onDown}
      className={`absolute inset-y-0 z-10 w-2.5 cursor-ew-resize ${side === 'left' ? 'left-0' : 'right-0'} after:absolute after:inset-y-1/4 after:left-1 after:w-0.5 after:rounded after:bg-current after:opacity-60`}
    />
  )
}

export function Timeline({
  project,
  events,
  compositor
}: {
  project: Project
  events: InputLog
  compositor: Compositor | null
}): ReactNode {
  const { clips, zooms } = project.edit!
  const { change, seek, select } = useEditor.getState()
  const selection = useEditor((s) => s.selection)
  const duration = outputDuration(clips)
  const scroller = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [magnify, setMagnify] = useState(1)

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width))
    observer.observe(scroller.current!)
    return () => observer.disconnect()
  }, [])

  const pps = Math.max(1, ((width - GUTTER * 2) / Math.max(duration, 0.1)) * magnify)
  const inner = duration * pps
  const step = STEPS.find((s) => s * pps >= 72) ?? 1200

  const scrub = (e: PointerEvent): void => {
    const lane = e.currentTarget.getBoundingClientRect()
    const start = (e.clientX - lane.left - GUTTER) / pps
    useEditor.getState().play(false)
    seek(start)
    drag(e, (dx) => seek(start + dx / pps))
  }

  return (
    <section aria-label="Timeline" className="border-t border-rule bg-paper">
      <div
        ref={scroller}
        className="overflow-x-auto overflow-y-hidden"
        onWheel={(e) => {
          if (!e.ctrlKey && !e.metaKey) return
          setMagnify((m) => Math.min(40, Math.max(1, m * Math.exp(-e.deltaY / 400))))
        }}
      >
        <div className="relative" style={{ width: inner + GUTTER * 2 }}>
          <div onPointerDown={scrub} className="relative h-7 cursor-ew-resize overflow-hidden text-xs text-soft tabular-nums">
            {Array.from({ length: Math.floor(duration / step) + 1 }, (_, i) => (
              <span key={i} className="absolute top-0 flex h-full items-center border-l border-rule pl-1.5" style={{ left: GUTTER + i * step * pps }}>
                {timecode(i * step, step < 1)}
              </span>
            ))}
          </div>

          <div onPointerDown={scrub} className="relative h-12">
            <ClipLane clips={clips} pps={pps} total={project.media.screen.duration} selected={selection?.kind === 'clip' ? selection.id : null} />
          </div>

          <div onPointerDown={scrub} className="relative mt-1.5 mb-3" style={{ height: CURVE_HEIGHT + 14 }}>
            <ZoomLane
              clips={clips}
              zooms={zooms}
              pps={pps}
              total={project.media.screen.duration}
              events={events}
              compositor={compositor}
              width={inner}
              selected={selection?.kind === 'zoom' ? selection.id : null}
              onEdit={(id, patch) =>
                change((edit) => ({ ...edit, zooms: edit.zooms.map((z) => (z.id === id ? { ...z, ...patch, origin: 'manual' } : z)) }), `zoom-${id}`)
              }
              onSelect={(z) => {
                select({ kind: 'zoom', id: z.id })
                const at = spans(clips, z.start, z.end)[0]
                if (at && !useEditor.getState().playing) seek(Math.min(at.from + 0.7, at.to))
              }}
            />
          </div>

          <Playhead pps={pps} scroller={scroller} />
        </div>
      </div>
      <div className="flex items-center justify-end gap-1 border-t border-rule px-3 py-1 text-xs text-soft">
        <IconButton label="Zoom timeline out" className="size-7" disabled={magnify <= 1} onClick={() => setMagnify((m) => Math.max(1, m / 1.5))}>
          <Minus size={14} />
        </IconButton>
        <IconButton label="Zoom timeline in" className="size-7" onClick={() => setMagnify((m) => Math.min(40, m * 1.5))}>
          <Plus size={14} />
        </IconButton>
      </div>
    </section>
  )
}

/** Kept apart because it moves 60 times a second and nothing else on the timeline needs to. */
function Playhead({ pps, scroller }: { pps: number; scroller: React.RefObject<HTMLDivElement | null> }): ReactNode {
  const playhead = useEditor((s) => s.playhead)
  const playing = useEditor((s) => s.playing)
  const x = GUTTER + playhead * pps
  useEffect(() => {
    const el = scroller.current
    if (el && playing && (x > el.scrollLeft + el.clientWidth - 40 || x < el.scrollLeft)) el.scrollLeft = x - 60
  }, [x, playing, scroller])
  return (
    <div aria-hidden className="pointer-events-none absolute inset-y-0 z-20 w-px bg-ink" style={{ left: x }}>
      <div className="-ml-[5px] h-3.5 w-[11px] rounded-b-full bg-ink" />
    </div>
  )
}

function ClipLane({ clips, pps, total, selected }: { clips: Clip[]; pps: number; total: number; selected: string | null }): ReactNode {
  const { change, select } = useEditor.getState()
  let from = 0
  return clips.map((clip, i) => {
    const left = GUTTER + from * pps
    const width = clipLength(clip) * pps
    from += clipLength(clip)
    const active = clip.id === selected
    const trim = (edge: 'start' | 'end') => (e: PointerEvent) => {
      select({ kind: 'clip', id: clip.id })
      const origin = clip[edge]
      drag(e, (dx) =>
        change((edit) => ({ ...edit, clips: trimClip(edit.clips, clip.id, edge, origin + (dx / pps) * clip.speed, total) }), `trim-${clip.id}-${edge}`)
      )
    }
    return (
      <div
        key={clip.id}
        role="button"
        tabIndex={0}
        aria-label={`Clip ${i + 1}, ${timecode(clipLength(clip), true)}${clip.speed !== 1 ? `, ${clip.speed} times speed` : ''}`}
        aria-pressed={active}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => select({ kind: 'clip', id: clip.id })}
        onKeyDown={(e) => e.key === 'Enter' && select({ kind: 'clip', id: clip.id })}
        style={{ left: left + 0.5, width: Math.max(4, width - 1) }}
        className={`absolute inset-y-0 flex items-center gap-2 overflow-hidden rounded bg-tape px-3.5 font-medium text-night ${active ? 'z-10 ring-2 ring-ink' : 'hover:brightness-105'}`}
      >
        <Edge side="left" onDown={trim('start')} />
        {width > 52 && <span className="tabular-nums">{timecode(clipLength(clip), true)}</span>}
        {clip.speed !== 1 && width > 90 && <span className="rounded-sm bg-night px-1.5 text-xs leading-5 text-tape tabular-nums">{clip.speed}×</span>}
        {clip.muted && width > 110 && <VolumeX size={14} aria-label="Muted" />}
        <Edge side="right" onDown={trim('end')} />
      </div>
    )
  })
}

/**
 * The camera's actual magnification over time, drawn as a curve. Each hump is a
 * zoom, so you can see how hard and how long it pushes in without playing it.
 */
function ZoomLane(props: {
  clips: Clip[]
  zooms: ZoomSegment[]
  pps: number
  total: number
  events: InputLog
  compositor: Compositor | null
  width: number
  selected: string | null
  onEdit: (id: string, patch: Partial<ZoomSegment>) => void
  onSelect: (zoom: ZoomSegment) => void
}): ReactNode {
  const { clips, zooms, pps, total, events, compositor, width, selected, onEdit, onSelect } = props
  const sorted = useMemo(() => zooms.toSorted((a, b) => a.start - b.start), [zooms])

  const curve = useMemo(() => {
    if (!compositor || width < 2) return ''
    const points = Math.min(Math.ceil(width / 2), 4000)
    let d = `M0 ${CURVE_HEIGHT}`
    for (let i = 0; i <= points; i++) {
      const x = (i / points) * width
      const { scale } = compositor.cameraAt(x / pps)
      // Log scale: going from 1× to 2× looks as big a step as 2× to 4×.
      d += `L${x.toFixed(1)} ${(CURVE_HEIGHT - 3 - (Math.log2(scale) / 2) * (CURVE_HEIGHT - 7)).toFixed(1)}`
    }
    return `${d}L${width} ${CURVE_HEIGHT}Z`
  }, [compositor, width, pps])

  const clicks = useMemo(
    () => events.buttons.filter((b) => b.down).map((b) => toOutput(clips, b.t)).filter((t) => t !== null),
    [events, clips]
  )

  const edit = (zoom: ZoomSegment, part: 'start' | 'end' | 'move') => (e: PointerEvent) => {
    onSelect(zoom)
    const i = sorted.findIndex((z) => z.id === zoom.id)
    const floor = sorted[i - 1]?.end ?? 0
    const ceiling = sorted[i + 1]?.start ?? total
    const rate = locate(clips, toOutput(clips, zoom.start) ?? 0)?.clip.speed ?? 1
    drag(e, (dx) => {
      const by = (dx / pps) * rate
      if (Math.abs(dx) < 3) return
      if (part === 'start') onEdit(zoom.id, { start: Math.min(Math.max(zoom.start + by, floor), zoom.end - MIN_ZOOM_LENGTH) })
      else if (part === 'end') onEdit(zoom.id, { end: Math.max(Math.min(zoom.end + by, ceiling), zoom.start + MIN_ZOOM_LENGTH) })
      else {
        const shift = Math.min(Math.max(by, floor - zoom.start), ceiling - zoom.end)
        onEdit(zoom.id, { start: zoom.start + shift, end: zoom.end + shift })
      }
    })
  }

  return (
    <>
      <svg aria-hidden className="absolute top-0 rounded bg-bench" style={{ left: GUTTER }} width={width} height={CURVE_HEIGHT}>
        <path d={curve} fill="var(--color-lens)" fillOpacity={0.28} stroke="var(--color-lens)" strokeWidth={1.5} />
      </svg>
      {clicks.map((t, i) => (
        <span key={i} aria-hidden className="absolute size-1.5 rounded-full bg-soft" style={{ left: GUTTER + t * pps - 3, top: CURVE_HEIGHT + 5 }} />
      ))}
      {zooms.length === 0 && (
        <p className="pointer-events-none absolute top-0 flex items-center px-3 text-soft" style={{ left: GUTTER, height: CURVE_HEIGHT }}>
          No zooms yet. Move the playhead and choose Add zoom.
        </p>
      )}
      {sorted.map((zoom) => {
        const pieces = spans(clips, zoom.start, zoom.end)
        if (!pieces.length) return null
        const from = pieces[0]!.from
        const to = pieces.at(-1)!.to
        const active = zoom.id === selected
        return (
          <div
            key={zoom.id}
            role="button"
            tabIndex={0}
            aria-label={`Zoom ${zoom.scale.toFixed(1)} times at ${timecode(from, true)}`}
            aria-pressed={active}
            onPointerDown={edit(zoom, 'move')}
            onKeyDown={(e) => e.key === 'Enter' && onSelect(zoom)}
            style={{ left: GUTTER + from * pps, width: Math.max(6, (to - from) * pps), height: CURVE_HEIGHT }}
            className={`absolute top-0 flex cursor-grab items-start overflow-hidden rounded px-3 pt-1 text-xs font-semibold tabular-nums ${
              active ? 'z-10 bg-lens/20 text-lens-deep ring-2 ring-lens' : 'text-lens-deep ring-1 ring-lens/35 hover:bg-lens/10'
            }`}
          >
            <Edge side="left" onDown={edit(zoom, 'start')} />
            {(to - from) * pps > 44 && `${zoom.scale.toFixed(1)}×`}
            <Edge side="right" onDown={edit(zoom, 'end')} />
          </div>
        )
      })}
    </>
  )
}
