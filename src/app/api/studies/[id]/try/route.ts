// POST /api/studies/[id]/try - "Try it": one practice interviewer turn from the
// editor's unsaved draft. The draft and the practice turns come from the
// browser; the draft is validated before any store or provider call. Only an
// editor or owner of the study's project (or of a project in this workspace,
// when trying an unsaved new study) may run it. The turn is built and sent by
// the same functions as a participant's, charged to the person's AI budget, and
// stored nowhere.

export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { interviewerTurn } from '@/lib/ai';
import { RESEARCHER_WORKSPACE_HELD_COPY, workspaceHeldResponse } from '@/lib/canonicalStudy';
import { isInterviewLanguage } from '@/lib/i18n/languages';
import { hasProjectRole } from '@/lib/people/actions';
import { noStoreJson } from '@/lib/noStoreJson';
import { MODEL_INPUT_CHARS, renderTurns, type PromptTurn } from '@/lib/prompts/interview';
import { validateProtocol } from '@/lib/protocol/validate';
import { providerErrorResponse } from '@/lib/providerErrorResponse';
import { providerFor } from '@/lib/providers';
import { validatePracticeTurns } from '@/lib/providerValidation';
import { chargePersonAiBudget, withResearcherRoute } from '@/lib/reading/routeActor';
import { researcherAiLimitedResponse, researcherAiUnavailableResponse } from '@/lib/researcherAiBudget';
import {
  validateStimulusMilestoneEvents,
  type StimulusMilestoneEvent,
} from '@/lib/stimulus/bridge';
import { PAID_CALL_STATES } from '@/lib/storeResponses';

const ROUTE = '/api/studies/[id]/try';
/** A draft protocol in every language plus a conversation at the model input limit. */
const MAX_TRY_BODY_BYTES = 2 * 1024 * 1024;
const MAX_MINUTES = 7 * 24 * 60;

function refused(error: string, status = 400): NextResponse {
  return noStoreJson({ error }, status);
}

export const POST = withResearcherRoute({
  route: ROUTE, method: 'POST',
  failure: { error: 'Failed to try the draft' },
  states: PAID_CALL_STATES,
  readinessTiming: 'after-parse',
  maxBytes: MAX_TRY_BODY_BYTES,
  invalidBody: (status) => status === 413 ? 'This draft is too large to try.' : 'This request is malformed.',
  parse(body) {
    const draft = validateProtocol(body.protocol);
    if (!draft.ok) return noStoreJson({ error: 'This draft cannot be tried yet.', problems: draft.problems }, 400);
    const protocol = draft.protocol;
    if (!isInterviewLanguage(body.language) || !protocol.languages.includes(body.language)) {
      return refused('Choose one of the study\'s languages to try it in.');
    }
    const language = body.language;
    const minutes = body.minutesSinceStart;
    if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0 || minutes > MAX_MINUTES) {
      return refused('This request is malformed.');
    }
    let turns: PromptTurn[];
    try {
      turns = validatePracticeTurns(body.turns);
    } catch {
      return refused('This request is malformed.');
    }
    let stimulusEvents: StimulusMilestoneEvent[] | undefined;
    if (body.stimulusEvents !== undefined) {
      const parsedEvents = validateStimulusMilestoneEvents(body.stimulusEvents);
      if (!parsedEvents) return refused('This request is malformed.');
      if (parsedEvents.length > 0 && protocol.stimulus) stimulusEvents = parsedEvents;
    }
    if (renderTurns(turns).length > MODEL_INPUT_CHARS) {
      return refused('This practice interview has reached its length limit. Start it again to keep trying.', 413);
    }
    return { protocol, language, turns, minutes, stimulusEvents };
  },
  async handle({ actor, studyId, store, methods, keys }, { protocol, language, turns, minutes, stimulusEvents }) {
    const [studyReply, projectsReply] = await Promise.all([
      methods.readStudy({ actor, studyId }),
      methods.listProjects({ actor }),
    ]);
    if (studyReply.status === 'held') {
      return workspaceHeldResponse({ route: ROUTE, reason: studyReply.reason, ...RESEARCHER_WORKSPACE_HELD_COPY });
    }
    if (projectsReply.status === 'held') {
      return workspaceHeldResponse({ route: ROUTE, reason: projectsReply.reason, ...RESEARCHER_WORKSPACE_HELD_COPY });
    }
    if (studyReply.status === 'unavailable' || projectsReply.status !== 'projects') {
      return noStoreJson({ error: 'Study storage is temporarily unavailable.', retryable: true }, 503);
    }
    if (studyReply.status === 'forbidden') {
      return noStoreJson({ error: 'You cannot edit this study.' }, 403);
    }
    if (studyReply.status === 'found') {
      const project = projectsReply.projects.find((entry) => entry.id === studyReply.study.projectId);
      if (!hasProjectRole(project?.role, 'write')) {
        return noStoreJson({ error: 'You cannot edit this study.' }, 403);
      }
    } else if (!projectsReply.projects.some((entry) => hasProjectRole(entry.role, 'write'))) {
      return noStoreJson({ error: 'You cannot start a study in this workspace.' }, 403);
    }

    // An opening is a restart: it is charged as a preview greeting, which allows more.
    const budget = await chargePersonAiBudget(store, turns.length === 0 ? 'greeting' : 'interview', actor);
    if (budget.status === 'limited') return researcherAiLimitedResponse(budget.retryAfterSeconds);
    if (budget.status === 'held') {
      return workspaceHeldResponse({ route: ROUTE, reason: budget.reason, ...RESEARCHER_WORKSPACE_HELD_COPY });
    }
    if (budget.status !== 'admitted') return researcherAiUnavailableResponse();

    let adapter;
    try {
      adapter = providerFor(protocol.models.interview, keys);
    } catch {
      return noStoreJson({ error: 'AI provider is not configured on the server.' }, 502);
    }

    try {
      const { value, execution } = await interviewerTurn(adapter, {
        protocol,
        language,
        turns,
        minutesSinceConsent: minutes,
        ...(stimulusEvents ? { stimulusEvents } : {}),
      });
      return noStoreJson({ reply: value, execution });
    } catch (providerError) {
      return providerErrorResponse(providerError);
    }
  },
});
