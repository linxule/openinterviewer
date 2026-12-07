import type { Metadata, Viewport } from 'next'
// Self-hosted fonts (src/fonts). fonts.css must precede latin.ts: see its header.
import '@/fonts/fonts.css'
import '@/fonts/latin'
import './globals.css'
import mark from './mark.svg'

export const metadata: Metadata = {
  title: 'OpenInterviewer',
  description: 'AI-assisted qualitative research interviews with evidence-linked synthesis',
  // Imported, not the app/icon.svg file convention: the bundle serves it under
  // /_next/static/, which every installation's Cloudflare Access lets through,
  // so a participant's page and the public pages show it too.
  icons: { icon: { url: mark.src, type: 'image/svg+xml' } },
}

// A bottom-pinned composer needs the software keyboard to shrink the layout
// viewport, not just the visual one. Chromium honours interactive-widget;
// browsers that do not implement it ignore the token and keep today's
// behaviour, so this is additive. Zoom is deliberately left enabled.
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  interactiveWidget: 'resizes-content',
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en">
      <body className="min-h-dvh bg-paper-0 font-sans text-ink-700 antialiased">
        {children}
      </body>
    </html>
  )
}
