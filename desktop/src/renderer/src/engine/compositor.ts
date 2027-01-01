import type { Background, Clip, EditState, InputLog, Look, Platform, ProjectMedia, ZoomSegment } from '@shared/types'
import { CameraPath, type ViewFraction } from './camera'
import { CursorPath, lastBefore, pairPresses, type Press } from './cursor'
import { CLICK_LENGTH, drawCaps, drawClick, drawCursor, drawHold, drawTrail, type Ctx } from './draw'
import { keyCards, labelStyle, type KeyCard } from './keys'
import { GRADIENTS } from './presets'
import { locate } from './timeline'

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

export interface Layout {
  width: number
  height: number
  /** The rounded card the recording sits in, before any zoom. */
  frame: Box
  /** Size of the whole capture at zoom 1. Larger than `frame` when cropped to fill. */
  content: { width: number; height: number }
  view: ViewFraction
  radius: number
}

export function computeLayout(width: number, height: number, look: Look, screen: { width: number; height: number }): Layout {
  const short = Math.min(width, height)
  const pad = look.padding * short
  const availW = width - pad * 2
  const availH = height - pad * 2
  const fit = Math.min(availW / screen.width, availH / screen.height)
  const fill = Math.max(availW / screen.width, availH / screen.height)
  const k = look.framing === 'fill' ? fill : fit
  const content = { width: screen.width * k, height: screen.height * k }
  const frameW = look.framing === 'fill' ? availW : content.width
  const frameH = look.framing === 'fill' ? availH : content.height
  return {
    width,
    height,
    frame: { x: (width - frameW) / 2, y: (height - frameH) / 2, width: frameW, height: frameH },
    content,
    view: { width: Math.min(1, frameW / content.width), height: Math.min(1, frameH / content.height) },
    radius: look.radius * short
  }
}

type Source = CanvasImageSource | null

/** Remembers the last result, so moving a colour slider doesn't re-smooth an hour of mouse movement. */
function keepLast<A extends unknown[], R>(make: (...args: A) => R): (...args: A) => R {
  let args: A | null = null
  let result: R
  return (...next) => {
    if (!args || next.some((v, i) => !Object.is(v, args![i]))) {
      result = make(...next)
      args = next
    }
    return result
  }
}

const cursorPath = keepLast((...a: ConstructorParameters<typeof CursorPath>) => new CursorPath(...a))
const cameraPath = keepLast(
  (clips: Clip[], zooms: ZoomSegment[], cursor: CursorPath, viewW: number, viewH: number, pace: Look['zoom']['pace']) =>
    new CameraPath(clips, zooms, cursor, { width: viewW, height: viewH }, pace)
)

export interface FrameInput {
  output: number
  screen: Source
  camera: Source
}

/**
 * Draws one finished frame. The preview and the exporter both go through this
 * class, so what you see while editing is what ends up in the file.
 */
export class Compositor {
  private readonly cursor: CursorPath
  private readonly camera: CameraPath
  private readonly presses: Press[]
  private readonly pressTimes: number[]
  private readonly cards: KeyCard[]
  private readonly cardTimes: number[]
  private readonly plus: boolean
  private layoutCache: Layout | null = null
  private backdrop: { key: string; canvas: OffscreenCanvas } | null = null
  private shadow: { key: string; canvas: OffscreenCanvas; margin: number } | null = null

