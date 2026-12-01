'use client';

import { useRef, useState } from 'react';
import { personName } from '@/components/interviews/port';
import { Button, Code as CodePart, Empty, Facts, Field, Label, Section, useFocusNext } from '@/components/ui';
import type { Person } from '@/lib/people/types';
import type { Code } from '@/lib/protocol/types';
import type { CodeRow } from '@/lib/reading/passages';
import type { AnalysisPlacePort } from './port';
import { S } from './strings';

export interface CodesSectionProps {
  studyId: string;
  codebook: readonly Code[];
  matrix: readonly CodeRow[];
  totalInterviews: number;
  people: readonly Person[];
  canWrite: boolean;
  port: Pick<AnalysisPlacePort, 'addCode'>;
  onCodeAdded: (code: Code, named?: readonly Person[], added?: boolean) => void;
  onSelectCode: (codeFilter: string) => void;
}

export function codeFilterKey(code: CodeRow['code']): string {
  if (code === null) return 'none';
  return 'codeId' in code ? `codeId:${code.codeId}` : `proposed:${code.proposed}`;
}

export function CodesSection({
  studyId,
  codebook,
  matrix,
  totalInterviews,
  people,
  canWrite,
  port,
  onCodeAdded,
  onSelectCode,
}: CodesSectionProps) {
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState('');
  const [definition, setDefinition] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const openButtonRef = useRef<HTMLButtonElement>(null);
  const labelInputRef = useRef<HTMLInputElement>(null);
  const outcomeRef = useRef<HTMLParagraphElement>(null);
  const focusNext = useFocusNext<'open' | 'input' | 'outcome'>((target) => {
    if (target === 'input') return labelInputRef.current;
    if (target === 'outcome') return outcomeRef.current;
    return openButtonRef.current;
  });

  const countByCodeId = new Map<string, number>();
  const proposedRows: Array<{ label: string; interviews: number; key: string }> = [];
  for (const row of matrix) {
    if (row.code && 'codeId' in row.code) {
      countByCodeId.set(row.code.codeId, row.interviews);
    } else if (row.code && 'proposed' in row.code) {
      proposedRows.push({ label: row.code.proposed, interviews: row.interviews, key: codeFilterKey(row.code) });
    }
  }

  const submitCode = async (wantedLabel: string, wantedDef?: string, fromForm = false) => {
    const trimmed = wantedLabel.trim();
    if (!trimmed) return;
    setBusy(true);
    setMessage(null);
    const trimmedDef = wantedDef?.trim();
    const reply = await port.addCode({
      studyId,
      label: trimmed,
      ...(trimmedDef ? { definition: trimmedDef } : {}),
    });
    setBusy(false);
    if (reply.status === 'added' || reply.status === 'exists') {
      onCodeAdded(reply.code, reply.people, reply.status === 'added');
      const words = reply.status === 'added' ? S.codes.added(reply.code.label) : S.codes.exists(reply.code.label);
      if (fromForm) {
        setLabel('');
        setDefinition('');
        setAdding(false);
      }
      setMessage(words);
      focusNext('outcome');
      return;
    }
    const words = S.reply[reply.status];
    setMessage(words);
    focusNext('outcome');
  };

  const openAction = canWrite && !adding ? (
    <Button
      ref={openButtonRef}
      variant="text"
      onClick={() => {
        setMessage(null);
        setAdding(true);
        focusNext('input');
      }}
    >
      {S.codes.openForm}
    </Button>
  ) : undefined;

  return (
    <Section id="codes" title={S.codes.title} intro={S.codes.intro} actions={openAction}>
      {adding && canWrite ? (
        <form
          className="max-w-measure space-y-3 border-l-2 border-ink-900 pl-4 font-sans"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) void submitCode(label, definition, true);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !busy) {
              event.stopPropagation();
              setAdding(false);
              focusNext('open');
            }
          }}
        >
          <Field label={S.codes.labelField}>
            <input
              ref={labelInputRef}
              type="text"
              value={label}
              maxLength={200}
              onChange={(event) => setLabel(event.target.value)}
            />
          </Field>
          <Field label={S.codes.definitionField}>
            <input
              type="text"
              value={definition}
              maxLength={2000}
              onChange={(event) => setDefinition(event.target.value)}
            />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" disabled={busy || label.trim() === ''}>
              {busy ? S.codes.saving : S.codes.save}
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                setAdding(false);
                focusNext('open');
              }}
            >
              {S.codes.cancel}
            </Button>
          </div>
        </form>
      ) : null}

      {codebook.length === 0 ? (
        <Empty>{S.codes.empty}</Empty>
      ) : (
        <ul className="divide-y divide-ink-300 border-y border-ink-300 font-sans">
          {codebook.map((code) => {
            const addedBy = personName(people, code.addedBy) ?? S.unknownPerson;
            const interviewsWithCode = countByCodeId.get(code.id) ?? 0;
            return (
              <li key={code.id} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 py-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                    <button
                      type="button"
                      onClick={() => onSelectCode(`codeId:${code.id}`)}
                      className="text-left underline-offset-4 hover:underline"
                    >
                      <CodePart label={code.label} />
                    </button>
                    <Facts items={[S.codes.addedBy(addedBy)]} />
                  </div>
                  {code.definition ? (
                    <p className="max-w-measure text-meta text-ink-700">{code.definition}</p>
                  ) : null}
                </div>
                <span className="text-meta text-ink-500">
                  {S.codes.interviewsCount(interviewsWithCode, totalInterviews)}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {proposedRows.length > 0 ? (
        <div className="space-y-2 pt-2 font-sans">
          <Label>{S.codes.proposedHeading}</Label>
          <ul className="divide-y divide-ink-300 border-y border-ink-300">
            {proposedRows.map((entry) => (
              <li key={entry.key} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 py-2.5">
                <button
                  type="button"
                  onClick={() => onSelectCode(entry.key)}
                  className="text-left underline-offset-4 hover:underline"
                >
                  <CodePart label={entry.label} proposed />
                </button>
                <div className="flex flex-wrap items-baseline gap-x-4">
                  <span className="text-meta text-ink-500">
                    {S.codes.interviewsCount(entry.interviews, totalInterviews)}
                  </span>
                  {canWrite ? (
                    <Button
                      variant="text"
                      disabled={busy}
                      onClick={() => void submitCode(entry.label)}
                    >
                      {S.codes.addToCodebook}
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {message ? (
        <p ref={outcomeRef} tabIndex={-1} className="max-w-measure font-sans text-meta text-ink-900">
          {message}
        </p>
      ) : null}
    </Section>
  );
}
