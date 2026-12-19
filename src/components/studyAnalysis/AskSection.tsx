'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Button, Citation, Coordinate, Empty, Facts, Field, Notice, Outcome, Section, TextLink, Time, UnlocatedQuote, useFocusNext, type UnlocatedWhy } from '@/components/ui';
import { quoteFromRecord, resolveEvidenceRef } from '@/lib/evidence';
import { MAX_EXPLORATION_SELECTED_INTERVIEWS, type ExplorationAnswer } from '@/lib/exploration/types';
import { formatRecordingOffset } from '@/lib/import/timestamps';
import type { EvidenceRef, InterviewMessage } from '@/types';
import { GroupChoice } from './GroupChoice';
import { groupedSelection, type GroupableInterview, type Grouping } from './groups';
import type { AnalysisPlacePort } from './port';
import { S } from './strings';

export interface LoadedTranscriptForEvidence {
  number: number;
  messages: InterviewMessage[];
  /** Each turn's place in the recording, in milliseconds, by turn number, where the transcript holds one. */
  offsets: ReadonlyMap<number, number>;
}

export interface NotebookEntry {
  answer: ExplorationAnswer;
  saveReceipt?: string;
}

export interface AskSectionProps {
  studyId: string;
  interviewsHref: string;
  interviews: readonly GroupableInterview[];
  transcriptsById: ReadonlyMap<string, LoadedTranscriptForEvidence>;
  answers: readonly NotebookEntry[];
  loadFailed?: boolean;
  canWrite: boolean;
  port: Pick<AnalysisPlacePort, 'askQuestion' | 'saveQuestion'>;
  onAnswered: (answer: ExplorationAnswer, saveReceipt?: string) => void;
  onReloadQuestions?: () => Promise<void>;
}

function precedingQuestion(messages: readonly InterviewMessage[], turnIndex: number): string | null {
  for (let i = turnIndex - 2; i >= 0; i -= 1) {
    if (messages[i]?.role === 'ai') return messages[i].content;
  }
  return null;
}

function defaultSelectedInterviewIds(interviews: readonly GroupableInterview[]): Set<string> {
  if (interviews.length <= MAX_EXPLORATION_SELECTED_INTERVIEWS) {
    return new Set(interviews.map((item) => item.id));
  }
  return new Set(interviews.slice(-MAX_EXPLORATION_SELECTED_INTERVIEWS).map((item) => item.id));
}