  constructor(
    private readonly media: ProjectMedia,
    private readonly edit: EditState,
    log: InputLog,
    platform: Platform,
    private readonly backgroundImage: ImageBitmap | null
  ) {
    const { look } = edit
    const duration = media.screen.duration
    this.cursor = cursorPath(log, duration, look.cursor.smoothing, look.cursor.hideWhenIdle)
    this.presses = pairPresses(log.buttons, duration)
    this.pressTimes = this.presses.map((p) => p.t)
    const style = labelStyle(look.keys.labels, platform)
    this.plus = style === 'windows'
    this.cards = keyCards(log.keys, look.keys.mode, style)
    this.cardTimes = this.cards.map((c) => c.start)
    // The visible share depends only on shape, so any size with the right ratio will do here.
    const shape = look.aspect === 'source' ? media.screen : ratioBox(look.aspect)
    const { view } = computeLayout(shape.width, shape.height, look, media.screen)
    this.camera = cameraPath(edit.clips, edit.zooms, this.cursor, view.width, view.height, look.zoom.pace)
  }

  cameraAt(output: number): ReturnType<CameraPath['at']> {
    return this.camera.at(output)
  }

  layout(width: number, height: number): Layout {
    if (this.layoutCache?.width !== width || this.layoutCache.height !== height) {
      this.layoutCache = computeLayout(width, height, this.edit.look, this.media.screen)
    }
    return this.layoutCache
  }

  draw(ctx: Ctx, width: number, height: number, input: FrameInput): void {
    const { look, clips } = this.edit
    const layout = this.layout(width, height)
    const source = locate(clips, input.output)?.source ?? 0
    const cam = this.camera.at(input.output)

    ctx.globalAlpha = 1
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(this.paintBackdrop(layout), 0, 0)

    // Fitted, the whole card grows past the canvas edges. Cropped, the card
    // stays put and the picture moves inside it.
    const contentW = layout.content.width * cam.scale
    const contentH = layout.content.height * cam.scale
    const originX = width / 2 - cam.x * contentW
    const originY = height / 2 - cam.y * contentH
    const cropped = look.framing === 'fill'
    const card: Box = cropped ? layout.frame : { x: originX, y: originY, width: contentW, height: contentH }
    const radius = Math.min(cropped ? layout.radius : layout.radius * cam.scale, card.width / 2, card.height / 2)

    this.paintShadow(ctx, layout, card)
    ctx.save()
    ctx.beginPath()
    ctx.roundRect(card.x, card.y, card.width, card.height, radius)
    ctx.clip()
    if (input.screen) ctx.drawImage(input.screen, originX, originY, contentW, contentH)
    else {
      ctx.fillStyle = '#1c2a42'
      ctx.fillRect(card.x, card.y, card.width, card.height)
    }

    const toCanvas = (p: { x: number; y: number }): { x: number; y: number } => ({
      x: originX + p.x * contentW,
      y: originY + p.y * contentH
    })
    this.paintPointer(ctx, source, toCanvas, Math.min(layout.content.width, layout.content.height) * cam.scale)
    ctx.restore()

    this.paintCamera(ctx, layout, input.camera, cam.scale)
    this.paintKeys(ctx, layout, source)
  }

  private paintPointer(ctx: Ctx, t: number, toCanvas: (p: { x: number; y: number }) => { x: number; y: number }, short: number): void {
    const { cursor, clicks } = this.edit.look
    const unit = short * 0.02 * clicks.size
    const upTo = lastBefore(this.pressTimes, t)

    for (let i = upTo; i >= 0 && t - this.presses[i]!.t <= CLICK_LENGTH; i--) {
      const p = this.presses[i]!
      const at = toCanvas(p)
      drawClick(ctx, clicks.style, clicks.color, at.x, at.y, unit, t - p.t)
    }

    const held = upTo >= 0 && t <= this.presses[upTo]!.until ? this.presses[upTo]! : null
    const here = this.cursor.sample(t)
    const at = toCanvas(here)
    if (held && clicks.dragTrail && held.dragged) {
      const from = Math.max(held.t, t - 0.35)
      const steps = 14
      const points = Array.from({ length: steps + 1 }, (_, i) => toCanvas(this.cursor.position(from + ((t - from) * i) / steps)))
      drawTrail(ctx, clicks.color, points, unit)
    }
    // A tap is over before this would read as anything but flicker.
    if (held && clicks.holdRing && held.until - held.t > 0.28 && t - held.t > 0.12) {
      drawHold(ctx, clicks.color, at.x, at.y, unit, t - held.t - 0.12)
    }

    if (!cursor.visible || this.media.screen.cursorBaked || this.cursor.empty) return
    const nearest = upTo >= 0 ? t - this.presses[upTo]!.t : Infinity
    const squeeze = held ? Math.min(nearest / 0.07, 1) : Math.max(0, 1 - (t - (this.presses[upTo]?.until ?? -Infinity)) / 0.12)
    drawCursor(ctx, cursor.style, cursor.color, at.x, at.y, short * 0.026 * cursor.size * (1 - 0.16 * squeeze), here.opacity)
  }

