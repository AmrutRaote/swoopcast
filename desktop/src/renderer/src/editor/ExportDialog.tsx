import { Check, Copy, FolderOpen, Link } from 'lucide-react'
import { canEncodeVideo } from 'mediabunny'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ExportTicket } from '@/lib/swoop'
import type { InputLog, Project, Settings } from '@shared/types'
import { outputSize } from '@/engine/presets'
import { outputDuration } from '@/engine/timeline'
import { bitrateFor, CODEC_ORDER } from '@/export/bitrate'
import type { ExportQuality } from '@/export/messages'
import { ExportCancelled, runExport } from '@/export/runExport'
import { fileSize, readableError } from '@/lib/format'
import { Button, Choices } from '@/ui/controls'
import { Dialog } from '@/ui/Dialog'
import { useEditor } from './store'

type Stage =
  | { name: 'choose' }
  | { name: 'rendering'; fraction: number; sharing: boolean; startedAt: number }
  | { name: 'uploading'; fraction: number; note: string | null }
  | { name: 'saved'; ticket: ExportTicket }
  | { name: 'shared'; url: string }
  | { name: 'failed'; message: string }

const SIZES = [720, 1080, 1440, 2160]
const SIZE_NAMES: Record<number, string> = { 720: '720p', 1080: '1080p', 1440: '1440p', 2160: '4K' }

