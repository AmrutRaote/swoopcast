import { createRequire } from 'node:module'
import type { Rect } from '@shared/types'

// The two facts Electron won't tell us on Windows: where another app's window
// is, and which HMONITOR a point falls on. Everything here returns null on
// failure so the recorder can fall back instead of taking the app down.

interface User32 {
  windowRect(hwnd: bigint): Rect | null
  monitorAt(x: number, y: number): bigint | null
}

const DWMWA_EXTENDED_FRAME_BOUNDS = 9
const MONITOR_DEFAULTTONEAREST = 2

let cached: User32 | null | undefined

function load(): User32 | null {
  if (process.platform !== 'win32') return null
  try {
    const koffi = createRequire(import.meta.url)('koffi')
    const user32 = koffi.load('user32.dll')
    const dwmapi = koffi.load('dwmapi.dll')

    koffi.struct('SC_RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' })
    koffi.struct('SC_POINT', { x: 'int32', y: 'int32' })

    // Handles go through as intptr so they stay plain numbers we can put on a command line.
    const getWindowRect = user32.func('int __stdcall GetWindowRect(intptr hwnd, _Out_ SC_RECT *rect)')
    const isIconic = user32.func('int __stdcall IsIconic(intptr hwnd)')
    const monitorFromPoint = user32.func('intptr __stdcall MonitorFromPoint(SC_POINT pt, uint32 flags)')
    const dwmGet = dwmapi.func(
      'int32 __stdcall DwmGetWindowAttribute(intptr hwnd, uint32 attr, _Out_ SC_RECT *rect, uint32 size)'
    )

    return {
      windowRect(hwnd) {
        if (isIconic(hwnd)) return null
        const r = { left: 0, top: 0, right: 0, bottom: 0 }
        // GetWindowRect includes the invisible resize border, which the capture leaves out.
        if (dwmGet(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, r, 16) !== 0 && !getWindowRect(hwnd, r)) return null
        const rect = { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top }
        return rect.width > 0 && rect.height > 0 ? rect : null
      },
      monitorAt(x, y) {
        const handle = monitorFromPoint({ x: Math.round(x), y: Math.round(y) }, MONITOR_DEFAULTTONEAREST)
        return handle ? BigInt(handle) : null
      }
    }
  } catch (error) {
    console.warn('[win32] native calls unavailable, falling back:', error)
    return null
  }
}

export function user32(): User32 | null {
  if (cached === undefined) cached = load()
  return cached
}
