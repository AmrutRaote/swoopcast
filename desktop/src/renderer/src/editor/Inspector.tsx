import { AppWindow, AudioLines, Image, MousePointer2, MousePointerClick, Trash2, Video } from 'lucide-react'
import { useEffect, useState, type ReactNode, type RefObject } from 'react'
import type { Clip, InputLog, Look, Project, ZoomSegment } from '@shared/types'
import { computeLayout } from '@/engine/compositor'
import { MAX_ZOOM, MIN_ZOOM } from '@/engine/focusFrame'
import { ASPECTS, GRADIENTS, outputSize, SOLIDS } from '@/engine/presets'
import { Button, Choices, ColorPicker, Slider, Toggle } from '@/ui/controls'
import { FocusPad } from './FocusPad'
import { generateZooms } from './prepare'
import { useEditor } from './store'

type Tab = 'frame' | 'cursor' | 'clicks' | 'camera' | 'sound'

const TABS: Array<{ id: Tab; label: string; icon: typeof AppWindow }> = [
  { id: 'frame', label: 'Frame', icon: AppWindow },
  { id: 'cursor', label: 'Cursor', icon: MousePointer2 },
  { id: 'clicks', label: 'Clicks and keys', icon: MousePointerClick },
  { id: 'camera', label: 'Webcam', icon: Video },
  { id: 'sound', label: 'Sound', icon: AudioLines }
]

const times = (v: number): string => `${v.toFixed(1)}×`

export function Inspector({
  project,
  events,
  video
}: {
  project: Project
  events: InputLog
  video: RefObject<HTMLVideoElement | null>
}): ReactNode {
  const [tab, setTab] = useState<Tab>('frame')
  const selection = useEditor((s) => s.selection)
  const edit = project.edit!
  const clip = selection?.kind === 'clip' ? edit.clips.find((c) => c.id === selection.id) : undefined
  const zoom = selection?.kind === 'zoom' ? edit.zooms.find((z) => z.id === selection.id) : undefined
  const open = (id: Tab): void => {
    setTab(id)
    useEditor.getState().select(null)
  }

  return (
    <aside className="flex max-h-[42dvh] min-h-0 flex-col border-t border-rule bg-paper lg:max-h-none lg:w-80 lg:border-t-0 lg:border-l xl:w-88 2xl:w-96">
      <nav role="tablist" aria-label="Look" className="flex shrink-0 border-b border-rule">
        {TABS.map(({ id, label, icon: Icon }) => {
          const active = !clip && !zoom && tab === id
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              aria-label={label}
              title={label}
              onClick={() => open(id)}
              className={`grid h-11 flex-1 place-items-center border-b-2 transition-colors ${active ? 'border-ink' : 'border-transparent text-soft hover:text-ink'}`}
            >
              <Icon size={18} />
            </button>
          )
        })}
      </nav>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:px-6 lg:px-5">
        {clip ? (
          <ClipPanel clip={clip} only={edit.clips.length === 1} />
        ) : zoom ? (
          <ZoomPanel key={zoom.id} zoom={zoom} video={video} project={project} />
        ) : (
          <div className="grid gap-x-8 gap-y-6 sm:grid-cols-2 lg:grid-cols-1">
            <h2 className="text-base font-semibold sm:col-span-2 lg:col-span-1">{TABS.find((t) => t.id === tab)!.label}</h2>
            {tab === 'frame' && <FramePanel project={project} events={events} />}
            {tab === 'cursor' && <CursorPanel look={edit.look} baked={project.media.screen.cursorBaked} />}
            {tab === 'clicks' && <ClicksPanel look={edit.look} events={events} />}
            {tab === 'camera' && <CameraPanel look={edit.look} recorded={Boolean(project.media.camera)} />}
            {tab === 'sound' && <SoundPanel look={edit.look} project={project} />}
          </div>
        )}
      </div>
    </aside>
  )
}

const setLook = (patch: Partial<Look>, group?: string): void =>
  useEditor.getState().look((look) => ({ ...look, ...patch }), group)

