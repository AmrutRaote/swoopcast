import { AppWindow, Camera, CameraOff, ExternalLink, Mic, MicOff, Monitor, RefreshCw, Settings2, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { DEFAULT_RECORDING } from '@shared/defaults'
import type { CaptureSource, PermissionReport, ProjectSummary, RecordingConfig } from '@shared/types'
import { fileSize, mediaUrl, readableError, timecode } from '@/lib/format'
import { Button, Choices, IconButton, Toggle } from '@/ui/controls'
import { Dialog } from '@/ui/Dialog'
import { ThemeToggle } from '@/ui/ThemeToggle'

type Setup = Omit<RecordingConfig, 'source'>

export function Studio({ error, onOpen, onOpenSettings }: {
  error: string | null
  onOpen: (id: string) => void
  onOpenSettings: () => void
}): ReactNode {
  const [sources, setSources] = useState<CaptureSource[] | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const [setup, setSetup] = useState<Setup>(DEFAULT_RECORDING)
  const [permissions, setPermissions] = useState<PermissionReport | null>(null)
  const [shortcut, setShortcut] = useState('')
  const [starting, setStarting] = useState(false)
  const [problem, setProblem] = useState<string | null>(error)

  const refresh = useCallback(async () => {
    const found = await window.swoop.listSources().catch(() => [])
    setSources(found)
    setChosen((id) => (found.some((s) => s.id === id) ? id : (found[0]?.id ?? null)))
  }, [])

  useEffect(() => {
    void refresh()
    void window.swoop.permissions().then(setPermissions)
    void window.swoop.settings().then((s) => {
      setSetup(s.lastRecording)
      setShortcut(s.stopShortcut)
    })
    // Windows come and go while this page is in the background.
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [refresh])

  const source = sources?.find((s) => s.id === chosen)
  const record = async (): Promise<void> => {
    if (!source) return
    setStarting(true)
    setProblem(null)
    try {
      const { id, kind, name, displayId } = source
      // The saved choice may have been unplugged since. The pickers already show
      // that as "none", so record what they show.
      const plugged = new Set((await navigator.mediaDevices.enumerateDevices()).map((d) => d.deviceId))
      const present = (device: string | null): string | null => (device && plugged.has(device) ? device : null)
      await window.swoop.startRecording({
        ...setup,
        micDeviceId: present(setup.micDeviceId),
        cameraDeviceId: present(setup.cameraDeviceId),
        systemAudio: setup.systemAudio && permissions?.platform !== 'linux',
        captureTypedText: setup.captureTypedText && !setup.plain,
        source: { id, kind, name, displayId }
      })
    } catch (e) {
      setProblem(readableError(e))
    } finally {
      setStarting(false)
    }
  }

  return (
    <div className="h-full overflow-y-auto">
      <header className="flex items-center justify-between px-4 pt-4 sm:px-6 lg:px-10 2xl:px-16">
        <h1 className="text-xl font-bold tracking-tight">Swoopcast</h1>
        <div className="flex">
          <ThemeToggle />
          <IconButton label="Settings" onClick={onOpenSettings}><Settings2 size={19} /></IconButton>
        </div>
      </header>

      <div className="grid gap-x-10 gap-y-8 px-4 py-5 sm:px-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:px-10 xl:grid-cols-[minmax(0,1fr)_23rem] 2xl:gap-x-16 2xl:px-16">
        <section aria-labelledby="pick">
          <div className="mb-3 flex items-center justify-between">
            <h2 id="pick" className="text-base font-semibold">What do you want to record?</h2>
            <IconButton label="Look again" onClick={refresh}><RefreshCw size={16} /></IconButton>
          </div>
          <SourceGrid sources={sources} chosen={chosen} onChoose={setChosen} />
        </section>

        <section aria-label="Recording options" className="grid content-start gap-5 lg:pt-12">
          <Toggle label="Normal recording" hint="Just the screen, like any other recorder. No zooms, effects or background."
            checked={setup.plain} onChange={(plain) => setSetup((s) => ({ ...s, plain }))} />
          <DevicePicker setup={setup} onChange={(patch) => setSetup((s) => ({ ...s, ...patch }))} />
          <Toggle label="Record computer sound" checked={setup.systemAudio} disabled={permissions?.platform === 'linux'}
            hint={permissions?.platform === 'linux' ? 'Not available on Linux' : undefined}
            onChange={(systemAudio) => setSetup((s) => ({ ...s, systemAudio }))} />
          <Toggle label="Record what I type" disabled={setup.plain}
            hint={setup.plain ? 'Keys and clicks aren’t recorded in a normal recording.' : 'Saves every letter, passwords included. Shortcuts are recorded either way.'}
            checked={setup.captureTypedText && !setup.plain} onChange={(captureTypedText) => setSetup((s) => ({ ...s, captureTypedText }))} />
          <div className="grid grid-cols-2 gap-4">
            <Choices label="Countdown" value={setup.countdown} options={[{ value: 0, label: 'Off' }, { value: 3, label: '3 s' }, { value: 5, label: '5 s' }]}
              onChange={(countdown) => setSetup((s) => ({ ...s, countdown: countdown as Setup['countdown'] }))} />
            <Choices label="Frame rate" value={setup.fps} options={[{ value: 30, label: '30' }, { value: 60, label: '60' }]}
              onChange={(fps) => setSetup((s) => ({ ...s, fps: fps as Setup['fps'] }))} />
          </div>

          <Notices report={permissions} />
          {problem && <p role="alert" className="rounded bg-rec/10 px-3 py-2 leading-snug text-alert">{problem}</p>}

          <div>
            <Button tone="record" className="h-12 w-full text-base" disabled={!source || starting} onClick={record}>
              <span className="size-3 rounded-full bg-white" /> {starting ? 'Getting ready…' : `Record ${source?.kind === 'window' ? 'window' : 'screen'}`}
            </Button>
            {source?.minimised && <p className="mt-2 text-center">This window will open when recording starts.</p>}
            {shortcut && <p className="mt-2 text-center text-xs text-soft">Press {shortcut.replaceAll('+', ' + ')} to stop from any app</p>}
          </div>
        </section>
      </div>

      <Library onOpen={onOpen} />
    </div>
  )
}

function SourceGrid({ sources, chosen, onChoose }: { sources: CaptureSource[] | null; chosen: string | null; onChoose: (id: string) => void }): ReactNode {
  if (!sources) return <p className="text-soft">Looking for screens and windows…</p>
  if (!sources.length) return <p className="max-w-prose leading-relaxed text-soft">Nothing to record was found. Check that Swoopcast is allowed to record the screen, then look again.</p>
  return (
    <div role="radiogroup" aria-labelledby="pick" className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-4">
      {sources.map((s) => {
        const active = s.id === chosen
        const Icon = s.kind === 'screen' ? Monitor : AppWindow
        return (
          <button key={s.id} type="button" role="radio" aria-checked={active} onClick={() => onChoose(s.id)}
            className={`overflow-hidden rounded-md bg-paper text-left transition-shadow ${active ? 'ring-3 ring-ink' : 'ring-1 ring-rule hover:ring-soft'}`}>
            <span className="grid aspect-16/10 place-items-center bg-stage text-snow">
              {s.thumbnail ? (
                <img src={s.thumbnail} alt="" className="max-h-full max-w-full" />
              ) : (
                <span className="grid justify-items-center gap-2.5 text-xs">
                  {s.icon ? <img src={s.icon} alt="" className="size-9 sm:size-10" /> : <Icon size={34} strokeWidth={1.5} />}
                  {s.minimised ? 'Minimised' : 'No preview'}
                </span>
              )}
            </span>
            <span className="flex items-center gap-2 px-3 py-2">
              {s.icon ? <img src={s.icon} alt="" className="size-4" /> : <Icon size={16} className="shrink-0" />}
              <span className="truncate">{s.name}</span>
            </span>
          </button>
        )
      })}
    </div>
  )
}

function DevicePicker({ setup, onChange }: { setup: Setup; onChange: (patch: Partial<Setup>) => void }): ReactNode {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  useEffect(() => {
    const load = (): void => void navigator.mediaDevices.enumerateDevices().then(setDevices)
    load()
    navigator.mediaDevices.addEventListener('devicechange', load)
    return () => navigator.mediaDevices.removeEventListener('devicechange', load)
  }, [])

  const row = (kind: 'audioinput' | 'videoinput', value: string | null, label: string, set: (id: string | null) => void, On: typeof Mic, Off: typeof Mic): ReactNode => {
    const options = devices.filter((d) => d.kind === kind && d.deviceId !== 'communications')
    const known = options.some((d) => d.deviceId === value)
    const Icon = known ? On : Off
    return (
      <label className="grid grid-cols-[1.25rem_1fr] items-center gap-3">
        <Icon size={18} className={known ? '' : 'text-soft'} />
        <select aria-label={label} value={known ? value! : ''} onChange={(e) => set(e.target.value || null)}
          className="h-10 w-full min-w-0 truncate rounded-md border border-rule bg-paper px-2.5">
          <option value="">{options.length ? `No ${label.toLowerCase()}` : `No ${label.toLowerCase()} found`}</option>
          {options.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `${label} ${i + 1}`}</option>)}
        </select>
      </label>
    )
  }
  return (
    <div className="grid gap-2.5">
      {row('audioinput', setup.micDeviceId, 'Microphone', (micDeviceId) => onChange({ micDeviceId }), Mic, MicOff)}
      {row('videoinput', setup.cameraDeviceId, 'Webcam', (cameraDeviceId) => onChange({ cameraDeviceId }), Camera, CameraOff)}
    </div>
  )
}

