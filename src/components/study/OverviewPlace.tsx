'use client';

import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  Button,
  CONTROL,
  Changes,
  ConfirmInPlace,
  Coordinate,
  ENDING_WORDS,
  Facts,
  Field,
  GROUND_WORDS,
  Ground,
  GroundChoice,
  InlineLink,
  Label,
  Notice,
  Outcome,
  Register,
  RegisterRow,
  Section,
  Stage,
  StudyFrame,
  TextLink,
  Time,
  VersionLine,
  studyGround,
  useFocusNext,
  type StudyFrameProps,
} from '@/components/ui';
import { cn } from '@/lib/cn';
import { COMPLETE_ENDINGS } from '@/lib/conversation/types';
import type { Person } from '@/lib/people/types';
import {
  canonicalStudyFramingJson,
  extractStudyFraming,
  isLiveInterviewConfigured,
  type StudyFraming,
} from '@/lib/protocol/slices';
import { UNFINISHED_RETENTION, type StudyRevision } from '@/lib/protocol/types';
import { PROTOCOL_LIMITS } from '@/lib/protocol/validate';
import {
  ANALYSIS_EFFORT,
  INTERVIEW_DEFAULT_EFFORT,
  REASONING_EFFORT_LABELS,
} from '@/lib/providers/effort';
import type { Collecting } from '@/lib/storage/methods';
import { ParticipantLinks } from './ParticipantLinks';
import {
  readCrossCaseSummary,
  readOverview,
  type CrossCaseSummary,
  type OverviewData,
  type OverviewPort,
  type OverviewRead,
  type StudyFound,
} from './port';
import { S } from './strings';

const LATEST = 5;

export interface OverviewPlaceProps {
  /** The study's frame, from the shell; a role of `read` shows the place as text, with no action. */
  frame: Omit<StudyFrameProps, 'actions' | 'children'>;
  /** The study as the shell read it; the place does not read it again. */
  found: StudyFound;
  /** Has the shell read the study again, after the place changed framing or whether it takes participants. */
  refresh: () => void;
  port: OverviewPort;
  /** The memos on this study, with their own heading and box. */
  memos: ReactNode;
}

/**
 * The Overview place: what a researcher sees on opening their study. Its
 * framing (research question, description, topics, name and colour), whether
 * it is taking participants, how many interviews it holds, how many are in
 * progress on which version, a living summary of its protocols, interviews and
 * analysis, the latest interviews, the participant links and the study's memos.
 */
export function OverviewPlace(props: OverviewPlaceProps) {
  return <OverviewForStudy key={props.frame.studyId} {...props} />;
}

function OverviewForStudy(props: OverviewPlaceProps) {
  const { frame, port } = props;
  const { studyId } = frame;
  const [data, setData] = useState<OverviewData | null>(null);
  const [crossCase, setCrossCase] = useState<CrossCaseSummary | null>(null);
  const [unread, setUnread] = useState<Unread | null>(null);
  const readSeqRef = useRef(0);

  const read = useCallback(async () => {
    const seq = ++readSeqRef.current;
    const [reply, comparisons] = await Promise.all([
      readOverview(port, studyId),
      readCrossCaseSummary(port, studyId),
    ]);
    if (seq !== readSeqRef.current) return;
    if (reply.status === 'read') {
      setData(reply.data);
      setCrossCase(comparisons);
    }
    setUnread(reply.status === 'read' ? null : reply.status);
  }, [port, studyId]);

  useEffect(() => {
    void read();
  }, [read]);

  const loadNotice = unread ? (
    <Notice tone="error" actions={<Button type="button" onClick={() => void read()}>{S.load.retry}</Button>}>
      {S.load[unread]}{data ? ` ${S.load.stale}` : null}
    </Notice>
  ) : null;

  return (
    <Shown
      {...props}
      data={data}
      crossCase={crossCase}
      setData={setData}
      reread={read}
      loadNotice={loadNotice}
    />
  );
}

type Said = { words: string; failed: boolean };
type Unread = Exclude<OverviewRead['status'], 'read'>;
type StaleFramingConflict = {
  current: StudyRevision;
  people: Person[];
  submitted: StudyFraming;
};

function normalizeSubmittedFraming(draft: StudyFraming): StudyFraming {
  return {
    ...draft,
    name: draft.name.trim(),
    researchQuestion: draft.researchQuestion.trim(),
    description: draft.description.trim(),
    topicAreas: draft.topicAreas.map((topic) => topic.trim()).filter((topic) => topic.length > 0),
  };
}

