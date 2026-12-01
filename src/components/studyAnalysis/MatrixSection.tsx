'use client';

import { codeLabel } from '@/components/passages/shown';
import { Code as CodePart, Section } from '@/components/ui';
import { cn } from '@/lib/cn';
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
}

export function MatrixSection({
  codebook,
  interviews,
  matrix,
  activeCode,
  activeInterviewId,
  onSelectCell,
}: MatrixSectionProps) {
  if (interviews.length === 0 || matrix.length === 0) return null;

  return (
    <Section id="matrix" title={S.matrix.title} intro={S.matrix.intro}>
      <div className="overflow-x-auto border-y border-ink-300">
        <table className="w-full border-collapse text-left font-sans text-meta">
          <thead>
            <tr className="border-b border-ink-300 text-ink-500">
              <th scope="col" className="py-2.5 pr-4 font-semibold text-ink-900">
                {S.matrix.codeColumn}
              </th>
              <th scope="col" className="px-3 py-2.5 text-right font-semibold text-ink-900">
                {S.matrix.interviewsColumn}
              </th>
              {interviews.map((interview) => (
                <th
                  key={interview.interviewId}
                  scope="col"
                  aria-label={S.interviewName(interview.number)}
                  className="whitespace-nowrap px-2.5 py-2.5 text-right font-mono text-[12px] font-medium text-ink-700"
                >
                  {S.interviewShort(interview.number)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-ink-300">
            {matrix.map((row) => {
              const key = codeFilterKey(row.code);
              const rendered = row.code ? codeLabel(row.code, codebook) : null;
              const plainName = rendered ? rendered.label : S.noCode;
              const isRowSelected = activeCode === key && activeInterviewId === null;
              return (
                <tr key={key} className="align-middle">
                  <th scope="row" className="py-2.5 pr-4 font-normal">
                    <button
                      type="button"
                      onClick={() => onSelectCell(key, null)}
                      className={cn(
                        'min-h-11 text-left underline-offset-4 hover:underline md:min-h-8',
                        isRowSelected && 'underline decoration-2',
                      )}
                    >
                      {rendered ? (
                        <CodePart label={rendered.label} proposed={rendered.proposed} />
                      ) : (
                        <span className="text-ink-500">{S.noCode}</span>
                      )}
                    </button>
                  </th>
                  <td className="px-3 py-2.5 text-right font-mono text-ink-700" data-matrix-interviews={key}>
                    {row.interviews}
                  </td>
                  {row.cells.map((cell, columnIndex) => {
                    const interview = interviews[columnIndex];
                    const count = cell.length;
                    const isCellSelected = activeCode === key && activeInterviewId === interview.interviewId;
                    return (
                      <td key={interview.interviewId} className="px-1.5 py-1.5 text-right">
                        {count > 0 ? (
                          <button
                            type="button"
                            aria-label={S.matrix.cellLabel(plainName, interview.number, count)}
                            onClick={() => onSelectCell(key, interview.interviewId)}
                            className={cn(
                              'inline-flex min-h-11 min-w-11 items-center justify-end px-1.5 font-mono font-semibold text-ink-900 underline decoration-1 underline-offset-4 md:min-h-8 md:min-w-8',
                              isCellSelected && 'bg-ink-900 text-paper-0 no-underline',
                            )}
                          >
                            {count}
                          </button>
                        ) : (
                          <span
                            aria-label={S.matrix.cellLabel(plainName, interview.number, 0)}
                            className="inline-block px-1.5 font-mono text-ink-400"
                          >
                            ·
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
