// Coordinates are claims. Verification and exact displayed characters always
// come from the selected source record, never a persisted model verdict.
import type { EvidenceRef, StoredInterview } from '@/types';
import type { ExplorationProviderPayload, ExplorationResponse } from './types';

/** Map model-local 1-based positions to server-owned identities, preserving claims. */
export function resolveExplorationPayload(
  payload: ExplorationProviderPayload,
  interviews: StoredInterview[],
): ExplorationResponse {
  const resolve = (claim: { interviewIndex: number; turnIndex: number; quote: string }): EvidenceRef => {
    const interview = interviews[claim.interviewIndex - 1];
    return {
      quote: claim.quote,
      turnIndex: claim.turnIndex,
      ...(interview ? { interviewId: interview.id } : {}),
    };
  };
  return {
    answer: payload.answer,
    findings: payload.findings.map(finding => ({
      heading: finding.heading,
      interpretation: finding.interpretation,
      supporting: finding.supporting.map(resolve),
      challenging: finding.challenging.map(resolve),
      uncertain: finding.uncertain.map(resolve),
    })),
    limitations: [...payload.limitations],
  };
}