export function AskSection({
  studyId,
  interviewsHref,
  interviews,
  transcriptsById,
  answers,
  loadFailed = false,
  canWrite,
  port,
  onAnswered,
  onReloadQuestions,
}: AskSectionProps) {
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ words: string; failed: boolean } | null>(null);
  const [pickerOpen, setPickerOpen] = useState(() => interviews.length > MAX_EXPLORATION_SELECTED_INTERVIEWS);
  const pickerId = useId();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => defaultSelectedInterviewIds(interviews));
  const [grouping, setGrouping] = useState<Grouping | null>(null);

  useEffect(() => {
    setSelectedIds((prev) => {
      const valid = new Set(interviews.map((item) => item.id));
      const kept = [...prev].filter((id) => valid.has(id));
      if (kept.length > 0 && kept.length <= MAX_EXPLORATION_SELECTED_INTERVIEWS) {
        return new Set(kept);
      }
      return defaultSelectedInterviewIds(interviews);
    });
    if (interviews.length > MAX_EXPLORATION_SELECTED_INTERVIEWS) {
      setPickerOpen(true);
    }
  }, [interviews]);

  const pendingAskRef = useRef<{ signature: string; key: string } | null>(null);
  const latestAnswerRef = useRef<HTMLLIElement>(null);
  const outcomeRef = useRef<HTMLParagraphElement>(null);

  const focusNext = useFocusNext<'answer' | 'outcome'>((target) =>
    target === 'outcome' ? outcomeRef.current : latestAnswerRef.current,
  );

  // Grouped, a question reads only the chosen interviews that are in a group.
  const chosen = interviews.filter((item) => selectedIds.has(item.id));
  const asked = groupedSelection(grouping, chosen);
  const askedIds = asked.interviewIds;
  const narrowed = askedIds.length < interviews.length;
  const overMax = askedIds.length > MAX_EXPLORATION_SELECTED_INTERVIEWS;

  const submit = async () => {
    const trimmed = question.trim();
    if (!trimmed || askedIds.length === 0 || overMax) return;
    // Groups divide the interviews named with them, so a grouped question always names its interviews.
    const interviewIdsParam = narrowed || asked.groups ? askedIds : undefined;
    const signature = JSON.stringify([trimmed, interviewIdsParam ?? null, asked.groups]);
    if (pendingAskRef.current?.signature !== signature) {
      pendingAskRef.current = { signature, key: crypto.randomUUID() };
    }
    setBusy(true);
    setMessage(null);
    const reply = await port.askQuestion({
      studyId,
      question: trimmed,
      ...(interviewIdsParam ? { interviewIds: interviewIdsParam } : {}),
      ...(asked.groups ? { groups: asked.groups } : {}),
      idempotencyKey: pendingAskRef.current.key,
    });
    setBusy(false);
    if (reply.status === 'answered') {
      // A repeated Ask can replay the running reservation, not the paid answer already in this tab.
      const awaitingSave = answers.some(({ answer, saveReceipt }) => answer.id === reply.answer.id && saveReceipt);
      if (reply.unsaved || (awaitingSave && reply.answer.status !== 'complete')) {
        if (reply.unsaved) onAnswered(reply.answer, reply.saveReceipt);
        setMessage({ words: S.ask.unsaved, failed: true });
        focusNext('outcome');
        return;
      }
      pendingAskRef.current = null;
      setQuestion('');
      onAnswered(reply.answer);
      setMessage({ words: S.ask.asked, failed: false });
      focusNext('answer');
      return;
    }
    if (reply.status === 'too-large' || reply.status === 'unreadable') {
      setPickerOpen(true);
      pendingAskRef.current = null;
    } else if (reply.status !== 'unavailable') {
      pendingAskRef.current = null;
    }
    const errWords = reply.status === 'unreadable'
      ? S.ask.unreadable(reply.interviews)
      : reply.status === 'empty'
      ? S.ask.emptyCorpus
      : reply.status === 'too-large'
        ? S.ask.tooLarge
        : reply.status === 'quota'
          ? S.ask.quotaLimited
          : S.reply.unavailable;
    setMessage({ words: errWords, failed: true });
    focusNext('outcome');
  };

  const saveUnsaved = async (entry: ExplorationAnswer, saveReceipt: string) => {
    setSavingId(entry.id);
    setMessage(null);
    const reply = await port.saveQuestion({ studyId, answer: entry, saveReceipt });
    setSavingId(null);
    if (reply.status === 'saved') {
      pendingAskRef.current = null;
      if (question.trim() === entry.question) setQuestion('');
      onAnswered(reply.answer);
      setMessage({ words: S.ask.asked, failed: false });
      focusNext('outcome');
      return;
    }
    setMessage({ words: S.ask.unsaved, failed: true });
    focusNext('outcome');
  };

  const renderEvidenceRefs = (refs: readonly EvidenceRef[]) => {
    if (refs.length === 0) return null;
    const verifiedItems: Array<{
      key: string;
      number: number;
      turnIndex: number;
      questionText: string | null;
      quotedFromRecord: string;
      offset: string | null;
    }> = [];
    const unlocatedItems: Array<{ key: string; number: number | undefined; quote: string; why: UnlocatedWhy }> = [];
    const held = new Set(interviews.map((item) => item.id));

    refs.forEach((ref, idx) => {
      const key = `${ref.interviewId ?? 'unknown'}-${ref.turnIndex}-${idx}`;
      const loaded = ref.interviewId ? transcriptsById.get(ref.interviewId) : undefined;
      const match = loaded ? resolveEvidenceRef(ref, loaded.messages) : { status: 'unverified' as const };
      if (loaded && match.status === 'verified') {
        const quotedFromRecord = quoteFromRecord(loaded.messages[match.turnIndex - 1].content, match.spans);
        const offsetMs = loaded.offsets.get(match.turnIndex);
        verifiedItems.push({
          offset: offsetMs === undefined ? null : formatRecordingOffset(offsetMs),
          key,
          number: loaded.number,
          turnIndex: match.turnIndex,
          questionText: precedingQuestion(loaded.messages, match.turnIndex),
          quotedFromRecord,
        });
      } else {
        const why = ref.interviewId && !held.has(ref.interviewId) ? 'deleted' : 'not-found';
        unlocatedItems.push({ key, number: loaded?.number, quote: ref.quote, why });
      }
    });

    return (
      <>
        {verifiedItems.length > 0 ? (
          <span className="space-x-1.5">
            {verifiedItems.map(({ key, number, turnIndex, questionText, quotedFromRecord, offset }) => (
              <Citation
                key={key}
                label={S.turnLabel(number, turnIndex)}
                question={questionText ?? undefined}
                words={quotedFromRecord}
                where={S.turnCoord(number, turnIndex, offset)}
                action={<TextLink href={`${interviewsHref}/${number}#turn-${turnIndex}`}>{S.openTranscript}</TextLink>}
              />
            ))}
          </span>
        ) : null}
        {unlocatedItems.length > 0 ? (
          <div className="mt-2 space-y-2">
            {unlocatedItems.map(({ key, number, quote, why }) => (
              <UnlocatedQuote key={key} quote={quote} why={why} where={number !== undefined ? S.interviewName(number) : undefined} />
            ))}
          </div>
        ) : null}
      </>
    );
  };

  return (
    <Section id="ask" title={S.ask.title} intro={S.ask.intro}>
      {canWrite ? (
        <form
          className="max-w-measure space-y-3 font-sans"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) void submit();
          }}
        >
          <Field label={S.ask.questionField}>
            <textarea
              rows={3}
              value={question}
              maxLength={2000}
              onChange={(event) => setQuestion(event.target.value)}
            />
          </Field>

          {interviews.length > 1 ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-meta text-ink-700">
                <span>{S.ask.interviewsScope(askedIds.length, interviews.length)}</span>
                <Button variant="text" aria-expanded={pickerOpen} aria-controls={pickerId} onClick={() => setPickerOpen((prev) => !prev)}>
                  {pickerOpen ? S.ask.hideInterviews : S.ask.chooseInterviews}
                </Button>
              </div>
              {pickerOpen ? (
                <fieldset id={pickerId} className="space-y-2 pl-3">
                  <legend className="sr-only">{S.ask.interviewsLegend}</legend>
                  {interviews.length > MAX_EXPLORATION_SELECTED_INTERVIEWS ? (
                    <p className="text-meta text-ink-700">
                      {S.ask.maxInterviewsNote(MAX_EXPLORATION_SELECTED_INTERVIEWS)}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap gap-3 text-meta">
                    {interviews.length <= MAX_EXPLORATION_SELECTED_INTERVIEWS ? (
                      <Button
                        variant="text"
                        onClick={() => setSelectedIds(new Set(interviews.map((item) => item.id)))}
                      >
                        {S.ask.selectAllInterviews}
                      </Button>
                    ) : (
                      <Button
                        variant="text"
                        onClick={() => setSelectedIds(defaultSelectedInterviewIds(interviews))}
                      >
                        {S.ask.selectLatest(MAX_EXPLORATION_SELECTED_INTERVIEWS)}
                      </Button>
                    )}
                    <Button variant="text" onClick={() => setSelectedIds(new Set())}>
                      {S.ask.clearInterviews}
                    </Button>
                  </div>
                  <div className="flex max-h-48 flex-wrap gap-x-4 gap-y-1.5 overflow-y-auto py-1 text-meta text-ink-900">
                    {interviews.map((item) => {
                      const checked = selectedIds.has(item.id);
                      const disableCheck = !checked && selectedIds.size >= MAX_EXPLORATION_SELECTED_INTERVIEWS;
                      return (
                        <label key={item.id} className="inline-flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={disableCheck}
                            onChange={(event) => {
                              setSelectedIds((prev) => {
                                const next = new Set(prev);
                                if (event.target.checked) next.add(item.id);
                                else next.delete(item.id);
                                return next;
                              });
                            }}
                          />
                          <span>{S.interviewName(item.number)}</span>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              ) : null}
              <GroupChoice interviews={chosen} value={grouping} onChange={setGrouping} />
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              variant="primary"
              disabled={question.trim() === '' || askedIds.length === 0 || overMax}
              pending={busy && S.ask.submitting}
            >
              {S.ask.submit}
            </Button>
            {message ? (
              <Outcome ref={outcomeRef} size="meta" failed={message.failed}>
                {message.words}
              </Outcome>
            ) : null}
          </div>
        </form>
      ) : null}

      {loadFailed ? (
        <Notice
          tone="error"
          actions={
            onReloadQuestions ? (
              <Button onClick={() => void onReloadQuestions()}>{S.retry}</Button>
            ) : undefined
          }
        >
          {S.ask.notLoaded}
        </Notice>
      ) : null}
      {!loadFailed && answers.length === 0 ? <Empty>{S.ask.empty}</Empty> : null}
      {answers.length > 0 ? (
        <ul className="font-sans">
          {answers.map(({ answer: entry, saveReceipt }, idx) => {
            return (
              <li
                key={entry.id}
                ref={idx === 0 ? latestAnswerRef : undefined}
                tabIndex={idx === 0 ? -1 : undefined}
                className="space-y-3 py-5"
              >
                <div className="space-y-1">
                  <h3 className="text-heading text-ink-900">{entry.question}</h3>
                  <Facts
                    items={[
                      ...(entry.execution ? [<Coordinate key="m">{entry.execution.model}</Coordinate>] : []),
                      <Time key="t" at={entry.updatedAt} />,
                      S.ask.interviewsScope(entry.scope.selectedCount, entry.scope.totalSaved),
                      ...(saveReceipt ? [S.ask.unsavedBadge] : []),
                    ]}
                  />
                  {entry.scope.selection.groups ? (
                    <div>
                      <h4 className="font-sans text-body font-bold text-ink-900">{S.ask.groupsAsked}</h4>
                      <p>
                        <Facts
                          items={entry.scope.selection.groups.map((group) => S.groups.size(group.label, group.interviewIds.length))}
                        />
                      </p>
                    </div>
                  ) : null}
                  {saveReceipt && canWrite ? (
                    <div className="pt-1">
                      <Button
                        pending={savingId === entry.id && S.ask.savingAnswer}
                        onClick={() => void saveUnsaved(entry, saveReceipt)}
                      >
                        {S.ask.saveAnswer}
                      </Button>
                    </div>
                  ) : null}
                </div>

              {entry.status === 'running' ? (
                <p className="text-meta text-ink-500">{S.ask.running}</p>
              ) : entry.status === 'failed' ? (
                <Outcome failed size="meta">{S.ask.failed}</Outcome>
              ) : entry.status === 'recovery-required' ? (
                <p className="text-meta text-ink-700">{S.ask.recoveryRequired}</p>
              ) : entry.result ? (
                <div className="space-y-4">
                  <p className="max-w-measure whitespace-pre-wrap text-body text-ink-900">{entry.result.answer}</p>

                  {entry.result.findings.length > 0 ? (
                    <ul className="space-y-3">
                      {entry.result.findings.map((finding, fIdx) => (
                        <li key={fIdx} className="space-y-1.5 pl-4">
                          <p className="text-body font-semibold text-ink-900">{finding.heading}</p>
                          <p className="max-w-measure text-body text-ink-700">{finding.interpretation}</p>
                          <div className="space-y-1.5 text-meta text-ink-700">
                            {finding.supporting.length > 0 ? (
                              <div>
                                <span className="mr-2 font-semibold text-ink-900">{S.ask.supporting}:</span>
                                {renderEvidenceRefs(finding.supporting)}
                              </div>
                            ) : null}
                            {finding.challenging.length > 0 ? (
                              <div>
                                <span className="mr-2 font-semibold text-ink-900">{S.ask.challenging}:</span>
                                {renderEvidenceRefs(finding.challenging)}
                              </div>
                            ) : null}
                            {finding.uncertain.length > 0 ? (
                              <div>
                                <span className="mr-2 font-semibold text-ink-900">{S.ask.uncertain}:</span>
                                {renderEvidenceRefs(finding.uncertain)}
                              </div>
                            ) : null}
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : null}

                  {entry.result.limitations.length > 0 ? (
                    <div className="space-y-1">
                      <h4 className="font-sans text-body font-bold text-ink-900">{S.ask.limitations}</h4>
                      <ul className="list-disc space-y-1 pl-5 max-w-measure text-meta text-ink-700">
                        {entry.result.limitations.map((lim, lIdx) => (
                          <li key={lIdx}>{lim}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </Section>
  );
}
