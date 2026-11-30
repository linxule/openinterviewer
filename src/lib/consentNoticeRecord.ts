import type { StoredInterview } from '@/types';

/** What the participant's consent notice named, from the fields the record carries; null when it carries none. */
export function recordedConsentNotice(
  interview: Pick<StoredInterview, 'providerCommitment' | 'consentTransport' | 'conductedByProvider' | 'conductedByModel'>,
): string | null {
  const parts: string[] = [];
  if (interview.providerCommitment === 'fixed') {
    parts.push(`named ${interview.conductedByModel} (${interview.conductedByProvider})`);
  } else if (interview.providerCommitment === 'may-change') {
    parts.push('said the AI provider or model may change');
  }
  if (interview.consentTransport === 'cloudflare-gateway') {
    parts.push(interview.providerCommitment === 'fixed' ? 'the Cloudflare AI Gateway route' : 'named the Cloudflare AI Gateway route');
  }
  return parts.length > 0 ? `Consent notice ${parts.join(' and ')}` : null;
}
