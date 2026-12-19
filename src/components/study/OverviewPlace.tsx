'use client';

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  Button,
  ConfirmInPlace,
  ENDING_WORDS,
  Ground,
  Notice,
  Outcome,
  Register,
  RegisterRow,
  Section,
  StudyFrame,
  Time,
  TextLink,
  VersionLine,
  useFocusNext,
  type StudyFrameProps,
} from '@/components/ui';
import { COMPLETE_ENDINGS } from '@/lib/conversation/types';
import { UNFINISHED_RETENTION } from '@/lib/protocol/types';
import type { Collecting } from '@/lib/storage/methods';
import { ParticipantLinks } from './ParticipantLinks';
import { readOverview, type OverviewData, type OverviewPort, type OverviewRead, type StudyFound } from './port';
import { S } from './strings';

const LATEST = 5;

export interface OverviewPlaceProps {
  /** The study's frame, from the shell; a role of `read` shows the place as text, with no action. */
  frame: Omit<StudyFrameProps, 'actions' | 'children'>;
  /** The study as the shell read it; the place does not read it again. */
  found: StudyFound;
  /** Has the shell read the study again, after the place changed whether it takes participants. */
  refresh: () => void;
  port: OverviewPort;
  /** The memos on this study, with their own heading and box. */
  memos: ReactNode;
}

/**
 * The Overview place: what a researcher sees on opening their study. Whether
 * it is taking participants, how many interviews it holds, how many are in
 * progress on which version, the latest interviews, the participant links and
 * the study's memos. Every action answers in a sentence where it was taken.
 */
export function OverviewPlace(props: OverviewPlaceProps) {
  const { frame, port } = props;
  const { studyId } = frame;
  const [data, setData] = useState<OverviewData | null>(null);
  const [unread, setUnread] = useState<Unread | null>(null);

  const read = useCallback(async () => {
    const reply = await readOverview(port, studyId);
    if (reply.status === 'read') setData(reply.data);
    setUnread(reply.status === 'read' ? null : reply.status);
  }, [port, studyId]);

  useEffect(() => {
    void read();
  }, [read]);

  const notice = unread ? (
    <Notice tone="error" actions={<Button type="button" onClick={() => void read()}>{S.load.retry}</Button>}>
      {S.load[unread]}{data ? ` ${S.load.stale}` : null}
    </Notice>
  ) : null;

  return <Shown {...props} data={data} setData={setData} reread={read} notice={notice} />;
}

type Said = { words: string; failed: boolean };
type Unread = Exclude<OverviewRead['status'], 'read'>;

