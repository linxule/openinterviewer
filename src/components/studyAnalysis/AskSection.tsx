'use client';

import { useRef, useState } from 'react';
import { Button, Citation, Coordinate, Empty, Facts, Field, Label, Section, TextLink, Time, useAnnounce, useFocusNext } from '@/components/ui';
import type { ExplorationAnswer } from '@/lib/exploration/types';
import type { EvidenceRef } from '@/types';
import type { AnalysisPlacePort } from './port';
import { S } from './strings';

export interface AskSectionProps {
  studyId: string;
  interviewsHref: string;
  interviewNumberById: ReadonlyMap<string, number>;
  answers: readonly ExplorationAnswer[];
  canWrite: boolean;
  port: Pick<AnalysisPlacePort, 'askQuestion'>;
  onAnswered: (answer: ExplorationAnswer) => void;
}

export function AskSection({
  studyId,
  interviewsHref,
  interviewNumberById,
  answers,
  canWrite,
  port,
  onAnswered,
}: AskSectionProps) {
  const announce = useAnnounce();
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const askKeyRef = useRef<string | null>(null);
  const latestAnswerRef = useRef<HTMLLIElement>(null);

  const focusNext = useFocusNext<'answer'>(() => latestAnswerRef.current);

  const submit = async () => {
    const trimmed = question.trim();
    if (!trimmed) return;
    askKeyRef.current ??= crypto.randomUUID();
    setBusy(true);
    setMessage(null);
    const reply = await port.askQuestion({
      studyId,
      question: trimmed,
      idempotencyKey: askKeyRef.current,
    });
    setBusy(false);
    if (reply.status === 'answered') {
      askKeyRef.current = null;
      setQuestion('');
      onAnswered(reply.answer);
      announce(S.ask.asked);
      focusNext('answer');
      return;
    }
    const errWords = reply.status === 'empty'
      ? 'Keep at least one interview before asking about transcripts.'
      : reply.status === 'too-large'
        ? 'The transcripts exceed one question’s size limit.'
        : reply.status === 'quota'
          ? 'Shared AI budget or saved-question limit reached.'
          : S.reply.unavailable;
    setMessage(errWords);
    announce(errWords);
  };

  const renderEvidenceRefs = (refs: readonly EvidenceRef[]) => {
    if (refs.length === 0) return null;
    return (
      <span className="space-x-1.5">
        {refs.map((ref, idx) => {
          const number = (ref.interviewId ? interviewNumberById.get(ref.interviewId) : undefined) ?? idx + 1;
          const label = S.turnLabel(number, ref.turnIndex);
          return (
            <Citation key={`${ref.interviewId ?? idx}-${ref.turnIndex}-${idx}`} label={label}>
              <span className="block space-y-1.5">
                <span className="flex flex-wrap items-baseline justify-between gap-2 font-sans text-meta text-ink-500">
                  <Coordinate>{S.turnCoord(number, ref.turnIndex)}</Coordinate>
                  <TextLink href={`${interviewsHref}/${number}#turn-${ref.turnIndex}`}>
                    {S.openTranscript}
                  </TextLink>
                </span>
                <span className="block text-prose text-ink-900">{ref.quote}</span>
              </span>
            </Citation>
          );
        })}
      </span>
    );
  };

  return (
    <Section id="ask" title={S.ask.title} intro={S.ask.intro}>
      {canWrite ? (
        <form
          className="max-w-measure space-y-3 font-sans"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) void submit();
          }}
        >
          <Field label={S.ask.questionField}>
            <textarea
              rows={3}
              value={question}
              maxLength={2000}
              onChange={(event) => setQuestion(event.target.value)}
            />
          </Field>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" disabled={busy || question.trim() === ''}>
              {busy ? S.ask.submitting : S.ask.submit}
            </Button>
            {message ? <span className="text-meta text-ink-900">{message}</span> : null}
          </div>
        </form>
      ) : null}

      {answers.length === 0 ? (
        <Empty>{S.ask.empty}</Empty>
      ) : (
        <ul className="divide-y divide-ink-300 border-y border-ink-300 font-sans">
          {answers.map((entry, idx) => (
            <li
              key={entry.id}
              ref={idx === 0 ? latestAnswerRef : undefined}
              tabIndex={idx === 0 ? -1 : undefined}
              className="space-y-3 py-5"
            >
              <div className="space-y-1">
                <h3 className="text-heading text-ink-900">{entry.question}</h3>
                <Facts
                  items={[
                    ...(entry.execution ? [<Coordinate key="m">{entry.execution.model}</Coordinate>] : []),
                    <Time key="t" at={entry.updatedAt} />,
                    S.ask.interviewsScope(entry.scope.selectedCount, entry.scope.totalSaved),
                  ]}
                />
              </div>

              {entry.status === 'running' ? (
                <p className="text-meta text-ink-500">{S.ask.running}</p>
              ) : entry.status === 'failed' ? (
                <p className="text-meta text-error">{S.ask.failed}</p>
              ) : entry.status === 'recovery-required' ? (
                <p className="text-meta text-ink-700">{S.ask.recoveryRequired}</p>
              ) : entry.result ? (
                <div className="space-y-4">
                  <p className="max-w-measure whitespace-pre-wrap text-body text-ink-900">{entry.result.answer}</p>

                  {entry.result.findings.length > 0 ? (
                    <ul className="space-y-3">
                      {entry.result.findings.map((finding, fIdx) => (
                        <li key={fIdx} className="space-y-1.5 border-l-2 border-ink-300 pl-4">
                          <p className="text-body font-semibold text-ink-900">{finding.heading}</p>
                          <p className="max-w-measure text-body text-ink-700">{finding.interpretation}</p>
                          <div className="space-y-1 text-meta text-ink-700">
                            {finding.supporting.length > 0 ? (
                              <div className="flex flex-wrap items-baseline gap-2">
                                <span className="font-semibold text-ink-900">{S.ask.supporting}:</span>
                                {renderEvidenceRefs(finding.supporting)}
                              </div>
                            ) : null}
                            {finding.challenging.length > 0 ? (
                              <div className="flex flex-wrap items-baseline gap-2">
                                <span className="font-semibold text-ink-900">{S.ask.challenging}:</span>
                                {renderEvidenceRefs(finding.challenging)}
                              </div>
                            ) : null}
                            {finding.uncertain.length > 0 ? (
                              <div className="flex flex-wrap items-baseline gap-2">
                                <span className="font-semibold text-ink-900">{S.ask.uncertain}:</span>
                                {renderEvidenceRefs(finding.uncertain)}
                              </div>
                            ) : null}
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : null}

                  {entry.result.limitations.length > 0 ? (
                    <div className="space-y-1">
                      <Label>{S.ask.limitations}</Label>
                      <ul className="list-disc space-y-1 pl-5 max-w-measure text-meta text-ink-700">
                        {entry.result.limitations.map((lim, lIdx) => (
                          <li key={lIdx}>{lim}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
