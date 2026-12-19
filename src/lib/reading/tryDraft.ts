// Core of "Try it" shared by POST /api/studies/[id]/try and the MCP tryStudy
// operation: draft validation, project edit authority, person AI budget and one
// unpersisted interviewer turn. Free of Next server imports so /mcp and Node
// schema reflection load the same code.

import { interviewerTurn, type AIProvider, type InterviewerReply } from '@/lib/ai';
import type { Execution } from '@/lib/conversation/types';
import { isInterviewLanguage, type InterviewLanguage } from '@/lib/i18n/languages';
import { PROVIDER_DEADLINE_HEADROOM_MS } from '@/lib/mcp/limits';
import { hasProjectRole } from '@/lib/people/actions';
import { MODEL_INPUT_CHARS, renderTurns, type PromptTurn } from '@/lib/prompts/interview';
import type { Protocol } from '@/lib/protocol/types';
import { validateProtocol } from '@/lib/protocol/validate';
import { providerFor, type AIProviderKeys } from '@/lib/providers';
import { ProviderFailure, ProviderTimeoutError, type ProviderFailureKind } from '@/lib/providerErrors';
import { INTERVIEW_DEADLINE_MS } from '@/lib/providers/shared';
import { validatePracticeTurns } from '@/lib/providerValidation';
import { logRequestFailure } from '@/lib/requestLog';
import type { PersonActor } from '@/lib/researcherActor';
import type { WorkspaceMethods } from '@/lib/storage/methods';
import type { WorkspaceHoldReason } from '@/lib/storage/types';
import {
  validateStimulusMilestoneEvents,
  type StimulusMilestoneEvent,
} from '@/lib/stimulus/bridge';
import { validateStimulusImage, type StimulusImage } from '@/lib/stimulus/image';
import type { PersonBudgetOutcome } from './routeActor';

const MAX_MINUTES = 7 * 24 * 60;

type ProtocolProblems = Extract<ReturnType<typeof validateProtocol>, { ok: false }>['problems'];
type InvalidOutcome = { status: 'invalid'; error: string; httpStatus: 400 | 413; problems?: ProtocolProblems };

export type ValidatedTryDraft = {
  protocol: Protocol;
  language: InterviewLanguage;
  turns: PromptTurn[];
  minutes: number;
  stimulusEvents?: StimulusMilestoneEvent[];
  stimulusImage?: StimulusImage;
};

/** Wire input for the MCP `tryStudy` operation; validated by `validateTryDraft` at runtime. */
export type TryDraftRequest = {
  studyId?: string;
  protocol: Protocol;
  language: InterviewLanguage;
  turns: PromptTurn[];
  minutesSinceStart: number;
  stimulusEvents?: StimulusMilestoneEvent[];
  stimulusImage?: StimulusImage;
};

export type TryDraftOutcome =
  | { status: 'reply'; reply: InterviewerReply; execution: Execution }
  | InvalidOutcome
  | { status: 'forbidden'; error: string }
  | { status: 'not-found' }
  | { status: 'held'; reason: WorkspaceHoldReason }
  | { status: 'limited'; retryAfterSeconds: number }
  | { status: 'provider-unconfigured' }
  | { status: 'timeout' }
  | { status: 'failed'; kind: ProviderFailureKind | 'unknown' }
  | { status: 'unavailable'; kind: 'storage' | 'budget' };

