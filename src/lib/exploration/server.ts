import { NextResponse } from 'next/server';
import { getRequestContext, type ResearcherContext } from '@/lib/researcherContext';
import { workspaceUnavailableResponse } from '@/lib/researcherAccess';
import { deploymentNotReadyResponse } from '@/lib/runtime/readinessGate';
import { mapReadinessHold, mapStudyLoad, RESEARCHER_MUTATION_STATES } from '@/lib/storeResponses';
import type { StoredStudy } from '@/types';
import type { ExplorationAnswer, ExplorationStorePort } from './types';
import { EXPLORATION_ATTEMPT_DEADLINE_MS } from './types';
import { noStoreJson } from '@/lib/noStoreJson';

export const EXPLORATION_ROUTE = '/api/studies/[id]/exploration';

/** The signed-in researcher's workspace, or the refusal. */
export async function explorationAccess(): Promise<{ ok: true; context: ResearcherContext } | { ok: false; response: NextResponse }> {
  const notReady = deploymentNotReadyResponse(EXPLORATION_ROUTE);
  if (notReady) return { ok: false, response: notReady };
  const gated = await getRequestContext();
  const denied = workspaceUnavailableResponse(gated);
  if (denied) return { ok: false, response: denied };
  if (!gated.authorized || !gated.context) return { ok: false, response: noStoreJson({ error: gated.error || 'Unauthorized' }, 401) };
  return { ok: true, context: gated.context };
}

export async function explorationContext(studyId: string, mutation = false): Promise<
  { ok: true; context: ResearcherContext; study: StoredStudy; notebook: ExplorationStorePort }
  | { ok: false; response: NextResponse }
> {
  const access = await explorationAccess();
  if (!access.ok) return access;
  const { context } = access;
  if (mutation) {
    const readiness = await context.store.readiness();
    if (readiness.status === 'unavailable') return { ok: false, response: noStoreJson({ error: 'Study storage is temporarily unavailable.', retryable: true }, 503) };
    const held = mapReadinessHold(readiness, RESEARCHER_MUTATION_STATES, EXPLORATION_ROUTE);
    if (held) return { ok: false, response: held };
  }
  const loaded = mapStudyLoad(await context.store.getStudy(studyId));
  if (!loaded.ok) return { ok: false, response: noStoreJson(loaded.body, loaded.status) };
  return { ok: true, context, study: loaded.study, notebook: context.store.exploration };
}

/** A crashed request becomes uncertain, never automatically another paid call. */
export async function recoverInterruptedAnswer(notebook: ExplorationStorePort, answer: ExplorationAnswer): Promise<ExplorationAnswer> {
  if (answer.status !== 'running' || Date.now() - answer.createdAt <= EXPLORATION_ATTEMPT_DEADLINE_MS + 30_000) return answer;
  const recovered = await notebook.fail({ studyId: answer.studyId, answerId: answer.id,
    requestFingerprint: answer.requestFingerprint, status: 'recovery-required',
    failureKind: 'request-interrupted', now: Date.now() });
  return recovered.status === 'saved' ? recovered.answer : answer;
}
