'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listAllInterviews, withPeople, type StudyFound } from '@/components/interviews/port';
import { Memos } from '@/components/memos/Memos';
import { shownPassage, type PassageDecision } from '@/components/passages/shown';
import {
  Announcer,
  Button,
  Choice,
  Coordinate,
  Empty,
  Facts,
  Field,
  Notice,
  StudyFrame,
  useFocusNext,
  type StudyFrameProps,
} from '@/components/ui';
import type { ExplorationAnswer } from '@/lib/exploration/types';
import { formatRecordingOffset } from '@/lib/import/timestamps';
import type { Person } from '@/lib/people/types';
import type { Code, ModelChoice } from '@/lib/protocol/types';
import {
  codeMatrix,
  effectivePassages,
  sameModelChoice,
  selectPinnedReading,
  type InterviewPassages,
  type ModelPassage,
  type PersonPassage,
} from '@/lib/reading/passages';
import { positionsOf, turnOffsetsOf } from '@/lib/reading/positions';
import { targetKey, type Memo, type Passage, type ResearcherDecision } from '@/lib/reading/types';
import type {
  CrossCaseRunStatus,
  CrossCaseView,
  InterviewListItem,
  MethodReply,
  Transcript,
} from '@/lib/storage/methods';
import type { InterviewMessage } from '@/types';
import { AskSection, type LoadedTranscriptForEvidence, type NotebookEntry } from './AskSection';
import { CodesSection } from './CodesSection';
import { ComparisonsSection, type PassageCitationContext } from './ComparisonsSection';
import { groupableInterview, modelKey } from './groups';
import { MatrixSection } from './MatrixSection';
import { PassagesSection, type StudyPassageItem } from './PassagesSection';
import type { AnalysisPlacePort } from './port';
import { S } from './strings';

type ReadingsData = Extract<MethodReply<'listReadings'>, { status: 'readings' }>;

interface LoadedInterviewAnalysis {
  interview: InterviewListItem;
  transcript: Transcript | null;
  readings: ReadingsData['readings'];
  passages: Passage[];
  decisions: ResearcherDecision[];
  namedPeople: Person[];
}

export interface AnalysisPlaceProps {
  frame: Omit<StudyFrameProps, 'actions' | 'children'>;
  person: Person;
  found: StudyFound;
  projectId: string;
  port: AnalysisPlacePort;
  interviewsHref: string;
  studyHrefPrefix?: string;
  onRefreshStudy?: () => void;
}

type Mode = 'compare' | 'ask';

interface TurnContext {
  /** The interviewer's turn before it. */
  questionText: string | null;
  turnText: string | null;
  /** Its place in the recording, as read aloud ("14:32"), when the transcript holds one. */
  offset: string | null;
}

const NO_CONTEXT: TurnContext = { questionText: null, turnText: null, offset: null };

/** Keeps whichever decision has the higher server version per target so an older reload never reverts a newer local save. */
function mergePatternDecisions(
  current: readonly ResearcherDecision[],
  incoming: readonly ResearcherDecision[],
): ResearcherDecision[] {
  const byTarget = new Map<string, ResearcherDecision>();
  for (const decision of incoming) {
    byTarget.set(targetKey(decision.target), decision);
  }
  for (const decision of current) {
    const key = targetKey(decision.target);
    const fetched = byTarget.get(key);
    if (!fetched || decision.version > fetched.version) {
      byTarget.set(key, decision);
    }
  }
  return [...byTarget.values()];
}

/** One transcript's turns by number: the words, the question that drew them out, and the place in the recording. */
function turnContextOf(transcript: Transcript | null): (turnNumber: number) => TurnContext {
  if (!transcript || transcript.kind === 'unreadable') return () => NO_CONTEXT;
  const turns = positionsOf(transcript);
  const offsets = turnOffsetsOf(transcript);
  return (turnNumber) => {
    const turn = turns[turnNumber - 1];
    if (!turn) return NO_CONTEXT;
    let questionText: string | null = null;
    for (let index = turnNumber - 2; index >= 0; index -= 1) {
      if (turns[index].role === 'interviewer') {
        questionText = turns[index].text;
        break;
      }
    }
    const offsetMs = offsets.get(turnNumber);
    return { questionText, turnText: turn.text, offset: offsetMs === undefined ? null : formatRecordingOffset(offsetMs) };
  };
}

