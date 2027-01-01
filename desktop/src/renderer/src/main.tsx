import { StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { Countdown } from './hud/Countdown'
import { Hud } from './hud/Hud'
import { swoop } from './lib/swoop'
import './styles.css'

window.swoop = swoop

// One bundle, three kinds of window. Rust picks which with the hash.
function view(): ReactNode {
  const [, name, arg] = location.hash.slice(1).split('/')
  if (name === 'hud') return <Hud />
  if (name === 'countdown') return <Countdown from={Number(arg)} />
  return <App />
}

// The browser's own menu offers Reload and Back, which mean nothing in an app. Text boxes keep theirs for pasting.
window.addEventListener('contextmenu', (e) => (e.target as Element).closest('input') || e.preventDefault())

const overlay = location.hash.length > 2
if (overlay) document.body.style.background = 'transparent'
createRoot(document.getElementById('root')!).render(<StrictMode>{view()}</StrictMode>)
