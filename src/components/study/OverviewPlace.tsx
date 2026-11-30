'use client';

import Link from 'next/link';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  Button,
  ConfirmInPlace,
  ENDING_WORDS,
  Notice,
  Register,
  RegisterRow,
  StudyFrame,
  Time,
  VersionLine,
  type StudyFrameProps,
} from '@/components/ui';
import { Announcer, useAnnounce } from '@/components/protocol/Announcer';
import { cn } from '@/lib/cn';
import { COMPLETE_ENDINGS } from '@/lib/conversation/types';
import { UNFINISHED_RETENTION } from '@/lib/protocol/types';
import type { Collecting } from '@/lib/storage/methods';
import { ParticipantLinks } from './ParticipantLinks';
import { readOverview, type OverviewData, type OverviewPort, type OverviewRead } from './port';
import { S } from './strings';

const LATEST = 5;

export interface OverviewPlaceProps {
  /** The study's frame, from the shell; a role of `read` shows the place as text, with no action. */
  frame: Omit<StudyFrameProps, 'actions' | 'children'>;
  port: OverviewPort;
  /** The memos on this study, with their own heading and box. */
  memos: ReactNode;
  /** Whether the study takes participants has changed: whoever drew the frame reads the study again. */
  onCollectingChanged: () => void;
}

/**
 * The Overview place: what a researcher sees on opening their study. Whether
 * it is taking participants, how many interviews it holds, how many are in
 * progress on which version, the latest interviews, the participant links and
 * the study's memos. Every action answers in a sentence where it was taken.
 */
export function OverviewPlace(props: OverviewPlaceProps) {
  return (
    <Announcer>
      <Place {...props} />
    </Announcer>
  );
}

type Outcome = { words: string; failed: boolean };
type Unread = Exclude<OverviewRead['status'], 'read'>;

function Place({ frame, port, memos, onCollectingChanged }: OverviewPlaceProps) {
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

  // Until the study is read the frame stands as the shell drew it.
  if (!data) return <StudyFrame {...frame}>{notice}</StudyFrame>;
  return (
    <Study
      frame={frame}
      port={port}
      memos={memos}
      onCollectingChanged={onCollectingChanged}
      data={data}
      setData={setData}
      reread={read}
      notice={notice}
    />
  );
}