function transcriptMessagesOf(transcript: Transcript | null): InterviewMessage[] | null {
  if (!transcript || transcript.kind === 'unreadable') return null;
  if (transcript.kind === 'v5') return transcript.record.transcript;
  if (transcript.kind === 'imported') {
    const timestamp = transcript.conductedAt ?? transcript.importedAt;
    return transcript.turns.map((turn) => ({
      id: `turn-${turn.seq}`,
      role: turn.role === 'interviewer' ? 'ai' : 'user',
      content: turn.text,
      timestamp,
    }));
  }
  return transcript.turns.map((turn) => ({
    id: `turn-${turn.seq}`,
    role: turn.role === 'interviewer' ? 'ai' : 'user',
    content: turn.text,
    timestamp: turn.at,
  }));
}

export function AnalysisPlace({
  frame,
  person,
  found,
  projectId,
  port,
  interviewsHref,
  studyHrefPrefix = '/studies',
  onRefreshStudy,
}: AnalysisPlaceProps) {
  const canWrite = frame.role === 'write' || frame.role === 'owner';
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [codebook, setCodebook] = useState<Code[]>(() => [...found.current.protocol.reading.codebook]);
  const [people, setPeople] = useState<Person[]>(() => withPeople([person], found.people));
  const [interviewsData, setInterviewsData] = useState<LoadedInterviewAnalysis[]>([]);
  const [interviewChangedRevisions, setInterviewChangedRevisions] = useState<ReadonlySet<number> | undefined>(undefined);
  const [comparisons, setComparisons] = useState<CrossCaseView[]>([]);
  const [comparisonRuns, setComparisonRuns] = useState<CrossCaseRunStatus[]>([]);
  const [patternDecisions, setPatternDecisions] = useState<ResearcherDecision[]>([]);
  const [passageMemos, setPassageMemos] = useState<{ memos: Memo[]; people: Person[] } | null>(null);
  const [answers, setAnswers] = useState<NotebookEntry[]>([]);
  const [questionsLoadFailed, setQuestionsLoadFailed] = useState(false);

  const [mode, setMode] = useState<Mode>('compare');
  const [codeFilter, setCodeFilter] = useState<string | null>(null);
  const [interviewFilter, setInterviewFilter] = useState<string | null>(null);
  const [showAllUnfiltered, setShowAllUnfiltered] = useState(false);
  const [lens, setLens] = useState<ModelChoice | null>(null);
  // Passages decided on in this view stay in it, so a suggestion removed from another reading keeps its note and its Restore.
  const [decidedHere, setDecidedHere] = useState<ReadonlySet<string>>(() => new Set());

  const passagesHeadingRef = useRef<HTMLHeadingElement>(null);
  const comparisonsReloadSeq = useRef(0);
  const focusNext = useFocusNext<'passages'>(() => passagesHeadingRef.current);

  const selectPassageFilter = useCallback(
    (nextCode: string | null, nextInterview: string | null) => {
      if (nextCode === codeFilter && nextInterview === interviewFilter) {
        passagesHeadingRef.current?.focus();
        return;
      }
      setCodeFilter(nextCode);
      setInterviewFilter(nextInterview);
      focusNext('passages');
    },
    [codeFilter, focusNext, interviewFilter],
  );

  // A list can still contain the running reservation after its paid answer came back to this tab.
  const showStoredAnswers = useCallback((stored: ExplorationAnswer[]) => {
    setAnswers((previous) => {
      const unsaved = previous.filter(({ answer, saveReceipt }) => saveReceipt && answer.studyId === frame.studyId);
      const pendingIds = new Set(unsaved.map(({ answer }) => answer.id));
      return [...unsaved, ...stored.filter((answer) => !pendingIds.has(answer.id)).map((answer) => ({ answer }))];
    });
    setQuestionsLoadFailed(false);
  }, [frame.studyId]);

  const loadAll = useCallback(async () => {
    setStatus('loading');
    const reloadSeq = ++comparisonsReloadSeq.current;
    const [interviewsReply, crossCaseReply, questionsReply, studyMemosReply, revisionsReply] = await Promise.all([
      listAllInterviews(port, frame.studyId),
      port.listCrossCaseReadings({ studyId: frame.studyId }),
      port.listQuestions({ studyId: frame.studyId }),
      port.listMemos({ studyId: frame.studyId, target: { kind: 'study' } }),
      port.listRevisions({ studyId: frame.studyId }).catch(() => ({ status: 'unavailable' as const })),
    ]);

    if (interviewsReply.status !== 'interviews') {
      setStatus('failed');
      return;
    }

    const sortedInterviews = [...interviewsReply.interviews].sort((a, b) => a.number - b.number);
    const perInterview = await Promise.all(
      sortedInterviews.map(async (item): Promise<(LoadedInterviewAnalysis & { memos: Memo[] | null }) | null> => {
        const [readingsReply, detailReply, intMemosReply] = await Promise.all([
          port.listReadings({ interviewId: item.id }),
          port.readInterview({ studyId: frame.studyId, number: item.number }),
          port.listMemos({ studyId: frame.studyId, target: { kind: 'interview', interviewId: item.id }, withPassages: true }),
        ]);
        if (readingsReply.status !== 'readings' || detailReply.status !== 'found') return null;
        const basePeople = withPeople(readingsReply.people, detailReply.people);
        return {
          interview: item,
          transcript: detailReply.transcript,
          readings: readingsReply.readings,
          passages: readingsReply.passages,
          decisions: readingsReply.decisions,
          namedPeople: intMemosReply.status === 'memos'
            ? withPeople(basePeople, intMemosReply.people)
            : basePeople,
          memos: intMemosReply.status === 'memos' ? intMemosReply.memos : null,
        };
      }),
    );

    if (perInterview.some((entry) => entry === null)) {
      setStatus('failed');
      return;
    }
    const validInterviews = perInterview.filter(
      (entry): entry is LoadedInterviewAnalysis & { memos: Memo[] | null } => entry !== null,
    );

    let mergedPeople = withPeople([person], found.people);
    for (const entry of validInterviews) mergedPeople = withPeople(mergedPeople, entry.namedPeople);
    if (crossCaseReply.status === 'cross-case-readings' && comparisonsReloadSeq.current === reloadSeq) {
      mergedPeople = withPeople(mergedPeople, crossCaseReply.people);
      setComparisons(crossCaseReply.readings);
      setComparisonRuns(crossCaseReply.runs ?? []);
      setPatternDecisions((prev) => mergePatternDecisions(prev, crossCaseReply.decisions));
    }
    if (questionsReply.status === 'answers') {
      showStoredAnswers(questionsReply.answers);
    } else {
      setQuestionsLoadFailed(true);
    }
    if (studyMemosReply.status === 'memos' && validInterviews.every((e) => e.memos !== null)) {
      mergedPeople = withPeople(mergedPeople, studyMemosReply.people);
      const allMemos = [
        ...studyMemosReply.memos,
        ...validInterviews.flatMap((e) => e.memos ?? []),
      ];
      setPassageMemos({ memos: allMemos, people: mergedPeople });
    } else {
      setPassageMemos(null);
    }

    if (revisionsReply.status === 'revisions') {
      mergedPeople = withPeople(mergedPeople, revisionsReply.people);
      const listedRevisions = new Set(revisionsReply.revisions.map((rev) => rev.revision));
      const changed = new Set(
        revisionsReply.revisions
          .filter((rev) => rev.interviewChanged !== false)
          .map((rev) => rev.revision),
      );
      for (const entry of validInterviews) {
        const rev = entry.interview.revision;
        if (rev !== null && rev !== undefined && !listedRevisions.has(rev)) {
          changed.add(rev);
        }
      }
      setInterviewChangedRevisions(changed);
    } else {
      setInterviewChangedRevisions(undefined);
    }

    setPeople(mergedPeople);
    setInterviewsData(validInterviews);
    setStatus('ready');
  }, [found.people, frame.studyId, person, port, showStoredAnswers]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const reloadComparisons = useCallback(async (): Promise<boolean> => {
    const seq = ++comparisonsReloadSeq.current;
    const reply = await port.listCrossCaseReadings({ studyId: frame.studyId });
    if (comparisonsReloadSeq.current !== seq) return true;
    if (reply.status !== 'cross-case-readings') return false;
    setPeople((prev) => withPeople(prev, reply.people));
    setComparisons(reply.readings);
    setComparisonRuns(reply.runs ?? []);
    setPatternDecisions((prev) => mergePatternDecisions(prev, reply.decisions));
    return true;
  }, [frame.studyId, port]);

  const reloadQuestions = useCallback(async () => {
    const reply = await port.listQuestions({ studyId: frame.studyId });
    if (reply.status === 'answers') {
      showStoredAnswers(reply.answers);
    } else {
      setQuestionsLoadFailed(true);
    }
  }, [frame.studyId, port, showStoredAnswers]);

  const reloadOneInterview = useCallback(
    async (interviewId: string) => {
      const reply = await port.listReadings({ interviewId });
      if (reply.status !== 'readings') return;
      setPeople((prev) => withPeople(prev, reply.people));
      setInterviewsData((prev) =>
        prev.map((entry) =>
          entry.interview.id === interviewId
            ? { ...entry, readings: reply.readings, passages: reply.passages, decisions: reply.decisions }
            : entry,
        ),
      );
    },
    [port],
  );

  const handleCodeAdded = useCallback(
    (code: Code, named?: readonly Person[], added?: boolean) => {
      setCodebook((prev) => (prev.some((existing) => existing.id === code.id) ? prev : [...prev, code]));
      setPeople((prev) => withPeople(prev, [...(named ?? []), person]));
      if (added !== false) onRefreshStudy?.();
    },
    [onRefreshStudy, person],
  );

  const handlePassageDecision = useCallback(
    (interviewId: string, decision: PassageDecision, named?: readonly Person[]) => {
      if (named) setPeople((prev) => withPeople(prev, named));
      const key = targetKey(decision.target);
      setDecidedHere((prev) => new Set(prev).add(decision.target.passageId));
      setInterviewsData((prev) =>
        prev.map((entry) => {
          if (entry.interview.id !== interviewId) return entry;
          const rest = entry.decisions.filter((d) => targetKey(d.target) !== key);
          return { ...entry, decisions: [...rest, decision] };
        }),
      );
    },
    [],
  );

  const handlePatternDecision = useCallback(
    (decision: Extract<ResearcherDecision, { target: { kind: 'pattern' } }>, named?: readonly Person[]) => {
      if (named) setPeople((prev) => withPeople(prev, named));
      const key = targetKey(decision.target);
      setPatternDecisions((prev) => {
        const existing = prev.find((d) => targetKey(d.target) === key);
        if (existing && existing.version > decision.version) return prev;
        return [...prev.filter((d) => targetKey(d.target) !== key), decision];
      });
    },
    [],
  );

  // The models that have read this study's interviews, each with how many it read.
  const readingModels = useMemo(() => {
    const read = new Map<string, { model: ModelChoice; interviews: number }>();
    for (const entry of interviewsData) {
      const here = new Map(entry.readings.flatMap((reading) => (
        reading.state === 'complete' && reading.model ? [[modelKey(reading.model), reading.model] as const] : []
      )));
      for (const [key, model] of here) read.set(key, { model, interviews: (read.get(key)?.interviews ?? 0) + 1 });
    }
    return [...read].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, value]) => ({ key, ...value }));
  }, [interviewsData]);

  // One model's readings are a lens only while another model's exist to tell them from.
  const readingLens = readingModels.length >= 2
    ? readingModels.find((entry) => sameModelChoice(entry.model, lens))?.model ?? null
    : null;

  const {
    effectiveByInterview,
    matrix,
    passageItems,
    passageContextById,
    allDecisions,
    interviewNumberById,
    transcriptsById,
    unreadByLens,
    comparable,
  } = useMemo(() => {
    const numberMap = new Map<string, number>();
    const contextMap = new Map<string, PassageCitationContext>();
    const transcriptsMap = new Map<string, LoadedTranscriptForEvidence>();
    const perInterviewEffective: InterviewPassages[] = [];
    const items: StudyPassageItem[] = [];
    const combinedDecisions: ResearcherDecision[] = [...patternDecisions];
    const unread = new Set<string>();
    const comparableInterviews: LoadedInterviewAnalysis['interview'][] = [];

    for (const entry of interviewsData) {
      numberMap.set(entry.interview.id, entry.interview.number);
      const messages = transcriptMessagesOf(entry.transcript);
      if (messages) {
        transcriptsMap.set(entry.interview.id, {
          number: entry.interview.number,
          messages,
          offsets: turnOffsetsOf(entry.transcript),
        });
      }
      const contextAt = turnContextOf(entry.transcript);
      const pinnedReading = selectPinnedReading(entry.readings, readingLens);
      const modelPassages = entry.passages.filter((p): p is ModelPassage => p.source === 'reading');
      const pinned = modelPassages.filter((p) => p.readingId === pinnedReading?.id);
      const manual = entry.passages.filter((p): p is PersonPassage => p.source === 'person');
      // A suggestion a person kept or recoded counts under every lens, whichever reading made it.
      const eff = effectivePassages(pinned, manual, entry.decisions, modelPassages);
      perInterviewEffective.push({
        interviewId: entry.interview.id,
        number: entry.interview.number,
        passages: eff,
      });
      if (readingLens && !pinnedReading) unread.add(entry.interview.id);
      // Under a lens, an interview that model has not read and nobody has marked has nothing to compare.
      if (!readingLens || pinnedReading || eff.length > 0) comparableInterviews.push(entry.interview);

      for (const p of entry.passages) {
        const ctx = p.span ? contextAt(p.span.turn) : NO_CONTEXT;
        contextMap.set(p.id, {
          interviewNumber: entry.interview.number,
          turn: p.span?.turn ?? null,
          questionText: ctx.questionText,
          offset: ctx.offset,
        });
      }

      const decisionOf = new Map(entry.decisions.flatMap((decision) => (
        decision.target.kind === 'passage' ? [[decision.target.passageId, decision as PassageDecision] as const] : []
      )));
      for (const p of entry.passages) {
        const decision = decisionOf.get(p.id);
        const held = p.source === 'person'
          || p.readingId === pinnedReading?.id
          || decision?.change?.kind === 'set-code'
          || decidedHere.has(p.id);
        if (!held) continue;
        const ctx = p.span ? contextAt(p.span.turn) : NO_CONTEXT;
        items.push({
          interviewId: entry.interview.id,
          interviewNumber: entry.interview.number,
          shown: shownPassage(p, decision, people, codebook),
          questionText: ctx.questionText,
          turnText: ctx.turnText,
          offset: ctx.offset,
        });
      }

      for (const d of entry.decisions) combinedDecisions.push(d);
    }

    return {
      effectiveByInterview: perInterviewEffective,
      matrix: codeMatrix(codebook, perInterviewEffective),
      passageItems: items,
      passageContextById: contextMap,
      allDecisions: combinedDecisions,
      interviewNumberById: numberMap,
      transcriptsById: transcriptsMap,
      unreadByLens: unread,
      comparable: comparableInterviews.map((item) => groupableInterview(item, interviewChangedRevisions)),
    };
  }, [codebook, decidedHere, interviewChangedRevisions, interviewsData, patternDecisions, people, readingLens]);

  const askable = useMemo(
    () => interviewsData.map((entry) => groupableInterview(entry.interview, interviewChangedRevisions)),
    [interviewChangedRevisions, interviewsData],
  );

  const totalEffectivePassages = effectiveByInterview.reduce((sum, entry) => sum + entry.passages.length, 0);

  return (
    <Announcer>
      <StudyFrame {...frame}>
        {status === 'loading' ? (
          <p className="pt-6 font-sans text-body text-ink-500">{S.loading}</p>
        ) : status === 'failed' ? (
          <div className="pt-6">
            <Notice
              tone="error"
              actions={<Button onClick={() => void loadAll()}>{S.retry}</Button>}
            >
              {S.notLoaded}
            </Notice>
          </div>
        ) : (
          <div className="space-y-8">
            {readingModels.length >= 2 ? (
              <div className="space-y-2 font-sans">
                <Field label={S.lens.field}>
                  <select
                    value={readingLens ? modelKey(readingLens) : ''}
                    onChange={(event) => {
                      setLens(readingModels.find((entry) => entry.key === event.target.value)?.model ?? null);
                      setDecidedHere(new Set());
                    }}
                  >
                    <option value="">{S.lens.latest}</option>
                    {readingModels.map((entry) => (
                      <option key={entry.key} value={entry.key}>
                        {entry.key}
                      </option>
                    ))}
                  </select>
                </Field>
                <p>
                  <Facts
                    items={readingModels.map((entry) => (
                      <>
                        {S.lens.readBy} <Coordinate>{entry.key}</Coordinate>: {S.lens.coverage(entry.interviews, interviewsData.length)}
                      </>
                    ))}
                  />
                </p>
              </div>
            ) : null}

            {interviewsData.length > 0 ? (
              <>
                <div>
                  <Choice
                    legend={S.mode.legend}
                    value={mode}
                    options={[
                      { value: 'compare', label: S.mode.compare },
                      { value: 'ask', label: S.mode.ask },
                    ]}
                    onChange={setMode}
                  />
                </div>

                {mode === 'compare' ? (
                  <ComparisonsSection
                    studyId={frame.studyId}
                    projectId={projectId}
                    interviewsHref={interviewsHref}
                    studyHrefPrefix={studyHrefPrefix}
                    person={person}
                    people={people}
                    codebook={codebook}
                    interviews={comparable}
                    totalInterviews={interviewsData.length}
                    readingLens={readingLens}
                    studyModel={found.current.protocol.models.crossCase}
                    interviewNumberById={interviewNumberById}
                    passageContextById={passageContextById}
                    hasPassages={totalEffectivePassages > 0}
                    readings={comparisons}
                    runs={comparisonRuns}
                    decisions={allDecisions}
                    canWrite={canWrite}
                    port={port}
                    onReload={reloadComparisons}
                    onPatternDecision={handlePatternDecision}
                  />
                ) : (
                  <AskSection
                    studyId={frame.studyId}
                    interviewsHref={interviewsHref}
                    interviews={askable}
                    transcriptsById={transcriptsById}
                    answers={answers}
                    loadFailed={questionsLoadFailed}
                    canWrite={canWrite}
                    port={port}
                    onAnswered={(answer, saveReceipt) => {
                      setAnswers((prev) => [{ answer, saveReceipt }, ...prev.filter((entry) => entry.answer.id !== answer.id)]);
                    }}
                    onReloadQuestions={reloadQuestions}
                  />
                )}
              </>
            ) : null}

            <CodesSection
              studyId={frame.studyId}
              codebook={codebook}
              matrix={matrix}
              totalInterviews={interviewsData.length}
              people={people}
              canWrite={canWrite}
              port={port}
              onCodeAdded={handleCodeAdded}
              onSelectCode={(key) => selectPassageFilter(key, null)}
            />

            {interviewsData.length === 0 ? (
              <div className="pt-4">
                <Empty>{S.noInterviews}</Empty>
              </div>
            ) : (
              <>
                <MatrixSection
                  codebook={codebook}
                  interviews={effectiveByInterview}
                  matrix={matrix}
                  activeCode={codeFilter}
                  activeInterviewId={interviewFilter}
                  onSelectCell={selectPassageFilter}
                  lens={readingLens ? { model: modelKey(readingLens), unread: unreadByLens } : null}
                />

                <PassagesSection
                  ref={passagesHeadingRef}
                  studyId={frame.studyId}
                  interviewsHref={interviewsHref}
                  person={person}
                  people={people}
                  codebook={codebook}
                  interviews={interviewsData.map((entry) => ({
                    id: entry.interview.id,
                    number: entry.interview.number,
                  }))}
                  items={passageItems}
                  memos={passageMemos}
                  canWrite={canWrite}
                  codeFilter={codeFilter}
                  interviewFilter={interviewFilter}
                  showAllUnfiltered={showAllUnfiltered}
                  onShowAllUnfiltered={() => setShowAllUnfiltered(true)}
                  onCodeFilterChange={setCodeFilter}
                  onInterviewFilterChange={setInterviewFilter}
                  port={port}
                  onCodeAdded={(code) => handleCodeAdded(code, undefined, true)}
                  onDecision={handlePassageDecision}
                  onReloadInterview={reloadOneInterview}
                />
              </>
            )}

            <Memos
              port={port}
              studyId={frame.studyId}
              target={{ kind: 'study' }}
              person={person}
              canWrite={canWrite}
              initial={passageMemos ?? undefined}
              layout={{ kind: 'section', id: 'study-memos', title: S.studyMemos }}
            />
          </div>
        )}
      </StudyFrame>
    </Announcer>
  );
}
