// A passage as the interview page shows it: who stands behind it, and its
// code after the researcher's decision. A decision never changes the words.

import type { MarkedBy } from '@/components/ui';
import { personName } from '@/components/interviews/port';
import type { Person } from '@/lib/people/types';
import type { Code } from '@/lib/protocol/types';
import { targetKey, type Passage, type PassageChange, type PassageCode, type ResearcherDecision } from '@/lib/reading/types';
import { S } from './strings';

export type PassageDecision = Extract<ResearcherDecision, { target: { kind: 'passage' } }>;

export interface ShownPassage {
  passage: Passage;
  /** The line under the words and the byline of the note. */
  by: MarkedBy;
  /** For a person's passage someone else has since changed or removed: who marked it. */
  markedBy: string | null;
  /** The code after the decision. */
  code: PassageCode | null;
  removed: boolean;
  /** The decision's version, 0 when there is none: what the next change expects. */
  version: number;
}

const nameOf = (people: readonly Person[], id: string) => personName(people, id) ?? S.note.unknownPerson;

function sameCode(model: PassageCode | null, decided: { codeId: string } | null, codebook: readonly Code[]): boolean {
  if (model === null || decided === null) return model === decided;
  if ('codeId' in model) return model.codeId === decided.codeId;
  const label = codebook.find((code) => code.id === decided.codeId)?.label;
  return label !== undefined && label.trim().toLowerCase() === model.proposed.trim().toLowerCase();
}

function decided(change: PassageChange, model: PassageCode | null, codebook: readonly Code[]): 'kept' | 'changed' | 'removed' {
  if (change.kind === 'exclude') return 'removed';
  return sameCode(model, change.code, codebook) ? 'kept' : 'changed';
}

export function shownPassage(
  passage: Passage,
  decision: PassageDecision | undefined,
  people: readonly Person[],
  codebook: readonly Code[],
): ShownPassage {
  const change = decision?.change ?? null;
  const code = change?.kind === 'set-code' ? change.code : passage.code;
  const common = { passage, code, removed: change?.kind === 'exclude', version: decision?.version ?? 0 };
  if (passage.source === 'person') {
    const marker = nameOf(people, passage.by);
    // Their own change to their own mark is still simply their mark.
    if (!decision || !change || (decision.by === passage.by && change.kind === 'set-code')) {
      return { ...common, by: { kind: 'person', name: marker }, markedBy: null };
    }
    return {
      ...common,
      by: { kind: 'model', decision: { kind: change.kind === 'exclude' ? 'removed' : 'changed', name: nameOf(people, decision.by) } },
      markedBy: decision.by === passage.by ? null : marker,
    };
  }
  return {
    ...common,
    by: decision && change
      ? { kind: 'model', decision: { kind: decided(change, passage.code, codebook), name: nameOf(people, decision.by) } }
      : { kind: 'model' },
    markedBy: null,
  };
}

/**
 * The passages one interview page shows: every person's passage once, any model
 * passage a person kept or recoded (`set-code`), and the open reading's
 * suggestions.
 */
export function shownPassages(
  marks: { passages: readonly Passage[]; decisions: readonly ResearcherDecision[] },
  openReadingId: string | null,
  people: readonly Person[],
  codebook: readonly Code[],
): ShownPassage[] {
  const decisions = new Map(marks.decisions.flatMap((decision) => (
    decision.target.kind === 'passage' ? [[targetKey(decision.target), decision as PassageDecision] as const] : []
  )));
  return marks.passages
    .filter((passage) =>
      passage.source === 'person'
      || passage.readingId === openReadingId
      || decisions.get(targetKey({ kind: 'passage', passageId: passage.id }))?.change?.kind === 'set-code',
    )
    .map((passage) => shownPassage(passage, decisions.get(targetKey({ kind: 'passage', passageId: passage.id })), people, codebook));
}

/** A code's name as shown, and whether it is the model's proposal. */
export function codeLabel(code: PassageCode, codebook: readonly Code[]): { label: string; proposed: boolean } {
  if ('proposed' in code) return { label: code.proposed, proposed: true };
  return { label: codebook.find((entry) => entry.id === code.codeId)?.label ?? S.note.codeGone, proposed: false };
}

/** A stretch of one answer and the passage drawn under it, if any. */
export interface Segment {
  start: number;
  end: number;
  shown: ShownPassage | null;
}

const firm = (shown: ShownPassage) => shown.by.kind === 'person' || shown.by.decision !== undefined;

/**
 * One answer cut where its passages start and end. Where passages overlap,
 * the one a person stands behind is drawn; a removed passage draws nothing.
 */
export function segments(text: string, turn: number, shown: readonly ShownPassage[]): Segment[] {
  const here = shown.filter((entry) => entry.passage.span?.turn === turn && !entry.removed);
  const cuts = [...new Set([0, text.length, ...here.flatMap((entry) => [entry.passage.span!.start, entry.passage.span!.end])])]
    .filter((cut) => cut >= 0 && cut <= text.length)
    .sort((a, b) => a - b);
  return cuts.slice(0, -1).map((start, index) => {
    const end = cuts[index + 1];
    const covering = here.filter((entry) => entry.passage.span!.start <= start && entry.passage.span!.end >= end);
    return { start, end, shown: covering.find(firm) ?? covering[0] ?? null };
  });
}