function setPart<K extends 'zoom' | 'cursor' | 'clicks' | 'keys' | 'camera' | 'audio'>(key: K, patch: Partial<Look[K]>): void {
  useEditor.getState().look((look) => ({ ...look, [key]: { ...look[key], ...patch } }), `${key}-${Object.keys(patch).join()}`)
}

// --------------------------------------------------------------- selections

function ClipPanel({ clip, only }: { clip: Clip; only: boolean }): ReactNode {
  const { change, removeSelection } = useEditor.getState()
  const patch = (p: Partial<Clip>): void =>
    change((edit) => ({ ...edit, clips: edit.clips.map((c) => (c.id === clip.id ? { ...c, ...p } : c)) }), `clip-${clip.id}-${Object.keys(p).join()}`)
  return (
    <div className="grid gap-5">
      <h2 className="text-base font-semibold">Clip</h2>
      <Choices
        label="Speed"
        value={clip.speed}
        options={[0.5, 1, 1.5, 2, 4, 8].map((v) => ({ value: v, label: `${v}×` }))}
        onChange={(speed) => patch({ speed })}
      />
      <Slider label="Exact speed" value={clip.speed} min={0.25} max={8} step={0.05} format={(v) => `${v.toFixed(2)}×`} onChange={(speed) => patch({ speed })} />
      <Toggle label="Mute this clip" checked={clip.muted} onChange={(muted) => patch({ muted })} />
      <Button onClick={removeSelection} disabled={only} title={only ? 'A video needs at least one clip' : undefined}>
        <Trash2 size={16} /> Delete clip
      </Button>
    </div>
  )
}

function ZoomPanel({ zoom, video, project }: { zoom: ZoomSegment; video: RefObject<HTMLVideoElement | null>; project: Project }): ReactNode {
  const { change, removeSelection } = useEditor.getState()
  const { screen } = project.media
  const { look } = project.edit!
  const shape = outputSize(look.aspect, screen, 1080)
  const { view } = computeLayout(shape.width, shape.height, look, screen)
  const patch = (p: Partial<ZoomSegment>): void =>
    change(
      (edit) => ({ ...edit, zooms: edit.zooms.map((z) => (z.id === zoom.id ? { ...z, ...p, origin: 'manual' } : z)) }),
      `zoom-${zoom.id}-${Object.keys(p).join()}`
    )
  return (
    <div className="grid gap-5">
      <h2 className="text-base font-semibold">Zoom</h2>
      <Slider label="Magnification" value={zoom.scale} min={MIN_ZOOM} max={MAX_ZOOM} step={0.05} format={times} onChange={(scale) => patch({ scale })} />
      <Choices
        label="Camera"
        value={zoom.focus}
        options={[
          { value: 'follow', label: 'Follow cursor' },
          { value: 'fixed', label: 'Hold still' }
        ]}
        onChange={(focus) => patch({ focus })}
      />
      <div>
        <p className="mb-1.5">{zoom.focus === 'fixed' ? 'Point at what to show' : 'Start here, then follow'}</p>
        <FocusPad video={video} focus={zoom} view={view} ratio={screen.width / screen.height} onChange={patch} />
        <p className="mt-1.5 text-xs leading-snug text-soft">Drag the frame to move it, or a corner to change the zoom.</p>
      </div>
      <Button onClick={removeSelection}>
        <Trash2 size={16} /> Delete zoom
      </Button>
    </div>
  )
}

// -------------------------------------------------------------------- tabs

