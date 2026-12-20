'use client';

import { useId } from 'react';
import { Button, Changes, Label, Notice } from '@/components/ui';
import type { Protocol, StudyRevision } from '@/lib/protocol/types';
import { S } from '../strings';
import { protocolDifferences, type Difference, type DifferenceLine } from './differences';

/**
 * Someone saved a version after this draft started: who (or "you, in another
 * tab"), then, where they differ, both texts with the differing words marked
 * (`Changes`), then a choice. Nothing merges.
 */
export function SavedElsewhere({ current, by, self, draft, onUseSaved, onSaveMine, saving }: {
  current: StudyRevision;
  /** Their name; null if the reply did not name them. */
  by: string | null;
  /** The person saved it themselves, in another tab. */
  self: boolean;
  draft: Protocol;
  onUseSaved: () => void;
  onSaveMine: () => void;
  saving: boolean;
}) {
  const heading = useId();
  const number = current.revision;
  const differences = protocolDifferences(current.protocol, draft);
  return (
    <section aria-labelledby={heading}>
      <Notice
        actions={
          <>
            <Button disabled={saving} onClick={onUseSaved}>{S.stale.useSaved}</Button>
            <Button variant="primary" pending={saving && S.actions.saving} onClick={onSaveMine}>{S.stale.saveMine}</Button>
          </>
        }
      >
        <h2 id={heading} className="font-sans text-body font-semibold text-ink-900">
          {self ? S.stale.leadSelf(number) : S.stale.lead(by, number)}
        </h2>
        {differences.length === 0 ? (
          <p className="mt-3 font-sans text-body text-ink-700">{S.stale.same}</p>
        ) : (
          <div className="mt-3 space-y-4">
            <h3 className="sr-only">{S.stale.lists}</h3>
            {differences.map((difference) => (
              <div key={difference.section} className="space-y-3 pt-3">
                <Label className="block">{difference.section}</Label>
                {pairs(difference).map(([saved, mine], index) => (
                  <div key={index} className="whitespace-pre-wrap">
                    <Changes
                      voice={difference.voice}
                      lang={difference.lang}
                      before={{ label: side(S.stale.savedVersion(number), saved, mine, difference), text: saved?.text ?? '' }}
                      after={{ label: side(S.stale.myDraft, mine, saved, difference), text: mine?.text ?? '' }}
                    />
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
      </Notice>
    </section>
  );
}

/** The differing lines of the saved version and the draft, side by side in order; one side may have none. */
function pairs(difference: Difference): [DifferenceLine | undefined, DifferenceLine | undefined][] {
  const count = Math.max(difference.saved.length, difference.draft.length);
  return Array.from({ length: count }, (_, index) => [difference.saved[index], difference.draft[index]]);
}

/** "Saved version (4), block 1", or "Your draft, block 3: not there" when that side has no such line. */
function side(label: string, line: DifferenceLine | undefined, other: DifferenceLine | undefined, difference: Difference): string {
  if (!line) return S.stale.absent(S.stale.at(label, difference.noun, other?.position ?? null), S.stale.nothing);
  return S.stale.at(label, difference.noun, line.position);
}
