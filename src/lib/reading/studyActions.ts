import { timingSafeEqual } from 'node:crypto';
import { hmacSha256Hex } from '@/lib/digest';
import { followupStudyResponseSchema, type AIProvider } from '@/lib/ai';
import type { Execution } from '@/lib/conversation/types';
import { assertExplorationCorpus, canonicalJson, datasetDigest, immutableSourceContentHash } from '@/lib/exploration/dataset';
import { resolveExplorationPayload } from '@/lib/exploration/evidence';
import { recoverInterruptedAnswer } from '@/lib/exploration/server';
import {
  EXPLORATION_ATTEMPT_DEADLINE_MS,
  MAX_EXPLORATION_ANSWERS,
  MAX_EXPLORATION_PAGE_SIZE,
  MAX_EXPLORATION_PROMPT_BYTES,
  type CompleteExplorationInput,
  type DatasetManifest,
  type ExplorationAnswer,
  type ExplorationStorePort,
  type FollowupDraftStorePort,
  type SettleFollowupDraftInput,
} from '@/lib/exploration/types';
import {
  isExplorationAnswer,
  isExplorationDigest,
  isExplorationId,
  isExplorationQuestion,
  isExplorationResponse,
  isProviderExecution,
} from '@/lib/exploration/validation';
import { hasProjectRole } from '@/lib/people/actions';
import type { Actor, ProjectRole } from '@/lib/people/types';
import { explorationPromptBytes } from '@/lib/prompts/exploration';
import { buildFollowupFromPatternPrompt, followupProtocol } from '@/lib/prompts/reading';
import type { GuideItem, Protocol } from '@/lib/protocol/types';
import { ProviderFailure, ProviderTimeoutError } from '@/lib/providerErrors';
import { providerFor, type AIProviderKeys } from '@/lib/providers';
import { ANALYSIS_EFFORT } from '@/lib/providers/effort';
import { SYNTHESIS_DEADLINE_MS } from '@/lib/providers/shared';
import { validateFollowupStudy, type FollowupStudy } from '@/lib/providerValidation';
import type { WorkspaceMethods } from '@/lib/storage/methods';
import { collectPages } from '@/lib/storage/pages';
import type { InterviewMessage, StoredInterview, StudyConfig } from '@/types';
import type { PersonBudgetOutcome } from './routeActor';
import { normalizeComparisonGroups, targetKey, type ComparisonGroup, type ResearcherDecision } from './types';
import { IDEMPOTENCY_KEY } from '@/lib/storage/types';

const FOLLOWUP_MAX_OUTPUT_TOKENS = 4096;

async function projectRoleOf(
  methods: Pick<WorkspaceMethods, 'whoAmI'>,
  actor: Actor,
  projectId: string,
): Promise<ProjectRole | null | 'unavailable'> {
  const me = await methods.whoAmI({ actor });
  if (me.status === 'unknown') return null;
  if (me.status !== 'person') return 'unavailable';
  return me.memberships.find((m) => m.projectId === projectId)?.role ?? null;
}

export type GenerateFollowupOutcome =
  | { status: 'generated'; protocol: Protocol; suggestion: FollowupStudy; execution: Execution }
  | { status: 'limited'; retryAfterSeconds: number }
  | {
      status:
        | 'invalid'
        | 'key-reuse'
        | 'in-progress'
        | 'recovery-required'
        | 'not-found'
        | 'forbidden'
        | 'provider-unconfigured'
        | 'failed'
        | 'unavailable';
    };

