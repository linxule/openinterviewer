import { readBoundedJsonObject } from '@/lib/requestBody';
import { explorationAccess } from '@/lib/exploration/server';
import { isExplorationDigest, isExplorationId, isExplorationResponse, isProviderExecution, MAX_EXPLORATION_ARTIFACT_BYTES } from '@/lib/exploration/validation';
import { noStoreJson } from '@/lib/noStoreJson';

export const dynamic = 'force-dynamic';

/**
 * Save-only: the browser posts back the completed answer a generation returned
 * when its save failed. The object accepts it only for the same running or
 * recovery-required answer and request fingerprint, and checks the study and
 * the workspace hold itself; nothing here calls a provider.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string; answerId: string }> }) {
  const access = await explorationAccess();
  if (!access.ok) return access.response;
  const body = await readBoundedJsonObject(request, MAX_EXPLORATION_ARTIFACT_BYTES + 1024);
  if (!body.ok) return noStoreJson({ error: 'Invalid unsaved answer.' }, body.status);
  const { id, answerId } = await params;
  const answer = body.value.answer as Record<string, unknown> | null | undefined;
  if (!isExplorationId(answerId) || Object.keys(body.value).some(key => key !== 'answer')
    || !answer || typeof answer !== 'object' || answer.studyId !== id || answer.id !== answerId
    || !isExplorationDigest(answer.requestFingerprint) || !isExplorationResponse(answer.result)
    || !isProviderExecution(answer.execution) || !Number.isSafeInteger(answer.updatedAt)) {
    return noStoreJson({ error: 'Invalid unsaved answer.' }, 400);
  }
  const saved = await access.context.store.exploration.complete({
    studyId: id, answerId, requestFingerprint: answer.requestFingerprint,
    result: answer.result, execution: answer.execution, now: answer.updatedAt as number,
  }).catch(() => ({ status: 'unavailable' as const }));
  if (saved.status === 'saved') return noStoreJson({ answer: saved.answer });
  // Without a study read first, a deleted study is reported by the object.
  if (saved.status === 'study-not-found') return noStoreJson({ error: 'Study not found' }, 404);
  return noStoreJson({ error: 'Saving this result could not be confirmed. No provider request was made.', retryable: ['unavailable', 'held'].includes(saved.status) },
    saved.status === 'not-found' ? 404 : saved.status === 'conflict' ? 409 : 503);
}
