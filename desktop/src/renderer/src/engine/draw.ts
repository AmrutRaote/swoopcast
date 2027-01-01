import type { ClickStyle, CursorStyle } from '@shared/types'

export type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

const easeOut = (t: number): number => 1 - (1 - t) ** 3

/** Hex colour plus opacity, as something canvas accepts. */
export function tint(hex: string, alpha: number): string {
  const a = Math.round(Math.min(Math.max(alpha, 0), 1) * 255)
  return `${hex.slice(0, 7)}${a.toString(16).padStart(2, '0')}`
}

const luminance = (hex: string): number => {
  const n = parseInt(hex.slice(1, 7), 16)
  return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255
}

// Pointer outline on a unit grid with the hotspot at 0,0 and a height of 1.
const ARROW: Array<[number, number]> = [[0, 0], [0, 0.86], [0.2, 0.69], [0.34, 1], [0.475, 0.94], [0.34, 0.635], [0.61, 0.61]]

function arrow(ctx: Ctx, size: number): void {
  ctx.beginPath()
  ARROW.forEach(([x, y], i) => (i ? ctx.lineTo(x * size, y * size) : ctx.moveTo(x * size, y * size)))
  ctx.closePath()
}

export function drawCursor(ctx: Ctx, style: CursorStyle, color: string, x: number, y: number, size: number, opacity: number): void {
  if (opacity <= 0.01) return
  ctx.save()
  ctx.globalAlpha *= opacity
  ctx.translate(x, y)
  ctx.lineJoin = 'round'
  const rim = luminance(color) > 0.6 ? '#1c2a42' : '#ffffff'

  if (style === 'arrow' || style === 'outline') {
    ctx.shadowColor = 'rgba(10, 18, 32, 0.35)'
    ctx.shadowBlur = size * 0.16
    ctx.shadowOffsetY = size * 0.06
    arrow(ctx, size)
    ctx.lineWidth = size * 0.13
    ctx.strokeStyle = style === 'outline' ? color : rim
    ctx.stroke()
    ctx.shadowColor = 'transparent'
    ctx.fillStyle = style === 'outline' ? rim : color
    ctx.fill()
  } else {
    const r = size * 0.34
    if (style === 'halo') {
      ctx.beginPath()
      ctx.arc(0, 0, size * 0.85, 0, Math.PI * 2)
      ctx.fillStyle = tint(color, 0.22)
      ctx.fill()
    }
    ctx.beginPath()
    ctx.arc(0, 0, r, 0, Math.PI * 2)
    ctx.fillStyle = color
    ctx.shadowColor = 'rgba(10, 18, 32, 0.35)'
    ctx.shadowBlur = size * 0.14
    ctx.fill()
    ctx.shadowColor = 'transparent'
    ctx.lineWidth = size * 0.07
    ctx.strokeStyle = rim
    ctx.stroke()
  }
  ctx.restore()
}

export const CLICK_LENGTH = 0.55

/** One click, `age` seconds after the press. Sizes are in canvas pixels. */
export function drawClick(ctx: Ctx, style: ClickStyle, color: string, x: number, y: number, unit: number, age: number): void {
  if (style === 'none' || age < 0 || age > CLICK_LENGTH) return
  const t = age / CLICK_LENGTH
  const grow = easeOut(t)
  const fade = 1 - t
  ctx.save()
  ctx.translate(x, y)
  if (style === 'ripple') {
    for (const delay of [0, 0.22]) {
      const local = (t - delay) / (1 - delay)
      if (local <= 0) continue
      ctx.beginPath()
      ctx.arc(0, 0, unit * (0.25 + 1.5 * easeOut(local)), 0, Math.PI * 2)
      ctx.fillStyle = tint(color, 0.34 * (1 - local))
      ctx.fill()
    }
  } else if (style === 'ring') {
    ctx.beginPath()
    ctx.arc(0, 0, unit * (0.35 + 1.15 * grow), 0, Math.PI * 2)
    ctx.lineWidth = unit * 0.2 * fade + 0.5
    ctx.strokeStyle = tint(color, fade)
    ctx.stroke()
  } else if (style === 'burst') {
    ctx.lineCap = 'round'
    ctx.lineWidth = unit * 0.15 * fade + 0.5
    ctx.strokeStyle = tint(color, fade)
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8
      const inner = unit * (0.5 + 0.9 * grow)
      const outer = inner + unit * 0.5 * Math.sin(Math.PI * Math.min(1, t * 1.2 + 0.1))
      ctx.beginPath()
      ctx.moveTo(Math.cos(a) * inner, Math.sin(a) * inner)
      ctx.lineTo(Math.cos(a) * outer, Math.sin(a) * outer)
      ctx.stroke()
    }
  } else {
    const r = unit * (1.1 + 0.9 * grow)
    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, r)
    glow.addColorStop(0, tint(color, 0.75 * fade))
    glow.addColorStop(1, tint(color, 0))
    ctx.fillStyle = glow
    ctx.beginPath()
    ctx.arc(0, 0, r, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()
}

