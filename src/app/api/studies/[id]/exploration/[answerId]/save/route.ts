import { readBoundedJsonObject } from '@/lib/requestBody';
import { explorationContext } from '@/lib/exploration/server';
import { isExplorationAnswer, isExplorationId, MAX_EXPLORATION_ARTIFACT_BYTES } from '@/lib/exploration/validation';
import { noStoreJson } from '@/lib/noStoreJson';

export const dynamic = 'force-dynamic';

/**
 * Save-only: the browser posts back the completed answer a generation returned
 * when its save failed. The object accepts it only for the same running or
 * recovery-required answer and request fingerprint; nothing here calls a provider.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string; answerId: string }> }) {
  const body = await readBoundedJsonObject(request, MAX_EXPLORATION_ARTIFACT_BYTES + 1024);
  if (!body.ok) return noStoreJson({ error: 'Invalid unsaved answer.' }, body.status);
  const { id, answerId } = await params;
  const answer = body.value.answer;
  if (!isExplorationId(answerId) || Object.keys(body.value).some(key => key !== 'answer')
    || !isExplorationAnswer(answer) || answer.status !== 'complete' || !answer.result || !answer.execution
    || answer.studyId !== id || answer.id !== answerId) return noStoreJson({ error: 'Invalid unsaved answer.' }, 400);
  const gated = await explorationContext(id, true);
  if (!gated.ok) return gated.response;
  const saved = await gated.notebook.complete({
    studyId: id, answerId, requestFingerprint: answer.requestFingerprint,
    result: answer.result, execution: answer.execution, now: answer.updatedAt,
  }).catch(() => ({ status: 'unavailable' as const }));
  if (saved.status !== 'saved') return noStoreJson({ error: 'Saving this result could not be confirmed. No provider request was made.', retryable: ['unavailable', 'held'].includes(saved.status) }, ['not-found', 'study-not-found'].includes(saved.status) ? 404 : saved.status === 'conflict' ? 409 : 503);
  return noStoreJson({ answer: saved.answer });
}