function Study({ frame, port, memos, onCollectingChanged, data, setData, reread, notice }: OverviewPlaceProps & {
  data: OverviewData;
  setData: (update: (now: OverviewData | null) => OverviewData | null) => void;
  reread: () => Promise<void>;
  notice: ReactNode;
}) {
  const announce = useAnnounce();
  const latestId = useId();
  const [changing, setChanging] = useState(false);
  const [collectingOutcome, setCollectingOutcome] = useState<Outcome | null>(null);
  const [endOutcome, setEndOutcome] = useState<Outcome | null>(null);
  const endOutcomeRef = useRef<HTMLParagraphElement>(null);

  const { studyId } = frame;
  const canEdit = frame.role !== 'read';
  const { study, current, inProgress, interviews } = data;

  useEffect(() => {
    if (endOutcome) endOutcomeRef.current?.focus();
  }, [endOutcome]);

  const setCollecting = async (collecting: Collecting) => {
    if (changing) return;
    setChanging(true);
    const reply = await port.setCollecting({ studyId, collecting });
    if (reply.status === 'ambiguous') await reread();
    setChanging(false);
    if (reply.status === 'set') {
      setData((now) => now && { ...now, study: { ...now.study, collecting } });
      const words = collecting === 'paused' ? S.collecting.paused(inProgress.open) : S.collecting.resumed;
      setCollectingOutcome(collecting === 'paused' ? { words, failed: false } : null);
      announce(words);
    } else {
      setCollectingOutcome({ words: S.refused[reply.status], failed: true });
      announce(S.refused[reply.status]);
    }
    if (reply.status === 'set' || reply.status === 'ambiguous') onCollectingChanged();
  };

  const endAll = async () => {
    const reply = await port.endInProgress({ studyId });
    if (reply.status === 'ended' || reply.status === 'ambiguous') await reread();
    setEndOutcome(reply.status === 'ended'
      ? { words: S.end.report(reply), failed: false }
      : { words: S.refused[reply.status], failed: true });
  };

  const counts = { complete: 0, unfinished: 0, unknown: 0 };
  for (const interview of interviews) {
    if (interview.ended === null) counts.unknown += 1;
    else if ((COMPLETE_ENDINGS as readonly string[]).includes(interview.ended.how)) counts.complete += 1;
    else counts.unfinished += 1;
  }
  const latest = [...interviews].sort((a, b) => b.completedAt - a.completedAt).slice(0, LATEST);
  const versionsInProgress = Object.keys(inProgress.byRevision).map(Number)
    .filter((version) => inProgress.byRevision[version] > 0).sort((a, b) => b - a);
  const unreadVersions = versionsInProgress.filter((version) => !(version in data.retention));
  const { createdBy } = current;
  // The reply's people are exactly those its ids name.
  const saver = createdBy === 'upgrade' ? null : data.people.find((person) => person.id === createdBy.by)!;
  const outcomeClass = (outcome: Outcome) => cn('text-body motion-safe:animate-settle', outcome.failed ? 'text-error' : 'text-ink-900');

  return (
    <StudyFrame
      {...frame}
      state={S.state[study.collecting]}
      actions={canEdit ? (
        <Button type="button" aria-disabled={changing} onClick={() => void setCollecting(study.collecting === 'open' ? 'paused' : 'open')}>
          {study.collecting === 'open' ? S.collecting.pause : S.collecting.resume}
        </Button>
      ) : undefined}
    >
      <div className="max-w-[44rem] space-y-12">
        {notice}

        <div className="space-y-2 font-sans">
          {collectingOutcome ? <p className={outcomeClass(collectingOutcome)}>{collectingOutcome.words}</p> : null}
          <p className="text-body text-ink-900">{S.interviews(counts)}</p>
          <p className="text-body text-ink-700">{S.inProgress(inProgress.open, inProgress.byRevision)}</p>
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
                  const versions = versionsInProgress.filter((version) => data.retention[version] === setting);
                  return versions.length > 0 ? <p key={setting}>{S.end.outcome(setting, versions)}</p> : null;
                })}
                {unreadVersions.length > 0 ? <p>{S.end.outcomeUnknown(unreadVersions)}</p> : null}
              </ConfirmInPlace>
            </div>
          ) : null}
          {endOutcome ? (
            <p ref={endOutcomeRef} tabIndex={-1} className={cn(outcomeClass(endOutcome), 'pt-2 outline-none focus-visible:outline-2')}>
              {endOutcome.words}
            </p>
          ) : null}
        </div>

        {latest.length > 0 ? (
          <section aria-labelledby={latestId}>
            <div className="flex items-baseline justify-between gap-4">
              <h2 id={latestId} className="font-sans text-heading text-ink-900">{S.latest.title}</h2>
              <Link href={`/studies/${studyId}/interviews`} className="px-1 font-sans text-meta font-medium text-action underline-offset-4 hover:underline">
                {S.latest.all}
              </Link>
            </div>
            <Register label={S.latest.title} className="mt-3">
              {latest.map((interview) => (
                <RegisterRow
                  key={interview.id}
                  href={`/studies/${studyId}/interviews/${interview.number}`}
                  title={S.latest.interview(interview.number)}
                  facts={[
                    <Time key="at" at={interview.completedAt} />,
                    interview.ended ? ENDING_WORDS[interview.ended.how] : S.latest.endingUnknown,
                  ]}
                />
              ))}
            </Register>
          </section>
        ) : null}

        <ParticipantLinks
          studyId={studyId}
          links={data.links}
          readAt={data.readAt}
          collecting={study.collecting}
          canEdit={canEdit}
          port={port}
          onMade={(link) => setData((now) => now && { ...now, links: [...now.links, link] })}
          reread={reread}
        />

        {memos}
      </div>
    </StudyFrame>
  );
}
