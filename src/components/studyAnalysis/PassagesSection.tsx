'use client';

import { forwardRef, useRef } from 'react';
import { PassageNote } from '@/components/passages/PassageNote';
import { codeLabel, type PassageDecision, type ShownPassage } from '@/components/passages/shown';
import { Button, Citation, Empty, Field, Section, TextLink, Verbatim, useFocusNext } from '@/components/ui';
import { cn } from '@/lib/cn';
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
  /** The turn's place in the recording ("14:32"), when the transcript holds one. */
  offset: string | null;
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
  showAllUnfiltered: boolean;
  onShowAllUnfiltered: () => void;
  onCodeFilterChange: (next: string | null) => void;
  onInterviewFilterChange: (next: string | null) => void;
  port: Pick<AnalysisPlacePort, 'setDecision' | 'addCode' | 'listMemos' | 'addMemo' | 'editMemo' | 'deleteMemo'>;
  onCodeAdded: (code: Code) => void;
  onDecision: (interviewId: string, decision: PassageDecision, named?: readonly Person[]) => void;
  onReloadInterview: (interviewId: string) => Promise<void>;
}

const UNFILTERED_PASSAGES_CAP = 12;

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
    showAllUnfiltered,
    onShowAllUnfiltered,
    onCodeFilterChange,
    onInterviewFilterChange,
    port,
    onCodeAdded,
    onDecision,
    onReloadInterview,
  },
  headingFocusRef,
) {
  const rowRefs = useRef<Map<number, HTMLLIElement>>(new Map());
  const focusNext = useFocusNext<number>((index) => rowRefs.current.get(index) ?? null);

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
  const capped = !hasFilter && !showAllUnfiltered && filtered.length > UNFILTERED_PASSAGES_CAP;

  return (
    <Section
      id="passages"
      title={S.passages.title}
      headingRef={headingFocusRef}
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
        <>
          <ul>
            {filtered.map((item, index) => {
              const { passage } = item.shown;
              const span = passage.span;
              const hidden = capped && index >= UNFILTERED_PASSAGES_CAP;
              const href = span
                ? `${interviewsHref}/${item.interviewNumber}#turn-${span.turn}`
                : `${interviewsHref}/${item.interviewNumber}`;
              return (
                <li
                  key={passage.id}
                  ref={(el) => {
                    if (el) rowRefs.current.set(index, el);
                    else rowRefs.current.delete(index);
                  }}
                  tabIndex={-1}
                  hidden={hidden}
                  className={cn(
                    'grid gap-4 py-5 md:grid-cols-[minmax(0,1fr)_20rem] md:gap-8',
                    hidden && 'hidden',
                  )}
                >
                  <div className="min-w-0 space-y-2">
                    {span ? (
                      <>
                        <p className="font-sans text-meta text-ink-500">{S.interviewName(item.interviewNumber)}</p>
                        <Verbatim size="prose" hang className="text-ink-900">
                          {passage.text}{' '}
                          <Citation
                            label={S.turnShort(span.turn)}
                            question={item.questionText ?? undefined}
                            words={item.turnText ?? passage.text}
                            where={S.turnCoord(item.interviewNumber, span.turn, item.offset)}
                            action={<TextLink href={href}>{S.openTranscript}</TextLink>}
                          />
                        </Verbatim>
                      </>
                    ) : (
                      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 font-sans">
                        <span className="text-meta text-ink-500">{S.interviewName(item.interviewNumber)}</span>
                        <TextLink href={href}>{S.openTranscript}</TextLink>
                      </div>
                    )}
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
          {capped ? (
            <div className="pt-2">
              <Button
                variant="quiet"
                onClick={() => {
                  onShowAllUnfiltered();
                  focusNext(UNFILTERED_PASSAGES_CAP);
                }}
              >
                {S.passages.showAllCount(filtered.length)}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </Section>
  );
});