function Shown({ frame, found, refresh, port, memos, data, setData, reread, notice }: OverviewPlaceProps & {
  /** Null until the counts, the interviews and the links are read. */
  data: OverviewData | null;
  setData: (update: (now: OverviewData | null) => OverviewData | null) => void;
  reread: () => Promise<void>;
  notice: ReactNode;
}) {
  const latestId = useId();
  const [changing, setChanging] = useState(false);
  const [collectingOutcome, setCollectingOutcome] = useState<Said | null>(null);
  const [endOutcome, setEndOutcome] = useState<Said | null>(null);
  const collectingOutcomeRef = useRef<HTMLParagraphElement>(null);
  const endOutcomeRef = useRef<HTMLParagraphElement>(null);
  // Ending the last interview takes away the control that had focus; the sentence takes it.
  const focusNext = useFocusNext((to: 'collecting' | 'end') => (to === 'collecting' ? collectingOutcomeRef : endOutcomeRef).current);

  const { studyId } = frame;
  const canEdit = frame.role !== 'read';
  const { study, current, people } = found;
  /** What the store confirmed here, until the shell hands on a newer read of the study. */
  const [confirmed, setConfirmed] = useState<{ collecting: Collecting; since: StudyFound } | null>(null);
  const collecting = confirmed?.since === found ? confirmed.collecting : study.collecting;

  const setCollecting = async (next: Collecting) => {
    if (changing || !data) return;
    setChanging(true);
    const reply = await port.setCollecting({ studyId, collecting: next });
    setChanging(false);
    if (reply.status === 'set') {
      setConfirmed({ collecting: next, since: found });
      const words = next === 'paused' ? S.collecting.paused(data.inProgress.open) : S.collecting.resumed;
      setCollectingOutcome({ words, failed: false });
    } else {
      setCollectingOutcome({ words: S.refused[reply.status], failed: true });
    }
    focusNext('collecting');
    if (reply.status === 'set' || reply.status === 'ambiguous') refresh();
  };

  const endAll = async () => {
    const reply = await port.endInProgress({ studyId });
    if (reply.status === 'ended' || reply.status === 'ambiguous') await reread();
    focusNext('end');
    setEndOutcome(reply.status === 'ended'
      ? { words: S.end.report(reply), failed: false }
      : { words: S.refused[reply.status], failed: true });
  };

  // Until then the frame stands as the shell drew it; it is the same frame afterwards, so its heading keeps its place.
  const frameActions = canEdit ? (
    <Button type="button" disabled={!data} pending={changing} onClick={() => void setCollecting(collecting === 'open' ? 'paused' : 'open')}>
      {collecting === 'open' ? S.collecting.pause : S.collecting.resume}
    </Button>
  ) : undefined;

  if (!data) {
    return (
      <StudyFrame {...frame} state={S.state[collecting]} actions={frameActions}>
        {notice}
      </StudyFrame>
    );
  }
  const { inProgress, interviews } = data;

  const counts = { complete: 0, unfinished: 0, imported: 0, unknown: 0 };
  for (const interview of interviews) {
    if (interview.imported) counts.imported += 1;
    else if (interview.ended === null) counts.unknown += 1;
    else if ((COMPLETE_ENDINGS as readonly string[]).includes(interview.ended.how)) counts.complete += 1;
    else counts.unfinished += 1;
  }
  const latest = [...interviews].sort((a, b) => b.completedAt - a.completedAt).slice(0, LATEST);
  const { createdBy } = current;
  // The reply's people are exactly those its ids name.
  const saver = createdBy === 'upgrade' ? null : people.find((person) => person.id === createdBy.by)!;

  return (
    <StudyFrame
      {...frame}
      state={S.state[collecting]}
      actions={frameActions}
    >
      <div className="max-w-[44rem] space-y-12">
        {notice}

        <Ground tone="wash" className="space-y-3 p-6 font-sans sm:p-8">
          {collectingOutcome ? <Outcome ref={collectingOutcomeRef} failed={collectingOutcome.failed}>{collectingOutcome.words}</Outcome> : null}
          <p className="max-w-[24ch] text-balance text-heading text-ink-900 sm:text-title">{S.interviews(counts)}</p>
          {inProgress.open > 0 ? (
            <p className="text-body font-medium text-ink-900 sm:text-heading">{S.inProgress(inProgress.open, inProgress.byRevision)}</p>
          ) : null}
          <VersionLine version={current.revision} by={saver ? saver.name ?? saver.email : 'upgrade'} at={current.createdAt} />
          {canEdit && inProgress.open > 0 ? (
            <div className="pt-2">
              <ConfirmInPlace
                trigger={S.end.trigger}
                question={S.end.question}
                confirm={S.end.confirm}
                cancel={S.end.cancel}
                onConfirm={endAll}
              >
                <p>{S.end.lead}</p>
                {UNFINISHED_RETENTION.map((setting) => {
                  const versions = inProgress.byRevision.filter((version) => version.unfinished === setting).map((version) => version.revision);
                  return versions.length > 0 ? <p key={setting}>{S.end.outcome(setting, versions)}</p> : null;
                })}
              </ConfirmInPlace>
            </div>
          ) : null}
          {endOutcome ? (
            <Outcome ref={endOutcomeRef} failed={endOutcome.failed} className="pt-2">
              {endOutcome.words}
            </Outcome>
          ) : null}
        </Ground>

        {latest.length > 0 ? (
          <Section
            id={latestId}
            title={S.latest.title}
            actions={(
              <TextLink href={`/studies/${studyId}/interviews`}>{S.latest.all}</TextLink>
            )}
          >
            <Register label={S.latest.title}>
              {latest.map((interview) => (
                <RegisterRow
                  key={interview.id}
                  href={`/studies/${studyId}/interviews/${interview.number}`}
                  title={S.latest.interview(interview.number)}
                  facts={[
                    <Time key="at" at={interview.completedAt} />,
                    interview.imported ? S.latest.imported : interview.ended ? ENDING_WORDS[interview.ended.how] : S.latest.endingUnknown,
                  ]}
                />
              ))}
            </Register>
          </Section>
        ) : null}

        <ParticipantLinks
          studyId={studyId}
          links={data.links}
          readAt={data.readAt}
          canEdit={canEdit}
          port={port}
          onMade={(link) => setData((now) => now && { ...now, links: [...now.links, { ...link, interviews: 0 }] })}
          reread={reread}
        />

        {memos}
      </div>
    </StudyFrame>
  );
}