  private paintCamera(ctx: Ctx, layout: Layout, image: Source, scale: number): void {
    const look = this.edit.look.camera
    if (!image || !look.visible || !this.media.camera) return
    const short = Math.min(layout.width, layout.height)
    const zoomed = Math.min(Math.max((scale - 1) / 0.8, 0), 1)
    const size = short * look.size * (look.shrinkOnZoom ? 1 - 0.28 * zoomed : 1)
    const margin = short * 0.035
    const x = look.anchor.endsWith('left') ? margin : layout.width - margin - size
    const y = look.anchor.startsWith('top') ? margin : layout.height - margin - size
    const radius = look.shape === 'circle' ? size / 2 : look.shape === 'rounded' ? size * 0.2 : 0
    const border = { none: 0, thin: size * 0.018, bold: size * 0.045 }[look.frame]

    ctx.save()
    ctx.shadowColor = 'rgba(10, 18, 32, 0.45)'
    ctx.shadowBlur = short * 0.03
    ctx.shadowOffsetY = short * 0.008
    ctx.fillStyle = border ? look.frameColor : '#1c2a42'
    ctx.beginPath()
    ctx.roundRect(x - border, y - border, size + border * 2, size + border * 2, radius ? radius + border : 0)
    ctx.fill()
    ctx.restore()

    ctx.save()
    ctx.beginPath()
    ctx.roundRect(x, y, size, size, radius)
    ctx.clip()
    const { width: cw, height: ch } = this.media.camera
    const k = Math.max(size / cw, size / ch)
    if (look.mirror) {
      ctx.translate(x * 2 + size, 0)
      ctx.scale(-1, 1)
    }
    ctx.drawImage(image, x + (size - cw * k) / 2, y + (size - ch * k) / 2, cw * k, ch * k)
    ctx.restore()
  }

  private paintKeys(ctx: Ctx, layout: Layout, t: number): void {
    const look = this.edit.look.keys
    const card = this.cards[lastBefore(this.cardTimes, t)]
    if (!card || t >= card.end) return
    const short = Math.min(layout.width, layout.height)
    const unit = short * 0.07 * look.size
    const opacity = Math.min((t - card.start) / 0.08, (card.end - t) / 0.2, 1)
    const text = card.kind === 'text' ? card.steps.findLast((s) => s.t <= t) : null
    const caps = card.kind === 'combo' ? card.caps : [text?.text || ' ']
    const count = card.kind === 'combo' ? lastBefore(card.presses, t) + 1 : 1
    const pressedAt = card.kind === 'combo' ? card.presses[count - 1] : text?.t
    const edge = look.position === 'bottom' ? layout.height - short * 0.05 : short * 0.05
    drawCaps(
      ctx,
      {
        caps,
        count,
        sincePress: t - (pressedAt ?? t),
        opacity,
        theme: look.theme,
        plus: this.plus
      },
      layout.width / 2,
      edge,
      unit,
      look.position
    )
  }

