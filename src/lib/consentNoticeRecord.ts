import type { StoredInterview } from '@/types';

/** What the participant's consent notice named, from the fields the record carries; null when it carries none. */
export function recordedConsentNotice(
  interview: Pick<StoredInterview, 'providerCommitment' | 'consentTransport' | 'conductedByProvider' | 'conductedByModel'>,
): string | null {
  const model = interview.providerCommitment === 'fixed' && interview.conductedByModel && interview.conductedByProvider
    ? `${interview.conductedByModel} (${interview.conductedByProvider})`
    : null;
  const parts: string[] = [];
  if (model) parts.push(`named ${model}`);
  else if (interview.providerCommitment === 'may-change') parts.push('said the AI provider or model may change');
  if (interview.consentTransport === 'cloudflare-gateway') {
    parts.push(model ? 'the Cloudflare AI Gateway route' : 'named the Cloudflare AI Gateway route');
  }
  return parts.length > 0 ? `Consent notice ${parts.join(' and ')}` : null;
}