export async function generateFollowupFromComparison(input: {
  actor: Actor;
  studyId: string;
  crossCaseId: string;
  patternId: string;
  idempotencyKey: string;
  methods: Pick<WorkspaceMethods, 'whoAmI' | 'readStudy' | 'listCrossCaseReadings'>;
  drafts: FollowupDraftStorePort;
  keys: AIProviderKeys;
  chargeBudget: () => Promise<PersonBudgetOutcome>;
}): Promise<GenerateFollowupOutcome> {
  const studyReply = await input.methods.readStudy({ actor: input.actor, studyId: input.studyId });
  if (studyReply.status === 'not-found') return { status: 'not-found' };
  if (studyReply.status === 'forbidden') return { status: 'forbidden' };
  if (studyReply.status !== 'found') return { status: 'unavailable' };

  const role = await projectRoleOf(input.methods, input.actor, studyReply.study.projectId);
  if (role === 'unavailable') return { status: 'unavailable' };
  if (!hasProjectRole(role, 'write')) return { status: 'forbidden' };

  if (typeof input.idempotencyKey !== 'string' || !IDEMPOTENCY_KEY.test(input.idempotencyKey)) {
    return { status: 'invalid' };
  }

  const comparisons = await input.methods.listCrossCaseReadings({ actor: input.actor, studyId: input.studyId });
  if (comparisons.status === 'not-found') return { status: 'not-found' };
  if (comparisons.status === 'forbidden') return { status: 'forbidden' };
  if (comparisons.status !== 'cross-case-readings') return { status: 'unavailable' };

  const view = comparisons.readings.find((entry) => entry.reading.id === input.crossCaseId);
  const pattern = view?.reading.patterns.find((entry) => entry.id === input.patternId);
  if (!view || !pattern) return { status: 'not-found' };

  const patternKey = targetKey({ kind: 'pattern', crossCaseId: input.crossCaseId, patternId: input.patternId });
  const patternDecision = comparisons.decisions.find(
    (decision): decision is Extract<ResearcherDecision, { target: { kind: 'pattern' } }> =>
      decision.target.kind === 'pattern' && targetKey(decision.target) === patternKey,
  );
  const effectiveCentralIdea =
    patternDecision?.change?.kind === 'edit' ? patternDecision.change.text : pattern.centralIdea;

  const keyDigest = await datasetDigest({ studyId: input.studyId, key: input.idempotencyKey });
  const fingerprint = await datasetDigest({
    studyId: input.studyId,
    crossCaseId: input.crossCaseId,
    patternId: input.patternId,
    centralIdea: effectiveCentralIdea,
  });

  const reserved = await input.drafts.reserve({
    studyId: input.studyId,
    keyDigest,
    fingerprint,
    now: Date.now(),
  });
  if (reserved.status === 'replay') {
    return {
      status: 'generated',
      protocol: reserved.protocol,
      suggestion: reserved.suggestion,
      execution: reserved.execution,
    };
  }
  if (reserved.status === 'key-reuse') return { status: 'key-reuse' };
  if (reserved.status === 'in-progress') return { status: 'in-progress' };
  if (reserved.status === 'recovery-required') return { status: 'recovery-required' };
  if (reserved.status === 'failed') return { status: 'failed' };
  if (reserved.status === 'forbidden') return { status: 'forbidden' };
  if (reserved.status === 'study-not-found') return { status: 'not-found' };
  if (reserved.status !== 'reserved') return { status: 'unavailable' };

  const settle = async (outcome: SettleFollowupDraftInput['outcome'], result: GenerateFollowupOutcome): Promise<GenerateFollowupOutcome> => {
    const reply = await input.drafts.settle({ studyId: input.studyId, keyDigest, fingerprint, now: Date.now(), outcome })
      .catch(() => ({ status: 'unavailable' as const }));
    if (reply.status === 'settled') return result;
    if (reply.status === 'forbidden') return { status: 'forbidden' };
    if (reply.status === 'study-not-found') return { status: 'not-found' };
    return { status: 'unavailable' };
  };
  const parentProtocol = studyReply.current.protocol;
  let adapter: AIProvider;
  try {
    adapter = providerFor(parentProtocol.models.crossCase, input.keys);
  } catch {
    return settle({ kind: 'aborted' }, { status: 'provider-unconfigured' });
  }

  const budget = await input.chargeBudget();
  if (budget.status !== 'admitted') {
    return settle({ kind: 'aborted' }, budget.status === 'limited'
      ? { status: 'limited', retryAfterSeconds: budget.retryAfterSeconds } : { status: 'unavailable' });
  }

  const passageMap = new Map((view.passages ?? []).map((passage) => [passage.id, passage.text]));
  const supportingQuotes = pattern.supporting.flatMap((id) => {
    const text = passageMap.get(id);
    return text === undefined ? [] : [text];
  });
  const challengingQuotes = pattern.challenging.flatMap((id) => {
    const text = passageMap.get(id);
    return text === undefined ? [] : [text];
  });

  try {
    const prompt = buildFollowupFromPatternPrompt(parentProtocol, {
      heading: pattern.heading,
      centralIdea: effectiveCentralIdea,
      supportingQuotes,
      challengingQuotes,
    });
    const { value, execution } = await adapter.structured(
      {
        ...prompt,
        schema: followupStudyResponseSchema,
        schemaName: 'followup_study',
        effort: parentProtocol.models.crossCase.effort ?? ANALYSIS_EFFORT,
        maxOutputTokens: FOLLOWUP_MAX_OUTPUT_TOKENS,
        deadlineMs: SYNTHESIS_DEADLINE_MS,
        operation: 'followup-study',
      },
      validateFollowupStudy,
    );
    const protocol = followupProtocol(parentProtocol, input.studyId, value);
    const draft = { protocol, suggestion: value, execution };
    return settle({ kind: 'complete', ...draft }, { status: 'generated', ...draft });
  } catch (error) {
    const uncertain =
      error instanceof ProviderTimeoutError || !(error instanceof ProviderFailure) || error.kind === 'unavailable';
    const status = uncertain ? 'recovery-required' : 'failed';
    return settle({ kind: status }, { status });
  }
}