function Notices({ report }: { report: PermissionReport | null }): ReactNode {
  if (!report) return null
  const box = 'grid gap-2 rounded bg-tape/25 px-3 py-2.5 leading-snug'
  return (
    <>
      {report.screen === 'denied' && (
        <div className={box}>
          Swoopcast isn’t allowed to record your screen yet.
          <Button onClick={() => window.swoop.openPermissionSettings('screen')}>Open privacy settings</Button>
        </div>
      )}
      {report.input === 'denied' && (
        <div className={box}>
          Automatic zoom needs permission to see clicks in other apps.
          <Button onClick={() => window.swoop.openPermissionSettings('input')}>Open accessibility settings</Button>
        </div>
      )}
      {report.note && <p className={box}>{report.note}</p>}
      {!report.note && !report.cleanCursor && <p className={box}>Recordings here keep the system cursor, so cursor styles won’t apply. Everything else works.</p>}
    </>
  )
}

function Library({ onOpen }: { onOpen: (id: string) => void }): ReactNode {
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  const [doomed, setDoomed] = useState<ProjectSummary | null>(null)
  const load = useCallback(() => void window.swoop.listProjects().then(setProjects), [])
  useEffect(load, [load])
  if (!projects.length) return null

  return (
    <section aria-labelledby="library" className="border-t border-rule px-4 py-6 sm:px-6 lg:px-10 2xl:px-16">
      <h2 id="library" className="mb-3 text-base font-semibold">Your recordings</h2>
      <ul className="grid gap-x-5 gap-y-6 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
        {projects.map((p) => (
          <li key={p.id} className="group">
            <button type="button" onClick={() => onOpen(p.id)} className="relative block aspect-16/10 w-full overflow-hidden rounded-md bg-stage">
              {p.hasThumbnail && <img src={mediaUrl(p.id, 'thumbnail.jpg')} alt="" className="size-full object-cover" />}
              <span className="sr-only">Open {p.title}</span>
              <span className="absolute right-2 bottom-2 rounded-sm bg-night/85 px-1.5 text-xs leading-5 text-snow tabular-nums">{timecode(p.duration)}</span>
            </button>
            <div className="mt-2 flex items-start gap-1">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{p.title}</p>
                <p className="text-xs text-soft">{fileSize(p.sizeBytes)}</p>
              </div>
              {p.shareUrl && (
                <IconButton label="Open share link" className="size-8" onClick={() => window.swoop.openExternal(p.shareUrl!)}><ExternalLink size={15} /></IconButton>
              )}
              <IconButton label={`Delete ${p.title}`} className="size-8" onClick={() => setDoomed(p)}><Trash2 size={15} /></IconButton>
            </div>
          </li>
        ))}
      </ul>
      {doomed && (
        <Dialog title="Delete recording" onClose={() => setDoomed(null)}>
          <p className="leading-relaxed">“{doomed.title}” and its edits will be deleted from this computer. This can’t be undone.</p>
          <div className="mt-5 flex justify-end gap-2">
            <Button onClick={() => setDoomed(null)}>Keep it</Button>
            <Button tone="record" onClick={async () => { await window.swoop.deleteProject(doomed.id); setDoomed(null); load() }}>Delete recording</Button>
          </div>
        </Dialog>
      )}
    </section>
  )
}
