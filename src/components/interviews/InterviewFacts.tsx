import { Coordinate, ENDING_WORDS, Facts, Time } from '@/components/ui';
import type { Person } from '@/lib/people/types';
import type { GuideItem } from '@/lib/protocol/types';
import type { InterviewListItem, Transcript } from '@/lib/storage/methods';
import type { ProfileFieldStatus } from '@/types';
import { recordedConsentNotice } from '@/lib/consentNoticeRecord';
import { languageName } from '@/lib/i18n/languages';
import { personName } from './port';
import { S } from './strings';

export interface InterviewFactsProps {
  interview: InterviewListItem;
  transcript: Transcript;
  /** The current version's guide: its profile items name what the interviewer noted. */
  guide: readonly GuideItem[];
  people?: readonly Person[];
}

interface Noted {
  /** The item's label, or its id when no version at hand names it. */
  label: string;
  value: string | null;
  status: ProfileFieldStatus;
}

function notedWords(noted: Noted): string {
  return `${noted.label}: ${noted.status === 'refused' ? S.page.declined : noted.value}`;
}

/**
 * What is stored about one interview, as lines under its heading: how and
 * when it ended, its language and version, the model the provider named for
 * the interviewer, what the interviewer noted about the participant. A 5.x
 * interview shows what its record holds and says "unknown" for the rest.
 */
export function InterviewFacts({ interview, transcript, guide, people }: InterviewFactsProps) {
  if (transcript.kind === 'unreadable') {
    return (
      <div className="space-y-1">
        <p><Facts items={[interview.ended ? ENDING_WORDS[interview.ended.how] : S.endingUnknown, <Time key="at" at={interview.completedAt} />]} /></p>
      </div>
    );
  }

  if (transcript.kind === 'imported') {
    const importerLabel = personName(people ?? [], transcript.importedBy);
    return (
      <div className="space-y-1">
        <p>
          <Facts
            items={[
              importerLabel ? S.importedRecord.importedBy(importerLabel) : S.importedRecord.origin,
              <Time key="at" at={transcript.importedAt} />,
              transcript.conductedAt !== null ? <>{S.importedRecord.conducted} <Time at={transcript.conductedAt} /></> : null,
              languageName(transcript.language),
              transcript.sourceLabel,
            ]}
          />
        </p>
      </div>
    );
  }

  if (transcript.kind === 'v5') {
    const { record } = transcript;
    const labels = new Map(record.collectionConfig?.profileSchema.map((field) => [field.id, field.label]));
    const noted = record.participantProfile.fields
      .filter((field) => field.status !== 'pending' && (field.value !== null || field.status === 'refused'))
      .map((field) => ({ label: labels.get(field.fieldId) ?? field.fieldId, value: field.value, status: field.status }));
    return (
      <div className="space-y-1">
        <p>
          <Facts
            items={[
              S.v5.kept,
              <>{S.v5.saved} <Time at={record.completedAt} /></>,
              record.interviewLanguage ? languageName(record.interviewLanguage) : null,
            ]}
          />
        </p>
        <p><Facts items={[S.v5.ending]} /></p>
        <p>
          <Facts
            items={[
              S.v5.model,
              record.conductedByModel ? <>{S.v5.askedFor} <Coordinate>{record.conductedByModel}</Coordinate></> : null,
            ]}
          />
        </p>
        <p>
          <Facts
            items={[
              recordedConsentNotice(record) ?? S.v5.consentPage,
              record.consentAcceptedAt ? <>{S.v5.accepted} <Time at={record.consentAcceptedAt} format="datetime" /></> : S.v5.consentTime,
            ]}
          />
        </p>
        {noted.length > 0 ? <p><Facts items={[S.page.noted, ...noted.map(notedWords)]} /></p> : null}
      </div>
    );
  }

  const { turns } = transcript;
  const minutes = turns.length > 1 ? Math.round((turns[turns.length - 1].at - turns[0].at) / 60_000) : 0;
  const models = [...new Set(turns.flatMap((turn) => (turn.role === 'interviewer' ? [turn.execution.model] : [])))];
  const labels = new Map(guide.flatMap((item) => (item.kind === 'profile' ? [[item.id, item.field.label] as const] : [])));
  // The interviewer's latest word on each item stands.
  const latest = new Map(turns.flatMap((turn) => (turn.role === 'interviewer' ? turn.profile : [])).map((update) => [update.fieldId, update]));
  const noted = [...latest.values()]
    .filter((update) => update.value !== null || update.status === 'refused')
    .map((update) => ({ label: labels.get(update.fieldId) ?? update.fieldId, value: update.value, status: update.status }));
  return (
    <div className="space-y-1">
      <p>
        <Facts
          items={[
            interview.ended ? ENDING_WORDS[interview.ended.how] : S.endingUnknown,
            <Time key="at" at={interview.completedAt} />,
            minutes > 0 ? S.page.minutes(minutes) : null,
            languageName(transcript.language),
            S.page.version(transcript.revision),
          ]}
        />
      </p>
      {models.length > 0 ? (
        <p className="font-sans text-meta text-ink-500">
          {S.page.interviewer}{' '}
          {models.map((model, index) => (
            <span key={model ?? 'none'}>
              {index > 0 ? ', ' : null}
              {model === null ? S.page.noModelNamed : <Coordinate>{model}</Coordinate>}
            </span>
          ))}
        </p>
      ) : null}
      {noted.length > 0 ? <p><Facts items={[S.page.noted, ...noted.map(notedWords)]} /></p> : null}
    </div>
  );
}