  private paintBackdrop(layout: Layout): OffscreenCanvas {
    const key = `${layout.width}x${layout.height}`
    if (this.backdrop?.key === key) return this.backdrop.canvas
    const canvas = new OffscreenCanvas(layout.width, layout.height)
    paintBackground(canvas.getContext('2d')!, layout.width, layout.height, this.edit.look.background, this.backgroundImage)
    this.backdrop = { key, canvas }
    return canvas
  }

  /** Blurring a shadow every frame is the slowest thing canvas can do, so bake it once and stretch it. */
  private paintShadow(ctx: Ctx, layout: Layout, card: Box): void {
    const strength = this.edit.look.shadow
    if (strength <= 0) return
    const key = `${layout.width}x${layout.height}`
    const k = 0.25
    if (this.shadow?.key !== key) {
      const blur = Math.min(layout.width, layout.height) * 0.05
      const margin = blur * 2.2
      const w = layout.frame.width
      const h = layout.frame.height
      const canvas = new OffscreenCanvas(Math.ceil((w + margin * 2) * k), Math.ceil((h + margin * 2) * k))
      const c = canvas.getContext('2d')!
      c.scale(k, k)
      c.shadowColor = 'rgba(8, 14, 26, 1)'
      // Canvas shadows ignore the transform, so these are in real pixels.
      c.shadowBlur = blur * k * 2
      c.shadowOffsetY = blur * 0.35 * k
      c.beginPath()
      c.roundRect(margin, margin, w, h, layout.radius)
      c.fill()
      this.shadow = { key, canvas, margin }
    }
    const { canvas, margin } = this.shadow
    const sx = card.width / layout.frame.width
    const sy = card.height / layout.frame.height
    ctx.save()
    ctx.globalAlpha = strength
    ctx.drawImage(canvas, card.x - margin * sx, card.y - margin * sy, card.width + margin * 2 * sx, card.height + margin * 2 * sy)
    ctx.restore()
  }
}

function ratioBox(aspect: string): { width: number; height: number } {
  const [w, h] = aspect.split(':').map(Number) as [number, number]
  return { width: w * 100, height: h * 100 }
}

export function paintBackground(ctx: Ctx, width: number, height: number, background: Background, image: ImageBitmap | null): void {
  if (background.kind === 'solid') {
    ctx.fillStyle = background.color
    ctx.fillRect(0, 0, width, height)
    return
  }
  if (background.kind === 'image') {
    ctx.fillStyle = '#1c2a42'
    ctx.fillRect(0, 0, width, height)
    if (!image) return
    const blur = background.blur * Math.min(width, height) * 0.05
    // Overscan, or the blur would pull transparent edges into view.
    const k = Math.max((width + blur * 4) / image.width, (height + blur * 4) / image.height)
    ctx.save()
    if (blur > 0) ctx.filter = `blur(${blur}px)`
    ctx.drawImage(image, (width - image.width * k) / 2, (height - image.height * k) / 2, image.width * k, image.height * k)
    ctx.restore()
    return
  }
  const preset = GRADIENTS.find((g) => g.id === background.id) ?? GRADIENTS[0]!
  const a = (preset.angle * Math.PI) / 180
  const reach = (Math.abs(Math.sin(a)) * width + Math.abs(Math.cos(a)) * height) / 2
  const dx = Math.sin(a) * reach
  const dy = -Math.cos(a) * reach
  const base = ctx.createLinearGradient(width / 2 - dx, height / 2 - dy, width / 2 + dx, height / 2 + dy)
  for (const [at, color] of preset.stops) base.addColorStop(at, color)
  ctx.fillStyle = base
  ctx.fillRect(0, 0, width, height)
  for (const [x, y, r, color] of preset.glows) {
    const radius = r * Math.max(width, height)
    const glow = ctx.createRadialGradient(x * width, y * height, 0, x * width, y * height, radius)
    glow.addColorStop(0, color)
    glow.addColorStop(1, `${color.slice(0, 7)}00`)
    ctx.fillStyle = glow
    ctx.fillRect(0, 0, width, height)
  }
}

