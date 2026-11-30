import { explorationContext, recoverInterruptedAnswer } from '@/lib/exploration/server';
import { isExplorationId } from '@/lib/exploration/validation';
import { noStoreJson } from '@/lib/noStoreJson';

export const dynamic = 'force-dynamic';
export async function GET(_request: Request, { params }: { params: Promise<{ id: string; answerId: string }> }) {
  const { id, answerId } = await params;
  if (!isExplorationId(answerId)) return noStoreJson({ error: 'Invalid saved question.' }, 400);
  const gated = await explorationContext(id);
  if (!gated.ok) return gated.response;
  const loaded = await gated.notebook.get({ studyId: id, answerId });
  if (loaded.status !== 'found') return noStoreJson({ error: 'The saved question could not be read.', retryable: loaded.status === 'unavailable' }, loaded.status === 'unavailable' ? 503 : 404);
  return noStoreJson({ answer: await recoverInterruptedAnswer(gated.notebook, loaded.answer) });
}
