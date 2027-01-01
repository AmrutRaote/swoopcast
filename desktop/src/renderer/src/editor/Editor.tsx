import { getCurrentWindow } from '@tauri-apps/api/window'
import { ArrowLeft, Pause, Play, Redo2, Scissors, Undo2, ZoomIn } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Compositor } from '@/engine/compositor'
import { locate, newId, outputDuration } from '@/engine/timeline'
import { readableError, timecode } from '@/lib/format'
import { mediaUrl } from '@/lib/media'
import { Button, IconButton } from '@/ui/controls'
import { ThemeToggle } from '@/ui/ThemeToggle'
import { ExportDialog } from './ExportDialog'
import { Inspector, useBackgroundImage } from './Inspector'
import { firstEdit, makeThumbnail } from './prepare'
import { Preview } from './Preview'
import { trimToPlayhead, useEditor } from './store'
import { Timeline } from './Timeline'

const SAVE_DELAY_MS = 600

function addZoom(): void {
  const { project, events, playhead, change, select } = useEditor.getState()
  if (!project?.edit) return
  const at = locate(project.edit.clips, playhead)
  if (!at) return
  const sorted = project.edit.zooms.toSorted((a, b) => a.start - b.start)
  const inside = sorted.find((z) => at.source >= z.start && at.source < z.end)
  if (inside) return select({ kind: 'zoom', id: inside.id })
  const next = sorted.find((z) => z.start > at.source)
  const end = Math.min(at.source + 2.5 * at.clip.speed, next?.start ?? Infinity, project.media.screen.duration)
  if (end - at.source < 0.4) return
  const pointer = events?.moves.findLast((m) => m.t <= at.source)
  const id = newId('zoom')
  change((edit) => ({
    ...edit,
    zooms: [
      ...edit.zooms,
      {
        id, start: at.source, end, scale: edit.look.zoom.depth, origin: 'manual',
        focus: pointer ? 'follow' : 'fixed', x: pointer?.x ?? 0.5, y: pointer?.y ?? 0.5
      }
    ]
  }))
  select({ kind: 'zoom', id })
}

export function Editor({ projectId, onExit, onOpenSettings }: {
  projectId: string
  onExit: () => void
  onOpenSettings: () => void
}): ReactNode {
  const project = useEditor((s) => s.project)
  const events = useEditor((s) => s.events)
  const [error, setError] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const screenRef = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    let stale = false
    void (async () => {
      try {
        const loaded = await window.swoop.loadProject(projectId)
        if (!loaded.project.edit) {
          const { defaultLook } = await window.swoop.settings()
          loaded.project.edit = await firstEdit(loaded.project, loaded.events, defaultLook)
          await window.swoop.saveProject(loaded.project)
          void makeThumbnail(loaded.project).catch((e) => console.warn('[thumbnail]', e))
        }
        if (!stale) useEditor.getState().open(loaded.project, loaded.events)
      } catch (e) {
        if (!stale) setError(readableError(e))
      }
    })()
    return () => {
      stale = true
      useEditor.getState().close()
    }
  }, [projectId])

  useAutosave()
  useShortcuts(!exporting)

  const backdrop = useBackgroundImage(project, (file) => mediaUrl(projectId, file))
  const edit = project?.edit ?? null
  const media = project?.media
  const platform = project?.platform
  const compositor = useMemo(
    () => (edit && media && events && platform ? new Compositor(media, edit, events, platform, backdrop) : null),
    [edit, media, events, platform, backdrop]
  )

  if (error) {
    return (
      <div className="grid h-full place-items-center p-6">
        <div className="grid max-w-md gap-4">
          <h1 className="text-lg font-semibold">This recording couldn’t be opened</h1>
          <p className="leading-relaxed text-soft">{error}</p>
          <Button onClick={onExit}>Back to recordings</Button>
        </div>
      </div>
    )
  }
  if (!project?.edit || !events) {
    return <div className="grid h-full place-items-center text-soft">Finding your clicks and setting up zooms…</div>
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-1 border-b border-rule bg-paper px-2 py-1.5 sm:gap-2 sm:px-3">
        <IconButton label="Back to recordings" onClick={onExit}>
          <ArrowLeft size={18} />
        </IconButton>
        <input
          aria-label="Title"
          value={project.title}
          onChange={(e) => useEditor.getState().rename(e.target.value)}
          className="h-9 min-w-0 flex-1 rounded border border-transparent bg-transparent px-2 font-semibold hover:border-rule focus:border-rule focus:bg-field md:max-w-md"
        />
        <div className="ml-auto flex items-center">
          <History />
          <ThemeToggle />
          <Button tone="solid" className="ml-1 sm:ml-3" onClick={() => setExporting(true)}>Export</Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <Preview project={project} compositor={compositor} screenRef={screenRef} />
          <Transport />
          <Timeline project={project} events={events} compositor={compositor} />
        </main>
        <Inspector project={project} events={events} video={screenRef} />
      </div>

      {exporting && (
        <ExportDialog project={project} events={events} onClose={() => setExporting(false)} onOpenSettings={() => { setExporting(false); onOpenSettings() }} />
      )}
    </div>
  )
}

