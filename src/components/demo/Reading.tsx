import { EvidenceCitation } from './EvidenceCitation';
import type { DemoInterview, DemoReading } from './records';

/** An interview's reading as the researcher reads it, said once to be pre-written: no model ran in the demo. */
export function DemoReadingView({ interview, reading, visitor, initiallyOpen, heading: Heading }: {
  interview: DemoInterview;
  reading: DemoReading;
  visitor: number;
  initiallyOpen: boolean;
  /** The level of the reading's theme in the screen around it. */
  heading: 'h3' | 'h4';
}) {
  return (
    <div className="max-w-measure space-y-4">
      <p className="text-meta text-ink-500">Pre-written for this demo. No model wrote this reading.</p>
      <Heading className="text-heading text-ink-900">{reading.theme}</Heading>
      <p className="text-prose text-ink-900">{reading.summary}</p>
      <p>
        {reading.interpretation}{' '}
        <EvidenceCitation
          label={`t.${reading.evidenceTurn}`}
          interview={interview}
          visitor={visitor}
          turn={reading.evidenceTurn}
          initiallyOpen={initiallyOpen}
        />
      </p>
      {reading.hypothesis ? (
        <div>
          <Heading className="text-body font-bold text-ink-900">Follow-up question to test</Heading>
          <p className="mt-1">{reading.hypothesis}</p>
        </div>
      ) : null}
      {reading.nuance ? (
        <div>
          <Heading className="text-body font-bold text-ink-900">Nuance worth keeping</Heading>
          <p className="mt-1">{reading.nuance}</p>
        </div>
      ) : null}
    </div>
  );
}
