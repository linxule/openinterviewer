// The app's own 404. Next's built-in one ships an unlayered `body { background: #fff }`,
// which outranks the layered Tailwind 4 utilities on <body> (bg-paper-0).
import Link from 'next/link'
import { Label, Page, QUIET_LINK } from '@/components/ui'

export default function NotFound() {
  return (
    <main className="min-h-dvh bg-paper-0">
      <Page className="space-y-4 py-12 md:py-20">
        <Label className="block">404</Label>
        <h1 className="font-sans text-title text-ink-900">This page could not be found.</h1>
        <Link href="/" className={QUIET_LINK}>Go to the start page</Link>
      </Page>
    </main>
  )
}