function FramePanel({ project, events }: { project: Project; events: InputLog }): ReactNode {
  const { look } = project.edit!
  const [busy, setBusy] = useState(false)
  const { background } = look
  const rebuild = async (): Promise<void> => {
    setBusy(true)
    const auto = await generateZooms(project, events, useEditor.getState().project!.edit!.look.zoom.depth)
    setBusy(false)
    // Another recording may have been opened while this one was being looked through.
    if (useEditor.getState().project?.id !== project.id) return
    useEditor.getState().change((edit) => {
      const kept = edit.zooms.filter((z) => z.origin === 'manual')
      const clear = auto.filter((a) => !kept.some((k) => a.start < k.end && k.start < a.end))
      return { ...edit, zooms: [...kept, ...clear].sort((a, b) => a.start - b.start) }
    })
  }
  return (
    <>
      <div className="grid content-start gap-5">
        <Choices
          label="Shape"
          value={look.aspect}
          options={ASPECTS.map((a) => ({ value: a.id, label: a.label, title: a.hint }))}
          onChange={(aspect) => setLook({ aspect })}
        />
        <Choices
          label="Recording in the frame"
          value={look.framing}
          options={[
            { value: 'fit', label: 'Show all of it' },
            { value: 'fill', label: 'Fill and follow', title: 'Crops to the frame and keeps the cursor in view' }
          ]}
          onChange={(framing) => setLook({ framing })}
        />
        <BackgroundPicker project={project} />
        {background.kind === 'image' && (
          <Slider label="Blur" value={background.blur} onChange={(blur) => setLook({ background: { ...background, blur } }, 'blur')} />
        )}
      </div>
      <div className="grid content-start gap-5">
        <Slider label="Padding" value={look.padding} max={0.25} step={0.005} onChange={(padding) => setLook({ padding }, 'padding')} />
        <Slider label="Rounded corners" value={look.radius} max={0.08} step={0.002} format={(v) => `${Math.round(v * 1000)}`} onChange={(radius) => setLook({ radius }, 'radius')} />
        <Slider label="Shadow" value={look.shadow} onChange={(shadow) => setLook({ shadow }, 'shadow')} />
        <div className="grid gap-4 border-t border-rule pt-5">
          <h3 className="font-semibold">Automatic zoom</h3>
          <Slider label="How close" value={look.zoom.depth} min={1.3} max={3.5} step={0.1} format={times} onChange={(depth) => setPart('zoom', { depth })} />
          <Choices
            label="Camera movement"
            value={look.zoom.pace}
            options={[
              { value: 'calm', label: 'Calm' },
              { value: 'normal', label: 'Normal' },
              { value: 'snappy', label: 'Snappy' }
            ]}
            onChange={(pace) => setPart('zoom', { pace })}
          />
          <Button onClick={rebuild} disabled={busy || !events.buttons.length}>
            {busy ? 'Finding clicks…' : 'Redo zooms from clicks'}
          </Button>
          <p className="text-xs leading-snug text-soft">
            {events.buttons.length ? 'Zooms you added or changed yourself are kept.' : 'No clicks were recorded, so add zooms on the timeline.'}
          </p>
        </div>
      </div>
    </>
  )
}

