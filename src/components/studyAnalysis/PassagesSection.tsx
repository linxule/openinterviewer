'use client';

import { forwardRef } from 'react';
import { PassageNote } from '@/components/passages/PassageNote';
import { codeLabel, type PassageDecision, type ShownPassage } from '@/components/passages/shown';
import { Button, Citation, Coordinate, Empty, Facts, Field, Section, TextLink, Verbatim } from '@/components/ui';
import type { Person } from '@/lib/people/types';
import type { Code } from '@/lib/protocol/types';
import type { Memo } from '@/lib/reading/types';
import { codeFilterKey } from './CodesSection';
import type { AnalysisPlacePort } from './port';
import { S } from './strings';

export interface StudyPassageItem {
  interviewId: string;
  interviewNumber: number;
  shown: ShownPassage;
  /** Preceding interviewer turn text, when the passage has a located span. */
  questionText: string | null;
  /** Full participant turn text, when located. */
  turnText: string | null;
}

export interface PassagesSectionProps {
  studyId: string;
  interviewsHref: string;
  person: Person;
  people: readonly Person[];
  codebook: readonly Code[];
  interviews: readonly { id: string; number: number }[];
  items: readonly StudyPassageItem[];
  memos: { memos: readonly Memo[]; people: readonly Person[] } | null;
  canWrite: boolean;
  codeFilter: string | null;
  interviewFilter: string | null;
  onCodeFilterChange: (next: string | null) => void;
  onInterviewFilterChange: (next: string | null) => void;
  port: Pick<AnalysisPlacePort, 'setDecision' | 'addCode' | 'listMemos' | 'addMemo' | 'editMemo' | 'deleteMemo'>;
  onCodeAdded: (code: Code) => void;
  onDecision: (interviewId: string, decision: PassageDecision, named?: readonly Person[]) => void;
  onReloadInterview: (interviewId: string) => Promise<void>;
}

export const PassagesSection = forwardRef<HTMLHeadingElement, PassagesSectionProps>(function PassagesSection(
  {
    studyId,
    interviewsHref,
    person,
    people,
    codebook,
    interviews,
    items,
    memos,
    canWrite,
    codeFilter,
    interviewFilter,
    onCodeFilterChange,
    onInterviewFilterChange,
    port,
    onCodeAdded,
    onDecision,
    onReloadInterview,
  },
  headingFocusRef,
) {
  const activeItems = items.filter((item) => !item.shown.removed);
  const interviewsWithPassages = new Set(activeItems.map((item) => item.interviewId)).size;

  const codeOptions = new Map<string, string>();
  for (const code of codebook) codeOptions.set(`codeId:${code.id}`, code.label);
  for (const item of items) {
    const key = codeFilterKey(item.shown.code);
    if (!codeOptions.has(key)) {
      if (item.shown.code === null) codeOptions.set('none', S.noCode);
      else codeOptions.set(key, S.passages.proposedSuffix(codeLabel(item.shown.code, codebook).label));
    }
  }

  const filtered = items.filter((item) => {
    if (interviewFilter && item.interviewId !== interviewFilter) return false;
    if (codeFilter && codeFilterKey(item.shown.code) !== codeFilter) return false;
    return true;
  });

  const hasFilter = codeFilter !== null || interviewFilter !== null;

  return (
    <Section
      id="passages"
      title={S.passages.title}
      intro={S.passages.intro(activeItems.length, interviewsWithPassages, interviews.length)}
      actions={
        hasFilter ? (
          <Button
            variant="text"
            onClick={() => {
              onCodeFilterChange(null);
              onInterviewFilterChange(null);
            }}
          >
            {S.passages.clearFilter}
          </Button>
        ) : undefined
      }
    >
      <div ref={headingFocusRef} tabIndex={-1} className="sr-only">
        {S.passages.title}
      </div>

      {items.length > 0 ? (
        <div className="flex flex-wrap items-end gap-4 font-sans">
          <Field label={S.passages.filterCode}>
            <select
              value={codeFilter ?? ''}
              onChange={(event) => onCodeFilterChange(event.target.value || null)}
            >
              <option value="">{S.passages.allCodes}</option>
              {[...codeOptions.entries()].map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label={S.passages.filterInterview}>
            <select
              value={interviewFilter ?? ''}
              onChange={(event) => onInterviewFilterChange(event.target.value || null)}
            >
              <option value="">{S.passages.allInterviews}</option>
              {interviews.map((interview) => (
                <option key={interview.id} value={interview.id}>
                  {S.interviewName(interview.number)}
                </option>
              ))}
            </select>
          </Field>
        </div>
      ) : null}

      {items.length === 0 ? (
        <Empty>{S.passages.empty}</Empty>
      ) : filtered.length === 0 ? (
        <Empty>{S.passages.filteredEmpty}</Empty>
      ) : (
        <ul className="divide-y divide-ink-300 border-y border-ink-300">
          {filtered.map((item) => {
            const { passage } = item.shown;
            const span = passage.span;
            const href = span
              ? `${interviewsHref}/${item.interviewNumber}#turn-${span.turn}`
              : `${interviewsHref}/${item.interviewNumber}`;
            return (
              <li
                key={passage.id}
                className="grid gap-4 py-5 md:grid-cols-[minmax(0,1fr)_20rem] md:gap-8"
              >
                <div className="min-w-0 space-y-2">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 font-sans">
                    <Facts
                      items={[
                        S.interviewName(item.interviewNumber),
                        ...(span ? [<Coordinate key="t">{S.turnShort(span.turn)}</Coordinate>] : []),
                      ]}
                    />
                    <TextLink href={href}>{S.openTranscript}</TextLink>
                  </div>

                  {span ? (
                    <div className="space-y-2">
                      <Verbatim size="prose" className="text-ink-900">
                        {`“${passage.text}”`}{' '}
                        <Citation
                          label={S.turnShort(span.turn)}
                          question={item.questionText ?? undefined}
                        >
                          <span className="block space-y-1">
                            <span className="block font-sans text-meta text-ink-500">
                              <Coordinate>{S.turnCoord(item.interviewNumber, span.turn)}</Coordinate>
                            </span>
                            <span className="block text-prose text-ink-900">
                              {item.turnText ?? passage.text}
                            </span>
                          </span>
                        </Citation>
                      </Verbatim>
                    </div>
                  ) : null}
                </div>

                <div className="min-w-0">
                  <PassageNote
                    port={port}
                    studyId={studyId}
                    person={person}
                    people={people}
                    memos={memos}
                    canWrite={canWrite}
                    shown={item.shown}
                    codebook={codebook}
                    onCodeAdded={onCodeAdded}
                    onDecision={(decision, named) => onDecision(item.interviewId, decision, named)}
                    onCheck={() => onReloadInterview(item.interviewId)}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
});
