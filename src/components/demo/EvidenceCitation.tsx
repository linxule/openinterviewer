import { useState } from 'react';
import { Button, Citation, Coordinate } from '@/components/ui';
import { MAYA_NUMBER } from './maya';
import type { DemoInterview } from './records';

export function EvidenceCitation({ interview, turn, label, initiallyOpen = false, onTrace }: {
  interview: DemoInterview;
  turn: number;
  label: string;
  initiallyOpen?: boolean;
  onTrace?: () => void;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const quote = interview.turns[turn - 1];
  if (!quote || quote.speaker !== 'participant') return null;

  const where = interview.number === MAYA_NUMBER ? 'Scripted demo · Maya' : `Interview ${interview.number}`;
  return (
    <Citation label={label} question={interview.turns[turn - 2]?.text} open={open} onOpenChange={setOpen}>
      <span className="block text-prose text-ink-900">“{quote.text}”</span>
      <Coordinate className="mt-2 block">{where} · turn {turn}</Coordinate>
      {onTrace ? (
        <Button type="button" variant="text" onClick={onTrace}>Trace in interview</Button>
      ) : null}
    </Citation>
  );
}