function History(): ReactNode {
  const canUndo = useEditor((s) => s.past.length > 0)
  const canRedo = useEditor((s) => s.future.length > 0)
  const { undo, redo } = useEditor.getState()
  return (
    <>
      <IconButton label="Undo" disabled={!canUndo} onClick={undo}><Undo2 size={18} /></IconButton>
      <IconButton label="Redo" disabled={!canRedo} onClick={redo}><Redo2 size={18} /></IconButton>
    </>
  )
}

function Transport(): ReactNode {
  const playing = useEditor((s) => s.playing)
  const playhead = useEditor((s) => s.playhead)
  const clips = useEditor((s) => s.project!.edit!.clips)
  const { play, split, seek } = useEditor.getState()
  const duration = outputDuration(clips)
  const toggle = (): void => {
    if (!playing && playhead >= duration - 0.02) seek(0)
    play(!playing)
  }
  return (
    <div className="flex flex-wrap items-center gap-x-1 gap-y-1 border-t border-rule bg-paper px-3 py-1.5 sm:gap-x-2">
      <IconButton label={playing ? 'Pause (Space)' : 'Play (Space)'} className="bg-ink text-paper hover:bg-press" onClick={toggle}>
        {playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
      </IconButton>
      <p className="w-32 pl-1 tabular-nums">
        {timecode(playhead, true)} <span className="text-soft">/ {timecode(duration, true)}</span>
      </p>
      <div className="flex flex-1 flex-wrap justify-end gap-1">
        <Button tone="quiet" className="px-2 sm:px-3" title="Cut everything before the playhead ([)" onClick={() => trimToPlayhead('before')}>Start here</Button>
        <Button tone="quiet" className="px-2 sm:px-3" title="Cut everything after the playhead (])" onClick={() => trimToPlayhead('after')}>End here</Button>
        <Button tone="quiet" className="px-2 sm:px-3" title="Split at the playhead (S)" onClick={split}><Scissors size={16} /> Split</Button>
        <Button tone="quiet" className="px-2 sm:px-3" title="Add a zoom at the playhead (Z)" onClick={addZoom}><ZoomIn size={16} /> Add zoom</Button>
      </div>
    </div>
  )
}

function useAutosave(): void {
  const project = useEditor((s) => s.project)
  const pending = useRef<typeof project>(null)
  const saved = useRef<typeof project>(null)
  useEffect(() => {
    // The first value is what was just loaded from disk.
    if (!project || saved.current?.id !== project.id) {
      saved.current = project
      return
    }
    pending.current = project
    const timer = setTimeout(() => {
      pending.current = null
      void window.swoop.saveProject(project)
    }, SAVE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [project])
  // Leaving, or closing the window, within the delay would otherwise drop the last edit.
  useEffect(() => {
    const flush = async (): Promise<void> => {
      if (pending.current) await window.swoop.saveProject(pending.current).catch(() => undefined)
    }
    const off = getCurrentWindow().onCloseRequested(flush)
    return () => {
      void flush()
      void off.then((stop) => stop())
    }
  }, [])
}

function useShortcuts(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement
      // Settings can be open on top, and its buttons need their own Space and Delete.
      if (target.closest('dialog')) return
      if (target.matches('input:not([type=range]):not([type=checkbox]), textarea')) return
      const store = useEditor.getState()
      const command = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      const frame = 1 / (store.project?.media.screen.fps ?? 60)
      const clips = store.project?.edit?.clips ?? []
      const actions: Record<string, () => void> = command
        ? { z: e.shiftKey ? store.redo : store.undo, y: store.redo }
        : {
            ' ': () => {
              if (!store.playing && store.playhead >= outputDuration(clips) - 0.02) store.seek(0)
              store.play(!store.playing)
            },
            s: store.split,
            z: addZoom,
            '[': () => trimToPlayhead('before'),
            ']': () => trimToPlayhead('after'),
            delete: store.removeSelection,
            backspace: store.removeSelection,
            escape: () => store.select(null),
            home: () => store.seek(0),
            end: () => store.seek(Infinity),
            ...(target.matches('input[type=range]')
              ? {}
              : {
                  arrowleft: () => store.seek(store.playhead - (e.shiftKey ? 1 : frame)),
                  arrowright: () => store.seek(store.playhead + (e.shiftKey ? 1 : frame))
                })
          }
      const action = actions[key]
      if (!action) return
      e.preventDefault()
      action()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [enabled])
}