export function validateTryDraft(body: Record<string, unknown>): { ok: true; value: ValidatedTryDraft } | { ok: false; outcome: InvalidOutcome } {
  const invalid = (error: string, httpStatus: 400 | 413 = 400): { ok: false; outcome: InvalidOutcome } =>
    ({ ok: false, outcome: { status: 'invalid', error, httpStatus } });
  const draft = validateProtocol(body.protocol);
  if (!draft.ok) {
    return { ok: false, outcome: { status: 'invalid', error: 'This draft cannot be tried yet.', problems: draft.problems, httpStatus: 400 } };
  }
  const protocol = draft.protocol;
  if (!isInterviewLanguage(body.language) || !protocol.languages.includes(body.language)) {
    return invalid('Choose one of the study\'s languages to try it in.');
  }
  const language = body.language;
  const minutes = body.minutesSinceStart;
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0 || minutes > MAX_MINUTES) {
    return invalid('This request is malformed.');
  }
  let turns: PromptTurn[];
  try {
    turns = validatePracticeTurns(body.turns);
  } catch {
    return invalid('This request is malformed.');
  }
  let stimulusEvents: StimulusMilestoneEvent[] | undefined;
  if (body.stimulusEvents !== undefined) {
    const parsedEvents = validateStimulusMilestoneEvents(body.stimulusEvents);
    if (!parsedEvents) return invalid('This request is malformed.');
    if (parsedEvents.length > 0 && protocol.stimulus) stimulusEvents = parsedEvents;
  }
  let stimulusImage: StimulusImage | undefined;
  if (body.stimulusImage !== undefined) {
    const parsedImage = validateStimulusImage(body.stimulusImage);
    if (!parsedImage) return invalid('This request is malformed.');
    if (protocol.stimulus) stimulusImage = parsedImage;
  }
  if (renderTurns(turns).length > MODEL_INPUT_CHARS) {
    return invalid('This practice interview has reached its length limit. Start it again to keep trying.', 413);
  }
  return {
    ok: true,
    value: {
      protocol,
      language,
      turns,
      minutes,
      ...(stimulusEvents ? { stimulusEvents } : {}),
      ...(stimulusImage ? { stimulusImage } : {}),
    },
  };
}

export type PracticeAccessFailure =
  | { status: 'forbidden'; error: string }
  | { status: 'held'; reason: WorkspaceHoldReason }
  | { status: 'unavailable'; kind: 'storage' };

/**
 * Edit/practice authority shared by `tryDraft` and researcher practice speech:
 * edit (`write`/`owner`) on the study's project, or edit on at least one project
 * for an unsaved new study. Checks storage replies without charging budget.
 */
export async function checkPracticeAccess(
  methods: Pick<WorkspaceMethods, 'readStudy' | 'listProjects'>,
  actor: PersonActor,
  studyId?: string,
): Promise<{ ok: true } | { ok: false; failure: PracticeAccessFailure }> {
  const [studyReply, projectsReply] = await Promise.all([
    studyId !== undefined ? methods.readStudy({ actor, studyId }) : Promise.resolve({ status: 'not-found' } as const),
    methods.listProjects({ actor }),
  ]);
  if (studyReply.status === 'held') return { ok: false, failure: { status: 'held', reason: studyReply.reason } };
  if (projectsReply.status === 'held') return { ok: false, failure: { status: 'held', reason: projectsReply.reason } };
  if (studyReply.status === 'unavailable' || projectsReply.status !== 'projects') {
    return { ok: false, failure: { status: 'unavailable', kind: 'storage' } };
  }
  if (studyReply.status === 'forbidden') {
    return { ok: false, failure: { status: 'forbidden', error: 'You cannot edit this study.' } };
  }
  if (studyReply.status === 'found') {
    const project = projectsReply.projects.find((entry) => entry.id === studyReply.study.projectId);
    if (!hasProjectRole(project?.role, 'write')) {
      return { ok: false, failure: { status: 'forbidden', error: 'You cannot edit this study.' } };
    }
  } else if (!projectsReply.projects.some((entry) => hasProjectRole(entry.role, 'write'))) {
    return { ok: false, failure: { status: 'forbidden', error: 'You cannot start a study in this workspace.' } };
  }
  return { ok: true };
}

