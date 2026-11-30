import { readBoundedJsonObject } from '@/lib/requestBody';
import { explorationContext } from '@/lib/exploration/server';
import { verifyExplorationReceipt } from '@/lib/exploration/receipt';
import { isExplorationId } from '@/lib/exploration/validation';
import { noStoreJson } from '@/lib/noStoreJson';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, { params }: { params: Promise<{ id: string; answerId: string }> }) {
  const body = await readBoundedJsonObject(request, 310_000);
  if (!body.ok) return noStoreJson({ error: 'Invalid saved-result receipt.' }, body.status);
  const { id, answerId } = await params;
  if (!isExplorationId(answerId) || Object.keys(body.value).some(key => key !== 'receipt')) return noStoreJson({ error: 'Invalid saved-result receipt.' }, 400);
  const gated = await explorationContext(id, true);
  if (!gated.ok) return gated.response;
  const input = await verifyExplorationReceipt(body.value.receipt, { studyId: id, answerId });
  if (!input) return noStoreJson({ error: 'This saved-result receipt is invalid or expired. Keep the local export; no provider request was made.' }, 400);
  const saved = await gated.notebook.complete(input).catch(() => ({ status: 'unavailable' as const }));
  if (saved.status !== 'saved') return noStoreJson({ error: 'Saving this result could not be confirmed. No provider request was made.', retryable: ['unavailable', 'held'].includes(saved.status) }, ['not-found', 'study-not-found'].includes(saved.status) ? 404 : saved.status === 'conflict' ? 409 : 503);
  return noStoreJson({ answer: saved.answer });
}
