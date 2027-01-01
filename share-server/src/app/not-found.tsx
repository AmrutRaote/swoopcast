import type { ReactNode } from 'react'

export default function NotFound(): ReactNode {
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <div className="max-w-sm">
        <h1 className="text-xl font-semibold sm:text-2xl">This video isn’t here</h1>
        <p className="mt-2 leading-relaxed text-soft">It may have been deleted, or the link may be missing a few characters. Ask the person who sent it for a new one.</p>
      </div>
    </main>
  )
}
