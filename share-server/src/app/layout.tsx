import type { Metadata, Viewport } from 'next'
import type { ReactNode } from 'react'
import './globals.css'

export const metadata: Metadata = { title: 'Swoopcast', robots: { index: false, follow: false } }
export const viewport: Viewport = { themeColor: '#1a2436' }

export default function RootLayout({ children }: { children: ReactNode }): ReactNode {
  return (
    <html lang="en">
      <body className="min-h-dvh bg-bench font-sans text-ink antialiased">{children}</body>
    </html>
  )
}