export async function tryDraft(input: {
  actor: PersonActor;
  studyId?: string;
  methods: Pick<WorkspaceMethods, 'readStudy' | 'listProjects'>;
  keys: AIProviderKeys;
  chargeBudget: (operation: 'greeting' | 'interview') => Promise<PersonBudgetOutcome>;
  draft: ValidatedTryDraft;
  /** Absolute timestamp after which an outer wall deadline fires. */
  deadlineAt?: number;
  /** Provider budget in milliseconds; never longer than INTERVIEW_DEADLINE_MS. */
  deadlineMs?: number;
  signal?: AbortSignal;
}): Promise<TryDraftOutcome> {
  const { actor, methods, keys, chargeBudget, draft } = input;
  const { protocol, language, turns, minutes, stimulusEvents, stimulusImage } = draft;
  const studyId = typeof input.studyId === 'string' && input.studyId.length > 0 ? input.studyId : undefined;
  const expired = () => (input.deadlineAt !== undefined && Date.now() >= input.deadlineAt) || Boolean(input.signal?.aborted);
  if (expired()) return { status: 'timeout' };

  const access = await checkPracticeAccess(methods, actor, studyId);
  if (!access.ok) return access.failure;
  if (expired()) return { status: 'timeout' };

  // An opening is a restart: it is charged as a preview greeting, which allows more.
  const budget = await chargeBudget(turns.length === 0 ? 'greeting' : 'interview');
  if (budget.status === 'limited') return { status: 'limited', retryAfterSeconds: budget.retryAfterSeconds };
  if (budget.status === 'held') return { status: 'held', reason: budget.reason };
  if (budget.status !== 'admitted') return { status: 'unavailable', kind: 'budget' };

  let adapter: AIProvider;
  try {
    adapter = providerFor(protocol.models.interview, keys);
  } catch {
    return { status: 'provider-unconfigured' };
  }

  const remainingFromAt = input.deadlineAt === undefined ? INTERVIEW_DEADLINE_MS : input.deadlineAt - Date.now();
  const remainingFromMs = input.deadlineMs === undefined ? INTERVIEW_DEADLINE_MS : input.deadlineMs;
  const remaining = Math.min(INTERVIEW_DEADLINE_MS, remainingFromAt, remainingFromMs);
  if (!Number.isFinite(remaining) || remaining <= 0 || input.signal?.aborted) return { status: 'timeout' };
  if (input.deadlineAt !== undefined && remaining <= 1) return { status: 'timeout' };
  // Cap inside any outer wall deadline so withProviderDeadline aborts the in-flight request
  // and resolves `{ status: 'timeout' }` before the outer safety net triggers WALL_EXCEEDED_MESSAGE.
  const headroom = input.deadlineAt === undefined
    ? 0
    : Math.min(PROVIDER_DEADLINE_HEADROOM_MS, Math.max(1, Math.floor(remaining / 4)));
  const deadlineAt = Date.now() + Math.max(1, remaining - headroom);
  const boundedAdapter: AIProvider = {
    structured: (request, validate) => adapter.structured({
      ...request,
      deadlineMs: Math.max(1, Math.min(request.deadlineMs, deadlineAt - Date.now())),
    }, validate),
    exploreStudy: (exploreInput, requestedDeadline) => adapter.exploreStudy(exploreInput, requestedDeadline),
  };

  // No separate race timer: adapter.structured always rejects via withProviderDeadline
  // after aborting its fetch signal, so timeout replies never outlive a live request.
  let rejectOnAbort: (reason: unknown) => void = () => {};
  const stop = new Promise<never>((_, reject) => { rejectOnAbort = reject; });
  const abortListener = () => rejectOnAbort(new ProviderTimeoutError(INTERVIEW_DEADLINE_MS));
  if (input.signal) {
    if (input.signal.aborted) abortListener();
    else input.signal.addEventListener('abort', abortListener, { once: true });
  }

  try {
    const turn = interviewerTurn(boundedAdapter, {
      protocol,
      language,
      turns,
      minutesSinceConsent: minutes,
      ...(stimulusEvents ? { stimulusEvents } : {}),
      ...(stimulusImage ? { stimulusImage } : {}),
    });
    const { value, execution } = input.signal ? await Promise.race([turn, stop]) : await turn;
    return { status: 'reply', reply: value, execution };
  } catch (providerError) {
    if (providerError instanceof ProviderTimeoutError) return { status: 'timeout' };
    if (providerError instanceof ProviderFailure) return { status: 'failed', kind: providerError.kind };
    logRequestFailure({
      event: 'route.failure',
      route: 'provider',
      errorType: providerError instanceof Error ? providerError.name : 'UnknownError',
    }, providerError);
    return { status: 'failed', kind: 'unknown' };
  } finally {
    if (input.signal && abortListener) input.signal.removeEventListener('abort', abortListener);
  }
}
