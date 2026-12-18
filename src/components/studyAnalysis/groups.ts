// The ways a study's interviews divide into groups a comparison or a question
// reads across. Each is a fact the store already holds about an interview:
// where it came from, the version it ran under, the participant link it came
// through. A way is offered only when it gives at least two groups.

import type { ModelChoice } from '@/lib/protocol/types';
import { MAX_COMPARISON_GROUPS, MIN_COMPARISON_GROUPS, type ComparisonGroup } from '@/lib/reading/types';
import type { InterviewListItem } from '@/lib/storage/methods';
import { S } from './strings';

/** What grouping reads of one interview. */
export interface GroupableInterview {
  id: string;
  number: number;
  imported: boolean;
  /** The version it ran under; null for an imported or 5.x interview, which has none. */
  version: number | null;
  link: { id: string; label: string } | null;
}

export function groupableInterview(item: InterviewListItem): GroupableInterview {
  return {
    id: item.id,
    number: item.number,
    imported: Boolean(item.imported),
    version: item.revision ?? null,
    link: item.link ?? null,
  };
}

export type Grouping =
  | { kind: 'origin' }
  /** Interviews before version `from`, and interviews from it on. */
  | { kind: 'version'; from: number }
  | { kind: 'link' };

/** The versions these interviews can be cut at: each has an interview before it and one from it on. */
export function versionCuts(interviews: readonly GroupableInterview[]): number[] {
  const versions = new Set(interviews.flatMap((interview) => (interview.version === null ? [] : [interview.version])));
  return [...versions].sort((a, b) => a - b).slice(1);
}

function slices(grouping: Grouping, interviews: readonly GroupableInterview[]): ComparisonGroup[] {
  const ids = (members: readonly GroupableInterview[]) => members.map((interview) => interview.id);
  if (grouping.kind === 'origin') {
    return [
      { id: 'conducted', label: S.groups.conducted, interviewIds: ids(interviews.filter((interview) => !interview.imported)) },
      { id: 'imported', label: S.groups.imported, interviewIds: ids(interviews.filter((interview) => interview.imported)) },
    ];
  }
  if (grouping.kind === 'version') {
    const { from } = grouping;
    if (!versionCuts(interviews).includes(from)) return [];
    const versioned = interviews.filter((interview): interview is GroupableInterview & { version: number } => interview.version !== null);
    return [
      { id: `before-${from}`, label: S.groups.beforeVersion(from), interviewIds: ids(versioned.filter((interview) => interview.version < from)) },
      { id: `from-${from}`, label: S.groups.fromVersion(from), interviewIds: ids(versioned.filter((interview) => interview.version >= from)) },
    ];
  }
  const byLink = new Map<string, ComparisonGroup>();
  for (const { id, link } of interviews) {
    if (!link) continue;
    const group = byLink.get(link.id);
    if (group) group.interviewIds.push(id);
    else byLink.set(link.id, { id: link.id, label: link.label.trim(), interviewIds: [id] });
  }
  const list = [...byLink.values()];
  const counts = new Map<string, number>();
  for (const group of list) counts.set(group.label, (counts.get(group.label) ?? 0) + 1);
  const seen = new Map<string, number>();
  const used = new Set(list.filter((group) => (counts.get(group.label) ?? 0) === 1).map((group) => group.label));
  return list.map((group) => {
    if ((counts.get(group.label) ?? 0) <= 1) return group;
    let index = (seen.get(group.label) ?? 0) + 1;
    while (used.has(`${group.label} (${index})`)) index += 1;
    seen.set(group.label, index);
    const label = `${group.label} (${index})`;
    used.add(label);
    return { ...group, label };
  });
}

/**
 * The groups one way of grouping gives these interviews, or null when it gives
 * fewer than two or more than a comparison takes. An interview the way does
 * not place (an imported one has no version and no link) is in no group.
 */
export function groupsOf(grouping: Grouping, interviews: readonly GroupableInterview[]): ComparisonGroup[] | null {
  const groups = slices(grouping, interviews).filter((group) => group.interviewIds.length > 0);
  return groups.length >= MIN_COMPARISON_GROUPS && groups.length <= MAX_COMPARISON_GROUPS ? groups : null;
}

/** What a request reads once a way of grouping is chosen: the groups, and only the interviews in one. */
export interface GroupedSelection {
  groups: ComparisonGroup[] | null;
  /** In the order the interviews were given. */
  interviewIds: string[];
  /** Interviews given that are in no group, and so are not read. */
  leftOut: number;
}

export function groupedSelection(grouping: Grouping | null, interviews: readonly GroupableInterview[]): GroupedSelection {
  const groups = grouping ? groupsOf(grouping, interviews) : null;
  if (!groups) return { groups: null, interviewIds: interviews.map((interview) => interview.id), leftOut: 0 };
  const placed = new Set(groups.flatMap((group) => group.interviewIds));
  const interviewIds = interviews.filter((interview) => placed.has(interview.id)).map((interview) => interview.id);
  return { groups, interviewIds, leftOut: interviews.length - interviewIds.length };
}

/** A model as its identifier reads: "claude:claude-sonnet-4-6". */
export function modelKey(choice: ModelChoice): string {
  return `${choice.provider}:${choice.model}`;
}
