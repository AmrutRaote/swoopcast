import { Square, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { RecorderState } from '@shared/types'
import { readableError, timecode } from '@/lib/format'
import { TrackRecorder } from './trackRecorder'

/** The small floating bar shown while recording. It also records the webcam and sound. */
export function Hud(): ReactNode {
  const [state, setState] = useState<RecorderState | null>(null)
  const [camera, setCamera] = useState<MediaStream | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const recorder = useRef<TrackRecorder | null>(null)
  const meter = useRef<HTMLSpanElement>(null)
  const opened = useRef(false)

  useEffect(() => window.swoop.onRecorderState(setState), [])

  useEffect(() => {
    // Strict mode mounts twice in development, and a camera should only open once.
    if (!opened.current) {
      opened.current = true
      void window.swoop
        .hudSession()
        .then(TrackRecorder.open)
        .then((r) => {
          recorder.current = r
          setCamera(r.camera)
          return window.swoop.hudReady(null)
        })
        .catch((e) => window.swoop.hudReady(readableError(e)))
    }
    return window.swoop.onHudCommand(async (command) => {
      const r = recorder.current
      if (!r) return
      if (command === 'finish') return window.swoop.hudFinished(await r.finish())
      await r.begin(command === 'begin-with-screen').then(
        () => window.swoop.hudBegan(null),
        (e) => window.swoop.hudBegan(readableError(e))
      )
    })
  }, [])

  const startedAt = state?.startedAt ?? null
  useEffect(() => {
    if (!startedAt) return
    const timer = setInterval(() => setElapsed((Date.now() - startedAt) / 1000), 250)
    return () => clearInterval(timer)
  }, [startedAt])

  useEffect(() => {
    let frame = 0
    const tick = (): void => {
      frame = requestAnimationFrame(tick)
      if (meter.current) meter.current.style.transform = `scaleY(${0.08 + 0.92 * (recorder.current?.level() ?? 0)})`
    }
    tick()
    return () => cancelAnimationFrame(frame)
  }, [])

  const finishing = state?.phase === 'finishing'
  return (
    <div className="flex h-full items-center p-1.5 [-webkit-app-region:drag]">
      <div className="flex h-16 w-full items-center gap-3 rounded-lg bg-night px-3 text-snow shadow-lg">
        {camera && <video ref={(el) => void (el && (el.srcObject = camera))} autoPlay muted playsInline className="size-11 -scale-x-100 rounded-full object-cover" />}
        <span className={`size-2.5 rounded-full ${finishing ? 'bg-tape' : 'bg-rec'}`} aria-hidden />
        <span className="flex-1 text-lg font-semibold tabular-nums">{finishing ? 'Saving…' : timecode(elapsed)}</span>
        {recorder.current?.hasMic && (
          <span className="flex h-7 w-1.5 items-end overflow-hidden rounded-full bg-white/15" aria-hidden>
            <span ref={meter} className="h-full w-full origin-bottom rounded-full bg-tape" />
          </span>
        )}
        <div className="flex gap-1 [-webkit-app-region:no-drag]">
          <button type="button" aria-label="Discard recording" title="Discard recording" disabled={finishing}
            onClick={() => window.swoop.cancelRecording()} className="grid size-10 place-items-center rounded-md hover:bg-white/10 disabled:opacity-40">
            <Trash2 size={17} />
          </button>
          <button type="button" aria-label="Stop recording" title="Stop recording" disabled={finishing}
            onClick={() => window.swoop.stopRecording()} className="grid size-10 place-items-center rounded-md bg-rec hover:bg-rec-deep disabled:opacity-40">
            <Square size={15} fill="currentColor" />
          </button>
        </div>
      </div>
    </div>
  )
}