/** Ring that stays up for as long as the button is held. */
export function drawHold(ctx: Ctx, color: string, x: number, y: number, unit: number, heldFor: number): void {
  const t = easeOut(Math.min(heldFor / 0.18, 1))
  ctx.beginPath()
  ctx.arc(x, y, unit * (1.25 - 0.45 * t), 0, Math.PI * 2)
  ctx.lineWidth = unit * 0.13
  ctx.strokeStyle = tint(color, 0.85 * t)
  ctx.stroke()
}

export function drawTrail(ctx: Ctx, color: string, points: Array<{ x: number; y: number }>, unit: number): void {
  ctx.save()
  ctx.lineCap = 'round'
  for (let i = 1; i < points.length; i++) {
    const k = i / (points.length - 1)
    ctx.beginPath()
    ctx.moveTo(points[i - 1]!.x, points[i - 1]!.y)
    ctx.lineTo(points[i]!.x, points[i]!.y)
    ctx.lineWidth = unit * 0.55 * k
    ctx.strokeStyle = tint(color, 0.5 * k)
    ctx.stroke()
  }
  ctx.restore()
}

export const UI_FONT = '"Schibsted Grotesk Variable", "Segoe UI", system-ui, sans-serif'

const CAP = {
  light: { top: '#fbfcfd', bottom: '#e6ebf0', side: '#aebac6', edge: '#c9d2db', ink: '#1c2a42' },
  dark: { top: '#3a475c', bottom: '#273246', side: '#121a29', edge: '#4c5b74', ink: '#f3f6f9' }
}

export interface CapRow {
  caps: string[]
  /** Repeat count, shown as ×3. */
  count: number
  /** Seconds since the last press, for the key going down and coming back up. */
  sincePress: number
  opacity: number
  theme: 'light' | 'dark'
  /** Windows-style labels are written with a plus between keys; Mac ones aren't. */
  plus: boolean
}

/** Keycaps with a visible side wall. The cap sinks into it when pressed. */
export function drawCaps(ctx: Ctx, row: CapRow, centreX: number, edgeY: number, unit: number, from: 'bottom' | 'top'): void {
  const c = CAP[row.theme]
  const height = unit
  const depth = unit * 0.17
  const gap = unit * 0.2
  const press = row.sincePress < 0.16 ? Math.sin((row.sincePress / 0.16) * Math.PI) : 0
  const sink = depth * 0.72 * press

  ctx.save()
  ctx.globalAlpha *= row.opacity
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const font = (px: number, weight: number): string => `${weight} ${px}px ${UI_FONT}`
  ctx.font = font(unit * 0.44, 600)
  const widths = row.caps.map((cap) => Math.max(unit, ctx.measureText(cap).width + unit * 0.62))
  const plusWidth = row.plus ? unit * 0.5 : gap
  const counter = row.count > 1 ? `×${row.count}` : ''
  const counterWidth = counter ? ctx.measureText(counter).width + gap * 2.4 : 0
  const total = widths.reduce((a, b) => a + b, 0) + plusWidth * (widths.length - 1) + counterWidth
  const top = from === 'bottom' ? edgeY - height - depth : edgeY
  const radius = unit * 0.22

  let x = centreX - total / 2
  row.caps.forEach((cap, i) => {
    const w = widths[i]!
    ctx.shadowColor = 'rgba(10, 18, 32, 0.4)'
    ctx.shadowBlur = unit * 0.35
    ctx.shadowOffsetY = unit * 0.12
    ctx.fillStyle = c.side
    ctx.beginPath()
    ctx.roundRect(x, top + depth * 0.4, w, height + depth * 0.6, radius)
    ctx.fill()
    ctx.shadowColor = 'transparent'

    const face = ctx.createLinearGradient(0, top + sink, 0, top + sink + height - depth * 0.2)
    face.addColorStop(0, c.top)
    face.addColorStop(1, c.bottom)
    ctx.fillStyle = face
    ctx.beginPath()
    ctx.roundRect(x, top + sink, w, height - depth * 0.2, radius)
    ctx.fill()
    ctx.lineWidth = Math.max(1, unit * 0.02)
    ctx.strokeStyle = c.edge
    ctx.stroke()

    ctx.fillStyle = c.ink
    ctx.fillText(cap, x + w / 2, top + sink + (height - depth * 0.2) / 2 + unit * 0.02)
    x += w
    if (i < row.caps.length - 1) {
      if (row.plus) outlined(ctx, '+', x + plusWidth / 2, top + height / 2, unit)
      x += plusWidth
    }
  })
  if (counter) outlined(ctx, counter, x + counterWidth / 2, top + height / 2, unit)
  ctx.restore()
}

/** These sit straight on the recording, which could be any colour, so they carry their own contrast. */
function outlined(ctx: Ctx, text: string, x: number, y: number, unit: number): void {
  ctx.lineJoin = 'round'
  ctx.lineWidth = unit * 0.13
  ctx.strokeStyle = '#1c2a42'
  ctx.strokeText(text, x, y)
  ctx.fillStyle = '#ffffff'
  ctx.fillText(text, x, y)
}
