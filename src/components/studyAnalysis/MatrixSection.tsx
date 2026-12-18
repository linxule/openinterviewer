'use client';

import { codeLabel } from '@/components/passages/shown';
import { Button, Code as CodePart, Coordinate, Section } from '@/components/ui';
import type { Code } from '@/lib/protocol/types';
import type { CodeRow, InterviewPassages } from '@/lib/reading/passages';
import { codeFilterKey } from './CodesSection';
import { S } from './strings';

export interface MatrixSectionProps {
  codebook: readonly Code[];
  interviews: readonly InterviewPassages[];
  matrix: readonly CodeRow[];
  activeCode: string | null;
  activeInterviewId: string | null;
  onSelectCell: (codeKey: string, interviewId: string | null) => void;
  /** The model whose readings are counted, and the interviews it has not read; null counts each interview's latest reading. */
  lens: { model: string; unread: ReadonlySet<string> } | null;
}

export function MatrixSection({
  codebook,
  interviews,
  matrix,
  activeCode,
  activeInterviewId,
  onSelectCell,
  lens,
}: MatrixSectionProps) {
  if (interviews.length === 0 || matrix.length === 0) return null;

  return (
    <Section
      id="matrix"
      title={S.matrix.title}
      intro={lens ? (
        <>
          {S.matrix.lensIntro} <Coordinate>{lens.model}</Coordinate>
          {S.matrix.lensIntroTail}
        </>
      ) : S.matrix.intro}
    >
      <div className="relative overflow-x-auto">
        <table className="w-full border-collapse text-left font-sans text-meta">
          <thead>
            <tr className="text-ink-500">
              <th scope="col" className="py-2.5 pr-4 font-semibold text-ink-900">
                {S.matrix.codeColumn}
              </th>
              <th scope="col" className="px-3 py-2.5 text-right font-semibold text-ink-900">
                {S.matrix.interviewsColumn}
              </th>
              {interviews.map((interview) => (
                <th key={interview.interviewId} scope="col" className="whitespace-nowrap px-2.5 py-2.5 text-right font-semibold text-ink-900">
                  {S.interviewName(interview.number)}
                  {/* An empty column under a lens is an interview that model has not read, not one with nothing in it. */}
                  {lens?.unread.has(interview.interviewId) ? (
                    <>
                      {' '}
                      <span className="block font-normal text-ink-500">{S.matrix.noReading}</span>
                    </>
                  ) : null}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matrix.map((row) => {
              const key = codeFilterKey(row.code);
              const rendered = row.code ? codeLabel(row.code, codebook) : null;
              const plainName = rendered ? rendered.label : S.noCode;
              const isRowSelected = activeCode === key && activeInterviewId === null;
              return (
                <tr key={key} className="align-middle">
                  <th scope="row" className="py-2.5 pr-4 font-normal">
                    <Button variant="text" aria-pressed={isRowSelected} onClick={() => onSelectCell(key, null)} className="justify-start text-left md:min-h-8">
                      {rendered ? (
                        <CodePart label={rendered.label} proposed={rendered.proposed} />
                      ) : (
                        <span className="text-ink-500">{S.noCode}</span>
                      )}
                    </Button>
                  </th>
                  <td className="px-3 py-2.5 text-right tabular-nums text-ink-700" data-matrix-interviews={key}>
                    {row.interviews}
                  </td>
                  {row.cells.map((cell, columnIndex) => {
                    const interview = interviews[columnIndex];
                    const count = cell.length;
                    const isCellSelected = activeCode === key && activeInterviewId === interview.interviewId;
                    return (
                      <td key={interview.interviewId} className="px-1.5 py-1.5 text-right">
                        {count > 0 ? (
                          <Button
                            variant="text"
                            aria-label={S.matrix.cellLabel(plainName, interview.number, count)}
                            aria-pressed={isCellSelected}
                            onClick={() => onSelectCell(key, interview.interviewId)}
                            className="min-w-11 justify-end tabular-nums md:min-h-8 md:min-w-8"
                          >
                            {count}
                          </Button>
                        ) : (
                          <span className="inline-block px-1 text-ink-400">
                            <span aria-hidden="true">·</span>
                            <span className="sr-only">{S.matrix.cellLabel(plainName, interview.number, 0)}</span>
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Section>
  );
}
