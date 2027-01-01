import { Moon, Sun } from 'lucide-react'
import { useSyncExternalStore, type ReactNode } from 'react'
import { IconButton } from './controls'

const dark = window.matchMedia('(prefers-color-scheme: dark)')

const subscribe = (changed: () => void): (() => void) => {
  dark.addEventListener('change', changed)
  return () => dark.removeEventListener('change', changed)
}

/** Follows the system until it's used for the first time, then remembers the choice. */
export function ThemeToggle(): ReactNode {
  const isDark = useSyncExternalStore(subscribe, () => dark.matches)
  return (
    <IconButton
      label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      onClick={() => window.swoop.updateSettings({ theme: isDark ? 'light' : 'dark' })}
    >
      {isDark ? <Sun size={19} /> : <Moon size={19} />}
    </IconButton>
  )
}