function BackgroundPicker({ project }: { project: Project }): ReactNode {
  const { background } = project.edit!.look
  const ring = (on: boolean): string => (on ? 'ring-2 ring-ink ring-offset-2 ring-offset-paper' : '')
  const pick = async (): Promise<void> => {
    const file = await window.swoop.importBackground(project.id)
    if (file) setLook({ background: { kind: 'image', file, blur: 0.2 } })
  }
  return (
    <div>
      <div className="mb-1.5">Background</div>
      <div className="grid grid-cols-4 gap-2">
        {GRADIENTS.map((g) => (
          <button
            key={g.id}
            type="button"
            aria-label={g.name}
            title={g.name}
            aria-pressed={background.kind === 'gradient' && background.id === g.id}
            onClick={() => setLook({ background: { kind: 'gradient', id: g.id } })}
            style={{ background: `linear-gradient(${g.angle}deg, ${g.stops.map(([at, c]) => `${c} ${at * 100}%`).join(', ')})` }}
            className={`h-11 rounded ${ring(background.kind === 'gradient' && background.id === g.id)}`}
          />
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {SOLIDS.map((color) => (
          <button
            key={color}
            type="button"
            aria-label={`Plain ${color}`}
            aria-pressed={background.kind === 'solid' && background.color === color}
            onClick={() => setLook({ background: { kind: 'solid', color } })}
            style={{ background: color }}
            className={`size-7 rounded border border-ink/25 ${ring(background.kind === 'solid' && background.color === color)}`}
          />
        ))}
        <Button className={`h-7 px-2.5 ${ring(background.kind === 'image')}`} onClick={pick}>
          <Image size={14} /> Picture
        </Button>
      </div>
    </div>
  )
}

function CursorPanel({ look, baked }: { look: Look; baked: boolean }): ReactNode {
  const { cursor } = look
  const set = (p: Partial<Look['cursor']>): void => setPart('cursor', p)
  if (baked) {
    return (
      <p className="leading-relaxed text-soft sm:col-span-2 lg:col-span-1">
        This recording has the ordinary cursor in the picture, so it can’t be restyled. Zooms and backgrounds still work.
      </p>
    )
  }
  return (
    <>
      <div className="grid content-start gap-5">
        <Toggle label="Show cursor" checked={cursor.visible} onChange={(visible) => set({ visible })} />
        <Choices
          label="Style"
          value={cursor.style}
          options={[
            { value: 'arrow', label: 'Arrow' },
            { value: 'outline', label: 'Outline' },
            { value: 'dot', label: 'Dot' },
            { value: 'halo', label: 'Halo' }
          ]}
          onChange={(style) => set({ style })}
        />
        <ColorPicker label="Colour" value={cursor.color} onChange={(color) => set({ color })} />
      </div>
      <div className="grid content-start gap-5">
        <Slider label="Size" value={cursor.size} min={0.6} max={4} step={0.1} format={times} onChange={(size) => set({ size })} />
        <Slider label="Smoothing" value={cursor.smoothing} onChange={(smoothing) => set({ smoothing })} />
        <Toggle label="Hide when idle" hint="Fades out after two seconds without moving" checked={cursor.hideWhenIdle} onChange={(hideWhenIdle) => set({ hideWhenIdle })} />
      </div>
    </>
  )
}

function ClicksPanel({ look, events }: { look: Look; events: InputLog }): ReactNode {
  const { clicks, keys } = look
  const hasText = events.keys.some((k) => k.text !== undefined)
  return (
    <>
      <div className="grid content-start gap-5">
        <Choices
          label="Click effect"
          value={clicks.style}
          options={[
            { value: 'ripple', label: 'Ripple' },
            { value: 'ring', label: 'Ring' },
            { value: 'burst', label: 'Burst' },
            { value: 'glow', label: 'Glow' },
            { value: 'none', label: 'None' }
          ]}
          onChange={(style) => setPart('clicks', { style })}
        />
        <ColorPicker label="Colour" value={clicks.color} onChange={(color) => setPart('clicks', { color })} />
        <Slider label="Size" value={clicks.size} min={0.5} max={2.5} step={0.1} format={times} onChange={(size) => setPart('clicks', { size })} />
        <Toggle label="Ring while the button is held" checked={clicks.holdRing} onChange={(holdRing) => setPart('clicks', { holdRing })} />
        <Toggle label="Trail while dragging" checked={clicks.dragTrail} onChange={(dragTrail) => setPart('clicks', { dragTrail })} />
      </div>
      <div className="grid content-start gap-5 border-t border-rule pt-5 sm:border-t-0 sm:pt-0 lg:border-t lg:pt-5">
        <Choices
          label="Show keys"
          value={keys.mode}
          options={[
            { value: 'off', label: 'Off' },
            { value: 'shortcuts', label: 'Shortcuts' },
            { value: 'all', label: 'Everything' }
          ]}
          onChange={(mode) => setPart('keys', { mode })}
        />
        {keys.mode === 'all' && !hasText && (
          <p className="-mt-3 text-xs leading-snug text-soft">
            This recording has no typed text in it. Turn on “Record what I type” before the next one.
          </p>
        )}
        <Choices
          label="Key labels"
          value={keys.labels}
          options={[
            { value: 'auto', label: 'Automatic' },
            { value: 'windows', label: 'Ctrl + Alt' },
            { value: 'mac', label: '⌘ ⌥ ⇧' }
          ]}
          onChange={(labels) => setPart('keys', { labels })}
        />
        <Choices
          label="Keycaps"
          value={keys.theme}
          options={[
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' }
          ]}
          onChange={(theme) => setPart('keys', { theme })}
        />
        <Choices
          label="Position"
          value={keys.position}
          options={[
            { value: 'bottom', label: 'Bottom' },
            { value: 'top', label: 'Top' }
          ]}
          onChange={(position) => setPart('keys', { position })}
        />
        <Slider label="Size" value={keys.size} min={0.5} max={2} step={0.1} format={times} onChange={(size) => setPart('keys', { size })} />
      </div>
    </>
  )
}

function CameraPanel({ look, recorded }: { look: Look; recorded: boolean }): ReactNode {
  const { camera } = look
  const set = (p: Partial<Look['camera']>): void => setPart('camera', p)
  if (!recorded) return <p className="leading-relaxed text-soft sm:col-span-2 lg:col-span-1">This recording has no webcam in it. Choose a camera before you start the next one.</p>
  return (
    <>
      <div className="grid content-start gap-5">
        <Toggle label="Show webcam" checked={camera.visible} onChange={(visible) => set({ visible })} />
        <Choices
          label="Shape"
          value={camera.shape}
          options={[
            { value: 'circle', label: 'Circle' },
            { value: 'rounded', label: 'Rounded' },
            { value: 'square', label: 'Square' }
          ]}
          onChange={(shape) => set({ shape })}
        />
        <Choices
          label="Corner"
          value={camera.anchor}
          options={[
            { value: 'top-left', label: '↖', title: 'Top left' },
            { value: 'top-right', label: '↗', title: 'Top right' },
            { value: 'bottom-left', label: '↙', title: 'Bottom left' },
            { value: 'bottom-right', label: '↘', title: 'Bottom right' }
          ]}
          onChange={(anchor) => set({ anchor })}
        />
        <Slider label="Size" value={camera.size} min={0.1} max={0.6} onChange={(size) => set({ size })} />
      </div>
      <div className="grid content-start gap-5">
        <Choices
          label="Border"
          value={camera.frame}
          options={[
            { value: 'none', label: 'None' },
            { value: 'thin', label: 'Thin' },
            { value: 'bold', label: 'Bold' }
          ]}
          onChange={(frame) => set({ frame })}
        />
        {camera.frame !== 'none' && <ColorPicker label="Border colour" value={camera.frameColor} onChange={(frameColor) => set({ frameColor })} />}
        <Toggle label="Mirror" checked={camera.mirror} onChange={(mirror) => set({ mirror })} />
        <Toggle label="Shrink during zooms" checked={camera.shrinkOnZoom} onChange={(shrinkOnZoom) => set({ shrinkOnZoom })} />
      </div>
    </>
  )
}

function SoundPanel({ look, project }: { look: Look; project: Project }): ReactNode {
  const { mic, system } = project.media
  if (!mic && !system) return <p className="leading-relaxed text-soft sm:col-span-2 lg:col-span-1">This recording has no sound in it.</p>
  return (
    <div className="grid content-start gap-5">
      {mic && <Slider label="Microphone" value={look.audio.mic} max={2} onChange={(v) => setPart('audio', { mic: v })} />}
      {system && <Slider label="Computer sound" value={look.audio.system} max={2} onChange={(v) => setPart('audio', { system: v })} />}
    </div>
  )
}

/** Loads the background picture, if there is one, in the form the compositor draws from. */
export function useBackgroundImage(project: Project | null, urlFor: (file: string) => string): ImageBitmap | null {
  const background = project?.edit?.look.background
  const file = background?.kind === 'image' ? background.file : null
  const [image, setImage] = useState<ImageBitmap | null>(null)
  useEffect(() => {
    if (!file) return setImage(null)
    let stale = false
    fetch(urlFor(file))
      .then((r) => r.blob())
      .then(createImageBitmap)
      .then((bitmap) => (stale ? bitmap.close() : setImage(bitmap)))
      .catch(() => setImage(null))
    return () => {
      stale = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file])
  return image
}