export function ExportDialog({ project, events, onClose, onOpenSettings }: {
  project: Project
  events: InputLog
  onClose: () => void
  onOpenSettings: () => void
}): ReactNode {
  const { media, edit } = project
  // Share servers refuse an empty or very long title.
  const title = project.title.trim().slice(0, 200) || 'Recording'
  const duration = outputDuration(edit!.clips)
  const [format, setFormat] = useState<'mp4' | 'gif'>('mp4')
  const [short, setShort] = useState(1080)
  const [fps, setFps] = useState<number>(media.screen.fps)
  const [quality, setQuality] = useState<ExportQuality>('high')
  const [stage, setStage] = useState<Stage>({ name: 'choose' })
  const [settings, setSettings] = useState<Settings | null>(null)
  const [encodable, setEncodable] = useState<Record<number, boolean> | null>(null)
  const abort = useRef<AbortController | null>(null)

  useEffect(() => void window.swoop.settings().then(setSettings), [])
  useEffect(() => () => abort.current?.abort(), [])

  // Find out now which sizes this computer can encode, rather than failing at the end.
  useEffect(() => {
    let stale = false
    void Promise.all(
      SIZES.map(async (s) => {
        const size = outputSize(edit!.look.aspect, media.screen, s)
        const options = { ...size, bitrate: bitrateFor(size.width, size.height, fps, quality), frameRate: fps }
        for (const codec of CODEC_ORDER) if (await canEncodeVideo(codec, options)) return [s, true] as const
        return [s, false] as const
      })
    ).then((found) => !stale && setEncodable(Object.fromEntries(found)))
    return () => {
      stale = true
    }
  }, [edit, media.screen, fps, quality])

  useEffect(
    () =>
      window.swoop.onShareProgress((p) =>
        setStage((s) =>
          s.name !== 'uploading'
            ? s
            : p.phase === 'uploading'
              ? { ...s, fraction: p.fraction, note: null }
              : { ...s, note: `Connection trouble, trying again (${p.attempt}). ${p.reason}` }
        )
      ),
    []
  )

  const gif = format === 'gif'
  const size = outputSize(edit!.look.aspect, media.screen, gif ? Math.min(short, 720) : short)
  const rate = gif ? 15 : fps
  const estimate = ((bitrateFor(size.width, size.height, fps, quality) + 192_000) / 8) * duration
  const blocked = !gif && encodable !== null && !encodable[short]
  const canShare = Boolean(settings?.shareServerUrl && settings.hasShareToken)

  const go = async (sharing: boolean): Promise<void> => {
    let ticket: ExportTicket | null = null
    try {
      ticket = sharing ? await window.swoop.beginShareExport() : await window.swoop.beginExport(title, format)
      if (!ticket) return
      useEditor.getState().play(false)
      abort.current = new AbortController()
      setStage({ name: 'rendering', fraction: 0, sharing, startedAt: Date.now() })
      await runExport(
        ticket,
        { project, events, format: sharing ? 'mp4' : format, ...size, fps: rate, quality },
        (fraction) => setStage((s) => (s.name === 'rendering' ? { ...s, fraction } : s)),
        abort.current.signal
      )
      if (!sharing) return setStage({ name: 'saved', ticket })
      setStage({ name: 'uploading', fraction: 0, note: null })
      const url = await window.swoop.shareExport(ticket.id, project.id, { title, duration, ...size })
      useEditor.getState().setShareUrl(url)
      await window.swoop.copyText(url)
      setStage({ name: 'shared', url })
    } catch (error) {
      if (error instanceof ExportCancelled) return setStage({ name: 'choose' })
      setStage({ name: 'failed', message: readableError(error) })
    }
  }

  const busy = stage.name === 'rendering' || stage.name === 'uploading'
  return (
    <Dialog title="Export" onClose={onClose} locked={busy}>
      {stage.name === 'choose' && (
        <div className="grid gap-5">
          <Choices
            label="Format"
            value={format}
            options={[
              { value: 'mp4', label: 'MP4 video' },
              { value: 'gif', label: 'GIF, no sound' }
            ]}
            onChange={(next) => {
              setFormat(next)
              // The smallest GIF sizes don't exist for video.
              if (next === 'mp4') setShort((s) => Math.max(s, 720))
            }}
          />
          <Choices
            label="Size"
            value={gif ? Math.min(short, 720) : short}
            options={(gif ? [360, 480, 720] : SIZES).map((s) => ({
              value: s,
              label: gif ? `${s}p` : SIZE_NAMES[s]!,
              title: !gif && encodable?.[s] === false ? 'This computer can’t encode this size' : undefined
            }))}
            onChange={setShort}
          />
          {!gif && (
            <div className="grid gap-5 sm:grid-cols-2">
              <Choices label="Frames per second" value={fps} options={[{ value: 30, label: '30' }, { value: 60, label: '60' }]} onChange={setFps} />
              <Choices
                label="Quality"
                value={quality}
                options={[
                  { value: 'standard', label: 'Small' },
                  { value: 'high', label: 'High' },
                  { value: 'max', label: 'Best' }
                ]}
                onChange={setQuality}
              />
            </div>
          )}
          <p className="text-soft tabular-nums">
            {size.width} × {size.height} at {rate} frames per second{!gif && `, up to ${fileSize(estimate)}`}
          </p>
          {blocked && (
            <p role="alert" className="rounded bg-rec/10 px-3 py-2 text-alert">
              This computer can’t encode video at that size. Choose a smaller one.
            </p>
          )}
          {gif && duration > 60 && (
            <p className="rounded bg-tape/25 px-3 py-2">GIFs over a minute get very large. An MP4 will look better and be far smaller.</p>
          )}
          <div className="flex flex-col gap-2 border-t border-rule pt-5 sm:flex-row sm:justify-end">
            {!gif && (
              <Button disabled={blocked || !settings} onClick={() => (canShare ? go(true) : onOpenSettings())}>
                <Link size={16} /> {canShare || !settings ? 'Create share link' : 'Set up share links'}
              </Button>
            )}
            <Button tone="solid" disabled={blocked} onClick={() => go(false)}>
              Save {format.toUpperCase()}
            </Button>
          </div>
        </div>
      )}

      {busy && (
        <div className="grid gap-4" aria-live="polite">
          <div className="flex items-baseline justify-between">
            <span>{stage.name === 'uploading' ? 'Uploading' : 'Making your video'}</span>
            <span className="text-2xl font-semibold tabular-nums">{Math.round(stage.fraction * 100)}%</span>
          </div>
          <div role="progressbar" aria-valuenow={Math.round(stage.fraction * 100)} className="h-2 overflow-hidden rounded-full bg-rule">
            <div className="h-full bg-lens transition-[width] duration-200" style={{ width: `${stage.fraction * 100}%` }} />
          </div>
          <div className="flex min-h-9 items-center justify-between gap-4 text-soft">
            <span>{stage.name === 'uploading' ? stage.note : remaining(stage.fraction, stage.startedAt)}</span>
            {stage.name === 'rendering' && <Button onClick={() => abort.current?.abort()}>Cancel</Button>}
          </div>
        </div>
      )}

      {stage.name === 'saved' && (
        <div className="grid gap-5">
          <p className="flex items-start gap-2.5">
            <Check size={18} className="mt-0.5 shrink-0 text-lens" />
            <span className="break-all select-text">Saved to {stage.ticket.path}</span>
          </p>
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            <Button onClick={() => window.swoop.revealExport(stage.ticket.id)}>
              <FolderOpen size={16} /> Show in folder
            </Button>
            <Button tone="solid" onClick={onClose}>Done</Button>
          </div>
        </div>
      )}

      {stage.name === 'shared' && (
        <div className="grid gap-5">
          <p>Your link is ready and copied. Anyone who has it can watch.</p>
          <p className="rounded border border-rule bg-bench px-3 py-2 break-all select-text">{stage.url}</p>
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            <Button onClick={() => window.swoop.copyText(stage.url)}>
              <Copy size={16} /> Copy link
            </Button>
            <Button tone="solid" onClick={() => window.swoop.openExternal(stage.url)}>Open link</Button>
          </div>
        </div>
      )}

      {stage.name === 'failed' && (
        <div className="grid gap-5">
          <p role="alert" className="leading-relaxed">{stage.message}</p>
          <div className="flex justify-end">
            <Button tone="solid" onClick={() => setStage({ name: 'choose' })}>Back to export options</Button>
          </div>
        </div>
      )}
    </Dialog>
  )
}

function remaining(fraction: number, startedAt: number): string {
  const elapsed = (Date.now() - startedAt) / 1000
  if (fraction < 0.03 || elapsed < 2) return 'Working out how long this will take'
  const left = (elapsed / fraction) * (1 - fraction)
  return left < 60 ? `About ${Math.max(1, Math.round(left))} seconds left` : `About ${Math.round(left / 60)} min left`
}
