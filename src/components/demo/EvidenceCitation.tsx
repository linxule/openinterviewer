import { useState } from 'react';
import { Button, Citation } from '@/components/ui';
import type { DemoInterview } from './records';

export function EvidenceCitation({ interview, visitor, turn, label, initiallyOpen = false, onTrace }: {
  interview: DemoInterview;
  /** The number of the interview the visitor gave, which is said as scripted rather than by number. */
  visitor: number;
  turn: number;
  label: string;
  initiallyOpen?: boolean;
  onTrace?: () => void;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const quote = interview.turns[turn - 1];
  if (!quote || quote.speaker !== 'participant') return null;

  const where = interview.number === visitor ? `Scripted demo · ${interview.participant}` : `Interview ${interview.number}`;
  return (
    <Citation
      label={label}
      question={interview.turns[turn - 2]?.text}
      words={quote.text}
      where={`${where} · turn ${turn}`}
      action={onTrace ? <Button type="button" variant="text" onClick={onTrace}>Trace in interview</Button> : undefined}
      open={open}
      onOpenChange={setOpen}
    />
  );
}
