// Development only: the design system's specimen, for people to look at and
// for scripts/dev/system-screenshots.mjs. `next build` never sees this file
// (see next.config.js), so nothing here reaches a deployed Worker.

import type { Metadata } from 'next'
import { TimedTurnSpecimen } from '@/app/dev/interviews/TimedTurnSpecimen'
import { Specimen } from './Specimen'

export const metadata: Metadata = { title: 'Design system · OpenInterviewer' }

export default function Page() {
  return (
    <>
      <Specimen />
      <TimedTurnSpecimen />
    </>
  )
}
