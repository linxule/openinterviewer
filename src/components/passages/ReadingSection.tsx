'use client';

import { useRef, useState, type ReactNode } from 'react';
import { Button, Coordinate, Empty, Facts, Field, Label, Outcome, READING_WORDS, Section, Time, useOutcome } from '@/components/ui';
import type { PassagesPort } from '@/components/interviews/port';
import { ModelPicker } from '@/components/protocol/Models';
import type { Code, ModelChoice } from '@/lib/protocol/types';
import { sameModelChoice } from '@/lib/reading/passages';
import type { Passage } from '@/lib/reading/types';
import type { MethodReply } from '@/lib/storage/methods';
import { modelRef, readingModelRef, servedModel } from './compare';
import { ReadingCompared, type ReadingSide } from './ReadingCompared';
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
  /** The study's reading model: what a new reading uses unless another is chosen here. */
  studyModel: ModelChoice;
  /** Every passage of the interview; with two finished readings, the model's passages in each are compared. */
  passages: readonly Passage[];
  codebook: readonly Code[];
  /** The interview's language, for the words quoted in a comparison. */
  lang?: string;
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
 * summary, which reading is shown when there are several and how it compares
 * with another, the suggestions it could not place, and "Get a new reading",
 * by the study's reading model or by another chosen here. A new reading adds
 * to the earlier ones; nothing is replaced.
 */
export function ReadingSection({
  port, interviewId, readings, open, onOpen, studyModel, passages, codebook, lang, unlocated, canWrite, onReload, className,
}: ReadingSectionProps) {
  const [busy, setBusy] = useState(false);
  const [chosen, setChosen] = useState<ModelChoice | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [comparedId, setComparedId] = useState<string | null>(null);
  // Said after the button that asked may be gone (a reading is waiting): the sentence holds focus.
  const { said: message, say, clear, ref: saidRef } = useOutcome<{ words: string; failed?: true; check?: true }>();
  // One key for one ask: a repeat after an unconfirmed reply is the same request, and another model or generation is another.
  const attempt = useRef<{ key: string; signature: string } | null>(null);

  const finished = readings.filter((reading) => reading.state === 'complete').sort((a, b) => a.generation - b.generation);
  const latest = readings.reduce<ShownReading | null>((found, reading) => (!found || reading.generation > found.generation ? reading : found), null);
  const waiting = latest !== null && (latest.state === 'pending' || latest.state === 'claimed' || latest.state === 'started');

  const model = chosen ?? studyModel;
  const custom = !sameModelChoice(model, studyModel);

  const ask = async () => {
    const expectedGeneration = latest?.generation ?? 0;
    const signature = [expectedGeneration, model.provider, model.model].join('\u0000');
    const held = attempt.current?.signature === signature ? attempt.current : (attempt.current = { key: crypto.randomUUID(), signature });
    setBusy(true);
    const reply = await port.requestReading({ interviewId, expectedGeneration, idempotencyKey: held.key, ...(custom ? { model } : {}) });
    setBusy(false);
    if (reply.status === 'ambiguous') return say({ words: S.reading.unconfirmed, check: true });
    attempt.current = null;
    if (reply.status === 'accepted' || reply.status === 'existing') {
      setChosen(null);
      setChoosing(false);
      await onReload();
      say({ words: S.reading.requested });
    } else if (reply.status === 'state-changed') {
      await onReload();
      say({ words: S.reading.stateChanged });
    } else if (reply.status === 'limited') say({ words: S.reading.limited(reply.retryAfterSeconds), failed: true });
    else say({ words: S.reply[reply.status], failed: true });
  };

  const check = async () => {
    await onReload();
    clear();
  };

  const get = canWrite && !waiting
    ? (
      <>
        <Button variant="text" aria-expanded={choosing} onClick={() => setChoosing(!choosing)}>{S.reading.chooseModel}</Button>
        <Button variant="text" pending={busy && S.reading.asking} onClick={() => void ask()}>{S.reading.get}</Button>
      </>
    )
    : null;

  const others = open ? finished.filter((reading) => reading.id !== open.id) : [];
  const against = others.find((reading) => reading.id === comparedId) ?? others[others.length - 1] ?? null;
  const side = (reading: ShownReading, ambiguous: boolean): ReadingSide => {
    const ref = readingModelRef(reading);
    return { id: reading.id, model: ref, nth: ambiguous || ref === null ? finished.indexOf(reading) + 1 : null };
  };
  const alike = open && against ? readingModelRef(open) === readingModelRef(against) : false;
  const on = (reading: ShownReading) => (reading.completedAt === null ? null : new Intl.DateTimeFormat(undefined, DAY).format(reading.completedAt));
  const options = (list: readonly ShownReading[]) => list.map((reading) => (
    <option key={reading.id} value={reading.id}>
      {S.reading.option(finished.indexOf(reading) + 1, finished.length, on(reading), readingModelRef(reading))}
    </option>
  ));

  const ref = open ? readingModelRef(open) : null;
  const served = open ? servedModel(open) : null;

  return (
    <Section
      id="reading"
      title={S.reading.title}
      intro={get && (choosing || custom) ? (custom ? <>{S.reading.costChosen} <Coordinate>{modelRef(model)}</Coordinate> {S.reading.costChosenRest}</> : S.reading.cost) : undefined}
      actions={open ? get : undefined}
      className={className}
    >
      {get && choosing ? <ModelPicker legend={S.reading.modelLegend} value={model} onChoose={setChosen} onDone={() => setChoosing(false)} /> : null}
      {open === null && !waiting ? <Empty action={get}>{S.reading.none}</Empty> : null}
      {open ? (
        <>
          {finished.length > 1 ? (
            <Field label={S.reading.choose}>
              <select value={open.id} onChange={(event) => onOpen(event.target.value)}>{options(finished)}</select>
            </Field>
          ) : null}
          {others.length > 1 && against ? (
            <Field label={S.reading.compare.choose}>
              <select value={against.id} onChange={(event) => setComparedId(event.target.value)}>{options(others)}</select>
            </Field>
          ) : null}
          <p>
            <Facts
              items={[
                open.execution || open.model ? (
                  <>
                    {READING_WORDS.by} {ref === null ? S.reading.noModelNamed : <Coordinate>{ref}</Coordinate>}
                    {open.completedAt === null ? null : <>, <Time at={open.completedAt} /></>}
                  </>
                ) : open.completedAt === null ? null : <Time at={open.completedAt} />,
                served ? <>{S.reading.served} <Coordinate>{served}</Coordinate></> : null,
                S.reading.codebook(open.specRevision),
              ]}
            />
          </p>
          <p className="max-w-measure whitespace-pre-wrap font-sans text-body text-ink-700">{open.summary ?? S.reading.noSummary}</p>
          {against ? <ReadingCompared passages={passages} codebook={codebook} first={side(open, alike)} second={side(against, alike)} lang={lang} /> : null}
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
        <Outcome ref={saidRef} failed={message.failed} className="max-w-measure">
          {message.words}{' '}
          {message.check ? <Button variant="text" onClick={() => void check()}>{S.check}</Button> : null}
        </Outcome>
      ) : null}
    </Section>
  );
}
