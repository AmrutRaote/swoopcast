import type { ReactNode } from 'react'

export default function Home(): ReactNode {
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <p className="max-w-sm text-center leading-relaxed text-soft">This server hosts videos shared from Swoopcast. Open the link you were sent to watch one.</p>
    </main>
  )
}
