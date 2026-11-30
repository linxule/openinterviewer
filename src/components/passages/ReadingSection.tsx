'use client';

import { useRef, useState, type ReactNode } from 'react';
import { Button, Coordinate, Empty, Facts, Field, Label, READING_WORDS, Section, Time } from '@/components/ui';
import type { PassagesPort } from '@/components/interviews/port';
import { useAnnounce } from '@/components/protocol/Announcer';
import type { MethodReply } from '@/lib/storage/methods';
import { S } from './strings';

export type ShownReading = Extract<MethodReply<'listReadings'>, { status: 'readings' }>['readings'][number];

export interface ReadingSectionProps {
  port: Pick<PassagesPort, 'requestReading'>;
  interviewId: string;
  /** Every reading of the interview, whatever its state. */
  readings: readonly ShownReading[];
  /** The finished reading whose passages the page is showing, or null when there is none. */
  open: ShownReading | null;
  onOpen: (readingId: string) => void;
  /** Notes for the open reading's passages that were not found in the transcript. */
  unlocated: ReactNode;
  canWrite: boolean;
  /** Reads the interview's readings again. */
  onReload: () => Promise<void>;
  className?: string;
}

const DAY = { day: 'numeric', month: 'short', year: 'numeric' } as const;

/**
 * The model's reading of one interview: which model made it and when, its
 * summary, which reading is shown when there are several, the suggestions it
 * could not place, and "Get a new reading". A new reading adds to the
 * earlier ones; nothing is replaced.
 */
export function ReadingSection({ port, interviewId, readings, open, onOpen, unlocated, canWrite, onReload, className }: ReadingSectionProps) {
  const announce = useAnnounce();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ words: string; check?: true } | null>(null);
  // One key for one ask: a repeat after an unconfirmed reply is the same request.
  const attempt = useRef<string | null>(null);

  const finished = readings.filter((reading) => reading.state === 'complete').sort((a, b) => a.generation - b.generation);
  const latest = readings.reduce<ShownReading | null>((found, reading) => (!found || reading.generation > found.generation ? reading : found), null);
  const waiting = latest !== null && (latest.state === 'pending' || latest.state === 'claimed' || latest.state === 'started');

  const say = (next: { words: string; check?: true }) => {
    setMessage(next);
    announce(next.words);
  };

  const ask = async () => {
    attempt.current ??= crypto.randomUUID();
    setBusy(true);
    const reply = await port.requestReading({ interviewId, expectedGeneration: latest?.generation ?? 0, idempotencyKey: attempt.current });
    setBusy(false);
    if (reply.status === 'ambiguous') return say({ words: S.reading.unconfirmed, check: true });
    attempt.current = null;
    if (reply.status === 'accepted' || reply.status === 'existing') {
      await onReload();
      say({ words: S.reading.requested });
    } else if (reply.status === 'state-changed') {
      await onReload();
      say({ words: S.reading.stateChanged });
    } else if (reply.status === 'limited') say({ words: S.reading.limited(reply.retryAfterSeconds) });
    else say({ words: S.reply[reply.status] });
  };

  const check = async () => {
    await onReload();
    setMessage(null);
  };

  const get = canWrite && !waiting
    ? <Button variant="text" disabled={busy} onClick={() => void ask()}>{busy ? S.reading.asking : S.reading.get}</Button>
    : null;

  return (
    <Section id="reading" title={S.reading.title} intro={get ? S.reading.cost : undefined} actions={open ? get : undefined} className={className}>
      {open === null && !waiting ? <Empty action={get}>{S.reading.none}</Empty> : null}
      {open ? (
        <>
          {finished.length > 1 ? (
            <Field label={S.reading.choose}>
              <select value={open.id} onChange={(event) => onOpen(event.target.value)}>
                {finished.map((reading, index) => (
                  <option key={reading.id} value={reading.id}>
                    {S.reading.option(index + 1, finished.length, reading.completedAt === null ? null : new Intl.DateTimeFormat(undefined, DAY).format(reading.completedAt))}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          <p>
            <Facts
              items={[
                open.execution ? (
                  <>
                    {READING_WORDS.by} {open.execution.model === null ? S.reading.noModelNamed : <Coordinate>{open.execution.model}</Coordinate>}
                    {open.completedAt === null ? null : <>, <Time at={open.completedAt} /></>}
                  </>
                ) : open.completedAt === null ? null : <Time at={open.completedAt} />,
                S.reading.codebook(open.specRevision),
              ]}
            />
          </p>
          <p className="max-w-measure whitespace-pre-wrap font-sans text-body text-ink-700">{open.summary ?? S.reading.noSummary}</p>
        </>
      ) : null}
      {unlocated ? (
        <div className="max-w-measure">
          <Label>{S.reading.notFound}</Label>
          <div className="mt-3 space-y-4">{unlocated}</div>
        </div>
      ) : null}
      {latest && latest.state !== 'complete' ? (
        <p className="font-sans text-body text-ink-900">
          {S.reading.state[latest.state]}{' '}
          {waiting ? <Button variant="text" onClick={() => void check()}>{S.reading.checkFor}</Button> : null}
        </p>
      ) : null}
      {message ? (
        <p className="max-w-measure font-sans text-body text-ink-900">
          {message.words}{' '}
          {message.check ? <Button variant="text" onClick={() => void check()}>{S.check}</Button> : null}
        </p>
      ) : null}
    </Section>
  );
}
