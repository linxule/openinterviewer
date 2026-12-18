'use client';

import { Choice, Facts, Field } from '@/components/ui';
import { groupedSelection, groupsOf, versionCuts, type GroupableInterview, type Grouping } from './groups';
import { S } from './strings';

type Way = Grouping['kind'] | 'none';

export interface GroupChoiceProps {
  /** The interviews a request would read with no groups. */
  interviews: readonly GroupableInterview[];
  value: Grouping | null;
  onChange: (next: Grouping | null) => void;
}

/**
 * The ways these interviews divide into groups, as one choice, and under it
 * what the chosen way gives: each group with how many interviews it holds, and
 * how many it leaves out. A way that gives fewer than two groups is absent,
 * and with none to offer so is the choice.
 */
export function GroupChoice({ interviews, value, onChange }: GroupChoiceProps) {
  const cuts = versionCuts(interviews);
  const ways: Way[] = [
    'none',
    ...(groupsOf({ kind: 'origin' }, interviews) ? ['origin' as const] : []),
    ...(cuts.length > 0 ? ['version' as const] : []),
    ...(groupsOf({ kind: 'link' }, interviews) ? ['link' as const] : []),
  ];
  if (ways.length === 1) return null;

  const { groups, leftOut } = groupedSelection(value, interviews);
  const chosen = groups && value ? value : null;

  const choose = (way: Way) => {
    if (way === 'none') onChange(null);
    // The newest version is the change most often asked about.
    else if (way === 'version') onChange({ kind: 'version', from: cuts[cuts.length - 1] });
    else onChange({ kind: way });
  };

  return (
    <div className="space-y-2 font-sans">
      <Choice
        legend={S.groups.legend}
        value={chosen?.kind ?? 'none'}
        options={ways.map((way) => ({ value: way, label: S.groups[way] }))}
        onChange={choose}
      />
      {chosen?.kind === 'version' && cuts.length > 1 && cuts.includes(chosen.from) ? (
        <Field label={S.groups.cutField}>
          <select value={chosen.from} onChange={(event) => onChange({ kind: 'version', from: Number(event.target.value) })}>
            {cuts.map((version) => (
              <option key={version} value={version}>
                {version}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      {groups ? (
        <p>
          <Facts items={groups.map((group) => S.groups.size(group.label, group.interviewIds.length))} />
        </p>
      ) : null}
      {groups && leftOut > 0 ? <p className="text-meta text-ink-700">{S.groups.leftOut(leftOut)}</p> : null}
    </div>
  );
}
