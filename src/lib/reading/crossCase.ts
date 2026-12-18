import { list, record, text } from './replyShape';
import { CROSS_CASE_BOUNDS } from './schemas';
import type { CrossCaseReading, ResearcherDecision } from './types';

/** How the cross-case prompt names a passage: "12.3" is interview 12's third passage. */
export function passageRef(interviewNumber: number, index: number): string {
  return `${interviewNumber}.${index + 1}`;
}

const FORMAT = 'cross-case reading';

export type CrossCaseDraft = Pick<CrossCaseReading, 'patterns' | 'divergences' | 'limitations'>;

/**
 * The model's cross-case reading, with each ref it cited turned into the
 * passage id the prompt gave it. A ref the prompt did not give names no
 * passage and is left out. Patterns are numbered from 1 in the model's order.
 */
export function crossCaseFromReply(reply: unknown, refs: ReadonlyMap<string, string>): CrossCaseDraft {
  const passages = (field: string, value: unknown) => {
    const ids = list(FORMAT, field, value, CROSS_CASE_BOUNDS.refsPerList).flatMap((ref, index) => {
      const id = refs.get(text(FORMAT, `${field}[${index}]`, ref, CROSS_CASE_BOUNDS.refChars).trim());
      return id === undefined ? [] : [id];
    });
    return [...new Set(ids)];
  };
  const shape = record(FORMAT, 'reply', reply);
  const patterns = list(FORMAT, 'patterns', shape.patterns, CROSS_CASE_BOUNDS.patterns).map((value, index) => {
    const field = `patterns[${index}]`;
    const entry = record(FORMAT, field, value);
    return {
      id: String(index + 1),
      heading: text(FORMAT, `${field}.heading`, entry.heading, CROSS_CASE_BOUNDS.headingChars),
      centralIdea: text(FORMAT, `${field}.centralIdea`, entry.centralIdea, CROSS_CASE_BOUNDS.textChars),
      supporting: passages(`${field}.supporting`, entry.supporting),
      challenging: passages(`${field}.challenging`, entry.challenging),
    };
  });
  const divergences = list(FORMAT, 'divergences', shape.divergences, CROSS_CASE_BOUNDS.divergences).map((value, index) => {
    const field = `divergences[${index}]`;
    const entry = record(FORMAT, field, value);
    return {
      topic: text(FORMAT, `${field}.topic`, entry.topic, CROSS_CASE_BOUNDS.headingChars),
      positions: list(FORMAT, `${field}.positions`, entry.positions, CROSS_CASE_BOUNDS.positions).map((position, at) => {
        const positionField = `${field}.positions[${at}]`;
        const positionEntry = record(FORMAT, positionField, position);
        return {
          description: text(FORMAT, `${positionField}.description`, positionEntry.description, CROSS_CASE_BOUNDS.textChars),
          passages: passages(`${positionField}.passages`, positionEntry.passages),
        };
      }),
    };
  });
  const limitations = list(FORMAT, 'limitations', shape.limitations, CROSS_CASE_BOUNDS.limitations)
    .map((value, index) => text(FORMAT, `limitations[${index}]`, value, CROSS_CASE_BOUNDS.textChars));
  return { patterns, divergences, limitations };
}

/** What a cross-case run read from one interview; an interview it read with no passage has none. */
export interface RunSource {
  interviewId: string;
  passageIds: readonly string[];
}

export interface PatternCounts {
  /** Interviews with at least one supporting passage. */
  supported: number;
  /** Interviews with at least one challenging passage; an interview can be in both. */
  challenged: number;
  /** Interviews the run read with neither: not disagreement. */
  noPassageCited: number;
}

/**
 * Distinct interviews behind a pattern, over the interviews the run read.
 * With no decisions the counts are as proposed; with the researcher's
 * decisions, an excluded passage no longer counts.
 */
export function patternCounts(
  pattern: Pick<CrossCaseReading['patterns'][number], 'supporting' | 'challenging'>,
  sources: readonly RunSource[],
  decisions: readonly ResearcherDecision[],
): PatternCounts {
  const excluded = new Set(decisions.flatMap((decision) => (
    decision.target.kind === 'passage' && decision.change?.kind === 'exclude' ? [decision.target.passageId] : []
  )));
  const interviewOf = new Map(sources.flatMap((source) => source.passageIds.map((id) => [id, source.interviewId] as const)));
  const interviews = (ids: readonly string[]) => new Set(ids.flatMap((id) => {
    const interviewId = interviewOf.get(id);
    return interviewId === undefined || excluded.has(id) ? [] : [interviewId];
  }));
  const supported = interviews(pattern.supporting);
  const challenged = interviews(pattern.challenging);
  const cited = new Set([...supported, ...challenged]);
  return { supported: supported.size, challenged: challenged.size, noPassageCited: sources.length - cited.size };
}

/** A pattern's counts inside one comparison group. */
export interface GroupPatternCounts extends PatternCounts {
  id: string;
  label: string;
  /** Interviews of the group the run read: what `supported` is out of. */
  interviews: number;
}

/**
 * A pattern's counts within each comparison group, over the interviews of
 * that group the run read. A passage counts only in the group its interview
 * is in, and an interview in no group counts in none.
 */
export function groupPatternCounts(
  pattern: Pick<CrossCaseReading['patterns'][number], 'supporting' | 'challenging'>,
  sources: readonly RunSource[],
  groups: ReadonlyArray<{ id: string; label: string; interviewIds: readonly string[] }>,
  decisions: readonly ResearcherDecision[] = [],
): GroupPatternCounts[] {
  return groups.map((group) => {
    const members = new Set(group.interviewIds);
    const read = sources.filter((source) => members.has(source.interviewId));
    return { id: group.id, label: group.label, interviews: read.length, ...patternCounts(pattern, read, decisions) };
  });
}
