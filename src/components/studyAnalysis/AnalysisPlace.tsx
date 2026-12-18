'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listAllInterviews, withPeople, type StudyFound } from '@/components/interviews/port';
import { Memos } from '@/components/memos/Memos';
import { shownPassages, type PassageDecision } from '@/components/passages/shown';
import {
  Announcer,
  Button,
  Choice,
  Empty,
  Notice,
  StudyFrame,
  useFocusNext,
  type StudyFrameProps,
} from '@/components/ui';
import type { ExplorationAnswer } from '@/lib/exploration/types';
import type { Person } from '@/lib/people/types';
import type { Code } from '@/lib/protocol/types';
import {
  codeMatrix,
  effectivePassages,
  type InterviewPassages,
  type ModelPassage,
  type PersonPassage,
} from '@/lib/reading/passages';
import { positionsOf } from '@/lib/reading/positions';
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

function latestCompletedReadingId(readings: ReadingsData['readings']): string | null {
  let chosen: ReadingsData['readings'][number] | null = null;
  for (const reading of readings) {
    if (reading.state === 'complete' && (!chosen || reading.generation > chosen.generation)) {
      chosen = reading;
    }
  }
  return chosen?.id ?? null;
}

function turnContextOf(transcript: Transcript | null, turnNumber: number): { questionText: string | null; turnText: string | null } {
  if (!transcript || transcript.kind === 'unreadable') return { questionText: null, turnText: null };
  const turns = positionsOf(transcript);
  const turn = turns[turnNumber - 1];
  if (!turn) return { questionText: null, turnText: null };
  let questionText: string | null = null;
  for (let index = turnNumber - 2; index >= 0; index -= 1) {
    if (turns[index].role === 'interviewer') {
      questionText = turns[index].text;
      break;
    }
  }
  return { questionText, turnText: turn.text };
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
  const [comparisons, setComparisons] = useState<CrossCaseView[]>([]);
  const [comparisonRuns, setComparisonRuns] = useState<CrossCaseRunStatus[]>([]);
  const [patternDecisions, setPatternDecisions] = useState<ResearcherDecision[]>([]);
  const [passageMemos, setPassageMemos] = useState<{ memos: Memo[]; people: Person[] } | null>(null);
  const [answers, setAnswers] = useState<NotebookEntry[]>([]);
  const [questionsLoadFailed, setQuestionsLoadFailed] = useState(false);

  const [mode, setMode] = useState<Mode>('compare');
  const [codeFilter, setCodeFilter] = useState<string | null>(null);
  const [interviewFilter, setInterviewFilter] = useState<string | null>(null);

  const passagesHeadingRef = useRef<HTMLHeadingElement>(null);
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
    const [interviewsReply, crossCaseReply, questionsReply, studyMemosReply] = await Promise.all([
      listAllInterviews(port, frame.studyId),
      port.listCrossCaseReadings({ studyId: frame.studyId }),
      port.listQuestions({ studyId: frame.studyId }),
      port.listMemos({ studyId: frame.studyId, target: { kind: 'study' } }),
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
    if (crossCaseReply.status === 'cross-case-readings') {
      mergedPeople = withPeople(mergedPeople, crossCaseReply.people);
      setComparisons(crossCaseReply.readings);
      setComparisonRuns(crossCaseReply.runs ?? []);
      setPatternDecisions(crossCaseReply.decisions);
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

    setPeople(mergedPeople);
    setInterviewsData(validInterviews);
    setStatus('ready');
  }, [found.people, frame.studyId, person, port, showStoredAnswers]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const reloadComparisons = useCallback(async () => {
    const reply = await port.listCrossCaseReadings({ studyId: frame.studyId });
    if (reply.status === 'cross-case-readings') {
      setPeople((prev) => withPeople(prev, reply.people));
      setComparisons(reply.readings);
      setComparisonRuns(reply.runs ?? []);
      setPatternDecisions(reply.decisions);
    }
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
      setPatternDecisions((prev) => [...prev.filter((d) => targetKey(d.target) !== key), decision]);
    },
    [],
  );

  const {
    effectiveByInterview,
    matrix,
    passageItems,
    passageContextById,
    allDecisions,
    interviewNumberById,
    transcriptsById,
  } = useMemo(() => {
    const numberMap = new Map<string, number>();
    const contextMap = new Map<string, PassageCitationContext>();
    const transcriptsMap = new Map<string, LoadedTranscriptForEvidence>();
    const perInterviewEffective: InterviewPassages[] = [];
    const items: StudyPassageItem[] = [];
    const combinedDecisions: ResearcherDecision[] = [...patternDecisions];

    for (const entry of interviewsData) {
      numberMap.set(entry.interview.id, entry.interview.number);
      const messages = transcriptMessagesOf(entry.transcript);
      if (messages) {
        transcriptsMap.set(entry.interview.id, { number: entry.interview.number, messages });
      }
      const openReadingId = latestCompletedReadingId(entry.readings);
      const pinned = entry.passages.filter(
        (p): p is ModelPassage => p.source === 'reading' && p.readingId === openReadingId,
      );
      const manual = entry.passages.filter((p): p is PersonPassage => p.source === 'person');
      const eff = effectivePassages(pinned, manual, entry.decisions);
      perInterviewEffective.push({
        interviewId: entry.interview.id,
        number: entry.interview.number,
        passages: eff,
      });

      for (const p of entry.passages) {
        const ctx = p.span ? turnContextOf(entry.transcript, p.span.turn) : { questionText: null, turnText: null };
        contextMap.set(p.id, {
          interviewNumber: entry.interview.number,
          turn: p.span?.turn ?? null,
          questionText: ctx.questionText,
        });
      }

      const shownList = shownPassages(
        { passages: entry.passages, decisions: entry.decisions },
        openReadingId,
        people,
        codebook,
      );
      for (const shown of shownList) {
        const ctx = shown.passage.span
          ? turnContextOf(entry.transcript, shown.passage.span.turn)
          : { questionText: null, turnText: null };
        items.push({
          interviewId: entry.interview.id,
          interviewNumber: entry.interview.number,
          shown,
          questionText: ctx.questionText,
          turnText: ctx.turnText,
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
    };
  }, [codebook, interviewsData, patternDecisions, people]);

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
                  onCodeFilterChange={setCodeFilter}
                  onInterviewFilterChange={setInterviewFilter}
                  port={port}
                  onCodeAdded={(code) => handleCodeAdded(code, undefined, true)}
                  onDecision={handlePassageDecision}
                  onReloadInterview={reloadOneInterview}
                />

                <div className="pt-4">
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
                    interviewIds={interviewsData.map((entry) => entry.interview.id)}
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
                    interviews={interviewsData.map((entry) => ({
                      id: entry.interview.id,
                      number: entry.interview.number,
                    }))}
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