export type ListTranscriptQuestionsOutcome =
  | { status: 'answers'; answers: ExplorationAnswer[] }
  | { status: 'not-found' | 'forbidden' | 'unavailable' };

export async function listTranscriptQuestions(input: {
  actor: Actor;
  studyId: string;
  methods: Pick<WorkspaceMethods, 'readStudy'>;
  notebook: ExplorationStorePort;
}): Promise<ListTranscriptQuestionsOutcome> {
  const studyReply = await input.methods.readStudy({ actor: input.actor, studyId: input.studyId });
  if (studyReply.status === 'not-found') return { status: 'not-found' };
  if (studyReply.status === 'forbidden') return { status: 'forbidden' };
  if (studyReply.status !== 'found') return { status: 'unavailable' };

  const answers: ExplorationAnswer[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  while (answers.length < MAX_EXPLORATION_ANSWERS) {
    const loaded = await input.notebook.list({
      studyId: input.studyId,
      maximum: MAX_EXPLORATION_ANSWERS,
      pageSize: MAX_EXPLORATION_PAGE_SIZE,
      ...(cursor ? { cursor } : {}),
    });
    if (loaded.status === 'study-not-found') return { status: 'not-found' };
    if (loaded.status === 'forbidden') return { status: 'forbidden' };
    if (loaded.status !== 'ok') return { status: 'unavailable' };
    for (const answer of loaded.answers) {
      answers.push(await recoverInterruptedAnswer(input.notebook, answer));
      if (answers.length >= MAX_EXPLORATION_ANSWERS) break;
    }
    const next = loaded.nextCursor ?? null;
    if (!next) break;
    if (seenCursors.has(next)) return { status: 'unavailable' };
    seenCursors.add(next);
    cursor = next;
  }
  return { status: 'answers', answers };
}

type PromptGuideItem = Exclude<GuideItem, { kind: 'profile' }>;

function protocolToExploreStudyConfig(studyId: string, protocol: Protocol): StudyConfig {
  return {
    id: studyId,
    name: protocol.name,
    description: protocol.description,
    researchQuestion: protocol.researchQuestion,
    coreQuestions: protocol.guide
      .filter((item): item is PromptGuideItem => item.kind !== 'profile')
      .filter((item) => item.kind === 'question' || item.kind === 'aspect')
      .map((item) => item.text),
    topicAreas: protocol.topicAreas,
    profileSchema: protocol.guide
      .filter((item): item is Extract<GuideItem, { kind: 'profile' }> => item.kind === 'profile')
      .map((item) => ({ id: item.id, ...item.field })),
    aiBehavior: 'standard',
    consentText: '',
    linksEnabled: true,
    aiProvider: protocol.models.explore.provider,
    aiModel: protocol.models.explore.model,
    createdAt: 0,
  };
}

function readInterviewToStored(
  studyId: string,
  studyName: string,
  found: Extract<Awaited<ReturnType<WorkspaceMethods['readInterview']>>, { status: 'found' }>,
): StoredInterview | null {
  if (found.transcript.kind === 'unreadable') return null;
  if (found.transcript.kind === 'v5') {
    return {
      ...found.transcript.record,
      id: found.interview.id,
      studyId,
      status: 'completed',
    };
  }
  if (found.transcript.kind === 'imported') {
    const timestamp = found.transcript.conductedAt ?? found.transcript.importedAt;
    const messages: InterviewMessage[] = found.transcript.turns.map((turn) => ({
      id: `turn-${turn.seq}`,
      role: turn.role === 'interviewer' ? 'ai' : 'user',
      content: turn.text,
      timestamp,
    }));
    return {
      id: found.interview.id,
      studyId,
      studyName,
      status: 'completed',
      transcript: messages,
      participantProfile: {
        id: found.interview.id,
        fields: [],
        rawContext: '',
        timestamp,
      },
      behaviorData: { timePerTopic: {}, messagesPerTopic: {}, topicsExplored: [], contradictions: [] },
      synthesis: null,
      createdAt: timestamp,
      completedAt: timestamp,
    };
  }
  const messages: InterviewMessage[] = found.transcript.turns.map((turn) => ({
    id: `turn-${turn.seq}`,
    role: turn.role === 'interviewer' ? 'ai' : 'user',
    content: turn.text,
    timestamp: turn.at,
  }));
  const profileFields = found.transcript.turns.flatMap((turn) => (turn.role === 'interviewer' ? turn.profile : []));
  return {
    id: found.interview.id,
    studyId,
    studyName,
    studyRevision: found.transcript.revision,
    status: 'completed',
    transcript: messages,
    participantProfile: {
      id: found.interview.id,
      fields: profileFields,
      rawContext: '',
      timestamp: found.interview.completedAt,
    },
    behaviorData: { timePerTopic: {}, messagesPerTopic: {}, topicsExplored: [], contradictions: [] },
    synthesis: null,
    createdAt: found.interview.ended?.at ?? found.interview.completedAt,
    completedAt: found.interview.completedAt,
  };
}

function askSaveReceipt(secret: string, completion: CompleteExplorationInput): Promise<string> {
  const { studyId, answerId: id, requestFingerprint, result, execution, now: updatedAt } = completion;
  return hmacSha256Hex(secret, 'openinterviewer:ask-save-receipt:v1\0'
    + canonicalJson({ studyId, id, requestFingerprint, result, execution, updatedAt }));
}

export type AskWholeTranscriptsOutcome =
  | { status: 'answered'; answer: ExplorationAnswer; unsaved?: false }
  | { status: 'answered'; answer: ExplorationAnswer; unsaved: true; saveReceipt: string }
  | { status: 'limited'; retryAfterSeconds: number }
  /** Chosen interviews whose stored words cannot be read, by number: nothing was asked. */
  | { status: 'unreadable'; interviews: number[] }
  | {
      status:
        | 'invalid'
        | 'empty'
        | 'too-large'
        | 'key-reuse'
        | 'quota'
        | 'not-found'
        | 'forbidden'
        | 'provider-unconfigured'
        | 'unavailable';
    };

/**
 * Comparison groups in the one form an answer stores and its fingerprint
 * reads: trimmed, each group's interviews sorted, the groups in the order
 * given. Null when they are malformed or do not divide exactly `interviewIds`.
 */
function canonicalGroups(groups: unknown, interviewIds: readonly string[] | undefined): ComparisonGroup[] | null {
  const normalized = normalizeComparisonGroups(groups, interviewIds);
  if (!normalized || !normalized.every((group) => group.interviewIds.every(isExplorationId))) return null;
  return normalized.map((group) => ({ ...group, interviewIds: [...group.interviewIds].sort() }));
}

export async function askWholeTranscripts(input: {
  actor: Actor;
  studyId: string;
  question: string;
  interviewIds?: readonly string[];
  /** Named groups dividing exactly the interviews asked about, to answer across. */
  groups?: readonly ComparisonGroup[];
  parentAnswerId?: string;
  idempotencyKey: string;
  methods: Pick<WorkspaceMethods, 'whoAmI' | 'readStudy' | 'listInterviews' | 'readInterview'>;
  notebook: ExplorationStorePort;
  receiptSecret: string;
  keys: AIProviderKeys;
  chargeBudget: () => Promise<PersonBudgetOutcome>;
}): Promise<AskWholeTranscriptsOutcome> {
  if (
    !isExplorationQuestion(input.question)
    || typeof input.idempotencyKey !== 'string'
    || !IDEMPOTENCY_KEY.test(input.idempotencyKey)
    || (input.parentAnswerId !== undefined && !isExplorationId(input.parentAnswerId))
    || (input.interviewIds !== undefined && (!Array.isArray(input.interviewIds) || !input.interviewIds.every(isExplorationId)))
  ) {
    return { status: 'invalid' };
  }
  const sortedIds = input.interviewIds ? [...new Set(input.interviewIds)].sort() : undefined;
  const groups = input.groups === undefined ? undefined : canonicalGroups(input.groups, sortedIds);
  if (groups === null) return { status: 'invalid' };

  const studyReply = await input.methods.readStudy({ actor: input.actor, studyId: input.studyId });
  if (studyReply.status === 'not-found') return { status: 'not-found' };
  if (studyReply.status === 'forbidden') return { status: 'forbidden' };
  if (studyReply.status !== 'found') return { status: 'unavailable' };

  const role = await projectRoleOf(input.methods, input.actor, studyReply.study.projectId);
  if (role === 'unavailable') return { status: 'unavailable' };
  if (!hasProjectRole(role, 'write')) return { status: 'forbidden' };

  const question = input.question.trim();
  // An answer asked without groups has the fingerprint it always had.
  const selection = { ...(sortedIds ? { interviewIds: sortedIds } : {}), ...(groups ? { groups } : {}) };
  const requestFingerprint = await datasetDigest({ question, selection, parentAnswerId: input.parentAnswerId ?? null });
  const keyDigest = await datasetDigest({ studyId: input.studyId, researcherId: null, key: input.idempotencyKey });

  const existing = await input.notebook.lookup({ studyId: input.studyId, keyDigest, requestFingerprint });
  if (existing.status === 'found') {
    return { status: 'answered', answer: await recoverInterruptedAnswer(input.notebook, existing.answer) };
  }
  if (existing.status === 'study-not-found') return { status: 'not-found' };
  if (existing.status === 'forbidden') return { status: 'forbidden' };
  if (existing.status === 'key-reuse') return { status: 'key-reuse' };
  if (existing.status === 'unavailable') return { status: 'unavailable' };

  let previousQuestions: string[] | undefined;
  if (input.parentAnswerId) {
    const parent = await input.notebook.get({ studyId: input.studyId, answerId: input.parentAnswerId });
    if (parent.status === 'study-not-found') return { status: 'not-found' };
    if (parent.status === 'forbidden') return { status: 'forbidden' };
    if (parent.status === 'unavailable') return { status: 'unavailable' };
    if (parent.status !== 'found' || parent.answer.status !== 'complete') return { status: 'invalid' };
    previousQuestions = [parent.answer.question];
  }

  const listed = await collectPages(
    (cursor) => input.methods.listInterviews({ actor: input.actor, studyId: input.studyId, ...(cursor ? { cursor } : {}) }),
    'interviews',
    (page) => page.interviews,
    (item) => item.id,
  );
  if (listed.status !== 'interviews') return { status: 'unavailable' };
  const allItems = listed.items;

  const wantedSet = sortedIds ? new Set(sortedIds) : null;
  const selectedSummaries = wantedSet ? allItems.filter((item) => wantedSet.has(item.id)) : allItems;
  if (wantedSet && selectedSummaries.length !== wantedSet.size) return { status: 'not-found' };
  if (selectedSummaries.length === 0) return { status: 'empty' };
  // Asked of every interview, the groups divide every interview the study holds now.
  if (groups && !sortedIds && !normalizeComparisonGroups(groups, selectedSummaries.map((item) => item.id))) {
    return { status: 'invalid' };
  }

  const protocol = studyReply.current.protocol;
  const storedInterviews: StoredInterview[] = [];
  const unreadable: number[] = [];
  for (const item of selectedSummaries) {
    const detail = await input.methods.readInterview({ actor: input.actor, studyId: input.studyId, number: item.number });
    if (detail.status !== 'found') return { status: 'unavailable' };
    const converted = readInterviewToStored(input.studyId, protocol.name, detail);
    if (converted) storedInterviews.push(converted);
    else unreadable.push(item.number);
  }
  // A question is asked of exactly the interviews chosen: one that cannot be read
  // stops it before anything is reserved or charged, and is named.
  if (unreadable.length > 0) return { status: 'unreadable', interviews: unreadable };

  const corpus = assertExplorationCorpus(storedInterviews);
  if (corpus.status === 'empty') return { status: 'empty' };
  if (corpus.status === 'too-large') return { status: 'too-large' };

  const studyConfig = protocolToExploreStudyConfig(input.studyId, protocol);
  // The model names an interview by its place among those it was given, so a group does too.
  const indexOf = new Map(storedInterviews.map((interview, index) => [interview.id, index + 1]));
  const providerInput = {
    question,
    studyConfig,
    interviews: storedInterviews,
    effort: protocol.models.explore.effort ?? ANALYSIS_EFFORT,
    ...(previousQuestions ? { previousQuestions } : {}),
    ...(groups ? {
      groups: groups.map((group) => ({
        id: group.id,
        label: group.label,
        interviewIndices: group.interviewIds.flatMap((id) => indexOf.get(id) ?? []).sort((a, b) => a - b),
      })),
    } : {}),
  };
  if (explorationPromptBytes(providerInput) > MAX_EXPLORATION_PROMPT_BYTES) return { status: 'too-large' };

  let adapter: AIProvider;
  try {
    adapter = providerFor(protocol.models.explore, input.keys);
  } catch {
    return { status: 'provider-unconfigured' };
  }

  const sources = await Promise.all(
    storedInterviews.map(async (interview) => ({
      interviewId: interview.id,
      studyRevision: interview.studyRevision ?? null,
      contentHash: await immutableSourceContentHash(interview),
    })),
  );
  const sourceFingerprint = await datasetDigest(sources);
  const scope: DatasetManifest = {
    studyId: input.studyId,
    selection,
    sources,
    totalSaved: allItems.length,
    selectedCount: storedInterviews.length,
    excludedCount: Math.max(0, allItems.length - storedInterviews.length),
    unknownProfileCount: 0,
    pendingAnalysisCount: 0,
    sourceFingerprint,
  };

  const now = Date.now();
  const reservation: ExplorationAnswer = {
    id: crypto.randomUUID(),
    studyId: input.studyId,
    question,
    ...(input.parentAnswerId ? { parentAnswerId: input.parentAnswerId } : {}),
    scope,
    createdAt: now,
    updatedAt: now,
    status: 'running',
    requestFingerprint,
  };
  const reserved = await input.notebook.reserve({
    answer: reservation,
    expectedStudyRevision: studyReply.study.revision,
    keyDigest,
  });
  if (reserved.status === 'replay') {
    return { status: 'answered', answer: await recoverInterruptedAnswer(input.notebook, reserved.answer) };
  }
  if (reserved.status === 'key-reuse') return { status: 'key-reuse' };
  if (reserved.status === 'quota') return { status: 'quota' };
  if (reserved.status === 'forbidden') return { status: 'forbidden' };
  if (reserved.status === 'study-not-found') return { status: 'not-found' };
  if (reserved.status !== 'created') return { status: 'unavailable' };

  const admitted = reserved.answer;
  const budget = await input.chargeBudget();
  if (budget.status !== 'admitted') {
    const failureKind = budget.status === 'limited' ? 'budget-limited' : 'budget-unavailable';
    await input.notebook.fail({
      studyId: input.studyId,
      answerId: admitted.id,
      requestFingerprint,
      status: 'failed',
      failureKind,
      now: Date.now(),
    });
    if (budget.status === 'limited') {
      return { status: 'limited', retryAfterSeconds: budget.retryAfterSeconds };
    }
    return { status: 'unavailable' };
  }

  let completion: CompleteExplorationInput;
  let completed: ExplorationAnswer;
  try {
    const generated = await adapter.exploreStudy(providerInput, EXPLORATION_ATTEMPT_DEADLINE_MS);
    const execution = generated.execution;
    completion = {
      studyId: input.studyId,
      answerId: admitted.id,
      requestFingerprint,
      result: resolveExplorationPayload(generated.value, storedInterviews),
      execution,
      now: Date.now(),
    };
    completed = { ...admitted, updatedAt: completion.now, status: 'complete', result: completion.result, execution };
    if (!isExplorationAnswer(completed)) throw new ProviderFailure('invalid-response', 'Invalid exploration artifact');
  } catch (error) {
    const uncertain = error instanceof ProviderTimeoutError || !(error instanceof ProviderFailure) || error.kind === 'unavailable';
    const status = uncertain ? 'recovery-required' : 'failed';
    const failureKind = error instanceof ProviderTimeoutError
      ? 'provider-timeout'
      : error instanceof ProviderFailure
        ? `provider-${error.kind}`
        : 'provider-unavailable';
    const failed = await input.notebook.fail({
      studyId: input.studyId,
      answerId: admitted.id,
      requestFingerprint,
      status,
      failureKind,
      now: Date.now(),
    });
    if (failed.status === 'forbidden') return { status: 'forbidden' };
    if (failed.status === 'study-not-found' || failed.status === 'not-found') return { status: 'not-found' };
    return {
      status: 'answered',
      answer: failed.status === 'saved' ? failed.answer : { ...admitted, updatedAt: Date.now(), status, failureKind },
    };
  }

  const saved = await input.notebook.complete(completion).catch(() => ({ status: 'unavailable' as const }));
  if (saved.status === 'saved') return { status: 'answered', answer: saved.answer };
  if (saved.status === 'forbidden') return { status: 'forbidden' };
  if (saved.status === 'study-not-found' || saved.status === 'not-found') return { status: 'not-found' };
  if (saved.status === 'conflict') return { status: 'unavailable' };
  return { status: 'answered', answer: completed, unsaved: true, saveReceipt: await askSaveReceipt(input.receiptSecret, completion) };
}

export type SaveTranscriptQuestionOutcome =
  | { status: 'saved'; answer: ExplorationAnswer }
  | { status: 'invalid' | 'not-found' | 'forbidden' | 'conflict' | 'unavailable' };

export async function saveTranscriptQuestion(input: {
  studyId: string;
  answer: unknown;
  saveReceipt: unknown;
  receiptSecret: string;
  notebook: Pick<ExplorationStorePort, 'complete'>;
}): Promise<SaveTranscriptQuestionOutcome> {
  if (!input.answer || typeof input.answer !== 'object' || Array.isArray(input.answer)) {
    return { status: 'invalid' };
  }
  const candidate = input.answer as Record<string, unknown>;
  if (
    !isExplorationDigest(input.saveReceipt)
    || candidate.studyId !== input.studyId
    || !isExplorationId(candidate.id)
    || !isExplorationDigest(candidate.requestFingerprint)
    || !isExplorationResponse(candidate.result)
    || !isProviderExecution(candidate.execution)
    || !Number.isSafeInteger(candidate.updatedAt)
  ) {
    return { status: 'invalid' };
  }

  const completion: CompleteExplorationInput = {
    studyId: input.studyId, answerId: candidate.id, requestFingerprint: candidate.requestFingerprint,
    result: candidate.result, execution: candidate.execution, now: candidate.updatedAt as number,
  };
  const expected = await askSaveReceipt(input.receiptSecret, completion);
  if (!timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(input.saveReceipt, 'hex'))) return { status: 'invalid' };
  const saved = await input.notebook.complete(completion).catch(() => ({ status: 'unavailable' as const }));
  if (saved.status === 'forbidden') return { status: 'forbidden' };
  if (saved.status === 'saved') return { status: 'saved', answer: saved.answer };
  if (saved.status === 'study-not-found' || saved.status === 'not-found') return { status: 'not-found' };
  if (saved.status === 'conflict') return { status: 'conflict' };
  return { status: 'unavailable' };
}
