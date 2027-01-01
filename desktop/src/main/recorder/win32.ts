import { createRequire } from 'node:module'
import type { Rect } from '@shared/types'

// What Electron won't tell us on Windows: where another app's window is, which
// HMONITOR a point falls on, and which windows are minimised. If loading fails
// this returns null, so the recorder can fall back instead of taking the app down.

export interface MinimisedWindow {
  hwnd: bigint
  title: string
  /** Where the app lives on disk, for its icon. Protected processes don't say. */
  exePath: string | null
}

interface User32 {
  windowRect(hwnd: bigint): Rect | null
  monitorAt(x: number, y: number): bigint | null
  minimisedWindows(): MinimisedWindow[]
  isMinimised(hwnd: bigint): boolean
  restore(hwnd: bigint): void
}

const DWMWA_EXTENDED_FRAME_BOUNDS = 9
const DWMWA_CLOAKED = 14
const GW_OWNER = 4
const GWL_EXSTYLE = -20
const WS_EX_TOOLWINDOW = 0x80
const WS_EX_APPWINDOW = 0x40000
const SW_RESTORE = 9
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
const MONITOR_DEFAULTTONEAREST = 2

let cached: User32 | null | undefined
let failure: string | null = null

function load(): User32 | null {
  if (process.platform !== 'win32') return null
  try {
    const koffi = createRequire(import.meta.url)('koffi')
    const user32 = koffi.load('user32.dll')
    const dwmapi = koffi.load('dwmapi.dll')
    const kernel32 = koffi.load('kernel32.dll')

    koffi.struct('SC_RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' })
    koffi.struct('SC_POINT', { x: 'int32', y: 'int32' })

    // Handles go through as intptr so they stay plain numbers we can put on a command line.
    const getWindowRect = user32.func('int __stdcall GetWindowRect(intptr hwnd, _Out_ SC_RECT *rect)')
    const isIconic = user32.func('int __stdcall IsIconic(intptr hwnd)')
    const monitorFromPoint = user32.func('intptr __stdcall MonitorFromPoint(SC_POINT pt, uint32 flags)')
    const dwmGet = dwmapi.func(
      'int32 __stdcall DwmGetWindowAttribute(intptr hwnd, uint32 attr, _Out_ SC_RECT *rect, uint32 size)'
    )

    koffi.proto('int __stdcall SC_ENUM_WINDOWS(intptr hwnd, intptr param)')
    const enumWindows = user32.func('int __stdcall EnumWindows(SC_ENUM_WINDOWS *callback, intptr param)')
    const isWindowVisible = user32.func('int __stdcall IsWindowVisible(intptr hwnd)')
    const getWindow = user32.func('intptr __stdcall GetWindow(intptr hwnd, uint32 command)')
    const getWindowLong = user32.func('int32 __stdcall GetWindowLongW(intptr hwnd, int index)')
    const getWindowText = user32.func('int __stdcall GetWindowTextW(intptr hwnd, _Out_ uint8 *text, int max)')
    const getProcessId = user32.func('uint32 __stdcall GetWindowThreadProcessId(intptr hwnd, _Out_ uint32 *pid)')
    const showWindowAsync = user32.func('int __stdcall ShowWindowAsync(intptr hwnd, int command)')
    const setForegroundWindow = user32.func('int __stdcall SetForegroundWindow(intptr hwnd)')
    const dwmGetFlag = dwmapi.func(
      'int32 __stdcall DwmGetWindowAttribute(intptr hwnd, uint32 attr, _Out_ uint32 *value, uint32 size)'
    )
    const openProcess = kernel32.func('intptr __stdcall OpenProcess(uint32 access, int inherit, uint32 pid)')
    const closeHandle = kernel32.func('int __stdcall CloseHandle(intptr handle)')
    const queryImageName = kernel32.func(
      'int __stdcall QueryFullProcessImageNameW(intptr process, uint32 flags, _Out_ uint8 *name, _Inout_ uint32 *size)'
    )

    const titleOf = (hwnd: unknown): string => {
      const text = Buffer.alloc(1024)
      return text.toString('utf16le', 0, getWindowText(hwnd, text, 512) * 2).trim()
    }

    const exePathOf = (pid: number): string | null => {
      const handle = openProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)
      if (!handle) return null
      try {
        const name = Buffer.alloc(2048)
        const size = [1024]
        return queryImageName(handle, 0, name, size) ? name.toString('utf16le', 0, size[0]! * 2) : null
      } finally {
        closeHandle(handle)
      }
    }

    /** The windows Alt+Tab would offer. The full list is mostly helper windows nobody has ever seen. */
    const isAppWindow = (hwnd: unknown): boolean => {
      if (!isWindowVisible(hwnd)) return false
      const style = getWindowLong(hwnd, GWL_EXSTYLE)
      if (style & WS_EX_TOOLWINDOW) return false
      if (getWindow(hwnd, GW_OWNER) && !(style & WS_EX_APPWINDOW)) return false
      // Suspended Store apps keep a window that claims to be visible but is never drawn.
      const cloaked = [0]
      return dwmGetFlag(hwnd, DWMWA_CLOAKED, cloaked, 4) !== 0 || cloaked[0] === 0
    }

    return {
      minimisedWindows() {
        const found: MinimisedWindow[] = []
        enumWindows((hwnd: number | bigint) => {
          // An exception can't cross back through Windows' own code, so one odd window is skipped.
          try {
            if (!isIconic(hwnd) || !isAppWindow(hwnd)) return 1
            const title = titleOf(hwnd)
            const pid = [0]
            getProcessId(hwnd, pid)
            if (title && pid[0] !== process.pid) {
              found.push({ hwnd: BigInt(hwnd), title, exePath: exePathOf(pid[0]!) })
            }
          } catch (error) {
            console.warn('[win32] skipped a window:', error)
          }
          return 1
        }, 0)
        return found
      },
      isMinimised: (hwnd) => Boolean(isIconic(hwnd)),
      restore(hwnd) {
        // The async version returns straight away even when the other app has hung.
        showWindowAsync(hwnd, SW_RESTORE)
        setForegroundWindow(hwnd)
      },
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
    failure = error instanceof Error ? error.message.split('\n')[0]! : String(error)
    return null
  }
}

/** Why `user32` is null on a Windows machine, in words worth showing. */
export function user32Failure(): string | null {
  user32()
  return failure
}

export function user32(): User32 | null {
  if (cached === undefined) cached = load()
  return cached
}