function sameDisplayedFraming(studyId: string, a: StudyFraming, b: StudyFraming): boolean {
  const normA = normalizeSubmittedFraming(a);
  const normB = normalizeSubmittedFraming(b);
  return (
    normA.name === normB.name
    && studyGround(studyId, normA.ground) === studyGround(studyId, normB.ground)
    && normA.researchQuestion === normB.researchQuestion
    && normA.description === normB.description
    && normA.topicAreas.length === normB.topicAreas.length
    && normA.topicAreas.every((topic, idx) => topic === normB.topicAreas[idx])
  );
}

function framingDifferences(
  studyId: string,
  saved: StudyFraming,
  submitted: StudyFraming,
): Array<{ key: string; label: string; savedText: string; draftText: string; voice: 'words' | 'interface' }> {
  const diffs: Array<{ key: string; label: string; savedText: string; draftText: string; voice: 'words' | 'interface' }> = [];
  if (saved.name !== submitted.name) {
    diffs.push({
      key: 'name',
      label: S.framing.name,
      savedText: saved.name,
      draftText: submitted.name,
      voice: 'words',
    });
  }
  const savedColor = studyGround(studyId, saved.ground);
  const draftColor = studyGround(studyId, submitted.ground);
  if (savedColor !== draftColor) {
    diffs.push({
      key: 'color',
      label: S.framing.color,
      savedText: GROUND_WORDS[savedColor],
      draftText: GROUND_WORDS[draftColor],
      voice: 'interface',
    });
  }
  if (saved.researchQuestion !== submitted.researchQuestion) {
    diffs.push({
      key: 'researchQuestion',
      label: S.framing.researchQuestion,
      savedText: saved.researchQuestion,
      draftText: submitted.researchQuestion,
      voice: 'interface',
    });
  }
  if (saved.description !== submitted.description) {
    diffs.push({
      key: 'description',
      label: S.framing.description,
      savedText: saved.description,
      draftText: submitted.description,
      voice: 'interface',
    });
  }
  const savedTopics = saved.topicAreas.join(', ');
  const draftTopics = submitted.topicAreas.join(', ');
  if (savedTopics !== draftTopics) {
    diffs.push({
      key: 'topics',
      label: S.framing.topics,
      savedText: savedTopics,
      draftText: draftTopics,
      voice: 'interface',
    });
  }
  return diffs;
}

