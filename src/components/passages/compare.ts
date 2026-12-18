// Two readings of one interview, side by side: which words both marked and
// which only one did. Only passages with a place in the transcript are
// compared; a quotation the model could not find belongs to no turn.

import type { ModelChoice } from '@/lib/protocol/types';
import type { Passage, Span } from '@/lib/reading/types';

type Located = Extract<Passage, { source: 'reading' }> & { span: Span };

/** A model as a machine fact: the service and the identifier sent to it. */
export const modelRef = (model: ModelChoice) => `${model.provider}:${model.model}`;

/** What names the model of a reading: the choice it was asked of, and what the provider reported serving. */
interface ReadingModel {
  model?: ModelChoice;
  execution: { model: string | null } | null;
}

/** The model a reading names: the one it was asked of, else the one the provider reported serving. */
export function readingModelRef(reading: ReadingModel): string | null {
  return reading.model ? modelRef(reading.model) : reading.execution?.model ?? null;
}

/** The identifier the provider reported when it differs from the one asked of. */
export function servedModel(reading: ReadingModel): string | null {
  const served = reading.execution?.model ?? null;
  return reading.model && served !== null && served !== reading.model.model ? served : null;
}

export interface Comparison {
  /** The first reading's passages that the second marked over, with the second's passages they overlap. */
  both: { first: Located; second: Located[] }[];
  onlyFirst: Located[];
  onlySecond: Located[];
}

const overlaps = (a: Span, b: Span) => a.turn === b.turn && a.start < b.end && b.start < a.end;

const inOrder = (a: Located, b: Located) => a.span.turn - b.span.turn || a.span.start - b.span.start;

const located = (passages: readonly Passage[], readingId: string): Located[] => (
  passages
    .filter((passage): passage is Located => passage.source === 'reading' && passage.readingId === readingId && passage.span !== null)
    .sort(inOrder)
);

/** Passages are the same place when they share words of one answer; their codes are compared where they are shown. */
export function compareReadings(passages: readonly Passage[], firstId: string, secondId: string): Comparison {
  const first = located(passages, firstId);
  const second = located(passages, secondId);
  const both = first.flatMap((passage) => {
    const matching = second.filter((other) => overlaps(passage.span, other.span));
    return matching.length > 0 ? [{ first: passage, second: matching }] : [];
  });
  const marked = new Set(both.map((entry) => entry.first.id));
  const matched = new Set(both.flatMap((entry) => entry.second.map((other) => other.id)));
  return {
    both,
    onlyFirst: first.filter((passage) => !marked.has(passage.id)),
    onlySecond: second.filter((passage) => !matched.has(passage.id)),
  };
}
