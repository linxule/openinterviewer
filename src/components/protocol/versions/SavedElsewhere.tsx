'use client';

import { useId } from 'react';
import { Button, Label, Notice } from '@/components/ui';
import type { Protocol, StudyRevision } from '@/lib/protocol/types';
import { S } from '../strings';
import { protocolDifferences, type DifferenceLine } from './differences';

/**
 * Someone saved a version after this draft started: who (or "you, in another
 * tab"), then what their version and this draft each say where they differ,
 * as text one after the other, then a choice. Nothing merges.
 */
export function SavedElsewhere({ current, by, self, draft, onUseSaved, onSaveMine, saving }: {
  current: StudyRevision;
  /** Their name; null while names are still coming. */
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
    <Notice
      role="region"
      aria-labelledby={heading}
      actions={
        <>
          <Button onClick={onUseSaved}>{S.stale.useSaved}</Button>
          <Button variant="primary" disabled={saving} onClick={onSaveMine}>{S.stale.saveMine}</Button>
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
            <div key={difference.section} className="space-y-2 border-t border-ink-300 pt-3">
              <Label className="block">{difference.section}</Label>
              <Side title={S.stale.savedVersion(number)} lines={difference.saved} />
              <Side title={S.stale.myDraft} lines={difference.draft} />
            </div>
          ))}
        </div>
      )}
    </Notice>
  );
}

function Side({ title, lines }: { title: string; lines: DifferenceLine[] }) {
  return (
    <div>
      <h4 className="font-sans text-meta font-semibold text-ink-900">{title}</h4>
      {lines.length === 0 ? (
        <p className="font-sans text-body text-ink-500">{S.stale.nothing}</p>
      ) : (
        <ul className="space-y-1">
          {lines.map((line, index) => (
            <li key={index} className="flex gap-2 font-sans text-body text-ink-900">
              {line.position !== null ? <span className="w-6 shrink-0 tabular-nums text-ink-500">{line.position}</span> : null}
              <span className="min-w-0 whitespace-pre-wrap">{line.text}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