function Shown({
  frame,
  found,
  refresh,
  port,
  memos,
  data,
  crossCase,
  setData,
  reread,
  loadNotice,
}: OverviewPlaceProps & {
  /** Null until the counts, the interviews and the links are read. */
  data: OverviewData | null;
  crossCase: CrossCaseSummary | null;
  setData: (update: (now: OverviewData | null) => OverviewData | null) => void;
  reread: () => Promise<void>;
  loadNotice: ReactNode;
}) {
  const latestId = useId();
  const [changing, setChanging] = useState(false);
  const [collectingOutcome, setCollectingOutcome] = useState<Said | null>(null);
  const [endOutcome, setEndOutcome] = useState<Said | null>(null);
  const collectingOutcomeRef = useRef<HTMLParagraphElement>(null);
  const endOutcomeRef = useRef<HTMLParagraphElement>(null);

  const { studyId } = frame;
  const canEdit = frame.role !== 'read';
  const { study } = found;

  /** What the store confirmed here, until the shell hands on a newer read of the study. */
  const [confirmedCollecting, setConfirmedCollecting] = useState<{ collecting: Collecting; since: StudyFound } | null>(null);
  const [confirmedRevision, setConfirmedRevision] = useState<{
    current: StudyRevision;
    people: Person[];
    since: StudyFound;
  } | null>(null);

  const collecting = confirmedCollecting?.since === found ? confirmedCollecting.collecting : study.collecting;
  const activeCurrent = confirmedRevision?.since === found ? confirmedRevision.current : found.current;
  const activePeople = confirmedRevision?.since === found ? confirmedRevision.people : found.people;
  const savedFraming = extractStudyFraming(activeCurrent.protocol);

  const [framingOpen, setFramingOpen] = useState(false);
  const [hasFramingEdit, setHasFramingEdit] = useState(false);
  const [baseFraming, setBaseFraming] = useState<StudyFraming>(() => savedFraming);
  const [draftFraming, setDraftFraming] = useState<StudyFraming>(() => savedFraming);
  const framingDirty = hasFramingEdit && !sameDisplayedFraming(studyId, draftFraming, savedFraming);
  const [framingNameError, setFramingNameError] = useState<string | null>(null);
  const [savingFraming, setSavingFraming] = useState(false);
  const savingFramingRef = useRef(false);
  const framingEditSeqRef = useRef(0);
  const framingAttemptRef = useRef<{ key: string; body: string } | null>(null);
  const [framingOutcome, setFramingOutcome] = useState<Said | null>(null);
  const [staleConflict, setStaleConflict] = useState<StaleFramingConflict | null>(null);

  const framingOutcomeRef = useRef<HTMLParagraphElement>(null);
  const framingNameRef = useRef<HTMLInputElement>(null);
  const staleNoticeRef = useRef<HTMLDivElement>(null);
  const addTopicBtnRef = useRef<HTMLButtonElement>(null);
  const topicInputRefs = useRef<Array<HTMLInputElement | null>>([]);

  type FocusTarget =
    | { kind: 'collecting' }
    | { kind: 'end' }
    | { kind: 'framing-outcome' }
    | { kind: 'framing-name' }
    | { kind: 'framing-edit' }
    | { kind: 'stale-notice' }
    | { kind: 'topic'; index: number }
    | { kind: 'add-topic' };

  const focusNext = useFocusNext<FocusTarget>((target) => {
    switch (target.kind) {
      case 'collecting':
        return collectingOutcomeRef.current;
      case 'end':
        return endOutcomeRef.current;
      case 'framing-outcome':
        return framingOutcomeRef.current;
      case 'framing-name':
        return framingNameRef.current;
      case 'framing-edit':
        return document.querySelector<HTMLButtonElement>('#framing button');
      case 'stale-notice':
        return staleNoticeRef.current;
      case 'topic':
        return topicInputRefs.current[target.index] ?? null;
      case 'add-topic':
        return addTopicBtnRef.current;
    }
  });

  const setCollecting = async (next: Collecting, fromEmptyPaused = false) => {
    if (changing || !data) return;
    setChanging(true);
    const reply = await port.setCollecting({ studyId, collecting: next });
    setChanging(false);
    if (reply.status === 'set') {
      setConfirmedCollecting({ collecting: next, since: found });
      const words =
        next === 'paused'
          ? S.collecting.paused(data.inProgress.open)
          : fromEmptyPaused
            ? S.collecting.openedLive
            : S.collecting.resumed;
      setCollectingOutcome({ words, failed: false });
    } else {
      setCollectingOutcome({ words: S.refused[reply.status], failed: true });
    }
    focusNext({ kind: 'collecting' });
    if (reply.status === 'set' || reply.status === 'ambiguous') refresh();
  };

  const endAll = async () => {
    const reply = await port.endInProgress({ studyId });
    if (reply.status === 'ended' || reply.status === 'ambiguous') await reread();
    focusNext({ kind: 'end' });
    setEndOutcome(
      reply.status === 'ended'
        ? { words: S.end.report(reply), failed: false }
        : { words: S.refused[reply.status], failed: true },
    );
  };

  const openFraming = () => {
    const currentSlice = extractStudyFraming(activeCurrent.protocol);
    framingEditSeqRef.current += 1;
    if (!framingDirty) {
      setBaseFraming(currentSlice);
      setDraftFraming(currentSlice);
      setHasFramingEdit(false);
    }
    setFramingNameError(null);
    setFramingOutcome(null);
    setStaleConflict(null);
    setFramingOpen(true);
  };

  const settleFraming = () => {
    if (savingFramingRef.current) return;
    setFramingNameError(null);
    setStaleConflict(null);
    setFramingOpen(false);
  };

  const cancelFraming = () => {
    if (savingFramingRef.current) return;
    const currentSlice = extractStudyFraming(activeCurrent.protocol);
    setHasFramingEdit(false);
    setBaseFraming(currentSlice);
    setDraftFraming(currentSlice);
    setFramingNameError(null);
    setFramingOutcome(null);
    setStaleConflict(null);
    setFramingOpen(false);
    focusNext({ kind: 'framing-edit' });
  };

  const updateFramingDraft = (updater: (prev: StudyFraming) => StudyFraming) => {
    framingEditSeqRef.current += 1;
    setHasFramingEdit(true);
    setDraftFraming((prev) => updater(prev));
    setFramingNameError(null);
    setFramingOutcome(null);
  };

  const addTopic = () => {
    if (draftFraming.topicAreas.length >= PROTOCOL_LIMITS.topics) return;
    const nextIndex = draftFraming.topicAreas.length;
    updateFramingDraft((prev) => ({ ...prev, topicAreas: [...prev.topicAreas, ''] }));
    focusNext({ kind: 'topic', index: nextIndex });
  };

  const removeTopic = (index: number) => {
    const remainingCount = draftFraming.topicAreas.length - 1;
    updateFramingDraft((prev) => ({
      ...prev,
      topicAreas: prev.topicAreas.filter((_, i) => i !== index),
    }));
    if (remainingCount > 0) {
      focusNext({ kind: 'topic', index: Math.min(index, remainingCount - 1) });
    } else {
      focusNext({ kind: 'add-topic' });
    }
  };

  const saveFramingAgainst = async (base: StudyFraming, draft: StudyFraming = draftFraming) => {
    if (savingFramingRef.current) return;
    const savedEditSeq = framingEditSeqRef.current;
    const submitted = normalizeSubmittedFraming(draft);
    if (submitted.name.length === 0) {
      setFramingNameError(S.framing.nameRequired);
      focusNext({ kind: 'framing-name' });
      return;
    }

    const attemptBody = JSON.stringify({
      base: canonicalStudyFramingJson(base),
      submitted: canonicalStudyFramingJson(submitted),
    });
    let attempt = framingAttemptRef.current;
    if (!attempt || attempt.body !== attemptBody) {
      attempt = { key: crypto.randomUUID(), body: attemptBody };
      framingAttemptRef.current = attempt;
    }

    savingFramingRef.current = true;
    setSavingFraming(true);
    setFramingNameError(null);
    const reply = await port.saveStudyFraming({
      studyId,
      base,
      framing: submitted,
      idempotencyKey: attempt.key,
    });
    savingFramingRef.current = false;
    setSavingFraming(false);

    if (reply.status === 'saved') {
      framingAttemptRef.current = null;
      const updatedSlice = extractStudyFraming(reply.current.protocol);
      const nextBaseSlice = reply.current.revision === reply.revision ? updatedSlice : submitted;
      const untouchedDuringSave = framingEditSeqRef.current === savedEditSeq;
      setConfirmedRevision({ current: reply.current, people: reply.people, since: found });
      setBaseFraming(nextBaseSlice);
      setStaleConflict(null);
      if (untouchedDuringSave) {
        setHasFramingEdit(false);
        setDraftFraming(updatedSlice);
        setFramingOpen(false);
        setFramingOutcome({ words: S.framing.saved, failed: false });
        focusNext({ kind: 'framing-outcome' });
      }
      refresh();
      return;
    }

    if (reply.status === 'stale') {
      framingAttemptRef.current = null;
      setStaleConflict({ current: reply.current, people: reply.people, submitted });
      setFramingOutcome(null);
      focusNext({ kind: 'stale-notice' });
      return;
    }

    if (reply.status === 'key-reused') {
      framingAttemptRef.current = null;
    }
    if (reply.status === 'ambiguous') {
      refresh();
    }
    setFramingOutcome({ words: S.refused[reply.status], failed: true });
    focusNext({ kind: 'framing-outcome' });
  };

  const handleSaveFraming = (event: FormEvent) => {
    event.preventDefault();
    void saveFramingAgainst(baseFraming);
  };

  const useSavedFraming = () => {
    if (!staleConflict || savingFramingRef.current) return;
    const latestSlice = extractStudyFraming(staleConflict.current.protocol);
    framingEditSeqRef.current += 1;
    framingAttemptRef.current = null;
    setConfirmedRevision({ current: staleConflict.current, people: staleConflict.people, since: found });
    setHasFramingEdit(false);
    setBaseFraming(latestSlice);
    setDraftFraming(latestSlice);
    setStaleConflict(null);
    setFramingOpen(false);
    setFramingOutcome({ words: S.framing.usingSaved, failed: false });
    focusNext({ kind: 'framing-outcome' });
    refresh();
  };

  const keepMineAndSaveFraming = () => {
    if (!staleConflict || savingFramingRef.current) return;
    const nextBase = extractStudyFraming(staleConflict.current.protocol);
    const { parentStudyId: _staleParentStudyId, ...draftWithoutParent } = draftFraming;
    const rebasedDraft: StudyFraming = {
      ...draftWithoutParent,
      ...(nextBase.parentStudyId !== undefined ? { parentStudyId: nextBase.parentStudyId } : {}),
    };
    setBaseFraming(nextBase);
    setDraftFraming(rebasedDraft);
    void saveFramingAgainst(nextBase, rebasedDraft);
  };

  // Only show the top-right Pause / Resume toggle when collection is already open or at least one link exists.
  const showTopCollectingAction = canEdit && (collecting === 'open' || (data !== null && data.links.length > 0));
  const frameActions = showTopCollectingAction ? (
    <Button
      type="button"
      disabled={!data}
      pending={changing}
      onClick={() => void setCollecting(collecting === 'open' ? 'paused' : 'open')}
    >
      {collecting === 'open' ? S.collecting.pause : S.collecting.resume}
    </Button>
  ) : undefined;

  const shownStudyName = activeCurrent.protocol.name;
  const shownGround =
    framingOpen || framingDirty
      ? studyGround(studyId, draftFraming.ground)
      : studyGround(studyId, activeCurrent.protocol.ground);

  if (!data) {
    return (
      <StudyFrame
        {...frame}
        studyName={shownStudyName}
        ground={shownGround}
        state={S.state[collecting]}
        actions={frameActions}
      >
        {loadNotice}
      </StudyFrame>
    );
  }

  const { inProgress, interviews } = data;

  const counts = { complete: 0, unfinished: 0, imported: 0, unknown: 0 };
  let readyReadings = 0;
  let runningReadings = 0;
  let failedReadings = 0;
  let unreadReadings = 0;
  let hasReadingStatus = false;

  for (const interview of interviews) {
    if (interview.imported) counts.imported += 1;
    else if (interview.ended === null) counts.unknown += 1;
    else if ((COMPLETE_ENDINGS as readonly string[]).includes(interview.ended.how)) counts.complete += 1;
    else counts.unfinished += 1;

    if (interview.readingStatus !== undefined) {
      hasReadingStatus = true;
      if (interview.readingStatus === 'ready') readyReadings += 1;
      else if (interview.readingStatus === 'running') runningReadings += 1;
      else if (interview.readingStatus === 'failed') failedReadings += 1;
      else unreadReadings += 1;
    }
  }

  const totalInterviews = interviews.length;
  const conductedInterviews = totalInterviews - counts.imported;
  const latest = [...interviews].sort((a, b) => b.completedAt - a.completedAt).slice(0, LATEST);
  const { createdBy } = activeCurrent;
  const saver = createdBy === 'upgrade' ? null : activePeople.find((person) => person.id === createdBy.by) ?? null;

  const guideCount = activeCurrent.protocol.guide.length;
  const liveConfigured = isLiveInterviewConfigured(
    activeCurrent.protocol,
    data.links.length > 0 || counts.complete + counts.unfinished > 0,
  );
  const codeCount = activeCurrent.protocol.reading.codebook.length;

  const nonEmptyTopics = savedFraming.topicAreas.filter((topic) => topic.trim().length > 0);
  const framingSummary = (
    <div className="space-y-2">
      {savedFraming.researchQuestion.trim().length > 0 ? (
        <p className="whitespace-pre-wrap text-body text-ink-900">{savedFraming.researchQuestion}</p>
      ) : (
        <p className="text-body text-ink-500">{S.framing.noResearchQuestion}</p>
      )}
      {savedFraming.description.trim().length > 0 ? (
        <p className="whitespace-pre-wrap text-body text-ink-700">{savedFraming.description}</p>
      ) : null}
      {nonEmptyTopics.length > 0 ? (
        <p>
          <Facts items={nonEmptyTopics} />
        </p>
      ) : null}
    </div>
  );

  const staleNotice = staleConflict ? (() => {
    const conflictSaver =
      staleConflict.current.createdBy === 'upgrade'
        ? null
        : staleConflict.people.find((person) => person.id === (staleConflict.current.createdBy as { by: string }).by) ?? null;
    const conflictBy = conflictSaver ? conflictSaver.name ?? conflictSaver.email : null;
    const diffs = framingDifferences(
      studyId,
      extractStudyFraming(staleConflict.current.protocol),
      staleConflict.submitted,
    );
    return (
      <div ref={staleNoticeRef} tabIndex={-1}>
        <Notice
          actions={
            <>
              <Button type="button" disabled={savingFraming} onClick={useSavedFraming}>
                {S.framing.stale.useSaved}
              </Button>
              <Button
                type="button"
                variant="primary"
                pending={savingFraming && S.framing.saving}
                onClick={keepMineAndSaveFraming}
              >
                {S.framing.stale.saveMine}
              </Button>
            </>
          }
        >
          <p className="font-semibold text-ink-900">
            {S.framing.stale.lead(conflictBy, staleConflict.current.revision)}
          </p>
          {diffs.length === 0 ? (
            <p className="mt-2">{S.framing.stale.same}</p>
          ) : (
            <div className="mt-3 space-y-4">
              {diffs.map((diff) => (
                <div key={diff.key} className="space-y-2 whitespace-pre-wrap">
                  <Label className="block">{diff.label}</Label>
                  <Changes
                    voice={diff.voice}
                    before={{
                      label: S.framing.stale.savedVersion(staleConflict.current.revision),
                      text: diff.savedText,
                    }}
                    after={{
                      label: S.framing.stale.yourEdit,
                      text: diff.draftText,
                    }}
                  />
                </div>
              ))}
            </div>
          )}
        </Notice>
      </div>
    );
  })() : null;

  const interviewFacts: string[] =
    totalInterviews === 0
      ? [S.modules.interviews.none]
      : [
          S.modules.interviews.sources(conductedInterviews, counts.imported),
          ...(hasReadingStatus
            ? [
                S.modules.interviews.readingsReady(readyReadings),
                ...(runningReadings > 0 ? [S.modules.interviews.readingsRunning(runningReadings)] : []),
                ...(unreadReadings > 0 ? [S.modules.interviews.readingsUnread(unreadReadings)] : []),
                ...(failedReadings > 0 ? [S.modules.interviews.readingsFailed(failedReadings)] : []),
              ]
            : []),
        ];

  const interviewModel = activeCurrent.protocol.models.interview;
  const interviewEffort =
    interviewModel.effort ?? activeCurrent.protocol.conversationReasoning ?? INTERVIEW_DEFAULT_EFFORT;
  const interviewEffortLabel = REASONING_EFFORT_LABELS[interviewEffort];
  const interviewerFactNode = (
    <>
      <Coordinate>{interviewModel.model}</Coordinate>
      {' '}
      ({S.modules.thinking(interviewEffortLabel)})
    </>
  );

  const { reading: readingModel, crossCase: crossCaseModel, explore: exploreModel } = activeCurrent.protocol.models;
  const readingEffort = readingModel.effort ?? ANALYSIS_EFFORT;
  const crossCaseEffort = crossCaseModel.effort ?? ANALYSIS_EFFORT;
  const exploreEffort = exploreModel.effort ?? ANALYSIS_EFFORT;
  const sharedAnalysisModels =
    readingModel.provider === crossCaseModel.provider
    && readingModel.model === crossCaseModel.model
    && readingEffort === crossCaseEffort
    && readingModel.provider === exploreModel.provider
    && readingModel.model === exploreModel.model
    && readingEffort === exploreEffort;
  const analysisModelNode = sharedAnalysisModels ? (
    <>
      <Coordinate>{readingModel.model}</Coordinate>
      {' '}
      ({S.modules.thinking(REASONING_EFFORT_LABELS[readingEffort])})
    </>
  ) : (
    <>
      {S.modules.analysis.readingJob}{' '}
      <Coordinate>{readingModel.model}</Coordinate>{' '}
      ({REASONING_EFFORT_LABELS[readingEffort]}), {S.modules.analysis.comparisonJob}{' '}
      <Coordinate>{crossCaseModel.model}</Coordinate>{' '}
      ({REASONING_EFFORT_LABELS[crossCaseEffort]}), {S.modules.analysis.exploreJob}{' '}
      <Coordinate>{exploreModel.model}</Coordinate>{' '}
      ({REASONING_EFFORT_LABELS[exploreEffort]})
    </>
  );

  const analysisFacts: ReactNode[] = [
    canEdit ? (
      <InlineLink key="codes" href={`/studies/${studyId}/analysis-protocol#codebook`}>
        {S.modules.analysis.codes(codeCount)}
      </InlineLink>
    ) : (
      S.modules.analysis.codes(codeCount)
    ),
    canEdit ? (
      <InlineLink key="analysis-models" href={`/studies/${studyId}/analysis-protocol#models`}>
        {analysisModelNode}
      </InlineLink>
    ) : (
      analysisModelNode
    ),
    ...(crossCase !== null
      ? [
          S.modules.analysis.comparisons(crossCase.comparisons),
          ...(crossCase.running > 0 ? [S.modules.analysis.running(crossCase.running)] : []),
        ]
      : []),
  ];

  const openLiveInLinks =
    canEdit && collecting === 'paused' && data.links.length === 0 ? (
      <Button
        type="button"
        variant="text"
        pending={changing}
        onClick={() => void setCollecting('open', true)}
      >
        {S.collecting.openLive}
      </Button>
    ) : undefined;

  return (
    <StudyFrame
      {...frame}
      studyName={shownStudyName}
      ground={shownGround}
      state={S.state[collecting]}
      actions={frameActions}
    >
      <div className="max-w-[44rem] space-y-12">
        {staleNotice ? null : loadNotice}

        <div>
          <Stage
            id="framing"
            title={S.framing.title}
            intro={S.framing.intro}
            open={framingOpen}
            onOpen={openFraming}
            onClose={settleFraming}
            dirty={framingDirty}
            changeLabel={S.framing.edit}
            canEdit={canEdit}
            summary={framingSummary}
          >
            <form onSubmit={handleSaveFraming} className="space-y-5 font-sans">
              {staleNotice}

              <Field
                label={S.framing.name}
                htmlFor="overview-study-name"
                voice="words"
                error={framingNameError ?? undefined}
              >
                <input
                  ref={framingNameRef}
                  type="text"
                  value={draftFraming.name}
                  maxLength={PROTOCOL_LIMITS.name}
                  autoComplete="off"
                  onChange={(event) => updateFramingDraft((prev) => ({ ...prev, name: event.target.value }))}
                />
              </Field>

              <GroundChoice
                legend={S.framing.color}
                value={studyGround(studyId, draftFraming.ground)}
                onChange={(ground) => updateFramingDraft((prev) => ({ ...prev, ground }))}
              />

              <Field label={S.framing.researchQuestion} htmlFor="overview-research-question">
                <textarea
                  rows={3}
                  value={draftFraming.researchQuestion}
                  maxLength={PROTOCOL_LIMITS.researchQuestion}
                  onChange={(event) =>
                    updateFramingDraft((prev) => ({ ...prev, researchQuestion: event.target.value }))
                  }
                />
              </Field>

              <Field label={S.framing.description} htmlFor="overview-description">
                <textarea
                  rows={3}
                  value={draftFraming.description}
                  maxLength={PROTOCOL_LIMITS.description}
                  onChange={(event) =>
                    updateFramingDraft((prev) => ({ ...prev, description: event.target.value }))
                  }
                />
              </Field>

              <fieldset className="min-w-0 space-y-3">
                <legend className="mb-1.5">
                  <Label>{S.framing.topics}</Label>
                </legend>
                {draftFraming.topicAreas.map((topic, index) => (
                  <div key={index} className="flex items-center gap-3">
                    <input
                      ref={(node) => {
                        topicInputRefs.current[index] = node;
                      }}
                      type="text"
                      aria-label={S.framing.topicLabel(index)}
                      value={topic}
                      maxLength={PROTOCOL_LIMITS.topic}
                      className={cn(CONTROL, 'min-w-0 flex-1 font-sans text-body')}
                      onChange={(event) => {
                        const value = event.target.value;
                        updateFramingDraft((prev) => ({
                          ...prev,
                          topicAreas: prev.topicAreas.map((entry, idx) => (idx === index ? value : entry)),
                        }));
                      }}
                    />
                    <Button
                      type="button"
                      variant="text"
                      aria-label={S.framing.removeTopicLabel(index, topic)}
                      onClick={() => removeTopic(index)}
                    >
                      {S.framing.removeTopic}
                    </Button>
                  </div>
                ))}
                <div>
                  <Button
                    ref={addTopicBtnRef}
                    type="button"
                    variant="text"
                    disabled={draftFraming.topicAreas.length >= PROTOCOL_LIMITS.topics}
                    onClick={addTopic}
                  >
                    {S.framing.addTopic}
                  </Button>
                </div>
              </fieldset>

              {framingOpen && framingOutcome ? (
                <Outcome ref={framingOutcomeRef} failed={framingOutcome.failed}>
                  {framingOutcome.words}
                </Outcome>
              ) : null}

              {staleConflict ? null : (
                <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-1">
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={draftFraming.name.trim().length === 0}
                    pending={savingFraming && S.framing.saving}
                  >
                    {S.framing.save}
                  </Button>
                  <Button type="button" disabled={savingFraming} onClick={cancelFraming}>
                    {S.framing.cancel}
                  </Button>
                </div>
              )}
            </form>
          </Stage>

          {!framingOpen && framingOutcome ? (
            <Outcome ref={framingOutcomeRef} failed={framingOutcome.failed} className="mt-3">
              {framingOutcome.words}
            </Outcome>
          ) : null}
        </div>

        <Ground tone="wash" className="space-y-3 p-6 font-sans sm:p-8">
          {collectingOutcome ? (
            <Outcome ref={collectingOutcomeRef} failed={collectingOutcome.failed}>
              {collectingOutcome.words}
            </Outcome>
          ) : null}
          <p className="max-w-[24ch] text-balance text-heading text-ink-900 sm:text-title">
            {S.interviews(counts)}
          </p>
          {inProgress.open > 0 ? (
            <p className="text-body font-medium text-ink-900 sm:text-heading">
              {S.inProgress(inProgress.open, inProgress.byRevision)}
            </p>
          ) : null}
          {activeCurrent.revision > 1 ? (
            <VersionLine
              version={activeCurrent.revision}
              by={createdBy === 'upgrade' ? 'upgrade' : saver ? saver.name ?? saver.email : 'upgrade'}
              at={activeCurrent.createdAt}
            />
          ) : null}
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
                  const versions = inProgress.byRevision
                    .filter((version) => version.unfinished === setting)
                    .map((version) => version.revision);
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

        <section aria-label={S.modules.label} className="space-y-6 font-sans">
          <div>
            <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
              <h2 className="text-heading text-ink-900">{S.modules.interviewProtocol.title}</h2>
              <TextLink
                href={
                  canEdit && guideCount === 0
                    ? `/studies/${studyId}/interview-protocol#guide`
                    : `/studies/${studyId}/interview-protocol`
                }
              >
                {canEdit
                  ? guideCount === 0
                    ? S.modules.interviewProtocol.write
                    : S.modules.interviewProtocol.edit
                  : S.modules.interviewProtocol.read}
              </TextLink>
            </div>
            <p className="mt-1">
              <Facts
                className="text-body"
                items={[
                  canEdit ? (
                    <InlineLink key="guide" href={`/studies/${studyId}/interview-protocol#guide`}>
                      {S.modules.interviewProtocol.guide(guideCount)}
                    </InlineLink>
                  ) : (
                    S.modules.interviewProtocol.guide(guideCount)
                  ),
                  liveConfigured ? S.modules.interviewProtocol.live : S.modules.interviewProtocol.documented,
                  canEdit ? (
                    <InlineLink key="interviewer" href={`/studies/${studyId}/interview-protocol#interviewer`}>
                      {interviewerFactNode}
                    </InlineLink>
                  ) : (
                    interviewerFactNode
                  ),
                ]}
              />
            </p>
          </div>

          <div>
            <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
              <h2 className="text-heading text-ink-900">{S.modules.interviews.title}</h2>
              {canEdit ? (
                <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
                  <TextLink href={`/studies/${studyId}/interviews?import=1`}>{S.modules.interviews.import}</TextLink>
                  {totalInterviews > 0 ? (
                    <TextLink href={`/studies/${studyId}/interviews`}>{S.modules.interviews.open}</TextLink>
                  ) : null}
                </div>
              ) : (
                <TextLink href={`/studies/${studyId}/interviews`}>{S.modules.interviews.open}</TextLink>
              )}
            </div>
            <p className="mt-1">
              <Facts className="text-body" items={interviewFacts} />
            </p>
          </div>

          <div>
            <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
              <h2 className="text-heading text-ink-900">{S.modules.analysis.title}</h2>
              <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
                <TextLink
                  href={
                    canEdit && codeCount === 0
                      ? `/studies/${studyId}/analysis-protocol#codebook`
                      : `/studies/${studyId}/analysis-protocol`
                  }
                >
                  {canEdit
                    ? codeCount === 0
                      ? S.modules.analysis.setupProtocol
                      : S.modules.analysis.editProtocol
                    : S.modules.analysis.readProtocol}
                </TextLink>
                <TextLink href={`/studies/${studyId}/analysis`}>{S.modules.analysis.open}</TextLink>
              </div>
            </div>
            <p className="mt-1">
              <Facts className="text-body" items={analysisFacts} />
            </p>
          </div>
        </section>

        {latest.length > 0 ? (
          <Section
            id={latestId}
            title={S.latest.title}
            actions={<TextLink href={`/studies/${studyId}/interviews`}>{S.latest.all}</TextLink>}
          >
            <Register label={S.latest.title}>
              {latest.map((interview) => (
                <RegisterRow
                  key={interview.id}
                  href={`/studies/${studyId}/interviews/${interview.number}`}
                  title={S.latest.interview(interview.number)}
                  facts={[
                    <Time key="at" at={interview.completedAt} />,
                    interview.imported
                      ? S.latest.imported
                      : interview.ended
                        ? ENDING_WORDS[interview.ended.how]
                        : S.latest.endingUnknown,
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
          openLiveAction={openLiveInLinks}
        />

        {memos}
      </div>
    </StudyFrame>
  );
}
