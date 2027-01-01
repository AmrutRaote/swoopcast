import type { SwoopApi } from '@shared/ipc'

declare global {
  interface Window {
    swoop: SwoopApi
  }
}
