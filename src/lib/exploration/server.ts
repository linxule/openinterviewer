import type { ExplorationAnswer, ExplorationStorePort } from './types';
import { EXPLORATION_ATTEMPT_DEADLINE_MS } from './types';

/** A crashed request becomes uncertain, never automatically another paid call. */
export async function recoverInterruptedAnswer(notebook: ExplorationStorePort, answer: ExplorationAnswer): Promise<ExplorationAnswer> {
  if (answer.status !== 'running' || Date.now() - answer.createdAt <= EXPLORATION_ATTEMPT_DEADLINE_MS + 30_000) return answer;
  const recovered = await notebook.fail({
    studyId: answer.studyId,
    answerId: answer.id,
    requestFingerprint: answer.requestFingerprint,
    status: 'recovery-required',
    failureKind: 'request-interrupted',
    now: Date.now(),
  });
  return recovered.status === 'saved' ? recovered.answer : answer;
}
