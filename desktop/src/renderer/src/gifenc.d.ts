declare module 'gifenc' {
  type Palette = number[][]
  interface Encoder {
    writeHeader(): void
    writeFrame(
      index: Uint8Array,
      width: number,
      height: number,
      options: { palette?: Palette; delay?: number; first?: boolean; repeat?: number }
    ): void
    finish(): void
    bytes(): Uint8Array
    reset(): void
  }
  export function GIFEncoder(options?: { auto?: boolean; initialCapacity?: number }): Encoder
  export function quantize(rgba: Uint8ClampedArray, maxColors: number): Palette
  export function applyPalette(rgba: Uint8ClampedArray, palette: Palette): Uint8Array
}
