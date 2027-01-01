import { ALL_FORMATS, CanvasSink, Input, UrlSource } from 'mediabunny'
import { DEFAULT_LOOK, PLAIN_LOOK } from '@shared/defaults'
import type { EditState, InputLog, Look, Project, ZoomSegment } from '@shared/types'
import { autoZooms, type ZoomClick } from '@/engine/autozoom'
import { pairPresses } from '@/engine/cursor'
import { findElement } from '@/engine/element'
import { newId } from '@/engine/timeline'
import { mediaUrl } from '@/lib/format'

const SCAN_WIDTH = 1280
/** Look just before the press: clicking a button often changes or removes it. */
const LOOK_BACK = 0.08

async function withFrames<T>(project: Project, width: number, work: (sink: CanvasSink) => Promise<T>): Promise<T> {
  using input = new Input({ source: new UrlSource(mediaUrl(project.id, project.media.screen.file)), formats: ALL_FORMATS })
  const track = await input.getPrimaryVideoTrack()
  if (!track) throw new Error('This recording has no video in it.')
  // Awaited here so the file stays open until the work is done.
  return await work(new CanvasSink(track, { width: Math.min(width, project.media.screen.width), fit: 'contain' }))
}

/** Each click, along with the box of whatever was clicked when that can be made out. */
async function clicksWithElements(project: Project, events: InputLog): Promise<ZoomClick[]> {
  const presses = pairPresses(events.buttons, project.media.screen.duration).filter((p) => p.button === 'left')
  const plain = presses.map(({ t, x, y, until }) => ({ t, x, y, until }))
  if (!presses.length) return plain
  try {
    return await withFrames(project, SCAN_WIDTH, async (sink) => {
      const found: ZoomClick[] = []
      const frames = sink.canvasesAtTimestamps(presses.map((p) => Math.max(0, p.t - LOOK_BACK)))
      for (const click of plain) {
        const canvas = (await frames.next()).value?.canvas
        const ctx = canvas?.getContext('2d') as CanvasRenderingContext2D | null | undefined
        const pixels = canvas && ctx?.getImageData(0, 0, canvas.width, canvas.height)
        found.push({ ...click, element: pixels ? findElement(pixels, click.x, click.y) : null })
      }
      return found
    })
  } catch (error) {
    // Framing is a refinement. Zooms centred on the click are still good ones.
    console.warn('[prepare] using click positions only:', error)
    return plain
  }
}

export async function generateZooms(project: Project, events: InputLog, depth: number): Promise<ZoomSegment[]> {
  return autoZooms(await clicksWithElements(project, events), events, project.media.screen.duration, depth)
}

export async function firstEdit(project: Project, events: InputLog, savedLook: Look | null): Promise<EditState> {
  const clips = [{ id: newId('clip'), start: 0, end: project.media.screen.duration, speed: 1, muted: false }]
  if (project.plain) return { clips, zooms: [], look: structuredClone(PLAIN_LOOK) }

  const look = structuredClone(savedLook ?? DEFAULT_LOOK)
  // A picture background belongs to the project it was added to.
  if (look.background.kind === 'image') look.background = DEFAULT_LOOK.background
  // Show what the person chose to capture, without making them find the setting.
  if (events.keys.some((k) => k.text !== undefined)) look.keys.mode = 'all'
  return {
    clips,
    zooms: await generateZooms(project, events, look.zoom.depth),
    look
  }
}

export async function makeThumbnail(project: Project): Promise<void> {
  const jpeg = await withFrames(project, 480, async (sink) => {
    const frame = await sink.getCanvas(Math.min(1, project.media.screen.duration / 2))
    if (!frame) return null
    const canvas = new OffscreenCanvas(frame.canvas.width, frame.canvas.height)
    canvas.getContext('2d')!.drawImage(frame.canvas, 0, 0)
    return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 })).arrayBuffer())
  })
  if (jpeg) await window.swoop.saveThumbnail(project.id, jpeg)
}
