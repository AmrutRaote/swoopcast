import type { swoop } from './lib/swoop'

declare global {
  interface Window {
    swoop: typeof swoop
  }
}
